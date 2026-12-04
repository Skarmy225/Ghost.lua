import {randomBytes,randomInt} from 'node:crypto';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {adminCard} from './admin-layout.js';
import {channelPermissions} from './setup-ui.js';
import {safeLog,snowflake} from './security.js';
import {issueGiveawayPrize} from './giveaway-prizes.js';

export const giveawayPlans={starter:'Starter · 7 days',pro:'Pro · 30 days',lifetime:'Lifetime'};
const quiet={parse:[]},forms=new Map(),clicks=new Map();let queue=Promise.resolve(),timer,stopped=true,tickBusy=false;
const serial=fn=>{const work=queue.then(fn);queue=work.catch(()=>{});return work;};
const button=(label,id,style=2,disabled=false)=>({type:2,style,label,custom_id:'giveaway:'+id,disabled});
const row=(...components)=>({type:1,components});
const records=()=>Object.values(store.data.giveaways||{});
const entryCount=g=>g.entryCount??g.entries.length;
const get=id=>store.data.giveaways?.[id];
const prizes=g=>Object.entries(g.quantities).filter(([,n])=>n).map(([p,n])=>`${n} × **${giveawayPlans[p]}**`).join('\n');
const field=(data,id)=>data.components?.flatMap(c=>[c.component,...(c.components||[])]).find(c=>c?.custom_id===id)?.value??'';
const input=(id,label,value,max=3)=>({type:18,label,component:{type:4,custom_id:id,style:1,required:true,value:String(value),max_length:max}});
export function parseGiveaway(values){
 const quantities={};for(const p of Object.keys(giveawayPlans)){if(!/^\d{1,2}$/.test(String(values[p])))throw Error('Use whole prize quantities from 0 to 25.');const n=Number(values[p]);if(n>25)throw Error('Each prize quantity must be 0 to 25.');quantities[p]=n;}
 const total=Object.values(quantities).reduce((a,b)=>a+b,0);if(total<1||total>50)throw Error('Choose between 1 and 50 total prizes.');
 if(!/^\d{1,5}$/.test(String(values.minutes))||Number(values.minutes)<5||Number(values.minutes)>43200)throw Error('Duration must be 5 to 43200 minutes.');
 return {quantities,duration:Number(values.minutes)*60000};
}
export function drawOrder(entries,rng=randomInt){const result=[...new Set(entries)];for(let n=result.length-1;n>0;n--){const j=rng(n+1);[result[n],result[j]]=[result[j],result[n]];}return result;}
export function giveawayAdmin(notice='',selected){
 const s=store.data.giveawaySettings||{},g=selected&&get(selected),active=records().filter(x=>['open','drawing','publishing'].includes(x.status));
 const components=[{type:10,content:`**Giveaway channel**\n${s.channel?`<#${s.channel}>`:'Not set'} — the public giveaway message is posted here.`},row({type:8,custom_id:'giveaway:channel',channel_types:[0],min_values:1,max_values:1,placeholder:'Giveaway text channel',...(s.channel?{default_values:[{id:s.channel,type:'channel'}]}:{})}),{type:10,content:`**Required giveaway role**\n${s.role?`<@&${s.role}>`:'Not set'} — only members with this role can join. It is checked again when drawing winners.`},row({type:6,custom_id:'giveaway:role',min_values:1,max_values:1,placeholder:'Role required to join',...(s.role?{default_values:[{id:s.role,type:'role'}]}:{})}),row(button('Giveaway','create',3),{type:2,style:2,label:'Back',custom_id:'admin:page:functions'})];
 const recent=records().sort((a,b)=>b.created-a.created).slice(0,25);if(recent.length)components.push(row({type:3,custom_id:'giveaway:select',placeholder:'Manage or inspect a giveaway',options:recent.map(x=>({label:`${x.id} · ${x.status} · ${entryCount(x)} entries`,value:x.id,default:x.id===selected}))}));
 if(g){components.push({type:10,content:`**${g.id} — ${g.status}**\n${prizes(g)}\nEntries: ${entryCount(g)}${g.ends?`\nEnds: <t:${Math.floor(g.ends/1000)}:F>`:''}${g.message?`\n[Open giveaway](https://discord.com/channels/${config.guildId}/${g.channel}/${g.message})`:''}${g.lastError?'\n⚠️ Update failed. The bot will retry; no extra winners are drawn.':''}`});if(g.status==='open')components.push(row(button('Cancel giveaway',`cancel:${g.id}`,4)));if(g.status==='publishing')components.push(row(button('Recover posted panel',`recover:${g.id}`,1),button('Cancel giveaway',`cancel:${g.id}`,4)));}
 return adminCard({title:'Functions / Giveaways',description:`Choose the destination and required role, then create a giveaway. Starter, Pro and Lifetime quantities are independent. Winners are drawn automatically; one prize per member.\nActive giveaways: ${active.length}/5${notice?'\n\n'+notice:''}`,color:0xd7263d,components});
}
export function giveawayPanel(g){
 const open=g.status==='open',ended=g.status==='ended',winners=g.winners||[];
 const description=[prizes(g),`**Required role:** <@&${g.role}>`,`**Entries:** ${entryCount(g)}`,open?`**Ends:** <t:${Math.floor(g.ends/1000)}:F> (<t:${Math.floor(g.ends/1000)}:R>)\nPress Join giveaway to enter. One entry and at most one prize per member.`:ended?'**Giveaway ended**':g.status==='cancelled'?'**Giveaway cancelled**':'**Drawing winners…**'];
 if(ended)description.push(winners.length?'**Winners**\n'+winners.map(w=>`<@${w.user}> — ${giveawayPlans[w.plan]}`).join('\n'):'No eligible entries. No prizes were issued.',`Prizes awarded: ${winners.length}/${Object.values(g.quantities).reduce((a,b)=>a+b,0)}.`,winners.length?'Winners: press Claim prize below. Your key is shown privately.':'');
 return {embeds:[{title:'🎉 Lithium giveaway',description:description.filter(Boolean).join('\n\n'),color:open?0xd7263d:ended?0x2ecc71:0x747f8d,footer:{text:'Giveaway '+g.id}}],components:[row(button(ended?'Giveaway ended':'Join giveaway',`join:${g.id}`,3,!open),...(ended&&winners.length?[button('Claim prize',`claim:${g.id}`,1)]:[]))],allowed_mentions:quiet};
}
async function validateSetup(rest,s){
 if(!snowflake(s.channel)||!snowflake(s.role)||s.role===config.guildId)throw Error('Select a giveaway channel and a role other than @everyone.');
 const [ch,roles,bot]=await Promise.all([rest.get(Routes.channel(s.channel)),rest.get(Routes.guildRoles(config.guildId)),rest.get(Routes.guildMember(config.guildId,config.appId))]);
 if(ch.guild_id!==config.guildId||ch.type!==0||!roles.some(x=>x.id===s.role))throw Error('The saved channel or role is no longer available.');
 const perms=channelPermissions(roles,bot,ch),mask=1024n|2048n|16384n|65536n;if(perms===null||(perms&mask)!==mask)throw Error('Lithium needs View Channel, Send Messages, Embed Links and Read Message History in the giveaway channel.');
 return ch;
}
const reply=(rest,i,content)=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:4,data:{content,flags:64,allowed_mentions:quiet}}});
const defer=(rest,i,type=6)=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type,...(type===5?{data:{flags:64}}:{})}});
const finish=(rest,i,content)=>rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content,allowed_mentions:quiet}});
const update=(rest,i,notice='',selected)=>rest.patch(Routes.webhookMessage(config.appId,i.token),{body:giveawayAdmin(notice,selected)});
async function repaint(rest,g){if(g.message)await rest.patch(Routes.channelMessage(g.channel,g.message),{body:giveawayPanel(g)});g.dirty=false;g.lastPaint=Date.now();delete g.lastError;}
async function recover(rest,g){const messages=await rest.get(Routes.channelMessages(g.channel),{query:new URLSearchParams({limit:'100'})});const found=messages.filter(m=>m.author?.id===config.appId&&m.components?.some(r=>r.components?.some(b=>b.custom_id===`giveaway:join:${g.id}`)));if(found.length!==1)throw Error('Cannot safely locate a unique posted giveaway. Cancel this draft before creating another.');g.message=found[0].id;g.status='open';await store.save();}
export async function finishGiveaway(rest,g,rng=randomInt){
 if(g.status==='open'){if(g.ends>Date.now())return;g.status='drawing';g.drawCandidates=drawOrder(g.entries,rng);g.drawCursor=0;g.winners=[];g.drawSlots=['lifetime','pro','starter'].flatMap(plan=>Array(g.quantities[plan]).fill(plan));await store.save();}
 if(g.status!=='drawing')return;
 let checked=0;while(g.winners.length<g.drawSlots.length&&g.drawCursor<g.drawCandidates.length&&checked<10){
  const user=g.drawCandidates[g.drawCursor];let member;try{member=await rest.get(Routes.guildMember(config.guildId,user));}catch(e){if(e.status!==404)throw e;}
  g.drawCursor++;checked++;if(member&&!member.user?.bot&&member.roles?.includes(g.role))g.winners.push({user,plan:g.drawSlots[g.winners.length],claimed:false});
 }
 if(g.winners.length>=g.drawSlots.length||g.drawCursor>=g.drawCandidates.length){g.status='ended';g.ended=Date.now();g.dirty=true;try{await store.save();}catch(e){g.status='drawing';g.dirty=false;throw e;}g.entryCount=g.entries.length;g.entries=[];delete g.drawCandidates;delete g.drawSlots;delete g.drawCursor;await repaint(rest,g);await store.save();}else await store.save();
}
export async function tickGiveaways(rest){if(stopped||tickBusy)return;tickBusy=true;try{await serial(async()=>{for(const g of records()){try{if(g.status==='publishing'){await recover(rest,g);}if(g.status==='drawing'||g.status==='open'&&g.ends<=Date.now())await finishGiveaway(rest,g);if(g.message&&(g.dirty||g.lastError)&&Date.now()-(g.lastPaint||0)>10000){await repaint(rest,g);await store.save();}}catch(e){g.lastError=true;safeLog('[giveaway-worker]',e);}}});}finally{tickBusy=false;}}
export function startGiveaways(rest){stopped=false;timer=setInterval(()=>void tickGiveaways(rest).catch(e=>safeLog('[giveaway-tick]',e)),15000);timer.unref();}
export async function stopGiveaways(){stopped=true;clearInterval(timer);await queue;}
export async function handleGiveaway(rest,i,services={}){
 const action=i.data?.custom_id;if(![3,5].includes(i.type)||!action?.startsWith('giveaway:'))return false;
 if(i.guild_id!==config.guildId||!i.member?.user)return true;
 const actor=i.member.user.id,[,verb,id]=action.split(':');
 if(['join','claim'].includes(verb)){
  const g=get(id);if(!g||i.channel_id!==g.channel||i.message?.id!==g.message){await reply(rest,i,'This giveaway panel is no longer available.');return true;}
  const clickKey=actor+':'+verb;if((clicks.get(clickKey)||0)>Date.now()-2000){await reply(rest,i,'Please wait a moment before trying again.');return true;}for(const [k,t]of clicks)if(t<Date.now()-60000)clicks.delete(k);if(clicks.size>=10000){await reply(rest,i,'Giveaways are busy. Please try shortly.');return true;}clicks.set(clickKey,Date.now());
  await defer(rest,i,5);
  try{await serial(async()=>{
   if(verb==='join'){
    if(g.status!=='open'||g.ends<=Date.now()){await finish(rest,i,'This giveaway has ended.');return;}
    if(i.member.user.bot||!i.member.roles?.includes(g.role)){await finish(rest,i,'You need the giveaway role to join.');return;}
    if(g.entries.includes(actor)){await finish(rest,i,'You are already entered.');return;}
    if(g.entries.length>=5000){await finish(rest,i,'This giveaway has reached its entry limit.');return;}
    g.entries.push(actor);g.dirty=true;try{await store.save();}catch(e){g.entries=g.entries.filter(x=>x!==actor);throw e;}await finish(rest,i,'You joined the giveaway. Good luck!');
   }else{
    const winner=g.status==='ended'&&g.winners?.find(x=>x.user===actor);if(!winner){await finish(rest,i,'Only a winner of this giveaway can claim a prize.');return;}
    const key=await (services.issuePrize||issueGiveawayPrize)(g.id,actor,winner.plan);await finish(rest,i,`You won **${giveawayPlans[winner.plan]}**!\nYour private key: \`${key}\`\nRedeem it on ${config.siteUrl}/dashboard using the website account linked to this Discord account. This key is bound to you. You can press Claim prize again to retrieve the same key.`);winner.claimed=true;await store.save();
   }
  });}catch(e){safeLog('[giveaway-entry]',e);await finish(rest,i,'Could not complete this action. Please retry; your prize will not be duplicated.');}return true;
 }
 if(!isOwner(actor)){await reply(rest,i,'Only the bot owner can manage giveaways.');return true;}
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
   if(records().length>=500)throw Error('The saved giveaway limit is reached. Contact the bot owner.');if(records().filter(x=>['open','drawing','publishing'].includes(x.status)).length>=5)throw Error('At most 5 giveaways can run at once.');
   const nonce=randomBytes(12).toString('hex');store.data.giveawayDrafts??={};for(const [key,d]of Object.entries(store.data.giveawayDrafts))if(d.expires<Date.now()||d.actor===actor)delete store.data.giveawayDrafts[key];store.data.giveawayDrafts[nonce]={actor,adminChannel:i.channel_id,adminMessage:i.message.id,expires:Date.now()+300000,...parsed,...s};await store.save();
   await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:adminCard({title:'Preview giveaway',description:`${prizes(parsed)}\n\nChannel: <#${s.channel}>\nRequired role: <@&${s.role}>\nDuration: ${parsed.duration/60000} minutes\nOne prize per winner. Keys are claimed privately.\nNothing is posted until you press Publish giveaway.`,components:[row(button('Publish giveaway','publish:'+nonce,3),button('Cancel','home'))]})});return;
  }else if(verb==='publish'){
   const d=store.data.giveawayDrafts?.[id];if(!d||d.actor!==actor||d.adminChannel!==i.channel_id||d.adminMessage!==i.message?.id||d.expires<Date.now())throw Error('This preview expired or was already published.');await validateSetup(rest,d);if(records().length>=500)throw Error('The saved giveaway limit is reached. Contact the bot owner.');if(records().filter(x=>['open','drawing','publishing'].includes(x.status)).length>=5)throw Error('At most 5 giveaways can run at once.');
   const ref=randomBytes(8).toString('hex'),g={id:ref,channel:d.channel,role:d.role,quantities:d.quantities,created:Date.now(),ends:Date.now()+d.duration,status:'publishing',entries:[],creator:actor};store.data.giveaways[ref]=g;delete store.data.giveawayDrafts[id];await store.save();
   const message=await rest.post(Routes.channelMessages(g.channel),{body:giveawayPanel({...g,status:'open'})});g.message=message.id;g.status='open';await store.save();selected=ref;notice='Giveaway published. Winners will be drawn automatically.';
  }else if(verb==='select'){selected=i.data.values?.[0];}
  else if(verb==='cancel'){
   const g=get(id);if(!g||!['open','publishing'].includes(g.status))throw Error('This giveaway cannot be cancelled.');await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:adminCard({title:'Cancel giveaway?',description:'Cancel this giveaway without drawing winners or issuing prizes?',components:[row(button('Yes, cancel','cancel-yes:'+id,4),button('Back','home'))]})});return;
  }else if(verb==='cancel-yes'){const g=get(id);if(!g||!['open','publishing'].includes(g.status))throw Error('This giveaway cannot be cancelled.');g.status='cancelled';g.entryCount=g.entries.length;g.entries=[];g.dirty=true;await store.save();await repaint(rest,g);selected=id;notice='Giveaway cancelled.';}
  else if(verb==='recover'){const g=get(id);if(!g||g.status!=='publishing')throw Error('No interrupted publication to recover.');await recover(rest,g);selected=id;notice='Existing giveaway panel recovered.';}
  else if(verb!=='home')throw Error('Unknown giveaway action.');
  await update(rest,i,notice,selected);
 });}catch(e){safeLog('[giveaway-admin]',e);await update(rest,i,'Could not save this action. Check the channel/role, limits and bot permissions. Refresh before retrying.',selected);}
 return true;
}
