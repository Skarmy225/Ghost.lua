// Reads a customer's Lithium plan from Supabase (optional: needs SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY).
// Read-only: this bot never changes plans, keys or HWIDs.
import { config } from "./config.js";
import { readBounded, safeLog } from "./security.js";
import { fmtDate } from "./ui.js";

const PLAN_NAMES = { starter: "Starter", pro: "Pro", lifetime: "Lifetime", free: "Free" };
const enabled = () => !!(config.supabaseUrl && config.supabaseKey);

async function rest(path, init = {}) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: {
      apikey: config.supabaseKey,
      Authorization: `Bearer ${config.supabaseKey}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw Object.assign(new Error("Account lookup failed"), {status: res.status});
  return JSON.parse((await readBounded(res, 65536)).toString("utf8"));
}

/**
 * One line the AI and staff can read, e.g.
 * "Pro, ends Dec 12, 2026 (12 days left); PC linked since Nov 13, 2026."
 * Returns null when Supabase isn't set up or the lookup fails.
 */
export async function accountSummary(discordId) {
  if (!enabled()) return null;
  try {
    const found = await rest("rpc/find_user_by_discord_id", { method: "POST", body: JSON.stringify({ p_discord: discordId }) });
    const userId = Array.isArray(found) && found[0]?.user_id;
    if (!userId) return "No Lithium account linked to this Discord yet (they need to sign in on the website once).";
    const rows = await rest(
      `entitlements?user_id=eq.${encodeURIComponent(userId)}&select=plan,expires_at,hwid_bound_at,hwid_reset_at,hwid_last_seen_at&limit=1`,
    );
    const e = rows[0];
    const active = e && (!e.expires_at || new Date(e.expires_at) > new Date());
    if (!active) return "Has a Lithium account, but no active plan.";
    const name = PLAN_NAMES[e.plan] ?? e.plan;
    const days = e.expires_at ? Math.max(0, Math.ceil((new Date(e.expires_at) - Date.now()) / 86400000)) : null;
    const plan = e.expires_at ? `${name}, ends ${fmtDate(e.expires_at)} (${days} days left)` : `${name}, never expires`;
    let pc = "no PC linked yet";
    if (e.hwid_bound_at) {
      pc = `PC linked since ${fmtDate(e.hwid_bound_at)}`;
      if (e.hwid_last_seen_at) pc += `, last used ${fmtDate(e.hwid_last_seen_at)}`;
      const next = e.hwid_reset_at ? new Date(e.hwid_reset_at).getTime() + 3 * 86400000 : 0;
      pc += next > Date.now() ? `, next HWID reset ${fmtDate(new Date(next).toISOString())}` : ", HWID reset available now";
    }
    return `${plan}; ${pc}.`;
  } catch (e) {
    safeLog("[account]", e);
    return null;
  }
}
