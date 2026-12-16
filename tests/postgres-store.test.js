import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createCipheriv,createHash} from 'node:crypto';
import {databaseOptions,postgresState,postgresArchiveStorage} from '../src/postgres-store.js';
import {createSupabaseArchive} from '../src/supabase-archive.js';
import {importPostgres} from '../tools/import-postgres.mjs';

const guildId='222222222222222222',scope='111111111111111111:'+guildId,ticketId='abcdef0123456789';
const url='postgres://bot:p%40ss@db.example.org:5433/private';
test('URL options cannot weaken TLS or disclose credentials',()=>{
 const options=databaseOptions({LITHIUM_DATABASE_URL:url+'?sslmode=require',LITHIUM_DATABASE_CA:'a\\nb'});
 assert.deepEqual(options.ssl,{rejectUnauthorized:true,ca:'a\nb'});assert.equal(options.password,'p@ss');
 for(const bad of [url+'?sslmode=disable',url+'?sslcert=file',url+'?ssl=false','secret'])assert.throws(()=>databaseOptions({LITHIUM_DATABASE_URL:bad}),{message:'Invalid PostgreSQL connection configuration'});
});
test('state rejects absent records and conflicting revisions',async()=>{
 const rows=[],backend=postgresState(scope,{query:async()=>({rows})});
 await assert.rejects(backend.load(),/missing/);await assert.rejects(backend.save({version:1}),/loaded/);
 rows.push({revision:'1',envelope:{version:1}});await backend.load();rows.pop();
 await assert.rejects(backend.save({version:1}),/conflict/);
});
function fixture(db){
 const key=randomBytes(32),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
 cipher.setAAD(Buffer.from(scope));
 const data=Buffer.concat([cipher.update(JSON.stringify({tickets:{},settings:{},audit:[],usage:{}})),cipher.final()]);
 const envelope={version:1,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:data.toString('base64')};
 const asset=Buffer.from('attachment'),hash=createHash('sha256').update(asset).digest('hex');
 const snapshot={ticketId,version:1,guildId,messages:[{attachments:[{hash}]}]};
 const objects=new Map([['ticket-'+ticketId+'.txt',Buffer.from('private')],['ticket-'+ticketId+'.json',Buffer.from(JSON.stringify(snapshot))],['files-'+ticketId+'/'+hash,asset]]);
 const archive={checkPrivate:async()=>{},get:async p=>objects.get(p),list:async prefix=>prefix?['files-'+ticketId+'/'+hash]:[...objects.keys()].map(p=>p.split('/')[0])};
 return {db,key:key.toString('base64'),scope,state:{load:async()=>envelope},archive,objects,hash,asset,snapshot};
}
test('preflight performs no writes and checks key, asset integrity and destination conflicts',async()=>{
 const f=fixture({query:async sql=>{assert.match(sql,/^SELECT /);return {rows:[{present:false}]};}});
 assert.deepEqual((await importPostgres(f)).objects,3);
 await assert.rejects(importPostgres({...f,key:randomBytes(32).toString('base64')}));
 await assert.rejects(importPostgres({...f,db:{query:async()=>({rows:[{present:true}]})}}),/populated/);
 f.objects.set('files-'+ticketId+'/'+f.hash,Buffer.from('bad'));await assert.rejects(importPostgres(f),/Invalid asset/);
});
// Optional local SQL integration. Set LITHIUM_TEST_PGLITE to the module URL of a local PGlite installation.
test('PostgreSQL import, rollback, CAS, replay, review, assets and purge',{skip:!process.env.LITHIUM_TEST_PGLITE},async()=>{
 const {PGlite}=await import(process.env.LITHIUM_TEST_PGLITE),engine=new PGlite();
 // pg returns bytea as Buffer and supports multi-statement DDL via the simple query protocol.
 const db={query:async(sql,args)=>{
  if(sql.startsWith('CREATE SCHEMA'))return engine.exec(sql);
  const result=await engine.query(sql,args);
  for(const row of result.rows)if(row.data instanceof Uint8Array)row.data=Buffer.from(row.data);
  return result;
 }};
 try{
  const f=fixture(db),old=f.archive.get;
  let n=0;f.archive.get=async path=>++n===4?Buffer.from('changed'):old(path);
  await assert.rejects(importPostgres({...f,apply:true}),/Source changed/);
  f.archive.get=old;
  assert.equal((await importPostgres({...f,apply:true})).applied,true);
  await assert.rejects(importPostgres({...f,apply:true}),/populated/);
  const a=postgresState(scope,db),b=postgresState(scope,db);
  const value=await a.load();await b.load();await a.save(value);await assert.rejects(b.save(value),/conflict/);
  const storage=postgresArchiveStorage(scope,db),archive=createSupabaseArchive({guildId,storage});
  assert.deepEqual(await archive.read(ticketId,false),f.snapshot);
  assert.deepEqual((await archive.files(ticketId,[f.hash])).get(f.hash),f.asset);
  await archive.files(ticketId,[],{kind:'violation',expected:false,actor:guildId});
  assert.equal((await archive.read(ticketId,false)).review.violation.active,true);
  assert.equal(await archive.publish(ticketId,'new',f.snapshot,[]),'lithium-postgres://archive/ticket-'+ticketId+'.txt');
  assert.equal(await archive.purge(),3);assert.deepEqual(await storage.list(),[]);
 }finally{await engine.close();}
});
