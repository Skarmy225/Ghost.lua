import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
Object.assign(process.env,{DISCORD_TOKEN:'fake',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',CONFIG_MASTER_KEY:randomBytes(32).toString('base64')});
const {store}=await import('../src/settings.js');
const {config}=await import('../src/config.js');
const {presencePayload,validatePresenceText,handlePresence,startPresence,stopPresence}=await import('../src/presence.js');
const {decodeReleases,fetchReleases,releaseCard,checkReleases,handleReleaseUpdates,releaseUpdatesAdmin}=await import('../src/release-updates.js');
const release=(version='1.0.0')=>({version,date:'2026-12-05',title:'Lithium update',items:['Changes for customers']});
const feed=rows=>'window.LITHIUM_CHANGELOG = '+JSON.stringify(rows)+';';
const fetcher=rows=>async()=>new Response(feed(rows));
const owner={id:'i',token:'fake',type:3,guild_id:config.guildId,member:{user:{id:config.ownerIds[0]}},data:{custom_id:'updates:channel',values:['222222222222222222']}};
const readyChannel=async route=>route.endsWith('/roles')?[{id:config.guildId,permissions:'84992'}]:route.includes('/members/')?{roles:[]}:{guild_id:config.guildId,type:0};

test('release feed is bounded data and never executable JavaScript',async()=>{
 assert.deepEqual(decodeReleases(feed([release()])),[release()]);
 for(const source of ['alert(1)',feed([release()])+';throw new Error()',"window.LITHIUM_CHANGELOG = [{version:'1'}];",feed([release(),release()]),feed([{...release(),date:'2026-02-31'}]),feed([{...release(),version:'<@everyone>'}])])assert.throws(()=>decodeReleases(source));
 await assert.rejects(fetchReleases(async()=>new Response('x'.repeat(65537))));
 await assert.rejects(fetchReleases(async()=>new Response('bad',{status:503})));
 const card=releaseCard({...release(),items:['@everyone <@123> **test**']});
 assert.deepEqual(card.allowed_mentions,{parse:[]});assert.match(card.embeds[0].description,/\\\*\\\*test/);
});

test('grouped website release catches up once and owner preview uses the same public card without changing history',async()=>{
 const grouped={version:'1.0.3',date:'2026-12-05',title:'Update Changelog',groups:[{name:'UI & Interface',items:['New home']},{name:'Core',items:['Fixed **bugs**']}]};
 const rows=[grouped,{...release(),date:'2026-11-28'}];
 assert.throws(()=>decodeReleases(feed([{...grouped,groups:[{name:'Bad',items:[null]}]}])));
 const save=store.save,original=global.fetch,posts=[];
 const rest={get:readyChannel,patch:async()=>{},post:async(route,{body})=>{
  if(route.startsWith('/channels/'))posts.push({route,body});
  return {id:'123'};
 }};
 try{
  global.fetch=fetcher(rows);store.save=async()=>{};
  store.data.releaseUpdates={enabled:true,channel:owner.data.values[0],seen:['1.0.0'],initialized:true};
  const preview={...owner,channel_id:'444444444444444444',data:{custom_id:'updates:test'}};
  await handleReleaseUpdates(rest,{...preview,guild_id:'333333333333333333'});
  await handleReleaseUpdates(rest,{...preview,channel_id:undefined});
  assert.equal(posts.length,0);
  await handleReleaseUpdates(rest,preview);await handleReleaseUpdates(rest,preview);
  assert.equal(posts.length,1);assert.deepEqual(store.data.releaseUpdates.seen,['1.0.0']);
  await checkReleases(rest);await checkReleases(rest);
  assert.equal(posts.length,2);
  assert.equal(posts[0].route,'/channels/'+preview.channel_id+'/messages');
  assert.equal(posts[1].route,'/channels/'+owner.data.values[0]+'/messages');
  const {nonce,enforce_nonce,...card}=posts[1].body;
  assert.deepEqual(posts[0].body,card);
  assert.match(card.embeds[0].description,/UI & Interface.*New home.*Core.*Fixed/s);
  assert.deepEqual(card.allowed_mentions.parse,[]);
 }finally{global.fetch=original;store.save=save;delete store.data.releaseUpdates;}
});

test('first enabled check baselines history, then posts once and survives restart',async()=>{
 const save=store.save;store.save=async()=>{};store.data.releaseUpdates={enabled:true,channel:'222222222222222222',seen:[],initialized:false};
 const sent=[];const rest={get:readyChannel,post:async(route,{body})=>{sent.push(body);return {id:'m'};}};
 try{
  await checkReleases(rest,{fetcher:fetcher([release()])});assert.equal(sent.length,0);
  await checkReleases(rest,{fetcher:fetcher([release(),release('1.1.0')])});assert.equal(sent.length,1);assert.equal(sent[0].enforce_nonce,true);assert.equal(sent[0].nonce.length,24);
  await checkReleases(rest,{fetcher:fetcher([release(),release('1.1.0')])});assert.equal(sent.length,1);
  assert.deepEqual(store.data.releaseUpdates.seen,['1.0.0','1.1.0']);
 }finally{store.save=save;delete store.data.releaseUpdates;}
});

test('failed save prevents posting; ambiguous delivery is reconciled without resending',async()=>{
 const save=store.save;let sent=0;store.data.releaseUpdates={enabled:true,channel:'222222222222222222',seen:[],initialized:true};
 const rest={get:readyChannel,post:async()=>{sent++;throw new Error('timeout');}};
 try{
  store.save=async()=>{throw new Error('storage');};await assert.rejects(checkReleases(rest,{fetcher:fetcher([release()])}));assert.equal(sent,0);assert.equal(store.data.releaseUpdates.pending,undefined);
  store.save=async()=>{};await assert.rejects(checkReleases(rest,{fetcher:fetcher([release()])}));assert.equal(sent,1);
  rest.get=async()=>[];await checkReleases(rest,{fetcher:fetcher([release()])});assert.equal(sent,1);assert.ok(store.data.releaseUpdates.pending);assert.match(JSON.stringify(releaseUpdatesAdmin()),/uncertain/);
  rest.get=async()=>[{id:'m',author:{id:config.appId},nonce:store.data.releaseUpdates.pending.nonce}];
  await checkReleases(rest,{fetcher:fetcher([release()])});assert.equal(sent,1);assert.equal(store.data.releaseUpdates.pending,undefined);assert.deepEqual(store.data.releaseUpdates.seen,['1.0.0']);
 }finally{store.save=save;delete store.data.releaseUpdates;}
});

test('unauthorized and cross-server interactions cannot change settings',async()=>{
 const posts=[],rest={post:async(route,body)=>posts.push(body)};
 for(const handler of [handleReleaseUpdates,handlePresence]){
  const prefix=handler===handlePresence?'presence:mode':'updates:on';
  for(const i of [{...owner,member:{user:{id:'999999999999999999'}}},{...owner,guild_id:'999999999999999999'}]){
   await handler(rest,{...i,data:{custom_id:prefix,values:['off']}});assert.equal(posts.at(-1).body.data.flags,64);
  }
 }
 assert.equal(store.data.releaseUpdates,undefined);assert.equal(store.data.presence,undefined);
});

test('channel setup rejects foreign channels and enables no public posting',async()=>{
 const save=store.save;store.save=async()=>{};let publicPosts=0;
 const rest={post:async route=>{if(route.includes('/channels/'))publicPosts++;},get:async()=>({guild_id:'wrong',type:0}),patch:async()=>{}};
 try{
  await handleReleaseUpdates(rest,owner);assert.equal(store.data.releaseUpdates,undefined);
  rest.get=readyChannel;await handleReleaseUpdates(rest,owner);
  assert.equal(store.data.releaseUpdates.channel,owner.data.values[0]);assert.equal(store.data.releaseUpdates.enabled,false);assert.equal(publicPosts,0);
 }finally{store.save=save;delete store.data.releaseUpdates;}
});

test('presence payload has no fake live counts and updates are bounded',async()=>{
 assert.equal(presencePayload({mode:'off'}).d.activities.length,0);
 assert.equal(presencePayload({mode:'custom',text:'Ask support'}).d.activities[0].state,'Ask support');
 assert.notEqual(presencePayload({mode:'rotating'},0).d.activities[0].state,presencePayload({mode:'rotating'},1).d.activities[0].state);
 for(const value of ['','x'.repeat(101),'@everyone','<@123>','hidden\u202Etext'])assert.throws(()=>validatePresenceText(value));
 const save=store.save;store.save=async()=>{};const sent=[];
 const rest={post:async()=>{},patch:async()=>{}};
 try{
  store.data.presence={mode:'custom',text:'Ask support'};
  startPresence({getShardIds:async()=>[0],send:async(shard,payload)=>sent.push(payload)});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(sent.length,1);
  await handlePresence(rest,{...owner,data:{custom_id:'presence:mode',values:['off']}});
  assert.equal(store.data.presence.mode,'off');assert.equal(sent.length,1);
 }finally{await stopPresence();store.save=save;delete store.data.presence;}
});
