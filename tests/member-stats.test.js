import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
const role='222222222222222222',member='333333333333333333',channel='444444444444444444';
Object.assign(process.env,{DISCORD_TOKEN:'fake',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',SUPABASE_SERVICE_ROLE_KEY:'fake-test',STAFF_ROLE_ID:role,CONFIG_MASTER_KEY:randomBytes(32).toString('base64')});
const {config}=await import('../src/config.js'),{store}=await import('../src/settings.js');
const {memberCommand,handleMemberStats}=await import('../src/member-stats.js');
const original=global.fetch;
after(()=>{global.fetch=original;});
const slash={type:2,channel_id:channel,guild_id:config.guildId,id:'123',token:'fake',member:{user:{id:channel},roles:[role]},data:{name:'member',options:[{name:'user',value:member}]}};
const rest=()=>({sent:[],async post(route,{body}){this.sent.push(body);},async patch(route,{body}){this.sent.push(body);}});
const ticketId='1234567812345678',id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',key='LITH-ABCDE-FGHIJ-KLMNO-PQRST',when='2026-01-02T00:00:00Z';
const archive={ticketId,ownerId:member,guildId:config.guildId,review:{violation:{active:true,source:'staff',reason:'private'}}};
function fakeLookup(wrong=false){
 global.fetch=async(url,init)=>{
  const u=new URL(url),q=u.searchParams,table=u.pathname.split('/').pop();
  if(table==='find_user_by_discord_id')return Response.json([{discord_id:JSON.parse(init.body).p_discord,user_id:id}]);
  if(table==='lithium_audit_events'&&q.get('guild_id')==='eq.'+config.guildId&&(q.get('target_id')==='eq.'+member||q.get('or')?.includes(member)))return Response.json([{guild_id:config.guildId,target_id:member,action:'ticket.archived',category:'tickets',resource_id:ticketId,occurred_at:when,detail:'private'}]);
  if(table==='license_keys'&&q.get('buyer_user')==='eq.'+id)return Response.json([{buyer_user:wrong?'foreign':id,key,plan:'pro',order_id:'private1234',created_at:when}]);
  if(table==='entitlements'&&q.get('user_id')==='eq.'+id)return Response.json([{user_id:id,plan:'lifetime',expires_at:null,hwid_last_seen_at:when}]);
  if(table==='redemptions'&&q.get('user_id')==='eq.'+id)return Response.json([{user_id:id,key,redeemed_at:when}]);
  throw new Error('Unexpected request');
 };
}
test('member view rejects unauthorized and foreign requests before any lookup',async()=>{
 let calls=0;global.fetch=async()=>{calls++;throw Error();};
 const denied={...slash,member:{user:{id:member}}};
 for(const i of [denied,{...slash,guild_id:channel},{...denied,type:3,data:{custom_id:'member:refresh:'+member}},{...slash,data:{name:'member'}}]){
  const r=rest();assert.equal(await handleMemberStats(r,i),true);assert.equal(r.sent.length,1);assert.equal(r.sent[0].data.flags,64);assert.equal(r.sent[0].type,4);
 }
 assert.equal(calls,0);assert.equal(await handleMemberStats(rest(),{...slash,data:{name:'admin'}}),false);
});
test('staff and owners receive scoped, masked ephemeral history via slash, ticket and refresh',async()=>{
 fakeLookup();store.data.tickets={[channel]:{owner:member}};
 assert.equal(memberCommand.options[0].required,false);
 for(const i of [slash,{...slash,member:{user:{id:config.ownerIds[0]}},data:{name:'member'}},{...slash,type:3,member:{user:{id:channel},permissions:'32'},data:{custom_id:'member:refresh:'+member}}]){
  const r=rest();await handleMemberStats(r,i,{load:async()=>archive});
  assert.deepEqual(r.sent[0],{type:5,data:{flags:64}});assert.deepEqual(r.sent[1].allowed_mentions,{parse:[]});
  const payload=JSON.stringify(r.sent[1]);
  for(const item of ['lifetime','No expiry','Last PC activity','Staff violation','Ticket archived','••••1234','••••-QRST','Unredeemed',member])assert.ok(payload.includes(item),item);
  for(const item of ['private',id,key,ticketId])assert.ok(!payload.includes(item));
 }
});
test('foreign orders and mismatched archive owners are excluded while plan stays available',async()=>{
 fakeLookup(true);const r=rest();await handleMemberStats(r,slash,{load:async()=>({...archive,ownerId:channel})});
 const payload=JSON.stringify(r.sent[1]);assert.doesNotMatch(payload,/1234|Staff violation|private/);assert.match(payload,/Review unavailable/);assert.match(payload,/lifetime/);
});
