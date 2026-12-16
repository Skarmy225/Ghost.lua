import {createHash,randomBytes} from 'node:crypto';

const routes=new Map([['/auth/discord/start','POST'],['/auth/discord/callback','GET'],['/auth/session','GET'],['/auth/logout','POST']]);
const flowCookie='__Host-lithium-flow',sessionCookie='__Host-lithium-session';
const nonce=()=>randomBytes(32).toString('base64url');
const digest=text=>createHash('sha256').update(text).digest('base64url');
const cookie=(key,value='',seconds=0)=>key+'='+value+'; Path=/; Max-Age='+seconds+'; Secure; HttpOnly; SameSite=Lax';
const valid=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
function readCookie(req,name){
 const matches=(req.headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(name+'='));
 const value=matches.length===1&&matches[0].slice(name.length+1);
 return valid(value)?digest(value):null;
}
async function discordJSON(path,options){
 const response=await fetch('https://discord.com/api/v10/'+path,{...options,signal:AbortSignal.timeout(6000),redirect:'error'});
 if(!response.ok){await response.body?.cancel();throw Error('Discord unavailable');}
 const chunks=[];let size=0;
 for await(const chunk of response.body){
  size+=chunk.length;
  if(size>32768)throw Error('Unexpected response size');
  chunks.push(chunk);
 }
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function linkedUser(pool,discord){
 const query=pool.query({text:'SELECT user_id FROM public.lithium_identities WHERE discord_id = $1 LIMIT 2',values:[discord],query_timeout:3000});
 let timer;
 try{
  const {rows}=await Promise.race([query,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Lookup timed out')),4000);})]);
  return rows.length===1&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(rows[0].user_id)?rows[0].user_id:null;
 }finally{clearTimeout(timer);}
}
function expire(map){
 const now=Date.now();
 for(const [key,item] of map){
  if(item.until>now)break;
  map.delete(key);
 }
}

// One instance per process. No listener, timers, or database writes at import time.
export function createDiscordLogin({pool,origin,appId,env=process.env}={}){
 if(env.DISCORD_LOGIN_ENABLED!=='true')return async()=>false;
 const secret=env.DISCORD_OAUTH_CLIENT_SECRET;
 if(!pool?.query||!secret?.trim()||!/^\d{17,20}$/.test(appId)||typeof origin!=='string'||!origin.startsWith('https://')||new URL(origin).origin!==origin)throw Error('Invalid Discord login configuration');
 const callback=origin+'/auth/discord/callback',flows=new Map(),sessions=new Map();
 let active=0;
 return async function handleDiscordLogin(req,res){
  const path=req.url.split('?')[0];
  if(!routes.has(path))return false;
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
  const reply=(status,data)=>{
   res.statusCode=status;
   res.setHeader('Content-Type','application/json; charset=utf-8');
   res.end(JSON.stringify(data));return true;
  };
  const error=(status,code)=>reply(status,{error:code});
  if(routes.get(path)!==req.method)return error(405,'method_not_allowed');
  if(req.url.length>4096)return error(414,'invalid_request');
  const from=req.headers.origin;
  const isCallback=path==='/auth/discord/callback';
  if(!isCallback&&((from!==undefined&&from!==origin)||req.method==='POST'&&(from!==origin||req.headers['x-lithium-csrf']!=='1')||
   req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))return error(403,'origin_denied');
  expire(flows);expire(sessions);
  const browser=readCookie(req,flowCookie),session=readCookie(req,sessionCookie);
  if(path==='/auth/logout'){
   flows.delete(browser);sessions.delete(session);
   res.setHeader('Set-Cookie',[cookie(flowCookie),cookie(sessionCookie)]);
   return reply(200,{authenticated:false});
  }
  if(path==='/auth/discord/start'){
   if(flows.size>=2000)return error(503,'busy');
   flows.delete(browser);
   const id=nonce(),state=nonce(),verifier=nonce();
   flows.set(digest(id),{state,verifier,until:Date.now()+300000});
   res.setHeader('Set-Cookie',cookie(flowCookie,id,300));
   const params=new URLSearchParams({response_type:'code',client_id:appId,scope:'identify',redirect_uri:callback,state,code_challenge:digest(verifier),code_challenge_method:'S256'});
   return reply(200,{url:'https://discord.com/oauth2/authorize?'+params});
  }
  if(active>=32)return error(503,'busy');
  active++;
  try{
   if(path==='/auth/session'){
    const current=sessions.get(session);
    if(!current)return reply(200,{authenticated:false});
    const user=await linkedUser(pool,current.discord);
    if(user!==current.user||current.until<=Date.now()||sessions.get(session)!==current){
     sessions.delete(session);
     return reply(200,{authenticated:false});
    }
    return reply(200,{authenticated:true,user_id:user,discord_id:current.discord});
   }
   const params=new URL(req.url,origin).searchParams;
   const one=name=>params.getAll(name).length===1?params.get(name):null;
   const flow=flows.get(browser),code=one('code');
   if(!flow||flow.used||flow.state!==one('state')||params.has('error')||one('iss')!=='https://discord.com'||!code||code.length>1024)return error(400,'invalid_callback');
   flow.used=true;
   res.setHeader('Set-Cookie',cookie(flowCookie));
   const token=await discordJSON('oauth2/token',{method:'POST',body:new URLSearchParams({
    client_id:appId,client_secret:secret,grant_type:'authorization_code',code,code_verifier:flow.verifier,redirect_uri:callback
   })});
   if(token.token_type?.toLowerCase()!=='bearer'||!token.access_token||token.scope!=='identify')return error(502,'identity_unavailable');
   const me=await discordJSON('users/@me',{headers:{authorization:'Bearer '+token.access_token}});
   if(typeof me.id!=='string'||!/^\d{17,20}$/.test(me.id)||me.bot)return error(403,'identity_denied');
   const user=await linkedUser(pool,me.id);
   if(!user)return error(403,'account_not_linked');
   if(flow.until<=Date.now()||flows.get(browser)!==flow)return error(400,'invalid_callback');
   flows.delete(browser);
   if(sessions.size>=10000)return error(503,'busy');
   sessions.delete(session);
   const id=nonce();
   sessions.set(digest(id),{user,discord:me.id,until:Date.now()+8*3600000});
   res.setHeader('Set-Cookie',[cookie(flowCookie),cookie(sessionCookie,id,28800)]);
   res.setHeader('Location',origin+'/');
   res.statusCode=303;res.end();return true;
  }catch{return error(503,'login_unavailable');}
  finally{active--;}
 };
}
