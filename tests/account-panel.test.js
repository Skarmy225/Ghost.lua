import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
const dir=await mkdtemp(join(tmpdir(),'lithium-accounts-'));
Object.assign(process.env,{DISCORD_TOKEN:'fake',SUPABASE_SERVICE_ROLE_KEY:'fake-accounts-test-only',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',CONFIG_MASTER_KEY:randomBytes(32).toString('base64'),DATA_DIR:dir});
const {config}=await import('../src/config.js');
const {store,initSettings}=await import('../src/settings.js');
const {normalizeLicenseKey}=await import('../src/account.js');
const acc=await import('../src/account-panel.js');
const {ticketAccessDenied}=await import('../src/tickets.js');
await initSettings();const fetchOriginal=global.fetch;after(async()=>{global.fetch=fetchOriginal;acc.stopPlanSync();await store.close();await rm(dir,{recursive:true,force:true});});

const owner=config.ownerIds[0],customer='805839629315604551',other='333333333333333333',account='11111111-2222-4333-8444-555555555555';
const starter='1600000000000000001',pro='1600000000000000002',lifetime='1600000000000000003',adminRole='1600000000000000009',botRole='1600000000000000010';
const guildRoles=[{id:config.guildId,position:0,permissions:'0'},{id:starter,position:1,permissions:'0'},{id:pro,position:2,permissions:'0'},{id:lifetime,position:3,permissions:'0'},{id:adminRole,position:4,permissions:'8'},{id:botRole,position:9,permissions:'268435456'}];
function restMock(members={}){
 const calls=[];
 return {calls,members,
  get:async(route,opt)=>{calls.push(['get',route]);if(route.endsWith('/roles'))return guildRoles;if(route.endsWith('/members/'+config.appId))return {roles:[botRole]};if(/\/members$/.test(route)){if(members.__list403){const e=new Error('forbidden');e.status=403;throw e;}return Object.entries(members).filter(([k])=>!k.startsWith('__')).map(([id,roles])=>({user:{id},roles}));}const id=route.split('/').at(-1);if(members[id])return {user:{id},roles:members[id]};const e=new Error('unknown member');e.status=404;throw e;},
  put:async(route)=>{calls.push(['put',route]);const [,,,,id,,role]=route.split('/');members[id]?.push(role);},
  delete:async(route)=>{calls.push(['delete',route]);const [,,,,id,,role]=route.split('/');if(members[id])members[id]=members[id].filter(r=>r!==role);},
  post:async(route,body)=>{calls.push(['post',route,body]);return {id:'1700000000000000000'};},
  patch:async(route,body)=>{calls.push(['patch',route,body]);},
 };
}
const click=(custom_id,actor=customer,extra={})=>({id:'i',token:'fake',type:3,guild_id:config.guildId,channel_id:'1555555555555555555',member:{user:{id:actor},roles:[],permissions:'0'},data:{custom_id},...extra});
const said=rest=>JSON.stringify(rest.calls);

test('license keys normalise from any spacing/case and reject anything else',()=>{
 assert.equal(normalizeLicenseKey(' lith-abcde fghjk-lmnpq-rstuv '),'LITH-ABCDE-FGHJK-LMNPQ-RSTUV');
 assert.equal(normalizeLicenseKey('ABCDEFGHJKLMNPQRSTUV'),'LITH-ABCDE-FGHJK-LMNPQ-RSTUV');
 for(const bad of ['','LITH-ABC','x'.repeat(200),'LITH-ABCDE-FGHJK-LMNPQ-RSTUV-WXYZ2'])assert.equal(normalizeLicenseKey(bad),'');
});

test('panel exposes the five auth-bot buttons; only owners can post it or change plan settings',async()=>{
 const panel=JSON.stringify(acc.accountPanel());for(const id of ['account:redeem','account:reset','account:stats'])assert.ok(panel.includes(id));assert.ok(panel.includes('/auth/v1/authorize?provider=discord'));assert.ok(panel.includes('#pricing'));
 let rest=restMock();await acc.handleAccount(rest,{...click(''),type:2,data:{name:'panel',options:[{name:'type',value:'account'}]}});assert.match(said(rest),/Only the bot owner/);assert.ok(!rest.calls.some(c=>c[0]==='post'&&c[1].endsWith('/messages')));
 rest=restMock();const forged=click('account:role:starter');forged.data.values=[adminRole];await acc.handleAccount(rest,forged);assert.match(said(rest),/Only the configured bot owner/);assert.equal(acc.planSettings().roles.starter,'');
 rest=restMock();await acc.handleAccount(rest,click('account:sync-toggle'));assert.equal(acc.planSettings().syncEnabled,false);
 rest=restMock();await acc.handleAccount(rest,{...click('account:stats'),guild_id:'999999999999999999'});assert.match(said(rest),/Use this panel in the Lithium server/);
});

test('plan roles must be safe, distinct, and below the bot',async()=>{
 const set=async(plan,role)=>{const rest=restMock(),i=click(`account:role:${plan}`,owner);i.data.values=[role];await acc.handleAccount(rest,i);return said(rest);};
 assert.match(await set('starter',adminRole),/no staff permissions/);assert.equal(acc.planSettings().roles.starter,'');
 assert.match(await set('starter',botRole),/no staff permissions/);
 assert.match(await set('starter',starter),/Starter role saved/);
 assert.match(await set('pro',starter),/Each plan needs its own role/);
 await set('pro',pro);await set('lifetime',lifetime);assert.deepEqual(acc.planSettings().roles,{starter,pro,lifetime});
 // A plan role that later gains Administrator is never handed out.
 guildRoles[1].permissions='8';assert.equal((await acc.safePlanRoles(restMock())).starter,'');guildRoles[1].permissions='0';
});

function backend(handler){const seen=[];global.fetch=async(url,init={})=>{const u=new URL(url);seen.push({path:u.pathname+u.search,method:init.method||'GET',body:init.body?JSON.parse(init.body):null});assert.equal(u.origin,'https://osavauxqnqfecpxahwgp.supabase.co');const out=await handler(u,init);return out instanceof Response?out:Response.json(out);};return seen;}
const owns=(u,init)=>u.pathname.endsWith('/rpc/find_user_by_discord_id')?[{user_id:JSON.parse(init.body).p_discord===customer?account:'99999999-2222-4333-8444-555555555555',discord_id:JSON.parse(init.body).p_discord}]:null;

test('redeem always uses the clicking member identity, maps DB errors, and is rate limited',async()=>{
 const seen=backend((u,init)=>owns(u,init)??(u.pathname.endsWith('/rpc/redeem_license_key')?new Response(JSON.stringify({code:'P0001',message:'KEY_USED'}),{status:400}):[]));
 const rest=restMock({[customer]:[]});const form={...click('account:redeem-form'),type:5,data:{custom_id:'account:redeem-form',components:[{component:{custom_id:'key',value:'LITH-ABCDE-FGHJK-LMNPQ-RSTUV'}}]}};
 await acc.handleAccount(rest,form);
 const redeem=seen.find(s=>s.path.endsWith('/rpc/redeem_license_key'));assert.deepEqual(redeem.body,{p_key:'LITH-ABCDE-FGHJK-LMNPQ-RSTUV',p_user:account,p_discord:customer});
 assert.match(said(rest),/already been redeemed/);assert.ok(!said(rest).includes('P0001'));
 const id='444444444444444444';for(let n=0;n<5;n++)assert.equal(acc.redeemAllowed(id),true);assert.equal(acc.redeemAllowed(id),false);assert.equal(acc.redeemAllowed(id,Date.now()+600001),true);
});

test('successful redeem grants exactly the plan role and records role sync',async()=>{
 const seen=backend((u,init)=>owns(u,init)??(u.pathname.endsWith('/rpc/redeem_license_key')?[{r_plan:'pro',r_expires_at:new Date(Date.now()+30*86400000).toISOString(),r_previous_plan:'starter'}]:[]));
 const user='555555555555555555';const rest=restMock({[user]:[starter]});
 const owned=(u,init)=>u.pathname.endsWith('/rpc/find_user_by_discord_id')?[{user_id:account,discord_id:JSON.parse(init.body).p_discord}]:null;
 global.fetch=(f=>async(url,init={})=>{const u=new URL(url);if(owned(u,init))return Response.json(owned(u,init));return f(url,init);})(global.fetch);
 await acc.handleAccount(rest,{...click('account:redeem-form',user),type:5,data:{custom_id:'account:redeem-form',components:[{component:{custom_id:'key',value:'LITH-ABCDE-FGHJK-LMNPQ-RSTUW'}}]}});
 assert.deepEqual(rest.members[user],[pro]);assert.match(said(rest),/Pro activated/);
 assert.ok(seen.some(s=>s.method==='PATCH'&&s.path.startsWith('/rest/v1/entitlements?user_id=eq.'+account)&&s.body.role_synced===true));
});

test('PC reset needs a fresh confirmation from the same member',async()=>{
 const seen=backend((u,init)=>owns(u,init)??(u.pathname.endsWith('/rpc/reset_hwid_for')?[{ok:true,next_reset_at:null,reason:null}]:[]));
 const user='666666666666666666';let rest=restMock();await acc.handleAccount(rest,click('account:reset',user));
 const nonce=said(rest).match(/account:reset-yes:([a-f0-9]+)/)[1];
 rest=restMock();await acc.handleAccount(rest,click(`account:reset-yes:${nonce}`,other));assert.match(said(rest),/Confirmation expired/);
 rest=restMock();await acc.handleAccount(rest,click('account:reset-yes:deadbeef',user));assert.match(said(rest),/Confirmation expired/);assert.ok(!seen.some(s=>s.path.endsWith('/rpc/reset_hwid_for')));
 await new Promise(r=>setTimeout(r,2600));rest=restMock();await acc.handleAccount(rest,click('account:reset',user));const fresh=said(rest).match(/account:reset-yes:([a-f0-9]+)/)[1];
 await new Promise(r=>setTimeout(r,2600));rest=restMock();await acc.handleAccount(rest,click(`account:reset-yes:${fresh}`,user));
 assert.ok(seen.some(s=>s.path.endsWith('/rpc/reset_hwid_for')));assert.match(said(rest),/PC link reset/);
 rest=restMock();await acc.handleAccount(rest,click(`account:reset-yes:${fresh}`,user));assert.match(said(rest),/Slow down|Confirmation expired/);
});

test('role sync removes ended plans, restores missing roles and skips the member scan without the intent',async()=>{
 const ended='777777777777777777',active='888888888888888888',stray='999999999999999998',u2='22222222-2222-4333-8444-555555555555',u3='33333333-2222-4333-8444-555555555555';
 const rest=restMock({[ended]:[pro],[active]:[],[stray]:[lifetime],__list403:true});
 const seen=backend(u=>{
  const p=u.pathname+u.search;
  if(p.includes('reminded_at=is.null'))return [];
  if(u.pathname.endsWith('/entitlements')&&p.includes('expires_at=lte.')&&!p.includes('role_synced'))return p.includes('select=user_id,discord_id,plan&')?[{user_id:u2,discord_id:ended,plan:'pro'}]:[{user_id:u2}];
  if(p.includes('role_synced=eq.false'))return [];
  if(p.includes('select=plan&discord_id=eq.'+active))return [{plan:'starter'}];
  if(p.includes('order=role_checked_at'))return [{user_id:u3,discord_id:active,plan:'starter',role_synced:false}];
  if(u.pathname.endsWith('/role_removals'))return [];
  return [];
 });
 const counts=await acc.runPlanSync(rest);
 assert.deepEqual(rest.members[ended],[]);assert.deepEqual(rest.members[active],[starter]);
 assert.equal(counts.removed,1);assert.equal(counts.restored,1);assert.match(counts.membersScan,/skipped \(403\)/);
 assert.ok(seen.some(s=>s.method==='DELETE'&&s.path.includes('user_id=eq.'+u2)));
 assert.ok(rest.calls.some(c=>c[0]==='post'&&c[1].endsWith('/users/@me/channels')));
});

test('tickets: brand-new accounts are blocked, verified-only is enforced, staff always pass',()=>{
 const fresh=String((BigInt(Date.now()-86400000-1420070400000)<<22n));
 assert.match(JSON.stringify(ticketAccessDenied({user:{id:fresh},roles:[],permissions:'0'})),/Account too new/);
 assert.equal(ticketAccessDenied({user:{id:fresh},roles:[],permissions:'8'}),null);
 assert.equal(ticketAccessDenied({user:{id:customer},roles:[],permissions:'0'}),null);
 store.data.globalSetup={...store.data.globalSetup,verifiedRole:starter};store.data.ticketAccess={verifiedOnly:true};
 assert.match(JSON.stringify(ticketAccessDenied({user:{id:customer},roles:[],permissions:'0'})),/Verify first/);
 assert.equal(ticketAccessDenied({user:{id:customer},roles:[starter],permissions:'0'}),null);
 store.data.ticketAccess={};
});


test('configured co-owner gets the owner controls while other members stay blocked',async()=>{
 const {isOwner}=await import('../src/settings.js');
 assert.equal(isOwner('805839629315604550'),true);
 assert.equal(isOwner(owner),true);
 assert.equal(isOwner(other),false);
 const rest=restMock(),i=click('account:role:starter','805839629315604550');i.data.values=[starter];
 await acc.handleAccount(rest,i);assert.match(said(rest),/Starter role saved/);
});

test('all authorized owners can open the full admin panel while outsiders stay blocked',async()=>{
 const {handleAdmin}=await import('../src/admin.js');
 for(const user of [owner,'805839629315604550','1431694210133786776',other]){
  const callbacks=[];
  await handleAdmin({post:async(_route,{body})=>callbacks.push(body)},{...click('admin:page:functions',user)});
  assert.equal(callbacks.length,1);
  assert.equal(callbacks[0].type,user===other?4:7);
  if(user!==other)assert.match(JSON.stringify(callbacks[0].data),/Accounts & plans/);
 }
});

test('sync refuses partial or duplicate role configuration without touching members or the backend',async()=>{
 const original=structuredClone(store.data.accountPlans);
 try{
  for(const roles of [{starter,pro:'',lifetime},{starter,pro:starter,lifetime}]){
   store.data.accountPlans={...original,roles};let requests=0;const rest=restMock({[customer]:[starter]});
   await assert.rejects(acc.runPlanSync(rest,{request:async()=>{requests++;return [];}}),/Incomplete plan roles/);
   assert.equal(requests,0);assert.ok(!rest.calls.some(c=>['put','delete'].includes(c[0])));
  }
 }finally{store.data.accountPlans=original;}
});

test('backend failure or malformed plan data never becomes permission to strip a role',async()=>{
 for(const mode of ['unavailable','malformed']){
  const rest=restMock({[customer]:[starter]});
  const request=async path=>{
   if(path.startsWith('entitlements?select=plan&')){
    if(mode==='unavailable')throw new Error('Backend unavailable');
    return [{plan:'unknown'}];
   }
   return [];
  };
  await assert.rejects(acc.runPlanSync(rest,{request}),/Backend unavailable|Invalid sync data/);
  assert.deepEqual(rest.members[customer],[starter]);assert.ok(!rest.calls.some(c=>c[0]==='delete'));
 }
});

test('a plan renewed after the expired snapshot is not removed or deleted',async()=>{
 const rest=restMock({[customer]:[pro]});let deletes=0;
 const request=async(path,init={})=>{
  if(init.method==='DELETE'){deletes++;return [];}
  if(path.includes('select=user_id,discord_id,plan&expires_at=lte.'))return [{user_id:account,discord_id:customer,plan:'pro'}];
  if(path.startsWith('entitlements?select=plan&'))return [{plan:'pro'}];
  return [];
 };
 await acc.runPlanSync(rest,{request});assert.equal(deletes,0);assert.deepEqual(rest.members[customer],[pro]);
});

test('granting a role rechecks permissions even after the sync initial validation',async()=>{
 const rest=restMock({[customer]:[]});guildRoles[1].permissions='8';
 try{assert.equal(await acc.giveRole(rest,customer,'starter',{starter,pro,lifetime}),'not_configured');assert.deepEqual(rest.members[customer],[]);}
 finally{guildRoles[1].permissions='0';}
});


test('verified-only tickets stay blocked if the configured verification role is missing',()=>{
 const previous=structuredClone(store.data.globalSetup||{}),access=store.data.ticketAccess;
 try{
  store.data.globalSetup={...previous,verifiedRole:''};store.data.ticketAccess={verifiedOnly:true};
  assert.match(JSON.stringify(ticketAccessDenied({user:{id:customer},roles:[],permissions:'0'})),/Support unavailable/);
  assert.equal(ticketAccessDenied({user:{id:'805839629315604550'},roles:[],permissions:'0'}),null);
 }finally{store.data.globalSetup=previous;store.data.ticketAccess=access;}
});
