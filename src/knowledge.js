import {readFile} from 'node:fs/promises';
import {Routes} from '@discordjs/core';
import {config,loadKnowledge} from './config.js';
import {readBounded,safeLog,snowflake} from './security.js';
import {redact,wrapUntrusted} from './guard.js';

let index=[],guide=[],lastRefresh=null,failures=[],refreshing,timer;
const tokens=s=>String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu)||[];
export function stripHtml(html){return String(html).replace(/<(script|style|nav|header|footer)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]*>/g,' ').replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g,x=>({'&nbsp;':' ','&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'"}[x])).replace(/\s+/g,' ').trim();}
function chunks(text,source,title,notes=false){const out=[];text=redact(text).slice(0,60000);for(let n=0;n<text.length;n+=680){const content=text.slice(n,n+800);out.push({content,source,title,notes,words:tokens(content)});}return out;}
function siteUrl(value){const u=new URL(value);if(u.protocol!=='https:'||u.hostname!=='lithium-exec.com'||u.port||u.username||u.password||u.search||u.hash)throw new Error('Unapproved knowledge URL');return u.href;}
async function fetchText(url,signal){const response=await fetch(siteUrl(url),{redirect:'error',signal:signal||AbortSignal.timeout(10000)});if(!response.ok)throw new Error('Knowledge unavailable');return (await readBounded(response,300000)).toString('utf8');}
export async function rebuildKnowledge(rest){
 if(refreshing)return refreshing;
 refreshing=(async()=>{
  const c=JSON.parse(await readFile(new URL('../knowledge.config.json',import.meta.url),'utf8'));
  if(c.notes_file!=='knowledge.md'||!Array.isArray(c.site_pages)||c.site_pages.length>15||!Array.isArray(c.discord_channels)||c.discord_channels.length>20)throw new Error('Invalid knowledge config');
  const next=[],nextGuide=[],failed=[];
  for(const url of c.site_pages){try{const html=await fetchText(url);next.push(...chunks(stripHtml(html),siteUrl(url),stripHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]||'Lithium')));}catch{failed.push('Website source unavailable');}}
  if(rest)for(const entry of c.discord_channels){try{
   if(!snowflake(entry.id)||/staff|test|admin|ticket|log/i.test(entry.name+' '+entry.purpose))throw new Error('Excluded channel');
   const ch=await rest.get(Routes.channel(entry.id));
   if(ch.guild_id!==config.guildId||ch.type!==0||/staff|test|admin|ticket|log/i.test(ch.name)||ch.id===config.logChannel||ch.parent_id===config.ticketCategory)throw new Error('Excluded channel');
   // Only globally readable channels. Never index private role/member overrides or private categories.
   const roles=await rest.get(Routes.guildRoles(config.guildId));
   let visible=!!(BigInt(roles.find(r=>r.id===config.guildId)?.permissions||0)&1024n);
   const everyone=(ch.permission_overwrites||[]).find(p=>p.id===config.guildId);
   if(everyone){if(BigInt(everyone.deny||0)&1024n)visible=false;if(BigInt(everyone.allow||0)&1024n)visible=true;}
   if(!visible)throw new Error('Private channel');
   if(ch.parent_id){const parent=await rest.get(Routes.channel(ch.parent_id));if(/staff|test|admin/i.test(parent.name))throw new Error('Excluded category');}
   const purpose=redact(String(entry.purpose||'')).slice(0,150);nextGuide.push({id:entry.id,name:String(ch.name).slice(0,80),purpose});
   next.push(...chunks(`${ch.name}: ${purpose}`,`https://discord.com/channels/${config.guildId}/${entry.id}`,ch.name));
   if(entry.include_pins){const pins=await rest.get(`/channels/${entry.id}/messages/pins`,{query:new URLSearchParams({limit:'50'})});for(const item of pins.items||[]){const m=item.message; if(m?.content)next.push(...chunks(m.content,`https://discord.com/channels/${config.guildId}/${entry.id}/${m.id}`,ch.name));}}
  }catch{failed.push('Discord source excluded or unavailable');}}
  index=next;guide=nextGuide;lastRefresh=new Date().toISOString();failures=failed;return knowledgeStatus();
 })().finally(()=>{refreshing=null;});return refreshing;
}
export function knowledgeStatus(){return {lastRefresh,passages:index.length,channels:guide.length,failures:[...failures]};}
export function channelGuide(){return guide.map(c=>`${c.name}: ${c.purpose}`).join('\n').slice(0,2000);}
export function searchKnowledge(query){
 const docs=[...chunks(loadKnowledge(),'team-notes','Lithium team notes',true),...index];
 const terms=[...new Set(tokens(String(query).slice(0,500)))];if(!terms.length)return [];
 const avg=docs.reduce((n,d)=>n+d.words.length,0)/(docs.length||1)||1;
 const counts=new Map(terms.map(t=>[t,docs.filter(d=>d.words.includes(t)).length]));
 return docs.map(d=>({...d,score:terms.reduce((s,t)=>{const f=d.words.filter(w=>w===t).length;return s+Math.log(1+(docs.length-counts.get(t)+0.5)/(counts.get(t)+0.5))*f*2.2/(f+1.2*(0.25+0.75*d.words.length/avg));},0)*(d.notes?2:1)})).filter(d=>d.score>0).sort((a,b)=>b.score-a.score).slice(0,6).map(({content,source,title})=>({content:wrapUntrusted(content,'attachment'),source,title}));
}
export function startKnowledge(rest){rebuildKnowledge(rest).catch(e=>safeLog('[knowledge]',e));timer=setInterval(()=>rebuildKnowledge(rest).catch(e=>safeLog('[knowledge]',e)),config.knowledgeRefreshHours*3600000);timer.unref();}
export function stopKnowledge(){clearInterval(timer);}

// Parse only literals; downloaded JavaScript is never executed (no eval/vm/import).
export function parseDataLiteral(source,name){
 const clean=source.replace(/\/\*[\s\S]*?\*\//g,'');const match=new RegExp('^\\s*window\\.'+name+'\\s*=\\s*').exec(clean);if(!match)throw new Error('Unexpected data format');
 let at=match[0].length,nodes=0;
 const ws=()=>{while(/\s/.test(clean[at]||'')&&at<clean.length)at++;};
 function value(depth=0){if(++nodes>5000||depth>12)throw new Error('Data too complex');ws();const c=clean[at++];
  if(c==='"'||c==="'"){let out='';while(at<clean.length){const x=clean[at++];if(x===c)return out;if(x==='\\'){const e=clean[at++];if(e==='u'){const h=clean.slice(at,at+4);if(!/^[a-f0-9]{4}$/i.test(h))throw new Error('Bad escape');out+=String.fromCharCode(parseInt(h,16));at+=4;}else{const escapes={n:'\n',r:'\r',t:'\t',b:'\b',f:'\f','\\':'\\','"':'"',"'":"'",'/':'/'};if(!(e in escapes))throw new Error('Bad escape');out+=escapes[e];}}else out+=x;}throw new Error('Unterminated string');}
  if(c==='{'||c==='['){const obj=c==='{'?Object.create(null):[],end=c==='{'?'}':']';ws();while(clean[at]!==end){if(c==='{'){ws();let key;if(/["']/.test(clean[at]))key=value(depth+1);else{const k=/^[a-zA-Z_][\w]*/.exec(clean.slice(at));if(!k)throw new Error('Invalid key');key=k[0];at+=key.length;}if(['__proto__','constructor','prototype'].includes(key))throw new Error('Invalid key');ws();if(clean[at++]!==':')throw new Error('Missing colon');obj[key]=value(depth+1);}else obj.push(value(depth+1));ws();if(clean[at]===end)break;if(clean[at++]!==',')throw new Error('Missing comma');ws();}at++;return obj;}
  at--;const scalar=/^(?:true|false|null|-?\d+(?:\.\d+)?)/.exec(clean.slice(at));if(!scalar)throw new Error('Not literal data');at+=scalar[0].length;return JSON.parse(scalar[0]);
 }
 const result=value();if(!/^\s*;?\s*$/.test(clean.slice(at)))throw new Error('Trailing executable code');return result;
}
let statusCache;
export const COMMERCE_FEED='https://osavauxqnqfecpxahwgp.supabase.co/functions/v1/support-commerce';
async function fetchCatalogSource(url,signal){
 if(url!==COMMERCE_FEED)return fetchText(url,signal);
 const response=await fetch(COMMERCE_FEED,{redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000)});
 if(!response.ok)throw new Error('Public commerce feed unavailable');return (await readBounded(response,16000)).toString('utf8');
}
export async function getServiceStatus({signal}={}){
 if(statusCache&&Date.now()-statusCache.at<30000)return statusCache.value;
 try{const status=parseDataLiteral(await fetchText('https://lithium-exec.com/status-data.js',signal),'LITHIUM_STATUS');const changes=parseDataLiteral(await fetchText('https://lithium-exec.com/changelog-data.js',signal),'LITHIUM_CHANGELOG');
  if(!['working','updating','down'].includes(status.state)||!Array.isArray(changes))throw new Error('Invalid status');
  const value={state:status.state,client_version:redact(String(status.roblox||'')).slice(0,80),note:redact(String(status.note||'')).slice(0,500),updated:String(status.updated||'').slice(0,10),releases:changes.slice(0,3).map(c=>({version:redact(String(c.version||'')).slice(0,80),date:String(c.date||'').slice(0,10),title:redact(String(c.title||'')).slice(0,200),items:(Array.isArray(c.items)?c.items:[]).slice(0,10).map(i=>redact(String(i)).slice(0,300))}))};statusCache={at:Date.now(),value};return value;
 }catch{return {available:false,message:'Website status could not be retrieved. Use the configured server status indicator if available; do not infer working status.'};}
}

export function parseWebsiteCatalog(html,checkoutSource=''){
 const section=html.match(/<section\b[^>]*\bid=["']pricing["'][^>]*>([\s\S]*?)<\/section>/i)?.[1];
 if(!section)throw new Error('Pricing section missing');
 const plans=[...section.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].slice(0,10).map(([,article])=>{
  const field=name=>stripHtml(article.match(new RegExp(`<[^>]+class=["'](?:[^"']*\\s)?${name}(?:\\s[^"']*)?["'][^>]*>([\\s\\S]*?)<\\/[^>]+>`,'i'))?.[1]||'');
  const name=field('plan__name'),price=field('plan__price'),period=field('plan__period');
  const features=[...article.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(m=>redact(stripHtml(m[1])).slice(0,180)).slice(0,8);
  return {name:redact(name).slice(0,60),price:redact(price).slice(0,60),period:redact(period).slice(0,80),features};
 }).filter(p=>p.name&&p.price);
 if(!plans.length)throw new Error('No current public plans');
 let checkoutConfigured=false;try{const products=parseDataLiteral(checkoutSource,'LITHIUM_KOMERZA');checkoutConfigured=['starter','pro','lifetime'].some(k=>typeof products[k]?.productId==='string'&&/^[a-f0-9-]{36}$/i.test(products[k].productId));}catch{}
 return {plans,pricing_url:'https://lithium-exec.com/#pricing',direct_sales:checkoutConfigured,checkout:checkoutConfigured?'Choose a plan on the website, sign in, then use Pay on the dashboard to open the embedded checkout.':'Checkout configuration not confirmed.',payment_methods:{verified:false,methods:[],message:'The public pricing/config pages do not disclose the merchant-enabled payment methods. Do not infer PayPal/card support from general Komerza capabilities. Use live merchant payment metadata if supplied; otherwise explain this specific limitation and exact checkout steps.'}};
}
export async function getWebsiteCatalog({signal,fetchSource=fetchCatalogSource}={}){
 try{
  const [html,checkout]=await Promise.all([fetchSource('https://lithium-exec.com/',signal),fetchSource('https://lithium-exec.com/komerza-config.js',signal).catch(()=>'')]);
  const result=parseWebsiteCatalog(html,checkout);
  // Only pinned public feeds; no credentials, arbitrary URLs or guessed processor APIs.
  for(const url of [COMMERCE_FEED,'https://lithium-exec.com/support-commerce.json']){
   try{const meta=JSON.parse(await fetchSource(url,signal));const updated=Date.parse(meta.updated_at);if(meta.schema===1&&Number.isFinite(updated)&&updated<=Date.now()+60000&&updated>Date.now()-86400000&&Array.isArray(meta.payment_methods)&&meta.payment_methods.length<=20&&meta.payment_methods.every(x=>typeof x==='string'&&/^[\p{L}\p{N} ()+.,/-]{1,60}$/u.test(x))&&meta.payment_methods.length){result.payment_methods={verified:true,methods:meta.payment_methods,updated_at:meta.updated_at,source:url,source_type:meta.source==='komerza'?'komerza':'merchant_published',message:meta.source==='manual'?'Merchant-confirmed manual list; timestamp is feed generation time, not proof of a fresh processor check. Final availability may vary by country/order.':'Merchant-published enabled methods; final availability may vary by country/order.'};break;}}catch{signal?.throwIfAborted();}
  }
  return {available:true,checked_at:new Date().toISOString(),...result};
 }catch{signal?.throwIfAborted();return {available:false,message:'Live public website pricing could not be read; do not quote remembered prices as current.'};}
}
