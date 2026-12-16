import {Client} from 'pg';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {databaseOptions} from '../src/postgres-store.js';

export const tables='entitlements,free_checkpoints,giveaway_awards,license_keys,lithium_audit_events,lithium_bot_state,rate_limits,redemptions,resellers,role_removals,site_status,support_ai_daily_usage,support_ai_log,support_upload_tickets,support_uploads,verification_assoc,verification_attempt_budget,verification_audit,verification_bindings,verification_challenges,verification_jobs,verification_network_quota,verification_policy,verification_request_budget,verification_verified_members'.split(',');
const hash=value=>createHash('sha256').update(value).digest('hex');
const identities=`SELECT i.provider_id AS discord_id,i.user_id
 FROM auth.identities i JOIN auth.users u ON u.id=i.user_id
 WHERE i.provider='discord' AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=now())`;
async function snapshot(db,select){
 // Never parse database numbers through JS. Preserve bigint fields and array contents.
 const {rows}=await db.query("SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text COLLATE \"C\"),'[]')::text AS data,count(*)::int AS n FROM ("+select+") r");
 const {data,n}=rows[0];
 if(Buffer.byteLength(data)>32*1024*1024)throw Error('Snapshot too large');
 return {data,n};
}
export async function importAccounts(source,target,apply=false){
 await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 let writing=false;
 try{
  await source.query("SET LOCAL TIME ZONE 'UTC'");
  const inventory=await source.query("SELECT tablename FROM pg_tables WHERE schemaname='public'");
  if(inventory.rows.map(r=>r.tablename).sort().join()!==tables.join())throw Error('Source inventory changed');
  if((await target.query("SELECT 1 FROM pg_namespace WHERE nspname='lithium_import' UNION ALL SELECT 1 WHERE to_regclass('public.lithium_identities') IS NOT NULL")).rows.length)throw Error('Destination occupied');
  const links=await snapshot(source,identities);
  const ids=JSON.parse(links.data);
  if(!ids.length||ids.some(i=>!/^\d{17,20}$/.test(i.discord_id)||!i.user_id)||['discord_id','user_id'].some(k=>new Set(ids.map(i=>i[k])).size!==ids.length))throw Error('Ambiguous identity');
  if(apply){
   await target.query('BEGIN');writing=true;
   await target.query('CREATE SCHEMA lithium_import');
   await target.query('REVOKE ALL ON SCHEMA lithium_import FROM PUBLIC');
   await target.query('CREATE TABLE lithium_import.snapshots(name text PRIMARY KEY, records jsonb NOT NULL, digest text NOT NULL)');
   await target.query('CREATE TABLE public.lithium_identities(discord_id text PRIMARY KEY,user_id uuid UNIQUE NOT NULL)');
   await target.query('REVOKE ALL ON public.lithium_identities FROM PUBLIC');
   await target.query('ALTER TABLE public.lithium_identities ENABLE ROW LEVEL SECURITY');
   await target.query('INSERT INTO public.lithium_identities SELECT * FROM jsonb_to_recordset($1::jsonb) AS r(discord_id text,user_id uuid)',[links.data]);
   if((await snapshot(target,'SELECT * FROM public.lithium_identities')).data!==links.data)throw Error('Identity mismatch');
  }
  let count=0;
  for(const name of tables){
   const {data,n}=await snapshot(source,'SELECT * FROM public.'+name);
   count+=n;
   if(apply){
    const digest=hash(data);
    await target.query('INSERT INTO lithium_import.snapshots VALUES($1,$2::jsonb,$3)',[name,data,digest]);
    const result=await target.query('SELECT records::text AS data FROM lithium_import.snapshots WHERE name=$1',[name]);
    if(hash(result.rows[0].data)!==digest)throw Error('Snapshot mismatch');
   }
  }
  if(writing){await target.query('COMMIT');writing=false;}
  return {applied:apply,identities:ids.length,tables:tables.length,records:count};
 }finally{
  try{if(writing)await target.query('ROLLBACK');}finally{await source.query('ROLLBACK');}
 }
}
async function run(){
 const args=process.argv.slice(2);
 if(args.length&&args.join(' ')!=='--apply')throw Error('Invalid arguments');
 const from=databaseOptions({LITHIUM_DATABASE_URL:process.env.LITHIUM_SOURCE_URL,LITHIUM_DATABASE_CA:process.env.LITHIUM_SOURCE_CA});
 const to=databaseOptions();
 if(![from.host,from.user].some(v=>v.split('.').includes('osavauxqnqfecpxahwgp'))||from.host===to.host||to.host.includes('supabase'))throw Error('Wrong source or destination');
 const src=new Client(from),dst=new Client(to);
 try{await src.connect();await dst.connect();console.log(await importAccounts(src,dst,args.length===1));}
 finally{await Promise.allSettled([src.end(),dst.end()]);}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)run().catch(()=>{console.error('Account import failed. Check inventory, identity mappings and destination.');process.exitCode=1;});
