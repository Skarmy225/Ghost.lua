import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
Object.assign(process.env,{DISCORD_TOKEN:'fake',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',CONFIG_MASTER_KEY:randomBytes(32).toString('base64')});
const {config}=await import('../src/config.js');
const {store}=await import('../src/settings.js');
const {migrateGlobalSetup,validatePrivateDestination}=await import('../src/global-core.js');
const {globalSetupPanel,handleGlobalSetup}=await import('../src/global-setup.js');
const {verificationAdmin}=await import('../src/verification.js');
const {statAdminPanel}=await import('../src/stat-channels.js');
const {makeAudit,stageAudit,recordAudit,startAudit,stopAudit,flushAudit,collectDiscordAudit,auditHistory}=await import('../src/audit-log.js');
const channel='222222222222222222',role='333333333333333333',other='444444444444444444';
const walk=cs=>(cs??[]).flatMap(c=>[c,...walk(c.components)]);
const interaction=(id,actor=config.ownerIds[0])=>({id:'i',token:'fake',type:3,guild_id:config.guildId,channel_id:channel,member:{user:{id:actor}},message:{id:'m'},data:{custom_id:id}});
async function context(data={},get=async()=>({audit_log_entries:[]})){const fake={data:{auditOutbox:[],...data},save:async()=>{}};startAudit({get},fake);await stopAudit();return fake;}

test('migration preserves destinations, uses verification as shared role and flags old conflicts',()=>{
 const fake={data:{verification:{role},statChannelViewer:other,verificationLogChannel:channel}};migrateGlobalSetup(fake);
 assert.equal(fake.data.globalSetup.verifiedRole,role);assert.equal(fake.data.globalSetup.logChannel,channel);assert.equal(fake.data.globalSetup.roleConflict,true);assert.equal(fake.data.statChannelViewer,role);
 assert.equal(fake.data.globalSetup.notifications.verification,true);assert.equal(fake.data.globalSetup.notifications.moderation,false);
 const copy=JSON.stringify(fake.data);migrateGlobalSetup(fake);assert.equal(JSON.stringify(fake.data),copy);
});

test('shared selectors are labelled and absent from function panels; all custom IDs are unique',()=>{
 for(const page of ['home','roles','channels','logs']){
  const card=globalSetupPanel(page),components=walk(card.components),ids=components.map(c=>c.custom_id).filter(Boolean);
  assert.equal(new Set(ids).size,ids.length);assert(components.length<=40);
  for(const container of card.components)for(let index=0;index<container.components.length;index++)if(container.components[index].components?.[0]?.type===6||container.components[index].components?.[0]?.type===8)assert.equal(container.components[index-1].type,10);
 }
 assert(!walk(verificationAdmin().components).some(c=>['verification:logs','verification:role'].includes(c.custom_id)));
 assert(!walk(statAdminPanel().components).some(c=>c.custom_id==='statsui:viewer'));
});

test('public channels and foreign/unauthorized global controls cannot change setup',async()=>{
 const previous=config.staffRole;config.staffRole=role;
 const roles=[{id:config.guildId,permissions:'3072'}],base={guild_id:config.guildId,type:0,permission_overwrites:[{id:config.guildId,deny:'1024',allow:'0'},{id:config.appId,type:1,allow:'3072',deny:'0'}]};
 let selected=base;const rest={get:async route=>route.endsWith('/roles')?roles:route.includes('/members/')?{roles:[]}:selected};
 try{
  await validatePrivateDestination(rest,channel);selected={...base,permission_overwrites:[]};await assert.rejects(validatePrivateDestination(rest,channel));
  selected={...base,permission_overwrites:[...base.permission_overwrites,{id:other,allow:'1024',deny:'0'}]};await assert.rejects(validatePrivateDestination(rest,channel));
  let response;rest.post=async(route,req)=>{response=req.body;};
  for(const i of [interaction('global:pick:logChannel',other),{...interaction('global:history'),guild_id:other}]){await handleGlobalSetup(rest,i);assert.equal(response.data.flags,64);assert.match(response.data.content,/owner/);}
 }finally{config.staffRole=previous;}
});

test('audit redaction preserves useful before/after fields but strips credentials, addresses and binary',()=>{
 const event=makeAudit({category:'admin',action:'setting.changed',actor:config.ownerIds[0],before:{role,CONFIG_MASTER_KEY:'do-not-copy',ip:'127.0.0.1'},after:{role:other},detail:{token:'hidden',text:'Seen 192.0.2.1 or 2001:db8::1',binary:Buffer.from('abc')}});
 assert.equal(event.before_data.role,role);assert.equal(event.after_data.role,other);assert.equal(event.before_data.CONFIG_MASTER_KEY,'[REDACTED]');assert(!JSON.stringify(event).includes('127.0.0.1'));assert(!JSON.stringify(event).includes('2001:db8::1'));assert(!JSON.stringify(event).includes('hidden'));
 assert.throws(()=>makeAudit({category:'wrong',action:'test'}));
});

test('database retries reuse event IDs, notification filters never prevent capture, and failed saves restore buffer',async()=>{
 const fake=await context({globalSetup:{notifications:{admin:false}}});
 const id=stageAudit(fake,{category:'admin',action:'test.changed',before:{value:1},after:{value:2}});let first;
 await assert.rejects(flushAudit(async(path,req)=>{first=JSON.parse(req.body);throw new Error('offline');}));assert.equal(fake.data.auditOutbox.length,1);
 let rows;await flushAudit(async(path,req)=>{rows=JSON.parse(req.body);assert.match(req.headers.Prefer,/ignore-duplicates/);});assert.equal(rows[0].event_id,id);assert.deepEqual(rows,first);assert.equal(fake.data.auditOutbox.length,0);
 fake.save=async()=>{throw new Error('state storage');};await assert.rejects(recordAudit({category:'admin',action:'test.changed'}));assert.equal(fake.data.auditOutbox.length,0);
 stageAudit(fake,{category:'admin',action:'test.changed'});await assert.rejects(flushAudit(async()=>{}));assert.equal(fake.data.auditOutbox.length,1);
});

test('native audit cursor is processed oldest first and saved with changes, with safe restart retries',async()=>{
 const first='1547954845154148393',second='1547954845154148394',third='1547954845154148395';
 const fake=await context({serverAuditCursor:first},async()=>({audit_log_entries:[{id:third,action_type:25,user_id:config.ownerIds[0],target_id:other,changes:[{key:'$add',new_value:[{id:role,name:'Verified'}]}]},{id:second,action_type:24,user_id:config.ownerIds[0],target_id:other,changes:[{key:'nick',old_value:'Before',new_value:'After'}]}]}));
 await collectDiscordAudit();assert.equal(fake.data.serverAuditCursor,third);assert.equal(fake.data.auditOutbox[0].event.action,'discord.member_update');assert.equal(fake.data.auditOutbox[0].event.before_data.nick,'Before');assert.equal(fake.data.auditOutbox[1].event.action,'discord.member_role_update');
 await collectDiscordAudit();assert.equal(fake.data.auditOutbox.length,2);
});

test('history queries scope the guild and reject injected member/cursor inputs',async()=>{
 let path;await auditHistory({member:role,before:'5'},async value=>{path=value;return [];});
 assert.match(decodeURIComponent(path),new RegExp(config.guildId));assert.match(decodeURIComponent(path),/actor_id.eq/);assert.match(path,/limit=5/);
 await assert.rejects(auditHistory({member:'x),guild_id.neq.x'},async()=>[]));await assert.rejects(auditHistory({before:'0&select=*'},async()=>[]));
});

test('opening history from a public management panel creates only a private owner view',async()=>{
 const fetch=globalThis.fetch,credential=config.supabaseServiceKey;let callback,patched;
 config.supabaseServiceKey='test-only';globalThis.fetch=async()=>Response.json([]);
 const rest={post:async(route,req)=>{callback=req.body;},patch:async(route,req)=>{patched={route,body:req.body};}};
 try{
  await handleGlobalSetup(rest,interaction('global:history'));
  assert.equal(callback.type,5);assert.equal(callback.data.flags,64);assert.ok(patched.body.flags&64);assert.match(patched.route,/webhooks/);assert(!patched.route.startsWith('/channels/'));
 }finally{globalThis.fetch=fetch;config.supabaseServiceKey=credential;}
});
