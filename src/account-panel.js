// Accounts & plans: the former Lithium-Auth bot, now part of this bot.
// - Customer panel (/panel type: Account): Link · Purchase · Redeem · Reset · Stats.
// - Plan role sync: keeps Starter/Pro/Lifetime roles matching the database (was the sync-roles cron).
// Every customer action is scoped to the Discord user who clicked; no input can name another account.
import {canRevoke,revokeFlow} from './revoke.js';
import {randomBytes} from 'node:crypto';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {adminCard} from './admin-layout.js';
import {safeLog,snowflake} from './security.js';
import {SUPPORT_PROJECT,supportBackendEnabled,supportRequest,getMyAccount,redeemKeyFor,resetHwid,markRoleSynced} from './account.js';
import {validateVerifiedRole} from './verification-core.js';
import {stageAudit,unstageAudit,recordAudit,auditId} from './audit-log.js';
import {FLAGS,STYLE,card,text,row,fmtDate,field} from './ui.js';

export const PLANS=['starter','pro','lifetime'];
export const PLAN_NAMES={starter:'Starter',pro:'Pro',lifetime:'Lifetime',free:'Free'};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYNC_EVERY_MS=10*60000,REMIND_DAYS=3,RESET_COOLDOWN_MS=3*86400000;
const site=()=>config.siteUrl||'https://lithium-exec.com';
const envRole=name=>{const v=String(process.env[name]||'').trim();return snowflake(v)?v:'';};

export function planSettings(){
 const saved=store.data.accountPlans||{},roles={};
 const env={starter:'DISCORD_ROLE_STARTER',pro:'DISCORD_ROLE_PRO',lifetime:'DISCORD_ROLE_LIFETIME'};
 for(const p of PLANS)roles[p]=saved.roles&&Object.hasOwn(saved.roles,p)?saved.roles[p]:envRole(env[p]);
 return {roles,syncEnabled:saved.syncEnabled===true,lastSync:saved.lastSync||null};
}
export const linkUrl=()=>`${SUPPORT_PROJECT}/auth/v1/authorize?provider=discord&redirect_to=${encodeURIComponent(site()+'/account.html')}&scopes=${encodeURIComponent('identify email guilds.join')}`;

// ---------------------------------------------------------------------------
// Customer panel
// ---------------------------------------------------------------------------
export function accountPanel(){
 return {flags:FLAGS.V2,components:[card([
  {type:9,components:[text('## Lithium Account\nManage your Lithium account from Discord.\n\n**Link** connect Discord · **Purchase** buy access · **Redeem** activate a key\n**Reset** reset your PC (HWID) · **Stats** view your plan')],accessory:{type:11,media:{url:`${site()}/logo-server.png`}}},
  row([{label:'Link',url:linkUrl()},{label:'Purchase',url:`${site()}/#pricing`},{label:'Redeem',id:'account:redeem',style:STYLE.SUCCESS},{label:'Reset',id:'account:reset',style:STYLE.SUCCESS},{label:'Stats',id:'account:stats',style:STYLE.SUCCESS}]),
 ])],allowed_mentions:{parse:[]}};
}
const say=(title,body,extra=[])=>[text(`### ${title}\n${body}`),...extra];
const respond=(rest,i,children)=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:4,data:{flags:FLAGS.V2|FLAGS.EPHEMERAL,components:[card(children)],allowed_mentions:{parse:[]}}}});
const defer=(rest,i,type=5)=>rest.post(Routes.interactionCallback(i.id,i.token),{body:type===5?{type:5,data:{flags:FLAGS.EPHEMERAL}}:{type}});
const finish=(rest,i,children)=>rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{flags:FLAGS.V2,components:[card(children)],allowed_mentions:{parse:[]}}});
const noAccount=()=>say('No Lithium account yet','Sign in on the website with this Discord account once. Your account is created automatically; then come back here.',[row([{label:'Link Discord',url:linkUrl()}])]);
const unavailable=()=>say('Account service unavailable','Please try again in a few minutes, or open a support ticket.');

// In-memory abuse limits (per Discord user). Bounded so a flood cannot grow memory.
const clicks=new Map(),redeems=new Map(),resets=new Map(),working=new Set();
function prune(map,older){if(map.size<5000)return;const now=Date.now();for(const [k,v]of map)if((Array.isArray(v)?v.at(-1)??0:v.expires??v)<now-older)map.delete(k);}
function throttled(user,action,ms=2500){const k=user+':'+action,now=Date.now();if((clicks.get(k)||0)>now-ms)return true;prune(clicks,60000);clicks.set(k,now);return false;}
/** 5 redeem attempts per user per 10 minutes, successful or not. */
export function redeemAllowed(user,now=Date.now()){const list=(redeems.get(user)||[]).filter(t=>t>now-600000);if(list.length>=5){redeems.set(user,list);return false;}list.push(now);redeems.set(user,list);prune(redeems,600000);return true;}

export function statsCard(a,roles=planSettings().roles){
 if(!a?.available)return unavailable();
 if(!a.linked)return noAccount();
 if(!a.active||!a.plan)return say('Your stats','**Plan:** none yet\nUse **Purchase** to pick a plan, or **Redeem** to activate a key.');
 const lines=[`**Plan:** ${PLAN_NAMES[a.plan]}`,`**Ends:** ${a.expires_at?`${fmtDate(a.expires_at)} · ${a.days_left} day${a.days_left===1?'':'s'} left`:'Never'}`];
 if(a.plan!=='free')lines.push(`**Role:** ${roles[a.plan]?`<@&${roles[a.plan]}>`:'Not configured'}`);
 lines.push(`**PC (HWID):** ${a.pc_linked?(a.pc_bound_at?`Linked since ${fmtDate(a.pc_bound_at)}`:'Linked'):'Not linked yet'}`);
 if(a.last_hwid_reset){const next=Date.parse(a.last_hwid_reset)+RESET_COOLDOWN_MS;lines.push(`**Next PC reset:** ${next>Date.now()?`<t:${Math.floor(next/1000)}:R>`:'Available now'}`);}
 return say('Your stats',lines.join('\n'));
}
const redeemErrors={KEY_FORMAT:"That doesn't look like a key. Keys look like `LITH-XXXXX-XXXXX-XXXXX-XXXXX`.",KEY_INVALID:"That key doesn't exist. Check it against your purchase DM or email.",KEY_USED:'That key has already been redeemed.',ALREADY_LIFETIME:'You already have Lifetime, so the key was not used. Keep it or gift it.'};
function activatedCard(r,role){
 const name=PLAN_NAMES[r.plan]??'Your plan',until=r.expires_at?`It's active until **${fmtDate(r.expires_at)}**.`:'It never expires.';
 const roleLine=r.plan==='free'?'':role==='added'?`\nYou now have the **${name}** role.`:role==='not_configured'?'':'\nYour role will be added shortly.';
 return say(`✅ ${name} activated`,`Thanks! ${until}${roleLine}`,[row([{label:'Open dashboard',url:`${site()}/dashboard`}])]);
}
const resetText=r=>r.ok?'Your PC link was reset. Open Lithium on the PC you want to use. Next reset available in **3 days**.':r.reason==='COOLDOWN'?`A reset is not available yet.${r.next_reset_at?` Next reset <t:${Math.floor(Date.parse(r.next_reset_at)/1000)}:R>.`:''}`:r.reason==='NO_PLAN'?'You need an active plan to reset your PC link.':r.reason==='NO_DEVICE'?'No PC is linked yet, so there is nothing to reset.':r.reason==='NO_ACCOUNT'?'No Lithium account is linked to this Discord yet. Use **Link** first.':'The reset could not be completed. Please open a ticket.';

// ---------------------------------------------------------------------------
// Plan roles
// ---------------------------------------------------------------------------
/** Re-validates saved plan roles live, so a role that later gains staff permissions is never handed out. */
export async function safePlanRoles(rest,roles=planSettings().roles){
 const [guildRoles,bot]=await Promise.all([rest.get(Routes.guildRoles(config.guildId)),rest.get(Routes.guildMember(config.guildId,config.appId))]);
 const out={};for(const p of PLANS){out[p]='';if(roles[p]&&!PLANS.some(other=>other!==p&&roles[other]===roles[p]))try{validateVerifiedRole(guildRoles,bot,roles[p],config.guildId);out[p]=roles[p];}catch{}}
 return out;
}
function requireSyncRoles(roles){
 if(!PLANS.every(p=>roles[p]))throw Object.assign(new Error('Incomplete plan roles'),{safeMessage:'Choose three distinct valid plan roles before running role sync.'});
}
/** Gives exactly the role for `plan` and removes the other plan roles. */
export async function giveRole(rest,discordId,plan,roles){
 roles=await safePlanRoles(rest,roles);
 const roleId=roles?.[plan];if(!roleId)return 'not_configured';
 let member;try{member=await rest.get(Routes.guildMember(config.guildId,discordId));}catch(e){if(e.status===404)return 'not_in_server';throw e;}
 for(const [other,id]of Object.entries(roles))if(other!==plan&&id&&member.roles?.includes(id))await rest.delete(Routes.guildMemberRole(config.guildId,discordId,id),{reason:'Lithium plan changed'});
 if(!member.roles?.includes(roleId))await rest.put(Routes.guildMemberRole(config.guildId,discordId,roleId),{reason:'Lithium plan active'});
 return 'added';
}
/** True when every plan role is gone (or the member left the server). */
export async function removePlanRoles(rest,discordId,roles,member){
 if(!member){try{member=await rest.get(Routes.guildMember(config.guildId,discordId));}catch(e){if(e.status===404)return true;return false;}}
 let ok=true;
 for(const id of Object.values(roles))if(id&&member.roles?.includes(id)){try{await rest.delete(Routes.guildMemberRole(config.guildId,discordId,id),{reason:'Lithium plan ended'});}catch(e){if(e.status!==404)ok=false;}}
 return ok;
}
async function dm(rest,user,title,body,button){
 try{const ch=await rest.post(Routes.userChannels(),{body:{recipient_id:user}});await rest.post(Routes.channelMessages(ch.id),{body:{flags:FLAGS.V2,components:[card([text(`### ${title}\n${body}`),...(button?[row([button])]:[])])],allowed_mentions:{parse:[]}}});return true;}catch{return false;}
}

/** Port of the sync-roles job. The database is the source of truth; Discord is made to match it. */
export async function runPlanSync(rest,{request=supportRequest,now=Date.now()}={}){
 const counts={reminded:0,removed:0,granted:0,notInServer:0,unlinked:0,restored:0,stripped:0,failed:0,membersScan:'ok'};
 const roles=await safePlanRoles(rest);
 requireSyncRoles(roles);
 const nowIso=encodeURIComponent(new Date(now).toISOString()),soonIso=encodeURIComponent(new Date(now+REMIND_DAYS*86400000).toISOString());
 const active=`or=(expires_at.is.null,expires_at.gt.${nowIso})`;
 const list=async path=>{const rows=await request(path);if(!Array.isArray(rows)||rows.some(r=>!r||typeof r!=='object'||('user_id'in r&&!UUID.test(r.user_id))||('discord_id'in r&&!snowflake(r.discord_id))||('plan'in r&&!['free',...PLANS].includes(r.plan))))throw new Error('Invalid sync data');return rows;};
 const stillActive=async id=>{const rows=await list(`entitlements?select=plan&discord_id=eq.${id}&plan=neq.free&or=(expires_at.is.null,expires_at.gt.${encodeURIComponent(new Date().toISOString())})&limit=1`);return rows[0]?.plan??null;};
 const patch=(path,body)=>request(path,{method:'PATCH',body:JSON.stringify(body),headers:{Prefer:'return=minimal'}});
 const renew={label:'Renew',url:`${site()}/#pricing`};

 // 1) Ending soon: one reminder.
 for(const e of await list(`entitlements?select=user_id,discord_id,plan,expires_at&reminded_at=is.null&plan=neq.free&expires_at=gt.${nowIso}&expires_at=lte.${soonIso}&limit=200`)){
  const days=Math.max(1,Math.ceil((Date.parse(e.expires_at)-now)/86400000)),name=PLAN_NAMES[e.plan]??'Your';
  await dm(rest,e.discord_id,`⏳ Your ${name} plan ends in ${days} day${days===1?'':'s'}`,`It ends on **${fmtDate(e.expires_at)}**. Renew before then to keep access and your **${name}** role.`,renew);
  await patch(`entitlements?user_id=eq.${e.user_id}`,{reminded_at:new Date(now).toISOString()});counts.reminded++;
 }
 // 2) Expired: remove roles, delete the plan row, tell them once.
 for(const e of await list(`entitlements?select=user_id,discord_id,plan&expires_at=lte.${nowIso}&limit=200`)){
  if(e.plan==='free'){await request(`entitlements?user_id=eq.${e.user_id}&expires_at=lte.${nowIso}`,{method:'DELETE',headers:{Prefer:'return=minimal'}});counts.removed++;continue;}
  if(await stillActive(e.discord_id))continue;
  if(!await removePlanRoles(rest,e.discord_id,roles)){counts.failed++;continue;}
  const deleted=await request(`entitlements?user_id=eq.${e.user_id}&expires_at=lte.${nowIso}&select=user_id`,{method:'DELETE',headers:{Prefer:'return=representation'}});
  if(Array.isArray(deleted)&&deleted.length)await dm(rest,e.discord_id,`Your ${PLAN_NAMES[e.plan]??''} plan has ended`,'Your plan role was removed. You can renew anytime and it comes straight back.',renew);
  counts.removed++;
 }
 // 3) Active but role not given yet.
 for(const p of await list(`entitlements?select=user_id,discord_id,plan&role_synced=eq.false&plan=neq.free&${active}&limit=200`)){
  if(await stillActive(p.discord_id)!==p.plan)continue;
  try{const r=await giveRole(rest,p.discord_id,p.plan,roles);if(r==='added'){await patch(`entitlements?user_id=eq.${p.user_id}`,{role_synced:true});counts.granted++;}else if(r==='not_in_server')counts.notInServer++;}catch(e){safeLog('[plan-sync-grant]',e);counts.failed++;}
 }
 // 4) Plans removed by an admin or by deletion: take the role away unless a new plan exists.
 for(const q of await list('role_removals?select=discord_id&limit=200')){
  const plan=await stillActive(q.discord_id);
  if(plan||await removePlanRoles(rest,q.discord_id,roles)){await request(`role_removals?discord_id=eq.${q.discord_id}`,{method:'DELETE',headers:{Prefer:'return=minimal'}});if(!plan)counts.unlinked++;}else counts.failed++;
 }
 // 5) Active plan whose role was removed in Discord: give it back (oldest-checked first).
 for(const c of await list(`entitlements?select=user_id,discord_id,plan,role_synced&plan=neq.free&${active}&order=role_checked_at.asc.nullsfirst&limit=200`)){
  if(await stillActive(c.discord_id)!==c.plan)continue;
  const roleId=roles[c.plan],update={role_checked_at:new Date(now).toISOString()};
  if(roleId){try{const member=await rest.get(Routes.guildMember(config.guildId,c.discord_id));if(!member.roles?.includes(roleId)){if(await giveRole(rest,c.discord_id,c.plan,roles)==='added'){counts.restored++;update.role_synced=true;}}else if(c.role_synced===false)update.role_synced=true;}catch(e){if(e.status!==404){safeLog('[plan-sync-restore]',e);counts.failed++;}}}
  await patch(`entitlements?user_id=eq.${c.user_id}`,update);
 }
 // 6) Members holding a plan role without that plan: fix it. Needs Server Members Intent in the Developer Portal.
 const planRoleIds=new Set(Object.values(roles).filter(Boolean));let after='0';
 scan:for(let page=0;page<10;page++){
  let members;try{members=await rest.get(Routes.guildMembers(config.guildId),{query:new URLSearchParams({limit:'1000',after})});}catch(e){counts.membersScan=`skipped (${e.status||'error'})`;break;}
  for(const m of members){
   const id=m.user?.id;if(!id||m.user?.bot)continue;
   const held=(m.roles||[]).filter(r=>planRoleIds.has(r));if(!held.length)continue;
   const plan=await stillActive(id),shouldHave=plan?roles[plan]:'';
   try{if(!shouldHave){if(await removePlanRoles(rest,id,roles,m))counts.stripped++;}else if(held.some(r=>r!==shouldHave)){if(await giveRole(rest,id,plan,roles)==='added')counts.stripped++;}}catch(e){safeLog('[plan-sync-strip]',e);counts.failed++;}
   if(counts.stripped>=50)break scan;
  }
  if(members.length<1000)break;after=members.at(-1)?.user?.id??after;
 }
 return counts;
}

let timer,startupTimer,running=false,restRef,currentSync=Promise.resolve();
async function executeSync(rest){
 if(running)throw Object.assign(new Error('Busy'),{safeMessage:'A sync is already running. Try again in a minute.'});
 running=true;
 currentSync=(async()=>{try{const counts=await runPlanSync(rest);await saveLastSync(counts);return counts;}finally{running=false;}})();
 return currentSync;
}
async function scheduledSync(){
 if(running||!planSettings().syncEnabled||!supportBackendEnabled())return;
 try{await executeSync(restRef);}catch(e){safeLog('[plan-sync]',e);await saveLastSync(null,e.safeMessage||'Last run failed; check plan roles and the backend.').catch(()=>{});}
}
function saveLastSync(counts,error=''){
 const work=changes.then(async()=>{
  const old=structuredClone(store.data.accountPlans||{});
  store.data.accountPlans={...old,lastSync:{at:new Date().toISOString(),...(counts?{counts}:{error})}};
  try{await store.save();}catch(e){store.data.accountPlans=old;throw e;}
 });changes=work.catch(()=>{});return work;
}
export function startPlanSync(rest){restRef=rest;if(timer)return;timer=setInterval(()=>void scheduledSync(),SYNC_EVERY_MS);timer.unref();startupTimer=setTimeout(()=>void scheduledSync(),60000);startupTimer.unref();}
export function stopPlanSync(){clearInterval(timer);clearTimeout(startupTimer);timer=undefined;return currentSync.catch(()=>{});}

// ---------------------------------------------------------------------------
// Admin page: /admin > Functions > Accounts & plans
// ---------------------------------------------------------------------------
const summary=s=>!s?'Never run':s.error?`<t:${Math.floor(Date.parse(s.at)/1000)}:R> · ${s.error}`:`<t:${Math.floor(Date.parse(s.at)/1000)}:R> · ${s.counts.granted+s.counts.restored} given · ${s.counts.removed+s.counts.unlinked+s.counts.stripped} removed · ${s.counts.reminded} reminders · ${s.counts.failed} failed · member scan ${s.counts.membersScan}`;
export function accountAdmin(notice=''){
 const s=planSettings();
 return adminCard({title:'Functions / Accounts & plans',description:'The account panel and plan roles from the old Lithium-Auth bot. Customers only ever see and change their own account.',color:s.syncEnabled?0x2ecc71:0xe67e22,fields:[
  {name:'Account panel',value:'Post it with `/panel type: Account`. Buttons: Link, Purchase, Redeem, Reset (with confirmation), Stats. Redeem is limited to 5 tries per person per 10 minutes.'},
  {name:'Backend',value:supportBackendEnabled()?'Service credential present.':'Not connected. Set SUPABASE_SERVICE_ROLE_KEY in Northflank; never in Discord.'},
  {name:'Plan roles',value:PLANS.map(p=>`${PLAN_NAMES[p]}: ${s.roles[p]?`<@&${s.roles[p]}>`:'Not set'}`).join('\n')},
  {name:'Role sync',value:`${s.syncEnabled?'On':'Off'} · runs every 10 minutes\nLast run: ${summary(s.lastSync)}\nWhen this is on, turn off the old sync-roles cron in Supabase so both don't run.`},
  ...(notice?[{name:'Result',value:notice.slice(0,900)}]:[]),
 ],components:[
  ...PLANS.map(p=>({type:1,components:[{type:6,custom_id:`account:role:${p}`,placeholder:`${PLAN_NAMES[p]} role`,min_values:0,max_values:1,...(s.roles[p]?{default_values:[{id:s.roles[p],type:'role'}]}:{})}]})),
  {type:1,components:[{type:2,style:s.syncEnabled?3:4,label:s.syncEnabled?'Role sync: On':'Role sync: Off',custom_id:'account:sync-toggle'},{type:2,style:1,label:'Run sync now',custom_id:'account:sync-now'},...(canRevoke()?[{type:2,style:4,label:'Revoke unused key',custom_id:'account:revoke'}]:[]),{type:2,style:2,label:'Back',custom_id:'admin:page:functions'}]},
 ]});
}
let changes=Promise.resolve();
function saveSettings(actor,change,action){
 const work=changes.then(async()=>{
  const old=structuredClone(store.data.accountPlans||{}),before=planSettings();
  store.data.accountPlans={...old,...change,...(change.roles?{roles:{...before.roles,...change.roles}}:{})};
  const id=stageAudit(store,{category:'admin',action,actor,before:{roles:before.roles,syncEnabled:before.syncEnabled},after:{roles:planSettings().roles,syncEnabled:planSettings().syncEnabled}});
  try{await store.save();}catch(e){store.data.accountPlans=old;unstageAudit(store,id);throw e;}
 });changes=work.catch(()=>{});return work;
}
async function adminAction(rest,i,action,arg){
 const actor=i.member.user.id;
 if(!isOwner(actor)){await respond(rest,i,say('Owner only','Only the configured bot owner can manage accounts and plans.'));return;}
 await defer(rest,i,6);let notice;
 try{
  if(action==='role'&&PLANS.includes(arg)&&i.type===3){
   const value=i.data.values?.[0]??'';
   if(value){
    if(!snowflake(value))throw new Error('Invalid role');
    const s=planSettings();if(PLANS.some(p=>p!==arg&&s.roles[p]===value))throw Object.assign(new Error('Duplicate'),{safeMessage:'Each plan needs its own role.'});
    const checked=await safePlanRoles(rest,{...s.roles,[arg]:value});if(!checked[arg])throw Object.assign(new Error('Unsafe role'),{safeMessage:'Choose a normal role below Lithium with no staff permissions. Lithium needs Manage Roles.'});
   }
   await saveSettings(actor,{roles:{[arg]:value}},'account.plan_role_changed');notice=`${PLAN_NAMES[arg]} role ${value?'saved':'cleared'}.`;
  }else if(action==='sync-toggle'){
   const on=!planSettings().syncEnabled;
   if(on){if(!supportBackendEnabled())throw Object.assign(new Error('Backend'),{safeMessage:'Connect the backend credential first.'});requireSyncRoles(await safePlanRoles(rest));}
   await saveSettings(actor,{syncEnabled:on},'account.role_sync_toggled');notice=`Role sync turned ${on?'on':'off'}.`;
  }else if(action==='sync-now'){
   if(!supportBackendEnabled())throw Object.assign(new Error('Backend'),{safeMessage:'Connect the backend credential first.'});
   if(running)throw Object.assign(new Error('Busy'),{safeMessage:'A sync is already running. Try again in a minute.'});
   await executeSync(rest);notice='Sync finished.';
  }else notice='This control has been replaced. Open /admin again.';
 }catch(e){safeLog('[account-admin]',e);notice=e.safeMessage?`Not changed. ${e.safeMessage}`:'Not changed. Check the role and the backend.';}
 await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:accountAdmin(notice)});
}

// ---------------------------------------------------------------------------
// Interaction entry point
// ---------------------------------------------------------------------------
export async function handleAccount(rest,i){
 const post=i.type===2&&i.data?.name==='panel'&&i.data.options?.find(o=>o.name==='type')?.value==='account';
 const id=i.data?.custom_id;
 if(!post&&!([3,5].includes(i.type)&&typeof id==='string'&&id.startsWith('account:')))return false;
 const user=i.member?.user?.id;
 if(i.guild_id!==config.guildId||!snowflake(user)){await respond(rest,i,say('Not available here','Use this panel in the Lithium server.'));return true;}
 if(post){
  if(!isOwner(user)){await respond(rest,i,say('Owner only','Only the bot owner can place panels.'));return true;}
  await defer(rest,i);await rest.post(Routes.channelMessages(i.channel_id??i.channel?.id),{body:accountPanel()});
  await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content:'Account panel placed.',allowed_mentions:{parse:[]}}});return true;
 }
 const [,action,arg]=id.split(':');
 if(action.startsWith('revoke')){await revokeFlow(rest,i,action,arg);return true;}
 if(['role','sync-toggle','sync-now'].includes(action)){await adminAction(rest,i,action,arg);return true;}
 if(throttled(user,action)){await respond(rest,i,say('Slow down','Please wait a moment before trying again.'));return true;}
 if(!supportBackendEnabled()){await respond(rest,i,unavailable());return true;}
 if(action==='redeem'&&i.type===3){
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:9,data:{custom_id:'account:redeem-form',title:'Redeem a key',components:[{type:18,label:'License key',component:{type:4,custom_id:'key',style:1,min_length:20,max_length:40,required:true,placeholder:'LITH-XXXXX-XXXXX-XXXXX-XXXXX'}}]}}});return true;
 }
 if(action==='reset'&&i.type===3){
  const nonce=randomBytes(12).toString('hex');prune(resets,300000);resets.set(user,{nonce,expires:Date.now()+120000});
  await respond(rest,i,say('Reset your PC link?','This unlinks the PC your plan is locked to, so you can use Lithium on a different PC. You can only do this once every **3 days**.',[row([{label:'Yes, reset my PC',id:`account:reset-yes:${nonce}`,style:STYLE.DANGER}])]));return true;
 }
 if(!['redeem-form','reset-yes','stats'].includes(action)){await respond(rest,i,say('Unknown button','This control has been replaced. Use the latest account panel.'));return true;}
 if(action==='reset-yes'){
  const pending=resets.get(user);
  if(i.type!==3||!pending||pending.nonce!==arg||pending.expires<Date.now()){await respond(rest,i,say('Confirmation expired','Press **Reset** on the account panel again.'));return true;}
  resets.delete(user);
 }
 if(action==='redeem-form'&&i.type!==5)return true;
 if(working.has(user)){await respond(rest,i,say('Please wait','Your last request is still being processed.'));return true;}
 working.add(user);
 try{
  if(action==='reset-yes'){
   await defer(rest,i,6);let r;
   try{r=await resetHwid(user);}catch(e){safeLog('[account-reset]',e);r={ok:false,reason:'UNAVAILABLE'};}
   if(r.ok)await recordAudit({event_id:auditId(`account-reset:${user}:${Math.floor(Date.now()/60000)}`),category:'admin',action:'account.hwid_reset',actor:user,target:user,detail:{source:'account_panel'}}).catch(e=>safeLog('[account-audit]',e));
   await finish(rest,i,say(r.ok?'✅ PC link reset':"Can't reset right now",resetText(r)));return true;
  }
  await defer(rest,i);
  if(action==='stats'){
   const a=await getMyAccount(user).catch(e=>{safeLog('[account-stats]',e);return {available:false};});
   await finish(rest,i,statsCard(a));return true;
  }
  // redeem-form
  if(!redeemAllowed(user)){await finish(rest,i,say('Too many attempts','You can try 5 keys every 10 minutes. Please wait and try again.'));return true;}
  let r;try{r=await redeemKeyFor(user,String(field(i.data,'key')?.value??''));}catch(e){safeLog('[account-redeem]',e);r={available:false};}
  if(!r.available){await finish(rest,i,unavailable());return true;}
  if(!r.ok){await finish(rest,i,r.reason==='NO_ACCOUNT'?noAccount():say("Couldn't redeem",redeemErrors[r.reason]??'Something went wrong. Try again in a minute.'));return true;}
  let role='not_configured';
  if(r.plan!=='free'){try{role=await giveRole(rest,user,r.plan,await safePlanRoles(rest));if(role==='added')await markRoleSynced(user);}catch(e){safeLog('[account-role]',e);role='failed';}}
  await recordAudit({event_id:auditId(`account-redeem:${user}:${Date.now()}`),category:'admin',action:'account.key_redeemed',actor:user,target:user,detail:{plan:r.plan,previous_plan:r.previous_plan??null,role}}).catch(e=>safeLog('[account-audit]',e));
  await finish(rest,i,activatedCard(r,role));return true;
 }catch(e){safeLog('[account-panel]',e);await finish(rest,i,say('Something went wrong','Try again in a minute.')).catch(()=>{});return true;}
 finally{working.delete(user);}
}
