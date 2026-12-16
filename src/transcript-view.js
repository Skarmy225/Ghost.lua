import {createHmac,randomBytes} from 'node:crypto';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {loadTranscript,loadTranscriptText,transcriptArchiveVersion,loadTranscriptAssets,updateTranscriptReview,deleteTranscript,reviewArchivedTranscript} from './github-archive.js';
import {gzip} from 'node:zlib';
import {promisify} from 'node:util';
import {transcriptButtonId,deleteTranscriptLogs,flushTranscriptLogs} from './transcripts.js';
import {v2,text,sep,row,field} from './ui.js';
import {safeLog,redact} from './security.js';
const opening=new Set();let timer,stopping=false;
const compress=promisify(gzip);
const PAGE_SIZE=25;const actions=new Set(),reports=new Map();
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
 await flushTranscriptLogs(rest);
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
 if(message.ticketPanel||(message.author?.bot&&message.componentText?.some(t=>t.startsWith('## Support ticket'))))return [{username:'Lithium',content:'',flags:4096,allowed_mentions:allowed,embeds:[{title:'Support ticket',description:(message.componentText||[]).filter(t=>!/^Do you want to close|^Ticket kept open|^Staff has been notified/.test(t)).join('\n').replace(/^## Support ticket\n/,'').slice(0,4000),color:config.brandColor}]}];
 const text=[message.content,...(message.componentText||[]),...(message.embeds||[]).flatMap(e=>[e.title,e.description,...(e.fields||[]).map(f=>`${f.name}: ${f.value}`),e.footer]),...(message.embeds||[]).flatMap(e=>[e.image?`[Archived image] ${cdn(e.image)||'link unavailable'}`:null,e.thumbnail?`[Archived thumbnail] ${cdn(e.thumbnail)||'link unavailable'}`:null]),...(message.attachments||[]).filter(a=>!a.hash).map(a=>`[Attachment] ${a.name}: ${cdn(a.url)||'link unavailable'}`),message.replyTo?`[Reply to archived message ${message.replyTo}]`:null].filter(Boolean).map(String).join('\n');
 const parts=[];let chunk='';for(const char of redact(text||'[Message with no text]')){if(chunk.length+char.length>1800){parts.push(chunk);chunk='';}chunk+=char;}if(chunk)parts.push(chunk);
 if(!text&&(message.attachments||[]).some(a=>a.hash))parts.length=0;
 const name=String(message.author?.name||'Archived user').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/discord|clyde/ig,'Archived user').slice(0,80);
 const bodies=parts.map((content,n)=>({username:name,...(cdn(message.author?.avatar)?{avatar_url:cdn(message.author.avatar)}:{}),content,allowed_mentions:allowed,flags:4096,
  embeds:n===0?(message.attachments||[]).filter(a=>!a.hash&&/^image\//.test(a.contentType||'')&&cdn(a.url)).slice(0,9).map(a=>({image:{url:cdn(a.url)}})):[]}));
 for(const a of message.attachments||[])if(a.hash)bodies.push({username:name,...(cdn(message.author?.avatar)?{avatar_url:cdn(message.author.avatar)}:{}),content:'',embeds:[],flags:4096,allowed_mentions:allowed,archiveFile:a});
 return bodies;
}
export async function handleTranscriptView(rest,i,load=loadTranscript,loadText=loadTranscriptText,services={}){
 if(![3,5].includes(i.type)||!i.data?.custom_id?.startsWith('transcript:'))return false;
 const actor=i.member?.user?.id,id=i.channel?.id??i.channel_id,r=store.data.transcriptViews?.[id];
 if(i.guild_id!==config.guildId||!actor||(!staff(i.member)&&!r?.guests?.includes(actor))){await reply(rest,i,'Only support staff and invited viewers can view this transcript.');return true;}
 if(r){const ch=await rest.get(Routes.channel(id));if(ch.guild_id!==config.guildId||ch.topic!==topic(r)){await reply(rest,i,'This transcript view could not be verified.');return true;}
  if(await handleViewControls(rest,i,r,id,actor,load,services))return true;
 }
 if(i.data.custom_id==='transcript:close'){
  const r=store.data.transcriptViews?.[id];if(!r||r.actor!==actor&&!isOwner(actor)){await reply(rest,i,'Only the viewer or bot owner can close this replay.');return true;}
  if(opening.has(r.actor)){await reply(rest,i,'The current page is loading. Try closing it again in a moment.');return true;}
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});await removeView(rest,id,r);await finish(rest,i,'Transcript view closed. The GitHub archive is unchanged.');return true;
 }
 if(['transcript:previous','transcript:next'].includes(i.data.custom_id)){
  const r=store.data.transcriptViews?.[id];
  if(!r||r.status!=='ready'||opening.has(r.actor)||actions.has(r.ticketId)||i.message?.id!==r.headerId){await reply(rest,i,'This view is busy or belongs to another viewer.');return true;}
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});opening.add(r.actor);
  try{const source=await rest.get(Routes.channel(id));if(source.topic!==topic(r))throw new Error('View mismatch');
   const snapshot=await load(r.ticketId);if(snapshot.guildId!==config.guildId||snapshot.ticketId!==r.ticketId)throw new Error('Wrong transcript');
   await renderPage(rest,id,r,snapshot,(r.page||0)+(i.data.custom_id.endsWith(':next')?1:-1),services.loadAssets);
  }catch(e){safeLog('[replay-page]',e);await rest.post(Routes.webhook(config.appId,i.token),{body:{content:'Could not load that page. Retry or download the transcript.',flags:64,allowed_mentions:allowed}});}
  finally{opening.delete(r.actor);}return true;
 }
 if(!staff(i.member)){await reply(rest,i,'Only staff can open or download archives. Use the shared view.');return true;}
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
   if(r.status==='ready'){const found=await rest.get(Routes.channel(existing)).catch(()=>null);if(found?.guild_id===config.guildId&&found.topic===topic(r)){let snapshot=await load(ticketId);if(load===loadTranscript&&!snapshot.legacy&&!snapshot.review?.violation)snapshot=await reviewArchivedTranscript(ticketId);await renderPage(rest,existing,r,snapshot,r.page||0,services.loadAssets);await finish(rest,i,`Transcript view: <#${existing}>`);return true;}}
   await removeView(rest,existing,r);
  }
  if(Object.keys(store.data.transcriptViews).length+opening.size>3)throw new Error('Too many open views');
  let snapshot=await load(ticketId);
  if(load===loadTranscript&&!snapshot.legacy&&!snapshot.review?.violation)snapshot=await reviewArchivedTranscript(ticketId);
  if(snapshot.guildId!==config.guildId||snapshot.ticketId!==ticketId||!Array.isArray(snapshot.messages)||snapshot.messages.length>10000)throw new Error('Wrong transcript');
  const record={ticketId,actor,guests:[],expires:Date.now()+30*60000,status:'loading',summary:summaryOf(snapshot)};
  if(i.message?.id&&!(i.message.flags&64)){store.data.transcriptLogs??={};const refs=store.data.transcriptLogs[ticketId]??=[];if(!refs.some(x=>x.channel===id&&x.message===i.message.id))refs.push({channel:id,message:i.message.id});}
  channel=await rest.post(Routes.guildChannels(config.guildId),{body:{name:`view・${ticketId}`,type:0,parent_id:config.ticketCategory,topic:topic(record),permission_overwrites:[
   {id:config.guildId,type:0,deny:'3072'},{id:actor,type:1,allow:'66560',deny:'2048'},{id:config.appId,type:1,allow:String(1024n|2048n|65536n|16n|536870912n|16384n|32768n)},
  ]}});
  store.data.transcriptViews[channel.id]=record;await store.save();
  const header=await rest.post(Routes.channelMessages(channel.id),{body:viewPanel(record)});
  await finish(rest,i,`Opening transcript in <#${channel.id}>. It is private to you and the bot; server administrators can also see it.`);
  record.headerId=header.id;await renderPage(rest,channel.id,record,snapshot,0,services.loadAssets);

 }catch(e){safeLog('[transcript-view]',e);if(webhook)await rest.delete(Routes.webhook(webhook.id)).catch(()=>{});if(channel&&store.data.transcriptViews?.[channel.id])await removeView(rest,channel.id,store.data.transcriptViews[channel.id]).catch(()=>{});await finish(rest,i,'Could not open this replay. It may be an older text-only archive, too many views are open, or channel/webhook permissions need checking. The downloadable archive remains available.');}
 finally{opening.delete(actor);}return true;
}

export async function closeAllTranscriptViews(rest,ticketId){
 for(const [id,r]of Object.entries(store.data.transcriptViews||{}))if(!ticketId||r.ticketId===ticketId)await removeView(rest,id,r);
}
async function deleteReplayMessages(rest,channel,ids){
 try{
  if(ids.length>1)await rest.post(Routes.channelBulkDelete(channel),{body:{messages:ids}});
  else if(ids.length)await rest.delete(Routes.channelMessage(channel,ids[0]));
 }catch(e){if(e.status!==404)throw e;}
}
async function renderPage(rest,channel,r,snapshot,page,loadAssets=loadTranscriptAssets){
 const version=transcriptArchiveVersion();let total=0;const bodies=[];page=Math.max(0,page);
 for(const m of snapshot.messages)for(const body of replayBodies(m)){if(total>=page*PAGE_SIZE&&total<(page+1)*PAGE_SIZE)bodies.push(body);total++;}
 const pages=Math.max(1,Math.ceil(total/PAGE_SIZE));if(page>=pages)return;
 const hashes=bodies.filter(b=>b.archiveFile).map(b=>b.archiveFile.hash),assets=await loadAssets(r.ticketId,hashes);
 const hook=await rest.post(Routes.channelWebhooks(channel),{body:{name:'Lithium transcript replay'}}),sent=[];let committed=false;
 try{
  for(const body of bodies){
   if(stopping||!store.data.transcriptViews[channel]||version!==transcriptArchiveVersion())throw new Error('Replay cancelled');
   let files;const send={...body};if(send.archiveFile){const a=send.archiveFile,data=assets.get(a.hash);if(!data)throw new Error('Archived attachment missing');const name=safeFilename(a.name);delete send.archiveFile;send.attachments=[{id:0,filename:name}];files=[{name,data}];if(/^image\/(png|jpeg|gif|webp)$/.test(a.contentType||''))send.embeds=[{image:{url:`attachment://${name}`}}];}
   const message=await rest.post(Routes.webhook(hook.id,hook.token),{body:send,...(files?{files}:{}),query:new URLSearchParams({wait:'true'})});sent.push(message.id);
  }
  await deleteReplayMessages(rest,channel,r.messageIds||[]);
  r.messageIds=sent;r.page=page;r.status='ready';r.summary=summaryOf(snapshot);r.pages=pages;committed=true;await store.save();
  await rest.patch(Routes.channelMessage(channel,r.headerId),{body:viewPanel(r)});
 }catch(e){if(!committed)await deleteReplayMessages(rest,channel,sent).catch(()=>{});throw e;}
 finally{await rest.delete(Routes.webhook(hook.id)).catch(e=>safeLog('[replay-webhook]',e));}
}
const safeFilename=name=>String(name||'file').replace(/[^a-zA-Z0-9._-]/g,'_').replace(/^\.+/,'').slice(0,100)||'file';
const display=value=>redact(String(value||'Unknown')).replace(/([\\`*_~|>])/g,'\\$1').slice(0,500);
export function summaryOf(snapshot){const opening=(snapshot.messages||[]).find(m=>m.ticketPanel||m.author?.bot&&m.componentText?.some(t=>t.startsWith('## Support ticket')));return {ownerName:snapshot.ownerName,ownerId:snapshot.ownerId,actorName:snapshot.actorName,closedAt:snapshot.closedAt,openedAt:snapshot.openedAt,initialText:snapshot.initialText||opening?.componentText?.find(t=>t.startsWith('Issue:')),count:snapshot.messages?.length||0,review:snapshot.review||{},files:(snapshot.messages||[]).flatMap(m=>m.attachments||[]).length,legacy:!!snapshot.legacy};}
export function viewPanel(r){
 const s=r.summary||{},violation=s.review?.violation,report=s.review?.staffReport;
 const children=[text(`## Transcript · ${r.ticketId}\n**Owner:** ${display(s.ownerName)}\n**Closed by:** ${display(s.actorName)}${s.closedAt?`\n**Closed:** <t:${Math.floor(new Date(s.closedAt).getTime()/1000)}:f>`:''}`),sep(),text(`**Support request**\n${display(s.initialText||'See the archived conversation below.')}\n\n**Page ${(r.page||0)+1}/${r.pages||'…'}** · ${s.count||0} messages · ${s.files||0} attachments\n-# Read-only recreation. Original timestamps are in the download. This view expires <t:${Math.floor(r.expires/1000)}:R>.`),
 text(`**Customer warning:** ${violation?.active?'⚠️ Violation recorded':'No active violation'}${violation?.active&&violation.reason?'\n'+display(violation.reason):''}${violation?.status==='unavailable'?' · AI review unavailable':''}\n**Staff behavior report:** ${report?.active?'⚠️ Report recorded':'No active report'}${report?.active&&report.reason?'\n'+display(report.reason):''}${report?.active&&report.staffId?'\nReported staff: '+display(report.staffId):''}`),
 row([{label:'Previous',id:'transcript:previous',disabled:!r.page||r.status!=='ready'},{label:'Next',id:'transcript:next',style:1,disabled:r.status!=='ready'||(r.page||0)>=(r.pages||1)-1},{label:'Close view',id:'transcript:close'}]),
 row([{label:violation?.active?'Violation: On':'Violation: Off',id:'transcript:violation',style:violation?.active?4:2},{label:report?.active?'Staff report: On':'Staff report: Off',id:'transcript:staff-report-toggle',style:report?.active?4:2},{label:'Report staff',id:'transcript:report',style:1}]),
 row([{label:'Add viewer',id:'transcript:invite',style:1},...(r.deleteConfirmation&&r.deleteConfirmation.expires>Date.now()?[{label:'Are you sure?',id:`transcript:delete-yes:${r.deleteConfirmation.nonce}`,style:4},{label:'Cancel',id:'transcript:delete-cancel'}]:[{label:'Delete transcript',id:'transcript:delete',style:4}])])];
 if(r.inviting)children.push(text('**Add a member**\nThey can read and turn pages. They cannot delete the transcript or change review flags.'),{type:1,components:[{type:5,custom_id:'transcript:invite-select',placeholder:'Select a member to invite',min_values:1,max_values:1}]});
 if(r.deleteConfirmation)children.push(text('Delete this transcript, its log message and every open view? Git history retains older versions.'));
 if(r.notice)children.push(text(display(r.notice)));
 return {...v2(children),content:null,embeds:[],allowed_mentions:allowed};
}
async function refreshViews(rest,ticketId,snapshot){
 for(const [id,r]of Object.entries(store.data.transcriptViews||{}))if(r.ticketId===ticketId){if(snapshot)r.summary=summaryOf(snapshot);try{await rest.patch(Routes.channelMessage(id,r.headerId),{body:viewPanel(r)});}catch(e){if(e.status!==404)throw e;}}
 await store.save();
}
async function handleViewControls(rest,i,r,id,actor,load,services){
 const action=i.data.custom_id;
 if(['transcript:previous','transcript:next','transcript:close'].includes(action))return false;
 const reportForm=action.startsWith('transcript:report-form:');
 const names=['transcript:delete','transcript:delete-cancel','transcript:violation','transcript:staff-report-toggle','transcript:report','transcript:invite','transcript:invite-select'];
 if(!reportForm&&!names.includes(action)&&!action.startsWith('transcript:delete-yes:'))return false;
 if(!reportForm&&i.message?.id!==r.headerId){await reply(rest,i,'Use the controls in this transcript’s opening panel.');return true;}
 if(action!=='transcript:report'&&!reportForm&&!staff(i.member)){await reply(rest,i,'Invited viewers have read-only access. Only staff can manage transcripts.');return true;}
 if(action.startsWith('transcript:delete')&&!isOwner(actor)){await reply(rest,i,'Only the bot owner can delete transcripts.');return true;}
 if(opening.has(r.actor)||r.status!=='ready'||actions.has(r.ticketId)){await reply(rest,i,'This transcript is busy. Please try again in a moment.');return true;}
 if(action==='transcript:report'){
  for(const [n,s]of reports)if(s.expires<Date.now()||s.actor===actor&&s.channel===id)reports.delete(n);
  if(reports.size>=200){await reply(rest,i,'Too many report forms are open. Try again shortly.');return true;}
  const nonce=randomBytes(12).toString('hex');reports.set(nonce,{actor,channel:id,ticketId:r.ticketId,expires:Date.now()+10*60000});
  for(const [n,s]of reports)if(s.expires<Date.now())reports.delete(n);
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:9,data:{custom_id:`transcript:report-form:${nonce}`,title:'Report staff behavior',components:[
   {type:18,label:'Staff member (username or Discord ID)',component:{type:4,custom_id:'staff',style:1,required:true,max_length:100}},
   {type:18,label:'What happened?',description:'A report is a claim for staff review, not a finding of misconduct.',component:{type:4,custom_id:'reason',style:2,required:true,min_length:5,max_length:1000}},
  ]}}});return true;
 }
 if(reportForm){
  const nonce=action.split(':')[2],session=reports.get(nonce);
  if(!session||session.actor!==actor||session.channel!==id||session.ticketId!==r.ticketId||session.expires<Date.now()){await reply(rest,i,'This report form expired. Open a new one.');return true;}
  reports.delete(nonce);
 }
 const deleting=action.startsWith('transcript:delete-yes:');
 if(deleting&&(!r.deleteConfirmation||r.deleteConfirmation.actor!==actor||r.deleteConfirmation.expires<Date.now()||action!==`transcript:delete-yes:${r.deleteConfirmation.nonce}`)){await reply(rest,i,'This delete confirmation expired or belongs to someone else.');return true;}
 await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});
 actions.add(r.ticketId);
 try{
  delete r.notice;
  if(action==='transcript:delete'){r.deleteConfirmation={actor,nonce:randomBytes(12).toString('hex'),expires:Date.now()+60000};}
  else if(action==='transcript:delete-cancel'){delete r.deleteConfirmation;}
  else if(deleting){
   await (services.deleteArchive||deleteTranscript)(r.ticketId);await (services.deleteLogs||deleteTranscriptLogs)(rest,r.ticketId);await closeAllTranscriptViews(rest,r.ticketId);return true;
  }else if(action==='transcript:invite'){r.inviting=!r.inviting;}
  else if(action==='transcript:invite-select'){
   const memberId=i.data.values?.[0];if(!/^\d{17,20}$/.test(memberId||''))throw new Error('Invalid member');
   const member=await rest.get(Routes.guildMember(config.guildId,memberId));if(member.user?.bot)throw new Error('Select a person');
   // Explicitly deny destructive channel permissions as well as messages and threads.
   const deny=2048n|16n|8192n|536870912n|17179869184n|34359738368n|68719476736n;
   await rest.put(Routes.channelPermission(id,memberId),{body:{type:1,allow:'66560',deny:String(deny)}});
   r.guests=[...new Set([...(r.guests||[]),memberId])];r.inviting=false;await store.save();
   try{const dm=await rest.post(Routes.userChannels(),{body:{recipient_id:memberId}});await rest.post(Routes.channelMessages(dm.id),{body:{...v2([text(`## Support transcript shared with you\nStaff gave you read-only access to transcript **${r.ticketId}**. This view expires <t:${Math.floor(r.expires/1000)}:R>.`),row([{label:'View transcript',url:`https://discord.com/channels/${config.guildId}/${id}`,style:5}])]),allowed_mentions:allowed}});r.notice='Member added and privately notified.';}catch{r.notice='Member added. Discord blocked the DM; share this view’s channel link with them.';}
  }else if(action==='transcript:violation'||action==='transcript:staff-report-toggle'||reportForm){
   const snapshot=await load(r.ticketId),kind=action==='transcript:violation'?'violation':'staffReport',current=!!snapshot.review?.[kind]?.active;
   if(reportForm&&current)throw new Error('A staff report is already active.');
   if(!reportForm&&current!==!!r.summary?.review?.[kind]?.active)throw new Error('Review changed; reopen the transcript');
   const details=reportForm?{reason:redact(String(field(i.data,'reason')?.value||'')).slice(0,1000),staffId:redact(String(field(i.data,'staff')?.value||'')).slice(0,100),reportedBy:actor}:{};
   if(reportForm&&(!details.staffId||details.reason.trim().length<5))throw new Error('Complete both report fields.');
   const updated=await (services.updateReview||updateTranscriptReview)(r.ticketId,kind,actor,current,details);await refreshViews(rest,r.ticketId,updated);return true;
  }
  await store.save();await rest.patch(Routes.channelMessage(id,r.headerId),{body:viewPanel(r)});
 }catch(e){safeLog('[transcript-control]',e);r.notice='Could not finish that action. The transcript may have changed; retry or reopen it. Nothing is reported as saved until the archive confirms it.';await store.save();await rest.patch(Routes.channelMessage(id,r.headerId),{body:viewPanel(r)}).catch(()=>{});}
 finally{actions.delete(r.ticketId);}return true;
}
