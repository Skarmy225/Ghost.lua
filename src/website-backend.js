// Routes the bot's three former Supabase dependencies through the Lithium
// website's internal API (Cloudflare D1), so the bot needs no Supabase project:
//   (a) durable encrypted state  -> /api/internal/read-state , save-state
//   (b) transcript object archive -> /api/internal/put|get|list|remove|check
//   (c) account / AI support shim -> /api/internal/bot  (+ /api/internal/upload)
//
// Enabled purely by setting LITHIUM_BOT_API_KEY (the same bearer the website
// accepts). When it is unset, websiteEnabled() is false and every legacy
// Supabase path in the bot is used unchanged — so this file is additive and the
// switch is a single environment variable, reversible at any time.
import { config } from './config.js';

export const websiteEnabled = () => Boolean(config.botApiKey);

const TIMEOUT = 10000;
// ticket-<16hex>.(json|txt)  or  files-<16hex>/<64hex>
const validArchivePath = p => /^(?:ticket-[a-f0-9]{16}\.(?:json|txt)|files-[a-f0-9]{16}\/[a-f0-9]{64})$/.test(p);

const base = () => config.siteUrl; // same origin the website pins as ORIGIN
const auth = () => ({ Authorization: `Bearer ${config.botApiKey}` });
const signalFor = signal => signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]) : AbortSignal.timeout(TIMEOUT);

/** JSON internal op. Returns parsed JSON (array or object), or null on empty body. Throws on non-2xx. */
async function apiJson(op, body, { signal } = {}) {
  const res = await fetch(`${base()}/api/internal/${op}`, {
    method: 'POST', redirect: 'error', signal: signalFor(signal),
    headers: { ...auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const text = res.body ? await res.text() : '';
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch { throw new Error('Invalid website response'); } }
  if (!res.ok) {
    // The website reports a bare upper-case code in `error` (e.g. KEY_USED); callers map it via their own allowlist, exactly as the Supabase path did with `message`.
    const reason = typeof data?.error === 'string' && /^[A-Z][A-Z_]{2,39}$/.test(data.error) ? data.error : undefined;
    throw Object.assign(new Error('Website service unavailable'), { status: res.status, ...(reason ? { reason } : {}) });
  }
  return data;
}

/** Raw-byte internal op (archive put, support upload). Path travels in the query string. */
async function apiBytes(op, path, bytes, { signal } = {}) {
  const res = await fetch(`${base()}/api/internal/${op}?path=${encodeURIComponent(path)}`, {
    method: 'POST', redirect: 'error', signal: signalFor(signal),
    headers: { ...auth(), 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  if (!res.ok) {
    let reason; try { reason = JSON.parse(await res.text())?.error; } catch {}
    throw Object.assign(new Error('Website upload failed'), { status: res.status, ...(typeof reason === 'string' ? { reason } : {}) });
  }
  return null;
}

// ── (a) durable encrypted bot state ──────────────────────────────────────────
// Mirrors the EncryptedStore backend contract: load() -> record|throw, save(record).
// Fails closed: a read error throws (store.js refuses to start and the host
// restarts) rather than ever returning null, which would revert to local seed.
export function websiteState() {
  let revision = 0;
  return {
    async load() {
      const data = await apiJson('read-state');
      revision = data.revision;
      return data.envelope;
    },
    async save(record) {
      const data = await apiJson('save-state', { revision, envelope: record });
      revision = data.revision;
    },
  };
}

// ── (b) transcript object archive ────────────────────────────────────────────
// Implements the storage interface createSupabaseArchive consumes.
export function websiteArchiveStorage() {
  return {
    async checkPrivate() { await apiJson('check', {}); },
    async get(path, { missing = false } = {}) {
      if (!validArchivePath(path)) throw new Error('Invalid archive path');
      const res = await fetch(`${base()}/api/internal/get`, {
        method: 'POST', redirect: 'error', signal: signalFor(),
        headers: { ...auth(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      });
      if (res.status === 404) { if (missing) return null; throw new Error('Archive object missing'); }
      if (!res.ok) throw new Error('Archive read failed');
      return Buffer.from(await res.arrayBuffer());
    },
    async put(path, data) {
      if (!validArchivePath(path)) throw new Error('Invalid archive path');
      await apiBytes('put', path, data);
    },
    async list(prefix = '') {
      const data = await apiJson('list', prefix ? { path: prefix } : {});
      return Array.isArray(data) ? data : [];
    },
    async remove(paths) { await apiJson('remove', { paths }); },
    reference(path) { return `lithium-d1://archive/${path}`; },
  };
}

// ── (c) account / AI support backend ─────────────────────────────────────────
// Drop-in for the bot's Supabase supportRequest. Translates PostgREST-style
// paths and storage calls into the website's internal/bot + internal/upload API.
export async function websiteSupportRequest(path, { area = 'rest/v1', method = 'GET', body, signal } = {}) {
  if (area === 'storage/v1') {
    if (method === 'POST') { // object/ticket-uploads/<ticket>/<sha>.<ext> : raw bytes
      const key = path.replace(/^object\/ticket-uploads\//, '');
      return apiBytes('upload', key, body, { signal });
    }
    if (method === 'DELETE') { // object/ticket-uploads : { prefixes:[...] }
      return apiJson('bot', { path: 'object/ticket-uploads', method: 'DELETE', body: body ? JSON.parse(body) : undefined }, { signal });
    }
    throw new Error('Unsupported storage request');
  }
  return apiJson('bot', { path, method, body: body ? JSON.parse(body) : undefined }, { signal });
}
