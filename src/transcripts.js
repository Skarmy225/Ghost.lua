import { Routes } from '@discordjs/core';
import { config } from './config.js';
import { textsOf } from './ui.js';
import { redact } from './security.js';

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
export async function archiveTranscript(rest, channel, owner, actor) {
  if (!config.logChannel || config.logChannel === channel) throw new Error('Configure a separate private log channel');
  const log = await rest.get(Routes.channel(config.logChannel));
  if (log.guild_id !== config.guildId || log.type !== 0 || !log.permission_overwrites?.some(p=>p.id===config.guildId && (BigInt(p.deny)&1024n))) throw new Error('Private log channel required');
  if (log.permission_overwrites?.some(p => (BigInt(p.allow)&1024n) && ![config.staffRole,config.appId,...config.ownerIds].includes(p.id))) throw new Error('Unexpected log channel reader');
  const source = await rest.get(Routes.channel(channel));
  const botOverwrite = source.permission_overwrites?.find(p=>p.id===config.appId);
  if (!botOverwrite || (BigInt(botOverwrite.allow)&65536n)===0n) throw new Error('Cannot verify transcript read permission');
  let part=1, count=0, buffer='', total=0;
  const batch=Date.now();
  const upload=async()=>{
    if (!buffer) return;
    const name=`ticket-${owner}-${batch}-part-${part++}.txt`;
    await rest.post(Routes.channelMessages(config.logChannel),{body:{content:`Ticket ${channel}, owner ${owner}, closed by ${actor}. Newest messages first. Part ${part-1}.`,allowed_mentions:{parse:[]},attachments:[{id:0,filename:name}]},files:[{name,data:Buffer.from(buffer,'utf8')}]});
    buffer='';
  };
  for await (const page of messagePages(rest,channel)) {
    for (const m of page) {
      const line=redact(`[${m.timestamp || ''}] ${m.author?.username || '?'} (${m.author?.id || '?'})\n${[m.content,...textsOf(m.components),...(m.attachments||[]).map(a=>`[attachment link; may expire] ${a.filename}: ${a.url}`)].filter(Boolean).join('\n')}\n\n`);
      total+=Buffer.byteLength(line); if(total>64_000_000) throw new Error('Transcript exceeds 64 MB operational cap; channel retained');
      if(Buffer.byteLength(buffer)+Buffer.byteLength(line)>1_500_000) await upload();
      buffer+=line;count++;
    }
  }
  if(!count) throw new Error('Empty history: refusing to delete');
  await upload();
  await rest.post(Routes.channelMessages(config.logChannel),{body:{content:`Transcript complete for ticket ${channel}: ${count} messages, ${part-1} parts. Attachments are linked, not permanently archived.`,allowed_mentions:{parse:[]}}});
}
