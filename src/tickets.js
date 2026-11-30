import { Routes } from '@discordjs/core';
import { config } from './config.js';
import { askAI } from './ai.js';
import { accountSummary } from './account.js';
import { store, isOwner, reserveAiCall } from './settings.js';
import { safeLog, signTicket, matches, redact } from './security.js';
import { downloadAttachment, describeAttachments } from './attachments.js';
import { archiveTranscript } from './transcripts.js';
import { FLAGS, STYLE, GREY, BLURPLE, PROBLEMS, text, sep, row, card, v2, v2Private, notice, ts, textsOf, field, ticketButtons, ticketModal, supportPanel } from './ui.js';

let rest, botId = '', stopping = false;
const aiOperations = new Set();
export function initTickets(r) { rest = r; }
export function setBotUser(id) { botId = id; }
const channels = new Set(), opening = new Set(), closing = new Set(), busy = new Set(), pending = new Map();
const topicText = (id, t) => `lithium-ticket:${t.owner}:${signTicket(store.key, config.guildId, id, t.owner)}`;
export function rememberChannel(ch) {
  if (!ch?.id || ch.guild_id && ch.guild_id !== config.guildId) return;
  const t = store.data.tickets[ch.id];
  if (t && matches(ch.topic, topicText(ch.id, t))) channels.add(ch.id);
  else channels.delete(ch.id);
}
export function forgetChannel(id) {
  channels.delete(id); clearTimeout(pending.get(id)); pending.delete(id);
  delete store.data.tickets[id]; store.save().catch(e => safeLog('[store-delete]', e));
}
export function stopTickets() { stopping = true; for (const timer of pending.values()) clearTimeout(timer); pending.clear(); return Promise.allSettled([...aiOperations]); }
export async function recoverTicket(id) {
  const t = store.data.tickets[id];
  if (!t || closing.has(id) || opening.has(t.owner)) throw new Error('No recoverable ticket');
  const channel = await rest.get(Routes.channel(id));
  if (channel.guild_id !== config.guildId) throw new Error('Wrong guild');
  await setAi(id,t,false);
  const body = {topic:topicText(id,t)};
  if (t.originalOverwrites) body.permission_overwrites=t.originalOverwrites;
  const restored=await rest.patch(Routes.channel(id),{body});
  t.closing=false;delete t.originalOverwrites;await store.save();rememberChannel(restored);
  await post(id,[text('Ticket recovered. Staff will help here.'),ticketButtons(false)]);
}
async function ticketOf(id) {
  const t = store.data.tickets[id]; if (!t) return null;
  const channel = await rest.get(Routes.channel(id));
  if (channel.guild_id !== config.guildId || !matches(channel.topic, topicText(id, t))) return null;
  return t;
}
async function setAi(id, t, on) {
  t.ai = on; t.generation = (t.generation || 0) + 1;
  if (!on) { clearTimeout(pending.get(id)); pending.delete(id); }
  await store.save();
}
const openTicketOf = owner => Object.keys(store.data.tickets).find(id => store.data.tickets[id].owner === owner);
function isStaff(member) {
  if (isOwner(member?.user?.id)) return true;
  const perms = BigInt(member?.permissions || '0');
  return (!!config.staffRole && member?.roles?.includes(config.staffRole)) || !!(perms & (8n | 32n));
}
async function staffMessage(m) {
  if (isOwner(m.author.id) || m.member?.roles?.includes(config.staffRole)) return true;
  const roles = await rest.get(Routes.guildRoles(config.guildId));
  return roles.some(r => (r.id === config.guildId || m.member?.roles?.includes(r.id)) && !!(BigInt(r.permissions) & (8n | 32n)));
}
const reply = (i, children) => rest.post(Routes.interactionCallback(i.id, i.token), {body: {type: 4, data: {...v2Private(children), allowed_mentions: {parse: []}}}});
const defer = i => rest.post(Routes.interactionCallback(i.id, i.token), {body: {type: 5, data: {flags: 64}}});
const finish = (i, children) => rest.patch(Routes.webhookMessage(config.appId, i.token), {body: {flags: FLAGS.V2, components: [card(children)], allowed_mentions: {parse: []}}});
const post = (id, children, accent = BLURPLE, mentions = {}) => rest.post(Routes.channelMessages(id), {body: {...v2(children, accent), allowed_mentions: {parse: [], ...mentions}}});

export async function onInteraction(i) {
  const user = i.member?.user; if (!user || i.guild_id !== config.guildId) return;
  if (i.type === 2 && i.data?.name === 'support-panel') {
    if (!isOwner(user.id)) return reply(i, notice('Owner only', 'Only the bot owner can post panels.'));
    await defer(i);
    await rest.post(Routes.channelMessages(i.channel?.id ?? i.channel_id), {body: {...supportPanel(), allowed_mentions: {parse: []}}});
    return finish(i, notice('Panel posted', 'Customers can open tickets here.'));
  }
  if (i.type === 3 && i.data?.custom_id === 'support:open') {
    const existing = openTicketOf(user.id);
    if (existing) {
      try { await rest.get(Routes.channel(existing)); } catch(e) {if(e.status === 404){forgetChannel(existing);await store.save();}else throw e;}
    }
    if (openTicketOf(user.id)) return reply(i, notice('Existing ticket', `Continue in <#${existing}>.`));
    return rest.post(Routes.interactionCallback(i.id, i.token), {body: {type: 9, data: ticketModal()}});
  }
  if (i.type === 5 && i.data?.custom_id === 'support:form') {
    await defer(i);
    if (opening.has(user.id)) return finish(i, notice('Please wait', 'Your ticket is being opened.'));
    opening.add(user.id);
    try { return await finish(i, await openTicket(i, user)); }
    catch (e) { safeLog('[open]', e); return finish(i, notice('Ticket setup failed', 'If a ticket was created, staff can recover or close it. Please contact staff.')); }
    finally { opening.delete(user.id); }
  }
  if (i.type === 3 && ['support:human', 'support:close', 'support:close-yes'].includes(i.data?.custom_id)) {
    await defer(i); const id = i.channel?.id ?? i.channel_id; const t = await ticketOf(id);
    if (!t || t.owner !== user.id && !isStaff(i.member)) return finish(i, notice('Not allowed', 'Only this ticket owner or staff can use this action.'));
    if (i.data.custom_id === 'support:human') {
      await setAi(id, t, false);
      await post(id, [text(`A person will take over. ${config.staffRole ? `<@&${config.staffRole}>` : ''}`)], BLURPLE, {roles: config.staffRole ? [config.staffRole] : []});
      return finish(i, notice('AI stopped', 'Staff have been notified.'));
    }
    if (i.data.custom_id === 'support:close') return finish(i, [text('### Close this ticket?\nThe channel is deleted only after the transcript is uploaded.'), row([{label: 'Yes, close it', id: 'support:close-yes', style: STYLE.DANGER}])]);
    if (closing.has(id)) return finish(i, notice('Already closing', 'Please wait.'));
    closing.add(id);
    await finish(i, notice('Archiving', 'The channel stays open if saving the transcript fails.'));
    try { await closeTicket(id, t, user.id); }
    catch (e) { safeLog('[close]', e); await post(id, [text('Ticket kept open: archiving or deletion failed. Staff should check the private log channel and retry.')], GREY); }
    finally { closing.delete(id); }
  }
}

const VIEW = 1024n, SEND = 2048n, EMBED = 16384n, ATTACH = 32768n, HISTORY = 65536n, MANAGE = 16n;
const ALLOW = String(VIEW | SEND | EMBED | ATTACH | HISTORY);
async function openTicket(i, user) {
  const existing = openTicketOf(user.id);
  if (existing) {
    try { await rest.get(Routes.channel(existing)); return notice('Existing ticket', `Continue in <#${existing}>.`); }
    catch(e) { if (e.status === 404) { forgetChannel(existing); await store.save(); } else throw e; }
  }
  const kind = String(field(i.data, 'kind')?.value || 'other');
  const details = String(field(i.data, 'details')?.value || '').trim();
  const share = field(i.data, 'share')?.value === true, consent = field(i.data, 'consent')?.value === true;
  if (!Object.hasOwn(PROBLEMS, kind) || details.length < 10 || details.length > 1500) return notice('Invalid form', 'Check the problem type and description.');
  if (!config.staffRole || !config.ticketCategory || !config.logChannel) return notice('Support not configured', 'The owner must set the staff role, category and private log channel.');
  const roles = await rest.get(Routes.guildRoles(config.guildId));
  if (config.staffRole === config.guildId || !roles.some(r => r.id === config.staffRole)) return notice('Support unavailable', 'The staff role needs checking.');
  const category = await rest.get(Routes.channel(config.ticketCategory));
  if (category.guild_id !== config.guildId || category.type !== 4) return notice('Support unavailable', 'The ticket category needs checking.');
  if (Object.keys(store.data.tickets).length >= 100) return notice('Support busy', 'Please contact staff; there are too many open tickets.');
  if ((store.data.ticketCooldowns?.[user.id] || 0) > Date.now() - 60000) return notice('Please wait', 'You can create at most one ticket per minute.');
  const now = Date.now();
  store.data.ticketCooldowns = Object.fromEntries(Object.entries(store.data.ticketCooldowns || {}).filter(([,at]) => at > now - 60000));
  store.data.ticketCooldowns[user.id] = now; await store.save();
  const slug = (user.username || 'user').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0,20);
  const overwrites = [{id: config.guildId, type: 0, deny: String(VIEW)}, {id: user.id, type: 1, allow: ALLOW}, {id: botId, type: 1, allow: String(BigInt(ALLOW) | MANAGE)}, {id: config.staffRole, type: 0, allow: ALLOW}];
  let channel = await rest.post(Routes.guildChannels(config.guildId), {body: {name: `ticket-${slug}`, type: 0, topic: 'Lithium setup in progress', parent_id: config.ticketCategory, permission_overwrites: overwrites}});
  const t = {owner: user.id, ai: consent && config.aiEnabled && !!config.aiKey, consent, share, aiCalls: 0, generation: 0, created: now, initialText: `Problem type: ${PROBLEMS[kind].label}\n${redact(details)}`, headerId: null};
  store.data.tickets[channel.id] = t; await store.save();
  channel = await rest.patch(Routes.channel(channel.id), {body: {topic: topicText(channel.id, t)}}); rememberChannel(channel);
  const files = []; let size = 0;
  for (const id of (field(i.data, 'files')?.values || []).slice(0,3)) {
    const a = i.data.resolved?.attachments?.[id];
    try { const data = await downloadAttachment(a, Math.min(4_000_000, 8_000_000-size)); size += data.length; files.push({name: `${files.length}-${String(a.filename || 'file').replace(/[^\w.-]/g,'_').slice(0,100)}`, data}); }
    catch { /* Rejected files are not sent to an AI. */ }
  }
  const account = share ? await accountSummary(user.id) : null;
  const header = [text(`## Ticket: ${PROBLEMS[kind].label}\nOpened by <@${user.id}> ${ts(new Date())}`), sep(), text(`**What happened**\n${redact(details)}`)];
  if (account) header.push(text(`Account: ${account}`));
  for (const f of files) header.push({type: 13, file: {url: `attachment://${f.name}`}});
  header.push(sep(), text(t.ai ? 'AI assistance enabled with your consent. Reply here or ask for a human.' : 'Staff-only ticket. AI will not process this conversation.'), ticketButtons(t.ai));
  const message = await rest.post(Routes.channelMessages(channel.id), {body: {flags: FLAGS.V2, components: [card(header)], attachments: files.map((f,id)=>({id,filename:f.name})), allowed_mentions: {parse: []}}, files});
  t.headerId = message.id; await store.save();
  if (t.ai) answerSoon(channel.id, 0);
  else await post(channel.id, [text(`<@&${config.staffRole}> new support ticket`)], BLURPLE, {roles: [config.staffRole]});
  return notice('Ticket opened', `<#${channel.id}> is visible to you, staff and server administrators.`);
}

export async function onMessage(m) {
  if (m.guild_id !== config.guildId || m.author?.bot || m.webhook_id || !channels.has(m.channel_id)) return;
  const t = store.data.tickets[m.channel_id]; if (!t) return;
  if (m.author.id !== t.owner) { if (await staffMessage(m)) await setAi(m.channel_id, t, false); return; }
  if (t.ai && config.aiEnabled) answerSoon(m.channel_id);
}
function answerSoon(id, delay = config.aiCooldownMs) {
  if (stopping) return;
  clearTimeout(pending.get(id));
  pending.set(id, setTimeout(() => { pending.delete(id); const op = runAnswer(id); aiOperations.add(op); op.catch(e => safeLog('[answer]',e)).finally(()=>aiOperations.delete(op)); }, delay));
}
export async function runAnswer(id) {
  if (stopping) return;
  if (busy.has(id) || busy.size >= 2) return answerSoon(id, 10000);
  busy.add(id);
  const typing = setInterval(() => rest.post(Routes.channelTyping(id)).catch(()=>{}), 8000);
  try {
    const t = await ticketOf(id);
    if (!t?.ai || t.closing || !t.consent || !config.aiEnabled || !config.aiKey) return;
    const generation = t.generation || 0, revision = config.revision || 0;
    const convo = await conversation(id, t);
    if (convo.at(-1)?.role !== 'user') return;
    if (!t.ai || t.closing || stopping || !config.aiEnabled || (t.generation || 0) !== generation || (config.revision || 0) !== revision) return;
    if (!await reserveAiCall(t)) {
      await setAi(id, t, false);
      await post(id, [text(`AI limit reached. <@&${config.staffRole}> please take over.`), ticketButtons(false)], BLURPLE, {roles:[config.staffRole]}); return;
    }
    const answer = await askAI(convo, t.share ? await accountSummary(t.owner) : null);
    const current = await ticketOf(id);
    if (stopping || !current?.ai || current.closing || !config.aiEnabled || (current.generation || 0) !== generation || (config.revision || 0) !== revision) return;
    if (!answer) { await setAi(id, t, false); await post(id, [text(`AI unavailable. <@&${config.staffRole}> please take over.`), ticketButtons(false)], BLURPLE, {roles:[config.staffRole]}); return; }
    await post(id, [text(`**Lithium AI**\n${redact(answer).slice(0,3600)}`), text('AI answer. Reply here or request a human.'), ticketButtons(true)]);
  } finally { clearInterval(typing); busy.delete(id); }
}
async function conversation(id, t) {
  // The opening form persists separately, so it cannot fall out of a 100-message window.
  const msgs = await rest.get(Routes.channelMessages(id), {query: new URLSearchParams({limit:'100'})});
  const recent = []; let budget = 18000, attachmentBudget = 3;
  for (const m of msgs.filter(m => m.id !== t.headerId).slice(0,20)) {
    if (budget <= 0) break;
    if (m.author?.id === t.owner) {
      const desc = attachmentBudget ? await describeAttachments((m.attachments || []).slice(0,attachmentBudget)) : {text:'',images:[]};
      attachmentBudget -= Math.min(attachmentBudget, m.attachments?.length || 0);
      const content = redact((m.content || '') + desc.text).slice(0,Math.min(budget,6000)); budget -= content.length;
      recent.push({role:'user', content:desc.images.length ? [{type:'text',text:content || 'Customer screenshot'},...desc.images] : content || '[attachment]'});
    } else if (m.author?.id === botId) {
      const first = textsOf(m.components)[0];
      if (first?.startsWith('**Lithium AI**')) {const content=redact(first.slice('**Lithium AI**'.length)).slice(0,Math.min(budget,3600));budget-=content.length;recent.push({role:'assistant',content});}
    }
  }
  const initial = {role:'user',content:t.initialText};
  if (t.headerId && !recent.length && attachmentBudget) {
    const header = await rest.get(Routes.channelMessage(id,t.headerId)); const desc = await describeAttachments(header.attachments);
    const content = t.initialText + desc.text;
    initial.content = desc.images.length ? [{type:'text',text:content},...desc.images] : content;
  }
  return [initial,...recent.reverse()];
}
async function closeTicket(id,t,actor) {
  t.closing=true; await setAi(id,t,false);
  const source = await rest.get(Routes.channel(id));
  const original = t.originalOverwrites || source.permission_overwrites;
  t.originalOverwrites=original;await store.save();
  try {
    // Freeze normal participants while archiving. Administrators can bypass Discord overwrites.
    const frozen = original.map(p => p.id === botId ? p : {...p, allow:String(BigInt(p.allow) & ~SEND), deny:String(BigInt(p.deny) | SEND)});
    await rest.patch(Routes.channel(id), {body:{permission_overwrites:frozen}});
    const latest = await rest.get(Routes.channelMessages(id),{query:new URLSearchParams({limit:'1'})});
    await archiveTranscript(rest,id,t.owner,actor);
    const after = await rest.get(Routes.channelMessages(id),{query:new URLSearchParams({limit:'1'})});
    if (!latest.length || latest[0].id !== after[0]?.id) throw new Error('Ticket changed during archiving; retry');
    await rest.delete(Routes.channel(id),{reason:'Ticket archived and closed'}); forgetChannel(id); await store.save();
  } catch(e) {
    t.closing=false;
    try {await rest.patch(Routes.channel(id),{body:{permission_overwrites:original}});delete t.originalOverwrites;} catch(err){safeLog('[unfreeze]',err);}
    await store.save();throw e;
  }

}
