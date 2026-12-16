import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createDiscordLogin} from '../src/discord-login.js';

const origin='https://site.example',appId='111111111111111111',discord='222222222222222222',uid='00000000-0000-4000-8000-000000000001';
const env={DISCORD_LOGIN_ENABLED:'true',DISCORD_OAUTH_CLIENT_SECRET:'fixture-secret'};
const start='/auth/discord/start',logout='/auth/logout',session='/auth/session';
const post={origin,'x-lithium-csrf':'1'};
function setup(t){
 const calls=[],queries=[],links=[{user_id:uid}];
 const pool={query:async q=>{queries.push(q);return {rows:links};}};
 const handle=createDiscordLogin({origin,appId,pool,env});
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  calls.push({url,options});
  return Response.json(url.endsWith('/token')?{token_type:'Bearer',scope:'identify',access_token:'fixture-token'}:{id:discord});
 });
 async function run(url,method='GET',headers={}){
  const res={headers:{},setHeader(k,v){this.headers[k]=v;},end(v){this.body=v&&JSON.parse(v);}};
  res.handled=await handle({url,method,headers},res);
  return res;
 }
 async function begin(){
  const result=await run(start,'POST',post);
  const auth=new URL(result.body.url);
  const path='/auth/discord/callback?'+new URLSearchParams({state:auth.searchParams.get('state'),code:'sample',iss:'https://discord.com',discord_id:appId});
  const cookie=result.headers['Set-Cookie'].split(';')[0];
  return {path,cookie,auth};
 }
 return {run,begin,calls,queries,links};
}
test('disabled by default and rejects noncanonical configuration',async()=>{
 assert.equal(await createDiscordLogin({env:{}})(),false);
 for(const invalid of ['http://site.example','https://site.example/','https://user@site.example','https://site.example/x']){
  assert.throws(()=>createDiscordLogin({pool:{query(){}},origin:invalid,env,appId}));
 }
});
test('exact origin and CSRF header required on both POST routes',async t=>{
 const {run}=setup(t);
 assert.equal((await run('/other')).handled,false);
 for(const path of [start,logout]){
  assert.equal((await run(path)).statusCode,405);
  for(const headers of [{},{origin},{...post,origin:origin+'.bad'},{...post,'sec-fetch-site':'cross-site'}])assert.equal((await run(path,'POST',headers)).statusCode,403);
 }
 assert.equal((await run(session,'GET',{origin:'null'})).statusCode,403);
});
test('state, browser cookie, issuer, expiration and single use required',async t=>{
 const {run,begin,calls}=setup(t);
 const {cookie,path}=await begin();
 assert.equal((await run(path)).statusCode,400);
 for(const url of [path+'&state=dup',path+'&code=dup',path.replace('discord.com','evil.example'),path.replace('state=','state=bad')]){
  assert.equal((await run(url,'GET',{cookie})).statusCode,400);
 }
 assert.equal(calls.length,0);
 const results=await Promise.all([run(path,'GET',{cookie}),run(path,'GET',{cookie})]);
 assert.deepEqual(results.map(r=>r.statusCode).sort(),[303,400]);
 assert.equal(calls.length,2);
 const later=await begin(),now=Date.now();
 t.mock.method(Date,'now',()=>now+301000);
 assert.equal((await run(later.path,'GET',{cookie:later.cookie})).statusCode,400);
});
test('PKCE exchange maps only Discord identity, rechecks links and clears revoked sessions',async t=>{
 const {run,begin,calls,queries,links}=setup(t);
 const {cookie,path,auth}=await begin();
 const result=await run(path,'GET',{cookie});
 assert.equal(result.headers.Location,origin+'/');
 assert.equal(result.headers['Cache-Control'],'no-store');
 assert.equal(auth.origin,'https://discord.com');
 assert.equal(auth.searchParams.get('scope'),'identify');
 assert.equal(auth.searchParams.get('code_challenge'),createHash('sha256').update(calls[0].options.body.get('code_verifier')).digest('base64url'));
 assert.equal(calls[0].options.redirect,'error');
 assert.equal(calls[1].options.headers.authorization,'Bearer fixture-token');
 assert.deepEqual(queries[0].values,[discord]);
 assert.match(queries[0].text,/discord_id = \$1/);
 const saved=result.headers['Set-Cookie'][1];
 assert.match(saved,/^__Host-.*Secure; HttpOnly; SameSite=Lax/);
 const headers={cookie:saved.split(';')[0]};
 const lookup=await run(session+'?user_id=attacker','GET',headers);
 assert.deepEqual(lookup.body,{authenticated:true,user_id:uid,discord_id:discord});
 assert.doesNotMatch(JSON.stringify([result,lookup]),/fixture-/);
 links.length=0;
 assert.equal((await run(session,'GET',headers)).body.authenticated,false);
 links.push({user_id:uid});
 assert.equal((await run(session,'GET',headers)).body.authenticated,false);
});
test('logout invalidates captured cookie and cancels outstanding flows',async t=>{
 const {run,begin}=setup(t);
 const flow=await begin();
 const auth=await run(flow.path,'GET',{cookie:flow.cookie});
 const cookie=auth.headers['Set-Cookie'][1].split(';')[0];
 const other=await begin();
 await run(logout,'POST',{...post,cookie:cookie+'; '+other.cookie});
 assert.equal((await run(session,'GET',{cookie})).body.authenticated,false);
 assert.equal((await run(other.path,'GET',{cookie:other.cookie})).statusCode,400);
});
test('unlinked identities and oversized provider responses fail closed',async t=>{
 const {run,begin,links}=setup(t);
 links.length=0;
 const a=await begin();
 assert.equal((await run(a.path,'GET',{cookie:a.cookie})).statusCode,403);
 globalThis.fetch.mock.mockImplementation(async()=>new Response('fixture-secret'.repeat(5000)));
 const b=await begin();
 const failed=await run(b.path,'GET',{cookie:b.cookie});
 assert.equal(failed.statusCode,503);
 assert.doesNotMatch(JSON.stringify(failed),/fixture-secret/);
});
