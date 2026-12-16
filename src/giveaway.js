import {recordAudit,auditId,stageAudit,unstageAudit} from './audit-log.js';
﻿import {randomBytes,randomInt} from 'node:crypto';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {adminCard} from './admin-layout.js';
import {channelPermissions} from './setup-ui.js';
import {safeLog,snowflake} from './security.js';
import {issueGiveawayPrize} from './giveaway-prizes.js';

export const giveawayPlans={starter:'Starter · 7 days',pro:'Pro · 30 days',lifetime:'Lifetime'};
const quiet={parse:[]},forms=new Map(),clicks=new Map(),receipts=new Map();let queue=Promise.resolve(),timer,stopped=true,tickBusy=false;
const serial=fn=>{const work=queue.then(fn);queue=work.catch(()=>{});return work;};
const button=(label,id,style=2,disabled=false)=>({type:2,style,label,custom_id:'giveaway:'+id,disabled});
const row=(...components)=>({type:1,components});
const records=()=>Object.values(store.data.giveaways||{});
const entryCount=g=>g.entryCount??g.entries.length;
const get=id=>store.data.giveaways?.[id];
const stateLabels={draft:'Draft',scheduled:'Scheduled',open:'Open',drawing:'Drawing winners',ended:'Finished',publishing:'Publishing',deleting:'Deleting',cancelled:'Cancelled'};
export const giveawayDuration=ms=>{const minutes=Math.max(0,Math.round(ms/60000)),days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60),rest=minutes%60;return [days?`${days}d`:'',hours?`${hours}h`:'',rest?`${rest}m`:''].filter(Boolean).join(' ')||'0m';};
const prizeTotal=g=>Object.values(g.quantities).reduce((a,b)=>a+b,0);
const prizes=g=>Object.entries(g.quantities).filter(([,n])=>n).map(([p,n])=>`${n} × **${giveawayPlans[p]}**`).join('\n');
const field=(data,id)=>data.components?.flatMap(c=>[c.component,...(c.components||[])]).find(c=>c?.custom_id===id)?.value??'';
const input=(id,label,value,max=3)=>({type:18,label,component:{type:4,custom_id:id,style:1,required:true,value:String(value),max_length:max}});
export function parseGiveaway(values){
 const quantities={};for(const p of Object.keys(giveawayPlans)){if(!/^\d{1,2}$/.test(String(values[p])))throw Error('Use whole prize quantities from 0 to 25.');const n=Number(values[p]);if(n>25)throw Error('Each prize quantity must be 0 to 25.');quantities[p]=n;}
 const total=Object.values(quantities).reduce((a,b)=>a+b,0);if(total<1||total>50)throw Error('Choose between 1 and 50 total prizes.');
 if(!/^\d{1,5}$/.test(String(values.minutes))||Number(values.minutes)<5||Number(values.minutes)>43200)throw Error('Duration must be 5 to 43200 minutes.');
 return {quantities,duration:Number(values.minutes)*60000};
}
export function parsePublishTime(value,now=Date.now()){
 const raw=String(value).trim();let at;
 const delay=raw.match(/^(\d{1,5})\s*(m|h|d)?$/i);
 if(delay)at=now+Number(delay[1])*({m:60000,h:3600000,d:86400000}[(delay[2]||'m').toLowerCase()]);
 else if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/.test(raw))at=Date.parse(raw);
 else {const local=raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/);if(local){const stamp=Date.UTC(...[Number(local[1]),Number(local[2])-1,...local.slice(3).map(Number)]),expected=local.slice(1).map(Number).join(','),fmt=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Riga',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});const matches=[2,3].map(offset=>stamp-offset*3600000).filter(t=>{const parts=Object.fromEntries(fmt.formatToParts(t).map(x=>[x.type,x.value]));return ['year','month','day','hour','minute'].map(k=>Number(parts[k])).join(',')===expected;});if(matches.length===1)at=matches[0];}}
 if(!Number.isFinite(at)||at<now+60000||at>now+30*86400000)throw Error('Choose a time 1 minute to 30 days ahead. Use minutes, 2h, or YYYY-MM-DD HH:mm (Riga).');return at;
}
export function drawOrder(entries,rng=randomInt){const result=[...new Set(entries)];for(let n=result.length-1;n>0;n--){const j=rng(n+1);[result[n],result[j]]=[result[j],result[n]];}return result;}
export function giveawayAdmin(notice='',selected){
 const s=store.data.giveawaySettings||{},chosen=selected&&get(selected),g=chosen?.status==='ended'?null:chosen,active=records().filter(x=>['open','drawing','publishing'].includes(x.status));
 const components=[{type:10,content:`**Giveaway channel**\n${s.channel?`<#${s.channel}>`:'Not selected'}\nNew giveaways are posted here.`},row({type:8,custom_id:'giveaway:channel',channel_types:[0],min_values:1,max_values:1,placeholder:'Giveaway text channel',...(s.channel?{default_values:[{id:s.channel,type:'channel'}]}:{})}),{type:10,content:`**Required giveaway role**\n${s.role?`<@&${s.role}>`:'Not selected'}\nRequired when entering and when winners are drawn.`},row({type:6,custom_id:'giveaway:role',min_values:1,max_values:1,placeholder:'Role required to join',...(s.role?{default_values:[{id:s.role,type:'role'}]}:{})}),row(button('Giveaway','create',3),{type:2,style:2,label:'Back',custom_id:'admin:page:functions'})];
 const recent=records().filter(g=>g.status!=='ended').sort((a,b)=>Number(['draft','scheduled','open','drawing','publishing','deleting'].includes(b.status))-Number(['draft','scheduled','open','drawing','publishing','deleting'].includes(a.status))||b.created-a.created).slice(0,25);if(recent.length)components.push(row({type:3,custom_id:'giveaway:select',placeholder:'Manage or inspect a giveaway',options:recent.map(x=>({label:`${stateLabels[x.status]||x.status} | ${prizeTotal(x)} ${prizeTotal(x)===1?'prize':'prizes'}`,description:`${Object.entries(x.quantities).filter(([,n])=>n).map(([p,n])=>`${p} x${n}`).join(' | ')} | ${x.id}`.slice(0,100),value:x.id,default:x.id===selected}))}));
 if(g){components.push({type:14,divider:true,spacing:1},{type:10,content:`### ${stateLabels[g.status]||g.status} giveaway
${prizes(g)}

**Channel** <#${g.channel}>
**Entry role** <@&${g.role}>
**Duration** ${giveawayDuration(g.duration||g.ends-g.created)}
**Entries** ${entryCount(g)}${g.publishAt?`
**Publishes** <t:${Math.floor(g.publishAt/1000)}:F> | <t:${Math.floor(g.publishAt/1000)}:R>`:''}${g.ends?`
**${g.status==='ended'?'Closed':'Ends'}** <t:${Math.floor((g.ended||g.ends)/1000)}:F>`:''}${g.message?`

[Open giveaway message](https://discord.com/channels/${config.guildId}/${g.channel}/${g.message})`:''}
-# Reference: ${g.id}${g.missingPanel&&!g.message?' · Public message deleted.':''}${g.lastError?'\n\n\u26a0\ufe0f An update could not be completed. Check the channel permissions and try again.':''}`});
 const controls=[];if(['draft','scheduled'].includes(g.status))controls.push(button('Publish now',`publish:${g.id}`,3),button('Set publish time',`schedule:${g.id}`,1));if(g.status==='open')controls.push(button('Draw winners early',`early:${g.id}`,1),button('Cancel giveaway',`cancel:${g.id}`,4));if(g.status==='ended'&&g.winners?.some(w=>w.dmError))controls.push(button('Retry winner DMs',`retry-dm:${g.id}`,1));if(g.status==='publishing')controls.push(button('Recover posted panel',`recover:${g.id}`,1));if(g.status!=='deleting')controls.push(button('Delete giveaway',`delete:${g.id}`,4));if(controls.length)components.push(row(...controls));}

 return adminCard({title:'Functions / Giveaways',description:`Create a draft, choose when to publish, then manage the giveaway here.\n\n**Live** ${active.length}/5   |   **Scheduled** ${records().filter(x=>x.status==='scheduled').length}   |   **Drafts** ${records().filter(x=>x.status==='draft').length}${notice?'\n\n'+notice:''}`,color:0xd7263d,components});
}
function giveawayAccent(g){
 const postedAt=x=>snowflake(x.message)?Number((BigInt(x.message)>>22n)+1420070400000n):x.message?(x.created||0):Date.now();
 const newest=[...records().filter(x=>x.id!==g.id),g].filter(x=>['open','drawing','ended'].includes(x.status)&&(x.message||x.id===g.id)).sort((a,b)=>postedAt(b)-postedAt(a)||String(b.message||b.id).localeCompare(String(a.message||a.id)))[0];
 return newest?.id===g.id?0x2ecc71:0xd7263d;
}
export function giveawayPanel(g){
 const open=g.status==='open',ended=g.status==='ended',scheduled=g.status==='scheduled',winners=g.winners||[];
 const prizeLines=Object.entries(g.quantities).filter(([,n])=>n).map(([p,n])=>`${p==='lifetime'?'\ud83d\udc8e':p==='pro'?'\u26a1':'\ud83d\udd11'} **${n} \u00d7 ${p==='lifetime'?'Lifetime':p==='pro'?'Pro':'Starter'}** \u00b7 ${p==='starter'?'7 days':p==='pro'?'30 days':'Permanent access'}`).join('\n');
 const planSet=['lifetime','pro','starter'].filter(p=>g.quantities[p]>0).join('-');
 const banner=ended?'giveaway-ended-owner-v1.png':!planSet||planSet==='lifetime-pro-starter'?'giveaway-owner-v1.png':`giveaway-${planSet}-owner-v1.png`;
 const components=[{type:12,items:[{media:{url:'https://lithium-exec.com/images/'+banner},description:ended?'Lithium giveaway ended':'Lithium Giveaways'}]}];
 if(scheduled)components.push({type:10,content:'## \ud83d\udd52 Upcoming giveaway\nA Lithium giveaway is on the way. Entries open at the time below.'},{type:14,divider:true,spacing:1},{type:10,content:`**What you can win**\n${prizeLines}`},{type:14,divider:true,spacing:1},{type:10,content:`**Starts** <t:${Math.floor(g.publishAt/1000)}:f> \u00b7 <t:${Math.floor(g.publishAt/1000)}:R>\n**Duration** ${giveawayDuration(g.duration)}\n**Required role** <@&${g.role}>`},row(button('Opens soon',`join:${g.id}`,2,true)));
 else if(ended)components.push({type:10,content:`## \ud83c\udfc6 Giveaway winners\n${winners.length?winners.map(w=>`<@${w.user}> \u00b7 **${giveawayPlans[w.plan]}**`).join('\n'):'No eligible entries.'}`});
 else components.push(
  {type:10,content:'## \ud83c\udf89 Feeling lucky?\nJoin for a chance to win Lithium access. Take a look at the prizes below and enter before the giveaway ends.'},
  {type:14,divider:true,spacing:1},
  {type:10,content:`**What you can win**\n${prizeLines}`},
  {type:14,divider:true,spacing:1},
  {type:10,content:open?`**How it works**\n\`1\` Have the <@&${g.role}> role\n\`2\` Press **Join giveaway** below - one entry per person\n\`3\` Winners are drawn automatically and receive their prize by DM`:'Entries are closed. Drawing the winners now.'},
  {type:10,content:`**Ends** <t:${Math.floor(g.ends/1000)}:f> \u00b7 <t:${Math.floor(g.ends/1000)}:R>\n**Entries** ${entryCount(g).toLocaleString('en-US')}`},
  row({...button(open?'Join giveaway':'Drawing winners',`join:${g.id}`,1,!open),emoji:{name:'\ud83c\udf89'}})
 );
 return {flags:32768,content:'',embeds:[],components:[{type:17,accent_color:giveawayAccent(g),components}],allowed_mentions:quiet};
}

const hasGiveawayButton=(components,id)=>(components||[]).some(c=>c.custom_id===id||hasGiveawayButton(c.components,id));

async function validateSetup(rest,s){
 if(!snowflake(s.channel)||!snowflake(s.role)||s.role===config.guildId)throw Error('Select a giveaway channel and a role other than @everyone.');
 const [ch,roles,bot]=await Promise.all([rest.get(Routes.channel(s.channel)),rest.get(Routes.guildRoles(config.guildId)),rest.get(Routes.guildMember(config.guildId,config.appId))]);
 if(ch.guild_id!==config.guildId||ch.type!==0||!roles.some(x=>x.id===s.role))throw Error('The saved channel or role is no longer available.');
 const perms=channelPermissions(roles,bot,ch),mask=1024n|2048n|16384n|65536n|131072n;if(perms===null||(perms&mask)!==mask)throw Error('Lithium needs View Channel, Send Messages, Embed Links, Read Message History and Mention @everyone in the giveaway channel.');
 return ch;
}
const reply=(rest,i,content)=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:4,data:{content,flags:64,allowed_mentions:quiet}}});
const defer=(rest,i,type=6)=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type,...(type===5?{data:{flags:64}}:{})}});
const finish=(rest,i,content,components=[])=>rest.patch(Routes.webhookMessage(config.appId,i.token),{body:typeof content==='string'?{content,components,allowed_mentions:quiet}:content});
const winnerNotice=async(g,w,issue=issueGiveawayPrize)=>{const key=await issue(g.id,w.user,w.plan);return {flags:32768,content:'',embeds:[],components:[{type:17,accent_color:0x2ecc71,components:[
 {type:12,items:[{media:{url:`https://lithium-exec.com/images/giveaway-${w.plan}-won-v1.png`},description:`You won Lithium ${giveawayPlans[w.plan]}`} ]},
 {type:10,content:`**Your activation key**
\`\`\`ansi
\u001b[0;32m${key}\u001b[0m
\`\`\``},
 {type:14,divider:true,spacing:1},
 {type:10,content:`**Activate your prize**
Open ${config.siteUrl}/dashboard, sign in with the account linked to this Discord, and paste your key into the redemption option.

This key belongs to your Discord account. Keep it private.
-# Giveaway: \`${g.id}\``}
 ]}],allowed_mentions:quiet};};

const update=(rest,i,notice='',selected)=>rest.patch(Routes.webhookMessage(config.appId,i.token),{body:giveawayAdmin(notice,selected)});
function detachPanel(g){
 g.missingPanel=g.message;delete g.message;delete g.lastError;g.dirty=false;
 // A deleted preview needs explicit owner publication. Live draws and awards continue.
 if(['scheduled','publishing'].includes(g.status)){
  g.status='draft';delete g.publishAt;delete g.ends;delete g.previewPosting;
 }
}
async function repaint(rest,g){
 if(!g.message)return;
 const body=giveawayPanel(g);
 try{await rest.patch(Routes.channelMessage(g.channel,g.message),{body});}
 catch(e){if(e.code!==10008)throw e;detachPanel(g);return;}
 g.publicAccent=body.components[0].accent_color;g.publicVersion=13;g.dirty=false;g.lastPaint=Date.now();delete g.lastError;}
async function scheduledPreview(rest,g){
 if(g.message)return;
 await validateSetup(rest,g);
 if(g.previewPosting){const messages=await rest.get(Routes.channelMessages(g.channel),{query:new URLSearchParams({limit:'100'})}),found=messages.filter(m=>m.author?.id===config.appId&&hasGiveawayButton(m.components,`giveaway:join:${g.id}`));if(found.length!==1)throw Error('Cannot safely locate the upcoming giveaway. Check its channel before deleting or retrying.');g.message=found[0].id;delete g.previewPosting;await store.save();return;}
 g.previewPosting=true;try{await store.save();}catch(e){delete g.previewPosting;throw e;}
 const body=giveawayPanel(g),message=await rest.post(Routes.channelMessages(g.channel),{body:{...body,nonce:`upcoming-${g.id}`,enforce_nonce:true}});g.message=message.id;delete g.previewPosting;g.publicVersion=13;g.publicAccent=body.components[0].accent_color;g.dirty=false;g.lastPaint=Date.now();await store.save();
}
async function saveOpenGiveaway(g){
 const id=stageAudit(store,{event_id:auditId('giveaway-open:'+g.id),category:'giveaways',action:'giveaway.published',actor:config.appId,resource:g.id,detail:{created_by:g.creator,channel_id:g.channel,quantities:g.quantities,ends_at:g.ends}});
 g.status='open';try{await store.save();}catch(e){g.status='publishing';unstageAudit(store,id);throw e;}
}
async function recover(rest,g){const messages=g.message?[await rest.get(Routes.channelMessage(g.channel,g.message))]:await rest.get(Routes.channelMessages(g.channel),{query:new URLSearchParams({limit:'100'})});const found=messages.filter(m=>m.author?.id===config.appId&&hasGiveawayButton(m.components,`giveaway:join:${g.id}`));if(found.length!==1)throw Error('Cannot safely locate a unique posted giveaway. Cancel this draft before creating another.');g.message=found[0].id;await rest.patch(Routes.channelMessage(g.channel,g.message),{body:giveawayPanel({...g,status:'open'})});await saveOpenGiveaway(g);await giveawayPings(rest,g);}

async function giveawayPings(rest,g){
 // Existing live giveaways only acquire an end notification; old results never ping again.
 if(!g.pings){if(!['open','drawing'].includes(g.status))return;g.pings={start:{done:true},end:{}};try{await store.save();}catch(e){delete g.pings;safeLog('[giveaway-ping-state]',e);return;}}
 const link=`https://discord.com/channels/${config.guildId}/${g.channel}/${g.message||g.missingPanel}`;
 for(const kind of ['start','end']){let p=g.pings[kind];if(!p||p.done||(!g.message&&!p.sending))continue;const ready=kind==='start'?g.status==='open':g.status==='ended';if(!ready&&!p.sending)continue;
 const users=[...new Set((g.winners||[]).map(w=>w.user))],content=kind==='start'?`@everyone\n${link}`:`${users.map(user=>`<@${user}>`).join(' ')}\n${link}`;
 try{
  if(kind==='end'&&!users.length){p.done=true;await store.save();continue;}
  if(!p.sending){p.sending=true;try{await store.save();}catch(e){delete p.sending;throw e;}
   const message=await rest.post(Routes.channelMessages(g.channel),{body:{content,nonce:`g${kind==='start'?'s':'e'}-${g.id}`,enforce_nonce:true,allowed_mentions:kind==='start'?{parse:['everyone'],users:[],roles:[]}:{parse:[],users,roles:[]}}});p.message=message.id;
   // Always attempt deletion even if persisting the returned message ID fails.
   try{await store.save();}finally{try{await rest.delete(Routes.channelMessage(g.channel,p.message));}catch(e){if(e.status!==404)throw e;}}
  }else if(p.message){try{await rest.delete(Routes.channelMessage(g.channel,p.message));}catch(e){if(e.status!==404)throw e;}}
  else{const recent=await rest.get(Routes.channelMessages(g.channel),{query:new URLSearchParams({limit:'100'})});for(const message of recent.filter(m=>m.author?.id===config.appId&&m.content===content)){try{await rest.delete(Routes.channelMessage(g.channel,message.id));}catch(e){if(e.status!==404)throw e;}}}
  p.done=true;delete p.message;delete p.sending;delete p.error;await store.save();
 }catch(e){p.error=true;safeLog('[giveaway-ping]',e);}
 }
}

async function publishGiveaway(rest,g){
 if(!['draft','scheduled'].includes(g.status))throw Error('This giveaway has already been published.');
 if(records().filter(x=>['open','drawing','publishing'].includes(x.status)).length>=5)throw Error('At most 5 giveaways can run at once.');
 if(g.previewPosting)await scheduledPreview(rest,g);
 await validateSetup(rest,g);if(g.message){const existing=await rest.get(Routes.channelMessage(g.channel,g.message));if(existing.author?.id!==config.appId)throw Error('Giveaway message ownership mismatch');}const old={...g};g.pings??={start:{},end:{}};g.status='publishing';g.ends=Date.now()+g.duration;delete g.publishAt;try{await store.save();}catch(e){Object.assign(g,old);throw e;}
 if(g.message)await rest.patch(Routes.channelMessage(g.channel,g.message),{body:giveawayPanel({...g,status:'open'})});else{const message=await rest.post(Routes.channelMessages(g.channel),{body:giveawayPanel({...g,status:'open'})});g.message=message.id;}await saveOpenGiveaway(g);await giveawayPings(rest,g);
}
async function deleteGiveaway(rest,g,actor=config.appId){
 if(!g.message&&(g.wasPublishing||g.previewPosting)){const messages=await rest.get(Routes.channelMessages(g.channel),{query:new URLSearchParams({limit:'100'})});const found=messages.filter(m=>m.author?.id===config.appId&&hasGiveawayButton(m.components,`giveaway:join:${g.id}`));if(found.length>1)throw Error('Multiple giveaway messages found; check this channel.');if(found.length)g.message=found[0].id;}
 for(const ping of Object.values(g.pings||{})){if(ping.message){try{await rest.delete(Routes.channelMessage(g.channel,ping.message));}catch(e){if(e.status!==404)throw e;}}}
 if(g.message){try{const m=await rest.get(Routes.channelMessage(g.channel,g.message));if(m.author?.id!==config.appId)throw Error('Giveaway message ownership mismatch');await rest.delete(Routes.channelMessage(g.channel,g.message));}catch(e){if(e.status!==404)throw e;}}
 await recordAudit({event_id:auditId('giveaway-delete:'+g.id),category:'giveaways',action:'giveaway.deleted',actor,resource:g.id,detail:{channel_id:g.channel,prior_status:g.status}});
 delete store.data.giveaways[g.id];try{await store.save();}catch(e){store.data.giveaways[g.id]=g;throw e;}
}
export async function finishGiveaway(rest,g,rng=randomInt){
 if(g.status==='open'){if(g.ends>Date.now())return;g.pings??={start:{done:true},end:{}};g.status='drawing';g.drawCandidates=drawOrder(g.entries,rng);g.drawCursor=0;g.winners=[];g.drawSlots=['lifetime','pro','starter'].flatMap(plan=>Array(g.quantities[plan]).fill(plan));await store.save();}
 if(g.status!=='drawing')return;
 let checked=0;while(g.winners.length<g.drawSlots.length&&g.drawCursor<g.drawCandidates.length&&checked<10){
  const user=g.drawCandidates[g.drawCursor];let member;try{member=await rest.get(Routes.guildMember(config.guildId,user));}catch(e){if(e.status!==404)throw e;}
  g.drawCursor++;checked++;if(member&&!member.user?.bot&&member.roles?.includes(g.role))g.winners.push({user,plan:g.drawSlots[g.winners.length],claimed:false});
 }
 if(g.winners.length>=g.drawSlots.length||g.drawCursor>=g.drawCandidates.length){const auditEntry=stageAudit(store,{event_id:auditId('giveaway-draw:'+g.id),category:'giveaways',action:'giveaway.drawn',resource:g.id,detail:{entry_count:g.entries.length,winners:g.winners.map(w=>({user:w.user,plan:w.plan})),quantities:g.quantities}});g.status='ended';g.ended=Date.now();g.dirty=true;try{await store.save();}catch(e){g.status='drawing';g.dirty=false;unstageAudit(store,auditEntry);throw e;}g.entryCount=g.entries.length;g.entries=[];delete g.drawCandidates;delete g.drawSlots;delete g.drawCursor;await repaint(rest,g);await store.save();await giveawayPings(rest,g);}else await store.save();
}
async function notifyWinners(rest,g,issue=issueGiveawayPrize){
 let sent=0;for(const w of g.winners||[]){
 const receipt=receipts.get(g.id+':'+w.user),freshReceipt=receipt&&receipt.expires>Date.now(),needsDM=(!w.dmMessage||w.noticeVersion!==7)&&((w.dmAttempts||0)<3||w.dmMessage&&!w.dmError)&&(w.dmMessage&&w.noticeVersion!==7|| (w.dmAfter||0)<=Date.now())&&sent<3;
 if(!freshReceipt&&!needsDM)continue;
 let notice;try{notice=await winnerNotice(g,w,issue);}catch(e){w.dmError=true;w.dmAttempts=(w.dmAttempts||0)+1;w.dmAfter=Date.now()+300000;await store.save();safeLog('[giveaway-prize-delivery]',e);continue;}
 if(receipt){receipts.delete(g.id+':'+w.user);if(freshReceipt)await rest.patch(Routes.webhookMessage(config.appId,receipt.token),{body:notice}).catch(e=>safeLog('[giveaway-private-notice]',e));}
 if(!needsDM)continue;sent++;w.dmAttempts=(w.dmAttempts||0)+1;w.dmAfter=Date.now()+300000;
 try{const channel=w.dmChannel?{id:w.dmChannel}:await rest.post(Routes.userChannels(),{body:{recipient_id:w.user}});let message=w.dmMessage?{id:w.dmMessage}:null;
 if(!message){const recent=await rest.get(Routes.channelMessages(channel.id),{query:new URLSearchParams({limit:'30'})});message=recent.find(m=>m.author?.id===config.appId&&(m.content?.includes(`Giveaway: \`${g.id}\``)||JSON.stringify(m.components||[]).includes(`Giveaway: \`${g.id}\``)||m.components?.some(r=>r.components?.some(b=>b.custom_id===`giveaway:claim:${g.id}:${w.user}`))));}
 if(message){try{await rest.patch(Routes.channelMessage(channel.id,message.id),{body:notice});}catch(e){if(e.status!==404)throw e;message=null;}}if(!message)message=await rest.post(Routes.channelMessages(channel.id),{body:notice});w.dmChannel=channel.id;w.dmMessage=message.id;w.noticeVersion=7;delete w.dmError;}catch(e){w.dmError=true;safeLog('[giveaway-winner-dm]',e);}await store.save();
 }
}
export async function tickGiveaways(rest,services={}){if(stopped||tickBusy)return;tickBusy=true;try{await serial(async()=>{for(const g of records()){try{if(['cancelled','deleting'].includes(g.status)){g.status='deleting';await deleteGiveaway(rest,g);continue;}if(g.status==='scheduled'&&(!g.message||g.previewPosting))await scheduledPreview(rest,g);if(g.status==='scheduled'&&g.publishAt<=Date.now()){if(records().filter(x=>['open','drawing','publishing'].includes(x.status)).length>=5)continue;await publishGiveaway(rest,g);}if(g.status==='publishing'){await recover(rest,g);}if(g.status==='drawing'||g.status==='open'&&g.ends<=Date.now())await finishGiveaway(rest,g);if(g.status==='ended')await notifyWinners(rest,g,services.issuePrize);await giveawayPings(rest,g);if(g.message&&(g.dirty||g.lastError||g.publicVersion!==13||g.publicAccent!==giveawayAccent(g))&&Date.now()-(g.lastPaint||0)>10000){await repaint(rest,g);await store.save();}}catch(e){if(e.code===10008&&g.message&&['scheduled','publishing'].includes(g.status)){
 detachPanel(g);await store.save().catch(error=>safeLog('[giveaway-save]',error));continue;
}g.lastError=true;safeLog('[giveaway-worker]',e);}}});}finally{tickBusy=false;}}
export function startGiveaways(rest){stopped=false;timer=setInterval(()=>void tickGiveaways(rest).catch(e=>safeLog('[giveaway-tick]',e)),15000);timer.unref();}
export async function stopGiveaways(){stopped=true;clearInterval(timer);await queue;}
export async function handleGiveaway(rest,i,services={}){
 const action=i.data?.custom_id;if(![3,5].includes(i.type)||!action?.startsWith('giveaway:'))return false;
 const [,verb,id,claimant]=action.split(':'),actor=i.member?.user?.id??i.user?.id;
 if(!actor||i.guild_id!==config.guildId&&!(verb==='claim'&&!i.guild_id))return true;
 if(['join','claim'].includes(verb)){
  const g=get(id),privateClaim=verb==='claim'&&claimant===actor&&((i.guild_id===config.guildId&&i.channel_id===g?.channel&&(i.message?.flags&64)&&i.message?.author?.id===config.appId)||!i.guild_id&&g?.winners?.some(w=>w.user===actor&&w.dmChannel===i.channel_id&&w.dmMessage===i.message?.id));if(!g||!privateClaim&&(verb==='claim'||i.channel_id!==g.channel||i.message?.id!==g.message)){await reply(rest,i,'This giveaway is no longer available.');return true;}
  const clickKey=actor+':'+verb;if((clicks.get(clickKey)||0)>Date.now()-2000){await reply(rest,i,'Please wait a moment before trying again.');return true;}for(const [k,t]of clicks)if(t<Date.now()-60000)clicks.delete(k);if(clicks.size>=10000){await reply(rest,i,'Giveaways are busy. Please try shortly.');return true;}clicks.set(clickKey,Date.now());
  await defer(rest,i,5);
  try{await serial(async()=>{
   if(verb==='join'){
    if(g.status==='scheduled'){await finish(rest,i,`Entries have not opened yet. This giveaway starts <t:${Math.floor(g.publishAt/1000)}:R>.`);return;}
    if(g.status==='ended'){const winner=g.winners?.find(w=>w.user===actor);if(winner){const notice=await winnerNotice(g,winner,services.issuePrize);await finish(rest,i,notice);}else await finish(rest,i,'This giveaway has ended. You did not win this time.');return;}if(g.status!=='open'||g.ends<=Date.now()){await finish(rest,i,'This giveaway has ended.');return;}
    if(i.member.user.bot||!i.member.roles?.includes(g.role)){await finish(rest,i,`**Role required**\nYou need <@&${g.role}> to enter this giveaway.`);return;}
    if(g.entries.includes(actor)){await finish(rest,i,`**You are already entered.**\nYour entry is saved. Results will be announced <t:${Math.floor(g.ends/1000)}:R>.`);return;}
    if(g.entries.length>=5000){await finish(rest,i,'This giveaway has reached its entry limit.');return;}
    g.entries.push(actor);g.dirty=true;try{await store.save();}catch(e){g.entries=g.entries.filter(x=>x!==actor);throw e;}await finish(rest,i,`**You're in.**\nYour entry is saved. Winners will be drawn <t:${Math.floor(g.ends/1000)}:R> and receive their prize privately.\n-# Keep the required role until the draw. Good luck!`);for(const [k,r]of receipts)if(r.expires<Date.now())receipts.delete(k);if(receipts.size<25000)receipts.set(g.id+':'+actor,{token:i.token,expires:Date.now()+14*60000});
   }else{
    const winner=g.status==='ended'&&g.winners?.find(x=>x.user===actor);if(!winner){await finish(rest,i,'Only a winner of this giveaway can claim a prize.');return;}
    await finish(rest,i,await winnerNotice(g,winner,services.issuePrize));winner.claimed=true;await store.save();
   }
  });}catch(e){safeLog('[giveaway-entry]',e);await finish(rest,i,'Could not complete this action. Please retry; your prize will not be duplicated.');}return true;
 }
 if(!isOwner(actor)){await reply(rest,i,'Only the bot owner can manage giveaways.');return true;}
 if(verb==='schedule'){
 const g=get(id);if(!g||!['draft','scheduled'].includes(g.status)){await reply(rest,i,'Only unpublished giveaways can be scheduled.');return true;}
 for(const [key,f]of forms)if(f.expires<Date.now())forms.delete(key);if(forms.size>=50){await reply(rest,i,'Too many forms are open. Try again shortly.');return true;}
 const nonce=randomBytes(12).toString('hex');forms.set(nonce,{actor,channel:i.channel_id,message:i.message?.id,expires:Date.now()+300000,giveaway:id});
 await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:9,data:{custom_id:'giveaway:schedule-form:'+nonce,title:'Schedule giveaway (Riga time)',components:[{type:18,label:'Delay or publish date/time',description:'30 = 30 minutes; 2h; or 2026-12-05 18:00 (Riga). Up to 30 days ahead.',component:{type:4,custom_id:'when',style:1,required:true,max_length:40}}]}}});return true;
 }
 if(verb==='create'){
  if(!store.data.giveawaySettings?.channel||!store.data.giveawaySettings?.role){await reply(rest,i,'Select the giveaway channel and role first.');return true;}
  for(const [key,f]of forms)if(f.expires<Date.now())forms.delete(key);if(forms.size>=50){await reply(rest,i,'Too many forms are open. Try again shortly.');return true;}
  const nonce=randomBytes(12).toString('hex');forms.set(nonce,{actor,channel:i.channel_id,message:i.message?.id,expires:Date.now()+300000});
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:9,data:{custom_id:'giveaway:form:'+nonce,title:'Create giveaway',components:[input('starter','Starter prizes (0–25)',0,2),input('pro','Pro prizes (0–25)',0,2),input('lifetime','Lifetime prizes (0–25)',0,2),input('minutes','Duration in minutes (5–43200)',60,5)]}}});return true;
 }
 await defer(rest,i);let notice='',selected;
 try{await serial(async()=>{
  store.data.giveaways??={};
  if(['channel','role'].includes(verb)){
   const value=i.data.values?.[0];if(!snowflake(value)||verb==='role'&&value===config.guildId)throw Error('Choose a valid channel and a role other than @everyone.');
   if(verb==='channel'){const c=await rest.get(Routes.channel(value));if(c.guild_id!==config.guildId||c.type!==0)throw Error('Choose a text channel in this server.');}else if(!(await rest.get(Routes.guildRoles(config.guildId))).some(r=>r.id===value))throw Error('Choose a role in this server.');
   const before=store.data.giveawaySettings;store.data.giveawaySettings={...before,[verb]:value};try{await store.save();}catch(e){store.data.giveawaySettings=before;throw e;}notice='Giveaway '+verb+' saved.';
  }else if(verb==='form'){
   const f=forms.get(id);if(!f||f.actor!==actor||f.channel!==i.channel_id||f.message!==i.message?.id||f.expires<Date.now())throw Error('This form expired. Open Giveaway again.');forms.delete(id);
   const parsed=parseGiveaway(Object.fromEntries(['starter','pro','lifetime','minutes'].map(k=>[k,field(i.data,k)]))),s=store.data.giveawaySettings;await validateSetup(rest,s);
   if(records().length>=500)throw Error('The saved giveaway limit is reached. Delete an old giveaway first.');
   const ref=randomBytes(8).toString('hex'),g={id:ref,channel:s.channel,role:s.role,...parsed,created:Date.now(),status:'draft',entries:[],creator:actor};store.data.giveaways[ref]=g;try{await store.save();}catch(e){delete store.data.giveaways[ref];throw e;}selected=ref;notice='Draft saved. Publish now or set a publish time below; nothing has been posted.';
  }else if(verb==='publish'){
   const g=get(id);if(!g)throw Error('Select a saved giveaway.');await publishGiveaway(rest,g);selected=id;notice='Giveaway published. Its duration starts now.';
  }else if(verb==='schedule-form'){
   const f=forms.get(id);if(!f||f.actor!==actor||f.channel!==i.channel_id||f.message!==i.message?.id||f.expires<Date.now()||!f.giveaway)throw Error('This schedule form expired.');forms.delete(id);const g=get(f.giveaway);if(!g||!['draft','scheduled'].includes(g.status))throw Error('This giveaway has already been published.');const publishAt=parsePublishTime(field(i.data,'when'));const old={status:g.status,publishAt:g.publishAt,dirty:g.dirty},hadPreview=!!g.message;g.status='scheduled';g.publishAt=publishAt;g.dirty=true;try{await store.save();}catch(e){Object.assign(g,old);throw e;}await scheduledPreview(rest,g);if(hadPreview){await repaint(rest,g);await store.save();}selected=g.id;notice='Upcoming giveaway posted. Entries open at the scheduled time; its duration starts then.';
  }else if(verb==='select'){selected=i.data.values?.[0];}
  else if(['cancel','delete','early'].includes(verb)){
   const g=get(id);if(!g||g.status==='deleting'||verb==='early'&&g.status!=='open'||verb==='cancel'&&!['open','publishing'].includes(g.status))throw Error('This action is not available.');const label=verb==='early'?'Draw winners now?':'Delete giveaway?';await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:adminCard({title:label,description:verb==='early'?'Close entries and randomly draw winners immediately?':'Remove this saved giveaway and its channel message? Any keys already claimed remain valid. Unclaimed prizes will no longer be accessible.',components:[row(button(verb==='early'?'Yes, draw now':'Yes, delete',`${verb}-yes:${id}`,4),button('Back','select-one:'+id))]})});return;
  }else if(['cancel-yes','delete-yes'].includes(verb)){
   const g=get(id);if(!g)throw Error('This giveaway no longer exists.');g.wasPublishing=g.status==='publishing';g.status='deleting';await store.save();await deleteGiveaway(rest,g,actor);notice='Giveaway and its posted message deleted.';
  }else if(verb==='early-yes'){
   const g=get(id);if(!g||g.status!=='open')throw Error('This giveaway is not open.');const old=g.ends;g.ends=Date.now();try{await store.save();}catch(e){g.ends=old;throw e;}await finishGiveaway(rest,g);selected=id;notice='Entries closed. Drawing winners now.';
  }else if(verb==='retry-dm'){const g=get(id);if(!g||g.status!=='ended')throw Error('This giveaway has not ended.');for(const w of g.winners||[])if(!w.dmMessage||w.noticeVersion!==7){w.dmAttempts=0;w.dmAfter=0;}await store.save();await notifyWinners(rest,g);selected=id;notice='Winner message delivery retried.';}else if(verb==='select-one'){selected=id;}
  else if(verb==='recover'){const g=get(id);if(!g||g.status!=='publishing')throw Error('No interrupted publication to recover.');await recover(rest,g);selected=id;notice='Existing giveaway panel recovered.';}
  else if(verb!=='home')throw Error('Unknown giveaway action.');
  await update(rest,i,notice,selected);
 });}catch(e){safeLog('[giveaway-admin]',e);await update(rest,i,'Could not save this action. Check the channel/role, limits and bot permissions. Refresh before retrying.',selected);}
 return true;
}
