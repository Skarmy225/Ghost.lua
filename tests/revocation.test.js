import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
Object.assign(process.env,{DISCORD_TOKEN:'fake',DISCORD_APP_ID:'1547954845154148393',DISCORD_GUILD_ID:'1522242278624727041',CONFIG_MASTER_KEY:randomBytes(32).toString('base64')});
const {revokeUnused,revokeFlow,canRevoke}=await import('../src/revoke.js');
const {config}=await import('../src/config.js');
const actor=config.ownerIds[0],key='LITH-ABCDE-FGHIJ-KLMNO-PQRST';
test('disabled by default, owner only, masked cancellable confirmation',async()=>{
 delete process.env.LITHIUM_KEY_REVOCATION;
 assert.equal(canRevoke(),false);
 Object.assign(process.env,{LITHIUM_KEY_REVOCATION:'true',LITHIUM_DATABASE_URL:'unused'});
 const rest={post:async(_,o)=>o.body.data};
 const i={id:'1',token:'fake',type:5,guild_id:config.guildId,member:{user:{id:'333333333333333333'}},data:{components:[{component:{custom_id:'key',value:key}}]}};
 assert.equal((await revokeFlow(rest,i,'revoke-form')).content,'Unavailable.');
 i.member.user.id=actor;
 const result=await revokeFlow(rest,i,'revoke-form');
 assert.equal(result.flags,64);assert.ok(!JSON.stringify(result).includes(key));
 const id=result.components[0].components[1].custom_id.split(':')[2];
 i.type=3;i.message={flags:64};
 assert.equal((await revokeFlow(rest,i,'revoke-no',id)).content,'Cancelled.');
 assert.equal((await revokeFlow(rest,i,'revoke-yes',id)).content,'Confirmation expired.');
});
test('revocation blocks later redemption and cannot affect a redeemed plan',{skip:!process.env.LITHIUM_TEST_PGLITE},async()=>{
 const {PGlite}=await import(process.env.LITHIUM_TEST_PGLITE);
 const db=new PGlite(),digest=k=>createHash('sha256').update(k).digest('hex');
 try{
  await db.exec('CREATE SCHEMA lithium_private; CREATE TABLE license_keys(key text PRIMARY KEY, redeemed_at timestamptz, redeemed_by uuid)');
  await db.exec(await readFile(new URL('../tools/license-revocation.sql',import.meta.url),'utf8'));
  await db.query("INSERT INTO license_keys VALUES($1,null,null),('used',now(),gen_random_uuid())",[key]);
  assert.equal(await revokeUnused(db,digest(key),actor),true);
  assert.equal(await revokeUnused(db,digest(key),actor),false);
  assert.equal(await revokeUnused(db,digest('used'),actor),false);
  await assert.rejects(db.query('UPDATE license_keys SET redeemed_at=now() WHERE key=$1',[key]),/KEY_INVALID/);
 }finally{await db.close();}
});
