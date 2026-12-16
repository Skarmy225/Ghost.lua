import test from 'node:test';
import assert from 'node:assert/strict';
import {importAccounts,tables} from '../tools/import-accounts.mjs';
test('account migration preserves large IDs, refuses duplicate identities and existing data, rolls back incomplete copies',{skip:!process.env.LITHIUM_TEST_PGLITE},async()=>{
 const {PGlite}=await import(process.env.LITHIUM_TEST_PGLITE);
 const src=new PGlite(),dst=new PGlite();
 try{
  await src.exec("CREATE SCHEMA auth; CREATE TABLE auth.identities(provider text,provider_id text,user_id uuid); CREATE TABLE auth.users(id uuid,deleted_at timestamptz,banned_until timestamptz); INSERT INTO auth.users VALUES(gen_random_uuid(),null,null); INSERT INTO auth.identities SELECT 'discord','123456789012345678',id FROM auth.users;");
  for(const t of tables)await src.query('CREATE TABLE '+t+'(id bigint)');
  await src.query('INSERT INTO entitlements VALUES(9223372036854775807)');
  await src.query('INSERT INTO auth.identities SELECT * FROM auth.identities');
  await assert.rejects(importAccounts(src,dst,true),/Ambiguous/);
  await src.query('DELETE FROM auth.identities WHERE ctid IN (SELECT ctid FROM auth.identities LIMIT 1)');
  assert.equal((await importAccounts(src,dst)).records,1);
  const fail={query:(sql,...args)=>sql.startsWith('INSERT INTO lithium_import')?Promise.reject(Error('Interrupted')):dst.query(sql,...args)};
  await assert.rejects(importAccounts(src,fail,true),/Interrupted/);
  assert.equal((await importAccounts(src,dst,true)).identities,1);
  assert.match((await dst.query("SELECT records::text AS data FROM lithium_import.snapshots WHERE name='entitlements'")).rows[0].data,/9223372036854775807/);
  await assert.rejects(importAccounts(src,dst,true),/occupied/);
 }finally{await src.close();await dst.close();}
});
