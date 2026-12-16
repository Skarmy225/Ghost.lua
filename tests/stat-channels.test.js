import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {PermissionFlagsBits as P} from '@discordjs/core';
Object.assign(process.env,{DISCORD_TOKEN:'fake',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',CONFIG_MASTER_KEY:randomBytes(32).toString('base64')});
const {statOverwrites,statName,metricValue,statChannelCommand,handleStatChannel,seedStatVoices}=await import('../src/stat-channels.js');
const {config}=await import('../src/config.js');
const {store}=await import('../src/settings.js');
test('commands use a voice picker and no default access',()=>{
 assert.deepEqual(statChannelCommand.options[0].options[0].channel_types,[2]);
 assert.equal(statChannelCommand.default_member_permissions,'0');
});
test('verified can see but cannot talk, connect, use chat or add reactions',()=>{
 const [everyone,verified,bot]=statOverwrites('guild','verified','bot');
 assert(BigInt(everyone.deny)&P.ViewChannel);assert.equal(BigInt(verified.allow),P.ViewChannel);
 for(const p of [P.Connect,P.Speak,P.SendMessages,P.AddReactions,P.UseApplicationCommands])assert(BigInt(verified.deny)&p);
 assert.equal(bot.type,1);assert.throws(()=>statOverwrites('guild','guild','bot'));
});
test('formatting and exact role totals',async()=>{
 const entry={label:'Verified',divider:'│',before:'👥',after:'members',metric:'role',roleId:'v'};
 const value=await metricValue(entry,{roles:async()=>[{id:'v'}],members:async()=>[{roles:['v']},{roles:['v']},{roles:[]}]});
 assert.equal(statName(entry,value),'Verified │ 👥 2 members');
 assert.equal(statName({...entry,label:'👥'.repeat(90)},value).length,100);
});
test('owner setup patches only the existing voice channel and persists the display',async()=>{
 const id='222222222222222222',viewer='333333333333333333',patches=[];
 const original=store.save;store.save=async()=>{};
 try{
  seedStatVoices({id:config.guildId,voice_states:[]});store.data.statChannelViewer=viewer;
  const rest={post:async()=>{},get:async route=>route.endsWith('/roles')?[{id:viewer}]:route.includes('/channels/')?{id,guild_id:config.guildId,type:2,name:'before'}:{premium_subscription_count:8},patch:async(route,req)=>patches.push([route,req.body])};
  const i={id:'a',token:'fake',type:2,guild_id:config.guildId,member:{user:{id:config.ownerIds[0]}},data:{name:'statchannel',options:[{name:'setup',options:Object.entries({channel:id,verified:viewer,metric:'boosts',label:'Boosts'}).map(([name,value])=>({name,value}))}]}};
  assert(await handleStatChannel(rest,i));
  assert.equal(patches[0][1].name,'Boosts │ 8');
  assert.equal(store.data.statChannels[0].channelId,id);
  assert.match(patches[1][1].content,/Tracking in/);
 }finally{store.save=original;delete store.data.statChannels;delete store.data.statChannelViewer;delete store.data.globalSetup;}
});

test('Functions card exposes setup and returns to Functions',async()=>{
 const {statAdminPanel,statModal,statModalOptions}=await import('../src/stat-channels.js');
 const card=statAdminPanel();
 const buttons=card.components.flatMap(section=>section.components??[]).flatMap(row=>row.components??[]);
 const setup=buttons.findIndex(b=>b.label==='Setup');
 assert.ok(setup>=0);
 assert.equal(buttons[setup].disabled,undefined);
 assert.deepEqual(buttons[setup+1],{type:2,style:2,label:'Setup V2',custom_id:'statsui:setup-v2'});
 assert.match(JSON.stringify(card),/Functions \/ Stat channels/);
 assert.match(JSON.stringify(card),/admin:page:functions/);
 const modal=statModal('setup');
 assert.equal(modal.components.length,4);
 assert.deepEqual(modal.components[0].component.channel_types,[2]);
 assert.deepEqual(statModalOptions({components:[{component:{custom_id:'channel',values:['v']}},{component:{custom_id:'format',value:'Members\r\n│\r\n👥'}}]}),[{name:'channel',value:'v'},{name:'label',value:'Members'},{name:'divider',value:'│'},{name:'before',value:'👥'}]);
});

test('templates preserve spacing and replace only a single standalone zero',async()=>{
 const {validStatTemplate,statModalOptions}=await import('../src/stat-channels.js');
 const entry={template:validStatTemplate('2026 │ (0)  members')};
 assert.equal(statName(entry,128),'2026 │ (128)  members');
 assert.equal(statName(entry,0),'2026 │ (0)  members');
 assert.equal(validStatTemplate('2026 members'),null);
 assert.equal(validStatTemplate('0 and 0'),null);
 assert.equal(validStatTemplate('Members\n0'),null);
 assert.deepEqual(statModalOptions({components:[{component:{custom_id:'template',value:'Verified │ (0)'}}]}),[{name:'template',value:'Verified │ (0)'}]);
 assert.equal(statModalOptions({components:[{component:{custom_id:'template',value:'Missing number'}}]}),null);
});

test('saves the viewer once and counts a different role without a duplicate selector',async()=>{
 const channel='222222222222222222',viewer='333333333333333333',counted='444444444444444444',patches=[];
 const original=store.save;store.save=async()=>{};
 try{
  seedStatVoices({id:config.guildId,voice_states:[]});
  const rest={post:async()=>{},get:async route=>route.endsWith('/roles')?[{id:viewer},{id:counted}]:route.includes('/channels/')?{id:channel,guild_id:config.guildId,type:2,name:'before'}:[{user:{id:'1'},roles:[counted]},{user:{id:'2'},roles:[viewer]}],patch:async(route,req)=>patches.push([route,req.body])};
  const base={id:'a',token:'fake',type:5,guild_id:config.guildId,member:{user:{id:config.ownerIds[0]}}};
  const select=(custom_id,value)=>({component:{custom_id,values:[value]}});
  store.data.globalSetup={verifiedRole:viewer};store.data.statChannelViewer=viewer;
  assert.equal(store.data.statChannelViewer,viewer);
  await handleStatChannel(rest,{...base,data:{custom_id:'statsui:submit:setup',components:[select('channel',channel),select('metric','role'),select('role',counted),{component:{custom_id:'template',value:'Members | (0)'}}]}});
  assert.equal(store.data.statChannels[0].viewer,viewer);
  assert.deepEqual(store.data.statChannels[0].roleIds,[counted]);
  assert.equal(patches.find(p=>p[1].name)?.[1].name,'Members | (1)');
 }finally{store.save=original;delete store.data.statChannels;delete store.data.statChannelViewer;delete store.data.globalSetup;}
});

test('role multiselect passes all selected IDs and counts overlapping members only once',async()=>{
 const {statModal,statModalOptions}=await import('../src/stat-channels.js');
 const field=statModal('setup').components.find(x=>x.component.custom_id==='role');
 assert.equal(field.component.max_values,25);
 const roleIds=['a','b','c'];
 assert.deepEqual(statModalOptions({components:[{component:{custom_id:'role',values:roleIds}}]}),[{name:'roles',value:roleIds}]);
 const read={roles:async()=>roleIds.map(id=>({id})),members:async()=>[{roles:['a','b','c']},{roles:['c']},{roles:['d']}]};
 assert.equal(await metricValue({metric:'role',roleIds},read),2);
 assert.equal(await metricValue({metric:'role',roleId:'a'},read),1);
});

test('Setup V2 opens five fields and rejects invalid input without changes',async()=>{
 const responses=[];store.data.statChannelViewer='333333333333333333';
 const rest={post:async(route,{body})=>responses.push(body),get:async()=>assert.fail('unexpected read'),patch:async()=>assert.fail('unexpected update')};
 const original=store.save;store.save=async()=>assert.fail('unexpected save');
 const base={id:'a',token:'fake',guild_id:config.guildId,member:{user:{id:config.ownerIds[0]}}};
 try{
  await handleStatChannel(rest,{...base,type:3,data:{custom_id:'statsui:setup-v2'}});
  const modal=responses[0];
  assert.equal(modal.type,9);
  assert.deepEqual(modal.data.components.map(row=>row.component.custom_id),['channel','template','green','yellow','red']);
  assert.deepEqual(modal.data.components[0].component.channel_types,[2]);
  assert.match(modal.data.components[1].description,/0 is the status emoji.*1 is the website/);
  await handleStatChannel(rest,{...base,type:5,data:{custom_id:modal.data.custom_id}});
  assert.equal(responses[1].data.flags,64);
  assert.match(responses[1].data.content,/Voice channel/);
  await handleStatChannel(rest,{...base,type:5,data:{custom_id:modal.data.custom_id,components:[{component:{custom_id:'channel',values:['v']}},{component:{custom_id:'template',value:'Website | 0 1'}},{component:{custom_id:'yellow',value:'bad'}}]}});
  assert.match(responses[2].data.content,/Yellow emoji/);
 }finally{store.save=original;delete store.data.statChannelViewer;delete store.data.globalSetup;}
});

test('website status setup uses the new source and retains existing counters',async()=>{
 const id='222222222222222222',viewer='333333333333333333',other='444444444444444444',patches=[];
 const original=store.save,originalFetch=globalThis.fetch;
 store.data.statChannelViewer=viewer;
 store.data.statChannels=[{channelId:other,metric:'role'}];
 store.save=async()=>{};
 globalThis.fetch=async url=>{
  assert.match(url,/\/site-status$/);
  return Response.json({state:'updating',note:'Private note not copied'});
 };
 try{
  seedStatVoices({id:config.guildId,voice_states:[]});
  const rest={post:async()=>{},get:async route=>route.endsWith('/roles')?[{id:viewer}]:{id,guild_id:config.guildId,type:2,name:'before'},patch:async(route,req)=>patches.push([route,req.body])};
  const data={custom_id:'statsui:submit:setup-v2',components:[
   {component:{custom_id:'channel',values:[id]}},
   ...Object.entries({template:'Website | 0 1',green:String.fromCodePoint(0x1f7e2),yellow:String.fromCodePoint(0x1f7e1),red:String.fromCodePoint(0x1f534)})
     .map(([custom_id,value])=>({component:{custom_id,value}}))
  ]};
  assert(await handleStatChannel(rest,{id:'a',token:'fake',type:5,guild_id:config.guildId,member:{user:{id:config.ownerIds[0]}},data}));
  assert.equal(patches[0][1].name,'Website | '+String.fromCodePoint(0x1f7e1)+' Limited service');
  assert.equal(patches[0][1].permission_overwrites.length,3);
  assert.deepEqual(store.data.statChannels.map(x=>x.metric),['role','health']);
 }finally{store.save=original;globalThis.fetch=originalFetch;delete store.data.statChannels;delete store.data.statChannelViewer;delete store.data.globalSetup;}
});

test('refresh removes only unknown channels and continues other displays',async t=>{
 const {startStatChannels,stopStatChannels}=await import('../src/stat-channels.js');
 let tick,saves=0,updated=0;
 t.mock.method(globalThis,'setInterval',fn=>{tick=fn;return {unref(){}};});
 t.mock.method(store,'save',async()=>{saves++;});
 const previous=store.data.statChannels;
 store.data.statChannels=['missing','denied','live'].map(channelId=>({channelId,metric:'roles',template:'Roles 0'}));
 const rest={get:async route=>{
  if(route.endsWith('/roles'))return [];
  if(route.endsWith('/live'))return {id:'live',type:2,guild_id:config.guildId};
  throw Object.assign(Error(),route.endsWith('/missing')?{code:10003,status:404}:{code:50001,status:403});
 },patch:async()=>{updated++;}};
 try{
  startStatChannels(rest);tick();await stopStatChannels();
  assert.deepEqual(store.data.statChannels.map(e=>e.channelId),['denied','live']);
  assert.equal(saves,1);assert.equal(updated,1);
 }finally{store.data.statChannels=previous;}
});
