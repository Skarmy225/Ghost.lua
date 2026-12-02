import { readFileSync } from 'node:fs';
import { config } from './config.js';
import { getMyAccount, getMyOrders, checkMySubmittedKeys, supportRequest, SUPPORT_PROJECT } from './account.js';
import { auditSupport } from './support-storage.js';
import { snowflake } from './security.js';
import { redact, filterOutput, wrapUntrusted } from './guard.js';

const PLANS = new Set(['free', 'starter', 'pro', 'lifetime', '*']);
const WEB_HOSTS = new Set(['lithium-exec.com', 'learn.microsoft.com', 'support.microsoft.com', 'aka.ms']);
export function approvedDownloadUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    if (!WEB_HOSTS.has(url.hostname) && !(url.hostname === 'discord.gg' && url.pathname === '/projectlithium' && !url.search)) return null;
    return url.href;
  } catch { return null; }
}
const validStoragePath = value => typeof value === 'string' && value.length <= 240 && !value.startsWith('ticket-uploads/') && /^[a-zA-Z0-9_-]+\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(value) && !value.split('/').some(part => part === '.' || part === '..');
/** Malformed release entries fail closed; they never become model-visible schema choices. */
export function validateDownloads(value) {
  if (!Array.isArray(value) || value.length > 50) return [];
  const ids = new Set();
  return value.filter(item => {
    if (!item || typeof item !== 'object' || !/^[a-z0-9_-]{1,48}$/.test(item.id ?? '') || ids.has(item.id)) return false;
    if (typeof item.name !== 'string' || !/^[a-z0-9 .()+_-]{1,80}$/i.test(item.name)) return false;
    if (!Array.isArray(item.plans) || !item.plans.length || item.plans.length > 5 || !item.plans.every(plan => PLANS.has(plan))) return false;
    if (Boolean(item.path) === Boolean(item.url)) return false;
    if (item.path && (!validStoragePath(item.path) || !/^[a-f0-9]{64}$/i.test(item.sha256 ?? ''))) return false;
    if (item.url && !approvedDownloadUrl(item.url)) return false;
    if (item.sha256 !== undefined && !/^[a-f0-9]{64}$/i.test(item.sha256)) return false;
    ids.add(item.id); return true;
  }).map(item => ({ id: item.id, name: item.name, plans: [...item.plans], ...(item.path ? { path: item.path } : { url: approvedDownloadUrl(item.url) }), ...(item.sha256 ? { sha256: item.sha256.toLowerCase() } : {}) }));
}
function loadDownloads() {
  try { const file = readFileSync(new URL('../downloads.json', import.meta.url)); return file.length <= 65536 ? validateDownloads(JSON.parse(file.toString('utf8'))) : []; } catch { return []; }
}
function tool(name, description, properties = {}, required = []) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } };
}
const stringArgument = (args, key, max) => typeof args[key] === 'string' && args[key].trim().length > 0 && args[key].length <= max;

/** Identity is trusted Discord context captured once; tool arguments can never replace it. */
export function createSupportTools(ctx, options = {}) {
  const owner = String(ctx.owner ?? ''), ticketId = String(ctx.ticketId ?? '');
  if (!snowflake(owner) || !/^[a-zA-Z0-9_-]{1,80}$/.test(ticketId)) throw new Error('Invalid support context');
  const downloads = options.downloads === undefined ? loadDownloads() : validateDownloads(options.downloads);
  const submittedKeys=[...(ctx.submittedKeys||[])];
  const schemas = [
    tool('get_my_account', 'Read only this customer’s linked account, active plan, PC status and masked keys.'),
    tool('get_my_orders', 'Read only this customer’s last five orders, with masked order IDs.'),
    tool('check_my_submitted_keys', 'Check the exact key(s) the customer already supplied, only against their own linked purchases/redemptions. No key input is accepted; return masked verification only.'),
    tool('report_support_intent', 'Classify the latest customer turn in context. Confusion, repetition, anger and questions about Lithium are support. Count only clearly unrelated turns; never label a customer stupid.', {intent:{type:'string',enum:['support','off_topic','explicit_no_support']},reason:{type:'string',minLength:1,maxLength:240}}, ['intent','reason']),
    tool('get_service_status', 'Read verified current Lithium service status, version and known issues.'),
    tool('get_website_catalog','Read live official website plan cards, current prices, durations, direct checkout directions and verified merchant payment methods. Use for prices, plan options, buying directly, PayPal and card questions.'),
    ...(typeof ctx.serverContext==='function'?[tool('get_server_context','Find customer-visible server channels, public reseller forum listings, official announcements and published status. Use this for server navigation and what is happening. Query describes the need; no channel IDs or identities are accepted.',{query:{type:'string',minLength:1,maxLength:500}},[])]:[]),
    tool('search_knowledge', 'Search verified Lithium support guidance.', { query: { type: 'string', minLength: 1, maxLength: 500 } }, ['query']),
    ...(downloads.length ? [tool('get_download', 'Send an approved plan-eligible download as a bot link button.', { item_id: { type: 'string', enum: downloads.map(item => item.id) } }, ['item_id'])] : []),
    tool('request_hwid_reset', 'Show an owner-only confirmation button. This does not reset a PC.'),
    tool('offer_ticket_resolution', 'Only after the customer says the Lithium issue is resolved: ask whether they need any more assistance. Wait for a NEW customer reply; this never closes a ticket.'),
    tool('close_resolved_ticket', 'Close only after the customer answered the bot’s saved final assistance question and explicitly confirmed no further help is needed. The server verifies their latest reply and saves the transcript first.'),
    tool('escalate_to_staff', 'Hand this ticket to staff and stop automated answers.', { reason: { type: 'string', minLength: 1, maxLength: 500 } }, ['reason']),
  ];
  const definitions = new Map(schemas.map(schema => [schema.function.name, schema.function.parameters]));
  let calls = 0;
  function safeText(value) {
    // Callback content and knowledge passages are still untrusted and must pass output filtering.
    let text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of [config.token, config.aiKey, config.supabaseKey, config.supabaseServiceKey]) if (secret) text = text.split(secret).join('[REDACTED_SECRET]');
    text = redact(text).slice(0, 18000);
    const result = filterOutput(text, { owner, customerId: owner, linkAllowlist: config.linkAllowlist });
    if (result === null || result === false || result?.ok === false || result?.blocked || result?.safe === false) return 'Support information unavailable. Please ask staff.';
    const filtered = typeof result === 'string' ? result : result?.text ?? result?.content ?? text;
    return wrapUntrusted(filtered, 'attachment');
  }
  async function getDownload(itemId) {
    const item = downloads.find(entry => entry.id === itemId);
    if (!item || typeof ctx.sendDownload !== 'function') return { available: false, message: 'Download unavailable. Please ask staff.' };
    if(!item.plans.includes('*')){
      const account = await getMyAccount(owner, { signal: ctx.signal });
      if (!account.available) return { available: false, message: 'Account service unavailable; staff can help with downloads.' };
      if (!account.linked || !account.active || !item.plans.includes(account.plan)) return { available: true, allowed: false, message: 'This download is not available for the linked active plan.' };
    }
    let url = item.url;
    if (item.path) {
      const signed = await supportRequest(`object/sign/${item.path}`, { area: 'storage/v1', method: 'POST', body: JSON.stringify({ expiresIn: 900 }), signal: ctx.signal });
      const raw = signed?.signedURL ?? signed?.signedUrl;
      if (typeof raw !== 'string') throw new Error('Download unavailable');
      const candidate = new URL(raw.startsWith('/object/sign/') ? `${SUPPORT_PROJECT}/storage/v1${raw}` : raw, SUPPORT_PROJECT);
      if (candidate.origin !== SUPPORT_PROJECT || candidate.pathname !== `/storage/v1/object/sign/${item.path}` || candidate.username || candidate.password || candidate.hash || !candidate.searchParams.get('token')) throw new Error('Invalid signed download');
      url = candidate.href;
    }
    ctx.signal?.throwIfAborted();
    await ctx.sendDownload({ name: item.name, url, sha256: item.sha256 ?? null });
    return { message: `link sent: ${item.name}` };
  }
  async function execute(name, args = {}) {
    let result;
    try {
      ctx.signal?.throwIfAborted();
      const schema = definitions.get(name);
      if (++calls > 4) { result = { error: 'Tool limit reached for this reply.' }; return result; }
      // When configured, a broken audit backend prevents any account read or Discord action.
      await auditSupport(ticketId, owner, 'tool', { stage: 'requested', name: String(name).slice(0, 80), arguments: args }, { signal: ctx.signal });
      if (!schema || !args || typeof args !== 'object' || Array.isArray(args) || Object.getPrototypeOf(args) !== Object.prototype || Object.keys(args).some(key => !Object.hasOwn(schema.properties, key)) || schema.required.some(key => !Object.hasOwn(args, key))) throw new Error('Invalid tool arguments');
      if (name === 'search_knowledge' && !stringArgument(args, 'query', 500) || name==='get_server_context'&&Object.hasOwn(args,'query')&&!stringArgument(args,'query',500) || name === 'escalate_to_staff' && !stringArgument(args, 'reason', 500) || name === 'get_download' && !stringArgument(args, 'item_id', 48)) throw new Error('Invalid tool arguments');
      if(name==='report_support_intent'&&(!['support','off_topic','explicit_no_support'].includes(args.intent)||!stringArgument(args,'reason',240)))throw new Error('Invalid intent');
      switch (name) {
        case 'get_my_account': result = await getMyAccount(owner, { signal: ctx.signal }); break;
        case 'get_my_orders': result = await getMyOrders(owner, { signal: ctx.signal }); break;
        case 'check_my_submitted_keys': result = await checkMySubmittedKeys(owner,submittedKeys,{signal:ctx.signal});break;
        case 'report_support_intent': result=typeof ctx.reportIntent==='function'?await ctx.reportIntent(args.intent,redact(args.reason)):{handoff:false};break;
        case 'get_service_status': result = typeof ctx.getServiceStatus === 'function' ? { information: safeText(await ctx.getServiceStatus({ signal: ctx.signal })) } : { available: false }; break;
        case 'get_website_catalog': result=typeof ctx.getWebsiteCatalog==='function'?{information:safeText(await ctx.getWebsiteCatalog({signal:ctx.signal}))}:{available:false};break;
        case 'get_server_context': result=typeof ctx.serverContext==='function'?{information:safeText(await ctx.serverContext(redact(args.query??String(ctx.serverQuery||'server navigation').slice(0,500))))}:{available:false};break;
        case 'search_knowledge': result = typeof ctx.searchKnowledge === 'function' ? { passages: safeText(await ctx.searchKnowledge(redact(args.query), { signal: ctx.signal })) } : { available: false }; break;
        case 'get_download': result = await getDownload(args.item_id); break;
        case 'request_hwid_reset':
          if (typeof ctx.confirmHwidReset !== 'function') result = { available: false };
          else { await ctx.confirmHwidReset(); result = { message: 'confirm button shown' }; }
          break;
        case 'offer_ticket_resolution':
          result=typeof ctx.offerResolution==='function'?await ctx.offerResolution():{available:false};break;
        case 'close_resolved_ticket':
          result=typeof ctx.confirmResolution==='function'?await ctx.confirmResolution():{available:false};break;
        case 'escalate_to_staff':
          if (typeof ctx.escalate !== 'function') result = { available: false };
          else { await ctx.escalate(redact(args.reason)); result = { message: 'Handed to staff; automated answers stopped.' }; }
          break;
      }
      return result;
    } catch { result = { available: false, message: 'Support tool unavailable. Please ask staff.' }; return result; }
    finally { await auditSupport(ticketId, owner, 'tool', { name: String(name).slice(0, 80), arguments: args, result }, { signal: ctx.signal }).catch(() => {}); }
  }
  return { schemas, execute };
}
