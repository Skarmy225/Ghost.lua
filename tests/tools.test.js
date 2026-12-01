import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
process.env.DISCORD_TOKEN ||= 'test-token-not-a-real-credential';
process.env.DISCORD_APP_ID ||= '111111111111111111';
process.env.DISCORD_GUILD_ID ||= '222222222222222222';
const { config } = await import('../src/config.js');
const { getMyAccount, getMyOrders, resetHwid, accountSummary, SUPPORT_PROJECT } = await import('../src/account.js');
const { createSupportTools, validateDownloads, approvedDownloadUrl } = await import('../src/tools.js');
const { storeUpload, markUploadsClosed, purgeUploads, auditSupport, reserveSupportReply } = await import('../src/support-storage.js');
const owner = '333333333333333333', other = '444444444444444444', ticketId = '555555555555555555';
const userId = '12345678-1234-1234-1234-123456789abc';
const rawKey = 'LITH-AAAA-BBBB-CCCC-DDDD';
const sha256 = 'a'.repeat(64);
const originalFetch = globalThis.fetch;
let requests, old;
beforeEach(() => {
  old = { supabaseUrl: config.supabaseUrl, supabaseKey: config.supabaseKey, supabaseServiceKey: config.supabaseServiceKey };
  Object.assign(config, { supabaseUrl: 'https://other-project.supabase.co', supabaseKey: '', supabaseServiceKey: 'backend-test-secret-not-real' });
  requests = [];
  globalThis.fetch = async (url, init) => { throw new Error('Tests must install an explicit mocked fetch'); };
});
afterEach(() => { globalThis.fetch = originalFetch; Object.assign(config, old); });
function installMock(handler) {
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), ...init });
    const result = await handler(String(url), init);
    return result instanceof Response ? result : new Response(JSON.stringify(result ?? []));
  };
}
function accountMock(url, init) {
  if (url.includes('/rpc/find_user_by_discord_id')) return [{ user_id: userId, discord_id: JSON.parse(init.body).p_discord }];
  if (url.includes('/entitlements?') && url.includes('hwid_hash=')) return [{ user_id: userId }];
  if (url.includes('/entitlements?')) return [{ plan: 'pro', expires_at: '2099-01-01T00:00:00Z', starts_at: '2026-01-01T00:00:00Z', hwid_bound_at: '2026-02-01T00:00:00Z', hwid_reset_at: null, hwid_last_seen_at: '2026-11-01T00:00:00Z' }];
  if (url.includes('/license_keys?') && url.includes('select=key,buyer_email')) return [{ key: rawKey, buyer_email: 'customer@example.com' }];
  if (url.includes('/license_keys?')) return [{ order_id: 'private-order-123456', plan: 'pro', created_at: '2026-11-01T00:00:00Z', redeemed_at: '2026-11-02T00:00:00Z' }];
  return [];
}

test('tool schemas contain no identity inputs, reject extra identity fields before reading data', async () => {
  installMock(() => []);
  const tools = createSupportTools({ owner, ticketId });
  for (const schema of tools.schemas) {
    assert.equal(schema.function.parameters.additionalProperties, false);
    assert.ok(Object.keys(schema.function.parameters.properties).every(key => ['query', 'item_id', 'reason','intent'].includes(key)));
  }
  const result = await tools.execute('get_my_account', { discord_id: other });
  assert.equal(result.available, false);
  assert.ok(requests.every(request => request.url.endsWith('/support_ai_log')));
});

test('account scope is captured from the trusted owner, fixed project, exact identity match and valid UUID required', async () => {
  const ctx = { owner, ticketId }; const tools = createSupportTools(ctx); ctx.owner = other;
  installMock(accountMock);
  const result = await tools.execute('get_my_account', {});
  assert.equal(result.linked, true);
  assert.ok(requests.every(request => request.url.startsWith(SUPPORT_PROJECT + '/')));
  assert.equal(JSON.parse(requests.find(request => request.url.includes('find_user')).body).p_discord, owner);
  assert.ok(requests.filter(request => request.url.includes('entitlements?')).every(request => request.url.includes(`user_id=eq.${userId}`)));
  assert.ok(requests.every(request => !request.url.includes('select=*')));
  installMock(() => [{ user_id: userId, discord_id: other }]);
  await assert.rejects(getMyAccount(owner), /scope mismatch/);
  assert.equal(requests.filter(request => request.url.includes('entitlements?')).length, 2);
  installMock(() => [{ user_id: 'not-a-uuid', discord_id: owner }]);
  await assert.rejects(getMyOrders(owner), /scope mismatch/);
});

test('account masks keys/email, only queries HWID existence and orders never select key or payment data', async () => {
  installMock(accountMock);
  const account = await getMyAccount(owner);
  assert.equal(account.plan, 'pro'); assert.equal(account.pc_linked, true);
  assert.deepEqual(account.keys, ['LITH-••••-DDDD']); assert.equal(account.email, 'c•••@example.com');
  assert.ok(!JSON.stringify(account).includes(rawKey)); assert.ok(!JSON.stringify(account).includes('customer@example.com')); assert.ok(!JSON.stringify(account).includes(userId));
  const orders = await getMyOrders(owner);
  assert.equal(orders.orders[0].order_id, '••••3456'); assert.equal(orders.orders[0].redeemed, true);
  const orderQuery = requests.filter(request => request.url.includes('license_keys?')).at(-1).url;
  assert.match(orderQuery, /select=order_id,plan,created_at,redeemed_at/); assert.ok(!orderQuery.includes('buyer_email'));
  assert.ok(!requests.some(request => /select=[^&]*hwid_hash/.test(request.url)));
});

test('submitted-key checks are exact and owner scoped, expose only masks, and do not infer global validity',async()=>{
 const {checkMySubmittedKeys}=await import('../src/account.js');
 installMock((url,init)=>{
  if(url.includes('/rpc/find_user'))return [{user_id:userId,discord_id:owner}];
  if(url.includes('/license_keys?')){assert.ok(url.includes(`buyer_user=eq.${userId}`));assert.ok(url.includes(`key=eq.${rawKey}`));return [{plan:'pro',redeemed_at:null}];}
  if(url.includes('/redemptions?')){assert.ok(url.includes(`user_id=eq.${userId}`));return [];}
  return [];
 });
 const tools=createSupportTools({owner,ticketId,submittedKeys:[rawKey]});const checked=await tools.execute('check_my_submitted_keys',{});
 assert.equal(checked.checks[0].verified,true);assert.equal(checked.checks[0].key,'LITH-••••-DDDD');assert.equal(checked.checks[0].redeemed,false);assert.ok(!JSON.stringify(checked).includes(rawKey));
 assert.equal((await tools.execute('check_my_submitted_keys',{key:rawKey})).available,false);
 installMock(url=>url.includes('/rpc/find_user')?[{user_id:userId,discord_id:owner}]:[]);
 const missing=await checkMySubmittedKeys(owner,[rawKey]);assert.equal(missing.checks[0].verified,false);assert.match(missing.message,/not globally nonexistent/);
 installMock(()=>[]);assert.equal((await checkMySubmittedKeys(owner,[rawKey])).linked,false);assert.ok(!requests.some(r=>r.url.includes('/license_keys?')&&r.url.includes('buyer_user=eq.null')));
});

test('unconfigured data/storage services report unavailable without network; legacy summary signature preserved', async () => {
  config.supabaseServiceKey = ''; config.supabaseKey = '';
  assert.equal((await getMyAccount(owner)).available, false); assert.equal((await getMyOrders(owner)).available, false);
  assert.equal(await accountSummary(owner), null);
  assert.equal((await storeUpload(ticketId, {}, Buffer.from('log text'), 'text/plain')).available, false);
  assert.equal(await markUploadsClosed(ticketId), false); assert.equal((await purgeUploads()).available, false);
  assert.equal(await auditSupport(ticketId, owner, 'tool', {}), false);
});

test('minimal PostgREST audit responses with no body are successful',async()=>{
  installMock(()=>new Response(null,{status:204}));
  assert.equal(await auditSupport(ticketId,owner,'tool',{name:'get_my_account'}),true);
});

test('approved public downloads need no account identity lookup and never expose the URL to the model',async()=>{
  config.supabaseServiceKey='';let delivered;
  const tools=createSupportTools({owner,ticketId,sendDownload:async d=>{delivered=d;}},{downloads:[{id:'runtime',name:'Microsoft runtime',url:'https://aka.ms/vs/17/release/vc_redist.x64.exe',plans:['*']}]});
  const result=await tools.execute('get_download',{item_id:'runtime'});
  assert.match(delivered.url,/^https:\/\/aka.ms\//);assert.equal(JSON.stringify(result).includes('https:'),false);assert.equal(requests.length,0);
});

test('only the confirmation handler reset API can call the existing owner-bound reset RPC', async () => {
  let confirmed = 0;
  installMock((url, init) => url.includes('/reset_hwid_for') ? [{ ok: false, next_reset_at: '2099-01-01T00:00:00Z', reason: 'COOLDOWN' }] : accountMock(url, init));
  const tools = createSupportTools({ owner, ticketId, confirmHwidReset: async () => { confirmed++; } });
  assert.deepEqual(await tools.execute('request_hwid_reset', {}), { message: 'confirm button shown' });
  assert.equal(confirmed, 1); assert.ok(!requests.some(request => request.url.includes('reset_hwid_for')));
  const result = await resetHwid(owner);
  assert.equal(result.ok, false); assert.equal(result.reason, 'COOLDOWN');
  assert.deepEqual(JSON.parse(requests.find(request => request.url.includes('reset_hwid_for')).body), { p_user: userId });
});

test('download validation refuses unapproved hosts, traversal, missing digest and unknown plans', () => {
  assert.equal(approvedDownloadUrl('https://aka.ms/vs/17/release/vc_redist.x64.exe'), 'https://aka.ms/vs/17/release/vc_redist.x64.exe');
  for (const url of ['http://aka.ms/file', 'https://aka.ms.evil.test/file', 'https://aka.ms@evil.test/file', 'https://discord.gg/another', 'https://127.0.0.1/x']) assert.equal(approvedDownloadUrl(url), null);
  const base = { id: 'installer', name: 'Lithium installer', path: 'releases/setup.exe', sha256, plans: ['pro'] };
  assert.equal(validateDownloads([base]).length, 1);
  for (const change of [{ path: 'releases/../setup.exe' }, { path: 'releases/%2e%2e/setup.exe' }, { sha256: 'bad' }, { plans: ['admin'] }, { url: 'https://evil.test/file' }, { name: '@everyone' }]) assert.deepEqual(validateDownloads([{ ...base, ...change }]), []);
});

test('downloads enforce active plan and sign only allowlisted paths for 15 minutes; AI never receives URL', async () => {
  let delivered;
  installMock((url, init) => url.includes('/object/sign/') ? { signedURL: '/object/sign/releases/setup.exe?token=signed-test-download' } : accountMock(url, init));
  const tools = createSupportTools({ owner, ticketId, sendDownload: async value => { delivered = value; } }, { downloads: [{ id: 'installer', name: 'Lithium installer', path: 'releases/setup.exe', sha256, plans: ['pro'] }] });
  const result = await tools.execute('get_download', { item_id: 'installer' });
  assert.deepEqual(result, { message: 'link sent: Lithium installer' });
  assert.equal(delivered.sha256, sha256); assert.match(delivered.url, /^https:\/\/osavauxqnqfecpxahwgp\.supabase\.co\/storage\/v1\/object\/sign\/releases\/setup\.exe\?token=/);
  assert.ok(!JSON.stringify(result).includes('token=')); assert.equal(JSON.parse(requests.find(request => request.url.includes('/object/sign/')).body).expiresIn, 900);
  delivered = null;
  const denied = createSupportTools({ owner, ticketId, sendDownload: async value => { delivered = value; } }, { downloads: [{ id: 'lifetime', name: 'Lifetime installer', path: 'releases/lifetime.exe', sha256, plans: ['lifetime'] }] });
  assert.equal((await denied.execute('get_download', { item_id: 'lifetime' })).allowed, false); assert.equal(delivered, null);
});

test('tools stop at four calls and abort before an action; unknown and malformed tool calls fail closed', async () => {
  let confirmations = 0; installMock(() => []);
  const tools = createSupportTools({ owner, ticketId, confirmHwidReset: async () => { confirmations++; } });
  for (let i = 0; i < 4; i++) await tools.execute('request_hwid_reset', {});
  assert.match((await tools.execute('request_hwid_reset', {})).error, /limit/); assert.equal(confirmations, 4);
  assert.equal((await createSupportTools({ owner, ticketId }).execute('reset_hwid_for', {})).available, false);
  const controller = new AbortController(); controller.abort();
  await createSupportTools({ owner, ticketId, signal: controller.signal, confirmHwidReset: async () => { confirmations++; } }).execute('request_hwid_reset', {});
  assert.equal(confirmations, 4);
});

test('uploads are private, content-addressed and concurrent duplicates share one upload; close persists barrier first', async () => {
  installMock(() => []);
  const bytes = Buffer.from('customer log text');
  const results = await Promise.all([storeUpload(ticketId, { filename: 'secret-user.log' }, bytes, 'text/plain'), storeUpload(ticketId, {}, bytes, 'text/plain')]);
  assert.ok(results.every(result => result.stored));
  const objects = requests.filter(request => request.url.includes('/storage/v1/object/'));
  assert.equal(objects.length, 1); assert.match(objects[0].url, new RegExp(`/ticket-uploads/${ticketId}/[a-f0-9]{64}\\.txt$`));
  assert.ok(!JSON.stringify(results).includes('secret-user')); assert.ok(!JSON.stringify(results).includes(SUPPORT_PROJECT));
  await markUploadsClosed(ticketId);
  assert.ok(requests.at(-2).url.includes('/support_upload_tickets?')); assert.equal(requests.at(-1).method, 'PATCH');
  await assert.rejects(storeUpload('../escape', {}, bytes, 'text/plain'), /Invalid/);
  await assert.rejects(storeUpload(ticketId, {}, bytes, 'application/octet-stream'), /Invalid/);
});

test('retention deletes only bounded validated expired paths and leaves metadata on storage failure', async () => {
  const path = `${ticketId}/${sha256}.txt`;
  installMock(url => url.includes('/support_uploads?closed_at=') ? [{ path }] : []);
  assert.equal((await purgeUploads()).deleted, 1);
  assert.equal(requests.at(-2).method, 'DELETE'); assert.deepEqual(JSON.parse(requests.at(-2).body), { prefixes: [path] }); assert.equal(requests.at(-1).method, 'DELETE');
  const previous = requests.length;
  installMock(url => url.includes('/support_uploads?closed_at=') ? [{ path }] : new Response('{}', { status: 503 }));
  await assert.rejects(purgeUploads(), /unavailable/);
  assert.equal(requests.length - previous, 2);
  installMock(() => [{ path: '../escape' }]);
  await assert.rejects(purgeUploads(), /Invalid upload retention/);
});

test('audit recursively redacts customer secrets and exact configured credentials, never stores raw images', async () => {
  installMock(() => []);
  await auditSupport(ticketId, owner, 'prompt', { nested: { text: `${rawKey} customer@example.com ${config.supabaseServiceKey}`, hwid_hash: 'secret-hwid' }, image: Buffer.from('private bytes') });
  const payload = JSON.parse(requests[0].body); const stored = JSON.stringify(payload.data);
  for (const secret of [rawKey, 'customer@example.com', config.supabaseServiceKey, 'secret-hwid']) assert.ok(!stored.includes(secret));
  assert.equal(payload.discord_id, owner); assert.equal(payload.kind, 'prompt'); assert.equal(payload.data.image, '[OMITTED_BINARY]');
});

test('daily quota uses atomic service-only RPC, validates cap and fails closed on malformed backend result', async () => {
  installMock(() => [{ allowed: false }]);
  assert.deepEqual(await reserveSupportReply(owner, ticketId), { available: true, allowed: false });
  assert.deepEqual(JSON.parse(requests[0].body), { p_discord: owner, p_ticket: ticketId, p_limit: 30 });
  await assert.rejects(reserveSupportReply(owner, ticketId, 31), /Invalid/);
  installMock(() => []); await assert.rejects(reserveSupportReply(owner, ticketId), /Invalid support quota/);
});
