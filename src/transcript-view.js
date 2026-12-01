import {createHmac} from 'node:crypto';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {loadTranscript,loadTranscriptText,transcriptArchiveVersion} from './github-archive.js';
import {gzip} from 'node:zlib';
import {promisify} from 'node:util';
import {transcriptButtonId} from './transcripts.js';
import {safeLog,redact} from './security.js';
const opening=new Set();let timer,stopping=false;
const compress=promisify(gzip);
const PAGE_SIZE=25;
const staff=member=>isOwner(member?.user?.id)||member?.roles?.includes(config.staffRole)||!!(BigInt(member?.permissions||0)&(8n|32n));
const sig=value=>createHmac('sha256',store.key).update(`${config.guildId}:replay:${value}`).digest('base64url').slice(0,22);
const topic=r=>{const value=`${r.ticketId}:${r.actor}:${r.expires}`;return `lithium-replay:${value}:${sig(value)}`;};
function parseTopic(channel){
 if(channel.guild_id&&channel.guild_id!==config.guildId)return null;
 const m=/^lithium-replay:([a-f0-9]{16}):(\d{17,20}):(\d{13}):([\w-]{22})$/.exec(channel.topic||'');
 if(!m||m[4]!==sig(`${m[1]}:${m[2]}:${m[3]}`))return null;
 return {ticketId:m[1],actor:m[2],expires:Number(m[3]),status:'interrupted'};
}
export function rememberTranscriptView(channel){const record=parseTopic(channel);if(record){store.data.transcriptViews??={};store.data.transcriptViews[channel.id]??=record;}}
export function forgetTranscriptView(id){if(store.data.transcriptViews?.[id]){delete store.data.transcriptViews[id];store.save().catch(e=>safeLog('[replay-forget]',e));}}
export function startTranscriptCleanup(rest){timer=setInterval(()=>cleanupViews(rest).catch(e=>safeLog('[replay-cleanup]',e)),60000);timer.unref();}
export function stopTranscriptViews(){stopping=true;clearInterval(timer);}
export async function cleanupViews(rest){
 for(const [id,r]of Object.entries(store.data.transcriptViews||{}))if(r.expires<=Date.now())await removeView(rest,id,r);
}
async function removeView(rest,id,record){
 try{const channel=await rest.get(Routes.channel(id));if(channel.guild_id!==config.guildId||channel.topic!==topic(record))throw new Error('Replay channel signature mismatch');await rest.delete(Routes.channel(id),{reason:'Temporary transcript replay closed'});}
 catch(e){if(e.status!==404)throw e;}
 delete store.data.transcriptViews[id];await store.save();
}
const allowed={parse:[],replied_user:false};
const reply=(rest,i,content)=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:4,data:{content,flags:64,allowed_mentions:allowed}}});
const finish=(rest,i,content)=>rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content,allowed_mentions:allowed}});
const cdn=url=>{try{const u=new URL(url);return u.protocol==='https:'&&['cdn.discordapp.com','media.discordapp.net'].includes(u.hostname)&&!u.username&&!u.password&&!u.port?u.href:null;}catch{return null;}};
export function replayBodies(message){
 const text=[message.content,...(message.componentText||[]),...(message.embeds||[]).flatMap(e=>[e.title,e.description,...(e.fields||[]).map(f=>`${f.name}: ${f.value}`),e.footer]),...(message.embeds||[]).flatMap(e=>[e.image?`[Archived image] ${cdn(e.image)||'link unavailable'}`:null,e.thumbnail?`[Archived thumbnail] ${cdn(e.thumbnail)||'link unavailable'}`:null]),...(message.attachments||[]).map(a=>`[Attachment] ${a.name}: ${cdn(a.url)||'link unavailable'}`),message.replyTo?`[Reply to archived message ${message.replyTo}]`:null].filter(Boolean).map(String).join('\n');
 const parts=[];let chunk='';for(const char of redact(text||'[Message with no text]')){if(chunk.length+char.length>1800){parts.push(chunk);chunk='';}chunk+=char;}if(chunk)parts.push(chunk);
 const name=String(message.author?.name||'Archived user').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/discord|clyde/ig,'Archived user').slice(0,80);
 return parts.map((content,n)=>({username:name,...(cdn(message.author?.avatar)?{avatar_url:cdn(message.author.avatar)}:{}),content,allowed_mentions:allowed,flags:4096,
  embeds:n===0?(message.attachments||[]).filter(a=>/^image\//.test(a.contentType||'')&&cdn(a.url)).slice(0,9).map(a=>({image:{url:cdn(a.url)}})):[]}));
}
export async function handleTranscriptView(rest,i,load=loadTranscript,loadText=loadTranscriptText){
 if(i.type!==3||!i.data?.custom_id?.startsWith('transcript:'))return false;
 if(i.guild_id!==config.guildId||!staff(i.member)){await reply(rest,i,'Only support staff and the bot owner can view transcripts.');return true;}
 const actor=i.member.user.id,id=i.channel?.id??i.channel_id;
 if(i.data.custom_id==='transcript:close'){
  const r=store.data.transcriptViews?.[id];if(!r||r.actor!==actor&&!isOwner(actor)){await reply(rest,i,'Only the viewer or bot owner can close this replay.');return true;}
  if(opening.has(r.actor)){await reply(rest,i,'The current page is loading. Try closing it again in a moment.');return true;}
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});await removeView(rest,id,r);await finish(rest,i,'Transcript view closed. The GitHub archive is unchanged.');return true;
 }
 if(['transcript:previous','transcript:next'].includes(i.data.custom_id)){
  const r=store.data.transcriptViews?.[id];
  if(!r||(r.actor!==actor&&!isOwner(actor))||r.status!=='ready'||opening.has(actor)){await reply(rest,i,'This view is busy or belongs to another viewer.');return true;}
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});opening.add(actor);
  try{const source=await rest.get(Routes.channel(id));if(source.topic!==topic(r))throw new Error('View mismatch');
   const snapshot=await load(r.ticketId);if(snapshot.guildId!==config.guildId||snapshot.ticketId!==r.ticketId)throw new Error('Wrong transcript');
   await renderPage(rest,id,r,snapshot,(r.page||0)+(i.data.custom_id.endsWith(':next')?1:-1));
  }catch(e){safeLog('[replay-page]',e);await rest.post(Routes.webhook(config.appId,i.token),{body:{content:'Could not load that page. Retry or download the transcript.',flags:64,allowed_mentions:allowed}});}
  finally{opening.delete(actor);}return true;
 }
 const [,action,ticketId]=i.data.custom_id.split(':');
 if(!['view','download'].includes(action)||!/^[a-f0-9]{16}$/.test(ticketId)||i.data.custom_id!==transcriptButtonId(ticketId,action)){await reply(rest,i,'This transcript button is invalid or belongs to an old installation.');return true;}
 await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});
 if(action==='download'){
  if(stopping||opening.has(actor)||opening.size>=3){await finish(rest,i,'A transcript is already opening. Please wait.');return true;}
  opening.add(actor);
  try{
   let data=await loadText(ticketId);if(!Buffer.isBuffer(data)||data.length>64_000_000)throw new Error('Invalid archive');
   const limit=Math.min(Number(i.attachment_size_limit)||8_000_000,8_000_000);let name=`ticket-${ticketId}.txt`;
   if(data.length>limit){data=await compress(data);name+='.gz';}
   if(data.length>limit)throw new Error('Download exceeds Discord attachment limit');
   await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content:'Your transcript download is ready.',attachments:[{id:0,filename:name}],allowed_mentions:allowed},files:[{name,data}]});
  }catch(e){safeLog('[transcript-download]',e);await finish(rest,i,'Could not prepare the download. The archive is retained; try again or ask the bot owner if it exceeds Discord’s attachment limit.');}
  finally{opening.delete(actor);}return true;
 }
 if(stopping||opening.has(actor)){await finish(rest,i,'A transcript is already opening. Please wait.');return true;}
 opening.add(actor);let channel,webhook;
 try{
  await cleanupViews(rest);store.data.transcriptViews??={};
  for(const [existing,r]of Object.entries(store.data.transcriptViews))if(r.actor===actor&&r.ticketId===ticketId){
   if(r.status==='ready'){const found=await rest.get(Routes.channel(existing)).catch(()=>null);if(found?.guild_id===config.guildId&&found.topic===topic(r)){await finish(rest,i,`Transcript view: <#${existing}>`);return true;}}
   await removeView(rest,existing,r);
  }
  if(Object.keys(store.data.transcriptViews).length+opening.size>3)throw new Error('Too many open views');
  const snapshot=await load(ticketId);
  if(snapshot.guildId!==config.guildId||snapshot.ticketId!==ticketId||!Array.isArray(snapshot.messages)||snapshot.messages.length>10000)throw new Error('Wrong transcript');
  const record={ticketId,actor,expires:Date.now()+30*60000,status:'loading'};
  channel=await rest.post(Routes.guildChannels(config.guildId),{body:{name:`view・${ticketId}`,type:0,parent_id:config.ticketCategory,topic:topic(record),permission_overwrites:[
   {id:config.guildId,type:0,deny:'3072'},{id:actor,type:1,allow:'66560',deny:'2048'},{id:config.appId,type:1,allow:String(1024n|2048n|65536n|16n|536870912n|16384n|32768n)},
  ]}});
  store.data.transcriptViews[channel.id]=record;await store.save();
  const header=await rest.post(Routes.channelMessages(channel.id),{body:{content:`Transcript replay · ${ticketId}\nThis is a read-only recreation, not new messages from the original users. Discord message IDs and posting times are new. Original times remain in the download. Attachments may have expired.\nLoading ${snapshot.messages.length} archived messages. This view closes after 30 minutes.`,components:[{type:1,components:[{type:2,style:4,label:'Close transcript view',custom_id:'transcript:close'}]}],allowed_mentions:allowed}});
  await finish(rest,i,`Opening transcript in <#${channel.id}>. It is private to you and the bot; server administrators can also see it.`);
  record.headerId=header.id;await renderPage(rest,channel.id,record,snapshot,0);

 }catch(e){safeLog('[transcript-view]',e);if(webhook)await rest.delete(Routes.webhook(webhook.id)).catch(()=>{});if(channel&&store.data.transcriptViews?.[channel.id])await removeView(rest,channel.id,store.data.transcriptViews[channel.id]).catch(()=>{});await finish(rest,i,'Could not open this replay. It may be an older text-only archive, too many views are open, or channel/webhook permissions need checking. The downloadable archive remains available.');}
 finally{opening.delete(actor);}return true;
}

export async function closeAllTranscriptViews(rest){
 for(const [id,r]of Object.entries(store.data.transcriptViews||{}))await removeView(rest,id,r);
}
async function deleteReplayMessages(rest,channel,ids){
 try{
  if(ids.length>1)await rest.post(Routes.channelBulkDelete(channel),{body:{messages:ids}});
  else if(ids.length)await rest.delete(Routes.channelMessage(channel,ids[0]));
 }catch(e){if(e.status!==404)throw e;}
}
async function renderPage(rest,channel,r,snapshot,page){
 const version=transcriptArchiveVersion();let total=0;const bodies=[];page=Math.max(0,page);
 for(const m of snapshot.messages)for(const body of replayBodies(m)){if(total>=page*PAGE_SIZE&&total<(page+1)*PAGE_SIZE)bodies.push(body);total++;}
 const pages=Math.max(1,Math.ceil(total/PAGE_SIZE));if(page>=pages)return;
 const hook=await rest.post(Routes.channelWebhooks(channel),{body:{name:'Lithium transcript replay'}}),sent=[];let committed=false;
 try{
  for(const body of bodies){
   if(stopping||!store.data.transcriptViews[channel]||version!==transcriptArchiveVersion())throw new Error('Replay cancelled');
   const message=await rest.post(Routes.webhook(hook.id,hook.token),{body,query:new URLSearchParams({wait:'true'})});sent.push(message.id);
  }
  await deleteReplayMessages(rest,channel,r.messageIds||[]);
  r.messageIds=sent;r.page=page;r.status='ready';committed=true;await store.save();
  await rest.patch(Routes.channelMessage(channel,r.headerId),{body:{content:`Transcript replay · ${r.ticketId}\nPage ${page+1}/${pages} · ${snapshot.messages.length} archived messages. Read-only recreation; Discord posting times are new. Original times remain in the download. Attachments may have expired. Closes after 30 minutes.`,components:[{type:1,components:[
   {type:2,style:2,label:'Previous',custom_id:'transcript:previous',disabled:page===0},
   {type:2,style:1,label:'Next',custom_id:'transcript:next',disabled:page===pages-1},
   {type:2,style:4,label:'Close transcript view',custom_id:'transcript:close'},
  ]}],allowed_mentions:allowed}});
 }catch(e){if(!committed)await deleteReplayMessages(rest,channel,sent).catch(()=>{});throw e;}
 finally{await rest.delete(Routes.webhook(hook.id)).catch(e=>safeLog('[replay-webhook]',e));}
}
