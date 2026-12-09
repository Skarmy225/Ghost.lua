import {channelPermissions} from './setup-ui.js';
import {stageAudit,unstageAudit,recordAudit,auditId,sharedLogChannel,logNotificationsEnabled} from './audit-log.js';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {adminCard} from './admin-layout.js';
import {safeLog} from './security.js';
import {readBounded} from './security.js';
import {SUPPORT_PROJECT} from './account.js';
import {verificationDefaults,securityChecks,policyHash,makeChallenge,validateVerifiedRole,validateApproval} from './verification-core.js';

export const panelCommand={name:'panel',description:'Post a Lithium panel',type:1,default_member_permissions:'0',contexts:[0],options:[{type:3,name:'type',description:'Which panel to place in this channel',required:true,choices:[{name:'Tickets',value:'tickets'},{name:'Verification',value:'verification'},{name:'Account',value:'account'}]}]};
export const verificationPolicy=()=>({...verificationDefaults,...store.data.verification,...(store.data.globalSetup?.verifiedRole?{role:store.data.globalSetup.verifiedRole}:{})});
let changes=Promise.resolve(),timer,busy=false,stopped=true,lastAttempt=new Map();
let backendState='Not checked',backendCache,logAt=0,reconcileAt=0,memberCursor='',jobRetries=new Map(),logBusy=false,reconcileBusy=false;
export async function verificationRequest(action,payload={},fetcher=fetch){
 if(!config.supabaseServiceKey)throw new Error('Verification backend not configured');
 const response=await fetcher(`${SUPPORT_PROJECT}/functions/v1/verification-bot`,{method:'POST',redirect:'error',headers:{apikey:config.supabaseServiceKey,Authorization:`Bearer ${config.supabaseServiceKey}`,'Content-Type':'application/json'},body:JSON.stringify({action,guild_id:config.guildId,...payload}),signal:AbortSignal.timeout(10000)});
 const text=(await readBounded(response,64000)).toString('utf8');if(!response.ok)throw new Error('Verification backend unavailable');
 const data=JSON.parse(text);if(!data||typeof data!=='object'||data.protocol!==1)throw new Error('Verification protocol mismatch');return data;
}
async function roleCheck(rest,p){return validateVerifiedRole(await rest.get(Routes.guildRoles(config.guildId)),await rest.get(Routes.guildMember(config.guildId,config.appId)),p.role,config.guildId);}
async function checkBackend(p){const hash=policyHash(p);if(backendCache?.hash===hash&&backendCache.until>Date.now())return backendCache.data;const data=await verificationRequest('status',{policy:p,policy_hash:policyHash(p)});if(data.ready!==true||data.policy_hash!==policyHash(p))throw new Error('Website security checks not ready');backendState='Connected; policy accepted';backendCache={hash,data,until:Date.now()+60000};return data;}
const button=(label,id,style=2)=>({type:2,style,label,custom_id:`verification:${id}`});
export function verificationAdmin(notice=''){
 const p=verificationPolicy();return adminCard({title:'Functions / Verification',description:'Verify through your existing Lithium website account. Discord access is determined by the selected role. Enabled security checks must return a trusted result; unavailable checks never pass.',color:p.enabled?0x2ecc71:0xe67e22,fields:[{name:'Setup',value:`Verified role: ${p.role?`<@&${p.role}>`:'NOT SET'}\nWebsite: ${config.siteUrl}/verify.html\nBackend: ${backendState}\n${notice}`},{name:'Security',value:'Account linking and one-use 10-minute challenges are always required. Up to 3 verified members per network; 5 attempts per network per UTC day. Cookies are not used. No automatic bans. Existing verified members keep their roles.'}],components:[{type:1,components:[button(p.enabled?'Verification: On':'Verification: Off','toggle:enabled',p.enabled?3:4),button('Check readiness','check',1),{type:2,style:2,label:'Back',custom_id:'admin:page:functions'}]},{type:1,components:[{type:2,style:1,label:'Global setup',custom_id:'admin:page:global'}]},...[Object.entries(securityChecks).slice(0,3),Object.entries(securityChecks).slice(3)].map(entries=>({type:1,components:entries.map(([key,label])=>button(`${label}: ${p[key]?'On':'Off'}`,`toggle:${key}`,p[key]?3:4))}))]});
}
export function verificationPanel(){return {embeds:[{title:'Verify your account',description:'Connect your Discord account on the Lithium website to unlock the server. Already have a Lithium account? Sign in to that account and link Discord there.',color:config.brandColor}],components:[{type:1,components:[button('Verify with Lithium','start',3)]}],allowed_mentions:{parse:[]}};}
async function savePolicy(rest,change,actor=config.appId){
 const work=changes.then(async()=>{
  const old=store.data.verification,oldGlobal=structuredClone(store.data.globalSetup),oldViewer=store.data.statChannelViewer,p={...verificationPolicy(),...change};
  if(p.role)await roleCheck(rest,p);if(p.enabled)await checkBackend(p);
  const id=stageAudit(store,{category:'admin',action:'verification.policy_changed',actor,before:verificationPolicy(),after:p});
  store.data.verification=p;
  if(change.role){store.data.globalSetup={...store.data.globalSetup,verifiedRole:p.role};delete store.data.globalSetup.roleConflict;store.data.statChannelViewer=p.role;}
  try{await store.save();}catch(e){store.data.verification=old;store.data.globalSetup=oldGlobal;store.data.statChannelViewer=oldViewer;unstageAudit(store,id);throw e;}
  backendState=p.enabled?'Connected; policy accepted':'Disabled; check readiness before enabling';
 });changes=work.catch(()=>{});return work;
}
export const saveGlobalVerifiedRole=(rest,role,actor)=>savePolicy(rest,{role},actor);

const respond=(rest,i,content,components=[])=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:4,data:{content,components,flags:64,allowed_mentions:{parse:[]}}}});
export async function handleVerification(rest,i){
 const post=i.type===2&&i.data?.name==='panel'&&i.data.options?.find(o=>o.name==='type')?.value==='verification';
 const id=i.data?.custom_id;
 if(!post&&!(i.type===3&&id?.startsWith('verification:')))return false;
 if(i.guild_id!==config.guildId||!i.member?.user)return true;
 if(post){if(!isOwner(i.member.user.id)){await respond(rest,i,'Only the bot owner can place panels.');return true;}await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});await rest.post(Routes.channelMessages(i.channel_id??i.channel?.id),{body:verificationPanel()});await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content:'Verification panel placed.',allowed_mentions:{parse:[]}}});return true;}
 if(id==='verification:start'){
  const p=verificationPolicy(),user=i.member.user.id;
  if(p.role&&i.member.roles?.includes(p.role)){await respond(rest,i,'You are already verified.');return true;}
  if(!p.enabled||!p.role){await respond(rest,i,'Website verification is not ready yet. Please contact support.');await auditAttempt(user,'disabled');return true;}
  if((lastAttempt.get(user)||0)>Date.now()-30000){await respond(rest,i,'Please wait 30 seconds before requesting another verification link.');return true;}
  for(const [u,t]of lastAttempt)if(t<Date.now()-60000)lastAttempt.delete(u);
  if(lastAttempt.size>=5000){await respond(rest,i,'Verification is busy. Please try shortly.');return true;}
  lastAttempt.set(user,Date.now());await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});
  try{await roleCheck(rest,p);await checkBackend(p);const challenge=makeChallenge();const expires=new Date(Date.now()+600000).toISOString();await verificationRequest('start',{discord_id:user,role_id:p.role,challenge_hash:challenge.hash,expires_at:expires,policy:p,policy_hash:policyHash(p)});await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content:'Sign in to your existing Lithium account and confirm the linked Discord account. This private link expires in 10 minutes. Network and account checks are explained on the website.',components:[{type:1,components:[{type:2,style:5,label:'Continue on Lithium',url:`${config.siteUrl}/verify.html#challenge=${challenge.token}`}]}],allowed_mentions:{parse:[]}}});}catch(e){await auditAttempt(user,'start_failed');safeLog('[verification-start]',e);await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content:'Verification could not start. No access was granted. Please contact support.',components:[],allowed_mentions:{parse:[]}}});}return true;
 }
 if(!isOwner(i.member.user.id)){await respond(rest,i,'Only the bot owner can manage verification.');return true;}
 await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});let notice='';
 try{if(['verification:logs','verification:role'].includes(id)){notice='Shared roles and log destinations are managed in Bot / Global setup.';}else if(id==='verification:check'){const p=verificationPolicy();await roleCheck(rest,p);await checkBackend(p);notice='Role and website backend ready.';}else if(id.startsWith('verification:toggle:')){const key=id.split(':')[2];if(key!=='enabled'&&!Object.hasOwn(securityChecks,key))throw new Error('Invalid setting');await savePolicy(rest,{[key]:!verificationPolicy()[key]},i.member.user.id);notice='Setting saved.';}}
 catch(e){safeLog('[verification-setup]',e);notice='Not changed / not ready. Check the role hierarchy and website handoff. Enabled network checks require a connected server-side provider.';backendState='Not ready';}
 await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:verificationAdmin(notice)});return true;
}
export async function pollVerification(rest){
 if(busy||stopped)return;busy=true;
 try{if(!logBusy&&Date.now()-logAt>15000){logAt=Date.now();logBusy=true;void deliverVerificationLogs(rest).catch(e=>safeLog('[verification-logs]',e)).finally(()=>{logBusy=false;});}const p=verificationPolicy();if(!p.enabled)return;await checkBackend(p);const result=await verificationRequest('poll',{policy_hash:policyHash(p),limit:10});if(!Array.isArray(result.jobs)||result.jobs.length>10)throw new Error('Invalid job batch');if(result.jobs.length)await roleCheck(rest,p);
  for(const [id,r]of jobRetries)if(r.expires<Date.now())jobRetries.delete(id);
  for(const job of result.jobs){if(jobRetries.get(job.id)?.after>Date.now())continue;if(stopped||policyHash(verificationPolicy())!==policyHash(p))break;if(!validateApproval(job,p,config.guildId))continue;
   // Fetch membership live; only add the selected role, never replace the member's role list.
   let roleConfirmed=false;try{const member=await rest.get(Routes.guildMember(config.guildId,job.discord_id));if(stopped||policyHash(verificationPolicy())!==policyHash(p))break;if(!member.roles?.includes(p.role))await rest.put(Routes.guildMemberRole(config.guildId,job.discord_id,p.role),{reason:'Lithium website account verification'});roleConfirmed=true;
   await verificationRequest('ack',{job_id:job.id,policy_hash:policyHash(p)});jobRetries.delete(job.id);}catch(e){safeLog('[verification-role]',e);if(!roleConfirmed&&e.status===404){await verificationRequest('sync-member',{discord_id:job.discord_id,verified:false}).catch(()=>{});}else{const retries=(jobRetries.get(job.id)?.count||0)+1;jobRetries.set(job.id,{count:retries,after:Date.now()+30000,expires:Date.now()+600000});if(!roleConfirmed&&(retries>=3||e.status===403))await verificationRequest('fail-job',{job_id:job.id,policy_hash:policyHash(p)}).catch(()=>{});}continue;}
  }
  if(!reconcileBusy&&Date.now()-reconcileAt>60000){reconcileAt=Date.now();reconcileBusy=true;void reconcileVerifiedMembers(rest).catch(e=>safeLog('[verification-members]',e)).finally(()=>{reconcileBusy=false;});}
 }catch(e){backendState='Unavailable; no unchecked approvals';safeLog('[verification-poll]',e);}finally{busy=false;}
}
export function startVerification(rest){stopped=false;timer=setInterval(()=>pollVerification(rest),2000);timer.unref();}
export function stopVerification(){stopped=true;clearInterval(timer);}

async function auditAttempt(user,reason){try{await verificationRequest('audit',{discord_id:user,reason});}catch(e){safeLog('[verification-audit]',e);}}
export async function validateLogChannel(rest,id){
 if(!/^\d{17,20}$/.test(id||''))throw new Error('Select a private text channel');
 const [ch,roles,bot]=await Promise.all([rest.get(Routes.channel(id)),rest.get(Routes.guildRoles(config.guildId)),rest.get(Routes.guildMember(config.guildId,config.appId))]);
 if(ch.guild_id!==config.guildId||ch.type!==0||!ch.permission_overwrites?.some(o=>o.id===config.guildId&&(BigInt(o.deny||0)&1024n))||ch.permission_overwrites.some(o=>(BigInt(o.allow||0)&1024n)&&![config.staffRole,config.appId,...config.ownerIds].includes(o.id))||(channelPermissions(roles,bot,ch)&3072n)!==3072n)throw new Error('Logs require a private staff channel with bot View/Send permissions');
 return id;
}
const logReasons={network_capacity:'Network already has 3 verified members',daily_limit:'Network or account reached 5 attempts today',already_pending:'Verification is already processing',needs_link:'Website account has no usable linked Discord identity',vpn:'VPN detected',proxy:'Proxy detected',tor:'Tor detected',hosting:'Hosting/datacentre connection detected',network_reused:'Network recently used by another linked account',account_relinked:'Linked account or Discord identity changed',account_too_new:'Discord account is younger than 7 days',link_created:'Private verification link created',role_assigned:'Verified role assigned',wrong_account:'Website Discord does not match the requesting member',expired:'Expired or invalid verification link',disabled:'Verification is disabled',rate_limited:'Attempt or daily network-check limit reached',unavailable:'A required security check was unavailable',start_failed:'Could not create verification link',role_failed:'Discord role assignment or acknowledgement failed',already_verified:'Member already has the verified role',cooldown:'Verification link cooldown'};
export function verificationLogMessage(event){
 if(!['verified','blocked','review','failed'].includes(event.outcome))return null;
 const member=/^\d{17,20}$/.test(event.discord_id||'')?`<@${event.discord_id}>`:'A member';
 const reasons=Array.isArray(event.detail?.reasons)?event.detail.reasons.filter(r=>Object.hasOwn(logReasons,r)).map(r=>logReasons[r]):[];
 return {content:event.outcome==='verified'?`\u2705 ${member} was verified and server channels were unlocked.`:`\u274c ${member} failed verification: ${reasons.join('; ')||'security checks did not pass'}.`,allowed_mentions:{parse:[]}};
}
export async function deliverVerificationLogs(rest){
 const channel=sharedLogChannel(store),notify=logNotificationsEnabled(store,'verification');
 if(channel&&notify)await validateLogChannel(rest,channel);
 const data=await verificationRequest('logs');if(!Array.isArray(data.events)||data.events.length>25)throw new Error('Invalid audit batch');
 for(const event of data.events){
  if(!/^\d{1,20}$/.test(String(event.id)))continue;
  const message=verificationLogMessage(event);
  await recordAudit({event_id:auditId('verification:'+config.guildId+':'+event.id),category:'verification',action:'verification.'+(['verified','blocked','failed','review'].includes(event.outcome)?event.outcome:'observed'),target:event.discord_id,resource:String(event.id),outcome:!message?'observed':event.outcome==='verified'?'success':['blocked','review'].includes(event.outcome)?'blocked':'failed',at:Number.isFinite(Date.parse(event.created_at))?event.created_at:undefined,detail:{source_event:event.id,event:event.event??null,reasons:event.detail?.reasons??[],policy_hash:event.detail?.policy_hash??null}},{notify:false});
  if(message&&channel&&notify)await rest.post(Routes.channelMessages(channel),{body:message});
  await verificationRequest('logs-ack',{event_id:String(event.id)});
 }
}

export async function reconcileVerifiedMembers(rest){const result=await verificationRequest('members',memberCursor?{after:memberCursor}:{});if(!Array.isArray(result.members)||result.members.length>100)throw new Error('Invalid member registry');for(const entry of result.members){if(stopped)break;if(!/^\d{17,20}$/.test(entry.discord_id)||!/^\d{17,20}$/.test(entry.role_id))continue;let absent=false;try{const m=await rest.get(Routes.guildMember(config.guildId,entry.discord_id));absent=!m.roles?.includes(entry.role_id);}catch(e){if(e.status===404)absent=true;else continue;}if(absent)await verificationRequest('sync-member',{discord_id:entry.discord_id,verified:false});}memberCursor=typeof result.next_cursor==='string'?result.next_cursor:'';}
