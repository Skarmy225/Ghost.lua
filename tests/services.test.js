import test from "node:test";
import assert from "node:assert/strict";
import { defaultStatusState, SERVICES, serviceDenial, serviceForInteraction, serviceChanges } from "../src/service-policy.js";
import { playerLoaderCode } from "../src/loader-code.js";

const state = defaultStatusState();
const [online, offline, privateStatus] = state.presets;
const verified = { verified: true };
const privateUser = { privateUser: true, verified: true };

test("offline blocks every service and every non-admin role combination", () => {
  for (const service of Object.keys(SERVICES).filter((key) => key !== "externalScript")) {
    for (const roles of [verified, privateUser, { staff: true }, { ...privateUser, staff: true }, {}]) {
      assert.match(serviceDenial(offline, service, roles), /OFFLINE/);
      assert.equal(serviceDenial(offline, service, { ...roles, admin: true }), "");
    }
  }
});

test("private status independently enables only script and HWID", () => {
  for (const service of ["script", "hwid"]) {
    assert.equal(serviceDenial(privateStatus, service, privateUser), "");
    assert.equal(serviceDenial(privateStatus, service, verified), "");
  }
  for (const service of ["freeTrial", "purchases"]) {
    assert.notEqual(serviceDenial(privateStatus, service, privateUser), "");
  }
});

test("verified membership is not a service gate, including legacy saved flags", () => {
  const legacy = { ...online, services: { ...online.services, verifiedAccess: false } };
  for (const roles of [{}, verified, { staff: true }]) {
    assert.equal(serviceDenial(legacy, "freeTrial", roles), "");
    assert.equal(serviceDenial(legacy, "purchases", roles), "");
  }
  assert.equal("verifiedAccess" in online.services, false);
  assert.deepEqual(Object.keys(SERVICES), ["script", "externalScript", "freeTrial", "purchases", "hwid"]);
  assert.equal("privateAccess" in online.services, false);
});

test("online preserves customer and staff service access; each switch is enforced", () => {
  for (const service of ["freeTrial", "purchases"]) assert.equal(serviceDenial(online, service, verified), "");
  for (const service of ["script", "hwid"]) assert.equal(serviceDenial(online, service, privateUser), "");
  for (const service of ["script", "hwid", "freeTrial", "purchases"]) {
    const custom = structuredClone(online);
    custom.services[service] = false;
    assert.notEqual(serviceDenial(custom, service, privateUser), "");
  }
});

test("old selectors, modal submissions, slash commands and buttons use the same gates", () => {
  const cases = {
    "burner:get-script": "freeTrial", "burner:choose-script": "freeTrial", "purchase:free-trial": "freeTrial",
    "purchase:buy": "purchases", "purchase:check": "purchases", "purchase:check-modal": "purchases",
    "script:execute": "script", "script:choose-execute": "script", "script:reset-hwid": "hwid",
    "license:reset-hwid:123": "staffTools", "script-url:add-modal": "staffTools", "status:apply": "staffTools"
  };
  for (const [customId, expected] of Object.entries(cases)) assert.equal(serviceForInteraction({ customId }), expected);
  assert.equal(serviceForInteraction({ commandName: "script", options: { getSubcommand: () => "execute" } }), "script");
  assert.equal(serviceForInteraction({ commandName: "reset", options: { getSubcommand: () => "hwid" } }), "hwid");
});

test("status draft changes do not modify active services until applied", () => {
  const draft = defaultStatusState();
  draft.presets[0].services.script = false;
  assert.equal(draft.active.services.script, true);
  assert.deepEqual(serviceChanges(online.services, draft.presets[0].services), [{ key: "script", enabled: false }]);
});

test("external script status is display-only and independent from bot interactions", () => {
  const state = defaultStatusState().presets.find((preset) => preset.id === "offline");
  state.services.externalScript = true;
  assert.equal(serviceDenial(state, "externalScript", { admin: false }), "");
  assert.deepEqual(serviceChanges({ ...state.services, externalScript: false }, state.services), [
    { key: "externalScript", enabled: true }
  ]);
});

test("every player loadstring uses the requested loader and preserves the actual key", () => {
  const key = "KEY-5MRR3-X6D6H-KJ58T-G432M-M6YLA";
  const expected = `script_key="${key}"; loadstring(game:HttpGet("https://web-eight-mu-4k76n8qoag.vercel.app/api/loader", true))()`;
  assert.equal(playerLoaderCode(`script_key="${key}"; loadstring(game:HttpGet("https://github.com/old/source"))()`), expected);
  assert.equal(playerLoaderCode(expected), expected);
  assert.throws(() => playerLoaderCode("no key here"));
});

test("status panel fits Discord component limits and serializes empty/full service selections", async () => {
  Object.assign(process.env, { DISCORD_TOKEN: "test", DISCORD_CLIENT_ID: "123", DISCORD_GUILD_ID: "123", PANEL_API_BASE_URL: "https://example.test", PANEL_API_TOKEN: "test" });
  const { buildStatusPanel } = await import("../src/status-panel.js");
  for (const preset of state.presets) {
    const panel = buildStatusPanel({ version: 0, data: state }, preset.id).toJSON();
    assert.equal(panel.type, 17);
    const rows = panel.components.filter((part) => part.type === 1);
    for (const row of rows) {
      const selects = row.components.filter((part) => part.type === 3);
      assert.ok(selects.length ? row.components.length === 1 : row.components.length <= 5);
      for (const part of row.components) assert.ok(part.custom_id.length <= 100);
    }
    assert.equal(rows[2].components[0].options.filter((option) => option.default).length,
      Object.keys(SERVICES).filter((key) => preset.services[key]).length);
    assert.deepEqual(rows[2].components[0].options.map((option) => option.value), Object.keys(SERVICES));
  }
});

test("status editing persists drafts, rejects stale saves, applies gates, and cleans only older bot notices", async () => {
  const { createStatusManager } = await import("../src/status-panel.js");
  const { MessageFlags } = await import("discord.js");
  let saved = { version: 0, data: null };
  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    if (url.endsWith("service-status-save")) {
      const body = JSON.parse(options.body);
      if (body.version !== saved.version) return new Response(JSON.stringify({ error: "conflict" }), { status: 409 });
      saved = { version: saved.version + 1, data: structuredClone(body.state) };
    }
    return new Response(JSON.stringify({ success: true, ...saved }));
  };
  const messages = new Map();
  let deleted = 0;
  let renamed = 0;
  let topicEdits = 0;
  for (let i = 0; i < 12; i++) messages.set(String(i), {
    author: { id: "bot" }, createdTimestamp: i, embeds: [{ footer: { text: `ghost-service-status:${i}` } }], components: [],
    async delete() { deleted++; messages.delete(String(i)); },
    async edit(payload) { this.embeds = payload.embeds; }
  });
  messages.set("other", { author: { id: "person" }, createdTimestamp: 0, embeds: [], components: [], delete() { throw new Error("Must not delete user messages"); } });
  const channel = {
    guildId: "123", guild: { members: { me: {} } }, topic: "Original topic", isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }), messages: { fetch: async () => messages },
    async send(payload) {
      const message = { author: { id: "bot" }, createdTimestamp: Date.now(), embeds: payload.embeds.map((embed) => embed.toJSON()), components: [] };
      messages.set("new", message); return message;
    },
    async setName(name) { renamed++; this.name = name; }, async setTopic(topic) { topicEdits++; this.topic = topic; }
  };
  const client = { user: { id: "bot" }, channels: { fetch: async () => channel } };
  const logs = [];
  const manager = createStatusManager({ client, isAdmin: (i) => i.admin, hasAnyRole: (i, ids) => ids.some((id) => i.roles?.includes(id)), logAction: async (message) => logs.push(message) });
  const interaction = (customId, values = [], admin = true) => ({
    customId, values, admin, channel, user: { id: "actor" },
    isButton: () => !["select", "services", "create"].includes(customId.split(":")[1]),
    isModalSubmit: () => customId.startsWith("status:create"), isFromMessage: () => true, isAutocomplete: () => false,
    fields: { getTextInputValue: () => "Maintenance" },
    async deferUpdate() { this.usedDeferUpdate = true; },
    async deferReply(options) { this.usedDeferReply = true; assert.equal(options.flags, MessageFlags.Ephemeral); },
    async reply(payload) { this.response = payload; },
    async editReply(payload) { this.response = payload; return payload; },
    async followUp(payload) { this.followUpResponse = payload; },
    async showModal(modal) { this.modal = modal.toJSON(); }
  });
  try {
    const denied = interaction("status:apply:0:offline:0", [], false);
    await manager.handle(denied);
    assert.match(denied.response.content, /Only admins/);
    assert.equal(saved.version, 0);
    const selection = interaction("status:services:0:online:255", ["script", "hwid"]);
    await manager.handle(selection);
    assert.equal(selection.usedDeferUpdate, true);
    assert.equal(selection.usedDeferReply, undefined);
    assert.equal(saved.version, 0, "Changing a selector must not apply access restrictions");
    assert.match(selection.response.components[0].toJSON().components[1].components[0].custom_id, /:195$/,
      "Visible switches must preserve hidden offline and moderator flags and remove old access bits");
    const unpaid = interaction("script:choose-execute", [], false);
    unpaid.roles = [];
    assert.equal(await manager.allow(unpaid), false);
    assert.match(unpaid.response.content, /permission/);
    assert.equal(await manager.allow(interaction("burner:get-script", [], false)), true);
    const add = interaction("status:add:0:online:75");
    await manager.handle(add);
    assert.equal(add.modal.custom_id, "status:create:0:online:75");
    await manager.handle(interaction("status:create:0:online:75"));
    assert.equal(saved.data.presets.length, 4);
    assert.equal(saved.data.active.id, "online");
    const stale = interaction("status:apply:0:offline:0");
    await manager.handle(stale);
    assert.equal(saved.version, 1);
    assert.match(stale.followUpResponse.content, /changed/);
    assert.equal(stale.followUpResponse.flags, MessageFlags.Ephemeral);
    await manager.handle(interaction("status:apply:1:offline:0"));
    assert.equal(saved.data.active.id, "offline");
    assert.equal(channel.name, offline.name, "Update Status must finish the channel sync before responding");
    assert.equal(renamed, 1);
    assert.equal(channel.topic, "Original topic");
    assert.equal(topicEdits, 0, "Status sync must not consume Discord's channel-edit limit on topic markers");
    await manager.syncChannel();
    assert.equal(renamed, 1, "An unchanged status name must not be sent to Discord again");
    assert.equal(deleted, 3);
    assert.ok(messages.has("other"));
    assert.equal(messages.get("new").embeds[0].fields, undefined);
    assert.equal((messages.get("new").embeds[0].description.match(/Get script/g) || []).length, 1);
    const member = interaction("burner:get-script", [], false);
    member.roles = ["1524158831540572441"];
    assert.equal(await manager.allow(member), false);
    assert.match(member.response.content, /OFFLINE/);
    const admin = interaction("burner:get-script");
    assert.equal(await manager.allow(admin), true);
    const removeActive = interaction("status:remove:2:offline:0");
    await manager.handle(removeActive);
    assert.equal(saved.version, 2);
    assert.match(removeActive.followUpResponse.content, /Switch to another/);
    assert.equal(logs.length, 2);
  } finally {
    manager.stop();
    global.fetch = originalFetch;
  }
});
