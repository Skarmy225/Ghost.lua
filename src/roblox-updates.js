import {createHash} from 'node:crypto';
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
const next=fn=>{const job=queue.then(fn);queue=job.catch(()=>{});return job;};
const settings=()=>({enabled:false,channel:'',platforms:['Windows'],upcoming:false,seen:[],baselines:[],...store.data.robloxUpdates});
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
 const selected=records.filter(r=>state.platforms.includes(r.platform));
 for(const platform of state.platforms)if(!selected.some(r=>r.feed==='current'&&r.platform===platform))throw new Error('A selected platform is missing from the source.');
 return selected;
}
export function robloxUpdateCard(records){
 return {embeds:records.map(r=>({
  color:r.feed==='future'?0xf1c40f:0x2ecc71,
  title:r.feed==='future'?'An upcoming Roblox update has been detected!':'A Roblox update has been detected!',
  description:r.feed==='future'?'A build has appeared on Roblox’s upcoming channel. It may change before release.':'Roblox has just updated! This version is now being used by players.',
  fields:[
   ...(r.build.startsWith('version-')?[{name:'Version hash',value:`\`${r.build}\``}]:[]),
   {name:'Version',value:`\`${r.version}\``},
   {name:'Platform',value:r.platform},
  ],
  footer:{text:'Roblox updates · WEAO'},timestamp:new Date(r.timestamp*1000).toISOString(),
 })),allowed_mentions:{parse:[]}};
}
async function validateChannel(rest,id){
 if(!snowflake(id))throw new Error('Select a channel first.');
 const [channel,roles,bot]=await Promise.all([rest.get(Routes.channel(id)),rest.get(Routes.guildRoles(config.guildId)),rest.get(Routes.guildMember(config.guildId,config.appId))]);
 if(channel.guild_id!==config.guildId||![0,5].includes(channel.type))throw new Error('Select a text or announcement channel in this server.');
 const permissions=channelPermissions(roles,bot,channel),required=1024n|2048n|16384n|65536n;
 if(permissions===null||(permissions&required)!==required)throw new Error('Lithium needs View Channel, Send Messages, Embed Links and Read Message History.');
}
async function save(state,actor){
 const old=store.data.robloxUpdates;
 const audit=actor?stageAudit(store,{category:'admin',action:'roblox_updates.settings_changed',actor,before:old?{enabled:old.enabled,channel:old.channel,platforms:old.platforms,upcoming:old.upcoming}:null,after:{enabled:state.enabled,channel:state.channel,platforms:state.platforms,upcoming:state.upcoming}}):null;
 store.data.robloxUpdates=structuredClone(state);
 try{await store.save();}catch(e){store.data.robloxUpdates=old;if(audit)unstageAudit(store,audit);throw e;}
}
function baseline(state,records){
 for(const r of records){if(!state.baselines.includes(scope(r))){state.baselines.push(scope(r));state.seen.push(identity(r));}}
 state.seen=[...new Set(state.seen)].slice(-512);
}
function delivered(state,pending,message){
 state.seen=[...new Set([...state.seen,...pending.keys])].slice(-512);
 state.lastPosted={channel:pending.channel,message};delete state.pending;
}
export async function checkRobloxUpdates(rest,{fetcher=fetch}={}){
 const state=structuredClone(settings());if(!state.enabled||!state.channel)return;
 // Persist intent before delivery. A restart can recover a confirmed post or pause for inspection.
 if(state.pending){
  const messages=await rest.get(Routes.channelMessages(state.pending.channel),{query:new URLSearchParams({limit:'100'})});
  const found=messages.find(m=>m.author?.id===config.appId&&String(m.nonce)===state.pending.nonce);
  if(!found){lastError='Delivery uncertain. Check the channel, then skip the uncertain update below. Nothing was resent.';return;}
  delivered(state,state.pending,found.id);await save(state);
 }
 lastAttempt=Date.now();const records=relevant(await snapshot(selectedFeeds(state),fetcher),state);
 const oldBaselines=JSON.stringify(state.baselines);baseline(state,records);
 if(JSON.stringify(state.baselines)!==oldBaselines)await save(state);
 const changed=records.filter(r=>!state.seen.includes(identity(r)));if(!changed.length)return;
 await validateChannel(rest,state.channel);
 const keys=changed.map(identity),nonce='rv'+createHash('sha256').update(state.channel+':'+keys.join('|')).digest('hex').slice(0,22);
 state.pending={channel:state.channel,keys,nonce};await save(state);
 const message=await rest.post(Routes.channelMessages(state.channel),{body:{...robloxUpdateCard(changed),nonce,enforce_nonce:true}});
 delivered(state,state.pending,message.id);await save(state);
}
const button=(label,action,style=2)=>({type:2,style,label,custom_id:'roblox:'+action});
export function robloxUpdatesAdmin(notice=''){
 const state=settings();
 const versions=feeds.map(feed=>({name:feedLabels[feed]+' versions',value:latest[feed]?.map(r=>`**${r.platform}** · ${r.version}\n\`${r.build}\` · <t:${r.timestamp}:R>`).join('\n')||'Use Check versions to load.'}));
 return adminCard({title:'Functions / Roblox updates',description:'Track Roblox releases separately from Lithium website updates. Setup never posts old versions or pings members.',color:state.enabled?0x2ecc71:0xd7263d,fields:[
  {name:'Delivery',value:`${state.enabled?'On':'Off'} · ${state.channel?`<#${state.channel}>`:'Channel not set'}\nPlatforms: ${state.platforms.join(', ')} · Upcoming alerts: ${state.upcoming?'On':'Off'}`},
  {name:'Source',value:'WEAO · checked every five minutes while enabled. Upcoming builds can change before release; they do not prove Lithium compatibility.'},
  ...versions,{name:'Status',value:lastError||(!lastCheck?'Not checked yet':`Last successful check <t:${Math.floor(lastCheck/1000)}:R>`)},
  ...(state.pending?[{name:'Delivery paused',value:'A post may already exist. Check the destination before skipping it; skipping will not post anything.'}]:[]),
  ...(notice?[{name:'Result',value:notice}]:[])
 ],components:[
  {type:10,content:'**Roblox updates channel**\nNew selected-platform releases will be posted here.'},
  {type:1,components:[{type:8,custom_id:'roblox:channel',placeholder:'Roblox updates channel',channel_types:[0,5],min_values:1,max_values:1,...(state.channel?{default_values:[{id:state.channel,type:'channel'}]}:{})}]},
  {type:10,content:'**Tracked platforms**\nChoose which platforms receive automatic posts.'},
  {type:1,components:[{type:3,custom_id:'roblox:platforms',placeholder:'Tracked platforms',min_values:1,max_values:4,options:platforms.map(p=>({label:p,value:p,default:state.platforms.includes(p)}))}]},
  {type:1,components:[button('Test released','test-released',3),button('Test upcoming','test-upcoming',1)]},
  {type:1,components:[button(state.enabled?'Tracker: On':'Tracker: Off','toggle',state.enabled?3:4),button(state.upcoming?'Upcoming: On':'Upcoming: Off','upcoming',state.upcoming?3:2),button('Check versions','check',1),...(state.pending?[button('Skip uncertain update','skip',4)]:[]),{type:2,style:2,label:'Back',custom_id:'admin:page:functions'}]}
 ]});
}
export async function handleRobloxUpdates(rest,i){
 if(i.type!==3||!i.data?.custom_id?.startsWith('roblox:'))return false;
 const callback=Routes.interactionCallback(i.id,i.token);
 if(i.guild_id!==config.guildId||!isOwner(i.member?.user?.id)){await rest.post(callback,{body:{type:4,data:{content:'Only bot owners can manage Roblox updates.',flags:64,allowed_mentions:{parse:[]}}}});return true;}
 const previewFeed=i.data.custom_id==='roblox:test-released'?'current':i.data.custom_id==='roblox:test-upcoming'?'future':null;
 if(previewFeed){
  // A new private interaction response leaves the shared admin panel and delivery state untouched.
  await rest.post(callback,{body:{type:5,data:{flags:64}}});let body;
  try{await next(async()=>{
   const state=settings();
   const records=latest[previewFeed]&&Date.now()-latestAt[previewFeed]<60000?latest[previewFeed]:
    (await manualSnapshot(['current','future'])).filter(r=>r.feed===previewFeed);
   const selected=records.filter(r=>state.platforms.includes(r.platform));
   body=selected.length?{...robloxUpdateCard(selected),content:'Private preview · nothing was posted to your updates channel.',flags:64}:
    {content:previewFeed==='future'?'WEAO does not provide upcoming builds for the selected platforms. Select Windows or Mac to preview an upcoming update.':'Current versions are unavailable for the selected platforms.',flags:64,allowed_mentions:{parse:[]}};
  });}catch(e){if(e.retryAfter)retryAt=Date.now()+e.retryAfter*1000;safeLog('[roblox-preview]',e);body={content:'Preview unavailable. The source may be cooling down or unavailable; try again in a minute. Nothing was posted.',flags:64,allowed_mentions:{parse:[]}};}
  await rest.patch(Routes.webhookMessage(config.appId,i.token),{body});return true;
 }
 await rest.post(callback,{body:{type:6}});let notice;
 try{await next(async()=>{
  const action=i.data.custom_id.slice(7),state=structuredClone(settings());
  if(action==='check'){
   if(Date.now()<retryAt||lastAttempt&&Date.now()-lastAttempt<60000){notice='The source was just checked or is cooling down. Its latest result is shown above.';return;}
   await manualSnapshot(feeds);notice='Current, upcoming and previous versions loaded. Nothing was posted.';return;
  }
  if(action==='skip'&&state.pending){delivered(state,state.pending,null);await save(state,i.member.user.id);lastError='';notice='Uncertain update skipped. Nothing was posted.';return;}
  if(action==='toggle'&&state.enabled){state.enabled=false;await save(state,i.member.user.id);notice='Tracker paused.';return;}
  if(state.pending)throw new Error('Resolve the uncertain delivery before changing setup.');
  if(action==='channel'){const id=i.data.values?.[0];await validateChannel(rest,id);state.channel=id;state.baselines=[];notice='Channel saved. Nothing was posted.';}
  else if(action==='platforms'){
   const values=i.data.values;if(!Array.isArray(values)||!values.length||values.length>4||new Set(values).size!==values.length||values.some(p=>!platforms.includes(p)))throw new Error('Choose at least one valid platform.');
   state.platforms=platforms.filter(p=>values.includes(p));state.baselines=state.baselines.filter(s=>state.platforms.includes(s.split(':')[1]));notice='Platforms saved. Existing builds on newly selected platforms will be skipped.';
  }else if(action==='upcoming'){state.upcoming=!state.upcoming;state.baselines=state.baselines.filter(s=>!s.startsWith('future:'));notice='Upcoming-build alerts '+(state.upcoming?'enabled. Existing builds will be skipped.':'disabled.');}
  else if(action==='toggle'){
   if(Date.now()<retryAt)throw new Error('The version source is cooling down. Try later.');
   await validateChannel(rest,state.channel);const records=relevant(await manualSnapshot(selectedFeeds(state)),state);
   state.enabled=true;state.baselines=[];baseline(state,records);notice='Tracker enabled. Current versions were saved as the baseline; only future changes will post.';
  }else throw new Error('Unknown Roblox updates control.');
  await save(state,i.member.user.id);
 });}catch(e){if(e.retryAfter)retryAt=Date.now()+e.retryAfter*1000;safeLog('[roblox-settings]',e);notice='Not changed. '+(e.retryAfter?'WEAO is rate-limiting requests; the tracker will wait.':'Check channel permissions and the version source, or resolve any uncertain delivery.');}
 await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:robloxUpdatesAdmin(notice)});return true;
}
export function startRobloxUpdates(rest){
 if(timer)return;stopped=false;
 const tick=()=>{void next(async()=>{if(stopped||!settings().enabled||Date.now()<retryAt)return;try{await checkRobloxUpdates(rest);}catch(e){retryAt=Date.now()+(e.retryAfter||300)*1000;lastError='Could not check or deliver updates. Waiting before a safe retry.';safeLog('[roblox-updates]',e);}});};
 tick();timer=setInterval(tick,300000);timer.unref();
}
export function stopRobloxUpdates(){stopped=true;clearInterval(timer);timer=undefined;return queue;}
