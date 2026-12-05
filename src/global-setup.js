import {randomBytes} from 'node:crypto';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner,updateSetting} from './settings.js';
import {adminCard} from './admin-layout.js';
import {validatePrivateDestination} from './global-core.js';
import {saveGlobalVerifiedRole} from './verification.js';
import {auditCategories,auditHistory,auditStatus,stageAudit,unstageAudit,sharedLogChannel,logNotificationsEnabled} from './audit-log.js';
import {safeLog,snowflake} from './security.js';

const sessions=new Map();let queue=Promise.resolve();
const next=fn=>{const job=queue.then(fn);queue=job.catch(()=>{});return job;};
const button=(label,action,style=2)=>({type:2,style,label,custom_id:action.startsWith('admin:')?action:'global:'+action});
const row=(...components)=>({type:1,components});
const mention=(id,role=false)=>id?role?`<@&${id}>`:`<#${id}>`:'Not selected';
function picker(label,description,type,key,id){return [{type:10,content:`**${label}**\n${description}\nSelected: ${mention(id,type===6)}`},row({type,custom_id:'global:pick:'+key,placeholder:label,min_values:1,max_values:1,...(type===8?{channel_types:[0]}:{})})];}
export function globalSetupPanel(page='home',notice=''){
 const shared=store.data.globalSetup??{},status=auditStatus();let components=[],title,description;
 if(page==='roles'){
  title='Global setup / Shared roles';description='These selections are shared by the bot’s functions. Changing the verified role affects new verification and new stat setups; it does not rewrite existing members or channel permissions.';
  components=[...picker('Verified member role','Ordinary access role, below Lithium; privileged and managed roles are rejected.',6,'verifiedRole',shared.verifiedRole),...picker('Support staff role','The team role used for support access and staff-only destinations.',6,'staffRole',config.staffRole),...(shared.roleConflict?[{type:10,content:'⚠️ Older verification and stat setup roles differed. The verification role is shown here. Existing stat channel permissions were preserved; select the intended shared role to confirm it.'}]:[]),row(button('Back','page:home'))];
 }else if(page==='channels'){
  title='Global setup / Shared destinations';description='All staff destinations are configured here. Channels must deny @everyone access and allow Lithium and the configured staff role.';
  components=[...picker('Staff log channel','Shared event notifications. Filters are in Logs and history.',8,'logChannel',sharedLogChannel(store)),...picker('Transcript channel','Transcript messages and their view/download controls.',8,'transcriptChannel',config.logChannel),...picker('Staff request channel','Support-team requests; the alert is removed when its ticket closes.',8,'staffAlertChannel',config.staffAlertChannel||config.logChannel),row(button('Back','page:home'))];
 }else if(page==='logs'){
  title='Global setup / Logs and history';description='Discord notifications keep their existing formats. Database capture is independent of notification filters. History searches and exports are private to you. No automatic rollback or AI suspicion score is applied.';
  components=[{type:10,content:`**Audit storage**\n${status.error||'Private Supabase audit table. Runtime can insert/read, but cannot update or delete records.'}\nPending durable delivery: ${status.pending}\nNative server changes require View Audit Log. Records begin when this feature is enabled; older Discord history is not bulk imported.`},
   {type:10,content:'**Discord notifications**\nChoose event types to send to the shared staff log channel. Database capture stays on.'},row({type:3,custom_id:'global:notifications',placeholder:'Notification event types',min_values:0,max_values:5,options:Object.entries(auditCategories).map(([value,label])=>({label,value,default:logNotificationsEnabled(store,value)}))}),row(button('Recent records','history',1),button('Find member','find',1),button('Back','page:home'))];
 }else{
  title='Bot / Global setup';description='Shared roles, staff destinations and audit history. Individual functions keep only their own settings.';
  components=[{type:10,content:`**Roles**\nVerified: ${mention(shared.verifiedRole,true)}\nSupport team: ${mention(config.staffRole,true)}`},{type:10,content:`**Destinations**\nStaff logs: ${mention(sharedLogChannel(store))}\nTranscripts: ${mention(config.logChannel)}\nStaff requests: ${mention(config.staffAlertChannel||config.logChannel)}`},row(button('Shared roles','page:roles',1),button('Destinations','page:channels',1),button('Logs and history','page:logs',3)),row(button('Website link','admin:group:botSetup'),button('Back','admin:page:bot'))];
 }
 return adminCard({title,description,color:config.brandColor,fields:notice?[{name:'Result',value:notice}]:[],components});
}
function session(i,data){
 for(const [id,value]of sessions)if(value.expires<Date.now())sessions.delete(id);while(sessions.size>=50)sessions.delete(sessions.keys().next().value);
 const id=randomBytes(16).toString('hex');sessions.set(id,{actor:i.member.user.id,channel:i.channel?.id??i.channel_id,message:i.message?.id,expires:Date.now()+300000,...data});return id;
}
function take(i,id,remove=false){const value=sessions.get(id);if(!value||value.actor!==i.member.user.id||value.channel!==(i.channel?.id??i.channel_id)||value.expires<Date.now())throw new Error('Expired history control');if(remove)sessions.delete(id);return value;}
const modalField=data=>(data.components??[]).flatMap(c=>[c.component,...(c.components??[])]).find(c=>c?.custom_id==='member')?.value?.trim()??'';
async function historyPanel(i,filter={}){
 const events=await auditHistory(filter),id=session(i,{filter,events});
 return adminCard({title:'Global setup / Audit history',description:filter.member?`Records involving <@${filter.member}>.`:'Recent database records. Use Find member to trace an actor or affected member.',color:config.brandColor,fields:events.map(event=>({name:`${event.action} · ${event.outcome}`,value:`<t:${Math.floor(Date.parse(event.occurred_at)/1000)}:f>\nActor: ${event.actor_id?`<@${event.actor_id}>`:'System'} · Member: ${event.target_id?`<@${event.target_id}>`:'—'}\nReference: \`${event.event_id}\``})),components:[...(events.length?[row(button('Download these records','export:'+id,1),...(events.length===5?[button('Older records','older:'+id)]:[]))]:[{type:10,content:'No matching records.'}]),row(button('Find member','find'),button('Back','page:logs'))]});
}
export async function handleGlobalSetup(rest,i){
 if(![3,5].includes(i.type)||!i.data?.custom_id?.startsWith('global:'))return false;
 const callback=Routes.interactionCallback(i.id,i.token);
 if(i.guild_id!==config.guildId||!isOwner(i.member?.user?.id)){await rest.post(callback,{body:{type:4,data:{content:'Only the bot owner can manage global setup and audit history.',flags:64,allowed_mentions:{parse:[]}}}});return true;}
 const [,action,key]=i.data.custom_id.split(':');
 if(action==='find'&&i.type===3){const id=session(i,{find:true});await rest.post(callback,{body:{type:9,data:{custom_id:'global:find-form:'+id,title:'Find member audit records',components:[{type:18,label:'Discord member ID',description:'Searches actions performed by or affecting this member.',component:{type:4,custom_id:'member',style:1,required:true,min_length:17,max_length:20}}]}}});return true;}
 if(action==='export'&&i.type===3){
  await rest.post(callback,{body:{type:5,data:{flags:64}}});
  try{const saved=take(i,key);await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content:'Private audit export · '+saved.events.length+' records. Before/after values are evidence for review; this file does not run a rollback.',attachments:[{id:0,filename:'lithium-audit.json'}],allowed_mentions:{parse:[]}},files:[{name:'lithium-audit.json',data:Buffer.from(JSON.stringify(saved.events,null,2))}]});}catch{await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content:'This history view expired. Search again.',allowed_mentions:{parse:[]}}});}return true;
 }
 const privateHistory=['history','find-form','older'].includes(action)&&!(i.message?.flags&64);
 await rest.post(callback,{body:{type:privateHistory||!i.message?5:6,...(privateHistory||!i.message?{data:{flags:64}}:{})}});let page='home',notice='',body,form;
 try{await next(async()=>{
  if(action==='page'){page=['home','roles','channels','logs'].includes(key)?key:'home';return;}
  if(action==='history'){body=await historyPanel(i);return;}
  if(action==='find-form'){form=take(i,key,true);const member=modalField(i.data);if(!snowflake(member))throw new Error('Use a Discord user ID');body=await historyPanel(i,{member});return;}
  if(action==='older'){const saved=take(i,key);body=await historyPanel(i,{...saved.filter,before:String(saved.events.at(-1).id)});return;}
  if(action==='pick'){
   const value=i.data.values?.[0];if(!snowflake(value))throw new Error('Invalid selection');
   page=['verifiedRole','staffRole'].includes(key)?'roles':'channels';
   if(key==='verifiedRole'){await saveGlobalVerifiedRole(rest,value,i.member.user.id);notice='Verified role saved globally. Existing member roles and channel permissions are unchanged.';return;}
   if(key==='staffRole'){const roles=await rest.get(Routes.guildRoles(config.guildId));if(value===config.guildId||!roles.some(r=>r.id===value&&!r.managed))throw new Error('Choose a normal staff role');await updateSetting(i.member.user.id,'staffRole',value);notice='Shared support staff role saved.';return;}
   await validatePrivateDestination(rest,value);
   if(key==='logChannel'){
    const old=store.data.globalSetup,id=stageAudit(store,{category:'admin',action:'global.log_channel_changed',actor:i.member.user.id,before:{channel:old?.logChannel??null},after:{channel:value}});store.data.globalSetup={...old,logChannel:value};
    try{await store.save();}catch(e){store.data.globalSetup=old;unstageAudit(store,id);throw e;}
   }else if(['transcriptChannel','staffAlertChannel'].includes(key))await updateSetting(i.member.user.id,key==='transcriptChannel'?'logChannel':key,value);
   else throw new Error('Invalid destination');notice='Shared destination saved.';return;
  }
  if(action==='notifications'){
   page='logs';const selected=i.data.values??[];if(selected.length>5||selected.some(v=>!Object.hasOwn(auditCategories,v)))throw new Error('Invalid event selection');
   const old=store.data.globalSetup,notifications=Object.fromEntries(Object.keys(auditCategories).map(k=>[k,selected.includes(k)]));const id=stageAudit(store,{category:'admin',action:'global.notifications_changed',actor:i.member.user.id,before:old?.notifications??{},after:notifications});store.data.globalSetup={...old,notifications};
   try{await store.save();}catch(e){store.data.globalSetup=old;unstageAudit(store,id);throw e;}notice='Notification filters saved. Database capture remains on.';return;
  }
  throw new Error('Unknown global control');
 });}catch(e){safeLog('[global-setup]',e);notice='Not changed. Check channel privacy, role permissions/hierarchy, database availability or an expired control. Shared roles must be ordinary server roles.';}
 body??=globalSetupPanel(page,notice);
 if(privateHistory||(i.message?.flags&64))body.flags|=64;
 if(privateHistory){await rest.patch(Routes.webhookMessage(config.appId,i.token),{body});}
 else if(!i.message&&form?.message){await rest.patch(Routes.channelMessage(form.channel,form.message),{body});await rest.delete(Routes.webhookMessage(config.appId,i.token));}
 else await rest.patch(Routes.webhookMessage(config.appId,i.token),{body});return true;
}
export function stopGlobalSetup(){return queue;}
