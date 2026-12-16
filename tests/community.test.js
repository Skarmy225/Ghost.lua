import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {PermissionFlagsBits as P} from '@discordjs/core';
Object.assign(process.env,{DISCORD_TOKEN:'fake',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',CONFIG_MASTER_KEY:randomBytes(32).toString('base64')});
const {config}=await import('../src/config.js');
const {store}=await import('../src/settings.js');
const {handleCommunity,communityAdmin}=await import('../src/community.js');
const guild=config.guildId,bot=config.appId,owner=config.ownerIds[0],mod='333333333333333333',member='444444444444444444',channel='555555555555555555',role='666666666666666666',botRole='777777777777777777',msg='888888888888888888';
config.staffRole=role;
const interaction=(actor,data,type=3)=>({type,data,member:{user:{id:actor},roles:actor===mod?[role]:[]},guild_id:guild,id:'1',token:'fake',channel_id:channel,message:{id:msg,author:{id:bot}}});
const click=(actor,key)=>interaction(actor,{custom_id:'community:'+key});
const command=(actor,name,opts)=>interaction(actor,{name:'community',options:[{name,options:Object.entries(opts).map(([name,value])=>({name,value}))}]},2);
function setup(){
 store.data.community={ideas:{},channel};store.data.auditOutbox=[];store.save=async()=>{};
 const calls=[],rules=[],roles=[{id:guild,permissions:'0',position:0},{id:role,position:1,permissions:String(P.KickMembers|P.BanMembers|P.ModerateMembers)},{id:botRole,position:2,permissions:'8'}];
 const rest={get:async route=>{
  if(route.endsWith('/roles'))return roles;
  if(route.endsWith('/rules'))return rules;
  if(route.includes('/channels/'))return {guild_id:guild,type:0,permission_overwrites:[{id:guild,deny:'1024'}]};
  if(route.includes('/members/')){const id=route.split('/').at(-1);return {user:{id},roles:id===mod?[role]:id===bot?[botRole]:[]};}
  return {owner_id:owner};
 }};
 for(const method of ['put','patch','post','delete'])rest[method]=async(route,{body}={})=>{calls.push({route,body,method});return {id:msg};};
 const run=async i=>{assert.equal(await handleCommunity(rest,i),true);return calls.at(-1).body;};
 return {rest,roles,rules,calls,run};
}
test('suggestion votes are unique, bound to the posted message, and close on staff decision',async()=>{
 const {run}=setup();
 await run(command(member,'suggest',{text:'Add a new feature'}));
 const up=click(member,'up');
 await run({...up,channel_id:role});
 assert.deepEqual(store.data.community.ideas[msg].votes,{});
 await run(up);await run(up);await run(click(member,'down'));
 assert.deepEqual(store.data.community.ideas[msg].votes,{[member]:'down'});
 await run(click(member,'accept'));assert.ok(store.data.community.ideas[msg]);
 await run(click(mod,'accept'));assert.equal(store.data.community.ideas[msg],undefined);
 assert.equal(store.data.auditOutbox.at(-1).event.action,'suggestion.accept');
});
for(const action of ['warn','kick','ban','timeout'])test(action+' requires a single-use staff confirmation',async()=>{
 const {run,calls}=setup();
 const result=await run(command(mod,'moderate',{member,action,reason:'Test',minutes:10}));
 const confirm=result.components[0].components[0].custom_id;
 const executed=()=>calls.filter(x=>x.route.includes('/guilds/')||x.route.includes('/messages')&&!x.route.includes('/webhooks/'));
 await run(interaction(member,{custom_id:confirm}));assert.equal(executed().length,0);
 await run(interaction(mod,{custom_id:confirm}));await run(interaction(mod,{custom_id:confirm}));
 assert.equal(executed().length,1);assert.equal(executed()[0].method,({warn:'post',kick:'delete',timeout:'patch',ban:'put'})[action]);
 assert.equal(store.data.auditOutbox.at(-1).event.outcome,'success');
});
test('role order and fresh permissions are enforced',async()=>{
 const {run,calls,roles}=setup();
 const opts={member,action:'ban',reason:'Test'};
 const result=await run(command(mod,'moderate',opts));
 roles[1].permissions='0';
 await run(interaction(mod,{custom_id:result.components[0].components[0].custom_id}));
 assert.ok(!calls.some(x=>x.method==='put'));
 roles[1].permissions='8';roles[1].position=0;
 assert.match((await run(command(mod,'moderate',opts))).content,/role order/);
 assert.match((await run(command(mod,'moderate',{...opts,member:owner}))).content,/protected/);
});
test('AutoMod is owner-only and preserves unrelated rules',async()=>{
 const {run,calls,rules}=setup();
 assert.match(JSON.stringify(communityAdmin()),/admin:page:functions/);
 const data={custom_id:'community:apply',components:[{component:{custom_id:'log',values:[channel]}},{component:{custom_id:'domains',value:'blocked.example'}},{component:{custom_id:'roles',values:[role]}}]};
 const requests=()=>calls.filter(x=>x.route.includes('/auto-moderation/'));
 await run(interaction(mod,data,5));assert.equal(requests().length,0);
 rules.push({trigger_type:3,creator_id:owner});await run(interaction(owner,data,5));assert.equal(requests().length,0);
 rules.pop();await run(interaction(owner,data,5));
 assert.equal(requests().length,2);
 assert.deepEqual(requests()[1].body.trigger_metadata.keyword_filter,['*blocked.example*']);
 assert.deepEqual(requests()[0].body.exempt_roles,[role]);
 assert.equal(requests()[0].body.actions[1].metadata.channel_id,channel);
 rules.push(...requests().map(({body},i)=>({...body,creator_id:bot,id:String(i)})));
 await run(interaction(owner,data,5));assert.deepEqual(requests().slice(2).map(x=>x.method),['patch','patch']);
});
test('cancel and unavailable audit storage both prevent execution',async()=>{
 const {run,calls}=setup();
 const request=()=>run(command(mod,'moderate',{member,action:'kick',reason:'Test'}));
 const first=(await request()).components[0].components;
 await run(interaction(mod,{custom_id:first[1].custom_id}));
 await run(interaction(mod,{custom_id:first[0].custom_id}));
 const second=(await request()).components[0].components;
 store.save=async()=>{throw Error('offline');};
 await run(interaction(mod,{custom_id:second[0].custom_id}));
 assert.equal(store.data.auditOutbox.length,0);
 assert.ok(!calls.some(x=>x.method==='delete'));
});
test('failed suggestion decision restores voting and does not leave a staged audit',async()=>{
 const {run,calls}=setup();
 await run(command(member,'suggest',{text:'Test'}));
 store.save=async()=>{throw Error('offline');};
 await run(click(mod,'accept'));
 assert.ok(store.data.community.ideas[msg]);
 assert.equal(store.data.auditOutbox.length,0);
 assert.match(calls.filter(x=>x.route.endsWith('/'+msg)).at(-1).body.content,/Open/);
});
test('foreign guild and unrelated commands pass through without Discord calls',async()=>{
 const {rest,calls}=setup();
 assert.equal(await handleCommunity(rest,{...click(owner,'stop'),guild_id:role}),false);
 assert.equal(await handleCommunity(rest,interaction(owner,{name:'other'},2)),false);
 assert.equal(calls.length,0);
});
