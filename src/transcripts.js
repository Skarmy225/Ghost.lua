import { Routes } from '@discordjs/core';
import { randomBytes } from 'node:crypto';
import { config } from './config.js';
import { textsOf } from './ui.js';
import { redact } from './security.js';
import { publishTranscript } from './github-archive.js';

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
  if(!config.logChannel||config.logChannel===channel)throw new Error('Configure a separate private log channel');
  const log=await rest.get(Routes.channel(config.logChannel));
  if(log.guild_id!==config.guildId||log.type!==0||!log.permission_overwrites?.some(p=>p.id===config.guildId&&(BigInt(p.deny)&1024n)))throw new Error('Private log channel required');
  if(log.permission_overwrites?.some(p=>(BigInt(p.allow)&1024n)&&![config.staffRole,config.appId,...config.ownerIds].includes(p.id)))throw new Error('Unexpected log channel reader');
  const source=await rest.get(Routes.channel(channel));
  if(!source.permission_overwrites?.some(p=>p.id===config.appId&&(BigInt(p.allow)&65536n)))throw new Error('Cannot verify transcript read permission');
  const ticketId=metadata.ticketId||randomBytes(8).toString('hex');
  const lookup=async(id,saved)=>{try{const user=await rest.get(Routes.user(id));if(!user?.username)throw new Error('Missing username');return nameOf(user);}catch{if(saved)return clean(saved);throw new Error('Cannot resolve ticket username');}};
  const ownerName=await lookup(owner,metadata.ownerName),actorName=await lookup(actor,metadata.actorName);
  const lines=[];let total=0;
  for await(const page of messagePages(rest,channel))for(const m of page){
    const line=redact(`[${m.timestamp||''}] ${nameOf(m.author)}\n${[m.content,...textsOf(m.components),...(m.attachments||[]).map(a=>`[attachment link; may expire] ${a.filename}: ${a.url}`)].filter(Boolean).join('\n')}\n\n`);
    total+=Buffer.byteLength(line);if(total>64_000_000)throw new Error('Transcript exceeds 64 MB; ticket retained');
    lines.push(line);
  }
  if(!lines.length)throw new Error('Empty history: refusing to delete');
  const content=`Ticket: ${ticketId}\nOwner: ${ownerName}\nClosed by: ${actorName}\nOldest messages first. Attachment links may expire.\n\n${lines.reverse().join('')}`;
  const url=await publish(ticketId,content);
  if(!/^https:\/\/github\.com\/Skarmy225\/Ghost\.lua\/blob\/lithium-transcripts\/ticket-[a-f0-9]{16}\.txt$/.test(url))throw new Error('Invalid archive link');
  await rest.post(Routes.channelMessages(config.logChannel),{body:{content:`ticket: ${ticketId}\nowner: ${clean(ownerName)}\nclosed by: ${clean(actorName)}\ndownload: ${url}`,allowed_mentions:{parse:[]}}});
  return {ticketId,url};
}
