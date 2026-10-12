import "dotenv/config";

const required = [
  "DISCORD_TOKEN",
  "DISCORD_CLIENT_ID",
  "DISCORD_GUILD_ID",
  "PANEL_API_BASE_URL",
  "PANEL_API_TOKEN"
];

for (const name of required) {
  if (!process.env[name]) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
}

const panelUrl = new URL(process.env.PANEL_API_BASE_URL);
if (panelUrl.protocol !== "https:") {
  throw new Error("PANEL_API_BASE_URL must use HTTPS.");
}

const legacyPurchaseBuyUrl = "https://www.eldorado.gg/roblox-items/oi/9aefa405-0759-4afd-4157-08df0fe809d7";
const defaultPurchaseBuyUrl = "https://www.eldorado.gg/adopt-me-pets/oi/acef7695-1c22-42b1-243d-08df1ad3ba71?private=true";
const defaultFreeTrialUrl = "https://ghost-lootlabs-gate.vercel.app";
const configuredPurchaseBuyUrl = process.env.PURCHASE_BUY_URL || "";
const purchaseBuyUrl = !configuredPurchaseBuyUrl || configuredPurchaseBuyUrl === legacyPurchaseBuyUrl
  ? defaultPurchaseBuyUrl
  : configuredPurchaseBuyUrl;
if (purchaseBuyUrl) {
  const buyUrl = new URL(purchaseBuyUrl);
  if (!["http:", "https:"].includes(buyUrl.protocol)) {
    throw new Error("PURCHASE_BUY_URL must use HTTP or HTTPS.");
  }
}
const freeTrialUrl = process.env.FREE_TRIAL_URL || defaultFreeTrialUrl;
if (!["http:", "https:"].includes(new URL(freeTrialUrl).protocol)) {
  throw new Error("FREE_TRIAL_URL must use HTTP or HTTPS.");
}

const defaultScriptCommandRoleIds = "1524932297562918942";
const defaultLicensePanelRoleIds = "1524152421381570700";
const defaultActionLogChannelId = "1548792581142483076";
const defaultPurchaseRoleId = "1524932297562918942";
const defaultBurnerRoleId = "1547660569597706330";
const defaultTicketToolBotId = "1506999581722804274";
const defaultDoubleCounterBotId = "703886990948565003";

export const config = {
  discordToken: process.env.DISCORD_TOKEN,
  ticketMonitoringEnabled: process.env.TICKET_MONITORING_ENABLED === "true",
  clientId: process.env.DISCORD_CLIENT_ID,
  guildId: process.env.DISCORD_GUILD_ID,
  adminRoleIds: [...new Set(["1531660951361683570", "1524152588210143242", ...(process.env.ADMIN_ROLE_IDS || "").split(",").map((id) => id.trim()).filter(Boolean)])],
  privateRoleId: "1524932297562918942",
  statusChannelId: "1559253077393936504",
  scriptCommandRoleIds: String(process.env.SCRIPT_COMMAND_ROLE_IDS || defaultScriptCommandRoleIds).split(",").map((id) => id.trim()).filter(Boolean),
  licensePanelRoleIds: String(process.env.LICENSE_PANEL_ROLE_IDS || defaultLicensePanelRoleIds).split(",").map((id) => id.trim()).filter(Boolean),
  actionLogChannelId: process.env.ACTION_LOG_CHANNEL_ID || defaultActionLogChannelId,
  statsLogChannelId: "1548792581142483076",
  statsLogChannelIds: ["1548792581142483076", "1542554204307193977", "1542559023424077824"],
  ticketKingBotId: process.env.TICKET_KING_BOT_ID || "710034409214181396",
  purchaseRoleId: process.env.PURCHASE_ROLE_ID || defaultPurchaseRoleId,
  burnerRoleId: process.env.BURNER_ROLE_ID || defaultBurnerRoleId,
  ticketToolBotId: process.env.TICKET_TOOL_BOT_ID || defaultTicketToolBotId,
  doubleCounterBotId: process.env.DOUBLE_COUNTER_BOT_ID || defaultDoubleCounterBotId,
  purchaseBuyUrl,
  freeTrialUrl,
  panelApiBaseUrl: panelUrl.origin,
  panelApiToken: process.env.PANEL_API_TOKEN,
  vercelAutomationBypassSecret: process.env.VERCEL_AUTOMATION_BYPASS_SECRET || "",
  panelScriptUrl: process.env.PANEL_SCRIPT_URL || "",
  panelProduct: String(process.env.PANEL_PRODUCT || "dp").trim().toLowerCase(),
  port: Number(process.env.PORT ?? 3000)
};
