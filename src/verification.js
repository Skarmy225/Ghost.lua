import {channelPermissions} from './setup-ui.js';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {adminCard} from './admin-layout.js';
import {safeLog} from './security.js';
import {readBounded} from './security.js';
import {SUPPORT_PROJECT} from './account.js';
import {verificationDefaults,securityChecks,policyHash,makeChallenge,validateVerifiedRole,validateApproval} from './verification-core.js';

export const panelCommand={name:'panel',description:'Post a Lithium panel',type:1,default_member_permissions:'0',contexts:[0],options:[{type:3,name:'type',description:'Which panel to place in this channel',required:true,choices:[{name:'Tickets',value:'tickets'},{name:'Verification',value:'verification'}]}]};
export const verificationPolicy=()=>({...verificationDefaults,...store.data.verification});
let changes=Promise.resolve(),timer,busy=false,stopped=true,lastAttempt=new Map();
let backendState='Not checked';
export async function verificationRequest(action,payload={},fetcher=fetch){
 if(!config.supabaseServiceKey)throw new Error('Verification backend not configured');
 const response=await fetcher(`${SUPPORT_PROJECT}/functions/v1/verification-bot`,{method:'POST',redirect:'error',headers:{apikey:config.supabaseServiceKey,Authorization:`Bearer ${config.supabaseServiceKey}`,'Content-Type':'application/json'},body:JSON.stringify({action,guild_id:config.guildId,...payload}),signal:AbortSignal.timeout(10000)});
 const text=(await readBounded(response,64000)).toString('utf8');if(!response.ok)throw new Error('Verification backend unavailable');
 const data=JSON.parse(text);if(!data||typeof data!=='object'||data.protocol!==1)throw new Error('Verification protocol mismatch');return data;
}
async function roleCheck(rest,p){return validateVerifiedRole(await rest.get(Routes.guildRoles(config.guildId)),await rest.get(Routes.guildMember(config.guildId,config.appId)),p.role,config.guildId);}
async function checkBackend(p){const data=await verificationRequest('status',{policy:p,policy_hash:policyHash(p)});if(data.ready!==true||data.policy_hash!==policyHash(p))throw new Error('Website security checks not ready');backendState='Connected; policy accepted';return data;}
const button=(label,id,style=2)=>({type:2,style,label,custom_id:`verification:${id}`});
export function verificationAdmin(notice=''){
 const p=verificationPolicy(),log=store.data.verificationLogChannel||config.logChannel;return adminCard({title:'Functions / Verification',description:'Verify through your existing Lithium website account. Discord access is determined by the selected role. Enabled security checks must return a trusted result; unavailable checks never pass.',color:p.enabled?0x2ecc71:0xe67e22,fields:[{name:'Setup',value:`Verified role: ${p.role?`<@&${p.role}>`:'NOT SET'}\nWebsite: ${config.siteUrl}/verify.html\nBackend: ${backendState}\n${notice}`},{name:'Security',value:'Account linking and one-use 10-minute challenges are always required. Repeated networks or linked-account changes require review; cookies are not used. No automatic bans. Existing verified members keep their roles.'}],components:[{type:1,components:[button(p.enabled?'Verification: On':'Verification: Off','toggle:enabled',p.enabled?3:4),button('Check readiness','check',1),{type:2,style:2,label:'Back',custom_id:'admin:page:functions'}]},{type:10,content:'**Verified member role**\nSelect the normal access role. Staff/admin/managed roles are rejected.'},{type:1,components:[{type:6,custom_id:'verification:role',min_values:1,max_values:1,placeholder:'Role given after website verification',...(p.role?{default_values:[{id:p.role,type:'role'}]}:{})}]},{type:10,content:`**Private verification logs**\n${log?`<#${log}>`:'NOT SET'} - results and reasons; no raw IPs or credentials.`},{type:1,components:[{type:8,custom_id:'verification:logs',channel_types:[0],min_values:1,max_values:1,placeholder:'Verification results and reasons',...(log?{default_values:[{id:log,type:'channel'}]}:{})}]},...[Object.entries(securityChecks).slice(0,3),Object.entries(securityChecks).slice(3)].map(entries=>({type:1,components:entries.map(([key,label])=>button(`${label}: ${p[key]?'On':'Off'}`,`toggle:${key}`,p[key]?3:4))}))]});
}
export function verificationPanel(){return {embeds:[{title:'Verify your account',description:'Connect your Discord account on the Lithium website to unlock the server. Already have a Lithium account? Sign in to that account and link Discord there.',color:config.brandColor}],components:[{type:1,components:[button('Verify with Lithium','start',3)]}],allowed_mentions:{parse:[]}};}
async function savePolicy(rest,change){const work=changes.then(async()=>{const old=store.data.verification,p={...verificationPolicy(),...change};if(p.role)await roleCheck(rest,p);if(p.enabled)await checkBackend(p);store.data.verification=p;try{await store.save();}catch(e){store.data.verification=old;throw e;}backendState=p.enabled?'Connected; policy accepted':'Disabled; check readiness before enabling';});changes=work.catch(()=>{});return work;}
const respond=(rest,i,content,components=[])=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:4,data:{content,components,flags:64,allowed_mentions:{parse:[]}}}});
export async function handleVerification(rest,i){
 const post=i.type===2&&i.data?.name==='panel'&&i.data.options?.find(o=>o.name==='type')?.value==='verification';
 const id=i.data?.custom_id;
 if(!post&&!(i.type===3&&id?.startsWith('verification:')))return false;
 if(i.guild_id!==config.guildId||!i.member?.user)return true;
 if(post){if(!isOwner(i.member.user.id)){await respond(rest,i,'Only the bot owner can place panels.');return true;}await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});await rest.post(Routes.channelMessages(i.channel_id??i.channel?.id),{body:verificationPanel()});await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content:'Verification panel placed.',allowed_mentions:{parse:[]}}});return true;}
 if(id==='verification:start'){
  const p=verificationPolicy(),user=i.member.user.id;
  if(p.role&&i.member.roles?.includes(p.role)){await respond(rest,i,'You are already verified.');await auditAttempt(user,'already_verified');return true;}
  if(!p.enabled||!p.role){await respond(rest,i,'Website verification is not ready yet. Please contact support.');await auditAttempt(user,'disabled');return true;}
  if((lastAttempt.get(user)||0)>Date.now()-30000){await respond(rest,i,'Please wait 30 seconds before requesting another verification link.');await auditAttempt(user,'cooldown');return true;}
  for(const [u,t]of lastAttempt)if(t<Date.now()-60000)lastAttempt.delete(u);
  if(lastAttempt.size>=5000){await respond(rest,i,'Verification is busy. Please try shortly.');return true;}
  lastAttempt.set(user,Date.now());await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});
  try{await roleCheck(rest,p);await checkBackend(p);const challenge=makeChallenge();const expires=new Date(Date.now()+600000).toISOString();await verificationRequest('start',{discord_id:user,role_id:p.role,challenge_hash:challenge.hash,expires_at:expires,policy:p,policy_hash:policyHash(p)});await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content:'Sign in to your existing Lithium account and confirm the linked Discord account. This private link expires in 10 minutes. Network and account checks are explained on the website.',components:[{type:1,components:[{type:2,style:5,label:'Continue on Lithium',url:`${config.siteUrl}/verify.html#challenge=${challenge.token}`}]}],allowed_mentions:{parse:[]}}});}catch(e){await auditAttempt(user,'start_failed');safeLog('[verification-start]',e);await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content:'Verification could not start. No access was granted. Please contact support.',components:[],allowed_mentions:{parse:[]}}});}return true;
 }
 if(!isOwner(i.member.user.id)){await respond(rest,i,'Only the bot owner can manage verification.');return true;}
 await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});let notice='';
 try{if(id==='verification:logs'){const selected=i.data.values?.[0];await validateLogChannel(rest,selected);store.data.verificationLogChannel=selected;await store.save();notice='Verification log channel saved.';}else if(id==='verification:role'){if(i.data.values?.length!==1)throw new Error('Select one role');await savePolicy(rest,{role:i.data.values[0]});notice='Verified role saved.';}else if(id==='verification:check'){const p=verificationPolicy();await roleCheck(rest,p);await checkBackend(p);notice='Role and website backend ready.';}else if(id.startsWith('verification:toggle:')){const key=id.split(':')[2];if(key!=='enabled'&&!Object.hasOwn(securityChecks,key))throw new Error('Invalid setting');await savePolicy(rest,{[key]:!verificationPolicy()[key]});notice='Setting saved.';}}
 catch(e){safeLog('[verification-setup]',e);notice='Not changed / not ready. Check the role hierarchy and website handoff. Enabled network checks require a connected server-side provider.';backendState='Not ready';}
 await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:verificationAdmin(notice)});return true;
}
export async function pollVerification(rest){
 if(busy||stopped)return;busy=true;
 try{await deliverVerificationLogs(rest);const p=verificationPolicy();if(!p.enabled)return;await roleCheck(rest,p);await checkBackend(p);const result=await verificationRequest('poll',{policy_hash:policyHash(p),limit:10});if(!Array.isArray(result.jobs)||result.jobs.length>10)throw new Error('Invalid job batch');
  for(const job of result.jobs){if(stopped||policyHash(verificationPolicy())!==policyHash(p))break;if(!validateApproval(job,p,config.guildId))continue;
   // Fetch membership live; only add the selected role, never replace the member's role list.
   try{const member=await rest.get(Routes.guildMember(config.guildId,job.discord_id));if(stopped||policyHash(verificationPolicy())!==policyHash(p))break;if(!member.roles?.includes(p.role))await rest.put(Routes.guildMemberRole(config.guildId,job.discord_id,p.role),{reason:'Lithium website account verification'});
   await verificationRequest('ack',{job_id:job.id,policy_hash:policyHash(p)});}catch(e){await auditAttempt(job.discord_id,'role_failed');throw e;}
  }
  await deliverVerificationLogs(rest);
 }catch(e){backendState='Unavailable; no unchecked approvals';safeLog('[verification-poll]',e);}finally{busy=false;}
}
export function startVerification(rest){stopped=false;timer=setInterval(()=>pollVerification(rest),15000);timer.unref();}
export function stopVerification(){stopped=true;clearInterval(timer);}

async function auditAttempt(user,reason){try{await verificationRequest('audit',{discord_id:user,reason});}catch(e){safeLog('[verification-audit]',e);}}
export async function validateLogChannel(rest,id){
 if(!/^\d{17,20}$/.test(id||''))throw new Error('Select a private text channel');
 const [ch,roles,bot]=await Promise.all([rest.get(Routes.channel(id)),rest.get(Routes.guildRoles(config.guildId)),rest.get(Routes.guildMember(config.guildId,config.appId))]);
 if(ch.guild_id!==config.guildId||ch.type!==0||!ch.permission_overwrites?.some(o=>o.id===config.guildId&&(BigInt(o.deny||0)&1024n))||ch.permission_overwrites.some(o=>(BigInt(o.allow||0)&1024n)&&![config.staffRole,config.appId,...config.ownerIds].includes(o.id))||(channelPermissions(roles,bot,ch)&3072n)!==3072n)throw new Error('Logs require a private staff channel with bot View/Send permissions');
 return id;
}
const logReasons={needs_link:'Website account has no usable linked Discord identity',vpn:'VPN detected',proxy:'Proxy detected',tor:'Tor detected',hosting:'Hosting/datacentre connection detected',network_reused:'Network recently used by another linked account',account_relinked:'Linked account or Discord identity changed',account_too_new:'Discord account is younger than 7 days',link_created:'Private verification link created',role_assigned:'Verified role assigned',wrong_account:'Website Discord does not match the requesting member',expired:'Expired or invalid verification link',disabled:'Verification is disabled',rate_limited:'Attempt or daily network-check limit reached',unavailable:'A required security check was unavailable',start_failed:'Could not create verification link',role_failed:'Discord role assignment or acknowledgement failed',already_verified:'Member already has the verified role',cooldown:'Verification link cooldown'};
export function verificationLogMessage(event){
 const reasons=Array.isArray(event.detail?.reasons)?event.detail.reasons.filter(r=>Object.hasOwn(logReasons,r)).map(r=>logReasons[r]):[];
 const result={approved:'Checks passed; awaiting role',verified:'Verified',blocked:'Blocked',review:'Review required',failed:'Failed',started:'Started'}[event.outcome]||'Recorded';
 return {embeds:[{title:'Verification  -  '+result,color:event.outcome==='verified'?0x2ecc71:['blocked','failed'].includes(event.outcome)?0xe74c3c:0xe67e22,description:`Member: ${/^\d{17,20}$/.test(event.discord_id||'')?`<@${event.discord_id}> (${event.discord_id})`:'Unknown'}\nResult: **${result}**\nReason: ${reasons.join('; ')||'Legacy attempt; detailed reason was not recorded.'}`,timestamp:Number.isFinite(Date.parse(event.created_at))?new Date(event.created_at).toISOString():new Date().toISOString()}],allowed_mentions:{parse:[]}};
}
export async function deliverVerificationLogs(rest){
 const channel=store.data.verificationLogChannel||config.logChannel;if(!channel)return;
 await validateLogChannel(rest,channel);const data=await verificationRequest('logs');if(!Array.isArray(data.events)||data.events.length>25)throw new Error('Invalid audit batch');
 for(const event of data.events){if(!/^\d{1,20}$/.test(String(event.id)))continue;await rest.post(Routes.channelMessages(channel),{body:verificationLogMessage(event)});await verificationRequest('logs-ack',{event_id:String(event.id)});}
}
