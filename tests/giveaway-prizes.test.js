import test,{after} from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env,{DISCORD_TOKEN:'fake',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',SUPABASE_SERVICE_ROLE_KEY:'fake-giveaway-test-only'});
const {issueGiveawayPrize}=await import('../src/giveaway-prizes.js');
const {config}=await import('../src/config.js');
const original=global.fetch;after(()=>{global.fetch=original;});
const ref='0123456789abcdef0123456789abcdef',winner='863853067460018186',key='LITH-ABCDE-FGHJK-LMNPQ-RSTUV';

test('prize request is backend-only at the fixed origin, bounded, and exact winner/plan/reference',async()=>{
 config.supabaseUrl='https://untrusted.invalid';let seen;
 global.fetch=async(url,init)=>{seen={url,init};return Response.json(key);};
 assert.equal(await issueGiveawayPrize(ref,winner,'pro'),key);
 assert.equal(seen.url,'https://osavauxqnqfecpxahwgp.supabase.co/rest/v1/rpc/issue_giveaway_prize');
 assert.equal(seen.init.redirect,'error');assert.ok(seen.init.signal);
 assert.deepEqual(JSON.parse(seen.init.body),{p_giveaway:ref,p_discord:winner,p_plan:'pro'});
 assert.equal(seen.init.headers.Authorization,'Bearer fake-giveaway-test-only');
});
test('invalid plans and injected winner/reference never reach the backend',async()=>{
 let calls=0;global.fetch=async()=>{calls++;return Response.json(key);};
 for(const args of [[ref,winner,'free'],['../rpc/other',winner,'pro'],[ref,'@everyone','starter'],['',winner,'lifetime'],[ref,863853067460018186,'pro']])await assert.rejects(issueGiveawayPrize(...args));
 assert.equal(calls,0);
});
test('retries send an identical issuance identity and return the same private key',async()=>{
 const calls=[];global.fetch=async(url,init)=>{calls.push(JSON.parse(init.body));return Response.json(key);};
 assert.equal(await issueGiveawayPrize(ref,winner,'starter'),key);
 assert.equal(await issueGiveawayPrize(ref,winner,'starter'),key);
 assert.deepEqual(calls[0],calls[1]);
});
test('backend failures cannot expose response secrets or accept malformed prize keys',async()=>{
 global.fetch=async()=>new Response('secret-database-detail',{status:500});
 await assert.rejects(issueGiveawayPrize(ref,winner,'pro'),error=>!error.message.includes('secret-database-detail'));
 for(const body of [{key},'javascript:alert(1)','LITH-00000-00000-00000-00000']){
  global.fetch=async()=>Response.json(body);await assert.rejects(issueGiveawayPrize(ref,winner,'pro'));
 }
 global.fetch=async()=>new Response('x'.repeat(131073));await assert.rejects(issueGiveawayPrize(ref,winner,'pro'));
});
