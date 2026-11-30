import { timingSafeEqual, createHmac } from 'node:crypto';

export function boundedInt(value, min, max, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be ${min}..${max}`);
  return n;
}
export const snowflake = (value) => /^\d{17,20}$/.test(String(value));
export function safeLog(label, error) {
  // Never log response bodies, URLs, interaction objects, tokens or arbitrary exception messages.
  console.error(label, { name: error?.name || 'Error', status: Number(error?.status) || undefined });
}
export function redact(value) {
  return String(value).replace(/\b[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}\b/g, '[REDACTED_TOKEN]')
    .replace(/\b(?:sk-|sb_secret_)[\w-]{10,}\b/g, '[REDACTED_KEY]')
    .replace(/(authorization\s*[:=]\s*(?:bearer\s+)?)[^\s"']+/ig, '$1[REDACTED]')
    .replace(/((?:password|api[_-]?key|token|secret)\s*["']?\s*[:=]\s*["']?)[^\s"',}]+/ig, '$1[REDACTED]');
}
export const API_BASES = Object.freeze({ deepseek: 'https://api.deepseek.com', openai: 'https://api.openai.com/v1', groq: 'https://api.groq.com/openai/v1', openrouter: 'https://openrouter.ai/api/v1' });
export function httpsOrigin(value, type = 'site') {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || url.pathname !== '/') throw new Error('Use a plain HTTPS origin');
  if (type === 'supabase' && !/^[a-z0-9-]+\.supabase\.co$/.test(url.hostname)) throw new Error('Use your hosted Supabase project origin');
  return url.origin;
}
export function attachmentUrl(value,{allowEphemeral=false}={}) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname) || !(url.pathname.startsWith('/attachments/')||allowEphemeral&&url.pathname.startsWith('/ephemeral-attachments/'))) throw new Error('Not a Discord attachment');
  return url.href;
}
export async function readBounded(response, limit) {
  if (Number(response.headers.get('content-length')) > limit) throw new Error('Response too large');
  const reader = response.body.getReader();
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.length; if (size > limit) throw new Error('Response too large'); chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}
export function signTicket(key, guild, channel, owner) {
  return createHmac('sha256', key).update(`${guild}:${channel}:${owner}`).digest('hex').slice(0, 24);
}
export function matches(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
