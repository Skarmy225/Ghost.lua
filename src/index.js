import http from "node:http";
import {
  ActionRowBuilder,
  ActivityType,
  ButtonBuilder,
  ButtonStyle,
  Client,
  ContainerBuilder,
  Events,
  GatewayIntentBits,
  MessageFlags,
  ModalBuilder,
  PermissionsBitField,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder
} from "discord.js";
import { config } from "./config.js";
import { playerLoaderCode } from "./loader-code.js";
import { parseCountableLog } from "./log-counter.js";
import { createStatsLoader } from "./stats-loader.js";
import { createStatusManager } from "./status-panel.js";
import {
  addScriptUrl,
  clearScriptUpdateNotice,
  createPurchaseRequest,
  createTestLicense,
  disableUserLicense,
  forceResetUserHwid,
  getUserStats,
  getScriptUpdateNotice,
  getServerSettings,
  getUserLicense,
  getOrCreateUserScript,
  listScriptUrls,
  ingestUserStatEvents,
  removeUserKey,
  removeScriptUrl,
  resetBurnerUser,
  resetDiscordUserData,
  resetUserHwid,
  reviewPurchaseRequest,
  saveScriptUpdateNotice,
  saveServerSettings,
  setPurchaseRoleResult,
  setUserKeyEnabled
} from "./panel-api.js";

const client = new Client({
  intents: [GatewayIntentBits.Guilds, ...(config.ticketMonitoringEnabled
    ? [GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] : [])]
});

client.on(Events.Error, (error) => {
  console.error("Discord client error:", error.message);
});

const PANEL_ACCENT = 0x55c7f3;
const STAT_LABELS = [
  ["free_trial", "Free trials"],
  ["ticket_opened", "Tickets opened"],
  ["hwid_reset", "HWID resets"],
  ["verification", "Verifications"],
  ["script_request", "Script requests"],
  ["license_generated", "Licenses generated"],
  ["purchase_approved", "Purchases approved"],
  ["burner_reset", "Burner resets"],
  ["user_reset", "User resets"],
  ["license_action", "License changes"]
];
let cachedServerSettings;
const purchaseSubmissionTimes = new Map();
const statusManager = createStatusManager({ client, isAdmin: isAllowed, hasAnyRole, logAction });

function hasAnyRole(interaction, roleIds) {
  if (!interaction.inGuild()) return false;
  const roles = interaction.member?.roles;

  if (roles?.cache) {
    return roleIds.some((roleId) => roles.cache.has(roleId));
  }

  if (Array.isArray(roles)) {
    return roleIds.some((roleId) => roles.includes(roleId));
  }

  return false;
}

function isAllowed(interaction) {
  return hasAnyRole(interaction, config.adminRoleIds);
}

function canUseScriptCommands(interaction) {
  return isAllowed(interaction) || hasAnyRole(interaction, config.scriptCommandRoleIds);
}

function canUseLicensePanel(interaction) {
  return isAllowed(interaction) || hasAnyRole(interaction, config.licensePanelRoleIds);
}

function canManageScriptUrls(interaction) {
  return isAllowed(interaction);
}

function isTrustedGuild(interaction) {
  return interaction.inGuild() && interaction.guildId === config.guildId;
}

async function rejectUntrustedGuild(interaction) {
  if (interaction.isAutocomplete()) {
    await interaction.respond([]);
    return;
  }

  if (interaction.isRepliable?.()) {
    await interaction.reply({
      content: "This bot is not enabled in this server.",
      flags: MessageFlags.Ephemeral
    });
  }
}

function clean(value) {
  if (value === null || value === undefined || value === "") return "n/a";
  return String(value);
}

function maskKey(key) {
  const value = clean(key);
  if (value.length <= 12) return value;
  return `${value.slice(0, 8)}...${value.slice(-4)}`;
}

function publicErrorMessage(error) {
  if (error?.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
    return error.message;
  }
  return "Action failed. Try again or contact staff.";
}

async function loadServerSettings(force = false) {
  if (!force && cachedServerSettings !== undefined) return cachedServerSettings;
  const result = await getServerSettings({ guildId: config.guildId });
  cachedServerSettings = result.data || null;
  return cachedServerSettings;
}

async function logAction(message) {
  try {
    const settings = await loadServerSettings();
    const channelId = settings?.log_channel_id || config.actionLogChannelId;
    if (!channelId) return;
    const channel = await client.channels.fetch(channelId);
    if (
      channel?.isTextBased?.() &&
      typeof channel.send === "function" &&
      (!channel.guildId || channel.guildId === config.guildId)
    ) {
      await channel.send(message);
    }
  } catch (error) {
    console.error("Action log failed:", error.message);
  }
}

function formatLoaderCode(loadstring) {
  return [
    "SCRIPT",
    "```lua",
    playerLoaderCode(loadstring),
    "```"
  ].join("\n");
}

function formatBurnerKeyMessage(loadstring) {
  return formatLoaderCode(loadstring);
}

function buildScriptSelectRow(scripts, customId = "burner:choose-script") {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder("Choose script")
      .addOptions(
        scripts.slice(0, 25).map((script) => ({
          label: script.name.slice(0, 100),
          value: script.name.slice(0, 100)
        }))
      )
  );
}

function buildLicenseUserSelectRow() {
  return new ActionRowBuilder().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId("license:select-user")
      .setPlaceholder("Choose user")
      .setMinValues(1)
      .setMaxValues(1)
  );
}

function buildBurnerPanelContainer() {
  return new ContainerBuilder()
    .setAccentColor(PANEL_ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("**Free Trial**\nTry out our script for 1h")
    )
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("burner:get-script")
          .setLabel("Get Script")
          .setStyle(ButtonStyle.Primary)
      )
    );
}

function buildLicensePanelContainer(selectedUserId = "", license = null, confirmRemove = false, stats = null) {
  const container = new ContainerBuilder()
    .setAccentColor(PANEL_ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(selectedUserId ? `**License** - <@${selectedUserId}>` : "**License**")
    );

  if (!selectedUserId) {
    return container.addActionRowComponents(buildLicenseUserSelectRow());
  }

  if (stats) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      STAT_LABELS.map(([key, label]) => `${label}: ${Number(stats.counts?.[key] || 0)}`).join("\n")
    ));
    if (stats.freeKey) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `Free key: ${stats.freeKey.claimed ? (stats.freeKey.live ? "Live" : "Expired") : "Tasks not completed"}\nFree key attempts: ${Number(stats.freeKey.attempts || 0)}`
      ));
    }
  }
  if (!license) {
    return container
      .addTextDisplayComponents(new TextDisplayBuilder().setContent("No license"))
      .addActionRowComponents(buildLicenseUserSelectRow());
  }

  const nextEnabled = !(license?.isActive ?? true);
  return container.addActionRowComponents(
    buildLicenseUserSelectRow(),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`license:copy-key:${selectedUserId}`)
        .setLabel("Copy Key")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`license:copy-loadstring:${selectedUserId}`)
        .setLabel("Copy Loadstring")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`license:toggle:${selectedUserId}:${nextEnabled ? "1" : "0"}`)
        .setLabel(nextEnabled ? "Enable" : "Disable")
        .setStyle(nextEnabled ? ButtonStyle.Success : ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(confirmRemove ? `license:remove-confirm:${selectedUserId}` : `license:remove:${selectedUserId}`)
        .setLabel(confirmRemove ? "Confirm Remove" : "Remove")
        .setStyle(ButtonStyle.Danger)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`license:disable-license:${selectedUserId}`)
        .setLabel("Disable License")
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`license:reset-hwid:${selectedUserId}`)
        .setLabel("Reset HWID")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`license:burn-reset:${selectedUserId}`)
        .setLabel("Burn Reset")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`license:reset-user:${selectedUserId}`)
        .setLabel("Reset User")
        .setStyle(ButtonStyle.Secondary)
    )
  );
}

function buildScriptPanelContainer() {
  return new ContainerBuilder()
    .setAccentColor(PANEL_ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("**Script Access**")
    )
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("script:execute")
          .setLabel("Get Script")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId("script:reset-hwid")
          .setLabel("Reset HWID")
          .setStyle(ButtonStyle.Secondary)
      )
    );
}

function buildScriptUrlPanelContainer() {
  return new ContainerBuilder()
    .setAccentColor(PANEL_ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("**Script URLs**")
    )
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId("script-url:add")
          .setLabel("Add")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId("script-url:remove")
          .setLabel("Remove")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId("script-url:list")
          .setLabel("List")
          .setStyle(ButtonStyle.Secondary)
      )
    );
}

function buildPurchasePanelContainer() {
  const buttons = [];

  if (config.purchaseBuyUrl) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId("purchase:buy")
        .setLabel("Buy")
        .setStyle(ButtonStyle.Secondary)
    );
  } else {
    buttons.push(
      new ButtonBuilder()
        .setCustomId("purchase:buy-missing")
        .setLabel("Buy")
        .setStyle(ButtonStyle.Secondary)
    );
  }

  buttons.push(
    new ButtonBuilder()
      .setCustomId("purchase:check")
      .setLabel("Check Purchase")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("purchase:free-trial")
      .setLabel("Free Trial")
      .setStyle(ButtonStyle.Secondary)
  );

  return new ContainerBuilder()
    .setAccentColor(PANEL_ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("**Get Access**")
    )
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(buttons)
    );
}

function buildPurchaseReviewRow(requestId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`purchase:approve:${requestId}`)
      .setLabel("Approve")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`purchase:deny:${requestId}`)
      .setLabel("Deny")
      .setStyle(ButtonStyle.Danger)
  );
}

function buildPurchaseConfirmRow(requestId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`purchase:confirm:${requestId}`)
      .setLabel("Confirm")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`purchase:cancel:${requestId}`)
      .setLabel("Cancel")
      .setStyle(ButtonStyle.Secondary)
  );
}

function buildPurchaseRetryRow(requestId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`purchase:retry:${requestId}`)
      .setLabel("Retry Role")
      .setStyle(ButtonStyle.Secondary)
  );
}

async function buildBurnerPanelComponents() {
  return [buildBurnerPanelContainer()];
}

async function getBotChannelPermissionProblem(interaction, channel) {
  if (!channel || !channel.isTextBased?.() || typeof channel.send !== "function") {
    return "That channel cannot receive normal bot messages.";
  }

  const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
  const permissions = channel.permissionsFor(botMember);

  if (!permissions?.has(PermissionsBitField.Flags.ViewChannel)) {
    return `I cannot view ${channel}. Give the bot **View Channel** permission there.`;
  }

  if (!permissions.has(PermissionsBitField.Flags.SendMessages)) {
    return `I cannot send messages in ${channel}. Give the bot **Send Messages** permission there.`;
  }

  return "";
}

async function getPurchaseRoleProblem(guild) {
  const botMember = guild.members.me ?? await guild.members.fetchMe();
  const role = await guild.roles.fetch(config.purchaseRoleId);
  if (!role) return "The purchase role does not exist.";
  if (!botMember.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
    return "Give the bot Manage Roles permission.";
  }
  if (botMember.roles.highest.comparePositionTo(role) <= 0) {
    return "Move the bot role above the purchase role.";
  }
  return "";
}

async function postOrUpdatePanel(channel, messageId, components) {
  if (messageId) {
    try {
      const message = await channel.messages.fetch(messageId);
      await message.edit({ components });
      return message.id;
    } catch (error) {
      if (error.code !== 10008) {
        console.error(`Panel update failed in ${channel.id}:`, error.message);
      }
    }
  }

  const message = await channel.send({
    flags: MessageFlags.IsComponentsV2,
    components
  });
  return message.id;
}

async function deleteStoredPanels(channelId, messageIds) {
  if (!channelId) return;
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel?.messages) return;
    for (const messageId of messageIds.filter(Boolean)) {
      await channel.messages.delete(messageId).catch(() => {});
    }
  } catch (_error) {
    // A removed or inaccessible old channel has nothing left to clean up.
  }
}

async function setupServerPanels(interaction, accessChannel, adminChannel, logChannel) {
  for (const channel of [accessChannel, adminChannel, logChannel]) {
    const problem = await getBotChannelPermissionProblem(interaction, channel);
    if (problem) throw new Error(problem);
  }

  const roleProblem = await getPurchaseRoleProblem(interaction.guild);
  if (roleProblem) throw new Error(roleProblem);

  const previous = await loadServerSettings(true);
  const accessMoved = previous && previous.access_channel_id !== accessChannel.id;
  const adminMoved = previous && previous.admin_channel_id !== adminChannel.id;
  if (accessMoved) {
    await deleteStoredPanels(previous.access_channel_id, [
      previous.purchase_message_id,
      previous.test_message_id,
      previous.script_message_id
    ]);
  }
  if (adminMoved) {
    await deleteStoredPanels(previous.admin_channel_id, [
      previous.license_message_id,
      previous.script_url_message_id
    ]);
  }

  await saveServerSettings({
    guildId: config.guildId,
    accessChannelId: accessChannel.id,
    adminChannelId: adminChannel.id,
    logChannelId: logChannel.id
  });
  cachedServerSettings = await loadServerSettings(true);

  const panelMessages = {
    purchase: await postOrUpdatePanel(accessChannel, accessMoved ? null : previous?.purchase_message_id, [buildPurchasePanelContainer()]),
    script: await postOrUpdatePanel(accessChannel, accessMoved ? null : previous?.script_message_id, [buildScriptPanelContainer()]),
    license: await postOrUpdatePanel(adminChannel, adminMoved ? null : previous?.license_message_id, [buildLicensePanelContainer()]),
    scriptUrl: await postOrUpdatePanel(adminChannel, adminMoved ? null : previous?.script_url_message_id, [buildScriptUrlPanelContainer()])
  };

  await deleteStoredPanels(accessChannel.id, [previous?.test_message_id]);

  const saved = await saveServerSettings({
    guildId: config.guildId,
    accessChannelId: accessChannel.id,
    adminChannelId: adminChannel.id,
    logChannelId: logChannel.id,
    panelMessages
  });
  cachedServerSettings = saved.data;
}

async function refreshStoredGetAccessPanel() {
  const settings = await loadServerSettings(true);
  if (!settings?.access_channel_id) return;

  const channel = await client.channels.fetch(settings.access_channel_id);
  if (!channel?.isTextBased?.() || typeof channel.send !== "function") return;

  const purchaseMessageId = await postOrUpdatePanel(
    channel,
    settings.purchase_message_id,
    [buildPurchasePanelContainer()]
  );
  await deleteStoredPanels(settings.access_channel_id, [settings.test_message_id]);

  const saved = await saveServerSettings({
    guildId: config.guildId,
    accessChannelId: settings.access_channel_id,
    adminChannelId: settings.admin_channel_id,
    logChannelId: settings.log_channel_id,
    panelMessages: {
      purchase: purchaseMessageId,
      script: settings.script_message_id,
      license: settings.license_message_id,
      scriptUrl: settings.script_url_message_id
    }
  });
  cachedServerSettings = saved.data;
}

function truncateDiscordMessage(message) {
  if (message.length <= 1900) return message;
  return `${message.slice(0, 1890)}\n...`;
}

async function getSavedScripts() {
  const result = await listScriptUrls();
  return Array.isArray(result.data) ? result.data : [];
}

function formatSavedScriptList(scripts) {
  if (scripts.length === 0) return "No saved scripts.";

  const lines = scripts.map((script, index) => {
    return `${index + 1}. ${script.name}`;
  });

  return truncateDiscordMessage(["Saved scripts:", ...lines].join("\n"));
}

async function resolveSavedScriptUrl(scriptName) {
  if (!scriptName) return undefined;

  const scripts = await getSavedScripts();
  const saved = scripts.find((script) => script.name.toLowerCase() === scriptName.toLowerCase());

  if (!saved) {
    throw new Error(`Saved script URL not found: ${scriptName}`);
  }

  return saved.url;
}

async function executeUserScript({ user, scriptName }) {
  const scriptUrl = await resolveSavedScriptUrl(scriptName);
  const result = await getOrCreateUserScript({
    discordUserId: user.id,
    discordTag: user.tag,
    scriptUrl
  });

  await logAction(`${result.created ? "key generated" : "script requested"}: <@${user.id}> ${maskKey(result.key)}`);
  await removeScriptUpdateNotice(user.id);
  return result;
}

async function deleteNoticeMessage(notice) {
  if (!notice?.dm_channel_id || !notice?.dm_message_id) return;

  const channel = await client.channels.fetch(notice.dm_channel_id);
  if (!channel?.isTextBased()) return;
  const message = await channel.messages.fetch(notice.dm_message_id);
  await message.delete();
}

async function removeScriptUpdateNotice(discordUserId) {
  try {
    const result = await getScriptUpdateNotice({ discordUserId });
    const notice = result.data;
    if (!notice) return;

    try {
      await deleteNoticeMessage(notice);
    } catch (error) {
      if (![10003, 10008].includes(error.code)) throw error;
    }

    await clearScriptUpdateNotice({ discordUserId });
  } catch (error) {
    console.error(`Script update notice cleanup failed for ${discordUserId}:`, error.message);
  }
}

async function notifyUsersOfScriptChange(result) {
  const affectedUsers = [...new Set(
    (result?.data?.affectedUsers || []).map(String).filter(Boolean)
  )];
  if (affectedUsers.length === 0) return { sent: 0, failed: 0 };

  const settings = await loadServerSettings().catch((error) => {
    console.error("Could not load get-access channel for script update notices:", error.message);
    return null;
  });
  const accessChannel = settings?.access_channel_id
    ? `<#${settings.access_channel_id}>`
    : "the get-access channel";
  const content = `Scripts were updated. Your old key was removed. Generate a new key in ${accessChannel}.`;
  let sent = 0;
  let failed = 0;

  for (const discordUserId of affectedUsers) {
    let message;
    try {
      const user = await client.users.fetch(discordUserId);
      message = await user.send(content);
      const saved = await saveScriptUpdateNotice({
        discordUserId,
        dmChannelId: message.channelId,
        dmMessageId: message.id
      });

      const previous = saved.data?.previous;
      if (previous && previous.dm_message_id !== message.id) {
        await deleteNoticeMessage(previous).catch((error) => {
          if (![10003, 10008].includes(error.code)) {
            console.error(`Old script update notice deletion failed for ${discordUserId}:`, error.message);
          }
        });
      }
      sent += 1;
    } catch (error) {
      failed += 1;
      if (message) await message.delete().catch(() => {});
      console.error(`Script update DM failed for ${discordUserId}:`, error.message);
    }
  }

  await logAction(`script update notice: ${sent} sent, ${failed} failed, ${result.data.keysDeleted || 0} keys removed`);
  return { sent, failed };
}

async function resetUserHwidFor(user) {
  const result = await resetUserHwid({
    discordUserId: user.id,
    discordTag: user.tag
  });

  await logAction(`hwid reset: <@${user.id}>`);
  return result;
}

async function removeScriptRoleFromUser(guild, userId) {
  if (!guild) return 0;

  let removed = 0;
  for (const roleId of config.scriptCommandRoleIds) {
    try {
      await guild.members.removeRole({
        user: userId,
        role: roleId,
        reason: "License disabled"
      });
      removed += 1;
    } catch (error) {
      console.error(`Role remove failed for ${userId}:`, error.message);
    }
  }

  return removed;
}

async function addPurchaseRoleToUser(guild, userId) {
  if (!guild || !config.purchaseRoleId) return false;

  await guild.members.addRole({
    user: userId,
    role: config.purchaseRoleId,
    reason: "Purchase approved"
  });
  return true;
}

async function addBurnerRoleToUser(guild, userId) {
  if (!guild || !config.burnerRoleId) {
    throw new Error("Burner role is not configured.");
  }

  const member = await guild.members.fetch(userId);
  if (member.roles.cache.has(config.burnerRoleId)) return false;

  await member.roles.add(config.burnerRoleId, "Burner key generated");
  return true;
}

async function removeBurnerRoleFromUser(guild, userId) {
  if (!guild || !config.burnerRoleId) return;
  await guild.members.removeRole({
    user: userId,
    role: config.burnerRoleId,
    reason: "Burner key delivery rolled back"
  });
}

async function handleAutocomplete(interaction) {
  const focused = interaction.options.getFocused(true);
  const commandName = interaction.commandName;
  const group = commandName === "script" ? interaction.options.getSubcommandGroup(false) : null;
  const subcommand = interaction.options.getSubcommand(false);
  const usesScriptAutocomplete = (
    (commandName === "script" && subcommand === "execute" && focused.name === "script" && canUseScriptCommands(interaction)) ||
    (
      commandName === "script" &&
      group === "url" &&
      subcommand === "remove" &&
      focused.name === "name" &&
      isAllowed(interaction)
    )
  );

  if (!usesScriptAutocomplete) {
    await interaction.respond([]);
    return;
  }

  try {
    const query = String(focused.value || "").toLowerCase();
    const scripts = await getSavedScripts();
    const choices = scripts
      .filter((script) => (
        script.name.toLowerCase().includes(query)
      ))
      .slice(0, 25)
      .map((script) => ({
        name: script.name.slice(0, 100),
        value: script.name.slice(0, 100)
      }));

    await interaction.respond(choices);
  } catch (_error) {
    await interaction.respond([]);
  }
}

async function handleBurnerButton(interaction) {
  const scripts = await getSavedScripts();

  if (scripts.length === 0) {
    await interaction.reply({
      content: "No saved scripts.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (scripts.length > 1) {
    await interaction.reply({
      content: "Choose script",
      components: [buildScriptSelectRow(scripts)],
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const scriptUrl = scripts[0].url;
    const result = await createTestLicense({
      discordUserId: interaction.user.id,
      discordTag: interaction.user.tag,
      scriptUrl
    });

    let burnerRoleAdded = false;
    try {
      burnerRoleAdded = await addBurnerRoleToUser(interaction.guild, interaction.user.id);
    } catch (_roleError) {
      await resetBurnerUser({
        discordUserId: interaction.user.id,
        discordTag: interaction.user.tag,
        actor: "role-grant-failed"
      }).catch(() => {});
      await interaction.editReply("I could not give you the trial role. Staff must move the bot role above the trial role and enable Manage Roles.");
      return;
    }

    try {
      await interaction.user.send(formatBurnerKeyMessage(result.loadstring));
    } catch (_dmError) {
      await resetBurnerUser({
        discordUserId: interaction.user.id,
        discordTag: interaction.user.tag,
        actor: "dm-delivery-failed"
      }).catch(() => {});
      if (burnerRoleAdded) {
        await removeBurnerRoleFromUser(interaction.guild, interaction.user.id).catch(() => {});
      }
      await interaction.editReply("I could not send you a DM. Enable direct messages and try again.");
      return;
    }

    await removeScriptUpdateNotice(interaction.user.id);
    await logAction(`test key generated: <@${interaction.user.id}> ${maskKey(result.key)}`);
    await interaction.deleteReply();
  } catch (error) {
    console.error("Burner button failed:", error.message);
    if (error.message === "Test key already generated for this Discord user") {
      await interaction.editReply("This usser alreaady has already tried the free trial");
      return;
    }

    await interaction.editReply(publicErrorMessage(error));
  }
}

async function handleBurnerScriptChoice(interaction) {
  await interaction.deferUpdate();

  const scriptName = interaction.values[0] || "";

  try {
    const scriptUrl = await resolveSavedScriptUrl(scriptName);
    const result = await createTestLicense({
      discordUserId: interaction.user.id,
      discordTag: interaction.user.tag,
      scriptUrl
    });

    let burnerRoleAdded = false;
    try {
      burnerRoleAdded = await addBurnerRoleToUser(interaction.guild, interaction.user.id);
    } catch (_roleError) {
      await resetBurnerUser({
        discordUserId: interaction.user.id,
        discordTag: interaction.user.tag,
        actor: "role-grant-failed"
      }).catch(() => {});
      await interaction.editReply({
        content: "I could not give you the trial role. Staff must move the bot role above the trial role and enable Manage Roles.",
        components: []
      });
      return;
    }

    try {
      await interaction.user.send(formatBurnerKeyMessage(result.loadstring));
    } catch (_dmError) {
      await resetBurnerUser({
        discordUserId: interaction.user.id,
        discordTag: interaction.user.tag,
        actor: "dm-delivery-failed"
      }).catch(() => {});
      if (burnerRoleAdded) {
        await removeBurnerRoleFromUser(interaction.guild, interaction.user.id).catch(() => {});
      }
      await interaction.editReply({
        content: "I could not send you a DM. Enable direct messages and try again.",
        components: []
      });
      return;
    }

    await removeScriptUpdateNotice(interaction.user.id);
    await logAction(`test key generated: <@${interaction.user.id}> ${maskKey(result.key)}`);
    await interaction.deleteReply();
  } catch (error) {
    console.error("Burner script choice failed:", error.message);
    if (error.message === "Test key already generated for this Discord user") {
      await interaction.editReply({
        content: "This usser alreaady has already tried the free trial",
        components: []
      });
      return;
    }

    await interaction.editReply({
      content: publicErrorMessage(error),
      components: []
    });
  }
}

const loadLicensePanelData = createStatsLoader({
  getStats: (userId) => getUserStats({ discordUserId: userId }),
  getLicense: (userId) => getUserLicense({ discordUserId: userId }),
  getFreeKey: async (userId) => {
    const url = new URL("/api/lookup", config.freeTrialUrl);
    url.searchParams.set("d", userId);
    const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "error" });
    if (!response.ok) throw new Error(`Gate lookup returned ${response.status}`);
    return response.json();
  }
});

function countParserOptions() {
  return {
    ownBotId: client.user.id,
    ticketToolBotId: config.ticketToolBotId,
    ticketKingBotId: config.ticketKingBotId,
    doubleCounterBotId: config.doubleCounterBotId
  };
}

async function fetchRecentLogMessages(channel, maximum = 1000) {
  const messages = [];
  let before;
  while (messages.length < maximum) {
    const batch = await channel.messages.fetch({ limit: Math.min(100, maximum - messages.length), ...(before ? { before } : {}) });
    if (!batch.size) break;
    messages.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return messages;
}

async function countUserLogs(interaction) {
  if (interaction.channelId !== config.statsLogChannelId) {
    await interaction.editReply(`Use this command in <#${config.statsLogChannelId}>.`);
    return;
  }
  const parserOptions = countParserOptions();
  const recognized = new Map();
  const skippedChannels = [];
  for (const channelId of config.statsLogChannelIds) {
    let channel;
    try {
      channel = await client.channels.fetch(channelId);
    } catch {
      skippedChannels.push(channelId);
      continue;
    }
    if (!channel?.isTextBased?.() || channel.guildId !== config.guildId || !channel.messages?.fetch) {
      skippedChannels.push(channelId);
      continue;
    }
    const member = channel.guild.members.me || await channel.guild.members.fetchMe();
    if (!["ViewChannel", "ReadMessageHistory", "ManageMessages"].every((permission) =>
      channel.permissionsFor(member)?.has(PermissionsBitField.Flags[permission]))) {
      skippedChannels.push(channelId);
      continue;
    }

    const messages = await fetchRecentLogMessages(channel);
    for (const message of messages) {
      const parsed = parseCountableLog(message, parserOptions);
      if (!parsed) continue;
      recognized.set(message.id, {
        message,
        parsed,
        event: {
          messageId: message.id,
          discordUserId: parsed.discordUserId,
          eventType: parsed.eventType,
          sourceAuthorId: message.author.id,
          occurredAt: new Date(message.createdTimestamp).toISOString()
        }
      });
    }
  }

  const storedIds = new Set();
  let inserted = 0;
  let duplicates = 0;
  const events = [...recognized.values()].map((entry) => entry.event);
  for (let index = 0; index < events.length; index += 100) {
    const result = await ingestUserStatEvents({ events: events.slice(index, index + 100) });
    inserted += Number(result.inserted || 0);
    duplicates += Number(result.duplicates || 0);
    for (const messageId of result.storedMessageIds || []) storedIds.add(messageId);
  }

  let deleted = 0;
  let deleteFailed = 0;
  for (const messageId of storedIds) {
    const entry = recognized.get(messageId);
    if (!entry || !config.statsLogChannelIds.includes(entry.message.channelId)) continue;
    const checked = parseCountableLog(entry.message, parserOptions);
    if (!checked || checked.eventType !== entry.parsed.eventType || checked.discordUserId !== entry.parsed.discordUserId) continue;
    try {
      await entry.message.delete();
      deleted++;
    } catch (error) {
      deleteFailed++;
      console.error(`Counted log deletion failed for ${messageId}:`, error.message);
    }
  }

  await interaction.editReply([
    `Stored: ${inserted}`,
    `Already stored: ${duplicates}`,
    `Deleted: ${deleted}`,
    ...(deleteFailed ? [`Delete failed: ${deleteFailed}`] : []),
    ...(skippedChannels.length ? [`Unavailable channels: ${skippedChannels.map((id) => `<#${id}>`).join(", ")} (check View Channel, Read Message History and Manage Messages)`] : [])
  ].join("\n"));
}

async function handleLicenseUserSelect(interaction) {
  if (!canUseLicensePanel(interaction)) {
    await interaction.reply({
      content: "You do not have permission to use this command.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  const userId = interaction.values[0];
  await interaction.deferUpdate();

  try {
    const { license, stats } = await loadLicensePanelData(userId);
    await interaction.message.edit({
      components: [buildLicensePanelContainer(userId, license, false, stats)]
    });
  } catch (error) {
    await interaction.followUp({
      content: publicErrorMessage(error),
      flags: MessageFlags.Ephemeral
    });
  }
}

async function handleLicenseButton(interaction) {
  if (!canUseLicensePanel(interaction)) {
    await interaction.reply({
      content: "You do not have permission to use this command.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  const [, action, userId] = interaction.customId.split(":");
  const targetEnabled = interaction.customId.split(":")[3] === "1";
  if (!userId) {
    await interaction.reply({
      content: "Missing user.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (action === "remove") {
    try {
      const { license, stats } = await loadLicensePanelData(userId);
      if (!license) throw Object.assign(new Error("No key found for this Discord user"), { statusCode: 404 });
      await interaction.update({
        components: [buildLicensePanelContainer(userId, license, true, stats)]
      });
    } catch (error) {
      console.error("License remove confirmation failed:", error.message);
      await interaction.reply({
        content: publicErrorMessage(error),
        flags: MessageFlags.Ephemeral
      });
    }
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    if (action === "copy-key") {
      const result = await getUserLicense({ discordUserId: userId });
      await interaction.editReply([
        "KEY",
        "```",
        result.key,
        "```"
      ].join("\n"));
      return;
    }

    if (action === "copy-loadstring") {
      const result = await getUserLicense({ discordUserId: userId });
      await interaction.editReply(formatLoaderCode(result.loadstring));
      return;
    }

    if (action === "toggle") {
      const result = await setUserKeyEnabled({
        discordUserId: userId,
        actor: `${interaction.user.tag} (${interaction.user.id})`,
        enabled: targetEnabled
      });
      const stats = await getUserStats({ discordUserId: userId });
      await interaction.message.edit({
        components: [buildLicensePanelContainer(userId, result, false, stats)]
      });
      await logAction(`license ${targetEnabled ? "enabled" : "disabled"}: <@${userId}> by <@${interaction.user.id}>`);
      await interaction.editReply(targetEnabled ? "License enabled" : "License disabled");
      return;
    }

    if (action === "remove-confirm") {
      await removeUserKey({
        discordUserId: userId,
        actor: `${interaction.user.tag} (${interaction.user.id})`
      });
      await logAction(`license removed: <@${userId}> by <@${interaction.user.id}>`);
      await interaction.message.edit({
        components: [buildLicensePanelContainer()]
      });
      await interaction.editReply("License removed");
      return;
    }

    if (action === "disable-license") {
      await disableUserLicense({
        discordUserId: userId,
        actor: `${interaction.user.tag} (${interaction.user.id})`
      });
      const removedRoles = await removeScriptRoleFromUser(interaction.guild, userId);
      await logAction(`license disabled: <@${userId}> by <@${interaction.user.id}> role removals ${removedRoles}`);
      await interaction.message.edit({
        components: [buildLicensePanelContainer()]
      });
      await interaction.editReply("License disabled");
      return;
    }

    if (action === "reset-hwid") {
      await forceResetUserHwid({
        discordUserId: userId,
        actor: `${interaction.user.tag} (${interaction.user.id})`
      });
      await logAction(`admin hwid reset: <@${userId}> by <@${interaction.user.id}>`);
      await interaction.editReply("HWID and cooldown reset");
      return;
    }

    if (action === "burn-reset") {
      await resetBurnerUser({
        discordUserId: userId,
        actor: `${interaction.user.tag} (${interaction.user.id})`
      });
      await logAction(`burner reset: <@${userId}> by <@${interaction.user.id}>`);
      await interaction.editReply("Burner reset");
      return;
    }

    if (action === "reset-user") {
      await resetDiscordUserData({
        discordUserId: userId,
        actor: `${interaction.user.tag} (${interaction.user.id})`
      });
      await logAction(`user reset: <@${userId}> by <@${interaction.user.id}>`);
      await interaction.message.edit({
        components: [buildLicensePanelContainer()]
      });
      await interaction.editReply("User reset");
      return;
    }

    await interaction.editReply("Unknown action.");
  } catch (error) {
    console.error("License panel action failed:", error.message);
    await interaction.editReply(publicErrorMessage(error));
  }
}

async function handleScriptExecuteButton(interaction) {
  if (!canUseScriptCommands(interaction)) {
    await interaction.reply({
      content: "You do not have permission to use this command.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  const scripts = await getSavedScripts();

  if (scripts.length === 0) {
    await interaction.reply({
      content: "No saved scripts.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (scripts.length > 1) {
    await interaction.reply({
      content: "Choose script",
      components: [buildScriptSelectRow(scripts, "script:choose-execute")],
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const result = await executeUserScript({
      user: interaction.user,
      scriptName: scripts[0].name
    });

    await interaction.editReply(formatLoaderCode(result.loadstring));
  } catch (error) {
    console.error("Script execute button failed:", error.message);
    await interaction.editReply(publicErrorMessage(error));
  }
}

async function handleScriptExecuteChoice(interaction) {
  await interaction.deferUpdate();

  try {
    const result = await executeUserScript({
      user: interaction.user,
      scriptName: interaction.values[0] || ""
    });

    await interaction.editReply({
      content: formatLoaderCode(result.loadstring),
      components: []
    });
  } catch (error) {
    console.error("Script execute choice failed:", error.message);
    await interaction.editReply({
      content: publicErrorMessage(error),
      components: []
    });
  }
}

async function handleScriptResetHwidButton(interaction) {
  if (!canUseScriptCommands(interaction)) {
    await interaction.reply({
      content: "You do not have permission to use this command.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    await resetUserHwidFor(interaction.user);
    await interaction.editReply("HWID reset");
  } catch (error) {
    console.error("Script reset HWID button failed:", error.message);
    await interaction.editReply(publicErrorMessage(error));
  }
}

async function handleScriptUrlButton(interaction) {
  if (!canManageScriptUrls(interaction)) {
    await interaction.reply({
      content: "You do not have permission to use this command.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  const [, action] = interaction.customId.split(":");

  if (action === "add") {
    const modal = new ModalBuilder()
      .setCustomId("script-url:add-modal")
      .setTitle("Add Script URL")
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("name")
            .setLabel("Script Name")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(64)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("url")
            .setLabel("Script URL")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(1000)
        )
      );

    await interaction.showModal(modal);
    return;
  }

  if (action === "remove") {
    try {
      const scripts = await getSavedScripts();
      if (scripts.length === 0) {
        await interaction.reply({
          content: "No saved scripts.",
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.reply({
        content: "Choose script",
        components: [buildScriptSelectRow(scripts, "script-url:remove-select")],
        flags: MessageFlags.Ephemeral
      });
    } catch (error) {
      console.error("Script URL remove panel failed:", error.message);
      await interaction.reply({
        content: publicErrorMessage(error),
        flags: MessageFlags.Ephemeral
      });
    }
    return;
  }

  if (action === "list") {
    try {
      const scripts = await getSavedScripts();
      await interaction.reply({
        content: formatSavedScriptList(scripts),
        flags: MessageFlags.Ephemeral
      });
    } catch (error) {
      console.error("Script URL list panel failed:", error.message);
      await interaction.reply({
        content: publicErrorMessage(error),
        flags: MessageFlags.Ephemeral
      });
    }
    return;
  }

  await interaction.reply({
    content: "Unknown action.",
    flags: MessageFlags.Ephemeral
  });
}

async function handleScriptUrlAddModal(interaction) {
  if (!canManageScriptUrls(interaction)) {
    await interaction.reply({
      content: "You do not have permission to use this command.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  const name = interaction.fields.getTextInputValue("name");
  const url = interaction.fields.getTextInputValue("url");
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const result = await addScriptUrl({ name, url });
    const notices = await notifyUsersOfScriptChange(result);
    await interaction.editReply([
      "Saved script URL.",
      `Name: ${result.data.name}`,
      result.data.changed ? `${notices.sent} users notified.` : "No change detected."
    ].join("\n"));
    await logAction(`script url added: ${result.data.name} by <@${interaction.user.id}>`);
  } catch (error) {
    console.error("Script URL add panel failed:", error.message);
    await interaction.editReply(publicErrorMessage(error));
  }
}

async function handleScriptUrlRemoveChoice(interaction) {
  if (!canManageScriptUrls(interaction)) {
    await interaction.reply({
      content: "You do not have permission to use this command.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  await interaction.deferUpdate();

  try {
    const result = await removeScriptUrl({ name: interaction.values[0] || "" });
    const notices = await notifyUsersOfScriptChange(result);
    await interaction.editReply({
      content: `Removed saved script URL: ${result.data.name}\n${notices.sent} users notified.`,
      components: []
    });
    await logAction(`script url removed: ${result.data.name} by <@${interaction.user.id}>`);
  } catch (error) {
    console.error("Script URL remove panel failed:", error.message);
    await interaction.editReply({
      content: publicErrorMessage(error),
      components: []
    });
  }
}

async function sendPurchaseReviewRequest(request) {
  const settings = await loadServerSettings();
  const channelId = settings?.admin_channel_id;
  if (!channelId) {
    throw new Error("Run /setup server first.");
  }
  const channel = await client.channels.fetch(channelId);
  if (
    !channel?.isTextBased?.() ||
    typeof channel.send !== "function" ||
    channel.guildId !== config.guildId
  ) {
    throw new Error("Log channel not available.");
  }

  await channel.send({
    content: `purchase check: <@${request.userId}> order ${request.orderId}`,
    components: [buildPurchaseReviewRow(request.id)]
  });
}

async function handlePurchaseButton(interaction) {
  const [, action, requestId] = interaction.customId.split(":");

  if (action === "buy") {
    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setLabel("Buy").setStyle(ButtonStyle.Link).setURL(config.purchaseBuyUrl))]
    });
    return;
  }

  if (action === "free-trial") {
    const url = new URL("/api/start", config.freeTrialUrl);
    url.searchParams.set("d", interaction.user.id);
    await interaction.reply({
      flags: MessageFlags.Ephemeral,
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setLabel("Free Trial").setStyle(ButtonStyle.Link).setURL(url.toString()))]
    });
    return;
  }

  if (action === "buy-missing") {
    await interaction.reply({
      content: "Buy link missing.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (action === "check") {
    const modal = new ModalBuilder()
      .setCustomId("purchase:check-modal")
      .setTitle("Check Purchase")
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("order_id")
            .setLabel("Mark delivered first, then enter order ID")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(80)
        )
      );

    await interaction.showModal(modal);
    return;
  }

  if (!["approve", "confirm", "cancel", "deny", "retry"].includes(action)) {
    await interaction.reply({
      content: "Unknown action.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (!isAllowed(interaction)) {
    await interaction.reply({
      content: "You do not have permission to use this command.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (action === "approve") {
    await interaction.update({ components: [buildPurchaseConfirmRow(requestId)] });
    return;
  }

  if (action === "cancel") {
    await interaction.update({ components: [buildPurchaseReviewRow(requestId)] });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const result = await reviewPurchaseRequest({
      requestId,
      action: action === "deny" ? "deny" : "approve",
      actor: `${interaction.user.tag} (${interaction.user.id})`
    });

    const request = result.data;

    if (action === "deny") {
      await interaction.message.edit({
        content: `purchase denied: <@${request.discord_user_id}>`,
        components: []
      });
      await logAction(`purchase denied: <@${request.discord_user_id}> by <@${interaction.user.id}>`);
      await interaction.editReply("Purchase denied");
      return;
    }

    try {
      await addPurchaseRoleToUser(interaction.guild, request.discord_user_id);
      await setPurchaseRoleResult({ requestId, granted: true });
    } catch (roleError) {
      console.error("Purchase role grant failed:", roleError.message);
      await setPurchaseRoleResult({ requestId, granted: false, error: roleError.message });
      await interaction.message.edit({
        content: `purchase approved: <@${request.discord_user_id}> role failed`,
        components: [buildPurchaseRetryRow(requestId)]
      });
      await logAction(`purchase role failed: <@${request.discord_user_id}> by <@${interaction.user.id}>`);
      await interaction.editReply("Role grant failed.");
      return;
    }

    await interaction.message.edit({
      content: `purchase approved: <@${request.discord_user_id}>`,
      components: []
    });
    await logAction(`purchase approved: <@${request.discord_user_id}> by <@${interaction.user.id}>`);
    client.users.fetch(request.discord_user_id)
      .then((user) => user.send("Purchase approved."))
      .catch(() => {});
    await interaction.editReply("Purchase approved");
  } catch (error) {
    console.error("Purchase review failed:", error.message);
    await interaction.editReply(publicErrorMessage(error));
  }
}

async function handlePurchaseCheckModal(interaction) {
  const orderId = interaction.fields.getTextInputValue("order_id");
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const lastSubmission = purchaseSubmissionTimes.get(interaction.user.id) || 0;
  if (Date.now() - lastSubmission < 30_000) {
    await interaction.editReply("Wait before trying again.");
    return;
  }
  purchaseSubmissionTimes.set(interaction.user.id, Date.now());

  let createdRequest;
  try {
    const result = await createPurchaseRequest({
      orderId,
      discordUserId: interaction.user.id,
      discordTag: interaction.user.tag
    });

    createdRequest = result.data;
    await sendPurchaseReviewRequest(createdRequest);
    await interaction.editReply("Purchase check sent.");
  } catch (error) {
    console.error("Purchase check failed:", error.message);
    if (createdRequest) {
      await reviewPurchaseRequest({
        requestId: createdRequest.id,
        action: "deny",
        actor: "discord-delivery-failed"
      }).catch(() => {});
    }
    await interaction.editReply(publicErrorMessage(error));
  }
}

client.once(Events.ClientReady, (readyClient) => {
  if (!config.ticketMonitoringEnabled) {
    console.log("Automatic ticket stats monitoring is off. Enable Message Content Intent in Discord and set TICKET_MONITORING_ENABLED=true to enable it.");
  }
  statusManager.start();
  readyClient.user.setPresence({
    activities: [{ name: "Ghost.lua access", type: ActivityType.Watching }],
    status: "online"
  });
  console.log(`Logged in as ${readyClient.user.tag}`);
  console.log("The bot is running. Keep this window open; closing it turns the bot off.");

  for (const guild of readyClient.guilds.cache.values()) {
    if (guild.id !== config.guildId) {
      guild.leave().catch((error) => {
        console.error(`Could not leave unauthorized server ${guild.id}:`, error.message);
      });
    }
  }

  readyClient.guilds.fetch(config.guildId)
    .then((guild) => {
      console.log(`Connected to Discord server: ${guild.name} (${guild.id})`);
      console.log("Try /script execute in that server.");
      refreshStoredGetAccessPanel().catch((error) => {
        console.error("Get-access panel refresh failed:", error.message);
      });
    })
    .catch(() => {
      console.log(`Bot is not in DISCORD_GUILD_ID=${config.guildId}, or it cannot access that server.`);
      console.log("Open BOT_INVITE_LINK.txt, invite the bot, then restart START_BOT.bat.");
    });
});

client.on(Events.MessageCreate, async (message) => {
  if (message.guildId !== config.guildId || !config.statsLogChannelIds.includes(message.channelId)) return;
  const parsed = parseCountableLog(message, countParserOptions());
  if (parsed?.eventType !== "ticket_opened") return;
  try {
    await ingestUserStatEvents({ events: [{
      messageId: message.id,
      discordUserId: parsed.discordUserId,
      eventType: parsed.eventType,
      sourceAuthorId: message.author.id,
      occurredAt: new Date(message.createdTimestamp).toISOString()
    }] });
    await message.reply({
      allowedMentions: { parse: [], repliedUser: false },
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
        .setCustomId(`ticket-stats:${parsed.discordUserId}`)
        .setLabel("View Stats").setStyle(ButtonStyle.Secondary))]
    });
  } catch (error) {
    console.error("Ticket stats button failed:", error.message);
  }
});

client.on(Events.GuildCreate, (guild) => {
  if (guild.id !== config.guildId) {
    guild.leave().catch((error) => {
      console.error(`Could not leave unauthorized server ${guild.id}:`, error.message);
    });
  }
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!isTrustedGuild(interaction)) {
    await rejectUntrustedGuild(interaction);
    return;
  }

  if (!await statusManager.allow(interaction)) return;
  if (interaction.isButton() && interaction.customId.startsWith("ticket-stats:")) {
    if (!canUseLicensePanel(interaction)) {
      await interaction.reply({ content: "You do not have permission to view stats.", flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2 });
    try {
      const userId = interaction.customId.split(":")[1];
      const { license, stats } = await loadLicensePanelData(userId);
      await interaction.editReply({ components: [buildLicensePanelContainer(userId, license, false, stats)] });
    } catch (error) {
      await interaction.editReply({ components: [new TextDisplayBuilder().setContent(publicErrorMessage(error))] });
    }
    return;
  }
  if (interaction.customId?.startsWith("status:")) {
    await statusManager.handle(interaction);
    return;
  }

  if (interaction.isModalSubmit() && interaction.customId === "script-url:add-modal") {
    await handleScriptUrlAddModal(interaction);
    return;
  }

  if (interaction.isModalSubmit() && interaction.customId === "purchase:check-modal") {
    await handlePurchaseCheckModal(interaction);
    return;
  }

  if (interaction.isButton() && interaction.customId === "burner:get-script") {
    await handleBurnerButton(interaction);
    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith("license:")) {
    await handleLicenseButton(interaction);
    return;
  }

  if (interaction.isButton() && interaction.customId === "script:execute") {
    await handleScriptExecuteButton(interaction);
    return;
  }

  if (interaction.isButton() && interaction.customId === "script:reset-hwid") {
    await handleScriptResetHwidButton(interaction);
    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith("script-url:")) {
    await handleScriptUrlButton(interaction);
    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith("purchase:")) {
    await handlePurchaseButton(interaction);
    return;
  }

  if (interaction.isStringSelectMenu() && interaction.customId === "burner:choose-script") {
    await handleBurnerScriptChoice(interaction);
    return;
  }

  if (interaction.isStringSelectMenu() && interaction.customId === "script:choose-execute") {
    await handleScriptExecuteChoice(interaction);
    return;
  }

  if (interaction.isStringSelectMenu() && interaction.customId === "script-url:remove-select") {
    await handleScriptUrlRemoveChoice(interaction);
    return;
  }

  if (interaction.isUserSelectMenu() && interaction.customId === "license:select-user") {
    await handleLicenseUserSelect(interaction);
    return;
  }

  if (interaction.isAutocomplete()) {
    await handleAutocomplete(interaction);
    return;
  }

  if (!interaction.isChatInputCommand()) return;
  if (!["script", "reset", "burn", "setup", "count", "stats"].includes(interaction.commandName)) return;

  const commandName = interaction.commandName;
  const subcommandName = interaction.options.getSubcommand(false);
  const subcommandGroupName = commandName === "script" ? interaction.options.getSubcommandGroup(false) : null;
  const scriptRoleCommand = (
    (commandName === "script" && subcommandName === "execute") ||
    (commandName === "reset" && subcommandName === "hwid")
  );
  const allowed = commandName === "stats"
    ? canUseLicensePanel(interaction)
    : scriptRoleCommand
      ? canUseScriptCommands(interaction)
      : isAllowed(interaction);

  if (!allowed) {
    await interaction.reply({
      content: "You do not have permission to use this command.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (commandName === "count") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      await countUserLogs(interaction);
    } catch (error) {
      console.error("Log count failed:", error.message);
      await interaction.editReply(publicErrorMessage(error));
    }
    return;
  }

  if (commandName === "stats") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2 });
    try {
      const user = interaction.options.getUser("user", true);
      const { license, stats } = await loadLicensePanelData(user.id);
      await interaction.editReply({
        components: [buildLicensePanelContainer(user.id, license, false, stats)]
      });
    } catch (error) {
      console.error("Stats command failed:", error.message);
      await interaction.editReply({
        components: [new TextDisplayBuilder().setContent(publicErrorMessage(error))]
      });
    }
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    if (interaction.commandName === "script") {
      const group = subcommandGroupName;
      const subcommand = subcommandName;

      if (subcommand === "execute") {
        const scriptName = interaction.options.getString("script", true);
        const result = await executeUserScript({
          user: interaction.user,
          scriptName
        });

        await interaction.editReply(formatLoaderCode(result.loadstring));
        return;
      }

      if (group !== "url") {
        await interaction.editReply("Unknown script command.");
        return;
      }

      if (subcommand === "list") {
        const scripts = await getSavedScripts();

        await interaction.editReply(formatSavedScriptList(scripts));
        return;
      }

      if (subcommand === "add") {
        const name = interaction.options.getString("name", true);
        const url = interaction.options.getString("url", true);
        const result = await addScriptUrl({ name, url });
        const notices = await notifyUsersOfScriptChange(result);

        await interaction.editReply([
          "Saved script URL.",
          `Name: ${result.data.name}`,
          result.data.changed ? `${notices.sent} users notified.` : "No change detected."
        ].join("\n"));
        await logAction(`script url added: ${result.data.name} by <@${interaction.user.id}>`);
        return;
      }

      if (subcommand === "remove") {
        const name = interaction.options.getString("name", true);
        const result = await removeScriptUrl({ name });
        const notices = await notifyUsersOfScriptChange(result);

        await interaction.editReply(`Removed saved script URL: ${result.data.name}\n${notices.sent} users notified.`);
        await logAction(`script url removed: ${result.data.name} by <@${interaction.user.id}>`);
        return;
      }

      await interaction.editReply("Unknown script URL command.");
      return;
    }

    if (interaction.commandName === "reset") {
      const subcommand = subcommandName;

      if (subcommand === "user") {
        const user = interaction.options.getUser("user", true);
        const result = await resetDiscordUserData({
          discordUserId: user.id,
          discordTag: user.tag,
          actor: `${interaction.user.tag} (${interaction.user.id})`
        });
        const resetCount = Number(result.data?.totalChanged ?? result.changed ?? 0);

        await interaction.editReply([
          `Reset stored Discord data for ${user.tag}.`,
          `Cleared records: ${resetCount}`,
          "They can receive a burn test key again."
        ].join("\n"));
        await logAction(`user reset: <@${user.id}> by <@${interaction.user.id}>`);
        return;
      }

      if (subcommand === "hwid") {
        await resetUserHwidFor(interaction.user);
        await interaction.editReply("HWID reset");
        return;
      }

      await interaction.editReply("Unknown reset command.");
      return;
    }

    if (interaction.commandName === "burn") {
      if (subcommandName !== "reset") {
        await interaction.editReply("Unknown burn command.");
        return;
      }

      const user = interaction.options.getUser("user", true);
      await resetBurnerUser({
        discordUserId: user.id,
        discordTag: user.tag,
        actor: `${interaction.user.tag} (${interaction.user.id})`
      });
      await interaction.editReply("Burner reset");
      await logAction(`burner reset: <@${user.id}> by <@${interaction.user.id}>`);
      return;
    }

    if (interaction.commandName === "setup") {
      const setupMode = subcommandName;

      if (setupMode === "server") {
        const accessChannel = interaction.options.getChannel("access", true);
        const adminChannel = interaction.options.getChannel("admin", true);
        const logChannel = interaction.options.getChannel("logs", true);
        await setupServerPanels(interaction, accessChannel, adminChannel, logChannel);
        await interaction.deleteReply();
        return;
      }

      const panelType = interaction.options.getString("type", true);
      const channel = interaction.channel;
      const permissionProblem = await getBotChannelPermissionProblem(interaction, channel);

      if (permissionProblem) {
        await interaction.editReply(permissionProblem);
        return;
      }

      let components;
      if (panelType === "licenses") {
        components = [buildLicensePanelContainer()];
      } else if (panelType === "script_url") {
        components = [buildScriptUrlPanelContainer()];
      } else if (panelType === "purchase") {
        components = [buildPurchasePanelContainer()];
      } else if (panelType === "status") {
        components = [await statusManager.panel()];
      } else {
        components = [buildScriptPanelContainer()];
      }

      try {
        await channel.send({
          flags: MessageFlags.IsComponentsV2,
          components
        });
      } catch (error) {
        if (error.code === 50001 || error.message === "Missing Access") {
          await interaction.editReply(`Discord blocked me from posting in ${channel}. Give the bot **View Channel** and **Send Messages** permission there, then run this again.`);
          return;
        }

        throw error;
      }

      await interaction.deleteReply();
      return;
    }

  } catch (error) {
    console.error("Command failed:", error.message);
    await interaction.editReply(publicErrorMessage(error));
  }
});

const server = http.createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true }));
    return;
  }

  response.writeHead(404, { "content-type": "text/plain" });
  response.end("Not found");
});

server.listen(config.port, () => {
  console.log(`Health check listening on port ${config.port}`);
});

try {
  await client.login(config.discordToken);
} catch (error) {
  console.error("Discord login failed:", error.message);
  if (/intent|4014/i.test(String(error.message))) {
    console.error("Enable Message Content Intent in Discord Developer Portal, or set TICKET_MONITORING_ENABLED=false in Northflank.");
  }
  client.destroy();
  server.close();
  process.exitCode = 1;
}
