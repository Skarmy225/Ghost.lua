import {recordAudit,auditId} from './audit-log.js';
import {RESOLUTION_QUESTION,confirmsResolution} from './ticket-resolution.js';
import {initServerContext} from './server-context.js';
import {recordSupportIntent} from './support-intent.js';
import { randomBytes } from 'node:crypto';
import { Routes } from '@discordjs/core';
import { config } from './config.js';
import { askAI } from './ai.js';
import {startTyping,stopChannelTyping,stopAllTyping} from './typing.js';
import { resetHwid } from './account.js';
import { store, isOwner, reserveAiCall } from './settings.js';
import { safeLog, signTicket, matches, redact } from './security.js';
import { describeAttachments } from './attachments.js';
import {storeUpload,markUploadsClosed,auditSupport} from './support-storage.js';
import { archiveTranscript, privateLogChannel } from './transcripts.js';
import { FLAGS, card, v2Private, notice, textsOf, ticketPanel, ticketUsesAi, ticketModal, field, PROBLEMS, supportPanel, supportPanelFiles } from './ui.js';

let rest, archive=archiveTranscript, botId = '', stopping = false;
const aiOperations = new Set();
export function initTickets(r,archiveFn=archiveTranscript) { rest = r;archive=archiveFn;initServerContext(r,()=>store.data.serverKnowledgeSources||{},()=>store.data.verification?.role||''); }
export function setBotUser(id) { botId = id; }
const channels = new Set(), opening = new Set(), closing = new Set(), busy = new Set(), pending = new Map();
const controls=new Set();
const topicText = (id, t) => `lithium-ticket:${t.owner}:${signTicket(store.key, config.guildId, id, t.owner)}`;
export function rememberChannel(ch) {
  if (!ch?.id || ch.guild_id && ch.guild_id !== config.guildId) return;
  const t = store.data.tickets[ch.id];
  if (t && matches(ch.topic, topicText(ch.id, t))) channels.add(ch.id);
  else channels.delete(ch.id);
}
export function forgetChannel(id) {
  stopChannelTyping(id);
  const removed=store.data.tickets[id];
  if(removed?.staffAlertMessage&&removed.staffAlertChannel)rest.delete(Routes.channelMessage(removed.staffAlertChannel,removed.staffAlertMessage)).catch(e=>{if(e.status!==404)safeLog('[staff-alert-cleanup]',e);});
  if(removed?.ticketId)markUploadsClosed(removed.ticketId).catch(e=>safeLog('[upload-close]',e));
  channels.delete(id); clearTimeout(pending.get(id)); pending.delete(id);
  delete store.data.tickets[id]; store.save().catch(e => safeLog('[store-delete]', e));
}
export function stopTickets() { stopping = true; stopAllTyping(); for (const timer of pending.values()) clearTimeout(timer); pending.clear(); return Promise.allSettled([...aiOperations]); }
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
  delete t.closeConfirmation;t.panelError='Ticket recovered. Staff will help here.';await store.save();await refreshTicketPanel(id,t);
}
async function ticketOf(id) {
  const t = store.data.tickets[id]; if (!t) return null;
  const channel = await rest.get(Routes.channel(id));
  if (channel.guild_id !== config.guildId || !matches(channel.topic, topicText(id, t))) return null;
  return t;
}
async function setAi(id, t, on) {
  t.ai = on; t.generation = (t.generation || 0) + 1;
  if (!on) { stopChannelTyping(id);clearTimeout(pending.get(id)); pending.delete(id);delete t.resolutionCheck; }
  await store.save();
}
const discordName = u => u?.username ? `${u.global_name ? u.global_name+' (@' : '@'}${u.username}${u.discriminator&&u.discriminator!=='0'?'#'+u.discriminator:''}${u.global_name?')':''}` : 'Unknown user';
const openTicketsOf = owner => Object.keys(store.data.tickets).filter(id => store.data.tickets[id].owner === owner);
async function ownerAbsent(owner){
  try{await rest.get(Routes.guildMember(config.guildId,owner));return false;}
  catch(e){if(e.status===404&&e.code===10007)return true;throw e;}
}
export async function reconcileTicketOwners(removedOwner){
  const owners=removedOwner?[removedOwner]:new Set(Object.values(store.data.tickets).map(t=>t.owner));
  for(const owner of owners){
    const ids=openTicketsOf(owner);
    if(!ids.length||!owner||stopping)continue;
    try{if(!await ownerAbsent(owner))continue;}
    catch(e){safeLog('[ticket-member]',e);continue;}
    for(const id of ids){
      try{
        const t=await ticketOf(id);
        if(!stopping&&t?.owner===owner&&store.data.tickets[id]===t)
          await finishTicketClose(id,t,botId,'Lithium',{ownerLeft:true});
      }catch(e){safeLog('[ticket-departure]',e);}
    }
  }
}
async function openTicketLimit(owner){
 for(const id of openTicketsOf(owner)){try{await rest.get(Routes.channel(id));}catch(e){if(e.status!==404)throw e;forgetChannel(id);await store.save();}}
 const ids=openTicketsOf(owner);return ids.length>=config.ticketUserMaxOpen?ids[0]:null;
}
function isStaff(member) {
  if (isOwner(member?.user?.id)) return true;
  const perms = BigInt(member?.permissions || '0');
  return (!!config.staffRole && member?.roles?.includes(config.staffRole)) || !!(perms & (8n | 32n));
}
/** Anti-abuse gate for opening tickets. Staff and owners always pass. */
export function ticketAccess(){const a=store.data.ticketAccess||{};return {verifiedOnly:a.verifiedOnly===true,minAge:a.minAge!==false};}
export const TICKET_MIN_AGE_DAYS=7;
export function ticketAccessDenied(member,now=Date.now()){
  const id=member?.user?.id;if(!/^\d{17,20}$/.test(id||''))return notice('Not available','Could not identify your account.');
  if(isStaff(member))return null;
  const a=ticketAccess();
  if(a.minAge&&now-Number((BigInt(id)>>22n)+1420070400000n)<TICKET_MIN_AGE_DAYS*86400000)return notice('Account too new',`Discord accounts must be at least ${TICKET_MIN_AGE_DAYS} days old to open a ticket. Please ask for help in the server instead.`);
  const role=store.data.globalSetup?.verifiedRole;
  if(a.verifiedOnly&&!role)return notice('Support unavailable','The verification role needs to be configured. Please contact staff.');
  if(a.verifiedOnly&&role&&!member.roles?.includes(role))return notice('Verify first','Verify your account in the server, then open a ticket.');
  return null;
}
async function staffMessage(m) {
  if (isOwner(m.author.id) || m.member?.roles?.includes(config.staffRole)) return true;
  const roles = await rest.get(Routes.guildRoles(config.guildId));
  return roles.some(r => (r.id === config.guildId || m.member?.roles?.includes(r.id)) && !!(BigInt(r.permissions) & (8n | 32n)));
}
const reply = (i, children) => rest.post(Routes.interactionCallback(i.id, i.token), {body: {type: 4, data: {...v2Private(children), allowed_mentions: {parse: []}}}});
const defer = i => rest.post(Routes.interactionCallback(i.id, i.token), {body: {type: 5, data: {flags: 64}}});
const finish = (i, children) => rest.patch(Routes.webhookMessage(config.appId, i.token), {body: {flags: FLAGS.V2, components: [card(children)], allowed_mentions: {parse: []}}});
const refreshTicketPanel=(id,t)=>rest.patch(Routes.channelMessage(id,t.headerId),{body:{...ticketPanel(t),allowed_mentions:{parse:[]}}});
export async function refreshTicketAiPanels(){
  let updated=0,failed=0,changed=false;
  if(!config.aiEnabled){for(const timer of pending.values())clearTimeout(timer);pending.clear();}
  for(const [id,t]of Object.entries(store.data.tickets)){
    if(!t.headerId||t.closing)continue;
    try{if(await ticketOf(id)===t){
      const source=await rest.get(Routes.channel(id));
      const current=source.permission_overwrites?.find(p=>p.id===config.staffRole);
      const quiet=!!(config.aiEnabled&&ticketUsesAi(t)&&t.ai&&!t.staffNotified);
      if(config.staffRole&&(!current||quiet!==!!(BigInt(current.deny||0)&1024n))){
        const overwrites=(source.permission_overwrites||[]).filter(p=>p.id!==config.staffRole);
        overwrites.push({id:config.staffRole,type:0,allow:quiet?'0':ALLOW,deny:quiet?'1024':'0'});
        await rest.patch(Routes.channel(id),{body:{permission_overwrites:overwrites}});
      }
      await refreshTicketPanel(id,t);updated++;
    }}catch(e){safeLog('[ticket-panel-refresh]',e);failed++;}
  }
  for(const [channel,ids]of Object.entries(store.data.supportPanels||{}))for(const id of [...ids]){
    try{await rest.patch(Routes.channelMessage(channel,id),{body:{...supportPanel(),allowed_mentions:{parse:[]}},files:supportPanelFiles()});updated++;}
    catch(e){if(e.status===404){store.data.supportPanels[channel]=store.data.supportPanels[channel].filter(x=>x!==id);changed=true;}else{safeLog('[help-panel-refresh]',e);failed++;}}
  }
  if(changed)await store.save();return {updated,failed};
}
async function requestStaff(id,t,{silent=false,reason='Customer requested support'}={}){
  await setAi(id,t,false);
  if(!t.staffNotified){
    if(!config.staffRole)throw new Error('Staff role missing');
    const alertChannel=config.staffAlertChannel||config.logChannel;
    const destination=await rest.get(Routes.channel(alertChannel));
    if(destination.guild_id!==config.guildId||destination.type!==0||alertChannel===id||!destination.permission_overwrites?.some(p=>p.id===config.guildId&&(BigInt(p.deny||0)&1024n)))throw new Error('Invalid staff alert channel');
    const source=await rest.get(Routes.channel(id));
    const overwrites=(source.permission_overwrites||[]).filter(p=>p.id!==config.staffRole);
    overwrites.push({id:config.staffRole,type:0,allow:ALLOW,deny:'0'});
    await rest.patch(Routes.channel(id),{body:{permission_overwrites:overwrites}});
    const alert=await rest.post(Routes.channelMessages(alertChannel),{body:{content:`<@&${config.staffRole}> Support requested in <#${id}>.`,nonce:`staff-${id}`,enforce_nonce:true,allowed_mentions:{parse:[],roles:[config.staffRole]}}});
    t.staffAlertChannel=alertChannel;t.staffAlertMessage=alert.id;
    t.staffNotified=Date.now();t.silentHandoff=silent;
    await recordAudit({event_id:auditId('ticket-staff:'+t.ticketId),category:'tickets',action:'ticket.staff_requested',target:t.owner,resource:t.ticketId,detail:{channel_id:id,automatic:silent}}).catch(e=>safeLog('[ticket-audit]',e));
  }
  delete t.panelError;delete t.panelErrorType;delete t.closeConfirmation;await store.save();
}

export async function onInteraction(i) {
  const user = i.member?.user; if (!user || i.guild_id !== config.guildId) return;
  if (i.type === 2 && i.data?.name === 'panel') {
    if (!isOwner(user.id)) return reply(i, notice('Owner only', 'Only the bot owner can post panels.'));
    await defer(i);
    const channel=i.channel?.id??i.channel_id;
    const message=await rest.post(Routes.channelMessages(channel), {body: {...supportPanel(), allowed_mentions: {parse: []}},files:supportPanelFiles()});
    store.data.supportPanels??={};store.data.supportPanels[channel]=[...(store.data.supportPanels[channel]||[]),message.id].slice(-20);await store.save();
    return finish(i, notice('Panel posted', 'Customers can open tickets here.'));
  }
  if(i.type===3&&i.data?.custom_id==='support:open') {
    const denied=ticketAccessDenied(i.member);if(denied)return reply(i,denied);
    const existing=await openTicketLimit(user.id);
    if(existing)return reply(i,notice('Ticket limit reached',`You can have ${config.ticketUserMaxOpen} open tickets. Continue in <#${existing}>.`));
    return rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:9,data:ticketModal()}});
  }
  if(i.type===5&&i.data?.custom_id==='support:form') {
    await defer(i);
    if (opening.has(user.id)) return finish(i, notice('Please wait', 'Your ticket is being opened.'));
    opening.add(user.id);
    try { return await finish(i, await openTicket(i, user)); }
    catch (e) { safeLog('[open]', e); return finish(i, notice('Ticket setup failed', 'If a ticket was created, staff can recover or close it. Please contact staff.')); }
    finally { opening.delete(user.id); }
  }
  const action=i.data?.custom_id;
  if(i.type===3&&action?.startsWith('support:hwid:')){
    const id=i.channel?.id??i.channel_id,t=store.data.tickets[id],confirmation=t?.hwidConfirmation;
    if(!t||t.owner!==user.id||!confirmation||action!==`support:hwid:${t.ticketId}:${confirmation.nonce}`||i.message?.id!==confirmation.message||confirmation.expires<Date.now()||t.closing)return reply(i,notice('Confirmation unavailable','Only the ticket owner can use a fresh reset confirmation.'));
    await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});
    if(controls.has(id))return;controls.add(id);
    try{
      if(await ticketOf(id)!==t||t.hwidConfirmation!==confirmation||confirmation.expires<Date.now()||t.closing)return;
      delete t.hwidConfirmation;await store.save();
      await rest.patch(Routes.channelMessage(id,confirmation.message),{body:{flags:FLAGS.V2,components:[card(notice('PC reset','Checking your account…'))],allowed_mentions:{parse:[]}}});
      let result;
      try{await auditSupport(t.ticketId,t.owner,'tool',{name:'reset_hwid_confirmed',stage:'requested'});result=await resetHwid(t.owner);await auditSupport(t.ticketId,t.owner,'tool',{name:'reset_hwid_confirmed',result});}catch{result={ok:false,reason:'UNAVAILABLE'};}
      const text=result.ok?'Your PC link was reset. Open Lithium on the PC you want to use.':result.reason==='COOLDOWN'?`A reset is not available yet.${result.next_reset_at?' Next reset: '+result.next_reset_at:''}`:result.reason==='NO_PLAN'?'You need an active plan before resetting your PC link.':result.reason==='NO_DEVICE'?'There is no linked PC to reset.':'The reset could not be verified. Request staff before trying again.';
      await rest.patch(Routes.channelMessage(id,confirmation.message),{body:{flags:FLAGS.V2,components:[card(notice('PC reset',text))],allowed_mentions:{parse:[]}}});
    }finally{controls.delete(id);}return;
  }
  if (i.type === 3 && (['support:human','support:close','support:close-cancel'].includes(action)||action?.startsWith('support:close-yes'))) {
    const id=i.channel?.id??i.channel_id,t=store.data.tickets[id];
    if(!t||(t.owner!==user.id&&!isStaff(i.member))||!t.headerId||i.message?.id!==t.headerId)return reply(i,notice('Not allowed','Use the controls in this ticket’s original panel. Only its owner or staff can use them.'));
    // Acknowledge the button without creating an ephemeral or public response message.
    await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});
    if(controls.has(id)||closing.has(id)||t.closing)return;
    controls.add(id);
    try{
      if(await ticketOf(id)!==t)return;
      if(action==='support:human'){
        if(!ticketUsesAi(t)||t.staffNotified)return;
        try{await requestStaff(id,t);}catch(e){safeLog('[staff-request]',e);t.panelErrorType='ai';t.panelError='Could not notify staff. Please try Request staff again.';await store.save();}
        return await refreshTicketPanel(id,t);
      }
      if(action==='support:close'){
        t.closeConfirmation={actor:user.id,expires:Date.now()+120000,nonce:randomBytes(8).toString('hex')};delete t.resolutionCheck;delete t.panelError;delete t.panelErrorType;await store.save();return await refreshTicketPanel(id,t);
      }
      const confirmation=t.closeConfirmation;
      if(!confirmation||confirmation.actor!==user.id)return;
      if(action==='support:close-cancel'){delete t.closeConfirmation;await store.save();return await refreshTicketPanel(id,t);}
      if(action!==`support:close-yes:${confirmation.nonce}`||confirmation.expires<Date.now()){
        if(confirmation.expires<Date.now()){delete t.closeConfirmation;await store.save();await refreshTicketPanel(id,t);}return;
      }
      await finishTicketClose(id,t,user.id,discordName(user));
    }finally{controls.delete(id);}
  }
}

async function finishTicketClose(id,t,actor,actorName,options={}){
 if(closing.has(id)||t.closing||store.data.tickets[id]!==t)return;
 closing.add(id);t.closing=true;delete t.closeConfirmation;delete t.panelError;
 try{
  await store.save();
  if(t.headerId)await refreshTicketPanel(id,t).catch(e=>{if(e.code!==10008)throw e;});
  await closeTicket(id,t,actor,actorName,options);
 }catch(e){
  safeLog('[close]',e);t.closing=false;delete t.panelErrorType;
  if(e.code==='RESOLUTION_CHANGED'){
   t.ai=true;delete t.resolutionCheck;await store.save();await refreshTicketPanel(id,t);answerSoon(id);
  }else{
   t.panelError='Ticket kept open: the transcript could not be saved or the channel could not be deleted. Staff can check and retry.';await store.save();await refreshTicketPanel(id,t);
  }
 }finally{closing.delete(id);}
}

const VIEW = 1024n, SEND = 2048n, EMBED = 16384n, ATTACH = 32768n, HISTORY = 65536n, MANAGE = 16n;
const ALLOW = String(VIEW | SEND | EMBED | ATTACH | HISTORY);
async function openTicket(i, user) {
  const denied=ticketAccessDenied(i.member);if(denied)return denied;
  const existing = await openTicketLimit(user.id);
  if(existing)return notice('Ticket limit reached',`You can have ${config.ticketUserMaxOpen} open tickets. Continue in <#${existing}>.`);
  const kind=field(i.data,'kind')?.values?.[0]??field(i.data,'kind')?.value;
  const details=String(field(i.data,'details')?.value||'').trim();
  if(!Object.hasOwn(PROBLEMS,kind)||details.length>1500||(kind==='other'&&!details))return notice('Tell us the issue','Choose an issue type. If you choose Other, add a short description.');
  if (!config.staffRole || !config.ticketCategory || !config.logChannel) return notice('Support not configured', 'The owner must set the staff role, category and private log channel.');
  const roles = await rest.get(Routes.guildRoles(config.guildId));
  if (config.staffRole === config.guildId || !roles.some(r => r.id === config.staffRole)) return notice('Support unavailable', 'The staff role needs checking.');
  const category = await rest.get(Routes.channel(config.ticketCategory));
  if (category.guild_id !== config.guildId || category.type !== 4) return notice('Support unavailable', 'The ticket category needs checking.');
  if (Object.keys(store.data.tickets).length >= config.ticketMaxOpen) return notice('Support busy', 'Please contact staff; there are too many open tickets.');
  if ((store.data.ticketCooldowns?.[user.id] || 0) > Date.now() - config.ticketCooldownSeconds*1000) return notice('Please wait', `Please wait ${config.ticketCooldownSeconds} seconds between new tickets.`);
  const now = Date.now();
  store.data.ticketCooldowns = Object.fromEntries(Object.entries(store.data.ticketCooldowns || {}).filter(([,at]) => at > now - config.ticketCooldownSeconds*1000));
  store.data.ticketCooldowns[user.id] = now; await store.save();
  const slug = (user.username || 'user').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0,20);
  const overwrites = [{id: config.guildId, type: 0, deny: String(VIEW)}, {id: user.id, type: 1, allow: ALLOW}, {id: botId, type: 1, allow: String(BigInt(ALLOW) | MANAGE)}, {id: config.staffRole, type: 0, ...(config.aiEnabled&&config.aiKey?{deny:String(VIEW),allow:'0'}:{allow:ALLOW,deny:'0'})}];
  let channel = await rest.post(Routes.guildChannels(config.guildId), {body: {name: `🎟️・${slug}`, type: 0, topic: 'Lithium setup in progress', parent_id: config.ticketCategory, permission_overwrites: overwrites}});
  const t = {ticketId:randomBytes(8).toString('hex'),ownerName:discordName(user),owner: user.id, aiMode:config.aiEnabled&&!!config.aiKey,ai: config.aiEnabled && !!config.aiKey, hasOpeningDescription:!!details,consent: true, share: false, aiCalls: 0, generation: 0, created: now, initialText:`Issue: ${PROBLEMS[kind].label}${details?'\n'+redact(details):''}`, headerId: null};
  store.data.tickets[channel.id] = t; await store.save();
  channel = await rest.patch(Routes.channel(channel.id), {body: {topic: topicText(channel.id, t)}}); rememberChannel(channel);
  const message = await rest.post(Routes.channelMessages(channel.id), {body: {...ticketPanel(t), flags:FLAGS.V2|4096, allowed_mentions: {parse: [],...(!t.aiMode?{roles:[config.staffRole]}:{})}}});
  t.headerId = message.id; await store.save();
  await recordAudit({event_id:auditId('ticket-open:'+t.ticketId),category:'tickets',action:'ticket.opened',actor:user.id,target:user.id,resource:t.ticketId,detail:{channel_id:channel.id,issue_type:kind,ai_enabled:t.aiMode}}).catch(e=>safeLog('[ticket-audit]',e));
  if(t.ai&&t.hasOpeningDescription)answerSoon(channel.id);
  return notice('Ticket opened', `<#${channel.id}> is ready. ${t.aiMode?'Staff gain access when requested.':'Staff can help you here.'} Server administrators can also see it.`);
}

export async function onMessage(m) {
  if (m.guild_id !== config.guildId || m.author?.bot || m.webhook_id || !channels.has(m.channel_id)) return;
  const t = store.data.tickets[m.channel_id]; if (!t) return;
  if (m.author.id !== t.owner) { if (await staffMessage(m)) await setAi(m.channel_id, t, false); return; }
  if(t.resolutionCheck&&!confirmsResolution(m.content)){delete t.resolutionCheck;await store.save();}
  if (t.ai && t.aiMode!==false && config.aiEnabled) answerSoon(m.channel_id);
}
function answerSoon(id, delay = Math.max(4000,config.aiCooldownMs)) {
  if (stopping) return;
  clearTimeout(pending.get(id));
  pending.set(id, setTimeout(() => { pending.delete(id); const op = runAnswer(id); aiOperations.add(op); op.catch(e => safeLog('[answer]',e)).finally(()=>aiOperations.delete(op)); }, delay));
}
export async function runAnswer(id) {
  if (stopping) return;
  if (busy.has(id) || busy.size >= 1) return answerSoon(id, 10000);
  busy.add(id);
  let stopTyping=()=>{};
  try {
    const t = await ticketOf(id);
    if (!t?.ai || t.aiMode===false || t.closing || t.closeConfirmation || !t.consent || !config.aiEnabled || !config.aiKey) return;
    t.ticketId ||= randomBytes(8).toString('hex');
    const generation = t.generation || 0, revision = config.revision || 0;
    const convo = await conversation(id, t);
    if(t.attachmentNotice&&t.headerId)await refreshTicketPanel(id,t);
    if (convo.at(-1)?.role !== 'user') return;
    if(t.initialText&&convo.length===1&&convo[0].content===t.initialText&&(!t.hasOpeningDescription||t.openingAnswered))return;
    if(t.lastReplyAt&&Date.now()-t.lastReplyAt<4000)return answerSoon(id,4000-(Date.now()-t.lastReplyAt));
    if (!t.ai || t.closing || stopping || !config.aiEnabled || (t.generation || 0) !== generation || (config.revision || 0) !== revision) return;
    if (!await reserveAiCall(t)) {
      await requestStaff(id,t,{silent:true,reason:'AI reply limit reached'}).catch(e=>safeLog('[staff-request]',e));await store.save();await refreshTicketPanel(id,t);return;
    }
    t.openingAnswered=true;await store.save();
    let resolutionClose=null,resolutionQuestionPosted=false;
    const isCurrent=()=>!resolutionClose&&!resolutionQuestionPosted&&!stopping&&store.data.tickets[id]===t&&t.ai&&!t.closing&&!t.closeConfirmation&&config.aiEnabled&&(t.generation||0)===generation&&(config.revision||0)===revision;
    const handoff=async(reason='Support needs staff review')=>{if(!isCurrent())return;await requestStaff(id,t,{silent:true,reason});await refreshTicketPanel(id,t);};
    stopTyping=startTyping(rest,id,isCurrent);
    const answer = await askAI(convo, {owner:t.owner,ticketId:t.ticketId,displayName:t.ownerName,resolutionPending:!!(t.resolutionCheck&&t.resolutionCheck.expires>Date.now()),isCurrent,
      onGuard:async reasons=>{await handoff('Automated safety check needs review: '+reasons.join(', '));},
      reportIntent:async(intent,reason)=>{if(!isCurrent())throw new Error('Ticket changed');const result=recordSupportIntent(t,convo.at(-1)?.messageId||`opening:${t.ticketId}`,intent);await store.save();if(result.handoff)await handoff(reason);return result;},
      escalate:handoff,
      offerResolution:async()=>{
        if(!isCurrent()||t.staffNotified||t.closeConfirmation)throw new Error('Ticket changed');
        if(!t.resolutionCheck||t.resolutionCheck.expires<=Date.now()){
          const question=await rest.post(Routes.channelMessages(id),{body:{content:RESOLUTION_QUESTION,flags:4096,allowed_mentions:{parse:[]}}});
          t.resolutionCheck={question:question.id,owner:t.owner,expires:Date.now()+10*60000};await store.save();
        }
        resolutionQuestionPosted=true;return {awaiting_customer:true};
      },
      confirmResolution:async()=>{
        if(!isCurrent()||t.staffNotified||t.closeConfirmation||controls.has(id))throw new Error('Ticket changed');
        const check=t.resolutionCheck,latest=(await rest.get(Routes.channelMessages(id),{query:new URLSearchParams({limit:'1'})}))[0];
        if(!check||check.owner!==t.owner||check.expires<=Date.now()||!/^\d{17,20}$/.test(check.question)||!/^\d{17,20}$/.test(latest?.id||'')||BigInt(latest.id)<=BigInt(check.question)||latest.id!==convo.at(-1)?.messageId||latest.author?.id!==t.owner||latest.author.bot||latest.webhook_id||!confirmsResolution(latest.content))return {confirmed:false,message:'Do not close. The customer has not confirmed that no further help is needed.'};
        resolutionClose={resolutionMessageId:latest.id};return {confirmed:true};
      },
      sendDownload:async d=>{if(!isCurrent())throw new Error('Ticket changed');await rest.post(Routes.channelMessages(id),{body:{flags:FLAGS.V2,components:[card([{type:10,content:`${d.name}${d.sha256?'\nSHA-256: `'+d.sha256+'`':''}\nLink valid for 15 minutes (external public downloads do not expire).`},{type:1,components:[{type:2,style:5,label:'Download',url:d.url}]}])],allowed_mentions:{parse:[]}}});},
      confirmHwidReset:async()=>{
        if(!isCurrent())throw new Error('Ticket changed');
        if(t.hwidConfirmation?.expires>Date.now())return;
        const nonce=randomBytes(8).toString('hex');
        const message=await rest.post(Routes.channelMessages(id),{body:{flags:FLAGS.V2,components:[card([{type:10,content:'Reset your linked PC? Only you can confirm. Your plan and the three-day reset cooldown will be checked.'},{type:1,components:[{type:2,style:4,label:'Confirm PC reset',custom_id:`support:hwid:${t.ticketId}:${nonce}`}]}])],allowed_mentions:{parse:[]}}});
        t.hwidConfirmation={nonce,message:message.id,expires:Date.now()+300000};await store.save();
      }
    });
    const current = await ticketOf(id);
    if (stopping || !current?.ai || current.closing || current.closeConfirmation || !config.aiEnabled || (current.generation || 0) !== generation || (config.revision || 0) !== revision) return;
    if(resolutionClose){await finishTicketClose(id,t,botId, 'Lithium',resolutionClose);return;}
    if(resolutionQuestionPosted)return;
    if (!answer) {await requestStaff(id,t,{silent:true,reason:'AI response unavailable; continue support here'}).catch(e=>safeLog('[staff-request]',e));await store.save();await refreshTicketPanel(id,t);return;}
    const reference=!t.lastReplyAt&&t.headerId?{message_reference:{message_id:t.headerId,fail_if_not_exists:false}}:{};
    await rest.post(Routes.channelMessages(id),{body:{...reference,content:answer.slice(0,1900),flags:4096,allowed_mentions:{parse:[],replied_user:false}}});
    t.lastReplyAt=Date.now();await store.save();
  } finally { stopTyping(); busy.delete(id); }
}
async function conversation(id, t) {
  // Keep legacy opening descriptions, but new tickets start with the customer's first message.
  const msgs = await rest.get(Routes.channelMessages(id), {query: new URLSearchParams({limit:'100'})});
  const recent = []; let budget = 18000, attachmentBudget = 4;t.attachmentNotice='';
  for (const m of msgs.filter(m => m.id !== t.headerId).slice(0,20)) {
    if (budget <= 0) break;
    if (m.author?.id === t.owner && !m.author.bot && !m.webhook_id) {
      const desc = attachmentBudget ? await describeAttachments((m.attachments || []).slice(0,attachmentBudget),{storeUpload:(a,b,mime)=>storeUpload(t.ticketId,a,b,mime)}) : {text:'',images:[]};
      if((m.attachments?.length||0)>4||/Attachment refused|could not be read/.test(desc.text))t.attachmentNotice='Some attachments could not be accepted. Use PNG, JPEG, WebP, GIF, TXT or LOG files up to 8 MB, at most four per message. Staff can review unsupported files.';
      attachmentBudget -= Math.min(attachmentBudget, m.attachments?.length || 0);
      const content = redact((m.content || '') + desc.text).slice(0,Math.min(budget,6000)); budget -= content.length;
      recent.push({role:'user',messageId:m.id,screenText:(m.content||'')+'\n'+(desc.screenText||''), content:desc.images.length ? [{type:'text',text:content || 'Customer screenshot'},...desc.images] : content || '[attachment]'});
    } else if (m.author?.id === botId) {
      const first = textsOf(m.components)[0];
      if(m.content){const content=redact(m.content).slice(0,Math.min(budget,1900));budget-=content.length;recent.push({role:'assistant',content});}
      if (first?.startsWith('**Lithium AI**')) {const content=redact(first.slice('**Lithium AI**'.length)).slice(0,Math.min(budget,3600));budget-=content.length;recent.push({role:'assistant',content});}
    }
  }
  const initial = {role:'user',content:t.initialText};
  return [...(t.initialText ? [initial] : []),...recent.reverse()];
}
async function closeTicket(id,t,actor,actorName,{resolutionMessageId,ownerLeft=false}={}) {
  t.ticketId ||= randomBytes(8).toString('hex');
  t.closing=true; await setAi(id,t,false);
  const source = await rest.get(Routes.channel(id));
  let original = t.originalOverwrites || source.permission_overwrites;
  // Discord rejects a channel permissions update that re-adds a departed member.
  if(ownerLeft || (actor!==t.owner && original.some(p=>p.id===t.owner) && await ownerAbsent(t.owner)))
    original=original.filter(p=>p.id!==t.owner);
  t.originalOverwrites=original;await store.save();
  try {
    // Freeze normal participants while archiving. Administrators can bypass Discord overwrites.
    const frozen = original.map(p => p.id === botId ? p : {...p, allow:String(BigInt(p.allow) & ~SEND), deny:String(BigInt(p.deny) | SEND)});
    await rest.patch(Routes.channel(id), {body:{permission_overwrites:frozen}});
    const latest = await rest.get(Routes.channelMessages(id),{query:new URLSearchParams({limit:'1'})});
    if(resolutionMessageId&&latest[0]?.id!==resolutionMessageId)throw Object.assign(new Error('Customer continued the conversation'),{code:'RESOLUTION_CHANGED'});
    await archive(rest,id,t.owner,actor,{ticketId:t.ticketId,ownerName:t.ownerName,actorName,headerId:t.headerId,initialText:t.initialText,created:t.created,review:t.review});
    const after = await rest.get(Routes.channelMessages(id),{query:new URLSearchParams({limit:'1'})});
    if (!latest.length || latest[0].id !== after[0]?.id) throw new Error('Ticket changed during archiving; retry');
    await markUploadsClosed(t.ticketId);
    if(t.staffAlertMessage&&t.staffAlertChannel){try{await rest.delete(Routes.channelMessage(t.staffAlertChannel,t.staffAlertMessage));}catch(e){if(e.status!==404)throw e;}delete t.staffAlertMessage;await store.save();}
    await recordAudit({event_id:auditId('ticket-close:'+t.ticketId),category:'tickets',action:'ticket.archived',actor,target:t.owner,resource:t.ticketId,detail:{channel_id:id,transcript_saved:true}});
    await rest.delete(Routes.channel(id),{reason:'Ticket archived and closed'}); forgetChannel(id); await store.save();
  } catch(e) {
    t.closing=false;
    try {await rest.patch(Routes.channel(id),{body:{permission_overwrites:original}});delete t.originalOverwrites;} catch(err){safeLog('[unfreeze]',err);}
    await store.save();throw e;
  }

}
