import test, { after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
const dir = await mkdtemp(join(tmpdir(), 'lithium-support-flow-'));
Object.assign(process.env, { DISCORD_TOKEN: 'test-token-not-a-real-credential', DISCORD_APP_ID: '111111111111111111', DISCORD_GUILD_ID: '222222222222222222', CONFIG_MASTER_KEY: randomBytes(32).toString('base64'), DATA_DIR: dir });
const { config } = await import('../src/config.js');
const { store, initSettings, reserveAiCall } = await import('../src/settings.js');
const { signTicket } = await import('../src/security.js');
const { textsOf } = await import('../src/ui.js');
const tickets = await import('../src/tickets.js');
await initSettings();
const owner = '333333333333333333', stranger = '444444444444444444', channel = '555555555555555555';
const staff = '666666666666666666', category = '777777777777777777', logs = '888888888888888888';
const uuid = '12345678-1234-1234-1234-123456789abc';
const ticketId = '0123456789abcdef', nonce = 'fedcba9876543210', confirmationMessage = 'confirmation-message';
const originalFetch = globalThis.fetch;
let fetched, posted, patched, old;
beforeEach(async () => {
  old = { ...config };
  Object.assign(config, { supabaseServiceKey: 'backend-test-secret-not-real', supabaseKey: '', aiEnabled: false, ticketUserMaxOpen: 3, aiUserDailyLimit: 30, aiDailyLimit: 100, aiMaxReplies: 20, staffRole: staff, ticketCategory: category, logChannel: logs });
  store.data.tickets = {}; store.data.usage = {}; store.data.userUsage = {}; store.data.ticketCooldowns = {};
  fetched = []; posted = []; patched = [];
  globalThis.fetch = async (url, init) => {
    fetched.push({ url: String(url), ...init });
    const data = String(url).includes('find_user_by_discord_id') ? [{ user_id: uuid, discord_id: JSON.parse(init.body).p_discord }] :
      String(url).includes('reset_hwid_for') ? [{ ok: true, reason: null, next_reset_at: null }] : [];
    return new Response(JSON.stringify(data));
  };
  const rest = {
    get: async route => {
      if (route === `/channels/${channel}`) return { id: channel, guild_id: config.guildId, topic: `lithium-ticket:${owner}:${signTicket(store.key, config.guildId, channel, owner)}` };
      throw new Error('Unexpected mocked Discord read');
    },
    post: async (route, options) => { posted.push({ route, ...options }); return { id: 'response-message' }; },
    patch: async (route, options) => { patched.push({ route, ...options }); return { id: 'response-message' }; },
  };
  tickets.initTickets(rest); tickets.setBotUser(config.appId);
  await store.save();
});
afterEach(async () => { globalThis.fetch = originalFetch; Object.assign(config, old); await store.save(); });
after(async () => { await tickets.stopTickets(); await store.close(); await rm(dir, { recursive: true, force: true }); });
function putConfirmation(expires = Date.now() + 300000) {
  store.data.tickets[channel] = { owner, ticketId, headerId: 'original-header', hwidConfirmation: { nonce, message: confirmationMessage, expires } };
}
function click(overrides = {}) {
  return { type: 3, id: 'interaction', token: 'fake-token', guild_id: config.guildId, channel_id: channel, member: { user: { id: owner } }, message: { id: confirmationMessage }, data: { custom_id: `support:hwid:${ticketId}:${nonce}` }, ...overrides };
}
const resetCalls = () => fetched.filter(request => request.url.includes('/reset_hwid_for'));

test('real HWID handler binds owner, signed ticket/channel, nonce, message and expiry before any reset', async () => {
  putConfirmation();
  for (const forged of [
    click({ member: { user: { id: stranger }, permissions: '8' } }),
    click({ data: { custom_id: `support:hwid:${ticketId}:forged` } }),
    click({ data: { custom_id: `support:hwid:another-ticket:${nonce}` } }),
    click({ message: { id: 'different-message' } }),
    click({ guild_id: '999999999999999999' }),
  ]) await tickets.onInteraction(forged);
  assert.equal(resetCalls().length, 0); assert.ok(store.data.tickets[channel].hwidConfirmation);
  putConfirmation(Date.now() - 1); await tickets.onInteraction(click()); assert.equal(resetCalls().length, 0);
  putConfirmation(); store.data.tickets[channel].closing = true; await tickets.onInteraction(click()); assert.equal(resetCalls().length, 0);
  putConfirmation();
  // Correct owner and nonce in a channel with an invalid authenticated topic still cannot reset.
  tickets.initTickets({ get: async () => ({ id: channel, guild_id: config.guildId, topic: 'forged' }), post: async () => ({}), patch: async () => ({}) });
  await tickets.onInteraction(click()); assert.equal(resetCalls().length, 0);
});

test('HWID confirmation is consumed once across duplicate/replayed clicks and success removes reset controls', async () => {
  putConfirmation(); await store.save();
  await Promise.all([tickets.onInteraction(click()), tickets.onInteraction(click({ id: 'duplicate' }))]);
  assert.equal(resetCalls().length, 1);
  assert.deepEqual(JSON.parse(resetCalls()[0].body), { p_user: uuid });
  assert.equal(store.data.tickets[channel].hwidConfirmation, undefined);
  await tickets.onInteraction(click({ id: 'replay' })); assert.equal(resetCalls().length, 1);
  assert.ok(patched.every(edit => edit.route === `/channels/${channel}/messages/${confirmationMessage}`));
  const last = patched.at(-1).body;
  assert.match(textsOf(last.components).join(' '), /PC link was reset/);
  assert.ok(!JSON.stringify(last.components).includes('custom_id'));
  assert.deepEqual(last.allowed_mentions, { parse: [] });
  assert.ok(fetched.some(request => request.url.endsWith('/support_ai_log')));
});

test('HWID cooldown/error replies preserve verified backend result without exposing UUID or RPC data', async () => {
  putConfirmation();
  globalThis.fetch = async (url, init) => {
    fetched.push({ url: String(url), ...init });
    return new Response(JSON.stringify(String(url).includes('find_user_by_discord_id') ? [{ user_id: uuid, discord_id: owner }] : String(url).includes('reset_hwid_for') ? [{ ok: false, reason: 'COOLDOWN', next_reset_at: '2099-01-01T00:00:00Z' }] : []));
  };
  await tickets.onInteraction(click());
  const body = JSON.stringify(patched.at(-1).body);
  assert.match(body, /not available yet/); assert.match(body, /2099-01-01/); assert.ok(!body.includes(uuid)); assert.ok(!body.includes('reset_hwid_for'));
});

test('per-user thirty-reply quota spans tickets and survives encrypted state while other owners remain eligible', async () => {
  config.supabaseServiceKey = '';
  const first = { owner, ticketId: 'ticket-one', aiCalls: 0 }, second = { owner, ticketId: 'ticket-two', aiCalls: 0 }, other = { owner: stranger, ticketId: 'ticket-other', aiCalls: 0 };
  store.data.tickets = { first, second, other };
  const reservations = [];
  for (let i = 0; i < 15; i++) reservations.push(await reserveAiCall(first), await reserveAiCall(second));
  assert.equal(reservations.filter(Boolean).length, 30);
  assert.equal(await reserveAiCall(first), false); assert.equal(await reserveAiCall(second), false);
  assert.equal(await reserveAiCall(other), true);
  // Verify a fresh independent decrypt sees persisted quota, without taking a second writer lock.
  const { createDecipheriv } = await import('node:crypto');
  const record = JSON.parse(await readFile(join(dir, 'state.enc.json'), 'utf8'));
  const decipher = createDecipheriv('aes-256-gcm', store.key, Buffer.from(record.iv, 'base64'));
  decipher.setAAD(Buffer.from(store.scope)); decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
  const persisted = JSON.parse(Buffer.concat([decipher.update(Buffer.from(record.data, 'base64')), decipher.final()]).toString('utf8'));
  assert.equal(persisted.userUsage[new Date().toISOString().slice(0, 10)][owner], 30);
  assert.equal(persisted.tickets.first.aiCalls, 15); assert.equal(persisted.tickets.second.aiCalls, 15);
  assert.equal(fetched.length, 0);
});

test('real ticket creation permits three open tickets and blocks a fourth including direct modal submission', async () => {
  config.supabaseServiceKey = ''; config.aiEnabled = false;
  let created = 0; const channelMap = new Map();
  tickets.initTickets({
    get: async route => route === `/guilds/${config.guildId}/roles` ? [{ id: staff }] : route === `/channels/${category}` ? { id: category, guild_id: config.guildId, type: 4 } : channelMap.get(route.split('/')[2]) ?? { guild_id: config.guildId },
    post: async (route, options) => {
      posted.push({ route, ...options });
      if (route === `/guilds/${config.guildId}/channels`) { created++; const id = String(900000000000000000n + BigInt(created)); const result = { id, guild_id: config.guildId, ...options.body }; channelMap.set(id, result); return result; }
      return { id: 'created-header' };
    },
    patch: async (route, options) => { patched.push({ route, ...options }); const id = route.split('/')[2]; const result = { ...channelMap.get(id), ...options.body }; channelMap.set(id, result); return result; },
  });
  const form = { type: 5, id: 'interaction', token: 'fake', guild_id: config.guildId, channel_id: 'panel', member: { user: { id: owner, username: 'Customer' } }, data: { custom_id: 'support:form', components: [{ component: { custom_id: 'kind', values: ['app'] } }] } };
  for (let i = 0; i < 3; i++) { store.data.ticketCooldowns = {}; await tickets.onInteraction({ ...form, id: `open-${i}` }); }
  assert.equal(created, 3); assert.equal(Object.values(store.data.tickets).filter(ticket => ticket.owner === owner).length, 3);
  store.data.ticketCooldowns = {};
  await tickets.onInteraction({ ...form, id: 'fourth-direct-modal' }); assert.equal(created, 3);
  assert.match(textsOf(patched.at(-1).body.components).join(' '), /Ticket limit reached/);
  await tickets.onInteraction({ ...form, type: 3, id: 'fourth-open-button', data: { custom_id: 'support:open' } });
  assert.equal(created, 3); assert.match(textsOf(posted.at(-1).body.data.components).join(' '), /3 open tickets/);
  assert.equal(fetched.length, 0);
});
