import { Routes } from '@discordjs/core';
import { randomBytes, createHmac } from 'node:crypto';
import { config } from './config.js';
import { textsOf } from './ui.js';
import { redact } from './security.js';
import { publishTranscript } from './github-archive.js';
import {store} from './settings.js';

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
  await privateLogChannel(rest,channel);
  const source=await rest.get(Routes.channel(channel));
  if(!source.permission_overwrites?.some(p=>p.id===config.appId&&(BigInt(p.allow)&65536n)))throw new Error('Cannot verify transcript read permission');
  const ticketId=metadata.ticketId||randomBytes(8).toString('hex');
  const lookup=async(id,saved)=>{try{const user=await rest.get(Routes.user(id));if(!user?.username)throw new Error('Missing username');return nameOf(user);}catch{if(saved)return clean(saved);throw new Error('Cannot resolve ticket username');}};
  const ownerName=await lookup(owner,metadata.ownerName),actorName=await lookup(actor,metadata.actorName);
  const lines=[],messages=[];let total=0;
  for await(const page of messagePages(rest,channel))for(const m of page){
    const line=redact(`[${m.timestamp||''}] ${nameOf(m.author)}\n${[m.content,...textsOf(m.components),...(m.embeds||[]).flatMap(e=>[e.title,e.description,...(e.fields||[]).map(f=>`${f.name}: ${f.value}`),e.footer?.text]),...(m.attachments||[]).map(a=>`[attachment link; may expire] ${a.filename}: ${a.url}`)].filter(Boolean).join('\n')}\n\n`);
    total+=Buffer.byteLength(line);if(total>64_000_000)throw new Error('Transcript exceeds 64 MB; ticket retained');
    lines.push(line);messages.push(snapshotMessage(m));
    if(messages.length>10000)throw new Error('Too many messages for a replay; ticket retained');
  }
  if(!lines.length)throw new Error('Empty history: refusing to delete');
  const content=`Ticket: ${ticketId}\nOwner: ${ownerName}\nClosed by: ${actorName}\nOldest messages first. Attachment links may expire.\n\n${lines.reverse().join('')}`;
  const snapshot={version:1,ticketId,guildId:config.guildId,channelName:source.name||'ticket',ownerName,actorName,closedAt:new Date().toISOString(),messages:messages.reverse()};
  if(Buffer.byteLength(JSON.stringify(snapshot))>64_000_000)throw new Error('Replay archive exceeds 64 MB; ticket retained');
  const url=await publish(ticketId,content,snapshot);
  if(!/^https:\/\/github\.com\/Skarmy225\/Ghost\.lua\/blob\/lithium-transcripts\/ticket-[a-f0-9]{16}\.txt$/.test(url))throw new Error('Invalid archive link');
  await rest.post(Routes.channelMessages(config.logChannel),{body:transcriptLog(ticketId,ownerName,actorName)});
  return {ticketId,url};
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

export async function deleteTranscriptLogs(rest){
 await privateLogChannel(rest,'');let count=0;
 for await(const page of messagePages(rest,config.logChannel))for(const m of page){
  if(m.author?.id===config.appId&&/^ticket: [a-f0-9]{16}\b/.test(m.content||'')){
   await rest.delete(Routes.channelMessage(config.logChannel,m.id));count++;
  }
 }
 return count;
}
