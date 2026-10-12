import { randomUUID } from "node:crypto";
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, EmbedBuilder,
  MessageFlags, ModalBuilder, PermissionsBitField, StringSelectMenuBuilder,
  TextDisplayBuilder, TextInputBuilder, TextInputStyle
} from "discord.js";
import { config } from "./config.js";
import { getServiceStatus, saveServiceStatus, getServerSettings } from "./panel-api.js";
import { defaultStatusState, effectiveServices, SERVICES, STATUS_FLAG_BITS, serviceChanges, serviceDenial, serviceForInteraction } from "./service-policy.js";

const serviceKeys = Object.keys(SERVICES);
const maskOf = (flags) => Object.entries(STATUS_FLAG_BITS).reduce((mask, [key, bit]) => mask | (flags[key] ? bit : 0), 0);
const flagsOf = (mask) => Object.fromEntries(Object.entries(STATUS_FLAG_BITS).map(([key, bit]) => [key, Boolean(mask & bit)]));
const safeName = (name) => name.replace(/([*_~`|>])/g, "\\$1").replace(/@/g, "@\u200b");

export function buildStatusPanel(record, selectedId = record.data.active.id, draftFlags) {
  const selected = record.data.presets.find((preset) => preset.id === selectedId) || record.data.presets[0];
  const services = draftFlags || selected.services;
  const suffix = `${record.version}:${selected.id}:${maskOf(services)}`;
  const button = (action, label, style = ButtonStyle.Secondary) => new ButtonBuilder()
    .setCustomId(`status:${action}:${suffix}`).setLabel(label).setStyle(style);
  return new ContainerBuilder().setAccentColor(0x55c7f3)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**Status**\nActive: ${safeName(record.data.active.name)}`))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      button("add", "Add Status"), button("remove", "Remove Status", ButtonStyle.Danger)
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`status:select:${suffix}`).setPlaceholder("Choose status")
        .addOptions(record.data.presets.map((preset) => ({ label: preset.name, value: preset.id, default: preset.id === selected.id })))
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId(`status:services:${suffix}`).setPlaceholder("Enabled services")
        .setMinValues(0).setMaxValues(serviceKeys.length)
        .addOptions(serviceKeys.map((key) => ({ label: SERVICES[key], value: key, default: services[key] })))
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      button("save", "Save Status"), button("apply", "Update Status", ButtonStyle.Primary)
    ));
}

export function createStatusManager({ client, isAdmin, hasAnyRole, logAction }) {
  let cached;
  let loadedAt = 0;
  let loading;
  let syncing;
  let timer;

  async function load(force = false) {
    if (!force && cached && Date.now() - loadedAt < 5000) return cached;
    if (!loading) {
      loading = getServiceStatus().then((result) => {
        if (!cached || result.version >= cached.version) {
          cached = { version: result.version, data: result.data || defaultStatusState() };
        }
        loadedAt = Date.now();
        return cached;
      }).finally(() => { loading = null; });
    }
    return loading;
  }

  async function reject(interaction, message) {
    if (interaction.isAutocomplete()) await interaction.respond([]);
    else await interaction.reply({ content: message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    return false;
  }

  async function allow(interaction) {
    if (isAdmin(interaction)) return true;
    let record;
    let deadline;
    try {
      record = await Promise.race([
        load(), new Promise((_, fail) => { deadline = setTimeout(() => fail(new Error("Status timeout")), 1500); })
      ]);
    } catch {
      return reject(interaction, "Services are temporarily unavailable. Please try again shortly.");
    } finally {
      clearTimeout(deadline);
    }
    const service = serviceForInteraction(interaction);
    const denial = serviceDenial(record.data.active, service, { admin: false });
    if (denial) return reject(interaction, denial);
    if (["script", "hwid"].includes(service) && !hasAnyRole(interaction, config.scriptCommandRoleIds)) {
      return reject(interaction, "You do not have permission to use this command.");
    }
    return true;
  }

  async function channelForStatus() {
    const channel = await client.channels.fetch(config.statusChannelId);
    if (channel?.guildId !== config.guildId || !channel.isTextBased?.() || !channel.send) {
      throw new Error("The status channel must be a text channel in this server.");
    }
    const member = channel.guild.members.me || await channel.guild.members.fetchMe();
    for (const permission of ["ViewChannel", "SendMessages", "EmbedLinks", "ReadMessageHistory", "ManageChannels"]) {
      if (!channel.permissionsFor(member)?.has(PermissionsBitField.Flags[permission])) {
        throw new Error(`Give the bot ${permission} permission in the status channel.`);
      }
    }
    return channel;
  }

  async function syncChannel() {
    if (syncing) {
      await syncing;
      return syncChannel();
    }
    syncing = (async () => {
      const record = await load(true);
      if (!record.data.changedAt) return;
      const channel = await channelForStatus();
      const { active, changedAt } = record.data;
      const changes = record.data.changes.filter(({ key }) => serviceKeys.includes(key));
      const marker = `ghost-service-status:${changedAt}`;
      const messages = await channel.messages.fetch({ limit: 100 });
      const ownNotices = [...messages.values()].filter((message) => message.author.id === client.user.id &&
        message.embeds.some((embed) => embed.footer?.text?.startsWith("ghost-service-status:")));
      for (const notice of ownNotices) {
        const embeds = notice.embeds.map((embed) => embed.toJSON ? embed.toJSON() : { ...embed });
        const original = JSON.stringify(embeds);
        const visibleLines = (text) => text.split("\n").filter((line) =>
          !/Moderator tools|Bot interactions|Verified user access|Private user access/.test(line)).join("\n");
        for (const embed of embeds) {
          const serviceField = embed.fields?.find((field) => field.name === "Services");
          const timestamp = embed.description?.match(/<t:\d+:F>/)?.[0] || "";
          const services = visibleLines(serviceField?.value || embed.description || "").split("\n")
            .filter((line) => /Get script|Script|Free trial|Purchases|HWID reset/.test(line));
          embed.description = [...new Set(services), ...(timestamp ? ["", timestamp] : [])].join("\n") || "Status updated.";
          embed.fields = embed.fields?.filter((field) => field.name !== "Services");
        }
        if (JSON.stringify(embeds) !== original) await notice.edit({ embeds });
      }
      if (!ownNotices.some((message) => message.embeds.some((embed) => embed.footer?.text === marker))) {
        const effective = effectiveServices(active.services);
        const serviceList = serviceKeys.map((key) => {
          const changed = changes.some((change) => change.key === key);
          const line = `${effective[key] ? "🟢" : "🔴"} ${SERVICES[key]}: ${effective[key] ? "ON" : "OFF"}`;
          return changed ? `**${line}**` : line;
        }).join("\n");
        const embed = new EmbedBuilder().setTitle(active.name)
          .setColor(active.services.interactions ? 0x55c7f3 : 0xed4245)
          .setDescription(`${serviceList}\n\n<t:${Math.floor(changedAt / 1000)}:F>`)
          .setTimestamp(changedAt).setFooter({ text: marker });
        ownNotices.unshift(await channel.send({ embeds: [embed], allowedMentions: { parse: [] } }));
      }
      ownNotices.sort((a, b) => b.createdTimestamp - a.createdTimestamp);
      for (const old of ownNotices.slice(10)) await old.delete();
      // Discord can queue channel renames. Access restrictions are already saved and enforced.
      const renameMarker = `ghost-service-status:${changedAt}`;
      if (channel.topic?.includes(renameMarker)) return;
      await channel.setName(active.name, "Ghost service status updated");
      if (typeof channel.setTopic === "function") {
        const topic = (channel.topic || "").replace(/\s*ghost-service-status:\d+/g, "").trim();
        await channel.setTopic(`${topic.slice(0, 940)}\n${renameMarker}`.trim());
      }
    })().finally(() => { syncing = null; });
    return syncing;
  }

  function scheduleSync() {
    syncChannel().catch((error) => {
      console.error("Status channel sync failed:", error.message);
    });
  }

  async function refreshPanels(channel, record) {
    const messages = await channel.messages.fetch({ limit: 100 });
    for (const message of messages.values()) {
      if (message.author.id !== client.user.id) continue;
      const hasStatusControls = message.components.some((component) => {
        const data = component.toJSON();
        return data.components?.some((row) => row.components?.some((item) => item.custom_id?.startsWith("status:")));
      });
      if (hasStatusControls) await message.edit({ components: [buildStatusPanel(record)], allowedMentions: { parse: [] } });
    }
  }

  async function handle(interaction) {
    if (!isAdmin(interaction)) {
      await reject(interaction, "Only admins can manage service statuses.");
      return;
    }
    const [, action, versionText, selectedId, maskText] = interaction.customId.split(":");
    const version = Number(versionText);
    const mask = Number(maskText);
    if (!Number.isSafeInteger(version) || !Number.isInteger(mask) || mask < 0 || mask > 255) {
      await reject(interaction, "Reopen the status panel.");
      return;
    }
    if (action === "add" && interaction.isButton()) {
      const modal = new ModalBuilder().setCustomId(`status:create:${version}:${selectedId}:${mask}`).setTitle("Add Status")
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
          .setCustomId("name").setLabel("Status name").setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true)));
      await interaction.showModal(modal);
      return;
    }
    const updatesPanel = !interaction.isModalSubmit() || interaction.isFromMessage?.();
    if (updatesPanel) await interaction.deferUpdate();
    else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    let record;
    try {
      record = await load(true);
      let selected = record.data.presets.find((preset) => preset.id === selectedId);
      let flags = flagsOf(mask);
      if (action === "select") {
        selected = record.data.presets.find((preset) => preset.id === interaction.values[0]);
        if (!selected) throw new Error("That status was removed. Select another status.");
        flags = selected.services;
      } else {
        if (record.version !== version) throw new Error("Status settings changed. Select the status again.");
        if (!selected) throw new Error("That status was removed. Select another status.");
        if (action === "services") {
          if (interaction.values.some((key) => !serviceKeys.includes(key))) throw new Error("Invalid service selection.");
          flags = { ...flags, ...Object.fromEntries(serviceKeys.map((key) => [key, interaction.values.includes(key)])) };
        } else {
          const state = structuredClone(record.data);
          let changedName = selected.name;
          if (action === "create") {
            if (state.presets.length >= 25) throw new Error("You can save up to 25 statuses.");
            const name = interaction.fields.getTextInputValue("name").trim();
            if (!name || /[\r\n\u0000-\u001f]/.test(name)) throw new Error("Enter a valid status name.");
            if (state.presets.some((preset) => preset.name.toLowerCase() === name.toLowerCase())) throw new Error("That status name already exists.");
            selected = { id: randomUUID(), name, services: flags };
            changedName = name;
            state.presets.push(selected);
          } else if (action === "remove") {
            if (state.active.id === selected.id) throw new Error("Switch to another status before removing the active one.");
            state.presets = state.presets.filter((preset) => preset.id !== selected.id);
            selected = state.presets.find((preset) => preset.id === state.active.id);
            flags = selected.services;
          } else if (action === "save" || action === "apply") {
            selected = { ...selected, services: flags };
            state.presets = state.presets.map((preset) => preset.id === selected.id ? selected : preset);
            if (action === "apply") {
              await channelForStatus();
              const changes = serviceChanges(state.active.services, flags);
              if (changes.length || Object.keys(STATUS_FLAG_BITS).some((key) => state.active.services[key] !== flags[key]) || state.active.name !== selected.name || !state.changedAt) {
                state.changedAt = Math.max(Date.now(), state.changedAt + 1);
                state.changes = changes;
                state.active = structuredClone(selected);
              }
            }
          } else {
            throw new Error("Unknown status action.");
          }
          record = await saveServiceStatus({ version: record.version, state });
          cached = record;
          loadedAt = Date.now();
          await logAction(`status ${action}: ${safeName(changedName)} by <@${interaction.user.id}>`);
          await refreshPanels(interaction.channel, record).catch((error) => console.error("Status panel refresh failed:", error.message));
          if (action === "apply") await syncChannel();
        }
      }
      const payload = { components: [buildStatusPanel(record, selected.id, flags)], allowedMentions: { parse: [] } };
      if (!updatesPanel) payload.flags = MessageFlags.IsComponentsV2;
      await interaction.editReply(payload);
    } catch (error) {
      console.error("Status action failed:", error.message);
      const message = error.statusCode >= 500 ? "Status could not be saved. Try again." : error.message;
      if (updatesPanel) {
        if (record) {
          await interaction.editReply({ components: [buildStatusPanel(record)], allowedMentions: { parse: [] } });
        }
        await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      } else {
        await interaction.editReply({ flags: MessageFlags.IsComponentsV2, components: [new TextDisplayBuilder().setContent(message),
          ...(record ? [buildStatusPanel(record)] : [])], allowedMentions: { parse: [] } });
      }
    }
  }

  return {
    allow, handle, syncChannel,
    async panel() { return buildStatusPanel(await load(true)); },
    start() {
      load(true).then(async (record) => {
        scheduleSync();
        const settings = await getServerSettings({ guildId: config.guildId });
        for (const channelId of new Set([settings.data?.admin_channel_id, config.statusChannelId].filter(Boolean))) {
          const channel = await client.channels.fetch(channelId);
          if (channel?.guildId === config.guildId) await refreshPanels(channel, record);
        }
      }).catch((error) => console.error("Status load or panel refresh failed:", error.message));
      timer = setInterval(scheduleSync, 60000);
      timer.unref();
    },
    stop() { clearInterval(timer); }
  };
}
