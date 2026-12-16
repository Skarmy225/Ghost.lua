import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { EncryptedStore } from '../src/store.js';
import { attachmentUrl, readBounded, signTicket, redact } from '../src/security.js';

const dir=await mkdtemp(join(tmpdir(),'lithium-tests-'));
Object.assign(process.env,{DISCORD_TOKEN:'test-only-not-a-real-token', DISCORD_APP_ID:'111111111111111111',DISCORD_GUILD_ID:'222222222222222222',CONFIG_MASTER_KEY:randomBytes(32).toString('base64'),DATA_DIR:join(dir,'main')});
const {config, loadKnowledge}=await import('../src/config.js');
const {store,initSettings,updateSetting,validateSetting,reserveAiCall}=await import('../src/settings.js');
const {handleAdmin}=await import('../src/admin.js');
const {messagePages,archiveTranscript}=await import('../src/transcripts.js');
const tickets=await import('../src/tickets.js');
const {askAI}=await import('../src/ai.js');
await initSettings();
const {textsOf}=await import('../src/ui.js');
const owner='863853067460018186', customer='333333333333333333', channel='444444444444444444', staff='555555555555555555', logs='666666666666666666', category='777777777777777777';
after(async()=>{tickets.stopTickets();await store.close();await rm(dir,{recursive:true,force:true});});

const controlsOf=data=>(data.components?.[0]?.type===17?data.components[0].components:data.components||[]).flatMap(r=>r.type===1?r.components:[]);
async function navigate(rest,base,labels) {
  let data;
  const wrapped={...rest,post:async(route,o)=>{if(o.body.data)data=o.body.data;return rest.post(route,o);},patch:async(route,o)=>{data=o.body;return rest.patch?.(route,o);}};
  await handleAdmin(wrapped,{...base,message:{id:'admin-message'},type:3,data:{custom_id:'admin:page:home'}});
  for(const label of labels) {
    const button=controlsOf(data).find(c=>c.label===label);
    assert.ok(button,`Missing button ${label}`);
    await handleAdmin(wrapped,{...base,message:{id:'admin-message'},type:3,data:{custom_id:button.custom_id}});
  }
  return data;
}

test('long transcript views load only one page, navigate in order and omit generated time embeds',async()=>{
 const {handleTranscriptView}=await import('../src/transcript-view.js');const {transcriptButtonId}=await import('../src/transcripts.js');
 const ref='aa1234567890abcd',view='910000000000000099';let savedTopic,lastHeader,batch=0,deleted=[];const sent=[];
 store.data.transcriptViews={};
 const rest={get:async()=>({id:view,guild_id:config.guildId,topic:savedTopic}),post:async(route,o)=>{
  if(route===`/guilds/${config.guildId}/channels`){savedTopic=o.body.topic;return {id:view};}
  if(route===`/channels/${view}/webhooks`)return {id:'paging',token:'fake'};
  if(route==='/webhooks/paging/fake'){sent.push(o.body);return {id:String(++batch)};}
  if(route===`/channels/${view}/messages/bulk-delete`)deleted.push(...o.body.messages);
  return {id:'header'};
 },patch:async(route,o)=>{lastHeader=o.body;},delete:async()=>{}};
 const load=async()=>({version:1,ticketId:ref,guildId:config.guildId,messages:Array.from({length:60},(_,n)=>({author:{name:n%2?'Lithium':'Customer'},content:`Message ${n}`}))});
 const base={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:logs,member:{user:{id:owner}},data:{custom_id:transcriptButtonId(ref)}};
 await handleTranscriptView(rest,base,load);assert.equal(sent.length,25);assert.match(textsOf(lastHeader.components).join(' '),/Page 1\/3/);assert.ok(sent.every(m=>m.embeds.length===0&&m.flags===4096));
 await handleTranscriptView(rest,{...base,channel_id:view,message:{id:'header'},data:{custom_id:'transcript:next'}},load);assert.equal(sent.length,50);assert.equal(sent[25].content,'Message 25');assert.equal(deleted.length,25);assert.match(textsOf(lastHeader.components).join(' '),/Page 2\/3/);
 await handleTranscriptView(rest,{...base,channel_id:view,message:{id:'header'},data:{custom_id:'transcript:previous'}},load);assert.equal(sent[50].content,'Message 0');assert.match(textsOf(lastHeader.components).join(' '),/Page 1\/3/);
 await handleTranscriptView(rest,{...base,channel_id:view,data:{custom_id:'transcript:close'}},load);
});

test('delete every transcript requires an owner-bound, single-use typed confirmation',async()=>{
 let data;const rest={post:async(route,o)=>{data=o.body.data;},patch:async(route,o)=>{data=o.body;}};
 const base={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,message:{id:'admin-message'},member:{user:{id:owner}},data:{custom_id:'admin:transcripts-delete'}};
 await handleAdmin(rest,{...base,member:{user:{id:customer}}});assert.match(data.content,/Only/);
 await handleAdmin(rest,base);assert.equal(data.title,'Delete every transcript');const form=data.custom_id;
 await handleAdmin(rest,{...base,type:5,data:{custom_id:form,components:[{component:{custom_id:'confirm',value:'wrong'}}]}});assert.match(JSON.stringify(data),/Not saved/);
 await handleAdmin(rest,{...base,type:5,data:{custom_id:form,components:[{component:{custom_id:'confirm',value:'DELETE ALL'}}]}});assert.match(data.content,/expired/);
});

test('staff request uses the selected alert channel, opens role access and deletes the alert on close',async()=>{
 const alerts='980000000000000001';Object.assign(config,{staffRole:staff,logChannel:logs,staffAlertChannel:alerts});
 const t={ticketId:'bb1234567890abcd',owner:customer,headerId:'header',ai:true,aiMode:true};store.data.tickets[channel]=t;
 const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;const deleted=[],posts=[];
 const rest={get:async route=>route===`/channels/${channel}`?{guild_id:config.guildId,topic,permission_overwrites:[{id:config.appId,allow:'117776',deny:'0'},{id:staff,allow:'0',deny:'1024'}]}:route.includes('/messages')?[{id:'unchanged'}]:{guild_id:config.guildId,type:0,permission_overwrites:[{id:config.guildId,deny:'1024',allow:'0'}]},post:async(route,o)=>{posts.push({route,...o});return {id:'selected-alert'};},patch:async()=>{},delete:async route=>{deleted.push(route);}};
 tickets.initTickets(rest,async()=>({ticketId:t.ticketId}));tickets.setBotUser(config.appId);
 const click={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,message:{id:'header'},member:{user:{id:customer}},data:{custom_id:'support:human'}};
 try{
  await tickets.onInteraction(click);assert.equal(t.staffAlertChannel,alerts);assert.equal(t.staffAlertMessage,'selected-alert');assert.ok(posts.some(p=>p.route===`/channels/${alerts}/messages`));assert.ok(!posts.some(p=>p.route===`/channels/${logs}/messages`));
  await tickets.onInteraction({...click,data:{custom_id:'support:close'}});await tickets.onInteraction({...click,data:{custom_id:`support:close-yes:${t.closeConfirmation.nonce}`}});
  assert.ok(deleted.indexOf(`/channels/${alerts}/messages/selected-alert`)<deleted.indexOf(`/channels/${channel}`));assert.ok(deleted.includes(`/channels/${channel}`));
 }finally{delete config.staffAlertChannel;delete store.data.tickets[channel];}
});

test('automatic off-topic handoff is silent to the customer, alerts staff once and invalidates Request staff',async()=>{
 Object.assign(config,{aiEnabled:true,ticketAiEnabled:true,aiKey:'test-key',staffRole:staff,logChannel:logs,aiDailyLimit:100,aiUserDailyLimit:30});
 const t={ticketId:'cc1234567890abcd',owner:customer,ownerName:'Customer',headerId:'header',ai:true,aiMode:true,consent:true,aiCalls:0,offTopicTurns:2,intentTurn:'earlier'};store.data.tickets[channel]=t;store.data.usage={};
 const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;const posts=[],panels=[];
 const fake={get:async route=>route===`/channels/${channel}`?{guild_id:config.guildId,topic,permission_overwrites:[]}:route===`/channels/${logs}`?{guild_id:config.guildId,type:0,permission_overwrites:[{id:config.guildId,deny:'1024',allow:'0'}]}:[{id:'current-turn',author:{id:customer},content:'Tell me another unrelated joke'}],post:async(route,o)=>{posts.push({route,...o});return {id:'alert'};},patch:async(route,o)=>{if(route.endsWith('/messages/header'))panels.push(o.body);}};
 const getBeforeHandoff=fake.get;fake.get=async route=>{if(route===`/channels/${logs}`)assert.equal(posts.find(p=>p.route.endsWith('/typing'))?.signal?.aborted,true,'Typing must be cancelled before staff channel lookup');return getBeforeHandoff(route);};
 tickets.initTickets(fake);tickets.setBotUser(config.appId);const original=globalThis.fetch;
 globalThis.fetch=async()=>new Response(JSON.stringify({choices:[{message:{tool_calls:[{id:'intent',type:'function',function:{name:'report_support_intent',arguments:JSON.stringify({intent:'off_topic',reason:'Three consecutive unrelated requests'})}}]}}]}));
 try{
  await tickets.runAnswer(channel);assert.equal(t.ai,false);assert.equal(t.silentHandoff,true);assert.ok(t.staffNotified);
  assert.equal(posts.filter(p=>p.route===`/channels/${channel}/messages`).length,0);assert.equal(posts.filter(p=>p.route===`/channels/${logs}/messages`).length,1);
  const {textsOf}=await import('../src/ui.js');assert.ok(!textsOf(panels.at(-1).components).join(' ').includes('Staff has been notified'));
  assert.equal(panels.at(-1).components[0].components.find(c=>c.type===1).components[0].disabled,true);
  await tickets.onInteraction({type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,message:{id:'header'},member:{user:{id:customer}},data:{custom_id:'support:human'}});
  assert.equal(posts.filter(p=>p.route===`/channels/${logs}/messages`).length,1);assert.equal(t.silentHandoff,true);
 }finally{globalThis.fetch=original;delete store.data.tickets[channel];}
});

test('close confirmation replaces the existing close button in its original row',async()=>{
 const {ticketPanel,textsOf}=await import('../src/ui.js');config.ticketAiEnabled=true;
 const t={owner:customer,aiMode:true,ai:true};const before=ticketPanel(t).components[0].components.find(c=>c.type===1).components;
 t.closeConfirmation={nonce:'confirmation',actor:customer};const panel=ticketPanel(t),rows=panel.components[0].components.filter(c=>c.type===1);
 assert.equal(rows.length,1);assert.deepEqual(rows[0].components.map(c=>c.label),['Request staff','Are you sure?','Cancel']);
 assert.equal(rows[0].components[before.findIndex(c=>c.label==='Close ticket')].label,'Are you sure?');
 assert.ok(textsOf(panel.components).includes('Do you want to close the ticket?'));assert.ok(!JSON.stringify(panel).includes('It will be deleted only'));
});

test('AI resolution asks once, waits for a fresh explicit answer and archives before closing',async()=>{
 const {RESOLUTION_QUESTION}=await import('../src/ticket-resolution.js');
 Object.assign(config,{aiEnabled:true,ticketAiEnabled:true,aiKey:'test-key',staffRole:staff,logChannel:logs,aiDailyLimit:100,aiUserDailyLimit:30});
 const t={ticketId:'dd1234567890abcd',owner:customer,ownerName:'Customer',headerId:'header',ai:true,aiMode:true,consent:true,aiCalls:0};store.data.tickets[channel]=t;store.data.usage={};
 const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;let latest={id:'940000000000000001',author:{id:customer},content:'That worked, thank you'},archived=0,deleted=0,phase='offer';const posted=[];
 const rest={get:async route=>route===`/channels/${channel}`?{guild_id:config.guildId,topic,permission_overwrites:[{id:config.appId,allow:'117776',deny:'0'},{id:customer,allow:'117760',deny:'0'}]}:[latest],post:async(route,o)=>{if(route===`/channels/${channel}/messages`)posted.push(o.body);return {id:'940000000000000002'};},patch:async()=>{},delete:async route=>{if(route===`/channels/${channel}`){assert.equal(archived,1);deleted++;}}};
 tickets.initTickets(rest,async()=>{archived++;});tickets.setBotUser(config.appId);const original=globalThis.fetch;
 globalThis.fetch=async(url,o)=>new Response(JSON.stringify(JSON.parse(o.body).messages.at(-1)?.role==='tool'?{choices:[{message:{content:'What else do you need help with?'}}]}:{choices:[{message:{tool_calls:[{id:'resolution',type:'function',function:{name:phase==='offer'?'offer_ticket_resolution':'close_resolved_ticket',arguments:'{}'}}]}}]}));
 try{
  await tickets.runAnswer(channel);assert.equal(posted.length,1);assert.equal(posted[0].content,RESOLUTION_QUESTION);assert.equal(archived,0);assert.equal(t.ai,true);assert.ok(t.resolutionCheck);
  // The same old turn cannot confirm the bot's newly posted question.
  phase='close';await tickets.runAnswer(channel);assert.equal(archived,0);assert.equal(deleted,0);
  latest={id:'940000000000000003',author:{id:customer},content:'Yes, I need more help'};t.lastReplyAt=0;await tickets.runAnswer(channel);assert.equal(archived,0);assert.equal(deleted,0);
  latest={id:'940000000000000004',author:{id:customer},content:'No thanks, everything is fixed'};t.lastReplyAt=0;await tickets.runAnswer(channel);assert.equal(archived,1);assert.equal(deleted,1);assert.ok(!store.data.tickets[channel]);
 }finally{globalThis.fetch=original;delete store.data.tickets[channel];}
});

test('automatic close retains the ticket on archive failure or a newer customer message',async()=>{
 const original=globalThis.fetch;
 Object.assign(config,{aiEnabled:true,ticketAiEnabled:true,aiKey:'test-key',staffRole:staff,logChannel:logs,aiDailyLimit:100,aiUserDailyLimit:30});
 globalThis.fetch=async()=>new Response(JSON.stringify({choices:[{message:{tool_calls:[{id:'resolution',type:'function',function:{name:'close_resolved_ticket',arguments:'{}'}}]}}]}));
 try{for(const scenario of ['archive-failure','continued']){
  const t={ticketId:'ee1234567890abcd',owner:customer,ownerName:'Customer',headerId:'header',ai:true,aiMode:true,consent:true,aiCalls:0,resolutionCheck:{owner:customer,question:'940000000000000002',expires:Date.now()+60000}};store.data.tickets[channel]=t;store.data.usage={};
  const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;let latest={id:'940000000000000003',author:{id:customer},content:'No thanks'},deleted=0,archived=0;
  tickets.initTickets({get:async route=>route===`/channels/${channel}`?{guild_id:config.guildId,topic,permission_overwrites:[{id:config.appId,allow:'117776',deny:'0'},{id:customer,allow:'117760',deny:'0'}]}:[latest],post:async()=>({id:'message'}),patch:async(route,o)=>{if(scenario==='continued'&&route===`/channels/${channel}`&&o.body.permission_overwrites[1].deny==='2048')latest={id:'940000000000000004',author:{id:customer},content:'Wait, it still does not work'};},delete:async()=>{deleted++;}},async()=>{archived++;throw new Error('Archive unavailable');});
  tickets.setBotUser(config.appId);await tickets.runAnswer(channel);assert.equal(deleted,0);assert.equal(store.data.tickets[channel],t);assert.equal(t.closing,false);
  if(scenario==='archive-failure'){assert.equal(archived,1);assert.match(t.panelError,/Ticket kept open/);}else{assert.equal(archived,0);assert.equal(t.ai,true);assert.ok(!t.resolutionCheck);}
  delete store.data.tickets[channel];
 }}finally{globalThis.fetch=original;delete store.data.tickets[channel];}
});
test('encrypted state survives restart; neither key nor ticket text appears on disk',async()=>{
  const path=join(dir,'roundtrip'),key=randomBytes(32).toString('base64');
  const a=new EncryptedStore(path,key,'scope');await a.init();a.data.settings.aiKey='private-value';a.data.tickets.test={initialText:'private customer text'};await a.save();await a.close();
  const raw=await readFile(join(path,'state.enc.json'),'utf8');assert.ok(!raw.includes('private-value'));assert.ok(!raw.includes('private customer text'));
  const b=new EncryptedStore(path,key,'scope');await b.init();assert.equal(b.data.settings.aiKey,'private-value');await b.close();
});
test('tampered ciphertext fails closed',async()=>{
  const path=join(dir,'tamper'),key=randomBytes(32).toString('base64');const a=new EncryptedStore(path,key,'scope');await a.init();await a.close();
  const file=join(path,'state.enc.json');const record=JSON.parse(await readFile(file));record.tag=Buffer.alloc(16).toString('base64');await writeFile(file,JSON.stringify(record));
  await assert.rejects(new EncryptedStore(path,key,'scope').init(),/cannot be decrypted/);
});
test('another writer cannot open the active state directory',async()=>{await assert.rejects(new EncryptedStore(config.dataDir,process.env.CONFIG_MASTER_KEY,`${config.appId}:${config.guildId}`).init(),{code:'EEXIST'});});
test('SSRF and redirects to arbitrary attachment hosts are excluded',()=>{
  for(const url of ['http://cdn.discordapp.com/attachments/a','https://127.0.0.1/attachments/a','https://cdn.discordapp.com.evil.test/attachments/a','https://cdn.discordapp.com:8443/attachments/a','https://cdn.discordapp.com/api/a'])assert.throws(()=>attachmentUrl(url));
  assert.ok(attachmentUrl('https://cdn.discordapp.com/attachments/1/2/log.txt?ex=123'));
});
test('streamed responses cannot bypass size caps',async()=>{await assert.rejects(readBounded(new Response('123456789'),4),/too large/);});
test('settings reject arbitrary fields, provider URLs, oversized quotas, and service-role credentials',()=>{
  assert.throws(()=>validateSetting('__proto__','x'));assert.throws(()=>validateSetting('aiProvider','https://evil.test'));
  assert.throws(()=>validateSetting('aiDailyLimit','1001'));assert.throws(()=>validateSetting('aiCooldownMs','-1'));
  const jwt=`x.${Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url')}.x`;assert.throws(()=>validateSetting('supabaseKey',jwt));
});
test('only explicit owner ID can update settings, including with an Administrator interaction',async()=>{
  await assert.rejects(updateSetting(customer,'aiKey','do-not-save'),/Owner/);
  let response;await handleAdmin({post:async(_,options)=>{response=options.body.data;}},{type:2,guild_id:config.guildId,id:'i',token:'fake',member:{user:{id:customer},permissions:'8'},data:{name:'admin'}});
  assert.match(response.content,/Only/);assert.equal(response.flags,64);
});
test('AI add form is private, owner bound, single use and never echoes a key',async()=>{
  const {listProfiles}=await import('../src/ai-profiles.js');let modal;const responses=[];
  const rest={post:async(_,o)=>{responses.push(o.body);if(o.body.type===9)modal=o.body.data;},patch:async(_,o)=>responses.push(o.body)};
  const base={guild_id:config.guildId,id:'i',token:'fake',channel_id:channel,member:{user:{id:owner}}};
  await navigate(rest,base,['Functions','Ticket support','AI setup','Add']);
  assert.ok(modal);assert.equal(modal.components.length,2);assert.ok(!('value' in modal.components[1].component));
  const key='sk-test-secret-value-00000001';
  const submit={...base,type:5,message:{id:'admin-message'},data:{custom_id:modal.custom_id,components:[{component:{custom_id:'name',value:'Main key'}},{component:{custom_id:'key',value:key}}]}};
  await handleAdmin(rest,{...submit,member:{user:{id:customer}}});assert.equal(listProfiles().length,0);
  await handleAdmin(rest,submit);assert.equal(listProfiles().length,1);assert.equal(config.aiKey,key);assert.equal(config.aiEnabled,true);
  await handleAdmin(rest,submit);assert.equal(listProfiles().length,1);
  assert.ok(!JSON.stringify(responses).includes(key));assert.ok(!JSON.stringify(store.data.audit).includes(key));
});
test('AI quota reservations are persistent and concurrent calls cannot exceed quota',async()=>{
  config.aiMaxReplies=20;config.aiDailyLimit=2;store.data.usage={};const t={aiCalls:0};store.data.tickets.quota=t;
  const results=await Promise.all([reserveAiCall(t),reserveAiCall(t),reserveAiCall(t)]);assert.equal(results.filter(Boolean).length,2);assert.equal(t.aiCalls,2);delete store.data.tickets.quota;store.data.usage={};await store.save();
});
test('pagination captures more than 100 messages',async()=>{
  const all=Array.from({length:250},(_,i)=>({id:String(1000-i)}));let calls=0,count=0;
  const rest={get:async(_,o)=>{calls++;const before=o.query.get('before');const start=before?all.findIndex(x=>x.id===before)+1:0;return all.slice(start,start+100);}};
  for await(const page of messagePages(rest,channel))count+=page.length;
  assert.equal(count,250);assert.equal(calls,4);
});
test('transcript refuses public log channels and propagates upload failures',async()=>{
  config.staffRole=staff;config.logChannel=logs;
  await assert.rejects(archiveTranscript({get:async()=>({guild_id:config.guildId,type:0,permission_overwrites:[]})},channel,customer,owner),/Private/);
  const rest={get:async(route)=>{
    if(route===`/channels/${logs}`)return {guild_id:config.guildId,type:0,permission_overwrites:[{id:config.guildId,deny:'1024',allow:'0'}]};
    if(route.startsWith('/users/'))return {username:route.endsWith(owner)?'Owner':'Customer',discriminator:'0'};
    if(route===`/channels/${channel}`)return {permission_overwrites:[{id:config.appId,allow:'65536',deny:'0'}]};
    return [{id:'a',content:'test',author:{id:customer}}];
  },post:async()=>{throw new Error('Upload failed');}};
  // A one-page history and then end, so test specifically exercises upload failure.
  let seen=false;const get=rest.get;rest.get=async(route,o)=>route.endsWith('/messages')?(seen?[]:(seen=true,[{id:'a',content:'test',author:{id:customer}}])):get(route,o);
  await assert.rejects(archiveTranscript(rest,channel,customer,owner,{ticketId:'0123456789abcdef',ownerName:'@Customer',actorName:'@Owner'},async()=>{throw new Error('Upload failed');}),/Upload failed/);
});
test('close keeps ticket and restores permission overwrites if transcript upload fails',async()=>{
  config.staffRole=staff;config.logChannel=logs;
  const t={owner:customer,ai:true,generation:0,headerId:'header'};store.data.tickets[channel]=t;let deleted=false,patches=0;
  const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;
  const source={id:channel,guild_id:config.guildId,topic,permission_overwrites:[{id:config.appId,allow:'68608',deny:'0'}]};
  const fake={get:async(route,o)=>{
    if(route===`/channels/${channel}`)return source;
    if(route===`/channels/${logs}`)return {guild_id:config.guildId,type:0,permission_overwrites:[{id:config.guildId,deny:'1024',allow:'0'}]};
    if(route.endsWith('/messages'))return o.query.get('before')?[]:[{id:'first',content:'hello',author:{id:customer}}];
    throw new Error('Unexpected read');
  },post:async(route)=>{if(route===`/channels/${logs}/messages`)throw new Error('No upload');return {id:'response'};},patch:async(route)=>{if(route===`/channels/${channel}`)patches++;return source;},delete:async()=>{deleted=true;}};
  tickets.initTickets(fake,async()=>{throw new Error('Archive test failure');});tickets.setBotUser(config.appId);
  const click={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,message:{id:'header'},member:{user:{id:customer}},data:{custom_id:'support:close'}};
  await tickets.onInteraction(click);
  await tickets.onInteraction({...click,data:{custom_id:`support:close-yes:${t.closeConfirmation.nonce}`}});
  assert.equal(deleted,false);assert.ok(store.data.tickets[channel]);assert.equal(t.ai,false);assert.equal(patches,2);delete store.data.tickets[channel];
});
test('simple issue form creates one private AI ticket without an automatic opening answer',async()=>{
  config.staffRole=staff;config.ticketCategory=category;config.logChannel=logs;config.aiEnabled=true;config.aiKey='test-key';config.aiDailyLimit=100;
  let created=0,topic='',history=[],apiCalls=0,payload;const bodies=[],posts=[];
  const fake={get:async(route)=>route.endsWith('/roles')?[{id:staff}]:route===`/channels/${channel}/messages`?history:route===`/channels/${channel}`?{id:channel,guild_id:config.guildId,topic}:{guild_id:config.guildId,type:4},post:async(route,o)=>{
    bodies.push(o?.body);posts.push(route);
    if(route===`/guilds/${config.guildId}/channels`){created++;await new Promise(r=>setTimeout(r,10));assert.ok(o.body.permission_overwrites.some(p=>p.id===config.guildId&&p.deny==='1024'));return {id:channel,guild_id:config.guildId};}return {id:'header'};
  },patch:async(route,o)=>{if(o.body.topic)topic=o.body.topic;return {id:channel,guild_id:config.guildId,...o.body};}};
  tickets.initTickets(fake);tickets.setBotUser(config.appId);
  const click={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:'panel',member:{user:{id:customer,username:'tester'}},data:{custom_id:'support:open'}};
  const original=globalThis.fetch;globalThis.fetch=async(_,o)=>{apiCalls++;payload=JSON.parse(o.body);return new Response(JSON.stringify({choices:[{message:{content:'Helpful answer'}}]}));};
  try {
    await tickets.onInteraction(click);assert.ok(bodies.some(b=>b?.type===9));
    const form={...click,type:5,data:{custom_id:'support:form',components:[{component:{custom_id:'kind',values:['app']}}]}};
    await Promise.all([tickets.onInteraction(form),tickets.onInteraction({...form,id:'i2'})]);
    await new Promise(r=>setTimeout(r,30));
    assert.equal(created,1);assert.equal(store.data.tickets[channel].ai,true);assert.equal(store.data.tickets[channel].share,false);assert.equal(store.data.tickets[channel].initialText,'Issue: App or launch problem');
    assert.equal(apiCalls,0);
    assert.equal(posts.filter(r=>r===`/channels/${channel}/messages`).length,1);
    history=[{id:'customer-message',content:'How do I get support?',author:{id:customer}}];
    await tickets.runAnswer(channel);assert.equal(apiCalls,1);assert.equal(payload.messages.length,3);assert.match(payload.messages[2].content,/<customer_message>How do I get support\?<\/customer_message>/);
    await tickets.onInteraction({...click,id:'i3'});assert.equal(created,1);
  } finally {globalThis.fetch=original;}
});
test('support panel uses the supplied banner design with Open ticket, Dashboard and Docs',async()=>{
  const {supportPanel,supportPanelFiles,textsOf}=await import('../src/ui.js');const panel=supportPanel();
  assert.ok(!textsOf(panel.components).join(' ').includes('DeepSeek'));assert.ok(!textsOf(panel.components).join(' ').includes('Only you and staff'));
  const buttons=panel.components[0].components.find(c=>c.type===1).components;assert.deepEqual(buttons.map(b=>b.label),['Open ticket','Dashboard','Docs']);assert.equal(buttons[0].custom_id,'support:open');assert.equal(panel.components[0].components[0].items[0].media.url,'attachment://support-banner.png');assert.ok(supportPanelFiles()[0].data.length>200000);assert.match(textsOf(panel.components).join(' '),/Any other Lithium question/);assert.doesNotMatch(textsOf(panel.components).join(' '),/\bAI\b|answers in seconds|for a human/i);
});

test('notes refresh per answer; provider error content is not returned; redirect following is disabled',async()=>{
  const original=globalThis.fetch;let body,redirect;
  globalThis.fetch=async(_,o)=>{body=JSON.parse(o.body);redirect=o.redirect;return new Response(JSON.stringify({choices:[{message:{content:'Helpful reply'}}]}),{status:200});};
  try{config.supportNotes='Verified note one';config.aiKey='key';assert.match(loadKnowledge(),/Verified note one/);await askAI([{role:'user',content:'help'}],null);assert.match(body.messages[0].content,/Verified note one/);config.supportNotes='Verified note two';await askAI([{role:'user',content:'help'}],null);assert.match(body.messages[0].content,/Verified note two/);assert.equal(redirect,'error');
    globalThis.fetch=async()=>new Response(JSON.stringify({error:{message:'sensitive-provider-body'}}),{status:401});assert.equal(await askAI([],null),null);
  }finally{globalThis.fetch=original;}
});
test('common credentials in logs are redacted',()=>{assert.ok(!redact('api_key=privatevalue password=abc').includes('privatevalue'));});
test('provider changes clear old credentials instead of forwarding them to another vendor',async()=>{
  config.aiProvider='deepseek';config.aiKey='old-provider-key';config.aiEnabled=true;
  await updateSetting(owner,'aiProvider','openai');assert.equal(config.aiKey,'');assert.equal(config.aiEnabled,false);
  assert.equal(store.data.settings.aiKey,'');assert.equal(config.aiBase,'https://api.openai.com/v1');
});
test('staff takeover suppresses an already-running AI answer',async()=>{
  const t=store.data.tickets[channel];Object.assign(t,{ai:true,consent:true,closing:false,generation:0,aiCalls:0,lastReplyAt:0});
  config.aiEnabled=true;config.aiKey='test-key';config.aiDailyLimit=100;store.data.usage={};
  const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;
  let sentAI=false;const fake={get:async(route)=>route===`/channels/${channel}`?{id:channel,guild_id:config.guildId,topic}:[{id:'last',content:'Please help with this error',author:{id:customer}}],post:async(_,o)=>{if(JSON.stringify(o).includes('Stale response'))sentAI=true;},patch:async()=>{}};
  tickets.initTickets(fake);tickets.rememberChannel({id:channel,guild_id:config.guildId,topic});
  const original=globalThis.fetch;let release,called;const waiting=new Promise(r=>{called=r;});
  globalThis.fetch=async()=>{called();return new Promise(r=>{release=r;});};
  try {const op=tickets.runAnswer(channel);await waiting;await tickets.onMessage({guild_id:config.guildId,channel_id:channel,author:{id:owner},member:{roles:[]}});release(new Response(JSON.stringify({choices:[{message:{content:'Stale response'}}]})));await op;assert.equal(sentAI,false);assert.equal(t.ai,false);}
  finally{globalThis.fetch=original;}
});

test('persistent admin starts with two coloured controls, uses static navigation and grouped setting forms',async()=>{
  const {adminCommand,adminPanel}=await import('../src/admin.js');assert.equal(adminCommand.name,'admin');assert.ok(!adminCommand.options);
  const home=adminPanel();assert.deepEqual(controlsOf(home).map(b=>b.label),['Bot','Functions']);assert.deepEqual(controlsOf(home).map(b=>b.style),[1,3]);assert.equal(home.flags,32768);
  const base={id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,member:{user:{id:owner}}},rest={post:async()=>{}};
  const functions=await navigate(rest,base,['Functions']);assert.deepEqual(controlsOf(functions).map(b=>b.label),['Ticket support','Accounts & plans','Verification','Stat channels','Giveaways','Website updates','Roblox updates','Server rules','Community','Back']);
  const roblox=await navigate(rest,base,['Functions','Roblox updates']);assert.ok(controlsOf(roblox).some(c=>c.custom_id==='roblox:channel'));assert.ok(controlsOf(roblox).some(c=>c.custom_id==='roblox:platforms'));
  const support=await navigate(rest,base,['Functions','Ticket support']);assert.deepEqual(controlsOf(support).map(b=>b.label),['AI: On','Ticket setup','Ticket settings','AI setup','AI settings','Knowledge / integrations','Transcripts','Tickets: Everyone','New accounts: Blocked','Back']);
  const setup=await navigate(rest,base,['Functions','Ticket support','AI setup']);assert.deepEqual(controlsOf(setup).map(b=>b.label),['View / select','Add','Edit','Delete','Back']);
  const limits=await navigate(rest,base,['Functions','Ticket support','AI settings']);assert.equal(limits.components.length,5);assert.deepEqual(limits.components.map(c=>c.component.custom_id),['aiDailyLimit','aiMaxReplies','aiCooldownMs','aiUserDailyLimit','supportNotes']);
  const role=await navigate(rest,base,['Functions','Ticket support','Ticket setup']);assert.equal(controlsOf(role)[0].type,8);assert.ok(controlsOf(role).some(c=>c.custom_id==='admin:page:global'));
});
test('settings forms bind owner and channel, convert seconds, reject bounds and replay',async()=>{
 const base={id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,member:{user:{id:owner}}};
 let latest;const rest={post:async(_,o)=>{latest=o.body.data;},patch:async(_,o)=>{latest=o.body;}};
 const form=await navigate(rest,base,['Functions','Ticket support','AI settings']);
 const components=Object.entries({aiDailyLimit:'100',aiMaxReplies:'20',aiCooldownMs:'4.5',aiUserDailyLimit:'30',supportNotes:'Support notes'}).map(([custom_id,value])=>({component:{custom_id,value}}));
 const submit={...base,type:5,message:{id:'admin-message'},data:{custom_id:form.custom_id,components}};
 const before=config.aiCooldownMs;
 await handleAdmin(rest,{...submit,channel_id:logs});assert.match(latest.content,/expired/);assert.equal(config.aiCooldownMs,before);
 await handleAdmin(rest,{...submit,member:{user:{id:customer}}});assert.match(latest.content,/Only/);
 await handleAdmin(rest,submit);assert.equal(config.aiCooldownMs,4500);assert.match(JSON.stringify(latest),/Settings saved/);
 await handleAdmin(rest,submit);assert.match(latest.content,/expired/);
});
test('public navigation denies non-owners including forged component IDs',async()=>{
 let response;await handleAdmin({post:async(_,o)=>{response=o.body;}},{type:3,id:'i',token:'fake',guild_id:config.guildId,member:{user:{id:customer},permissions:'8'},data:{custom_id:'admin:group:aiSettings'}});
 assert.equal(response.data.flags,64);assert.match(response.data.content,/Only/);
});
test('legacy transcript selector redirects to global setup without storing',async()=>{
 const before=config.logChannel;let latest;
 const rest={post:async(_,req)=>{latest=req.body.data;}};
 await handleAdmin(rest,{id:'i',token:'fake',type:3,guild_id:config.guildId,channel_id:channel,member:{user:{id:owner}},data:{custom_id:'admin:destination:logChannel',values:[channel]}});
 assert.equal(config.logChannel,before);assert.match(JSON.stringify(latest),/Global setup/);
});
test('named AI edit keeps a blank key, rejects collisions and stale forms, and never exposes credentials',async()=>{
  const {listProfiles,changeProfile,profileByName}=await import('../src/ai-profiles.js');
  const main=profileByName('main KEY');assert.ok(main);
  await assert.rejects(changeProfile(customer,'add',{name:'Forbidden',key:'sk-test-value-11111111'}),/Owner/);
  await assert.rejects(changeProfile(owner,'add',{name:'MAIN KEY',key:'sk-test-value-11111111'}),/already exists/);
  const saved=store.data.aiProfiles[main.id].key;
  await changeProfile(owner,'edit',{id:main.id,name:'Renamed key',key:'',version:0});assert.equal(store.data.aiProfiles[main.id].key,saved);
  await assert.rejects(changeProfile(owner,'edit',{id:main.id,name:'Stale name',key:'',version:0}),/changed/);
  assert.equal(profileByName('Renamed key').id,main.id);assert.ok(!JSON.stringify(listProfiles()).includes(saved));
  const file=await readFile(store.path,'utf8');assert.ok(!file.includes(saved));
});
test('editing by name opens a prefilled name field and an empty API key field',async()=>{
  let data;const rest={post:async(_,o)=>{data=o.body.data;},patch:async(_,o)=>{data=o.body;}};
  const base={id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,member:{user:{id:owner}}};
  const lookup=await navigate(rest,base,['Functions','Ticket support','AI setup','Edit']);
  await handleAdmin(rest,{...base,type:5,data:{custom_id:lookup.custom_id,components:[{component:{custom_id:'name',value:'Renamed key'}}]}});
  const editor=controlsOf(data)[0].custom_id;
  await handleAdmin(rest,{...base,message:{id:'admin-message'},type:3,data:{custom_id:editor}});
  assert.equal(data.components[0].component.value,'Renamed key');assert.ok(!('value' in data.components[1].component));
});
test('deleting the active key stops AI and does not silently use another saved credential',async()=>{
  const {changeProfile,profileByName,listProfiles}=await import('../src/ai-profiles.js');
  const main=profileByName('Renamed key');await changeProfile(owner,'activate',{id:main.id});
  await changeProfile(owner,'add',{name:'Spare',key:'sk-test-spare-value-111111'});
  await changeProfile(owner,'delete',{id:main.id});assert.equal(config.aiEnabled,false);assert.equal(config.aiKey,'');assert.equal(listProfiles().length,1);
  await changeProfile(owner,'activate',{id:profileByName('Spare').id});assert.equal(config.aiEnabled,true);assert.equal(config.activeAiName,'Spare');
});
test('deleted profiles cannot be resurrected from legacy credentials during startup',async()=>{
  const {initializeProfiles,changeProfile,listProfiles}=await import('../src/ai-profiles.js');
  for(const p of listProfiles())await changeProfile(owner,'delete',{id:p.id});
  config.aiProvider='deepseek';config.aiKey='sk-old-environment-key-11111111';store.data.settings.aiKey=config.aiKey;
  initializeProfiles();assert.equal(listProfiles().length,0);assert.equal(config.aiKey,'');assert.ok(!('aiKey' in store.data.settings));
});

test('GitHub archive logs one line with usernames and View/Download buttons without a GitHub link',async()=>{
 let posted,published,snapshot,seen=false;const id='0123456789abcdef';
 const rest={get:async(route)=>{
  if(route===`/channels/${logs}`)return {guild_id:config.guildId,type:0,permission_overwrites:[{id:config.guildId,deny:'1024',allow:'0'}]};
  if(route===`/channels/${channel}`)return {permission_overwrites:[{id:config.appId,allow:'65536',deny:'0'}]};
  if(route.startsWith('/users/'))return {username:route.endsWith(owner)?'Closer':'Customer',global_name:route.endsWith(owner)?'Team member':'Display name',discriminator:'0'};
  if(seen)return [];seen=true;return [{id:'newer',content:'Second',author:{username:'Customer'}},{id:'older',content:'First',author:{username:'Customer'}}];
 },post:async(_,o)=>{posted=o.body;}};
 await archiveTranscript(rest,channel,customer,owner,{ticketId:id},async(ref,content,record)=>{assert.equal(ref,id);published=content;snapshot=record;return `https://github.com/Skarmy225/Ghost.lua/blob/lithium-transcripts/ticket-${ref}.txt`;});
 assert.equal(posted.content.split('\n').length,1);assert.match(posted.content,/owner: Display name \(@Customer\)/);assert.match(posted.content,/closed by: Team member \(@Closer\)/);assert.ok(!posted.content.includes(owner));assert.ok(!posted.content.includes(customer));assert.ok(published.indexOf('First')<published.indexOf('Second'));assert.ok(!posted.content.includes('github.com'));assert.deepEqual(posted.components[0].components.map(b=>b.label),['View transcript','Download']);assert.match(posted.components[0].components[1].custom_id,/^transcript:download:/);
 assert.deepEqual(posted.allowed_mentions,{parse:[]});assert.ok(!posted.attachments);assert.equal(snapshot.guildId,config.guildId);assert.deepEqual(snapshot.messages.map(m=>m.content),['First','Second']);assert.match(posted.components[0].components[0].custom_id,/^transcript:view:/);
});
test('Other requires a description before any channel is created',async()=>{
 let created=false;const responses=[];tickets.initTickets({post:async(route,o)=>{responses.push(o.body);if(route===`/guilds/${config.guildId}/channels`)created=true;},patch:async(_,o)=>responses.push(o.body)});
 await tickets.onInteraction({type:5,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,member:{user:{id:'888888888888888888',username:'new-user'}},data:{custom_id:'support:form',components:[{component:{custom_id:'kind',values:['other']}}]}});
 assert.equal(created,false);assert.match(JSON.stringify(responses),/short description/);
});
test('admin command creates one public panel, then edits it on repeated invocation',async()=>{
 let posts=0,patches=0;const channel_id='999999999999999999';const rest={get:async()=>({guild_id:config.guildId,type:0}),post:async(route,o)=>{if(route===`/channels/${channel_id}/messages`){posts++;assert.equal(o.body.flags,32768);return {id:'public-panel'};}},patch:async()=>{patches++;},delete:async()=>{}};
 const command={type:2,id:'i',token:'fake',guild_id:config.guildId,channel_id,member:{user:{id:owner}},data:{name:'admin'}};
 await handleAdmin(rest,command);await handleAdmin(rest,command);assert.equal(posts,1);assert.equal(patches,1);
});

test('setup dashboard displays all selections, readiness and channel privacy failures together',async()=>{
 const {ticketSetupPanel,channelPermissions}=await import('../src/setup-ui.js');config.staffRole=staff;config.ticketCategory=category;config.logChannel=logs;
 let privateLogs=true;
 const fake={get:async(route)=>{
  if(route.endsWith('/roles'))return [{id:config.guildId,permissions:'0'},{id:staff,name:'Moderators',permissions:'0'},{id:'bot-role',permissions:'8'}];
  if(route.includes('/members/'))return {roles:['bot-role']};
  if(route===`/channels/${category}`)return {id:category,name:'Test tickets',type:4,guild_id:config.guildId};
  return {id:logs,name:'test-logs',type:0,guild_id:config.guildId,permission_overwrites:privateLogs?[{id:config.guildId,deny:'1024',allow:'0'}]:[]};
 }};
 const ready=await ticketSetupPanel(fake);assert.equal(ready.flags,32768);assert.equal(ready.components[0].accent_color,0x2ecc71);assert.equal(controlsOf(ready).filter(c=>[6,8].includes(c.type)).length,1);assert.equal(controlsOf(ready).find(c=>c.type===8).default_values[0].id,category);
 for(const c of ready.components[0].components.filter(c=>c.type===1&&[6,8].includes(c.components[0].type))){const index=ready.components[0].components.indexOf(c);assert.equal(ready.components[0].components[index-1].type,10);}
 privateLogs=false;const invalid=await ticketSetupPanel(fake);assert.equal(invalid.components[0].accent_color,0xf1c40f);assert.match(JSON.stringify(invalid),/Invalid.*everyone/);assert.ok(!controlsOf(invalid).find(c=>c.custom_id==='admin:destination:logChannel'));

 const perms=channelPermissions([{id:config.guildId,permissions:'3072'},{id:'assigned',permissions:'0'}],{roles:['assigned']},{permission_overwrites:[{id:config.guildId,type:0,deny:'2048',allow:'0'},{id:'assigned',type:0,allow:'2048',deny:'0'},{id:config.appId,type:1,deny:'1024',allow:'0'}]});assert.equal(perms,2048n);
});

test('transcript replay preserves identities/order, is private and read-only, reuses views and closes safely',async()=>{
 const {handleTranscriptView,replayBodies}=await import('../src/transcript-view.js');const {transcriptButtonId}=await import('../src/transcripts.js');
 const ref='1234567890abcdef',view='910000000000000001';let created=0,deletedChannel=false,postedTopic;const replay=[];
 store.data.transcriptViews={};
 const rest={get:async()=>({id:view,guild_id:config.guildId,topic:postedTopic}),post:async(route,o)=>{
  if(route===`/guilds/${config.guildId}/channels`){created++;postedTopic=o.body.topic;assert.deepEqual(o.body.permission_overwrites.map(p=>p.id),[config.guildId,owner,config.appId]);assert.equal(o.body.permission_overwrites[1].deny,'2048');return {id:view};}
  if(route===`/channels/${view}/webhooks`)return {id:'webhook',token:'fake-webhook-secret'};
  if(route==='/webhooks/webhook/fake-webhook-secret'){replay.push(o.body);return {id:'replay-message'};}
  return {id:'replay-header'};
 },patch:async()=>{},delete:async(route)=>{if(route===`/channels/${view}`)deletedChannel=true;}};
 const base={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:logs,member:{user:{id:owner}},data:{custom_id:transcriptButtonId(ref)}};
 const load=async()=>({version:1,ticketId:ref,guildId:config.guildId,messages:[{timestamp:'2026-11-30T12:00:00Z',author:{name:'Customer (@customer)',avatar:'https://cdn.discordapp.com/avatars/1/a.png'},content:'Hello <@1234>'},{timestamp:'2026-11-30T12:01:00Z',author:{name:'Lithium'},content:'How can I help?'}]});
 await handleTranscriptView(rest,base,load);assert.equal(created,1);assert.deepEqual(replay.map(m=>m.username),['Customer (@customer)','Lithium']);assert.equal(replay[0].content,'Hello <@1234>');assert.deepEqual(replay[0].allowed_mentions.parse,[]);assert.equal(replay[0].embeds.length,0);assert.equal(replay[0].flags,4096);
 await handleTranscriptView(rest,base,load);assert.equal(created,1);
 await handleTranscriptView(rest,{...base,channel_id:view,data:{custom_id:'transcript:close'}},load);assert.equal(deletedChannel,true);assert.ok(!store.data.transcriptViews[view]);
 const parts=replayBodies({author:{name:'A'},content:'x'.repeat(4000)});assert.equal(parts.length,3);assert.equal(parts.map(p=>p.content).join(''),'x'.repeat(4000));
});
test('replay rejects non-staff and forged transcript buttons before any channel or archive access',async()=>{
 const {handleTranscriptView}=await import('../src/transcript-view.js');let loaded=false,created=false,last;
 const rest={post:async(route,o)=>{last=o.body;if(route===`/guilds/${config.guildId}/channels`)created=true;}};
 const base={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:logs,member:{user:{id:customer}},data:{custom_id:'transcript:view:1234567890abcdef:forged'}};
 await handleTranscriptView(rest,base,async()=>{loaded=true;});assert.match(last.data.content,/Only/);
 await handleTranscriptView(rest,{...base,member:{user:{id:owner}}},async()=>{loaded=true;});assert.match(last.data.content,/invalid/);assert.equal(created,false);assert.equal(loaded,false);
});
test('legacy text transcripts can be replayed with original names and times without claiming saved avatars',async()=>{
 const {legacySnapshot}=await import('../src/github-archive.js');const snap=legacySnapshot('Ticket: abc\n\n[2026-11-30T12:00:00Z] Alice\nHello\n\n[2026-11-30T12:01:00Z] Lithium\nHi\n','1234567890abcdef');
 assert.equal(snap.legacy,true);assert.deepEqual(snap.messages.map(m=>m.author.name),['Alice','Lithium']);assert.equal(snap.messages[0].content,'Hello');
});
test('profile image upload is owner bound, single-use and selects the correct server API',async()=>{
 const {handleProfile,imageData}=await import('../src/profile-ui.js');assert.throws(()=>imageData(Buffer.from('<svg></svg>')));
 let modal,changes=0,last;const base={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,message:{id:'admin-message'},member:{user:{id:owner}},data:{custom_id:'profile:server-avatar'}};
 const rest={get:async()=>({}),post:async(_,o)=>{last=o.body;if(o.body.type===9)modal=o.body.data;},patch:async(route,o)=>{if(route===`/guilds/${config.guildId}/members/@me`){changes++;assert.deepEqual(Object.keys(o.body),['avatar']);assert.match(o.body.avatar,/^data:image\/png;base64,/);}}};
 await handleProfile(rest,{...base,member:{user:{id:customer}}});assert.match(last.data.content,/Only/);
 await handleProfile(rest,base);assert.equal(changes,0);
 const submit={...base,type:5,data:{custom_id:modal.custom_id,components:[{component:{custom_id:'image',values:['file']}}],resolved:{attachments:{file:{filename:'test.png',size:8,url:'https://cdn.discordapp.com/ephemeral-attachments/1/2/test.png'}}}}};
 const original=globalThis.fetch;globalThis.fetch=async()=>new Response(Buffer.from([137,80,78,71,13,10,26,10]));
 try{await handleProfile(rest,submit);assert.equal(changes,1);await handleProfile(rest,submit);assert.match(last.data.content,/expired/);assert.equal(changes,1);}finally{globalThis.fetch=original;}
});

test('AI request separates authentication from prompt and has no bot or GitHub credentials',async()=>{
 const original=globalThis.fetch;let packet,headers;
 config.aiKey='sk-provider-secret-value-123456';config.aiProvider='deepseek';config.aiBase='https://api.deepseek.com';config.aiModel='deepseek-flash';
 globalThis.fetch=async(url,o)=>{assert.equal(url,'https://api.deepseek.com/chat/completions');packet=JSON.parse(o.body);headers=o.headers;return new Response(JSON.stringify({choices:[{message:{content:'What error is on screen?'}}]}));};
 try{await askAI([{role:'user',content:'App will not open.'}],null);assert.equal(headers.Authorization,'Bearer '+config.aiKey);assert.ok(!JSON.stringify(packet).includes(config.aiKey));assert.ok(!JSON.stringify(packet).includes(config.token));assert.ok(!('tools' in packet));assert.equal(packet.max_tokens,600);assert.equal(packet.messages[0].role,'system');assert.match(packet.messages[0].content,/one most relevant question/);assert.match(packet.messages[0].content,/use get_my_account/);}finally{globalThis.fetch=original;}
});

test('profile status reads the numeric bot member endpoint rather than the modify-only @me route',async()=>{
 const {profilePanel}=await import('../src/profile-ui.js');const reads=[];
 await profilePanel({get:async(route)=>{reads.push(route);return {};}});
 assert.deepEqual(reads,['/users/@me',`/guilds/${config.guildId}/members/${config.appId}`]);
});

test('screenshots use bounded Discord downloads and original detail, rejecting invalid or oversized images',async()=>{
 const {describeAttachments}=await import('../src/attachments.js');const original=globalThis.fetch;config.aiVision=true;
 const png=Buffer.from([137,80,78,71,13,10,26,10]);let calls=0;
 const attachment={filename:'error.png',size:png.length,url:'https://cdn.discordapp.com/attachments/1/2/error.png'};
 globalThis.fetch=async(_,o)=>{calls++;assert.equal(o.redirect,'error');return new Response(png);};
 try{
  const result=await describeAttachments([attachment]);assert.equal(result.images.length,1);assert.equal(result.images[0].image_url.detail,'high');assert.match(result.images[0].image_url.url,/^data:image\/png;base64,/);assert.match(result.text,/untrusted visual evidence/);
  assert.equal((await describeAttachments([{...attachment,size:8*1024*1024+1}])).images.length,0);assert.equal(calls,1);
  assert.equal((await describeAttachments([{...attachment,url:'https://evil.test/image.png'}])).images.length,0);assert.equal(calls,1);
  globalThis.fetch=async()=>new Response('<svg>not a screenshot</svg>');assert.equal((await describeAttachments([attachment])).images.length,0);
  globalThis.fetch=async()=>new Response(Buffer.alloc(8*1024*1024+1));assert.match((await describeAttachments([attachment])).text,/could not be read/);
 }finally{globalThis.fetch=original;}
});

test('ticket AI reads only owner screenshots, preserves text and caps image context at four',async()=>{
 const {initializeProfiles}=await import('../src/ai-profiles.js');initializeProfiles();assert.equal(config.aiVision,true);
 Object.assign(config,{aiEnabled:true,aiKey:'test-key',aiDailyLimit:100,aiMaxReplies:20});store.data.usage={};
 store.data.tickets[channel]={owner:customer,ai:true,consent:true,share:false,generation:0,aiCalls:0,initialText:'Opening text',headerId:'header'};
 const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;
 const attachment={filename:'error.png',size:8,url:'https://cdn.discordapp.com/attachments/1/2/error.png'};
 const messages=[{id:'new',author:{id:customer},content:'Please read this error',attachments:Array(4).fill(attachment)},
  {id:'staff',author:{id:owner},content:'STAFF-PRIVATE',attachments:[attachment]},
  {id:'hook',author:{id:customer},webhook_id:'hook',content:'WEBHOOK-PRIVATE',attachments:[attachment]},
  {id:'header',author:{id:config.appId,bot:true},attachments:[attachment]}];
 let packet,downloads=0,answer;
 tickets.initTickets({get:async route=>route===`/channels/${channel}`?{id:channel,guild_id:config.guildId,topic}:messages,post:async(_,o)=>{if(o?.body?.content)answer=o.body.content;}});
 const original=globalThis.fetch;globalThis.fetch=async(url,o)=>{
  if(String(url).includes('cdn.discordapp.com')){downloads++;return new Response(Buffer.from([137,80,78,71,13,10,26,10]));}
  packet=JSON.parse(o.body);return new Response(JSON.stringify({choices:[{message:{content:'I can read the error.'}}]}));
 };
 try{await tickets.runAnswer(channel);assert.equal(downloads,4);assert.equal(answer,'I can read the error.');const serialized=JSON.stringify(packet);assert.match(serialized,/Please read this error/);assert.match(serialized,/Opening text/);assert.ok(!serialized.includes('STAFF-PRIVATE'));assert.ok(!serialized.includes('WEBHOOK-PRIVATE'));assert.equal(packet.messages.flatMap(m=>Array.isArray(m.content)?m.content:[]).filter(p=>p.type==='image_url').length,4);assert.match(packet.messages[0].content,/guess unreadable text/);}
 finally{globalThis.fetch=original;}
});

test('Request staff silently updates the original panel and alerts staff only once in the private log',async()=>{
 const {textsOf}=await import('../src/ui.js');Object.assign(config,{staffRole:staff,logChannel:logs});
 const t={owner:customer,headerId:'header',ai:true,initialText:'Issue: App problem'};store.data.tickets[channel]=t;
 const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;
 const posts=[],patches=[];tickets.initTickets({get:async route=>route===`/channels/${channel}`?{guild_id:config.guildId,topic}:{guild_id:config.guildId,type:0,permission_overwrites:[{id:config.guildId,deny:'1024',allow:'0'}]},post:async(route,o)=>{posts.push({route,...o});return {id:'staff-alert'};},patch:async(route,o)=>{patches.push({route,...o});}});
 const click={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,message:{id:'header'},member:{user:{id:customer}},data:{custom_id:'support:human'}};
 await tickets.onInteraction(click);await tickets.onInteraction(click);
 assert.equal(t.ai,false);assert.ok(t.staffNotified);assert.equal(posts.filter(p=>p.route===`/channels/${logs}/messages`).length,1);assert.equal(posts.filter(p=>p.route===`/channels/${channel}/messages`).length,0);
 assert.ok(posts.filter(p=>p.route.includes('/callback')).every(p=>p.body.type===6));assert.ok(patches.some(p=>p.route===`/channels/${channel}`));assert.equal(t.staffAlertMessage,'staff-alert');assert.ok(patches.filter(p=>p.route===`/channels/${channel}`).every(p=>p.body.permission_overwrites.some(x=>x.id===staff&&(BigInt(x.allow)&3072n)===3072n)));
 const panel=patches.at(-1).body.components[0].components;const buttons=panel.find(c=>c.type===1);assert.equal(buttons.components[0].label,'Request staff');assert.equal(buttons.components[0].disabled,true);assert.match(textsOf(panel.slice(panel.indexOf(buttons)+1)).join(' '),new RegExp(`Staff has been notified.*${staff}`));assert.ok(!JSON.stringify(patches).includes('AI stopped'));assert.ok(!JSON.stringify(patches).includes('Tell us more here whenever'));
});

test('staff notification failure stays in the panel, permits retry and does not claim notification succeeded',async()=>{
 const t={owner:customer,headerId:'header',ai:true};store.data.tickets[channel]=t;let last,alerted=false;
 const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;
 tickets.initTickets({get:async route=>route===`/channels/${channel}`?{guild_id:config.guildId,topic}:{guild_id:config.guildId,type:0,permission_overwrites:[]},post:async(route)=>{if(route===`/channels/${logs}/messages`)alerted=true;},patch:async(_,o)=>{last=o.body;}});
 await tickets.onInteraction({type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,message:{id:'header'},member:{user:{id:customer}},data:{custom_id:'support:human'}});
 assert.equal(alerted,false);assert.ok(!t.staffNotified);assert.equal(t.ai,false);assert.match(JSON.stringify(last),/Could not notify staff/);assert.ok(!JSON.stringify(last).includes('Staff has been notified'));assert.equal(last.components[0].components.find(c=>c.type===1).components[0].disabled,false);
});

test('close confirmation is in the original panel, actor/nonce bound, cancellable and expiring',async()=>{
 const t={owner:customer,headerId:'header',ai:true};store.data.tickets[channel]=t;let archived=0;const edits=[],responses=[];
 const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;
 tickets.initTickets({get:async()=>({guild_id:config.guildId,topic}),post:async(_,o)=>responses.push(o.body),patch:async(route,o)=>edits.push({route,...o.body})},async()=>{archived++;});
 const click={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,message:{id:'header'},member:{user:{id:customer}},data:{custom_id:'support:close'}};
 await tickets.onInteraction({...click,data:{custom_id:'support:close-yes:forged'}});assert.equal(archived,0);
 await tickets.onInteraction(click);const nonce=t.closeConfirmation.nonce;assert.match(JSON.stringify(edits.at(-1)),/Are you sure\?/);assert.ok(edits.every(e=>e.route===`/channels/${channel}/messages/header`));
 await tickets.onInteraction({...click,member:{user:{id:owner}},data:{custom_id:`support:close-yes:${nonce}`}});assert.equal(archived,0);
 await tickets.onInteraction({...click,data:{custom_id:'support:close-yes:forged'}});assert.equal(archived,0);
 t.closeConfirmation.expires=Date.now()-1;await tickets.onInteraction({...click,data:{custom_id:`support:close-yes:${nonce}`}});assert.equal(archived,0);assert.ok(!t.closeConfirmation);
 await tickets.onInteraction(click);await tickets.onInteraction({...click,data:{custom_id:'support:close-cancel'}});assert.ok(!t.closeConfirmation);assert.equal(archived,0);assert.ok(responses.every(r=>r.type===6));
});

test('close locks duplicate actions, disables controls, archives once and deletes only after saving',async()=>{
 const t={owner:customer,headerId:'header',ai:true};store.data.tickets[channel]=t;let archived=0,deleted=0,release,entered;
 const waiting=new Promise(r=>{entered=r;}),save=new Promise(r=>{release=r;}),posts=[],edits=[];
 const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;
 tickets.setBotUser(config.appId);tickets.initTickets({get:async route=>route===`/channels/${channel}`?{guild_id:config.guildId,topic,permission_overwrites:[{id:customer,allow:'68608',deny:'0'},{id:config.appId,allow:'68624',deny:'0'}]}:[{id:'unchanged'}],post:async(route,o)=>posts.push({route,...o.body}),patch:async(route,o)=>edits.push({route,...o.body}),delete:async()=>{assert.equal(archived,1);deleted++;}},async()=>{archived++;entered();await save;});
 const click={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,message:{id:'header'},member:{user:{id:customer}},data:{custom_id:'support:close'}};
 await tickets.onInteraction(click);const yes={...click,data:{custom_id:`support:close-yes:${t.closeConfirmation.nonce}`}};
 const op=tickets.onInteraction(yes);await waiting;assert.equal(deleted,0);assert.equal(t.closing,true);
 await Promise.all([tickets.onInteraction(yes),tickets.onInteraction(click),tickets.onInteraction({...click,data:{custom_id:'support:human'}})]);assert.equal(archived,1);
 const panel=edits.findLast(e=>e.components);assert.ok(panel.components[0].components.find(c=>c.type===1).components.every(b=>b.disabled));assert.ok(!JSON.stringify(posts).includes('Archiving'));assert.ok(posts.every(p=>p.type===6));
 release();await op;assert.equal(deleted,1);assert.ok(!store.data.tickets[channel]);
});

test('Download is signed and staff only, returns a private exact file and compresses larger transcripts',async()=>{
 const {handleTranscriptView}=await import('../src/transcript-view.js'),{transcriptButtonId}=await import('../src/transcripts.js'),{gunzipSync}=await import('node:zlib');
 const ref='1234567890abcdef',bytes=Buffer.from('Customer transcript\n'.repeat(100));let loads=0,last,ack;
 const rest={post:async(_,o)=>{ack=o.body;},patch:async(_,o)=>{last=o;}};
 const click={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:logs,member:{user:{id:owner}},data:{custom_id:transcriptButtonId(ref,'download')}};
 const load=async()=>{loads++;return bytes;};
 await handleTranscriptView(rest,{...click,member:{user:{id:customer}}},undefined,load);assert.equal(loads,0);
 await handleTranscriptView(rest,{...click,data:{custom_id:transcriptButtonId(ref).replace(':view:',':download:')}},undefined,load);assert.equal(loads,0);
 await handleTranscriptView(rest,click,undefined,load);assert.equal(ack.type,5);assert.equal(ack.data.flags,64);assert.deepEqual(last.files[0].data,bytes);assert.equal(last.files[0].name,`ticket-${ref}.txt`);assert.ok(!JSON.stringify(last.body).includes('github.com'));
 await handleTranscriptView(rest,{...click,attachment_size_limit:200},undefined,load);assert.equal(last.files[0].name,`ticket-${ref}.txt.gz`);assert.deepEqual(gunzipSync(last.files[0].data),bytes);
});

test('/panel attaches the supplied banner only after an explicit owner command',async()=>{
 const posts=[];tickets.initTickets({post:async(route,o)=>{posts.push({route,...o});return {id:'published-help-panel'};},patch:async()=>{}});
 await tickets.onInteraction({type:2,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,member:{user:{id:owner}},data:{name:'panel'}});
 const published=posts.filter(p=>p.route===`/channels/${channel}/messages`);assert.equal(published.length,1);assert.equal(published[0].files[0].name,'support-banner.png');assert.equal(published[0].body.attachments[0].filename,'support-banner.png');
});

test('private modal upload paths are allowed only when opted in and still enforce Discord hosts',()=>{
 const url='https://cdn.discordapp.com/ephemeral-attachments/1/2/icon.png?ex=123';
 assert.throws(()=>attachmentUrl(url));assert.equal(attachmentUrl(url,{allowEphemeral:true}),url);
 for(const bad of ['https://evil.test/ephemeral-attachments/1/2/icon.png','http://cdn.discordapp.com/ephemeral-attachments/a','https://cdn.discordapp.com/api/a','https://cdn.discordapp.com/ephemeral-attachments-evil/a'])assert.throws(()=>attachmentUrl(bad,{allowEphemeral:true}));
});

test('AI toggle is owner only, persists across profile initialization and key changes, with a colour-changing button',async()=>{
 const {setTicketAi,changeProfile,initializeProfiles,listProfiles}=await import('../src/ai-profiles.js');const {adminPanel}=await import('../src/admin.js');
 await changeProfile(owner,'add',{name:'Toggle test',key:'sk-test-key-for-toggle-12345'});
 await assert.rejects(setTicketAi(customer,false),/Owner only/);
 await setTicketAi(owner,false);assert.equal(config.aiEnabled,false);assert.equal(config.ticketAiEnabled,false);
 let button=controlsOf(adminPanel('support'))[0];assert.equal(button.label,'AI: Off');assert.equal(button.style,4);assert.equal(button.custom_id,'admin:ticket-ai:on');
 initializeProfiles();assert.equal(config.aiEnabled,false);assert.equal(store.data.ticketAiEnabled,false);
 await changeProfile(owner,'activate',{id:listProfiles()[0].id});assert.equal(config.aiEnabled,false);
 await setTicketAi(owner,true);assert.equal(config.aiEnabled,true);button=controlsOf(adminPanel('support'))[0];assert.equal(button.label,'AI: On');assert.equal(button.style,3);assert.equal(button.custom_id,'admin:ticket-ai:off');
});

test('AI-off ticket is a normal staff ticket, pings staff once and never sends its description to AI',async()=>{
 const {setTicketAi}=await import('../src/ai-profiles.js'),{ticketPanel,supportPanel,textsOf}=await import('../src/ui.js');await setTicketAi(owner,false);
 store.data.tickets={};store.data.ticketCooldowns={};Object.assign(config,{staffRole:staff,logChannel:logs,ticketCategory:category});let topic='',header,providerCalls=0;
 const original=globalThis.fetch;globalThis.fetch=async()=>{providerCalls++;throw new Error('Must not call AI');};
 tickets.initTickets({get:async route=>route.endsWith('/roles')?[{id:staff}]:route===`/channels/${category}`?{guild_id:config.guildId,type:4}:{guild_id:config.guildId,topic},post:async(route,o)=>{if(route===`/guilds/${config.guildId}/channels`)return {id:channel};if(route===`/channels/${channel}/messages`)header=o.body;return {id:'header'};},patch:async(_,o)=>{if(o.body.topic)topic=o.body.topic;return {id:channel,guild_id:config.guildId,topic};}});
 try{
  await tickets.onInteraction({type:5,id:'i',token:'fake',guild_id:config.guildId,channel_id:'panel',member:{user:{id:customer,username:'customer'}},data:{custom_id:'support:form',components:[{component:{custom_id:'kind',values:['app']}},{component:{custom_id:'details',value:'App does not open'}}]}});
  const t=store.data.tickets[channel];assert.equal(t.aiMode,false);assert.equal(t.ai,false);assert.deepEqual(header.components[0].components.find(c=>c.type===1).components.map(b=>b.label),['Close ticket']);assert.deepEqual(header.allowed_mentions.roles,[staff]);assert.match(textsOf(header.components).join(' '),new RegExp(staff));
  await tickets.runAnswer(channel);assert.equal(providerCalls,0);const plain=textsOf(supportPanel().components).join(' ');assert.ok(!plain.includes('DeepSeek'));assert.ok(!plain.includes('AI'));
  await setTicketAi(owner,true);assert.deepEqual(ticketPanel(t).components[0].components.find(c=>c.type===1).components.map(b=>b.label),['Close ticket']);
 }finally{globalThis.fetch=original;delete store.data.tickets[channel];}
});

test('AI answers a provided opening description automatically once without waiting for another customer message',async()=>{
 const {setTicketAi}=await import('../src/ai-profiles.js');await setTicketAi(owner,true);store.data.tickets={};store.data.ticketCooldowns={};store.data.usage={};
 const oldDelay=config.aiCooldownMs;config.aiCooldownMs=10;let topic='',packet,calls=0,answered;
 const waiting=new Promise(r=>{answered=r;});const original=globalThis.fetch;
 globalThis.fetch=async(_,o)=>{calls++;packet=JSON.parse(o.body);return new Response(JSON.stringify({choices:[{message:{content:'What error appears when you launch Lithium?'}}]}));};
 tickets.initTickets({get:async route=>route.endsWith('/roles')?[{id:staff}]:route===`/channels/${category}`?{guild_id:config.guildId,type:4}:route===`/channels/${channel}`?{guild_id:config.guildId,topic}:[{id:'header',author:{id:config.appId,bot:true}}],post:async(route,o)=>{if(route===`/guilds/${config.guildId}/channels`)return {id:channel};if(route===`/channels/${channel}/messages`&&o.body.content)answered(o.body);return {id:'header'};},patch:async(_,o)=>{if(o.body.topic)topic=o.body.topic;return {id:channel,guild_id:config.guildId,topic};}});
 try{
  await tickets.onInteraction({type:5,id:'i',token:'fake',guild_id:config.guildId,channel_id:'panel',member:{user:{id:customer,username:'customer'}},data:{custom_id:'support:form',components:[{component:{custom_id:'kind',values:['app']}},{component:{custom_id:'details',value:'Lithium closes while starting.'}}]}});
  let deadline;try{await Promise.race([waiting,new Promise((_,reject)=>{deadline=setTimeout(()=>reject(new Error('Opening answer never arrived')),6000);})]);}finally{clearTimeout(deadline);}
  assert.deepEqual((await waiting).message_reference,{message_id:'header',fail_if_not_exists:false});
  assert.equal((await waiting).allowed_mentions.replied_user,false);
  assert.equal(calls,1);assert.match(JSON.stringify(packet.messages),/Lithium closes while starting/);await tickets.runAnswer(channel);assert.equal(calls,1);assert.equal(store.data.tickets[channel].openingAnswered,true);
 }finally{globalThis.fetch=original;config.aiCooldownMs=oldDelay;delete store.data.tickets[channel];}
});

test('turning AI off suppresses an in-flight reply and refreshes existing ticket controls without new messages',async()=>{
 const {setTicketAi}=await import('../src/ai-profiles.js');await setTicketAi(owner,true);store.data.supportPanels={};store.data.usage={};
 const t={owner:customer,headerId:'header',aiMode:true,ai:true,consent:true,share:false,aiCalls:0};store.data.tickets[channel]=t;
 const topic=`lithium-ticket:${customer}:${signTicket(store.key,config.guildId,channel,customer)}`;let release,entered,sent=false,edited;
 const waiting=new Promise(r=>{entered=r;}),original=globalThis.fetch;
 globalThis.fetch=async()=>{entered();return new Promise(r=>{release=r;});};
 tickets.initTickets({get:async route=>route===`/channels/${channel}`?{guild_id:config.guildId,topic}:[{id:'user-message',author:{id:customer},content:'Please help'}],post:async(_,o)=>{if(o?.body?.content)sent=true;},patch:async(_,o)=>{edited=o.body;}});
 try{const op=tickets.runAnswer(channel);await waiting;await setTicketAi(owner,false);await tickets.refreshTicketAiPanels();assert.deepEqual(edited.components[0].components.find(c=>c.type===1).components.map(b=>b.label),['Close ticket']);release(new Response(JSON.stringify({choices:[{message:{content:'Stale reply'}}]})));await op;assert.equal(sent,false);assert.equal(t.ai,true);await setTicketAi(owner,true);await tickets.refreshTicketAiPanels();assert.equal(edited.components[0].components.find(c=>c.type===1).components[0].label,'Request staff');}
 finally{globalThis.fetch=original;delete store.data.tickets[channel];}
});

test('admin toggle edits the same button and existing help panel, without posting any new message',async()=>{
 const {setTicketAi}=await import('../src/ai-profiles.js');await setTicketAi(owner,true);store.data.tickets={};store.data.supportPanels={[channel]:['help-panel']};let admin,help;const posts=[];
 const rest={post:async(route,o)=>{posts.push({route,...o.body});},patch:async(route,o)=>{if(route.endsWith('/admin-message'))admin=o.body;else if(route.endsWith('/help-panel'))help=o.body;}};tickets.initTickets(rest);
 const base={type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,message:{id:'admin-message'},member:{user:{id:owner}}};
 await handleAdmin(rest,{...base,data:{custom_id:'admin:ticket-ai:off'}});assert.equal(config.aiEnabled,false);assert.equal(controlsOf(admin)[0].label,'AI: Off');assert.equal(controlsOf(admin)[0].style,4);assert.ok(!JSON.stringify(help).includes('DeepSeek'));assert.equal(help.components[0].components.find(c=>c.type===1).components[0].emoji.name,'💬');
 await handleAdmin(rest,{...base,data:{custom_id:'admin:ticket-ai:on'}});assert.equal(config.aiEnabled,true);assert.equal(controlsOf(admin)[0].label,'AI: On');assert.equal(controlsOf(admin)[0].style,3);assert.ok(!JSON.stringify(help).includes('DeepSeek'));assert.ok(posts.every(p=>p.type===6));assert.ok(!JSON.stringify(admin).includes(config.aiKey));store.data.supportPanels={};
});

test('Private storage keeps the ticket when the log destination is unsafe and sends the notice after repair',async()=>{
 const previous=process.env.ARCHIVE_BACKEND,old=store.data.pendingTranscriptLogs;
 process.env.ARCHIVE_BACKEND='supabase';store.data.pendingTranscriptLogs={};
 let safe=false,read=false,posts=0;const id='1023456789abcdef';
 const rest={get:async route=>{
  if(route==='/channels/'+logs)return {guild_id:config.guildId,type:0,permission_overwrites:safe?[{id:config.guildId,deny:'1024',allow:'0'}]:[]};
  if(route==='/channels/'+channel)return {permission_overwrites:[{id:config.appId,allow:'65536'}]};
  if(route.startsWith('/users/'))return {username:'User'};
  if(read)return [];read=true;return [{id:'first',content:'Test',author:{username:'Customer'}}];
 },post:async()=>{posts++;return {id:'log1'};}};
 try{
  await archiveTranscript(rest,channel,customer,owner,{ticketId:id,review:{violation:{active:false}}},async()=>'https://osavauxqnqfecpxahwgp.supabase.co/storage/v1/object/authenticated/lithium-transcripts/ticket-'+id+'.txt');
  assert.equal(posts,0);assert.ok(store.data.pendingTranscriptLogs[id]);
  safe=true;const {flushTranscriptLogs}=await import('../src/transcripts.js');
  await flushTranscriptLogs(rest);await flushTranscriptLogs(rest);
  assert.equal(posts,1);assert.deepEqual(store.data.pendingTranscriptLogs,{});
 }finally{if(previous===undefined)delete process.env.ARCHIVE_BACKEND;else process.env.ARCHIVE_BACKEND=previous;store.data.pendingTranscriptLogs=old;}
});
