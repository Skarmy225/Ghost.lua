// All settings come from environment variables (set them in Northflank → Environment).
// Only DISCORD_TOKEN, DISCORD_APP_ID and DISCORD_GUILD_ID are required.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { API_BASES, boundedInt, httpsOrigin, snowflake } from "./security.js";

const env = (name, fallback = "") => (process.env[name] ?? fallback).trim();

export const config = {
  token: env("DISCORD_TOKEN"),
  appId: env("DISCORD_APP_ID"),
  guildId: env("DISCORD_GUILD_ID"),

  ownerIds: env("BOT_OWNER_IDS", "863853067460018186").split(",").map(x => x.trim()),
  dataDir: resolve(env("DATA_DIR", "./data")),
  aiEnabled: env("AI_ENABLED", "false") === "true",
  aiVision: env("AI_VISION", "false") === "true",
  aiProvider: env("AI_PROVIDER", "deepseek"),
  aiDailyLimit: boundedInt(env("AI_DAILY_LIMIT", "100"), 1, 1000, "AI daily calls"),
  supportNotes: env("SUPPORT_NOTES"),
  adminChannel: env("ADMIN_PANEL_CHANNEL_ID"),
  ticketMaxOpen: 100,
  ticketCooldownSeconds: 60,
  ticketCategory: env("TICKET_CATEGORY_ID"), // category new tickets go in (optional)
  staffRole: env("STAFF_ROLE_ID"), // sees every ticket, pinged on "Talk to a human" (optional but recommended)
  logChannel: env("TICKET_LOG_CHANNEL_ID"), // gets a transcript when a ticket closes (optional)

  aiKey: env("AI_API_KEY"), // without it, tickets just wait for staff
  aiBase: API_BASES[env("AI_PROVIDER", "deepseek")],
  aiModel: env("AI_MODEL", "deepseek-flash"),
  aiMaxReplies: boundedInt(env("AI_MAX_REPLIES", "20"), 1, 100, "AI replies"), // AI answers per ticket
  aiCooldownMs: boundedInt(env("AI_COOLDOWN_SECONDS", "4"), 2, 60, "AI cooldown") * 1000, // waits for the customer to stop typing

  supabaseUrl: env("SUPABASE_URL").replace(/\/+$/, ""), // optional: lets the AI see plan + PC status
  supabaseKey: env("SUPABASE_READ_ONLY_KEY"),

  siteUrl: env("SITE_URL", "https://lithium-exec.com").replace(/\/+$/, ""),
  brandColor: parseInt(env("BRAND_COLOR", "d7263d").replace("#", ""), 16) || 0xd7263d,
  port: boundedInt(env("PORT", "8080"), 1, 65535, "Port"), // health check port (Northflank), optional
};

if (!config.ownerIds.length || !config.ownerIds.every(snowflake) || !snowflake(config.appId) || !snowflake(config.guildId)) throw new Error("Configure valid owner, application and guild IDs");
if (!config.token) throw new Error("DISCORD_TOKEN is required");
if (!config.aiBase) throw new Error("Unsupported AI_PROVIDER");
if (config.supabaseUrl) config.supabaseUrl = httpsOrigin(config.supabaseUrl, "supabase");
config.siteUrl = httpsOrigin(config.siteUrl);

/** Loaded fresh for every AI answer; management changes take effect immediately. */
export function loadKnowledge() {
  const here = dirname(fileURLToPath(import.meta.url));
  const file = join(here, "..", "knowledge.md");
  const fromFile = existsSync(file) ? readFileSync(file, "utf8") : "";
  return [fromFile.trim().slice(0, 12000), config.supportNotes].filter(Boolean).join("\n\n");
}
