import { config } from "./config.js";

const REQUEST_TIMEOUT_MS = 12000;
const productRoutes = {
  default: "ghostlua",
  ghostlua: "ghostlua",
  ghost_t: "ghost-t",
  "ghost-t": "ghost-t",
  dp: "dp"
};

function parsePanelJson(text) {
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch (_error) {
    throw new Error("Panel returned a non-JSON response. Check the panel URL and deployment status.");
  }
}

function getProductRoute() {
  const route = productRoutes[config.panelProduct];
  if (!route) {
    throw new Error(`Unsupported PANEL_PRODUCT: ${config.panelProduct}`);
  }

  return route;
}

async function requestPanel(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${config.panelApiBaseUrl}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        "authorization": `Bearer ${config.panelApiToken}`,
        "x-discord-bot-token": config.panelApiToken,
        ...(config.vercelAutomationBypassSecret
          ? { "x-vercel-protection-bypass": config.vercelAutomationBypassSecret }
          : {}),
        "content-type": "application/json",
        "user-agent": "discord-license-bot/1.0",
        ...options.headers
      }
    });

    const text = await response.text();
    const body = parsePanelJson(text);

    if (!response.ok) {
      const message = body?.error ?? body?.message ?? `Panel API returned ${response.status}`;
      const error = new Error(message);
      error.statusCode = response.status;
      error.body = body;
      throw error;
    }

    return body;
  } finally {
    clearTimeout(timeout);
  }
}

export function createLicense({ discordUserId, discordTag, plan, maxDevices, note, scriptUrl }) {
  return requestPanel(`/api/discord-${getProductRoute()}-get-key`, {
    method: "POST",
    body: JSON.stringify({
      discordUserId,
      discordTag,
      roles: [plan],
      maxDevices,
      notes: note,
      scriptUrl: scriptUrl || config.panelScriptUrl || undefined
    })
  });
}

export function createTestLicense({ discordUserId, discordTag, scriptUrl }) {
  return requestPanel(`/api/discord-${getProductRoute()}-test-key`, {
    method: "POST",
    body: JSON.stringify({
      discordUserId,
      discordTag,
      scriptUrl: scriptUrl || config.panelScriptUrl || undefined
    })
  });
}

export function setLicenseEnabled({ key, enabled, actor }) {
  return requestPanel(`/api/discord-${getProductRoute()}-toggle-key`, {
    method: "POST",
    body: JSON.stringify({ key, isActive: enabled, discordUserId: actor })
  });
}

export function deleteLicense({ key, actor }) {
  return requestPanel(`/api/discord-${getProductRoute()}-delete-key`, {
    method: "POST",
    body: JSON.stringify({ key, confirm: true, discordUserId: actor })
  });
}

export function lookupLicense({ key }) {
  return requestPanel(`/api/discord-${getProductRoute()}-lookup-key`, {
    method: "POST",
    body: JSON.stringify({ key })
  });
}

export function listLicenses() {
  return requestPanel(`/api/discord-${getProductRoute()}-list-keys`, {
    method: "POST",
    body: JSON.stringify({ limit: 10 })
  });
}

export function resetHwid({ key, hwid, discordUserId }) {
  return requestPanel(`/api/discord-${getProductRoute()}-reset-hwid`, {
    method: "POST",
    body: JSON.stringify({ key, hwid, discordUserId })
  });
}

export function getScript({ key }) {
  return requestPanel(`/api/discord-${getProductRoute()}-get-script`, {
    method: "POST",
    body: JSON.stringify({ key })
  });
}

export function listScriptUrls() {
  return requestPanel(`/api/discord-${getProductRoute()}-script-url-list`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function addScriptUrl({ name, url }) {
  return requestPanel(`/api/discord-${getProductRoute()}-script-url-add`, {
    method: "POST",
    body: JSON.stringify({ name, url })
  });
}

export function removeScriptUrl({ name }) {
  return requestPanel(`/api/discord-${getProductRoute()}-script-url-remove`, {
    method: "POST",
    body: JSON.stringify({ name })
  });
}

export function saveScriptUpdateNotice({ discordUserId, dmChannelId, dmMessageId }) {
  return requestPanel(`/api/discord-${getProductRoute()}-script-update-notice-save`, {
    method: "POST",
    body: JSON.stringify({ discordUserId, dmChannelId, dmMessageId })
  });
}

export function getScriptUpdateNotice({ discordUserId }) {
  return requestPanel(`/api/discord-${getProductRoute()}-script-update-notice-get`, {
    method: "POST",
    body: JSON.stringify({ discordUserId })
  });
}

export function clearScriptUpdateNotice({ discordUserId }) {
  return requestPanel(`/api/discord-${getProductRoute()}-script-update-notice-clear`, {
    method: "POST",
    body: JSON.stringify({ discordUserId })
  });
}

export function resetDiscordUserData({ discordUserId, discordTag, actor }) {
  return requestPanel(`/api/discord-${getProductRoute()}-reset-user`, {
    method: "POST",
    body: JSON.stringify({ discordUserId, discordTag, actor })
  });
}

export function resetBurnerUser({ discordUserId, discordTag, actor }) {
  return requestPanel(`/api/discord-${getProductRoute()}-burn-reset`, {
    method: "POST",
    body: JSON.stringify({ discordUserId, discordTag, actor })
  });
}

export function getOrCreateUserScript({ discordUserId, discordTag, scriptUrl }) {
  return requestPanel(`/api/discord-${getProductRoute()}-user-script`, {
    method: "POST",
    body: JSON.stringify({
      discordUserId,
      discordTag,
      scriptUrl: scriptUrl || config.panelScriptUrl || undefined
    })
  });
}

export function resetUserHwid({ discordUserId, discordTag }) {
  return requestPanel(`/api/discord-${getProductRoute()}-user-reset-hwid`, {
    method: "POST",
    body: JSON.stringify({ discordUserId, discordTag })
  });
}

export function forceResetUserHwid({ discordUserId, discordTag, actor }) {
  return requestPanel(`/api/discord-${getProductRoute()}-user-force-reset-hwid`, {
    method: "POST",
    body: JSON.stringify({ discordUserId, discordTag, actor })
  });
}

export function getUserLicense({ discordUserId, discordTag }) {
  return requestPanel(`/api/discord-${getProductRoute()}-user-license`, {
    method: "POST",
    body: JSON.stringify({ discordUserId, discordTag })
  });
}

export function setUserKeyEnabled({ discordUserId, discordTag, actor, enabled }) {
  return requestPanel(`/api/discord-${getProductRoute()}-user-disable-key`, {
    method: "POST",
    body: JSON.stringify({ discordUserId, discordTag, actor, enabled })
  });
}

export function removeUserKey({ discordUserId, discordTag, actor }) {
  return requestPanel(`/api/discord-${getProductRoute()}-user-remove-key`, {
    method: "POST",
    body: JSON.stringify({ discordUserId, discordTag, actor })
  });
}

export function disableUserLicense({ discordUserId, discordTag, actor }) {
  return requestPanel(`/api/discord-${getProductRoute()}-user-disable-license`, {
    method: "POST",
    body: JSON.stringify({ discordUserId, discordTag, actor })
  });
}

export function getServerSettings({ guildId }) {
  return requestPanel(`/api/discord-${getProductRoute()}-server-settings-get`, {
    method: "POST",
    body: JSON.stringify({ guildId })
  });
}

export function getServiceStatus() {
  return requestPanel(`/api/discord-${getProductRoute()}-service-status-get`, {
    method: "POST",
    body: JSON.stringify({ guildId: config.guildId })
  });
}

export function saveServiceStatus({ version, state }) {
  return requestPanel(`/api/discord-${getProductRoute()}-service-status-save`, {
    method: "POST",
    body: JSON.stringify({ guildId: config.guildId, version, state })
  });
}

export function ingestUserStatEvents({ events }) {
  return requestPanel(`/api/discord-${getProductRoute()}-user-stats-ingest`, {
    method: "POST",
    body: JSON.stringify({ guildId: config.guildId, events })
  });
}

export function getUserStats({ discordUserId }) {
  return requestPanel(`/api/discord-${getProductRoute()}-user-stats-get`, {
    method: "POST",
    body: JSON.stringify({ guildId: config.guildId, discordUserId })
  });
}

export function saveServerSettings({ guildId, accessChannelId, adminChannelId, logChannelId, panelMessages }) {
  return requestPanel(`/api/discord-${getProductRoute()}-server-settings-save`, {
    method: "POST",
    body: JSON.stringify({ guildId, accessChannelId, adminChannelId, logChannelId, panelMessages })
  });
}

export function createPurchaseRequest({ orderId, discordUserId, discordTag }) {
  return requestPanel(`/api/discord-${getProductRoute()}-purchase-request`, {
    method: "POST",
    body: JSON.stringify({ orderId, discordUserId, discordTag })
  });
}

export function reviewPurchaseRequest({ requestId, action, actor }) {
  return requestPanel(`/api/discord-${getProductRoute()}-purchase-review`, {
    method: "POST",
    body: JSON.stringify({ requestId, action, actor })
  });
}

export function setPurchaseRoleResult({ requestId, granted, error }) {
  return requestPanel(`/api/discord-${getProductRoute()}-purchase-role-result`, {
    method: "POST",
    body: JSON.stringify({ requestId, granted, error })
  });
}
