import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
Object.assign(process.env,{DISCORD_TOKEN:'fake',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',CONFIG_MASTER_KEY:randomBytes(32).toString('base64')});
const {store}=await import('../src/settings.js'),{config}=await import('../src/config.js');
const {decodeRobloxVersions,fetchRobloxVersions,robloxUpdateCard,checkRobloxUpdates,handleRobloxUpdates,robloxUpdatesAdmin,startRobloxUpdates,stopRobloxUpdates}=await import('../src/roblox-updates.js');
const saveOriginal=store.save,fetchOriginal=global.fetch;
after(async()=>{await stopRobloxUpdates();store.save=saveOriginal;global.fetch=fetchOriginal;});
const build=n=>'version-'+String(n).padStart(16,'a');
const row=(platform='Windows',n=1)=>({[platform]:build(n),[platform+'Date']:'12/8/2026, 5:00:13 PM UTC',[platform+'Response']:{version:'0.750.0.750204'+n,timestamp:1796749213}});
const current=(n=1)=>({...row('Windows',n),...row('Mac',n),Android:'2.744.1081',AndroidDate:'10/22/2026, 11:28:36 PM UTC',iOS:'2.749.1425',iOSDate:'12/3/2026, 4:59:14 PM UTC'});
const fetcher=data=>async()=>Response.json(data);
const state=()=>({enabled:true,channel:'222222222222222222',platforms:['Windows'],upcoming:false,seen:[],baselines:[]});
const interaction=(action,values)=>({id:'i',token:'fake',type:3,guild_id:config.guildId,member:{user:{id:config.ownerIds[0]}},data:{custom_id:'roblox:'+action,values}});
const ready=async route=>route.endsWith('/roles')?[{id:config.guildId,permissions:'84992'}]:route.includes('/members/')?{roles:[]}:{guild_id:config.guildId,type:0};
const restMock=()=>{const sent=[];return {sent,get:ready,post:async(route,{body})=>{if(route.startsWith('/channels/'))sent.push(body);return {id:'m'};},patch:async()=>{}};};
function reset(){store.data.robloxUpdates=state();store.data.auditOutbox=[];store.save=async()=>{};}

test('decodes documented desktop/mobile versions and rejects malformed or injected data',()=>{
 const records=decodeRobloxVersions(current(),'current');assert.equal(records.length,4);assert.equal(records[0].version,'0.750.0.7502041');assert.equal(records[2].version,'2.744.1081');
 for(const feed of ['future','past'])assert.equal(decodeRobloxVersions(row(),feed)[0].feed,feed);
 for(const data of [null,[],{},row('Windows','@everyone'),{...row(),WindowsResponse:{version:'<@123>',timestamp:1796749213}},{...row(),WindowsResponse:{version:'1.2.3',timestamp:'1796749213'}},{Windows:build(1),WindowsDate:'bad'}])assert.throws(()=>decodeRobloxVersions(data,'current'));
 assert.throws(()=>decodeRobloxVersions(current(),'evil'));
});
test('pinned API uses required user agent, bounds data, rejects redirects and respects rate limits',async()=>{
 let seen;await fetchRobloxVersions('future',async(url,init)=>{seen={url,init};return Response.json(row());});
 assert.equal(seen.url,'https://weao.xyz/api/versions/future');assert.equal(seen.init.headers['User-Agent'],'WEAO-3PService');assert.equal(seen.init.redirect,'error');assert.ok(seen.init.signal);
 await assert.rejects(fetchRobloxVersions('evil'));
 await assert.rejects(fetchRobloxVersions('current',async()=>new Response('x'.repeat(65537))));
 await assert.rejects(fetchRobloxVersions('current',async()=>Response.json({rateLimitInfo:{remainingTime:900}},{status:429})),e=>e.retryAfter===900);
 await assert.rejects(fetchRobloxVersions('current',async()=>new Response('bad',{status:503})));
});
test('first enabled check skips existing builds; only selected platform changes are posted once',async()=>{
 reset();const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});assert.equal(rest.sent.length,0);
 await checkRobloxUpdates(rest,{fetcher:fetcher({...current(),...row('Mac',2)})});assert.equal(rest.sent.length,0);
 await checkRobloxUpdates(rest,{fetcher:fetcher(current(2))});assert.equal(rest.sent.length,1);assert.equal(rest.sent[0].components.length,1);assert.match(JSON.stringify(rest.sent[0]),/Windows/);assert.doesNotMatch(JSON.stringify(rest.sent[0]),/Mac/);
 await checkRobloxUpdates(rest,{fetcher:fetcher(current(2))});assert.equal(rest.sent.length,1);assert.equal(rest.sent[0].nonce.length,24);assert.equal(rest.sent[0].enforce_nonce,true);assert.equal(store.data.robloxUpdates.pending,undefined);
});
test('newly selected platforms baseline quietly and upcoming builds stay labelled separately',async()=>{
 reset();const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});store.data.robloxUpdates.platforms=['Windows','Mac'];store.data.robloxUpdates.upcoming=true;
 await checkRobloxUpdates(rest,{fetcher:async url=>Response.json(url.endsWith('/future')?{...row('Windows',2),...row('Mac',2)}:current())});assert.equal(rest.sent.length,0);
 await checkRobloxUpdates(rest,{fetcher:async url=>Response.json(url.endsWith('/future')?{...row('Windows',3),...row('Mac',3)}:current())});assert.equal(rest.sent.length,1);assert.equal(rest.sent[0].components[0].components[0].content,'# Upcoming Roblox update');assert.match(JSON.stringify(rest.sent[0]),/Upcoming/);
});
test('disabled tracker never fetches or posts; missing selected platform cannot advance state',async()=>{
 reset();const rest=restMock();store.data.robloxUpdates.enabled=false;await checkRobloxUpdates(rest,{fetcher:async()=>{throw new Error('must not fetch');}});
 store.data.robloxUpdates.enabled=true;await assert.rejects(checkRobloxUpdates(rest,{fetcher:fetcher(row('Mac'))}));assert.deepEqual(store.data.robloxUpdates.baselines,[]);assert.equal(rest.sent.length,0);
});
test('storage failure before sending preserves prior state and prevents public delivery',async()=>{
 reset();const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});const before=structuredClone(store.data.robloxUpdates);
 store.save=async()=>{throw new Error('storage');};await assert.rejects(checkRobloxUpdates(rest,{fetcher:fetcher(current(2))}));assert.equal(rest.sent.length,0);assert.deepEqual(store.data.robloxUpdates,before);
});
test('ambiguous delivery pauses, then recovers only a matching bot-authored nonce without resending',async()=>{
 reset();const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});rest.post=async()=>{throw new Error('timeout');};await assert.rejects(checkRobloxUpdates(rest,{fetcher:fetcher(current(2))}));const pending=structuredClone(store.data.robloxUpdates.pending);assert.ok(pending);
 rest.get=async()=>[{id:'fake',author:{id:'other'},nonce:pending.nonce}];await checkRobloxUpdates(rest,{fetcher:fetcher(current(2))});assert.ok(store.data.robloxUpdates.pending);assert.match(JSON.stringify(robloxUpdatesAdmin()),/Delivery uncertain/);
 rest.get=async()=>[{id:'found',author:{id:config.appId},nonce:pending.nonce}];await checkRobloxUpdates(rest,{fetcher:fetcher(current(2))});assert.equal(store.data.robloxUpdates.pending,undefined);assert.equal(store.data.robloxUpdates.lastPosted.message,'found');
});
test('successful send followed by failed save retains durable pending intent for restart recovery',async()=>{
 reset();const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});let saves=0;store.save=async()=>{if(++saves===2)throw new Error('storage after send');};
 await assert.rejects(checkRobloxUpdates(rest,{fetcher:fetcher(current(2))}));assert.equal(rest.sent.length,1);assert.ok(store.data.robloxUpdates.pending);
 const nonce=store.data.robloxUpdates.pending.nonce;store.save=async()=>{};rest.get=async()=>[{id:'recovered',nonce,author:{id:config.appId}}];await checkRobloxUpdates(rest,{fetcher:fetcher(current(2))});assert.equal(rest.sent.length,1);assert.equal(store.data.robloxUpdates.pending,undefined);
});
test('controls reject non-owners, cross-server interactions, foreign channels and invalid platform input',async()=>{
 reset();const rest=restMock();const original=structuredClone(store.data.robloxUpdates);
 for(const change of [{guild_id:'other'},{member:{user:{id:'333333333333333333'}}}]){let response;rest.post=async(route,{body})=>{response=body;};await handleRobloxUpdates(rest,{...interaction('toggle'),...change});assert.equal(response.data.flags,64);assert.deepEqual(store.data.robloxUpdates,original);}
 const owned=restMock();owned.get=async()=>({guild_id:'other',type:0});await handleRobloxUpdates(owned,interaction('channel',['222222222222222222']));assert.deepEqual(store.data.robloxUpdates,original);
 await handleRobloxUpdates(restMock(),interaction('platforms',['unknown']));assert.deepEqual(store.data.robloxUpdates,original);
});
test('labelled channel/platform setup stays in the panel, posts nothing and audits configuration',async()=>{
 reset();const rest=restMock();await handleRobloxUpdates(rest,interaction('channel',['444444444444444444']));await handleRobloxUpdates(rest,interaction('platforms',['Windows','iOS']));
 assert.equal(rest.sent.length,0);assert.equal(store.data.robloxUpdates.channel,'444444444444444444');assert.deepEqual(store.data.robloxUpdates.platforms,['Windows','iOS']);assert.equal(store.data.auditOutbox.length,2);
 const text=JSON.stringify(robloxUpdatesAdmin());assert.match(text,/Roblox updates channel/);assert.match(text,/Tracked platforms/);assert.match(text,/Upcoming: Off/);assert.ok(!text.includes('custom_id":"updates:'));
 const card=robloxUpdateCard(decodeRobloxVersions(current(),'current'));assert.deepEqual(card.allowed_mentions,{parse:[]});assert.equal(card.flags,32768);assert.equal(card.components[0].components[0].content,'# Roblox updated');assert.match(card.components[0].components[2].content,/<t:1796749213:R>/);assert.match(card.components[0].components[2].content,/Live/);assert.doesNotMatch(card.components[2].components[2].content,/Version hash/);assert.doesNotMatch(JSON.stringify(card),/WEAO|LITHIUM|compatibility|timestamp|footer/);
});
test('inspection posts nothing; enable baselines safely and repeated toggles reuse cached source',async()=>{
 reset();store.data.robloxUpdates.enabled=false;const rest=restMock(),realNow=Date.now;let count=0;Date.now=()=>realNow()+120000;
 global.fetch=async()=>{count++;return Response.json(current());};
 try{
  await handleRobloxUpdates(rest,interaction('check'));await handleRobloxUpdates(rest,interaction('check'));assert.equal(count,3);assert.equal(store.data.robloxUpdates.enabled,false);
  await handleRobloxUpdates(rest,interaction('toggle'));assert.equal(store.data.robloxUpdates.enabled,true);assert.ok(store.data.robloxUpdates.seen.includes('current:Windows:'+build(1)));
  await handleRobloxUpdates(rest,interaction('toggle'));assert.equal(store.data.robloxUpdates.enabled,false);
  await handleRobloxUpdates(rest,interaction('toggle'));assert.equal(store.data.robloxUpdates.enabled,true);assert.equal(count,3);assert.equal(rest.sent.length,0);
 }finally{Date.now=realNow;global.fetch=fetchOriginal;}
});

test('released and upcoming tests are private exact-card previews and never change settings or post publicly',async()=>{
 reset();store.data.robloxUpdates.enabled=false;const before=structuredClone(store.data.robloxUpdates),realNow=Date.now;
 Date.now=()=>realNow()+300000;let requests=0;global.fetch=async url=>{requests++;return Response.json(row('Windows',url.endsWith('future')?2:1));};
 const responses=[],callbacks=[],rest={post:async(route,{body})=>{assert.ok(!route.startsWith('/channels/'));callbacks.push(body);},patch:async(route,{body})=>{assert.ok(route.startsWith('/webhooks/'));responses.push(body);}};
 try{
  for(const action of ['test-released','test-upcoming'])await handleRobloxUpdates(rest,interaction(action));
  assert.equal(requests,2);assert.ok(callbacks.every(c=>c.type===5&&c.data.flags===64));assert.ok(responses.every(r=>r.flags===(32768|64)));
  assert.deepEqual(responses[0].components,robloxUpdateCard(decodeRobloxVersions(row('Windows',1),'current')).components);
  assert.deepEqual(responses[1].components,robloxUpdateCard(decodeRobloxVersions(row('Windows',2),'future')).components);
  assert.deepEqual(store.data.robloxUpdates,before);assert.equal(store.data.auditOutbox.length,0);
  store.data.robloxUpdates.platforms=['iOS'];await handleRobloxUpdates(rest,interaction('test-upcoming'));assert.match(responses.at(-1).content,/Select Windows or Mac/);assert.equal(requests,2);
  const ui=JSON.stringify(robloxUpdatesAdmin());assert.match(ui,/Test released/);assert.match(ui,/Test upcoming/);
  const unauthorized={...interaction('test-released'),member:{user:{id:'333333333333333333'}}};await handleRobloxUpdates(rest,unauthorized);assert.equal(callbacks.at(-1).type,4);assert.equal(callbacks.at(-1).data.flags,64);assert.equal(requests,2);
 }finally{Date.now=realNow;global.fetch=fetchOriginal;}
});
