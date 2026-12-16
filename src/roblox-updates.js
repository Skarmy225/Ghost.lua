import {createHash,randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {adminCard} from './admin-layout.js';
import {channelPermissions} from './setup-ui.js';
import {stageAudit,unstageAudit} from './audit-log.js';
import {readBounded,safeLog,snowflake} from './security.js';

export const robloxVersionSource='https://weao.xyz/api/versions/';
const platforms=['Windows','Mac','Android','iOS'],feeds=['current','future','past'];
const feedLabels={current:'Live',future:'Upcoming',past:'Previous'};
let timer,queue=Promise.resolve(),latest={},latestAt={},lastCheck=0,lastAttempt=0,retryAt=0,lastError='',stopped=true;
const testPostedAt={};
const bannerName='roblox-update-owner.png',bannerData=readFileSync(new URL('../assets/roblox-update-owner.png',import.meta.url));
const next=fn=>{const job=queue.then(fn);queue=job.catch(()=>{});return job;};
const settings=()=>({enabled:false,channel:'',platforms:['Windows'],upcoming:true,pingEveryone:true,upcomingRole:'',seen:[],baselines:[],...store.data.robloxUpdates,...(!store.data.robloxUpdates?.panelMode?{upcoming:true,pingEveryone:true}:{})});
const scope=r=>`${r.feed}:${r.platform}`;
const identity=r=>`${scope(r)}:${r.build}`;
const selectedFeeds=state=>state.upcoming?['current','future']:['current'];

export function decodeRobloxVersions(data,feed){
 if(!feeds.includes(feed)||!data||typeof data!=='object'||Array.isArray(data))throw new Error('Invalid Roblox feed.');
 const records=[];
 for(const platform of platforms){
  if(!(platform in data))continue;
  const build=data[platform],desktop=platform==='Windows'||platform==='Mac';
  if(typeof build!=='string'||!(desktop?/^version-[a-f0-9]{16,64}$/:/^\d{1,4}(?:\.\d{1,10}){2,3}$/).test(build))throw new Error('Invalid Roblox build.');
  const meta=data[platform+'Response'];let version=build;
  if(meta?.version!==undefined){if(typeof meta.version!=='string'||!/^\d{1,4}(?:\.\d{1,10}){2,3}$/.test(meta.version))throw new Error('Invalid Roblox version.');version=meta.version;}
  const stamp=meta?.timestamp;
  const date=data[platform+'Date'];
  const timestamp=stamp===undefined?(typeof date==='string'&&date.length<=80?Date.parse(date)/1000:NaN):stamp;
  if(!Number.isSafeInteger(timestamp)||timestamp<946684800||timestamp>4102444800)throw new Error('Invalid Roblox update date.');
  records.push({feed,platform,build,version,timestamp});
 }
 if(!records.length)throw new Error('Empty Roblox version feed.');
 return records;
}
export async function fetchRobloxVersions(feed='current',fetcher=fetch){
 if(!feeds.includes(feed))throw new Error('Unknown Roblox feed.');
 const r=await fetcher(robloxVersionSource+feed,{redirect:'error',signal:AbortSignal.timeout(6000),headers:{'User-Agent':'WEAO-3PService',accept:'application/json'}});
 const raw=(await readBounded(r,65536)).toString('utf8');
 if(r.status===429){
  let seconds=Number(r.headers.get('retry-after'));
  if(!seconds){try{seconds=JSON.parse(raw).rateLimitInfo?.remainingTime;}catch{}}
  const error=new Error('WEAO rate limit; waiting before retry.');error.retryAfter=Math.max(300,Math.min(3600,Number(seconds)||300));throw error;
 }
 if(!r.ok)throw new Error('Roblox version source unavailable.');
 return decodeRobloxVersions(JSON.parse(raw),feed);
}
async function snapshot(names,fetcher=fetch){
 const batches=await Promise.all(names.map(name=>fetchRobloxVersions(name,fetcher)));
 for(let n=0;n<names.length;n++){latest[names[n]]=batches[n];latestAt[names[n]]=Date.now();}
 lastCheck=Date.now();lastError='';return batches.flat();
}
async function manualSnapshot(names){
 if(Date.now()<retryAt)throw new Error('The source is cooling down.');
 if(names.every(name=>latest[name]&&Date.now()-latestAt[name]<60000))return names.flatMap(name=>latest[name]);
 if(lastAttempt&&Date.now()-lastAttempt<60000)throw new Error('Wait one minute before checking the source again.');
 lastAttempt=Date.now();return snapshot(names);
}
function relevant(records,state){
 const selected=records.filter(r=>state.platforms.includes(r.platform)&&selectedFeeds(state).includes(r.feed));
 for(const platform of state.platforms)if(!selected.some(r=>r.feed==='current'&&r.platform===platform))throw new Error('A selected platform is missing from the source.');
 for(const platform of state.platforms.filter(p=>['Windows','Mac'].includes(p)))if(state.upcoming&&!selected.some(r=>r.feed==='future'&&r.platform===platform))throw new Error('Upcoming platform data is missing from the source.');
 return selected;
}
const upcomingRecords=records=>records.filter(r=>r.feed==='future'&&!records.some(live=>live.feed==='current'&&live.platform===r.platform&&live.build===r.build));
export function robloxUpdateCard(records){
 const live=records.filter(r=>r.feed==='current'),upcoming=upcomingRecords(records);
 const detail=(r,future=false)=>({type:10,content:`### ${r.platform}\n**Release** \`${r.version}\`${future?' · not live yet':''}${r.build.startsWith('version-')?`\n-# \`${r.build}\``:''}\n**Date** ${future?'Spotted':'Released'} <t:${r.timestamp}:R>`});
 const download=r=>({type:2,style:5,label:'Download',url:r.platform==='Windows'?'https://setup.rbxcdn.com/RobloxPlayerInstaller.exe':r.platform==='Mac'?'https://setup.rbxcdn.com/mac/Roblox.dmg':'https://www.roblox.com/download'});
 const divider=()=>({type:14,divider:true,spacing:1});
 const currentCard={type:17,accent_color:0x2ecc71,components:[
  {type:12,items:[{media:{url:`attachment://${bannerName}`},description:'Roblox updated. A new version is live for players. Download the latest Roblox client below.'}]},divider(),
  ...live.flatMap((r,n)=>[...(n?[divider()]:[]),{type:9,components:[detail(r)],accessory:download(r)}]),
 ]};
 const upcomingCard={type:17,accent_color:0xf1c40f,components:[
  {type:10,content:'## 🟡 Upcoming Roblox update\nA new build is on the upcoming channel. It can still change before release.'},divider(),
  ...upcoming.flatMap((r,n)=>[...(n?[divider()]:[]),detail(r,true)]),
 ]};
 return {flags:32768,content:'',embeds:[],attachments:[{id:0,filename:bannerName}],components:[currentCard,...(upcoming.length?[upcomingCard]:[])],allowed_mentions:{parse:[]}};
}
export function robloxUpdateMessage(records){return {body:robloxUpdateCard(records),files:[{name:bannerName,data:bannerData,contentType:'image/png'}]};}

async function validateChannel(rest,id,ping=false){
 if(!snowflake(id))throw new Error('Select a channel first.');
 const [channel,roles,bot]=await Promise.all([rest.get(Routes.channel(id)),rest.get(Routes.guildRoles(config.guildId)),rest.get(Routes.guildMember(config.guildId,config.appId))]);
 if(channel.guild_id!==config.guildId||![0,5].includes(channel.type))throw new Error('Select a text or announcement channel in this server.');
 const permissions=channelPermissions(roles,bot,channel),required=1024n|2048n|16384n|65536n|(ping?131072n:0n);
 if(permissions===null||(permissions&required)!==required)throw new Error('Lithium needs View/Send, Embed Links, Read Message History'+(ping?' and Mention @everyone.':'.'));
}
async function validateUpcomingRole(rest,id){
 if(!snowflake(id)||id===config.guildId)throw new Error('Choose an upcoming-alert role, not @everyone.');
 const roles=await rest.get(Routes.guildRoles(config.guildId)),role=roles.find(r=>r.id===id);
 if(!role||role.managed)throw new Error('Choose an existing non-managed role in this server.');return role;
}
async function save(state,actor){
 const old=store.data.robloxUpdates;
 const audit=actor?stageAudit(store,{category:'admin',action:'roblox_updates.settings_changed',actor,before:old?{enabled:old.enabled,channel:old.channel,platforms:old.platforms,upcoming:old.upcoming,pingEveryone:old.pingEveryone,upcomingRole:old.upcomingRole}:null,after:{enabled:state.enabled,channel:state.channel,platforms:state.platforms,upcoming:state.upcoming,pingEveryone:state.pingEveryone,upcomingRole:state.upcomingRole}}):null;
 store.data.robloxUpdates=structuredClone(state);
 try{await store.save();}catch(e){store.data.robloxUpdates=old;if(audit)unstageAudit(store,audit);throw e;}
}
function baseline(state,records){
 for(const r of records){if(!state.baselines.includes(scope(r))){state.baselines.push(scope(r));state.seen.push(identity(r));}}
 state.seen=[...new Set(state.seen)].slice(-512);
}
function delivered(state,pending,message){
 if(pending.kind==='panel')state.panel={channel:pending.channel,message,hash:pending.hash};
 else{state.seen=[...new Set([...state.seen,...(pending.keys||[])])].slice(-512);if(message&&pending.kind==='notification')(state.alertCleanup??=[]).push({channel:pending.channel,message});}
 delete state.pending;
}
async function removeAlert(rest,state,item,confirmed=false){
 const {channel,message}=item;
 if(!snowflake(channel)||!snowflake(message)||message===state.panel?.message||message===state.retiredPanel?.message)return true;
 const route=Routes.channelMessage(channel,message);
 try{
  if(!confirmed){
   const old=await rest.get(route);
   const [heading,details,url,...extra]=(old.content||'').split('\n');
   const live=heading==='@everyone'&&details?.startsWith('🟢 **Roblox updated** · ');
   const upcoming=/^<@&\d+>$/.test(heading)&&details?.startsWith('🟡 **Upcoming Roblox update detected** · ');
   const names=details?.split(' · ')[1]?.split(', ');
   if(!names||details.split(' · ').length!==2||!names.every(name=>platforms.includes(name)))return true;
   const prefix=`https://discord.com/channels/${config.guildId}/${channel}/`;
   if(old.author?.id!==config.appId||!(live||upcoming)||extra.length||!url?.startsWith(prefix)||!snowflake(url.slice(prefix.length)))return true;
  }
  await rest.delete(route);
  return true;
 }catch(e){if(e.status===404)return true;safeLog('[roblox-alert-cleanup]',e);return false;}
}
async function retryAlerts(rest,state){
 // Legacy trackers also used lastPosted for the persistent panel before panelMode.
 const legacy=state.panelMode&&state.lastPosted;
 if(!legacy&&!state.alertCleanup?.length)return;
 const items=state.alertCleanup||[],remaining=[];
 if(legacy){items.push(legacy);delete state.lastPosted;}
 for(const item of items)if(!await removeAlert(rest,state,item))remaining.push(item);
 if(legacy||remaining.length!==items.length){state.alertCleanup=remaining;await save(state);}
}
async function confirmDelivery(rest,state,message){
 const alert=state.pending.kind==='notification';
 delivered(state,state.pending,message);
 // Commit deduplication and the cleanup ID together before removing nonce evidence.
 await save(state);
 if(alert&&await removeAlert(rest,state,state.alertCleanup.at(-1),true)){
  state.alertCleanup.pop();await save(state);
 }
}
export async function checkRobloxUpdates(rest,{fetcher=fetch,records:supplied}={}){
 const state=structuredClone(settings());await retryAlerts(rest,state);if(!state.enabled||!state.channel)return;
 // Persist intent before delivery. A restart can recover a confirmed post or pause for inspection.
 if(state.pending){
  const messages=await rest.get(Routes.channelMessages(state.pending.channel),{query:new URLSearchParams({limit:'100'})});
  const found=messages.find(m=>m.author?.id===config.appId&&String(m.nonce)===state.pending.nonce);
  if(!found){lastError='Delivery uncertain. Check the channel, then use Resume after checking. Nothing was resent.';return;}
  await confirmDelivery(rest,state,found.id);
 }
 lastAttempt=Date.now();const records=relevant(supplied??await snapshot(selectedFeeds(state),fetcher),state);
 // Switch the old announcement stream to a persistent panel without announcing historical versions.
 const migrating=!state.panelMode;if(migrating){state.panelMode=1;state.baselines=[];}
 const oldBaselines=JSON.stringify(state.baselines);baseline(state,records);
 if(JSON.stringify(state.baselines)!==oldBaselines)await save(state);
 const changed=[...records.filter(r=>r.feed==='current'),...upcomingRecords(records)].filter(r=>!state.seen.includes(identity(r)));
 await validateChannel(rest,state.channel);
 const payload=robloxUpdateMessage(records),body=payload.body,hash=createHash('sha256').update(JSON.stringify(body)).digest('hex');
 if(migrating&&!state.panel&&state.lastPosted?.channel===state.channel&&snowflake(state.lastPosted.message))state.panel={channel:state.channel,message:state.lastPosted.message,hash:''};
 if(state.panel){
  try{
   const message=await rest.get(Routes.channelMessage(state.panel.channel,state.panel.message));
   if(message.author?.id!==config.appId)throw new Error('Saved panel is not owned by Lithium.');
   if(state.panel.channel!==state.channel)throw new Error('Panel destination changed; move the panel using setup.');
   if(state.panel.hash!==hash){await rest.patch(Routes.channelMessage(state.channel,state.panel.message),payload);state.panel.hash=hash;await save(state);}
  }catch(e){if(e.status!==404)throw e;delete state.panel;await save(state);}
 }
 if(!state.panel){
  const nonce='rp'+randomBytes(11).toString('hex');state.pending={kind:'panel',channel:state.channel,nonce,hash};await save(state);
  const message=await rest.post(Routes.channelMessages(state.channel),{body:{...body,nonce,enforce_nonce:true},files:payload.files});
  await confirmDelivery(rest,state,message.id);
 }
 if(state.retiredPanel){
  try{const old=await rest.get(Routes.channelMessage(state.retiredPanel.channel,state.retiredPanel.message));if(old.author?.id!==config.appId)throw new Error('Previous panel is not owned by Lithium.');await rest.delete(Routes.channelMessage(state.retiredPanel.channel,state.retiredPanel.message));delete state.retiredPanel;await save(state);}catch(e){if(e.status===404){delete state.retiredPanel;await save(state);}else{lastError='Current panel works; the previous panel could not be removed. Check its channel permissions.';safeLog('[roblox-old-panel]',e);}}
 }
 if(!changed.length)return;
 for(const feed of ['current','future']){
  const updates=changed.filter(r=>r.feed===feed);if(!updates.length)continue;
  const keys=updates.map(identity),live=feed==='current';
  if(live?!state.pingEveryone:!state.upcomingRole){state.seen=[...new Set([...state.seen,...keys])].slice(-512);await save(state);continue;}
  if(live)await validateChannel(rest,state.channel,true);
  else{const role=await validateUpcomingRole(rest,state.upcomingRole);await validateChannel(rest,state.channel,!role.mentionable);}
  const nonce='rn'+createHash('sha256').update(state.channel+':'+keys.join('|')).digest('hex').slice(0,22);
  state.pending={kind:'notification',channel:state.channel,keys,nonce};await save(state);
  const content=`${live?'@everyone':`<@&${state.upcomingRole}>`}\n${live?'🟢 **Roblox updated**':'🟡 **Upcoming Roblox update detected**'} · ${updates.map(r=>r.platform).join(', ')}\nhttps://discord.com/channels/${config.guildId}/${state.channel}/${state.panel.message}`;
  const message=await rest.post(Routes.channelMessages(state.channel),{body:{content,nonce,enforce_nonce:true,allowed_mentions:live?{parse:['everyone'],users:[],roles:[]}:{parse:[],users:[],roles:[state.upcomingRole]}}});
  await confirmDelivery(rest,state,message.id);
 }
}
const button=(label,action,style=2)=>({type:2,style,label,custom_id:'roblox:'+action});
export function robloxUpdatesAdmin(notice=''){
 const state=settings();
 const versions=feeds.map(feed=>({name:feedLabels[feed]+' versions',value:latest[feed]?.map(r=>`**${r.platform}** · ${r.version}\n\`${r.build}\` · <t:${r.timestamp}:R>`).join('\n')||'Use Check versions to load.'}));
 return adminCard({title:'Functions / Roblox updates',description:'One panel updates in place. Separate alerts notify @everyone for live releases and only the selected role for upcoming builds. Setup, previews and unchanged checks never ping.',color:state.enabled?0x2ecc71:0xd7263d,fields:[
  {name:'Delivery',value:`${state.enabled?'On':'Off'} · ${state.channel?`<#${state.channel}>`:'Channel not set'}\nPlatforms: ${state.platforms.join(', ')} · Upcoming: ${state.upcoming?'On':'Off'} · Live @everyone: ${state.pingEveryone?'On':'Off'}\nUpcoming alerts: ${state.upcomingRole?`<@&${state.upcomingRole}>`:'Choose a role below; upcoming alerts are not sent until selected.'}${state.panel?`\n[Open version panel](https://discord.com/channels/${config.guildId}/${state.panel.channel}/${state.panel.message})`:''}`},
  {name:'Source',value:'WEAO · checked every five minutes while enabled. Upcoming builds can change before release; they do not prove Lithium compatibility.'},
  ...versions,{name:'Status',value:lastError||(!lastCheck?'Not checked yet':`Last successful check <t:${Math.floor(lastCheck/1000)}:R>`)},
  ...(state.pending?[{name:'Delivery paused',value:'A panel or alert may already exist. Check the destination before resuming; resuming skips an uncertain alert or allows a fresh panel.'}]:[]),
  ...(notice?[{name:'Result',value:notice}]:[])
 ],components:[
  {type:10,content:'**Roblox updates channel**\nThe panel and separate alerts appear here. Live @everyone alerts require Mention @everyone permission.'},
  {type:1,components:[{type:8,custom_id:'roblox:channel',placeholder:'Roblox updates channel',channel_types:[0,5],min_values:1,max_values:1,...(state.channel?{default_values:[{id:state.channel,type:'channel'}]}:{})}]},
  {type:10,content:'**Tracked platforms**\nChoose which platforms receive automatic posts.'},
  {type:1,components:[{type:3,custom_id:'roblox:platforms',placeholder:'Tracked platforms',min_values:1,max_values:4,options:platforms.map(p=>({label:p,value:p,default:state.platforms.includes(p)}))}]},
  {type:10,content:'**Upcoming alert role**\nOnly this role is pinged for upcoming builds. Make it mentionable or give Lithium Mention @everyone permission.'},
  {type:1,components:[{type:6,custom_id:'roblox:role',placeholder:'Role for upcoming alerts',min_values:0,max_values:1,...(state.upcomingRole?{default_values:[{id:state.upcomingRole,type:'role'}]}:{})}]},
  {type:1,components:[button('Test released','test-released',3),button('Test upcoming','test-upcoming',1),button('Refresh panel','refresh',1),...(state.pending?[button('Resume after checking','skip',4)]:[]),{type:2,style:2,label:'Back',custom_id:'admin:page:functions'}]},
  {type:1,components:[button(state.enabled?'Tracker: On':'Tracker: Off','toggle',state.enabled?3:4),button(state.upcoming?'Upcoming: On':'Upcoming: Off','upcoming',state.upcoming?3:2),button(state.pingEveryone?'Live @everyone: On':'Live @everyone: Off','pings',state.pingEveryone?3:2),button('Check versions','check',1)]}
 ]});
}
export async function handleRobloxUpdates(rest,i){
 if(i.type!==3||!i.data?.custom_id?.startsWith('roblox:'))return false;
 const callback=Routes.interactionCallback(i.id,i.token);
 if(i.guild_id!==config.guildId||!isOwner(i.member?.user?.id)){await rest.post(callback,{body:{type:4,data:{content:'Only bot owners can manage Roblox updates.',flags:64,allowed_mentions:{parse:[]}}}});return true;}
 const previewFeed=i.data.custom_id==='roblox:test-released'?'current':i.data.custom_id==='roblox:test-upcoming'?'future':null;
 if(previewFeed){
  // Post the real layout to the configured channel without changing delivery state or sending alerts.
  await rest.post(callback,{body:{type:6}});let notice;
  try{await next(async()=>{
   const state=settings();
   await validateChannel(rest,state.channel);
   if(Date.now()-(testPostedAt[previewFeed]||0)<10000){notice='Wait a few seconds before posting this test again.';return;}
   const names=selectedFeeds(state);
   const records=names.every(feed=>latest[feed]&&Date.now()-latestAt[feed]<60000)?names.flatMap(feed=>latest[feed]):await manualSnapshot(names);
   const selected=relevant(records,state);
   if(previewFeed==='future'&&!state.upcoming){notice='Enable upcoming tracking before testing the upcoming panel.';return;}
   if(!selected.some(r=>r.feed===previewFeed)){notice=previewFeed==='future'?'WEAO does not provide upcoming builds for the selected platforms. Select Windows or Mac to test an upcoming update.':'Current versions are unavailable for the selected platforms.';return;}
   testPostedAt[previewFeed]=Date.now();
   const payload=robloxUpdateMessage(selected);
   await rest.post(Routes.channelMessages(state.channel),{...payload,body:{...payload.body,nonce:i.id,enforce_nonce:true}});
   notice='Panel posted in the updates channel.';
  });}catch(e){if(e.retryAfter)retryAt=Date.now()+e.retryAfter*1000;safeLog('[roblox-preview]',e);notice='Could not confirm the test post. Check the updates channel and bot permissions before trying again.';}
  await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:robloxUpdatesAdmin(notice)});return true;
 }
 await rest.post(callback,{body:{type:6}});let notice;
 try{await next(async()=>{
  const action=i.data.custom_id.slice(7),state=structuredClone(settings());
  if(action==='check'){
   if(Date.now()<retryAt||lastAttempt&&Date.now()-lastAttempt<60000){notice='The source was just checked or is cooling down. Its latest result is shown above.';return;}
   await manualSnapshot(feeds);notice='Current, upcoming and previous versions loaded. Nothing was posted.';return;
  }
  if(action==='skip'&&state.pending){if(state.pending.kind==='panel')delete state.pending;else delivered(state,state.pending,null);await save(state,i.member.user.id);lastError='';notice='Resumed after your channel check. No alert was resent.';return;}
  if(action==='toggle'&&state.enabled){state.enabled=false;await save(state,i.member.user.id);notice='Tracker paused.';return;}
  if(state.pending)throw new Error('Resolve the uncertain delivery before changing setup.');
  if(action==='refresh'){
   if(!state.enabled)throw new Error('Enable the tracker first.');const records=await manualSnapshot(selectedFeeds(state));await checkRobloxUpdates(rest,{records});notice='Version panel refreshed. Only genuinely new builds can trigger an alert.';return;
  }
  if(action==='channel'){const id=i.data.values?.[0];await validateChannel(rest,id,state.enabled&&state.pingEveryone);if(state.panel&&state.panel.channel!==id){state.retiredPanel=state.panel;delete state.panel;}state.channel=id;state.baselines=[];notice='Channel saved. The panel will appear on the next enabled check; setup will not ping.';}
  else if(action==='role'){const id=i.data.values?.[0]||'';if(id)await validateUpcomingRole(rest,id);state.upcomingRole=id;notice=id?'Upcoming alerts will ping only the selected role.':'Upcoming role cleared. The panel still tracks builds, but upcoming alerts will not ping.';}
  else if(action==='platforms'){
   const values=i.data.values;if(!Array.isArray(values)||!values.length||values.length>4||new Set(values).size!==values.length||values.some(p=>!platforms.includes(p)))throw new Error('Choose at least one valid platform.');
   state.platforms=platforms.filter(p=>values.includes(p));state.baselines=state.baselines.filter(s=>state.platforms.includes(s.split(':')[1]));notice='Platforms saved. Existing builds on newly selected platforms will be skipped.';
  }else if(action==='upcoming'){state.upcoming=!state.upcoming;state.baselines=state.baselines.filter(s=>!s.startsWith('future:'));notice='Upcoming-build alerts '+(state.upcoming?'enabled. Existing builds will be skipped.':'disabled.');}
  else if(action==='pings'){state.pingEveryone=!state.pingEveryone;if(state.enabled&&state.pingEveryone)await validateChannel(rest,state.channel,true);notice=state.pingEveryone?'New builds will notify @everyone once.':'Everyone alerts paused; the version panel will still update.';}
  else if(action==='toggle'){
   if(Date.now()<retryAt)throw new Error('The version source is cooling down. Try later.');
   await validateChannel(rest,state.channel,state.pingEveryone);const records=relevant(await manualSnapshot(selectedFeeds(state)),state);
   state.enabled=true;state.panelMode=1;state.baselines=[];baseline(state,records);await save(state,i.member.user.id);await checkRobloxUpdates(rest,{records});notice='Version panel ready. Existing builds were baselined without a ping; new builds will update this panel.';return;
  }else throw new Error('Unknown Roblox updates control.');
  await save(state,i.member.user.id);
 });}catch(e){if(e.retryAfter)retryAt=Date.now()+e.retryAfter*1000;safeLog('[roblox-settings]',e);notice=e.retryAfter?'WEAO is rate-limiting requests; the tracker will wait.':'Could not finish. Check View/Send, Read History and Mention @everyone permissions, the source, or any uncertain delivery. Saved settings are retained.';}
 await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:robloxUpdatesAdmin(notice)});return true;
}
export function startRobloxUpdates(rest){
 if(timer)return;stopped=false;
 const tick=()=>{void next(async()=>{if(stopped||Date.now()<retryAt)return;try{await checkRobloxUpdates(rest);}catch(e){retryAt=Date.now()+(e.retryAfter||300)*1000;lastError='Could not check or deliver updates. Waiting before a safe retry.';safeLog('[roblox-updates]',e);}});};
 tick();timer=setInterval(tick,300000);timer.unref();
}
export function stopRobloxUpdates(){stopped=true;clearInterval(timer);timer=undefined;return queue;}
