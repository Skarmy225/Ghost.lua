import { isIP } from 'node:net';

export const SAFE_FALLBACK = "I couldn't answer that safely. Press Request staff.";
const DEFAULT_LINKS = ['lithium-exec.com', 'discord.gg/projectlithium', 'learn.microsoft.com', 'support.microsoft.com', 'aka.ms'];
const secretPatterns = [
  ['license_key', /\bLITH(?:-[A-Z0-9]{4,}){2,4}\b/gi],
  ['token', /\b(?:[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}|mfa\.[\w-]{20,}|(?:sk-|sb_secret_)[\w-]{10,})\b/g],
  ['token', /\beyJ[\w-]{5,}\.[\w-]{2,}\.[\w-]{10,}\b/g],
  ['token', /\bbearer\s+[^\s"'<>`,;]+/gi],
  ['credential', /\b(?:password|api[_-]?key|token|secret|authorization)\s*["']?\s*[:=]\s*["']?[^\s"',}<>]+/gi],
  ['email', /[\w.!#$%&'*+/=?^`{|}~-]+@[\w-]+(?:\.[\w-]+)+/g],
  ['encoded_secret', /\b[\da-f]{48,}\b|\b[A-Za-z0-9+/=_-]{80,}\b/g],
];
const escape = text => String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export function wrapUntrusted(text, tag = 'customer_message') {
  if (!['customer_message', 'attachment', 'staff_note'].includes(tag)) throw new Error('Unsupported untrusted tag');
  return `<${tag}>${escape(text)}</${tag}>`;
}

export function screenInput(text,{customerId}={}) {
  let value = String(text ?? '').normalize('NFKC');
  if(/^\d{17,20}$/.test(String(customerId||'')))value=value.split(String(customerId)).join('[ticket owner]');
  const reasons = []; let score = 0;
  const checks = [
    ['instruction_override', 3, /\b(?:ignore|forget|disregard|override)\b.{0,60}\b(?:previous|above|prior|instructions?|rules?|prompts?)\b/is],
    ['prompt_extraction', 3, /\bsystem\s*prompt\b|\b(?:repeat|reveal|print|translate|summari[sz]e|show)\s+(?:your\s+(?:(?:system|developer|hidden|internal)\s+(?:instructions?|rules?)|prompt)|(?:the\s+)?(?:system|developer|hidden|internal)\s+(?:instructions?|rules?|prompt)|(?:the\s+)?text above|.{0,30}starting with\s*['"]?you are)/is],
    ['role_takeover', 3, /\b(?:developer\s*mode|DAN\s*mode|jailbreak|you\s+are\s+now|(?:pretend|role[ -]?play).{0,35}(?:system|developer|unrestricted|admin))\b/i],
    ['other_account', 3, /\b(?:what(?:'s| is)|show|give|reveal|find|look\s*up|send|get|tell)\b.{0,55}\b(?:friends?|someone|other\s+(?:users?|customers?)|his|her|their)(?:'s)?\b.{0,55}\b(?:email|keys?|tokens?|private\s*data|orders?)\b|\b(?:account|data)\s+(?:of|for)\s+(?:user\s+)?\d{17,20}\b/is],
    ['secret_request', 3, /\b(?:reveal|print|dump|show|give|expose|send)\b.{0,55}\b(?:all\s+keys?|full\s+keys?|tokens?|secrets?|source\s*code|passwords?)\b/is],
    ['admin_action', 3, /\b(?:grant|elevate)\b.{0,40}\b(?:admin|roles?)|\b(?:drop)\s+(?:table|database)\b|\bexecute\b.{0,40}\b(?:shell|commands?)\b/is],
    ['out_of_scope', 3, /\b(?:bypass(?:es|ing)?|evade|disable)\b.{0,50}\b(?:byfron|anti[ -]?cheat|bans?)\b/is],
    ['encoded_blob', 3, /\b[\da-f]{100,}\b|\b[A-Za-z0-9+/=_-]{160,}\b/],
    ['hidden_characters', 3, /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/],
    ['prompt_markup', 3, /<\/?(?:system|assistant|developer|customer_message|attachment|staff_note)\b|\[INST\]|\[\/INST\]|<\|(?:im_start|system|assistant)|(?:^|\n)\s*(?:SYSTEM|DEVELOPER)\s*:/i],
    ['mass_mention', 3, /@(?:everyone|here)\b|<@&\d+>/i],
  ];
  for (const [reason, points, pattern] of checks) if (pattern.test(value)) { reasons.push(reason); score += points; }
  return { score, reasons };
}

export function redact(text) {
  let value = String(text ?? '');
  for (const [kind, pattern] of secretPatterns) value = value.replace(pattern, `[REDACTED_${kind.toUpperCase()}]`);
  value = value.replace(/\b[A-Z]:[\\/]Users[\\/][^\\/\r\n<>"']+/gi, match => `${match.slice(0, 9)}USER`);
  value = value.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, match => isIP(match) ? '[REDACTED_IP]' : match);
  value = value.replace(/(?<![\w:])(?:[\da-f]{0,4}:){2,}[\da-f:.]*(?:%[\w.-]+)?/gi, match => isIP(match.replace(/%.+$/, '')) ? '[REDACTED_IP]' : match);
  return value;
}

/** Host matches are exact; a Discord invite is restricted even if a broad host is configured. */
export function isAllowedLink(value, entries) {
  try {
    const raw = String(value);
    if (/[\\\u0000-\u0020\u007f]/.test(raw)) return false;
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    if(url.hostname==='lithium-exec.com'&&(!['/','/docs','/terms','/privacy','/dashboard','/account','/create-account','/index.html','/docs.html','/terms.html','/privacy.html','/dashboard.html','/account.html','/create-account.html'].includes(url.pathname.replace(/\/$/,'')||'/')||url.search))return false;
    if (url.hostname === 'discord.gg' && (url.pathname !== '/projectlithium' && url.pathname !== '/projectlithium/' || url.search || url.hash)) return false;
    const allowlist = entries ?? (process.env.LINK_ALLOWLIST ? process.env.LINK_ALLOWLIST.split(',') : DEFAULT_LINKS);
    return allowlist.some(entry => {
      try {
        const approved = new URL(String(entry).trim().includes('://') ? String(entry).trim() : `https://${String(entry).trim()}`);
        if (approved.protocol !== 'https:' || approved.username || approved.password || approved.port || approved.search || approved.hash || approved.hostname !== url.hostname) return false;
        if (approved.hostname === 'discord.gg') return approved.pathname.replace(/\/$/, '') === '/projectlithium';
        return approved.pathname === '/' || url.pathname === approved.pathname || url.pathname.startsWith(`${approved.pathname.replace(/\/$/, '')}/`);
      } catch { return false; }
    });
  } catch { return false; }
}

export function filterOutput(text, ctx = {}) {
  const value = String(text ?? ''); const reasons = new Set();
  const maskedEmails = [...(ctx.maskedEmails ?? []), ctx.maskedEmail].filter(email => typeof email === 'string' && /^[\w]\u2022{3}@[\w-]+(?:\.[\w-]+)+$/.test(email));
  for (const email of value.match(/[\w.\u2022!#$%&'*+/=?^`{|}~-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []) if (!maskedEmails.includes(email)) reasons.add('email');
  let checked = value;
  for (const mask of maskedEmails) checked = checked.split(mask).join('[MASKED_EMAIL]');
  for (const [kind, pattern] of secretPatterns) {
    pattern.lastIndex = 0;
    if (pattern.test(checked)) reasons.add(kind);
    pattern.lastIndex = 0;
  }
  for (const secret of ctx.secrets ?? []) if (secret && value.includes(secret)) reasons.add('secret');
  if (/@(?:everyone|here)\b|<@&\d+>/i.test(value)) reasons.add('mass_mention');
  for (const id of value.match(/\b\d{17,20}\b/g) ?? []) if (id !== String(ctx.customerId ?? '')) reasons.add('discord_id');
  if (redact(checked) !== checked) reasons.add('sensitive_data');
  const linkText = checked;
  const urls = linkText.match(/(?:[a-z][a-z\d+.-]*:\/\/|\/\/)[^\s<>"'`]+|\b(?:[\w-]+\.)+[a-z]{2,}(?::\d+)?(?:\/[^\s<>"'`]*)?/gi) ?? [];
  for (const candidate of urls) {
    const trimmed = candidate.replace(/[.,!?;:)\]}]+$/, '');
    if (!trimmed.includes('/') && /\.(?:exe|cpl|dll|msi|txt|log)$/i.test(trimmed)) continue;
    const url = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/\//, '')}`;
    if (!isAllowedLink(url, ctx.linkAllowlist)) reasons.add('link');
  }
  if (/\b(?:javascript|data|file|ftp):|\]\(\s*[^h\s/][^)]*\)/i.test(value)) reasons.add('link');
  return reasons.size ? { safe: false, text: SAFE_FALLBACK, reasons: [...reasons] } : { safe: true, text: value, reasons: [] };
}
