import {createHash} from 'node:crypto';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {adminCard} from './admin-layout.js';
import {readBounded,safeLog,snowflake} from './security.js';
import {channelPermissions} from './setup-ui.js';

export const releaseSource='https://lithium-exec.com/changelog-data.js';
const releasePage='https://lithium-exec.com/#changelog';
let timer,queue=Promise.resolve(),latest=[],lastError='',lastCheck=0,lastTest=0,stopped=true;
const next=fn=>{const job=queue.then(fn);queue=job.catch(()=>{});return job;};
const settings=()=>store.data.releaseUpdates??{enabled:false,channel:'',seen:[],initialized:false};
const plain=(value,limit)=>typeof value==='string'&&value.trim().length>0&&value.length<=limit&&!/[\p{Cc}]/u.test(value);
export function decodeReleases(source){
 // This is data, never executable code. The website and bot share the same JSON-compatible array.
 const match=/^\s*window\.LITHIUM_CHANGELOG\s*=\s*(\[[\s\S]*\])\s*;?\s*$/.exec(source);
 if(!match)throw new Error('Invalid release feed.');
 const list=JSON.parse(match[1]);
 if(!Array.isArray(list)||list.length>100)throw new Error('Invalid release count.');
 const seen=new Set();
 return list.map(row=>{
  if(!row||!plain(row.version,40)||!/^[a-zA-Z0-9._-]+$/.test(row.version)||seen.has(row.version)||!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||!Number.isFinite(Date.parse(row.date))||new Date(row.date).toISOString().slice(0,10)!==row.date||!plain(row.title,180))throw new Error('Invalid release data.');
  seen.add(row.version);
  const {version,date,title,items,groups}=row;
  const validItems=list=>Array.isArray(list)&&list.length>0&&list.length<=100&&list.every(item=>plain(item,600));
  if(groups!==undefined){
   if(!Array.isArray(groups)||!groups.length||groups.length>25||groups.some(g=>!plain(g?.name,100)||!validItems(g.items)))throw new Error('Invalid release groups.');
   return {version,date,title,groups:groups.map(({name,items})=>({name,items}))};
  }
  if(!validItems(items))throw new Error('Invalid release items.');
  return {version,date,title,items};
 }).sort((a,b)=>a.date.localeCompare(b.date)||a.version.localeCompare(b.version,'en',{numeric:true}));
}
export async function fetchReleases(fetcher=fetch){
 const response=await fetcher(releaseSource,{redirect:'error',signal:AbortSignal.timeout(6000),headers:{accept:'application/javascript','cache-control':'no-cache'}});
 if(!response.ok)throw new Error('Release feed unavailable.');
 return decodeReleases((await readBounded(response,65536)).toString('utf8'));
}
const escape=value=>value.replace(/([\\`*_{}\[\]()~>|])/g,'\\$1');
export function releaseCard(release){
 const bullets=items=>items.map(item=>`• ${escape(item)}`).join('\n');
 let description=release.groups?release.groups.map(g=>`**${escape(g.name)}**\n${bullets(g.items)}`).join('\n\n'):bullets(release.items);
 if(description.length>4096)description=description.slice(0,description.lastIndexOf('\n',4000)).trimEnd()+'\n\nSee the website for the full changelog.';
 return {embeds:[{color:0x2ecc71,author:{name:'LITHIUM • PRODUCT UPDATE'},title:`${release.version} · ${release.title}`,description,footer:{text:`Released ${release.date}`},url:releasePage}],components:[{type:1,components:[{type:2,style:5,label:'Website changelog',url:releasePage}]}],allowed_mentions:{parse:[]}};
}
const nonceFor=(channel,version)=>'lu'+createHash('sha256').update(`${channel}:${version}`).digest('hex').slice(0,22);
async function validateChannel(rest,id){
 if(!snowflake(id))throw new Error('Choose an updates channel.');
 const channel=await rest.get(Routes.channel(id));
 if(channel.guild_id!==config.guildId||![0,5].includes(channel.type))throw new Error('Updates channel unavailable.');
 const [roles,member]=await Promise.all([rest.get(Routes.guildRoles(config.guildId)),rest.get(Routes.guildMember(config.guildId,config.appId))]);
 const permissions=channelPermissions(roles,member,channel),required=1024n|2048n|16384n|65536n;
 if(permissions===null||(permissions&required)!==required)throw new Error('Missing View Channel, Send Messages, Embed Links or Read Message History.');
 return channel;
}
async function saveChange(change){
 const old=store.data.releaseUpdates;store.data.releaseUpdates=change;
 try{await store.save();}catch(e){store.data.releaseUpdates=old;throw e;}
}
export async function checkReleases(rest,{fetcher=fetch,now=Date.now()}={}){
 const releases=await fetchReleases(fetcher);latest=releases;lastCheck=now;lastError='';
 let state=structuredClone(settings());
 if(!state.enabled||!state.channel)return;
 if(!state.initialized){state.seen=releases.map(r=>r.version);state.initialized=true;await saveChange(state);return;}
 // A crash/network timeout after posting must never cause a blind repeat.
 if(state.pending){
  const messages=await rest.get(Routes.channelMessages(state.pending.channel),{query:new URLSearchParams({limit:'100'})});
  const found=messages.find(m=>m.author?.id===config.appId&&String(m.nonce)===state.pending.nonce);
  if(!found){lastError='An update delivery is uncertain. Check the channel, then use Resume after checking. No duplicate was posted.';return;}
  state.seen=[...new Set([...state.seen,state.pending.version])].slice(-200);delete state.pending;await saveChange(state);
 }
 const release=releases.find(r=>!state.seen.includes(r.version));if(!release)return;
 await validateChannel(rest,state.channel);
 const nonce=nonceFor(state.channel,release.version);
 state.pending={version:release.version,channel:state.channel,nonce};await saveChange(state);
 const message=await rest.post(Routes.channelMessages(state.channel),{body:{...releaseCard(release),nonce,enforce_nonce:true}});
 state.seen=[...new Set([...state.seen,release.version])].slice(-200);state.lastPosted={version:release.version,message:message.id,channel:state.channel};delete state.pending;await saveChange(state);
}
export function releaseUpdatesAdmin(notice=''){
 const state=settings(),recent=latest.at(-1);
 return adminCard({title:'Functions / Website updates',description:'New entries from the website changelog become tidy posts here. Existing releases are skipped when enabled. No pings, history dump or repeated announcements.',color:state.enabled?0x2ecc71:0xd7263d,fields:[
  {name:'Delivery',value:`${state.enabled?'Enabled':'Off'} · ${state.channel?`<#${state.channel}>`:'Choose a channel below'}`},
  {name:'Source',value:'lithium-exec.com / changelog-data.js · checked every five minutes'},
  {name:'Latest website release',value:recent?`${recent.version} · ${recent.title}\n${recent.date}`:'Not checked yet'},
  {name:'Feed status',value:lastError||(!lastCheck?'Not checked yet':`Last checked <t:${Math.floor(lastCheck/1000)}:R>`)},
  ...(state.pending?[{name:'Delivery paused',value:`Release ${state.pending.version} needs a channel check. Resume marks that release handled to prevent duplicates.`}]:[]),
  ...(notice?[{name:'Result',value:notice}]:[])
 ],components:[{type:10,content:'**Updates channel**\nWhere future website releases will be posted.'},{type:1,components:[{type:8,custom_id:'updates:channel',placeholder:'Updates channel',channel_types:[0,5],min_values:1,max_values:1,...(state.channel?{default_values:[{id:state.channel,type:'channel'}]}:{})}]},
 {type:1,components:[{type:2,style:state.enabled?4:3,label:state.enabled?'Turn off':'Enable',custom_id:state.enabled?'updates:off':'updates:on'},{type:2,style:1,label:'Check source',custom_id:'updates:check'},{type:2,style:1,label:'Test message',custom_id:'updates:test',disabled:!state.channel},...(state.pending?[{type:2,style:4,label:'Resume after checking',custom_id:'updates:resume'}]:[]),{type:2,style:2,label:'Back',custom_id:'admin:page:functions'}]}]});
}
export async function handleReleaseUpdates(rest,i){
 if(i.type!==3||!i.data?.custom_id?.startsWith('updates:'))return false;
 const callback=Routes.interactionCallback(i.id,i.token);
 if(i.guild_id!==config.guildId||!isOwner(i.member?.user?.id)){await rest.post(callback,{body:{type:4,data:{content:'Only bot owners can manage website updates.',flags:64,allowed_mentions:{parse:[]}}}});return true;}
 await rest.post(callback,{body:{type:6}});let notice;
 try{await next(async()=>{
  const action=i.data.custom_id.slice(8),state=structuredClone(settings());
  if(action==='channel'){
   const id=i.data.values?.[0];await validateChannel(rest,id);
   if(state.pending)throw new Error('Resolve pending delivery before changing channels.');
   state.channel=id;await saveChange(state);notice='Channel saved. No message was posted.';
  }else if(action==='on'){
   await validateChannel(rest,state.channel);
   // Fetch before enabling; a failed/invalid source can never enable announcements.
   latest=await fetchReleases();lastCheck=Date.now();lastError='';state.enabled=true;
   if(!state.initialized){state.seen=latest.map(r=>r.version);state.initialized=true;}
   await saveChange(state);notice='Enabled. Future releases will be posted; current website history is skipped.';
  }else if(action==='off'){state.enabled=false;await saveChange(state);notice='Updates paused.';
  }else if(action==='test'){
   if(Date.now()-lastTest<10000){notice='Wait ten seconds between test posts.';return;}
   await validateChannel(rest,state.channel);
   latest=await fetchReleases();lastCheck=Date.now();lastError='';
   const release=latest.at(-1);
   if(!release){notice='There are no releases to preview.';return;}
   lastTest=Date.now();
   const sent=await rest.post(Routes.channelMessages(state.channel),{body:releaseCard(release)});
   notice=`[Posted ${release.version}](https://discord.com/channels/${config.guildId}/${state.channel}/${sent.id}) in <#${state.channel}>.`;
  }else if(action==='check'){
   if(Date.now()-lastCheck<30000){notice='The source was just checked. Its latest result is shown above.';return;}
   // Checking source is read-only and never delivers a public message.
   latest=await fetchReleases();lastCheck=Date.now();lastError='';notice='Source checked. No message was posted.';
  }else if(action==='resume'&&state.pending){
   state.seen=[...new Set([...state.seen,state.pending.version])].slice(-200);delete state.pending;await saveChange(state);lastError='';notice='Delivery resumed. The uncertain release will not be sent again.';
  }else throw new Error('Unknown updates control.');
 });}catch(e){safeLog('[release-settings]',e);notice='Not changed. Choose an available text channel and check the source; resolve uncertain delivery before changing channels.';}
 await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:releaseUpdatesAdmin(notice)});return true;
}
export function startReleaseUpdates(rest){
 if(timer)return;stopped=false;
 const tick=()=>{void next(async()=>{if(stopped||!settings().enabled)return;try{await checkReleases(rest);}catch(e){lastError='Could not check or deliver updates. The worker will retry safely.';safeLog('[release-updates]',e);}});};
 tick();timer=setInterval(tick,300000);timer.unref();
}
export function stopReleaseUpdates(){stopped=true;clearInterval(timer);timer=undefined;return queue;}
