import {createDecipheriv,createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {stateBackend} from '../src/state-backend.js';
import {createArchiveStorage,validArchivePath} from '../src/supabase-archive.js';
import {postgresPool,postgresState,postgresArchiveStorage} from '../src/postgres-store.js';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function verifyState(record,key,scope){
 if(record?.version!==1)throw Error('Missing source state');
 const decipher=createDecipheriv('aes-256-gcm',Buffer.from(key,'base64'),Buffer.from(record.iv,'base64'));
 decipher.setAAD(Buffer.from(scope));decipher.setAuthTag(Buffer.from(record.tag,'base64'));
 const data=JSON.parse(Buffer.concat([decipher.update(Buffer.from(record.data,'base64')),decipher.final()]));
 if(!data.settings||!data.tickets||!data.usage||!Array.isArray(data.audit))throw Error('Invalid source state');
}
async function inventory(storage){
 await storage.checkPrivate();
 const paths=[];
 for(const root of await storage.list()){
  if(/^files-[a-f0-9]{16}$/.test(root))paths.push(...await storage.list(root));
  else paths.push(root);
 }
 if(new Set(paths).size!==paths.length||paths.some(p=>!validArchivePath(p)))throw Error('Invalid archive listing');
 return paths.sort();
}
async function manifest(storage,guildId){
 const paths=await inventory(storage),names=new Set(paths),hashes=new Map();
 let bytes=0;
 for(const path of paths){
  const ticket=path.slice(0,6)==='files-'?path.slice(6,22):path.slice(7,23);
  const data=await storage.get(path),hash=digest(data);
  if(!names.has('ticket-'+ticket+'.txt')||!data.length)throw Error('Incomplete archive');
  if(path.includes('/')&&(data.length>8000000||!path.endsWith('/'+hash)))throw Error('Invalid asset');
  if(path.endsWith('.json')){
   const s=JSON.parse(data);
   if(s.version!==1||s.guildId!==guildId||s.ticketId!==ticket||!Array.isArray(s.messages)||s.messages.length>10000)throw Error('Invalid transcript');
   for(const m of s.messages)for(const a of m.attachments||[])if(a.hash&&!names.has('files-'+ticket+'/'+a.hash))throw Error('Missing asset');
  }
  hashes.set(path,hash);bytes+=data.length;
 }
 return {hashes,bytes};
}
async function requireEmpty(db,scope){
 for(const table of ['lithium_private.bot_state','lithium_private.transcript_objects']){
  const {rows}=await db.query('SELECT to_regclass($1) IS NOT NULL AS present',[table]);
  if(rows[0].present&&(await db.query('SELECT 1 FROM '+table+' WHERE scope=$1 LIMIT 1',[scope])).rows.length)throw Error('Destination already populated');
 }
}
export async function importPostgres({db,state,archive,scope,key,apply=false}){
 const destination=postgresState(scope,db),objects=postgresArchiveStorage(scope,db);
 await requireEmpty(db,scope);
 const envelope=await state.load();
 verifyState(envelope,key,scope);
 const {hashes,bytes}=await manifest(archive,scope.split(':')[1]);
 const result={objects:hashes.size,bytes,applied:apply};
 if(!apply)return result;
 await db.query('BEGIN');
 try{
  await db.query(`CREATE SCHEMA IF NOT EXISTS lithium_private;
   CREATE TABLE IF NOT EXISTS lithium_private.bot_state(scope text PRIMARY KEY,revision bigint NOT NULL CHECK(revision>0),envelope jsonb NOT NULL);
   CREATE TABLE IF NOT EXISTS lithium_private.transcript_objects(scope text NOT NULL,path text NOT NULL,data bytea NOT NULL CHECK(octet_length(data)<=64000000),PRIMARY KEY(scope,path));
   LOCK TABLE lithium_private.bot_state,lithium_private.transcript_objects IN SHARE ROW EXCLUSIVE MODE`);
  await objects.checkPrivate();
  await requireEmpty(db,scope);
  await db.query('INSERT INTO lithium_private.bot_state(scope,revision,envelope) VALUES($1,1,$2)',[scope,envelope]);
  if(!isDeepStrictEqual(await destination.load(),envelope))throw Error('State verification failed');
  for(const [path,hash] of hashes){
   const data=await archive.get(path);
   if(digest(data)!==hash)throw Error('Source changed');
   await db.query('INSERT INTO lithium_private.transcript_objects(scope,path,data) VALUES($1,$2,$3)',[scope,path,data]);
   if(digest(await objects.get(path))!==hash)throw Error('Object verification failed');
  }
  if(!isDeepStrictEqual(await inventory(objects),[...hashes.keys()])||!isDeepStrictEqual(await inventory(archive),[...hashes.keys()])||!isDeepStrictEqual(await state.load(),envelope))throw Error('Inventory changed');
  await db.query('COMMIT');
  return result;
 }catch(error){await db.query('ROLLBACK');throw error;}
}
async function main(){
 const args=process.argv.slice(2);
 if(args.length>1||args.length&&args[0]!=='--apply')throw Error('Invalid arguments');
 const {DISCORD_APP_ID,DISCORD_GUILD_ID,CONFIG_MASTER_KEY,SUPABASE_SERVICE_ROLE_KEY}=process.env;
 const scope=DISCORD_APP_ID+':'+DISCORD_GUILD_ID;
 if(!SUPABASE_SERVICE_ROLE_KEY||!CONFIG_MASTER_KEY)throw Error('Missing credentials');
 const pool=postgresPool(),db=await pool.connect();
 try{
  const result=await importPostgres({db,state:stateBackend(SUPABASE_SERVICE_ROLE_KEY,scope),archive:createArchiveStorage({key:SUPABASE_SERVICE_ROLE_KEY,strict:true}),scope,key:CONFIG_MASTER_KEY,apply:args.includes('--apply')});
  console.log(result.applied?'Verified import committed':'Read-only preflight passed. Stop source writers before --apply.',result.objects,'objects',result.bytes,'bytes');
 }finally{db.release();await pool.end();}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)main().catch(()=>{console.error('Import failed. Check source, credentials and destination before retrying.');process.exitCode=1;});
