// The service credential is backend-only and is never paired with a mutable project URL.
import { config } from './config.js';
import { readBounded, safeLog, snowflake } from './security.js';
import { fmtDate } from './ui.js';
import { websiteEnabled, websiteSupportRequest } from './website-backend.js';

export const SUPPORT_PROJECT = 'https://osavauxqnqfecpxahwgp.supabase.co';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLANS = new Set(['free', 'starter', 'pro', 'lifetime']);
const PLAN_NAMES = { starter: 'Starter', pro: 'Pro', lifetime: 'Lifetime', free: 'Free' };
export const supportBackendEnabled = () => Boolean(config.supabaseServiceKey) || websiteEnabled();

/** No response body or transport error is exposed to a customer or the model. */
export async function supportRequest(path, { area = 'rest/v1', signal, ...init } = {}) {
  if (websiteEnabled()) return websiteSupportRequest(path, { area, signal, ...init });
  if (!supportBackendEnabled()) throw new Error('Support account service unavailable');
  if (!['rest/v1', 'storage/v1'].includes(area) || typeof path !== 'string' || path.startsWith('/') || path.includes('://')) throw new Error('Invalid support request');
  const response = await fetch(`${SUPPORT_PROJECT}/${area}/${path}`, {
    ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
    headers: { apikey: config.supabaseServiceKey, Authorization: `Bearer ${config.supabaseServiceKey}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const bytes = response.body ? await readBounded(response, 131072) : Buffer.alloc(0);
  if (!response.ok) {
    // Only a bare upper-case database code (e.g. KEY_USED) is kept; callers map it through their own allowlist.
    let reason; try { const m = JSON.parse(bytes.toString('utf8'))?.message; if (typeof m === 'string' && /^[A-Z][A-Z_]{2,39}$/.test(m)) reason = m; } catch {}
    throw Object.assign(new Error('Support service unavailable'), { status: response.status, ...(reason ? { reason } : {}) });
  }
  if (!bytes.length) return null;
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Invalid support service response'); }
}

async function legacyRequest(path, init = {}) {
  if (!config.supabaseUrl || !config.supabaseKey) throw new Error('Account lookup unavailable');
  const response = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    ...init, redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { apikey: config.supabaseKey, Authorization: `Bearer ${config.supabaseKey}`, 'Content-Type': 'application/json' },
  });
  const bytes = await readBounded(response, 65536);
  if (!response.ok) throw Object.assign(new Error('Account lookup failed'), { status: response.status });
  return JSON.parse(bytes.toString('utf8'));
}

async function lookupOwner(discordId, request) {
  if (!snowflake(discordId)) throw new Error('Invalid ticket owner');
  const found = await request('rpc/find_user_by_discord_id', { method: 'POST', body: JSON.stringify({ p_discord: String(discordId) }) });
  if (!Array.isArray(found) || found.length > 1) throw new Error('Invalid account lookup');
  if (!found.length) return null;
  if (found[0]?.discord_id !== String(discordId) || !UUID.test(found[0]?.user_id ?? '')) throw new Error('Account scope mismatch');
  return found[0].user_id;
}
export async function resolveOwner(discordId, { signal } = {}) {
  return lookupOwner(discordId, (path, init) => supportRequest(path, { ...init, signal }));
}
export function maskKey(value) {
  const tail = String(value ?? '').replace(/[^a-z0-9]/ig, '').slice(-4);
  return tail.length === 4 ? `LITH-••••-${tail}` : null;
}
export function submittedLicenseKeys(text){
 return [...new Set((String(text||'').match(/\bLITH(?:-[A-Z0-9]{4,}){2,4}\b/gi)||[]).filter(k=>k.length<=160).map(k=>k.toUpperCase()))].slice(0,3);
}
/** No global existence oracle: both queries are scoped to the verified owner. */
export async function checkMySubmittedKeys(discordId,keys,{signal}={}){
 if(!supportBackendEnabled())return {available:false};
 const candidates=submittedLicenseKeys((keys||[]).join(' '));
 if(!candidates.length)return {available:true,submitted:false};
 const userId=await resolveOwner(discordId,{signal});
 if(!userId)return {available:true,linked:false,verified:false,message:'Sign in with Discord on the Lithium website to link your account before checking your key.'};
 const checks=[];
 for(const key of candidates){
  const filter=`key=eq.${encodeURIComponent(key)}`;
  const [bought,redeemed]=await Promise.all([
   supportRequest(`license_keys?buyer_user=eq.${userId}&${filter}&select=plan,redeemed_at&limit=1`,{signal}),
   supportRequest(`redemptions?user_id=eq.${userId}&${filter}&select=user_id&limit=1`,{signal}),
  ]);
  if(!Array.isArray(bought)||bought.length>1||!Array.isArray(redeemed)||redeemed.length>1||redeemed.some(r=>r.user_id!==userId))throw new Error('Invalid key check');
  checks.push({key:maskKey(key),verified:bought.length>0||redeemed.length>0,plan:planValue(bought[0]?.plan),redeemed:redeemed.length>0||!!bought[0]?.redeemed_at});
 }
 return {available:true,linked:true,checks,message:'A match confirms this exact submitted key is genuine and associated with this customer. No match means not verified for this account, not globally nonexistent. Genuine does not prove active or unused.'};
}
export function maskEmail(value) {
  const match = /^([^\s@])[^\s@]*@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(String(value ?? ''));
  return match ? `${match[1]}•••@${match[2]}` : null;
}
export function maskOrder(value) {
  const tail = String(value ?? '').replace(/[^a-z0-9]/ig, '').slice(-4);
  return tail ? `••••${tail}` : null;
}
const dateValue = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const planValue = value => PLANS.has(value) ? value : null;

/** The UUID and raw database rows remain inside this module. */
export async function getMyAccount(discordId, { signal } = {}) {
  if (!supportBackendEnabled()) return { available: false, reason: 'Account service unavailable.' };
  const userId = await resolveOwner(discordId, { signal });
  if (!userId) return { available: true, linked: false, message: 'Sign in on the Lithium website with Discord once to link your account.' };
  const [rows, devices, keys, redemptions] = await Promise.all([
    supportRequest(`entitlements?user_id=eq.${userId}&select=plan,starts_at,expires_at,hwid_bound_at,hwid_reset_at,hwid_last_seen_at&limit=1`, { signal }),
    supportRequest(`entitlements?user_id=eq.${userId}&hwid_hash=not.is.null&select=user_id&limit=1`, { signal }),
    supportRequest(`license_keys?buyer_user=eq.${userId}&select=key,buyer_email&order=created_at.desc&limit=5`, { signal }),
    supportRequest(`redemptions?user_id=eq.${userId}&select=key&order=redeemed_at.desc&limit=5`, { signal }),
  ]);
  if (!Array.isArray(rows) || rows.length > 1 || !Array.isArray(devices) || devices.length > 1 || devices.some(row => row.user_id !== userId) || !Array.isArray(keys) || keys.length > 5 || !Array.isArray(redemptions) || redemptions.length > 5) throw new Error('Invalid account data');
  const e = rows[0];
  const expiry = dateValue(e?.expires_at);
  if (e && (!planValue(e.plan) || (e.expires_at !== null && !expiry))) throw new Error('Invalid account plan');
  return {
    available: true, linked: true, active: Boolean(e && (!expiry || Date.parse(expiry) > Date.now())),
    plan: planValue(e?.plan), starts_at: dateValue(e?.starts_at), expires_at: expiry,
    days_left: expiry ? Math.max(0, Math.ceil((Date.parse(expiry) - Date.now()) / 86400000)) : null,
    pc_linked: devices.length === 1, pc_bound_at: dateValue(e?.hwid_bound_at), pc_last_seen: dateValue(e?.hwid_last_seen_at), last_hwid_reset: dateValue(e?.hwid_reset_at),
    keys: [...new Set([...redemptions, ...keys].map(row => maskKey(row.key)).filter(Boolean))].slice(0, 5), email: keys.map(row => maskEmail(row.buyer_email)).find(Boolean) ?? null,
  };
}
export async function getMyOrders(discordId, { signal } = {}) {
  if (!supportBackendEnabled()) return { available: false, reason: 'Order service unavailable.' };
  const userId = await resolveOwner(discordId, { signal });
  if (!userId) return { available: true, linked: false, orders: [] };
  const rows = await supportRequest(`license_keys?buyer_user=eq.${userId}&select=order_id,plan,created_at,redeemed_at&order=created_at.desc&limit=5`, { signal });
  if (!Array.isArray(rows) || rows.length > 5) throw new Error('Invalid order data');
  return { available: true, linked: true, orders: rows.map(row => ({ order_id: maskOrder(row.order_id), plan: planValue(row.plan), created_at: dateValue(row.created_at), redeemed: Boolean(row.redeemed_at) })) };
}

/** Only an owner-authenticated Discord confirmation handler may call this, never the AI executor. */
export async function resetHwid(discordId, { signal } = {}) {
  if (!supportBackendEnabled()) return { available: false, ok: false, reason: 'UNAVAILABLE' };
  const userId = await resolveOwner(discordId, { signal });
  if (!userId) return { available: true, ok: false, reason: 'NO_ACCOUNT' };
  const result = await supportRequest('rpc/reset_hwid_for', { method: 'POST', body: JSON.stringify({ p_user: userId }), signal });
  const row = Array.isArray(result) && result.length === 1 ? result[0] : null;
  if (!row || typeof row.ok !== 'boolean' || ![null, undefined, 'NO_PLAN', 'NO_DEVICE', 'COOLDOWN'].includes(row.reason)) throw new Error('Invalid reset result');
  return { available: true, ok: row.ok, reason: row.reason ?? null, next_reset_at: dateValue(row.next_reset_at) };
}

/** Accepts any spacing/case and returns LITH-XXXXX-XXXXX-XXXXX-XXXXX, or '' when it cannot be a key. */
export function normalizeLicenseKey(value) {
  const clean = String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^LITH/, '');
  return clean.length === 20 ? 'LITH-' + clean.match(/.{5}/g).join('-') : '';
}
const REDEEM_REASONS = new Set(['KEY_INVALID', 'KEY_USED', 'ALREADY_LIFETIME']);
/** Redeems for the Discord user who clicked; the account is always resolved from that identity, never from input. */
export async function redeemKeyFor(discordId, rawKey, { signal } = {}) {
  if (!supportBackendEnabled()) return { available: false, ok: false };
  const key = normalizeLicenseKey(rawKey);
  if (!key) return { available: true, ok: false, reason: 'KEY_FORMAT' };
  const userId = await resolveOwner(discordId, { signal });
  if (!userId) return { available: true, ok: false, reason: 'NO_ACCOUNT' };
  let rows;
  try { rows = await supportRequest('rpc/redeem_license_key', { method: 'POST', body: JSON.stringify({ p_key: key, p_user: userId, p_discord: String(discordId) }), signal }); }
  catch (e) { if (REDEEM_REASONS.has(e.reason)) return { available: true, ok: false, reason: e.reason }; throw e; }
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (!row || !planValue(row.r_plan) || (row.r_expires_at !== null && !dateValue(row.r_expires_at))) throw new Error('Invalid redeem result');
  return { available: true, ok: true, plan: row.r_plan, expires_at: dateValue(row.r_expires_at), previous_plan: planValue(row.r_previous_plan) };
}
/** Records that Discord now shows the plan role. Scoped to the caller's own account. */
export async function markRoleSynced(discordId, { signal } = {}) {
  const userId = await resolveOwner(discordId, { signal });
  if (!userId) return false;
  await supportRequest(`entitlements?user_id=eq.${userId}`, { method: 'PATCH', body: JSON.stringify({ role_synced: true }), headers: { Prefer: 'return=minimal' }, signal });
  return true;
}

/** Existing optional read-only summary API remains available for legacy staff panels. */
export async function accountSummary(discordId) {
  try {
    const request = supportBackendEnabled() ? supportRequest : legacyRequest;
    if (!supportBackendEnabled() && !(config.supabaseUrl && config.supabaseKey)) return null;
    const userId = await lookupOwner(discordId, request);
    if (!userId) return 'No Lithium account linked to this Discord yet (they need to sign in on the website once).';
    const rows = await request(`entitlements?user_id=eq.${userId}&select=plan,expires_at,hwid_bound_at,hwid_reset_at,hwid_last_seen_at&limit=1`);
    if (!Array.isArray(rows) || rows.length > 1) throw new Error('Invalid account data');
    const e = rows[0], expiry = dateValue(e?.expires_at);
    if (!e || !planValue(e.plan) || e.expires_at !== null && !expiry || expiry && Date.parse(expiry) <= Date.now()) return 'Has a Lithium account, but no active plan.';
    const days = expiry ? Math.max(0, Math.ceil((Date.parse(expiry) - Date.now()) / 86400000)) : null;
    const plan = expiry ? `${PLAN_NAMES[e.plan]}, ends ${fmtDate(expiry)} (${days} days left)` : `${PLAN_NAMES[e.plan]}, never expires`;
    let pc = 'no PC linked yet';
    if (dateValue(e.hwid_bound_at)) {
      pc = `PC linked since ${fmtDate(e.hwid_bound_at)}`;
      if (dateValue(e.hwid_last_seen_at)) pc += `, last used ${fmtDate(e.hwid_last_seen_at)}`;
      const next = dateValue(e.hwid_reset_at) ? Date.parse(e.hwid_reset_at) + 3 * 86400000 : 0;
      pc += next > Date.now() ? `, next HWID reset ${fmtDate(new Date(next).toISOString())}` : ', HWID reset available now';
    }
    return `${plan}; ${pc}.`;
  } catch (error) { safeLog('[account]', error); return null; }
}
