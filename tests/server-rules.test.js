import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
Object.assign(process.env,{DISCORD_TOKEN:'fake',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',CONFIG_MASTER_KEY:randomBytes(32).toString('base64')});
const {store}=await import('../src/settings.js');
const {config}=await import('../src/config.js');
const {parseRules,rulesCard,rulesAdmin,handleRules,publishRules}=await import('../src/server-rules.js');
const channel='222222222222222222',admin='333333333333333333';
const base={id:'i',token:'fake',type:3,guild_id:config.guildId,channel_id:admin,member:{user:{id:config.ownerIds[0]}},message:{id:'admin-message'}};
const sample='# Community rules\n\n## Respect\n1. **Be respectful.** No harassment.\n2. Do not share private information.\n\n## Keep it useful\n- No spam or unsolicited advertising.\n- Ask for support in a ticket.';
const control=(id,extra={})=>({...base,data:{custom_id:`rules:${id}`,...extra}});
const read=async route=>route.endsWith('/roles')?[{id:config.guildId,permissions:'68608'}]:route.includes('/members/')?{roles:[]}:route.endsWith('/messages/published')?{author:{id:config.appId}}:{guild_id:config.guildId,type:0};
const walk=cs=>(cs??[]).flatMap(c=>[c,...walk(c.components)]);
async function preview(rest){let result;const original=rest.post;rest.post=async(route,req)=>{result=req.body;return original(route,req);};await handleRules(rest,control('preview'));rest.post=original;return walk(result.data.components).find(c=>c.custom_id?.startsWith('rules:publish:')).custom_id.slice(6);}

test('rules receive branded layout and numbering without rewriting uploaded wording',()=>{
 const draft=parseRules(Buffer.from(sample)),card=rulesCard(draft);
 assert.equal(draft.title,'Community rules');assert.equal(draft.blocks.filter(b=>b.kind==='rule').length,4);
 const rendered=JSON.stringify(card);assert.match(rendered,/\*\*01\*\*  \*\*Be respectful\.\*\* No harassment\./);assert.match(rendered,/### Respect/);assert.match(rendered,/### Keep it useful/);assert.match(rendered,/\*\*04\*\*  Ask for support in a ticket\./);
 assert.equal(card.flags,32768);assert.equal(card.components[0].accent_color,config.brandColor);assert.deepEqual(card.allowed_mentions,{parse:[]});assert(walk(card.components).length<40);
 assert.equal(parseRules(Buffer.from('Server rules\r\n\r\nRespect everyone.')).blocks[0].body,'Respect everyone.');
 assert.equal(parseRules(Buffer.from('1. Main rule\n  - Supporting detail')).blocks.length,1);
 for(const value of [Buffer.from(''),Buffer.from('MZbad'),Buffer.from([255,254,1]),Buffer.from('# Rules'),Buffer.from('hidden\u202Etext'),Buffer.from('x'.repeat(16001)),Buffer.from('long '.repeat(1000))])assert.throws(()=>parseRules(value));
});

test('only owner in configured guild can use controls, including forged submits',async()=>{
 let result;const rest={post:async(route,req)=>{result=req.body;}};
 for(const custom_id of ['rules:upload','rules:publish:forged','rules:channel','rules:upload-form:forged'])for(const i of [{...base,member:{user:{id:'999999999999999999'}}},{...base,guild_id:'999999999999999999'}]){
  await handleRules(rest,{...i,data:{custom_id}});assert.equal(result.data.flags,64);assert.match(result.data.content,/owner/);
 }
 assert.equal(store.data.serverRules,undefined);
});

test('upload fetches only resolved CDN text file, saves draft and never publishes',async()=>{
 const save=store.save,fetch=globalThis.fetch;store.save=async()=>{};let response,publicPosts=0,fetches=0;
 const rest={post:async(route,req)=>{response=req.body;if(route.includes('/channels/'))publicPosts++;},patch:async()=>{},delete:async()=>{}};
 try{
  await handleRules(rest,control('upload'));assert.equal(response.type,9);assert.equal(response.data.components[0].component.type,19);
  const custom_id=response.data.custom_id;
  globalThis.fetch=async()=>{fetches++;return new Response(sample);};
  const submit={...base,type:5,data:{custom_id,components:[{component:{custom_id:'file',values:['f']}}],resolved:{attachments:{f:{filename:'rules.md',size:Buffer.byteLength(sample),url:'https://cdn.discordapp.com/ephemeral-attachments/1/2/rules.md'}}}}};
  await handleRules(rest,submit);assert.equal(store.data.serverRules.draft.title,'Community rules');assert.equal(publicPosts,0);assert.equal(fetches,1);
  await handleRules(rest,submit);assert.equal(fetches,1); // one-use form
  await handleRules(rest,control('upload'));const forbidden={...submit,data:{...submit.data,custom_id:response.data.custom_id,resolved:{attachments:{f:{filename:'rules.md',size:10,url:'https://example.com/rules.md'}}}}};
  const old=store.data.serverRules.draft.hash;await handleRules(rest,forbidden);assert.equal(fetches,1);assert.equal(store.data.serverRules.draft.hash,old);
 }finally{store.save=save;globalThis.fetch=fetch;delete store.data.serverRules;}
});

test('preview is the publish layout, is bound to draft, channel, actor and expires after use',async()=>{
 const save=store.save;store.save=async()=>{};let sent=0,card;
 store.data.serverRules={draft:parseRules(Buffer.from(sample)),channel};
 const rest={get:read,post:async(route,req)=>{if(req.body.type===7)card=req.body.data;if(route.includes('/channels/')){sent++;return {id:'published'};}},patch:async()=>{}};
 try{
  const action=await preview(rest);assert.equal(sent,0);assert.deepEqual(card.components[0],rulesCard(store.data.serverRules.draft).components[0]);
  await handleRules(rest,{...control(action),channel_id:'wrong'});assert.equal(sent,0);
  await handleRules(rest,control(action));assert.equal(sent,1);assert.equal(store.data.serverRules.published.message,'published');
  await handleRules(rest,control(action));assert.equal(sent,1);
  const stale=await preview(rest);store.data.serverRules.draft=parseRules(Buffer.from('Changed rule.'));await handleRules(rest,control(stale));assert.equal(sent,1);
 }finally{store.save=save;delete store.data.serverRules;}
});

test('publishing updates the existing owned message and cannot touch another bot message',async()=>{
 const save=store.save;store.save=async()=>{};let posts=0,patches=0;
 store.data.serverRules={draft:parseRules(Buffer.from('Stay respectful.')),channel,published:{channel,message:'published',hash:'old'}};
 const expected=()=>({hash:store.data.serverRules.draft.hash,destination:channel,published:'published'});
 const rest={get:read,post:async()=>{posts++;},patch:async()=>{patches++;}};
 try{
  await publishRules(rest,expected());assert.equal(posts,0);assert.equal(patches,1);assert.equal(store.data.serverRules.published.hash,store.data.serverRules.draft.hash);
  rest.get=async route=>route.endsWith('/messages/published')?{author:{id:'wrong'}}:read(route);await assert.rejects(publishRules(rest,expected()));assert.equal(patches,1);
  rest.get=async route=>route.endsWith('/roles')?[]:read(route);await assert.rejects(publishRules(rest,expected()));assert.equal(patches,1);
 }finally{store.save=save;delete store.data.serverRules;}
});

test('save failure blocks first publish and interrupted delivery is never blindly duplicated',async()=>{
 const save=store.save;let posts=0;store.data.serverRules={draft:parseRules(Buffer.from('Keep it useful.')),channel};
 const expected=()=>({hash:store.data.serverRules.draft.hash,destination:channel,published:undefined});
 const rest={get:read,post:async()=>{posts++;throw new Error('timeout');},patch:async()=>{}};
 try{
  store.save=async()=>{throw new Error('storage');};await assert.rejects(publishRules(rest,expected()));assert.equal(posts,0);
  store.save=async()=>{};await assert.rejects(publishRules(rest,expected()));assert.equal(posts,1);assert.ok(store.data.serverRules.pending);
  rest.get=async route=>route.endsWith('/messages')?[]:read(route);await assert.rejects(publishRules(rest,expected()));assert.equal(posts,1);
  rest.get=async route=>route.endsWith('/messages')?[{id:'published',author:{id:config.appId},nonce:store.data.serverRules.pending.nonce}]:read(route);
  await publishRules(rest,expected());assert.equal(posts,1);assert.equal(store.data.serverRules.published.message,'published');assert.equal(store.data.serverRules.pending,undefined);
 }finally{store.save=save;delete store.data.serverRules;}
});

test('removal needs explicit owner confirmation and preserves uploaded rules',async()=>{
 const save=store.save;store.save=async()=>{};store.data.serverRules={draft:parseRules(Buffer.from('No spam.')),channel,published:{channel,message:'published',hash:'old'}};
 let response,deletes=0;
 const rest={get:read,post:async(route,req)=>{response=req.body;},patch:async()=>{},delete:async()=>{deletes++;}};
 try{
  await handleRules(rest,control('remove'));assert.equal(deletes,0);
  const ids=walk(response.data.components).map(c=>c.custom_id).filter(Boolean);assert.equal(new Set(ids).size,ids.length);
  const confirm=walk(response.data.components).find(c=>c.custom_id?.startsWith('rules:remove-confirm:')).custom_id.slice(6);
  await handleRules(rest,control(confirm));assert.equal(deletes,1);assert.equal(store.data.serverRules.published,undefined);assert.equal(store.data.serverRules.draft.blocks[0].body,'No spam.');
 }finally{store.save=save;delete store.data.serverRules;}
});

test('removing a manually deleted rules message clears its reference and keeps the draft',async()=>{
 const save=store.save;store.save=async()=>{};store.data.serverRules={draft:parseRules(Buffer.from('No spam.')),channel,published:{channel,message:'published',hash:'old'}};
 let response,deletes=0;
 const rest={get:async()=>{throw Object.assign(new Error('Unknown Message'),{status:404});},post:async(route,req)=>{response=req.body;},patch:async()=>{},delete:async()=>{deletes++;}};
 try{
  await handleRules(rest,control('remove'));
  const confirm=walk(response.data.components).find(c=>c.custom_id?.startsWith('rules:remove-confirm:')).custom_id.slice(6);
  await handleRules(rest,control(confirm));assert.equal(deletes,0);assert.equal(store.data.serverRules.published,undefined);assert.equal(store.data.serverRules.draft.blocks[0].body,'No spam.');
 }finally{store.save=save;delete store.data.serverRules;}
});

test('definite API rejection clears delivery intent; uncertain reset requires exact owner confirmation',async()=>{
 const save=store.save;store.save=async()=>{};store.data.serverRules={draft:parseRules(Buffer.from('No spam.')),channel};
 const expected={hash:store.data.serverRules.draft.hash,destination:channel,published:undefined};
 let response;
 const rest={get:read,post:async route=>{if(route.includes('/channels/'))throw Object.assign(new Error('Forbidden'),{status:403});},patch:async()=>{}};
 try{
  await assert.rejects(publishRules(rest,expected));assert.equal(store.data.serverRules.pending,undefined);
  store.data.serverRules.pending={channel,hash:expected.hash,nonce:'uncertain'};
  rest.post=async(route,req)=>{response=req.body;};
  await handleRules(rest,control('resolve'));let custom_id=response.data.custom_id;
  await handleRules(rest,{...base,type:5,data:{custom_id,components:[{component:{custom_id:'confirm',value:'anything'}}]}});assert.ok(store.data.serverRules.pending);
  await handleRules(rest,control('resolve'));custom_id=response.data.custom_id;
  await handleRules(rest,{...base,type:5,data:{custom_id,components:[{component:{custom_id:'confirm',value:'NOT POSTED'}}]}});assert.equal(store.data.serverRules.pending,undefined);assert.equal(store.data.serverRules.draft.hash,expected.hash);
 }finally{store.save=save;delete store.data.serverRules;}
});
