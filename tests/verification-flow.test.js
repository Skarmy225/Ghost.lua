import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
const dir=await mkdtemp(join(tmpdir(),'lithium-verification-'));
Object.assign(process.env,{DISCORD_TOKEN:'fake',SUPABASE_SERVICE_ROLE_KEY:'fake-verification-test-only',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',CONFIG_MASTER_KEY:randomBytes(32).toString('base64'),DATA_DIR:dir});
const {config}=await import('../src/config.js');
const {store,initSettings}=await import('../src/settings.js');
const {verificationDefaults,policyHash}=await import('../src/verification-core.js');
const {handleVerification,verificationRequest,verificationPolicy,panelCommand,startVerification,stopVerification,pollVerification}=await import('../src/verification.js');
await initSettings();const fetchOriginal=global.fetch;after(async()=>{global.fetch=fetchOriginal;stopVerification();await store.close();await rm(dir,{recursive:true,force:true});});
const role='1524158831540572441',user='863853067460018186',other='333333333333333333';
const roles=[{id:config.guildId,position:0,permissions:'0'},{id:role,position:1,permissions:'66560'},{id:'1547983246426513461',position:5,permissions:'268435456'}];
function restMock(){const calls=[];return {calls,get:async(route)=>{calls.push(['get',route]);if(route.endsWith('/roles'))return roles;return {roles:route.endsWith(config.appId)?[roles[2].id]:[]};},put:async(...a)=>calls.push(['put',...a]),post:async(...a)=>{calls.push(['post',...a]);return {id:'123'};},patch:async(...a)=>calls.push(['patch',...a])};}
const interaction=(id,actor=user)=>({id:'i',token:'fake',type:3,guild_id:config.guildId,channel_id:'555555555555555555',member:{user:{id:actor},roles:[]},data:{custom_id:id}});
test('/panel exposes exactly tickets and verification, owner checks block forged controls',async()=>{assert.deepEqual(panelCommand.options[0].choices.map(c=>c.value),['tickets','verification','account']);const rest=restMock();await handleVerification(rest,interaction('verification:toggle:antiVpn',other));assert.match(JSON.stringify(rest.calls),/Only the bot owner/);assert.equal(verificationPolicy().antiVpn,true);});
test('role selector persists a safe role; role or provider readiness failure cannot enable verification',async()=>{const rest=restMock(),i=interaction('verification:role');i.data.values=[role];const {saveGlobalVerifiedRole}=await import('../src/verification.js');await saveGlobalVerifiedRole(rest,role,user);assert.equal(verificationPolicy().role,role);assert.equal(store.data.globalSetup.verifiedRole,role);assert.equal(store.data.statChannelViewer,role);config.supabaseServiceKey='fake';global.fetch=async()=>new Response('not ready',{status:503});await handleVerification(rest,interaction('verification:toggle:enabled'));assert.equal(verificationPolicy().enabled,false);assert.ok(rest.calls.some(c=>c[0]==='patch'&&JSON.stringify(c).includes('Not changed')));});
test('service credential is pinned to existing Supabase origin; redirects and oversized results are rejected',async()=>{config.supabaseUrl='https://attacker.invalid';let seen;await verificationRequest('status',{},async(url,init)=>{seen={url,init};return Response.json({protocol:1});});assert.ok(seen.url.startsWith('https://osavauxqnqfecpxahwgp.supabase.co/'));assert.equal(seen.init.redirect,'error');await assert.rejects(verificationRequest('status',{},async()=>new Response('x'.repeat(64001))));await assert.rejects(verificationRequest('status',{},async()=>Response.json({protocol:2})));});
test('approved jobs add only selected role, ack after success, and network-risk/mismatched jobs never grant',async()=>{const p={...verificationDefaults,enabled:true,role};store.data.verification=p;const now=Date.now(),valid={id:'1234567890abcdef1234567890abcdef',guild_id:config.guildId,discord_id:user,role_id:role,status:'approved',policy_hash:policyHash(p),created_at:new Date(now-1000).toISOString(),expires_at:new Date(now+60000).toISOString(),evidence:{account_id:'11111111-2222-4333-8444-555555555555',linked_discord_id:user,linked_account_verified:true,single_use_claimed:true,vpn:false,proxy:false,tor:false,hosting:false,network_conflict:false,network_observed:true,account_conflict:false,device_conflict:false}};let jobs=[valid],acks=0;global.fetch=async(url,init)=>{const b=JSON.parse(init.body);if(b.action==='status')return Response.json({protocol:1,ready:true,policy_hash:b.policy_hash});if(b.action==='logs')return Response.json({protocol:1,events:[]});if(b.action==='poll')return Response.json({protocol:1,jobs});if(b.action==='ack'){acks++;return Response.json({protocol:1});}throw new Error('unexpected');};const rest=restMock();startVerification(rest);await pollVerification(rest);assert.equal(rest.calls.filter(c=>c[0]==='put').length,1);assert.ok(rest.calls.find(c=>c[0]==='put')[1].endsWith(`/members/${user}/roles/${role}`));assert.equal(acks,1);jobs=[{...valid,evidence:{...valid.evidence,vpn:true}},{...valid,role_id:roles[2].id}];await pollVerification(rest);assert.equal(rest.calls.filter(c=>c[0]==='put').length,1);stopVerification();});

test('verification log selector is owner-only and refuses public destinations',async()=>{
 const {validateLogChannel}=await import('../src/verification.js');const rest=restMock();const get=rest.get;rest.get=async route=>route.startsWith('/channels/')?{id:'555555555555555555',guild_id:config.guildId,type:0,permission_overwrites:[{id:config.guildId,type:0,allow:'0',deny:'1024'},{id:config.appId,type:1,allow:'3072',deny:'0'}]}:get(route);
 assert.equal(await validateLogChannel(rest,'555555555555555555'),'555555555555555555');rest.get=async route=>route.startsWith('/channels/')?{guild_id:config.guildId,type:0,permission_overwrites:[]}:get(route);await assert.rejects(validateLogChannel(rest,'555555555555555555'));
 const i=interaction('verification:logs',other);i.data.values=['555555555555555555'];await handleVerification(rest,i);assert.equal(store.data.verificationLogChannel,undefined);
});
test('verification logs show only allowlisted reasons, never raw IPs, cookies or injected mentions',async()=>{
 const {verificationLogMessage}=await import('../src/verification.js');const body=verificationLogMessage({discord_id:user,outcome:'review',created_at:new Date().toISOString(),detail:{reasons:['network_reused','@everyone raw-secret'],ip:'1.2.3.4',cookie:'secret'}});const text=JSON.stringify(body);assert.match(text,/Network recently used/);assert.ok(!text.includes('1.2.3.4'));assert.ok(!text.includes('raw-secret'));assert.deepEqual(body.allowed_mentions,{parse:[]});
});
test('audit delivery acknowledges only after Discord accepts the message and retries failed sends',async()=>{
 const {deliverVerificationLogs}=await import('../src/verification.js');store.data.verificationLogChannel='555555555555555555';const rest=restMock(),get=rest.get;rest.get=async route=>route.startsWith('/channels/')?{guild_id:config.guildId,type:0,permission_overwrites:[{id:config.guildId,type:0,deny:'1024',allow:'0'},{id:config.appId,type:1,allow:'3072',deny:'0'}]}:get(route);let ack=0;
 global.fetch=async(url,init)=>{const b=JSON.parse(init.body);if(b.action==='logs')return Response.json({protocol:1,events:[{id:1,discord_id:user,outcome:'blocked',detail:{reasons:['hosting']}}]});if(b.action==='logs-ack'){ack++;return Response.json({protocol:1});}throw new Error('unexpected');};rest.post=async()=>{throw new Error('Discord unavailable');};await assert.rejects(deliverVerificationLogs(rest));assert.equal(ack,0);rest.post=async()=>({id:'msg'});await deliverVerificationLogs(rest);assert.equal(ack,1);delete store.data.verificationLogChannel;
});

test('verification output is a single final result and intermediate audit events stay silent',async()=>{const {verificationLogMessage}=await import('../src/verification.js');for(const outcome of ['started','approved'])assert.equal(verificationLogMessage({outcome}),null);for(const outcome of ['review','blocked','failed']){const body=verificationLogMessage({outcome,discord_id:user,detail:{reasons:['network_reused']}});assert.match(body.content,/failed verification/);assert.ok(!body.embeds);assert.ok(!body.content.includes('review'));}assert.match(verificationLogMessage({outcome:'verified',discord_id:user}).content,/was verified and server channels were unlocked/);});

test('a departed member never prevents a later approved member receiving their role',async()=>{
 const p={...verificationDefaults,enabled:true,role};store.data.verification=p;delete store.data.verificationLogChannel;config.logChannel='';
 const make=id=>({id:'job-1234567890abc'+id,guild_id:config.guildId,discord_id:id,role_id:role,status:'approved',policy_hash:policyHash(p),created_at:new Date().toISOString(),expires_at:new Date(Date.now()+60000).toISOString(),evidence:{account_id:'11111111-2222-4333-8444-555555555555',linked_discord_id:id,linked_account_verified:true,single_use_claimed:true,vpn:false,proxy:false,tor:false,hosting:false,network_conflict:false,network_observed:true,account_conflict:false}});
 global.fetch=async(url,init)=>{const b=JSON.parse(init.body);return Response.json(b.action==='poll'?{protocol:1,jobs:[make(user),make(other)]}:b.action==='status'?{protocol:1,ready:true,policy_hash:b.policy_hash}:b.action==='members'?{protocol:1,members:[]}:{protocol:1,events:[]});};
 const rest=restMock(),get=rest.get;rest.get=async route=>{if(route.endsWith('/members/'+user)){const e=new Error('Member gone');e.status=404;throw e;}return get(route);};startVerification(rest);await pollVerification(rest);stopVerification();assert.ok(rest.calls.some(c=>c[0]==='put'&&c[1].includes(other)));
});

test('member reconciliation omits an empty cursor, follows pages and releases only absent members',async()=>{
 const {reconcileVerifiedMembers}=await import('../src/verification.js');
 const members=Array.from({length:100},(_,n)=>({discord_id:String(400000000000000000n+BigInt(n)),role_id:role}));
 const requests=[],removed=[];let page=0;
 global.fetch=async(url,init)=>{
  const b=JSON.parse(init.body);
  if(b.action==='members'){
   requests.push(b);
   // Match the backend contract: an explicitly empty cursor is invalid.
   if(Object.hasOwn(b,'after')&&!/^\d{17,20}$/.test(b.after))return new Response('',{status:400});
   return Response.json({protocol:1,members:page++===0?members:[],next_cursor:page===1?members.at(-1).discord_id:null});
  }
  if(b.action==='sync-member'){removed.push(b.discord_id);return Response.json({protocol:1});}
  throw new Error('Unexpected request');
 };
 const rest=restMock();rest.get=async route=>{
  if(route.endsWith('/'+members[0].discord_id))return {roles:[]};
  if(route.endsWith('/'+members[1].discord_id)){const e=new Error('Member left');e.status=404;throw e;}
  if(route.endsWith('/'+members[2].discord_id))throw new Error('Temporary Discord failure');
  return {roles:[role]};
 };
 startVerification(rest);
 try{await reconcileVerifiedMembers(rest);await reconcileVerifiedMembers(rest);await reconcileVerifiedMembers(rest);}finally{stopVerification();}
 assert.equal(Object.hasOwn(requests[0],'after'),false);
 assert.equal(requests[1].after,members.at(-1).discord_id);
 assert.equal(Object.hasOwn(requests[2],'after'),false);
 assert.deepEqual(removed,[members[0].discord_id,members[1].discord_id]);
 assert.equal(rest.calls.filter(c=>c[0]==='put').length,0);
});
