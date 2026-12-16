import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
Object.assign(process.env,{DISCORD_TOKEN:'fake',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',CONFIG_MASTER_KEY:randomBytes(32).toString('base64')});
const {store}=await import('../src/settings.js'),{config}=await import('../src/config.js');
const {decodeRobloxVersions,fetchRobloxVersions,robloxUpdateCard,robloxUpdateMessage,checkRobloxUpdates,handleRobloxUpdates,robloxUpdatesAdmin,startRobloxUpdates,stopRobloxUpdates}=await import('../src/roblox-updates.js');
const saveOriginal=store.save,fetchOriginal=global.fetch;
after(async()=>{await stopRobloxUpdates();store.save=saveOriginal;global.fetch=fetchOriginal;});
const build=n=>'version-'+String(n).padStart(16,'a');
const row=(platform='Windows',n=1)=>({[platform]:build(n),[platform+'Date']:'12/8/2026, 5:00:13 PM UTC',[platform+'Response']:{version:'0.750.0.750204'+n,timestamp:1796749213}});
const current=(n=1)=>({...row('Windows',n),...row('Mac',n),Android:'2.744.1081',AndroidDate:'10/22/2026, 11:28:36 PM UTC',iOS:'2.749.1425',iOSDate:'12/3/2026, 4:59:14 PM UTC'});
const fetcher=data=>async()=>Response.json(data);
const alertRole='333333333333333333';
const state=()=>({panelMode:1,enabled:true,channel:'222222222222222222',platforms:['Windows'],upcoming:false,pingEveryone:true,upcomingRole:alertRole,seen:[],baselines:[]});
const interaction=(action,values)=>({id:'i',token:'fake',type:3,guild_id:config.guildId,member:{user:{id:config.ownerIds[0]}},data:{custom_id:'roblox:'+action,values}});
const ready=async route=>route.endsWith('/roles')?[{id:config.guildId,permissions:'216064'},{id:alertRole,permissions:'0',mentionable:true}]:route.includes('/members/')?{roles:[]}:{guild_id:config.guildId,type:0};
const restMock=()=>{
 const sent=[],edits=[],messages=new Map(),deleted=[];
 return {sent,edits,messages,deleted,
  get:async route=>{if(route.endsWith('/messages'))return [...messages.values()];if(route.includes('/messages/')){const m=messages.get(route.split('/').at(-1));if(!m){const e=new Error('Missing');e.status=404;throw e;}return m;}return ready(route);},
  post:async(route,{body})=>{if(!route.startsWith('/channels/'))return {id:'callback'};const id=String(500000000000000000n+BigInt(sent.length));sent.push(structuredClone(body));const m={...body,id,author:{id:config.appId}};messages.set(id,m);return m;},
  patch:async(route,{body})=>{if(route.startsWith('/channels/')){edits.push(structuredClone(body));const id=route.split('/').at(-1);messages.set(id,{...messages.get(id),...body});}return {};},
  delete:async route=>{const id=route.split('/').at(-1);deleted.push(id);messages.delete(id);},
 };
};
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
test('one panel is created quietly, edited in place and live changes trigger one separate everyone alert',async()=>{
 reset();const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});assert.equal(rest.sent.length,1);assert.deepEqual(rest.sent[0].allowed_mentions,{parse:[]});const panel=store.data.robloxUpdates.panel.message;
 await checkRobloxUpdates(rest,{fetcher:fetcher({...current(),...row('Mac',2)})});assert.equal(rest.sent.length,1);assert.equal(rest.edits.length,0);
 await checkRobloxUpdates(rest,{fetcher:fetcher(current(2))});assert.equal(rest.sent.length,2);assert.equal(rest.edits.length,1);assert.equal(store.data.robloxUpdates.panel.message,panel);assert.match(rest.sent[1].content,/@everyone/);assert.match(rest.sent[1].content,new RegExp(panel));assert.deepEqual(rest.sent[1].allowed_mentions,{parse:['everyone'],users:[],roles:[]});
 await checkRobloxUpdates(rest,{fetcher:fetcher(current(2))});assert.equal(rest.sent.length,2);assert.equal(rest.edits.length,1);assert.equal(store.data.robloxUpdates.pending,undefined);
});
test('upcoming alerts mention only the selected role; released builds remove the upcoming section',async()=>{
 reset();store.data.robloxUpdates.upcoming=true;const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});assert.doesNotMatch(JSON.stringify(rest.sent[0]),/Upcoming Roblox update/);
 const next=async url=>Response.json(url.endsWith('/future')?row('Windows',2):current());await checkRobloxUpdates(rest,{fetcher:next});assert.equal(rest.sent.length,2);assert.match(rest.sent[1].content,new RegExp('<@&'+alertRole+'>'));assert.ok(!rest.sent[1].content.includes('@everyone'));assert.deepEqual(rest.sent[1].allowed_mentions,{parse:[],users:[],roles:[alertRole]});assert.match(JSON.stringify(rest.edits.at(-1)),/Upcoming Roblox update/);
 await checkRobloxUpdates(rest,{fetcher:next});assert.equal(rest.sent.length,2);
 await checkRobloxUpdates(rest,{fetcher:fetcher(current(2))});assert.equal(rest.sent.length,3);assert.match(rest.sent[2].content,/@everyone/);assert.doesNotMatch(JSON.stringify(rest.edits.at(-1)),/Upcoming Roblox update/);assert.equal(store.data.robloxUpdates.panel.message,'500000000000000000');
});
test('disabled tracker never fetches or posts; missing selected platform cannot advance state',async()=>{
 reset();const rest=restMock();store.data.robloxUpdates.enabled=false;await checkRobloxUpdates(rest,{fetcher:async()=>{throw new Error('must not fetch');}});
 store.data.robloxUpdates.enabled=true;await assert.rejects(checkRobloxUpdates(rest,{fetcher:fetcher(row('Mac'))}));assert.deepEqual(store.data.robloxUpdates.baselines,[]);assert.equal(rest.sent.length,0);
});
test('storage failure before sending preserves prior state and prevents public delivery',async()=>{
 reset();const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});const before=structuredClone(store.data.robloxUpdates);
 store.save=async()=>{throw new Error('storage');};await assert.rejects(checkRobloxUpdates(rest,{fetcher:fetcher(current(2))}));assert.equal(rest.sent.length,1);assert.deepEqual(store.data.robloxUpdates,before);
});
test('uncertain panel creation pauses rather than duplicating; a confirmed nonce recovers the same panel',async()=>{
 reset();const rest=restMock(),post=rest.post;let created;
 rest.post=async(...args)=>{created=await post(...args);throw new Error('timeout after delivery');};await assert.rejects(checkRobloxUpdates(rest,{fetcher:fetcher(current())}));assert.equal(store.data.robloxUpdates.pending.kind,'panel');const pending=structuredClone(store.data.robloxUpdates.pending);
 const get=rest.get;rest.get=async route=>route.endsWith('/messages')?[{id:'fake',author:{id:'other'},nonce:pending.nonce}]:get(route);
 await checkRobloxUpdates(rest,{fetcher:fetcher(current())});assert.ok(store.data.robloxUpdates.pending);assert.match(JSON.stringify(robloxUpdatesAdmin()),/Delivery uncertain/);
 rest.get=get;rest.post=post;await checkRobloxUpdates(rest,{fetcher:fetcher(current())});assert.equal(rest.sent.length,1);assert.equal(store.data.robloxUpdates.panel.message,created.id);assert.equal(store.data.robloxUpdates.pending,undefined);
});
test('successful send followed by failed save retains durable pending intent for restart recovery',async()=>{
 reset();const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});let saves=0;store.save=async()=>{if(++saves===3)throw new Error('storage after notification');};
 await assert.rejects(checkRobloxUpdates(rest,{fetcher:fetcher(current(2))}));assert.equal(rest.sent.length,2);assert.equal(store.data.robloxUpdates.pending.kind,'notification');
 store.save=async()=>{};await checkRobloxUpdates(rest,{fetcher:fetcher(current(2))});assert.equal(rest.sent.length,2);assert.equal(rest.deleted.length,1);assert.equal(store.data.robloxUpdates.pending,undefined);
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
 const card=robloxUpdateCard(decodeRobloxVersions(current(),'current'));assert.deepEqual(card.allowed_mentions,{parse:[]});assert.equal(card.flags,32768);assert.equal(card.components.length,1);assert.equal(card.components[0].components[0].type,12);assert.match(card.components[0].components[0].items[0].description,/Roblox updated/);assert.equal(card.components[0].accent_color,0x2ecc71);assert.match(JSON.stringify(card),/<t:1796749213:R>/);assert.equal(card.components[0].components[2].accessory.label,'Download');assert.match(JSON.stringify(card),/https:\/\/setup.rbxcdn.com\/RobloxPlayerInstaller.exe/);assert.doesNotMatch(JSON.stringify(card),/WEAO|LITHIUM|compatibility|timestamp|footer/);assert.match(text,/Upcoming alert role/);
});
test('inspection posts nothing; enable baselines safely and repeated toggles reuse cached source',async()=>{
 reset();store.data.robloxUpdates.enabled=false;const rest=restMock(),realNow=Date.now;let count=0;Date.now=()=>realNow()+120000;
 global.fetch=async()=>{count++;return Response.json(current());};
 try{
  await handleRobloxUpdates(rest,interaction('check'));await handleRobloxUpdates(rest,interaction('check'));assert.equal(count,3);assert.equal(store.data.robloxUpdates.enabled,false);
  await handleRobloxUpdates(rest,interaction('toggle'));assert.equal(store.data.robloxUpdates.enabled,true);assert.ok(store.data.robloxUpdates.seen.includes('current:Windows:'+build(1)));
  await handleRobloxUpdates(rest,interaction('toggle'));assert.equal(store.data.robloxUpdates.enabled,false);
  await handleRobloxUpdates(rest,interaction('toggle'));assert.equal(store.data.robloxUpdates.enabled,true);assert.equal(count,3);assert.equal(rest.sent.length,1);assert.deepEqual(rest.sent[0].allowed_mentions,{parse:[]});
 }finally{Date.now=realNow;global.fetch=fetchOriginal;}
});

test('released and upcoming tests post exact public cards in the configured channel without alerts or state changes',async()=>{
 reset();store.data.robloxUpdates.enabled=false;store.data.robloxUpdates.upcoming=true;const before=structuredClone(store.data.robloxUpdates),realNow=Date.now;
 Date.now=()=>realNow()+300000;let requests=0;global.fetch=async url=>{requests++;return Response.json(url.endsWith('future')?row('Windows',2):current());};
 const rest=restMock(),responses=[],callbacks=[],post=rest.post;
 rest.post=async(route,options)=>{if(!route.startsWith('/channels/'))callbacks.push(options.body);return post(route,options);};
 rest.patch=async(route,{body})=>{assert.ok(route.startsWith('/webhooks/'));responses.push(body);};
 try{
  for(const action of ['test-released','test-upcoming'])await handleRobloxUpdates(rest,interaction(action));
  assert.equal(requests,2);assert.ok(callbacks.every(c=>c.type===6));assert.equal(rest.sent.length,2);
  for(const body of rest.sent){assert.equal(body.flags,32768);assert.deepEqual(body.allowed_mentions,{parse:[]});assert.doesNotMatch(JSON.stringify(body),/Private layout|preview|test message/i);}
  const records=[...decodeRobloxVersions(row('Windows',1),'current'),...decodeRobloxVersions(row('Windows',2),'future')];
  const expected=robloxUpdateCard(records).components;
  assert.deepEqual(rest.sent[0].components,expected);assert.deepEqual(rest.sent[1].components,expected);
  const automatic=restMock();store.data.robloxUpdates={...structuredClone(before),enabled:true};await checkRobloxUpdates(automatic,{records});assert.deepEqual(automatic.sent[0].components,rest.sent[0].components);store.data.robloxUpdates=structuredClone(before);
  assert.deepEqual(store.data.robloxUpdates,before);assert.equal(store.data.auditOutbox.length,0);
  await handleRobloxUpdates(rest,interaction('test-released'));assert.equal(rest.sent.length,2);assert.match(JSON.stringify(responses.at(-1)),/Wait a few seconds/);
  Date.now=()=>realNow()+320000;
  store.data.robloxUpdates.platforms=['iOS'];await handleRobloxUpdates(rest,interaction('test-upcoming'));assert.match(JSON.stringify(responses.at(-1)),/Select Windows or Mac/);assert.equal(requests,2);assert.equal(rest.sent.length,2);
  const unauthorized={...interaction('test-released'),member:{user:{id:'333333333333333333'}}};await handleRobloxUpdates(rest,unauthorized);assert.equal(callbacks.at(-1).type,4);assert.equal(callbacks.at(-1).data.flags,64);assert.equal(rest.sent.length,2);
  store.data.robloxUpdates.channel='';await handleRobloxUpdates(rest,interaction('test-released'));assert.equal(rest.sent.length,2);
 }finally{Date.now=realNow;global.fetch=fetchOriginal;}
});

test('simultaneous live and upcoming changes send separate correctly scoped notifications',async()=>{
 reset();store.data.robloxUpdates.upcoming=true;const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});
 await checkRobloxUpdates(rest,{fetcher:async url=>Response.json(url.endsWith('/future')?row('Windows',3):current(2))});
 assert.equal(rest.sent.length,3);assert.match(rest.sent[1].content,/@everyone/);assert.ok(!rest.sent[1].content.includes('<@&'));assert.ok(!rest.sent[2].content.includes('@everyone'));assert.deepEqual(rest.sent[2].allowed_mentions.roles,[alertRole]);
 await checkRobloxUpdates(rest,{fetcher:async url=>Response.json(url.endsWith('/future')?row('Windows',3):current(2))});assert.equal(rest.sent.length,3);
 assert.deepEqual(rest.deleted,['500000000000000001','500000000000000002']);
 assert.deepEqual([...rest.messages.keys()],[store.data.robloxUpdates.panel.message]);
});
test('failed cleanup retries both confirmed alerts after restart without re-pinging',async()=>{
 reset();store.data.robloxUpdates.upcoming=true;const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});
 const remove=rest.delete,changed=async url=>Response.json(url.endsWith('/future')?row('Windows',3):current(2));
 rest.delete=async()=>{throw new Error('offline');};
 await checkRobloxUpdates(rest,{fetcher:changed});
 store.data.robloxUpdates=structuredClone(store.data.robloxUpdates);
 assert.equal(store.data.robloxUpdates.alertCleanup.length,2);
 rest.delete=remove;await checkRobloxUpdates(rest,{fetcher:changed});
 assert.equal(rest.sent.length,3);assert.equal(rest.deleted.length,2);assert.deepEqual(store.data.robloxUpdates.alertCleanup,[]);
});
test('legacy cleanup requires the exact bot alert and preserves unrelated messages',async()=>{
 reset();const rest=restMock(),opts={fetcher:fetcher(current())};await checkRobloxUpdates(rest,opts);
 const {channel,panel}=store.data.robloxUpdates,message='600000000000000000';
 const content=`@everyone\n🟢 **Roblox updated** · Windows\nhttps://discord.com/channels/${config.guildId}/${channel}/${panel.message}`;
 for(const [id,text] of [[alertRole,content],[config.appId,'announcement'],[config.appId,content]]){
  rest.messages.set(message,{id:message,author:{id},content:text});store.data.robloxUpdates.lastPosted={channel,message};
  await checkRobloxUpdates(rest,opts);
  assert.equal(rest.messages.has(message),id!==config.appId||text!==content);
 }
 assert.deepEqual(rest.deleted,[message]);assert.equal(rest.sent.length,1);
});
test('deleted panels are recreated once without pinging for unchanged builds or editing another author',async()=>{
 reset();const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});const old=store.data.robloxUpdates.panel.message;rest.messages.delete(old);
 await checkRobloxUpdates(rest,{fetcher:fetcher(current())});assert.equal(rest.sent.length,2);assert.notEqual(store.data.robloxUpdates.panel.message,old);assert.ok(rest.sent.every(m=>!m.content));
 const panel=store.data.robloxUpdates.panel.message;rest.messages.get(panel).author.id='other';await assert.rejects(checkRobloxUpdates(rest,{fetcher:fetcher(current(2))}));assert.equal(rest.sent.length,2);assert.equal(rest.edits.length,0);
});
test('moving the panel removes only its previous owned message and creates a quiet replacement',async()=>{
 reset();const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});const old=store.data.robloxUpdates.panel.message;
 await handleRobloxUpdates(rest,interaction('channel',['444444444444444444']));assert.ok(store.data.robloxUpdates.retiredPanel);
 await checkRobloxUpdates(rest,{fetcher:fetcher(current())});assert.equal(rest.sent.length,2);assert.deepEqual(rest.deleted,[old]);assert.equal(store.data.robloxUpdates.panel.channel,'444444444444444444');assert.equal(store.data.robloxUpdates.retiredPanel,undefined);assert.ok(!rest.sent[1].content);
});
test('old announcement mode migrates quietly and reuses a saved owned message',async()=>{
 reset();const rest=restMock();const old=await rest.post('/channels/222222222222222222/messages',{body:{content:'Old version announcement'}});
 store.data.robloxUpdates={enabled:true,channel:'222222222222222222',platforms:['Windows'],upcoming:false,seen:[],baselines:['current:Windows'],lastPosted:{channel:'222222222222222222',message:old.id}};
 await checkRobloxUpdates(rest,{fetcher:fetcher(current())});assert.equal(rest.sent.length,1);assert.equal(rest.edits.length,1);assert.equal(store.data.robloxUpdates.panel.message,old.id);assert.equal(store.data.robloxUpdates.panelMode,1);assert.equal(store.data.robloxUpdates.upcoming,true);
});
test('everyone permission is required only for live everyone alerts; panel edits never ping',async()=>{
 reset();const rest=restMock();await checkRobloxUpdates(rest,{fetcher:fetcher(current())});const get=rest.get;
 rest.get=async route=>route.endsWith('/roles')?[{id:config.guildId,permissions:'84992'},{id:alertRole,permissions:'0',mentionable:true}]:get(route);
 await assert.rejects(checkRobloxUpdates(rest,{fetcher:fetcher(current(2))}));assert.equal(rest.sent.length,1);assert.equal(rest.edits.length,1);assert.deepEqual(rest.edits[0].allowed_mentions,{parse:[]});
 rest.get=get;await checkRobloxUpdates(rest,{fetcher:fetcher(current(2))});assert.equal(rest.sent.length,2);
 store.data.robloxUpdates.upcoming=true;await checkRobloxUpdates(rest,{fetcher:async url=>Response.json(url.endsWith('/future')?row('Windows',2):current(2))});
 rest.get=async route=>route.endsWith('/roles')?[{id:config.guildId,permissions:'84992'},{id:alertRole,permissions:'0',mentionable:true}]:get(route);
 await checkRobloxUpdates(rest,{fetcher:async url=>Response.json(url.endsWith('/future')?row('Windows',3):current(2))});assert.equal(rest.sent.length,3);assert.deepEqual(rest.sent[2].allowed_mentions,{parse:[],users:[],roles:[alertRole]});
});
test('upcoming-role selection rejects everyone and invalid roles and can be cleared safely',async()=>{
 reset();const rest=restMock();await handleRobloxUpdates(rest,interaction('role',[config.guildId]));assert.equal(store.data.robloxUpdates.upcomingRole,alertRole);
 await handleRobloxUpdates(rest,interaction('role',['999999999999999999']));assert.equal(store.data.robloxUpdates.upcomingRole,alertRole);
 await handleRobloxUpdates(rest,interaction('role',[]));assert.equal(store.data.robloxUpdates.upcomingRole,'');await handleRobloxUpdates(rest,interaction('role',[alertRole]));assert.equal(store.data.robloxUpdates.upcomingRole,alertRole);assert.equal(rest.sent.length,0);
});


test('current and upcoming builds use separate colored cards with compact platform details',()=>{
 const card=robloxUpdateCard([...decodeRobloxVersions(current(),'current'),...decodeRobloxVersions(row('Windows',2),'future')]);
 assert.equal(card.components.length,2);assert.equal(card.components[0].accent_color,0x2ecc71);assert.equal(card.components[1].accent_color,0xf1c40f);
 const live=card.components[0].components.filter(c=>c.type===9);
 assert.equal(live.length,4);assert.ok(live.every(s=>s.accessory.style===5&&s.accessory.label==='Download'));
 assert.match(live[0].components[0].content,/### Windows/);assert.match(live[0].components[0].content,/-# `version-/);assert.match(live[0].components[0].content,/\*\*Release\*\* `/);assert.match(live[0].components[0].content,/\*\*Date\*\* Released <t:/);
 assert.match(JSON.stringify(card.components[1]),/not live yet/);assert.match(JSON.stringify(card.components[1]),/Spotted <t:/);
 assert.ok(!card.components[1].components.some(c=>c.type===9));assert.deepEqual(card.allowed_mentions,{parse:[]});
 const released=robloxUpdateCard([...decodeRobloxVersions(row('Windows',2),'current'),...decodeRobloxVersions(row('Windows',2),'future')]);assert.equal(released.components.length,1);
});


test('test buttons never invent an upcoming section when future matches the released build',async()=>{
 reset();store.data.robloxUpdates.enabled=false;store.data.robloxUpdates.upcoming=true;
 const realNow=Date.now;Date.now=()=>realNow()+500000;global.fetch=async()=>Response.json(current());
 try{
  const rest=restMock();for(const action of ['test-released','test-upcoming'])await handleRobloxUpdates(rest,interaction(action));
  assert.equal(rest.sent.length,2);assert.equal(rest.sent[0].components.length,1);assert.deepEqual(rest.sent[0].components,rest.sent[1].components);
 }finally{Date.now=realNow;global.fetch=fetchOriginal;}
});


test('original owner artwork is an unchanged banner and all live data stays in native text underneath',()=>{
 const records=decodeRobloxVersions(row(),'current'),payload=robloxUpdateMessage(records);
 assert.equal(payload.files.length,1);assert.equal(payload.files[0].data.readUInt32BE(16),2172);assert.equal(payload.files[0].data.readUInt32BE(20),724);
 assert.equal(createHash('sha256').update(payload.files[0].data).digest('hex'),'9774e82fb3b69b191e610291f0bb46b7df069b39beee0fc2aaf63e7796c0fe8f');
 const components=payload.body.components[0].components;
 assert.equal(components[0].items[0].media.url,'attachment://'+payload.files[0].name);
 assert.equal(payload.body.attachments[0].filename,payload.files[0].name);
 assert.equal(components[2].type,9);assert.equal(components[2].components[0].type,10);
 assert.match(components[2].components[0].content,/Release.*0\.750/);assert.match(components[2].components[0].content,/Date.*<t:/);assert.equal(components[2].accessory.label,'Download');
 const changed=robloxUpdateMessage(decodeRobloxVersions(row('Windows',2),'current'));assert.equal(changed.files[0].data,payload.files[0].data);assert.notDeepEqual(changed.body.components,payload.body.components);
});
