import {postgresEnabled} from './postgres-store.js';
import {websiteEnabled} from './website-backend.js';
import { Routes } from '@discordjs/core';
import { randomBytes, createHmac, createHash } from 'node:crypto';
import { config } from './config.js';
import { textsOf } from './ui.js';
import { redact } from './security.js';
import { publishTranscript } from './github-archive.js';
import {store} from './settings.js';
import {downloadAttachment,detectAttachmentMime} from './attachments.js';
import {evaluateTranscriptReview} from './transcript-review.js';

export async function* messagePages(rest, channel) {
  let before;
  while (true) {
    const page = await rest.get(Routes.channelMessages(channel), {query:new URLSearchParams({limit:'100',...(before?{before}:{})})});
    if (!Array.isArray(page)) throw new Error('Invalid history response');
    if (!page.length) break;
    yield page;
    const next = page.at(-1).id;
    if (next === before) throw new Error('History cursor did not advance');
    before=next;
  }
}
const nameOf=u=>u?.username?`${u.global_name?u.global_name+' (@':'@'}${u.username}${u.discriminator&&u.discriminator!=='0'?'#'+u.discriminator:''}${u.global_name?')':''}`:'Unknown user';
const clean=value=>String(value).replace(/[\r\n]/g,' ').slice(0,120);
export async function archiveTranscript(rest,channel,owner,actor,metadata={},publish=publishTranscript) {
  // The private object store verifies its own bucket. A broken Discord destination
  // must never expose names, nor prevent the independently secured archive.
  const destination=config.logChannel;
  const independent=postgresEnabled()||websiteEnabled()||process.env.ARCHIVE_BACKEND==='supabase';
  if(!independent)await privateLogChannel(rest,channel);
  const source=await rest.get(Routes.channel(channel));
  if(!source.permission_overwrites?.some(p=>p.id===config.appId&&(BigInt(p.allow)&65536n)))throw new Error('Cannot verify transcript read permission');
  const ticketId=metadata.ticketId||randomBytes(8).toString('hex');
  const lookup=async(id,saved)=>{try{const user=await rest.get(Routes.user(id));if(!user?.username)throw new Error('Missing username');return nameOf(user);}catch{if(saved)return clean(saved);throw new Error('Cannot resolve ticket username');}};
  const ownerName=await lookup(owner,metadata.ownerName),actorName=await lookup(actor,metadata.actorName);
  const lines=[],messages=[],assets=new Map();let total=0,assetBytes=0;
  for await(const page of messagePages(rest,channel))for(const m of page){
    const line=redact(`[${m.timestamp||''}] ${nameOf(m.author)}\n${[m.content,...textsOf(m.components),...(m.embeds||[]).flatMap(e=>[e.title,e.description,...(e.fields||[]).map(f=>`${f.name}: ${f.value}`),e.footer?.text]),...(m.attachments||[]).map(a=>`[attachment link; may expire] ${a.filename}: ${a.url}`)].filter(Boolean).join('\n')}\n\n`);
    total+=Buffer.byteLength(line);if(total>64_000_000)throw new Error('Transcript exceeds 64 MB; ticket retained');
    lines.push(line);const saved=snapshotMessage(m);saved.author.id=m.author?.id||null;saved.ticketPanel=m.id===metadata.headerId;
    for(let n=0;n<saved.attachments.length;n++){
     const data=await downloadAttachment(m.attachments[n],8_000_000),hash=createHash('sha256').update(data).digest('hex');
     if(!assets.has(hash)){assetBytes+=data.length;if(assetBytes>32_000_000)throw new Error('Ticket attachments exceed 32 MB; ticket retained');assets.set(hash,{hash,data});}
     saved.attachments[n].hash=hash;
    }
    for(const embed of saved.embeds)for(const kind of ['image','thumbnail'])if(embed[kind]){
     let path;try{path=new URL(embed[kind]).pathname;}catch{continue;}
     if(!path.startsWith('/attachments/'))continue;
     // Only fetch Discord-owned attachment URLs; external embed previews remain links.
     if(!/^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//.test(embed[kind]))continue;
     const data=await downloadAttachment({url:embed[kind],size:0},8_000_000),hash=createHash('sha256').update(data).digest('hex'),mime=detectAttachmentMime(data);
     if(!assets.has(hash)){assetBytes+=data.length;if(assetBytes>32_000_000)throw new Error('Ticket attachments exceed 32 MB; ticket retained');assets.set(hash,{hash,data});}
     if(!saved.attachments.some(a=>a.hash===hash))saved.attachments.push({hash,name:`image-${m.id}-${saved.attachments.length}.${({'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp'})[mime]||'bin'}`,size:data.length,contentType:mime||'application/octet-stream'});
     embed[kind]=null;
    }
    messages.push(saved);
    if(messages.length>10000)throw new Error('Too many messages for a replay; ticket retained');
  }
  if(!lines.length)throw new Error('Empty history: refusing to delete');
  const content=`Ticket: ${ticketId}\nOwner: ${ownerName}\nClosed by: ${actorName}\nOldest messages first. Uploaded files are saved in the private archive and available in the transcript view.\n\n${lines.reverse().join('')}`;
  const snapshot={version:1,ticketId,guildId:config.guildId,channelName:source.name||'ticket',ownerName,actorName,closedAt:new Date().toISOString(),ownerId:owner,actorId:actor,initialText:redact(metadata.initialText||''),openedAt:metadata.created||null,review:metadata.review||{},messages:messages.reverse()};
  if(Buffer.byteLength(JSON.stringify(snapshot))>64_000_000)throw new Error('Replay archive exceeds 64 MB; ticket retained');
  if(!snapshot.review.violation)snapshot.review.violation=await evaluateTranscriptReview(snapshot);
  const url=await publish(ticketId,content,snapshot,[...assets.values()]);
  const archiveLink=websiteEnabled()?/^lithium-d1:\/\/archive\/ticket-[a-f0-9]{16}\.txt$/:postgresEnabled()?/^lithium-postgres:\/\/archive\/ticket-[a-f0-9]{16}\.txt$/:process.env.ARCHIVE_BACKEND==='supabase'?/^https:\/\/osavauxqnqfecpxahwgp\.supabase\.co\/storage\/v1\/object\/authenticated\/lithium-transcripts\/ticket-[a-f0-9]{16}\.txt$/:/^https:\/\/github\.com\/Skarmy225\/Ghost\.lua\/blob\/lithium-transcripts\/ticket-[a-f0-9]{16}\.txt$/;
  if(!archiveLink.test(url)||!url.endsWith('ticket-'+ticketId+'.txt'))throw new Error('Invalid archive link');
  if(independent){
    store.data.pendingTranscriptLogs??={};
    store.data.pendingTranscriptLogs[ticketId]={channel,ownerName,actorName};
    await store.save();
    await flushTranscriptLogs(rest);
  }else await deliverLog(rest,ticketId,ownerName,actorName,destination);
  return {ticketId,url};
}
let flushing=false;
export async function flushTranscriptLogs(rest){
  if(flushing)return;
  flushing=true;
  try{
    for(const [id,item] of Object.entries(store.data.pendingTranscriptLogs||{}).slice(0,10)){
      const destination=config.logChannel;
      try{await privateLogChannel(rest,item.channel);}catch{return;}
      if(store.data.pendingTranscriptLogs[id]!==item)continue;
      try{await deliverLog(rest,id,item.ownerName,item.actorName,destination);}catch{return;}
      delete store.data.pendingTranscriptLogs[id];
      await store.save();
    }
  }finally{flushing=false;}
}
async function deliverLog(rest,ticketId,ownerName,actorName,destination){
  if(destination!==config.logChannel)throw Error('Transcript channel changed');
  store.data.transcriptLogs??={};const refs=store.data.transcriptLogs[ticketId]||[];
  let logged=false;
  for(const ref of refs.filter(r=>r.channel===destination))try{await rest.patch(Routes.channelMessage(ref.channel,ref.message),{body:transcriptLog(ticketId,ownerName,actorName)});logged=true;}catch(e){if(e.status!==404)throw e;}
  if(!logged){const log=await rest.post(Routes.channelMessages(destination),{body:{...transcriptLog(ticketId,ownerName,actorName),nonce:'log-'+ticketId,enforce_nonce:true}});if(log?.id)refs.push({channel:destination,message:log.id});}
  store.data.transcriptLogs[ticketId]=refs;await store.save();
}
export async function privateLogChannel(rest,channel) {
  if(!config.logChannel||config.logChannel===channel)throw new Error('Configure a separate private log channel');
  const log=await rest.get(Routes.channel(config.logChannel));
  if(log.guild_id!==config.guildId||log.type!==0||!log.permission_overwrites?.some(p=>p.id===config.guildId&&(BigInt(p.deny)&1024n)))throw new Error('Private log channel required');
  if(log.permission_overwrites?.some(p=>(BigInt(p.allow)&1024n)&&![config.staffRole,config.appId,...config.ownerIds].includes(p.id)))throw new Error('Unexpected log channel reader');
  return log;
}
export function transcriptLog(ticketId,ownerName,actorName){
 return {flags:4096,content:`ticket: ${ticketId} · owner: ${clean(ownerName)} · closed by: ${clean(actorName)}`,components:[{type:1,components:[
  {type:2,style:1,label:'View transcript',custom_id:transcriptButtonId(ticketId)},
  {type:2,style:2,label:'Download',custom_id:transcriptButtonId(ticketId,'download')},
 ]}],allowed_mentions:{parse:[]}};
}
export function transcriptButtonId(ticketId,action='view'){
 if(!['view','download'].includes(action))throw new Error('Invalid transcript action');
 const signature=createHmac('sha256',store.key).update(`${config.guildId}:transcript:${ticketId}${action==='download'?':download':''}`).digest('base64url').slice(0,22);
 return `transcript:${action}:${ticketId}:${signature}`;
}
function snapshotMessage(m){
 const author=m.author||{};
 const avatar=author.id&&/^[a-f0-9_]+$/i.test(author.avatar||'')?`https://cdn.discordapp.com/avatars/${author.id}/${author.avatar}.png?size=128`:null;
 return {id:String(m.id),timestamp:m.timestamp||null,editedTimestamp:m.edited_timestamp||null,author:{name:nameOf(author),avatar,bot:!!author.bot},content:redact(m.content||''),
  componentText:textsOf(m.components).map(redact),embeds:(m.embeds||[]).map(e=>({title:redact(e.title||''),description:redact(e.description||''),color:e.color,fields:(e.fields||[]).map(f=>({name:redact(f.name),value:redact(f.value),inline:!!f.inline})),image:e.image?.url||null,thumbnail:e.thumbnail?.url||null,footer:redact(e.footer?.text||'')})),
  attachments:(m.attachments||[]).map(a=>({name:String(a.filename||'file'),url:a.url,size:a.size,contentType:a.content_type})),replyTo:m.message_reference?.message_id||null};
}

export async function deleteTranscriptLogs(rest,ticketId){
 for(const ref of Object.keys(store.data.pendingTranscriptLogs||{}))if(!ticketId||ref===ticketId)delete store.data.pendingTranscriptLogs[ref];
 let count=0;const channels=new Set([config.logChannel].filter(Boolean));
 for(const [ref,logs]of Object.entries(store.data.transcriptLogs||{}))if(!ticketId||ref===ticketId)for(const l of logs)channels.add(l.channel);
 for(const logChannel of channels)try{
  const channel=await rest.get(Routes.channel(logChannel));if(channel.guild_id!==config.guildId)throw new Error('Wrong log guild');
  for await(const page of messagePages(rest,logChannel))for(const m of page){
   if(m.author?.id===config.appId&&/^ticket: [a-f0-9]{16}\b/.test(m.content||'')&&(!ticketId||m.content.startsWith(`ticket: ${ticketId} `))){
    try{await rest.delete(Routes.channelMessage(logChannel,m.id));count++;}catch(e){if(e.status!==404)throw e;}
   }
  }
 }catch(e){if(e.status!==404)throw e;}
 for(const ref of Object.keys(store.data.transcriptLogs||{}))if(!ticketId||ref===ticketId)delete store.data.transcriptLogs[ref];await store.save();
 return count;
}
