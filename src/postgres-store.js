import {Pool} from 'pg';
import {validArchivePath} from './supabase-archive.js';

let shared;
export const postgresEnabled=()=>Boolean(process.env.LITHIUM_DATABASE_URL?.trim());
export function databaseOptions(env=process.env){
 try{
  const url=new URL(env.LITHIUM_DATABASE_URL);
  if(!['postgresql:','postgres:'].includes(url.protocol)||!url.hostname||!url.username||!url.password||url.pathname.length<2||url.hash)throw Error();
  // Never let connection-string options override TLS or load arbitrary local files.
  for(const [k,v] of url.searchParams)if(k!=='sslmode'||!['require','verify-full'].includes(v))throw Error();
  const ca=env.LITHIUM_DATABASE_CA?.trim().replaceAll('\\n','\n');
  return {host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port||5432),user:decodeURIComponent(url.username),
   password:decodeURIComponent(url.password),database:decodeURIComponent(url.pathname.slice(1)),ssl:{rejectUnauthorized:true,...(ca?{ca}:{})},
   connectionTimeoutMillis:10000,statement_timeout:60000,max:6,allowExitOnIdle:true};
 }catch{throw new Error('Invalid PostgreSQL connection configuration');}
}
export function postgresPool(){
 if(!shared){
  shared=new Pool(databaseOptions());
  shared.on('error',()=>console.error('[postgres] Idle connection lost'));
 }
 return shared;
}
const checkScope=scope=>{if(!/^\d{17,20}:\d{17,20}$/.test(scope))throw new Error('Invalid storage scope');};
export function postgresState(scope,db){
 checkScope(scope);
 let revision;
 return {
  async load(){
   const {rows}=await (db??postgresPool()).query('SELECT revision,envelope FROM lithium_private.bot_state WHERE scope=$1',[scope]);
   const next=Number(rows[0]?.revision);
   if(rows.length!==1||!Number.isSafeInteger(next)||next<1||rows[0].envelope?.version!==1)throw new Error('PostgreSQL state missing or invalid. Import before starting.');
   revision=next;return rows[0].envelope;
  },
  async save(envelope){
   if(!revision||envelope?.version!==1)throw new Error('State must be loaded before saving');
   const {rows}=await (db??postgresPool()).query('UPDATE lithium_private.bot_state SET envelope=$3, revision=revision+1 WHERE scope=$1 AND revision=$2 RETURNING revision',[scope,revision,envelope]);
   if(rows.length!==1||Number(rows[0].revision)!==revision+1)throw new Error('State revision conflict');
   revision++;
  }
 };
}
const maxBytes=64_000_000;
const validatePath=path=>{if(!validArchivePath(path))throw new Error('Invalid archive path');};
export function postgresArchiveStorage(scope,db=postgresPool()){
 checkScope(scope);
 return {
  reference:path=>{validatePath(path);return 'lithium-postgres://archive/'+path;},
  async checkPrivate(){
   const {rows}=await db.query(`SELECT NOT EXISTS (
    SELECT 1 FROM pg_namespace n, LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
    WHERE n.nspname='lithium_private' AND a.grantee<>n.nspowner
   ) AND has_schema_privilege('lithium_private','USAGE') AS private`);
   if(rows[0]?.private!==true)throw new Error('Private transcript schema required');
  },
  async get(path,{limit=maxBytes,missing=false}={}){
   validatePath(path);
   const {rows}=await db.query('SELECT data FROM lithium_private.transcript_objects WHERE scope=$1 AND path=$2',[scope,path]);
   if(!rows.length&&missing)return null;
   const data=rows[0]?.data;
   if(!Buffer.isBuffer(data)||data.length>Math.min(limit,maxBytes))throw new Error('Missing or oversized archive object');
   return data;
  },
  async put(path,data){
   validatePath(path);
   if(!Buffer.isBuffer(data)||data.length>maxBytes)throw new Error('Invalid archive object');
   await db.query('INSERT INTO lithium_private.transcript_objects(scope,path,data) VALUES ($1,$2,$3) ON CONFLICT(scope,path) DO UPDATE SET data=excluded.data',[scope,path,data]);
  },
  async list(prefix=''){
   if(prefix&&!/^files-[a-f0-9]{16}$/.test(prefix))throw new Error('Invalid archive prefix');
   const {rows}=await db.query(`SELECT DISTINCT CASE WHEN $2::text='' THEN split_part(path,'/',1) ELSE path END AS name
    FROM lithium_private.transcript_objects WHERE scope=$1 AND ($2='' OR path LIKE $2||'/%') ORDER BY name LIMIT 100001`,[scope,prefix]);
   if(rows.length>100000)throw new Error('Archive listing exceeds safe limit');
   return rows.map(r=>r.name);
  },
  async remove(paths){
   paths.forEach(validatePath);
   if(paths.length)await db.query('DELETE FROM lithium_private.transcript_objects WHERE scope=$1 AND path=ANY($2::text[])',[scope,paths]);
  }
 };
}
