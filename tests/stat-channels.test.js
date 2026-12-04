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
  seedStatVoices({id:config.guildId,voice_states:[]});
  const rest={post:async()=>{},get:async route=>route.endsWith('/roles')?[{id:viewer}]:route.includes('/channels/')?{id,guild_id:config.guildId,type:2,name:'before'}:{premium_subscription_count:8},patch:async(route,req)=>patches.push([route,req.body])};
  const i={id:'a',token:'fake',type:2,guild_id:config.guildId,member:{user:{id:config.ownerIds[0]}},data:{name:'statchannel',options:[{name:'setup',options:Object.entries({channel:id,verified:viewer,metric:'boosts',label:'Boosts'}).map(([name,value])=>({name,value}))}]}};
  assert(await handleStatChannel(rest,i));
  assert.equal(patches[0][1].name,'Boosts │ 8');
  assert.equal(store.data.statChannels[0].channelId,id);
  assert.match(patches[1][1].content,/Tracking in/);
 }finally{store.save=original;delete store.data.statChannels;}
});

test('Functions card exposes setup and returns to Functions',async()=>{
 const {statAdminPanel,statModal,statModalOptions}=await import('../src/stat-channels.js');
 const card=statAdminPanel();
 assert.match(JSON.stringify(card),/Functions \/ Stat channels/);
 assert.match(JSON.stringify(card),/admin:page:functions/);
 const modal=statModal('setup');
 assert.equal(modal.components.length,5);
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
