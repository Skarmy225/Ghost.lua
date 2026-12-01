import { createHash } from 'node:crypto';
import { config } from './config.js';
import { supportBackendEnabled, supportRequest } from './account.js';
import { snowflake } from './security.js';
import { redact } from './guard.js';

const ticketPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'text/plain': 'txt' };
const validTicket = id => typeof id === 'string' && ticketPattern.test(id);
const pathQuery = value => encodeURIComponent(value);
const inFlight = new Map();
function signalOptions(options) { return options?.signal ? { signal: options.signal } : {}; }

/** Store only previously validated bytes, never fetch a user-provided URL here. */
export async function storeUpload(ticketId, attachment, bytes, mime, options = {}) {
  if (!validTicket(ticketId) || !MIME_EXT[mime] || !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 8 * 1024 * 1024) throw new Error('Invalid support upload');
  options.signal?.throwIfAborted();
  if (!supportBackendEnabled()) return { stored: false, available: false };
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const path = `${ticketId}/${sha256}.${MIME_EXT[mime]}`;
  if (inFlight.has(path)) return inFlight.get(path);
  const operation = (async () => {
    // Record before upload so an interrupted upload remains discoverable by retention cleanup.
    await supportRequest('support_uploads?on_conflict=path', {
      method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify({ path, ticket_id: ticketId, sha256, mime, size_bytes: bytes.length }), ...signalOptions(options),
    });
    // Repeated content has one path. Upsert also makes retries after a lost response safe.
    await supportRequest(`object/ticket-uploads/${path}`, { area: 'storage/v1', method: 'POST', headers: { 'Content-Type': mime, 'x-upsert': 'true' }, body: bytes, ...signalOptions(options) });
    return { stored: true, available: true };
  })();
  inFlight.set(path, operation);
  try { return await operation; } finally { inFlight.delete(path); }
}

/** Call before deleting the Discord channel; configured backend errors deliberately propagate. */
export async function markUploadsClosed(ticketId, options = {}) {
  if (!validTicket(ticketId)) throw new Error('Invalid ticket');
  if (!supportBackendEnabled()) return false;
  // Persist the closure barrier before patching rows, preventing late uploads reopening retention.
  await supportRequest('support_upload_tickets?on_conflict=ticket_id', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ ticket_id: ticketId, closed_at: new Date().toISOString() }), ...signalOptions(options),
  });
  await supportRequest(`support_uploads?ticket_id=eq.${pathQuery(ticketId)}&closed_at=is.null`, {
    method: 'PATCH', body: JSON.stringify({ closed_at: new Date().toISOString() }), ...signalOptions(options),
  });
  return true;
}

/** Bounded batches; a failed deletion leaves metadata for a later retry. */
export async function purgeUploads(options = {}) {
  if (!supportBackendEnabled()) return { available: false, deleted: 0 };
  const days = Number.isInteger(config.uploadRetentionDays) ? config.uploadRetentionDays : 30;
  const cutoff = new Date(Date.now() - Math.max(1, days) * 86400000).toISOString();
  const rows = await supportRequest(`support_uploads?closed_at=lt.${pathQuery(cutoff)}&select=path&order=closed_at.asc&limit=100`, signalOptions(options));
  if (!Array.isArray(rows) || rows.length > 100 || rows.some(row => typeof row.path !== 'string' || !/^[a-zA-Z0-9_-]{1,80}\/[a-f0-9]{64}\.(png|jpg|webp|gif|txt)$/.test(row.path))) throw new Error('Invalid upload retention data');
  if (!rows.length) return { available: true, deleted: 0 };
  await supportRequest('object/ticket-uploads', { area: 'storage/v1', method: 'DELETE', body: JSON.stringify({ prefixes: rows.map(row => row.path) }), ...signalOptions(options) });
  await supportRequest(`support_uploads?path=in.(${rows.map(row => pathQuery(row.path)).join(',')})`, { method: 'DELETE', ...signalOptions(options) });
  return { available: true, deleted: rows.length };
}

const privateField = /^(?:.*(?:password|token|secret|api[_-]?key)|authorization|key|hwid_hash|buyer_email|email|url|signedURL|signedUrl)$/i;
/** Defensive sanitisation even when callers accidentally pass structured account objects. */
export function redactAuditData(value, depth = 0) {
  if (depth > 8) return '[TRUNCATED]';
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '[OMITTED_BINARY]';
  if (typeof value === 'string') {
    let text = value.slice(0, 16000);
    for (const secret of [config.token, config.aiKey, config.supabaseKey, config.supabaseServiceKey]) if (secret) text = text.split(secret).join('[REDACTED_SECRET]');
    return redact(text).replace(/data:image\/[^;\s]+;base64,[a-z0-9+/=]+/ig, '[OMITTED_IMAGE]').replace(/https:\/\/[a-z0-9-]+\.supabase\.co\S*/ig, '[REDACTED_INTERNAL_URL]');
  }
  if (Array.isArray(value)) return value.slice(0, 30).map(entry => redactAuditData(entry, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 40).map(([key, entry]) => [redactAuditData(key, depth + 1), privateField.test(key) ? '[REDACTED]' : redactAuditData(entry, depth + 1)]));
  return ['number', 'boolean'].includes(typeof value) || value === null ? value : null;
}
export async function auditSupport(ticketId, owner, kind, data, options = {}) {
  if (!validTicket(ticketId) || !snowflake(owner) || !['prompt', 'tool', 'filter', 'reply'].includes(kind)) throw new Error('Invalid support audit');
  if (!supportBackendEnabled()) return false;
  let cleaned = redactAuditData(data);
  if (JSON.stringify(cleaned).length > 32000) cleaned = { message: '[Audit entry truncated]' };
  await supportRequest('support_ai_log', { method: 'POST', body: JSON.stringify({ ticket_id: ticketId, discord_id: String(owner), kind, data: cleaned }), ...signalOptions(options) });
  return true;
}

/** Atomic per-owner UTC-day quota shared across process restarts and bot instances. */
export async function reserveSupportReply(owner, ticketId, limit = 30, options = {}) {
  if (!snowflake(owner) || !validTicket(ticketId) || !Number.isInteger(limit) || limit < 1 || limit > 30) throw new Error('Invalid support quota');
  if (!supportBackendEnabled()) return { available: false, allowed: false };
  const rows = await supportRequest('rpc/reserve_support_ai_reply', { method: 'POST', body: JSON.stringify({ p_discord: String(owner), p_ticket: ticketId, p_limit: limit }), ...signalOptions(options) });
  if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0].allowed !== 'boolean') throw new Error('Invalid support quota response');
  return { available: true, allowed: rows[0].allowed };
}
