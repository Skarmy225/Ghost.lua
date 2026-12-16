import {globalSetupPanel} from './global-setup.js';
import {giveawayAdmin} from './giveaway.js';
import {presenceAdmin} from './presence.js';
import {rulesAdmin} from './server-rules.js';
import {releaseUpdatesAdmin} from './release-updates.js';
import {robloxUpdatesAdmin} from './roblox-updates.js';
import {statAdminPanel} from './stat-channels.js';
import {serverSourceDefinitions,validateServerSelections,inspectServerSources,SERVER_SCOPES,clearServerCache} from './server-context.js';
import {adminCard} from './admin-layout.js';
import {verificationAdmin} from './verification.js';
import {accountAdmin} from './account-panel.js';
import {communityAdmin} from './community.js';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner,updateSetting,validateSetting} from './settings.js';
import {listProfiles,profileByName,changeProfile,setTicketAi} from './ai-profiles.js';
import {recoverTicket,refreshTicketAiPanels,ticketAccess,TICKET_MIN_AGE_DAYS} from './tickets.js';
import {stageAudit,unstageAudit} from './audit-log.js';
import {safeLog} from './security.js';
import {handleProfile} from './profile-ui.js';
import {ticketSetupPanel} from './setup-ui.js';
import {archiveRepo,archiveBranch,deleteAllTranscripts} from './github-archive.js';
import {transcriptButtonId,deleteTranscriptLogs} from './transcripts.js';
import {closeAllTranscriptViews} from './transcript-view.js';
import {rebuildKnowledge,knowledgeStatus} from './knowledge.js';
export const adminCommand={name:'admin',description:'Open the bot management panel',type:1,default_member_permissions:'0',contexts:[0]};
const forms=new Map();let serverChanges=Promise.resolve();
const spec={
  staffRole:['Moderator role','Support team role; applies to new tickets.'],
  ticketCategory:['Ticket category','Where new ticket channels are created.'],
  logChannel:['Transcript channel','Private text channel hidden from @everyone.'],
  staffAlertChannel:['Staff request channel','Where the support role is notified when a ticket needs a person.'],
  siteUrl:['Website link','Optional HTTPS website origin. Blank removes it.'],
  brandColor:['Panel colour','Six hexadecimal digits, such as 5865F2.'],
  ticketMaxOpen:['Maximum open tickets','1-500 open tickets across the server.'],
  ticketCooldownSeconds:['New-ticket cooldown (seconds)','10-3600 seconds between tickets from the same person.'],
  ticketUserMaxOpen:['Tickets per person','1-3 simultaneous open tickets per customer.'],
  aiUserDailyLimit:['Daily replies per person','1-30 attempts per customer per UTC day.'],
  aiDailyLimit:['Daily AI calls','1-1000 attempts per UTC day; changing keys never resets usage.'],
  aiMaxReplies:['Replies per ticket','1-20 attempts per ticket. Failed requests count.'],
  aiCooldownMs:['Reply delay (seconds)','4-60 seconds after the latest customer message.'],
  supportNotes:['Support instructions','Product facts and support rules for the AI, up to 3500 characters.'],
};
const groups={botSetup:['siteUrl'],botSettings:['brandColor'],ticketSettings:['ticketMaxOpen','ticketCooldownSeconds','ticketUserMaxOpen'],aiSettings:['aiDailyLimit','aiMaxReplies','aiCooldownMs','aiUserDailyLimit','supportNotes']};
const btn=(label,action,style=2)=>({type:2,style,label,custom_id:`admin:${action}`});
const rows=buttons=>{const out=[];for(let i=0;i<buttons.length;i+=5)out.push({type:1,components:buttons.slice(i,i+5)});return out;};
const mention=id=>id||'Not set';
export function adminPanel(page='home',notice=''){
 if(['global','botSetup'].includes(page))return globalSetupPanel('home',notice);
 if(page==='rules')return rulesAdmin(notice);
 if(page==='presence')return presenceAdmin(notice);
 if(page==='updates')return releaseUpdatesAdmin(notice);
 if(page==='robloxUpdates')return robloxUpdatesAdmin(notice);
 if(page==='giveaways')return giveawayAdmin(notice);
 if(page==='statChannels')return statAdminPanel(notice);
 if(page==='verification')return verificationAdmin(notice);
 if(page==='accounts')return accountAdmin(notice);
 if(page==='community')return communityAdmin(notice);
 if(['tickets','ai'].includes(page))page='support';
 let title,description,buttons=[],fields=[],colour=0x5865f2;
 const go=(label,page,style=2)=>btn(label,`page:${page}`,style);
 if(page==='home'){
  title='Lithium control centre';description='Choose an area below. This panel stays here and updates as you use it. Only configured bot owners can use its controls.';
  fields=[{name:'Bot',value:'General setup, appearance, backups and maintenance.',inline:true},{name:'Functions',value:'Support, accounts & plans, verification, giveaways, updates and rules.',inline:true}];
  buttons=[go('Bot','bot',1),go('Functions','functions',3)];
 }else if(page==='bot'){
  title='Bot';description='Native bot options, separate from individual functions.';
  buttons=[go('Global setup','global',1),btn('Settings','group:botSettings',3),{type:2,style:1,label:'Avatar and banner',custom_id:'profile:home'},go('Status','presence',3),go('Maintenance','maintenance'),go('Back','home')];
 }else if(page==='botSetup'){
  title='Bot / Setup';description='General bot setup, separate from tickets and AI.';fields=[{name:'Website',value:config.siteUrl||'Not set'}];buttons=[btn('Website link','group:botSetup',1),go('Back','bot')];
 }else if(page==='functions'){
  title='Functions';description='Choose a function. Setup contains essentials; Settings opens all of its tuning parameters together.';colour=0x2ecc71;
  buttons=[go('Ticket support','support',1),go('Accounts & plans','accounts',1),go('Verification','verification',3),go('Stat channels','statChannels',3),go('Giveaways','giveaways',3),go('Website updates','updates',3),go('Roblox updates','robloxUpdates',1),go('Server rules','rules',1),go('Community','community',1),go('Back','home')];
 }else if(page==='support'){
  title='Functions / Ticket support';description='Tickets and their AI assistant belong to the same support function. Setup contains essentials; Settings opens the detailed parameters together.';
  fields=[{name:'Tickets',value:`Moderator role: ${mention(config.staffRole)}\nCategory: ${mention(config.ticketCategory)}\nLogs: ${mention(config.logChannel)}`,inline:true},{name:'AI assistant',value:`Function: ${config.ticketAiEnabled===false?'Off':'On'}\nKey: ${config.activeAiName||'Not configured'}\n${config.aiDailyLimit} calls/day · ${config.aiMaxReplies} replies/ticket`,inline:true}];
  const access=ticketAccess();fields.push({name:'Who can open tickets',value:`${access.verifiedOnly?'Verified members only':'Everyone in the server'}${access.verifiedOnly&&!store.data.globalSetup?.verifiedRole?' (verified role missing; ticket opening blocked)':''}\nAccounts under ${TICKET_MIN_AGE_DAYS} days old: ${access.minAge?'blocked':'allowed'}\nStaff and owners are never blocked.`});
  buttons=[btn(config.ticketAiEnabled===false?'AI: Off':'AI: On',`ticket-ai:${config.ticketAiEnabled===false?'on':'off'}`,config.ticketAiEnabled===false?4:3),go('Ticket setup','ticketSetup',1),btn('Ticket settings','group:ticketSettings',3),go('AI setup','keys',1),btn('AI settings','group:aiSettings',3),go('Knowledge / integrations','knowledge'),go('Transcripts','transcripts'),btn(access.verifiedOnly?'Tickets: Verified only':'Tickets: Everyone','ticket-access:verified',access.verifiedOnly?3:2),btn(access.minAge?'New accounts: Blocked':'New accounts: Allowed','ticket-access:age',access.minAge?3:4),go('Back','functions')];
 }else if(page==='transcripts'){
  const pending=Object.keys(store.data.pendingTranscriptLogs||{}).length;
  if(pending)fields.push({name:'Waiting for a private channel',value:`${pending} archived. Choose a private transcript channel under Bot → Global setup → Destinations. Lithium retries every minute.`});
  title='Ticket support / Transcripts';description='Delete all saved ticket archives, their transcript log messages and temporary replay channels. Open tickets are kept. Git history can still retain previous commits; this is not a purge of GitHub history.';
  buttons=[...(pending?[btn('Pending transcripts','pending:0',1)]:[]),btn('Delete every transcript','transcripts-delete',4),go('Back','support')];
 }else if(page==='knowledge'){
  const state=knowledgeStatus();title='Ticket support / Knowledge and integrations';description='Approved website pages, public Discord FAQ pins and team notes. Server reading uses its own checked channel list. Reload updates the search index without posting in server channels.';
  fields=[{name:'Knowledge',value:`Passages: ${state.passages}\nPublic channels: ${state.channels}\nLast refresh: ${state.lastRefresh||'Not loaded'}\nUnavailable sources: ${state.failures.length}`},{name:'Discord server context',value:`Configured sources: ${serverSourceDefinitions().length}\nCustomer permissions are checked live. Open Server channels to see readiness and edit selections.`},{name:'Account and file storage',value:config.supabaseServiceKey?'Credential present — backend/migration still requires validation.':'Not connected. Configure the backend credential privately in Northflank; never enter it in Discord.'},{name:'Sources and downloads',value:'Manage Discord sources with Server channels. Website pages and release downloads are in knowledge.config.json and downloads.json. Team instructions are in AI settings.'}];
  buttons=[go('Server channels','serverSources',1),btn('Reload knowledge','knowledge-reload',1),go('Back','support')];
 }else if(page==='ticketSetup'){
  title='Tickets / Setup';description='Choose the moderator role and channels below. Existing tickets keep their original permissions.';
  buttons=[btn('Ticket category','pick:ticketCategory',1),go('Global setup','global',1),go('Back','support')];
 }else if(page==='keys'){
  title='AI / Setup';description='Named DeepSeek keys. Secret values are never displayed. Select a key to activate it, or use the buttons to add, edit or delete.';colour=0x2ecc71;
  fields=[{name:'Saved keys',value:listProfiles().map(p=>`${p.name}${p.active?' (active)':''}`).join('\n')||'None'}];
  buttons=[btn('View / select','keys:view',1),btn('Add','keys:add',3),btn('Edit','keys:edit',1),btn('Delete','keys:delete',4),go('Back','support')];
 }else{
  title='Bot / Maintenance';description='Status, action history, encrypted recovery backup and ticket recovery.';
  fields=[{name:'Archive',value:process.env.LITHIUM_DATABASE_URL?'Private PostgreSQL':process.env.ARCHIVE_BACKEND==='supabase'?'Private Supabase storage':`${archiveRepo}\nBranch: ${archiveBranch}`},{name:'Runtime',value:`Open tickets: ${Object.keys(store.data.tickets).length}\nAI: ${config.activeAiName||'No key'}`}];
  buttons=[btn('Recent changes','audit'),btn('Download backup','backup',1),btn('Recover this ticket','recover',4),go('Back','bot')];
 }
 if(notice)fields.push({name:'Result',value:notice.slice(0,1000)});
 return adminCard({title,description,color:colour,fields,components:rows(buttons)});
}
const reply=(rest,i,content)=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:4,data:{content,flags:64,allowed_mentions:{parse:[]}}}});
const field=(data,name)=>data.components?.flatMap(c=>[c.component,...(c.components||[])]).find(c=>c?.custom_id===name)?.value??'';
async function show(rest,i,page,notice=''){
 if(page==='serverSources'){await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});return rest.patch(Routes.webhookMessage(config.appId,i.token),{body:await serverSourcesPanel(rest,notice)});}
 if(page==='ticketSetup'){await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});return rest.patch(Routes.webhookMessage(config.appId,i.token),{body:await ticketSetupPanel(rest,notice)});}
 return rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:7,data:adminPanel(page,notice)}});
}
function session(i,details){
 for(const [id,s]of forms)if(s.expires<Date.now())forms.delete(id);
 while(forms.size>=100)forms.delete(forms.keys().next().value);
 const id=randomBytes(16).toString('hex');forms.set(id,{actor:i.member.user.id,guild:i.guild_id,channel:i.channel?.id??i.channel_id,message:i.message?.id??store.data.adminPanels?.[i.channel?.id??i.channel_id],expires:Date.now()+300000,...details});return id;
}
function input(name,label,value='',secret=false,required=true,description=''){
 return {type:18,label,...(description?{description}:{}),component:{type:4,custom_id:name,style:name==='supportNotes'?2:1,required,max_length:secret?500:name==='supportNotes'?3500:name==='name'?40:200,...(secret?{}:{value})}};
}
async function modal(rest,i,details,title,components){const id=session(i,details);await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:9,data:{custom_id:`admin:form:${id}`,title,components}}});}
async function complete(rest,i,s,page,notice){
 const body=page==='ticketSetup'?await ticketSetupPanel(rest,notice):page==='serverSources'?await serverSourcesPanel(rest,notice):adminPanel(page,notice);
 if(s.message)await rest.patch(Routes.channelMessage(s.channel,s.message),{body});
 else await rest.patch(Routes.webhookMessage(config.appId,i.token),{body});
}
async function validateDestination(rest,name,value){
 validateSetting(name,value);
 if(name==='staffRole'){
  const roles=await rest.get(Routes.guildRoles(config.guildId));
  if(value===config.guildId||!roles.some(r=>r.id===value&&!r.managed))throw new Error('Choose a normal moderator role in this server.');
 }else{
  const channel=await rest.get(Routes.channel(value));
  if(channel.guild_id!==config.guildId||channel.type!==(name==='ticketCategory'?4:0))throw new Error('Wrong channel type.');
  if(['logChannel','staffAlertChannel'].includes(name)&&!channel.permission_overwrites?.some(p=>p.id===config.guildId&&(BigInt(p.deny)&1024n)))throw new Error('Transcript channel must be private.');
 }
}
const groupPage=group=>group==='botSetup'?'global':group.startsWith('bot')?'bot':'support';
const valueFor=name=>name==='brandColor'?Number(config[name]).toString(16).padStart(6,'0'):name==='aiCooldownMs'?String(config[name]/1000):String(config[name]??'');
const parse=(name,value)=>name==='brandColor'?(/^#?[0-9a-f]{6}$/i.test(value)?String(parseInt(value.replace('#',''),16)):'invalid'):name==='aiCooldownMs'?(/^\d+(\.\d+)?$/.test(value)?String(Number(value)*1000):'invalid'):value;
export async function ensureAdminPanel(rest,channel){
 if(!channel)return;
 const target=await rest.get(Routes.channel(channel));if(target.guild_id!==config.guildId||target.type!==0)throw new Error('Invalid admin channel');
 store.data.adminPanels??={};let existing=store.data.adminPanels[channel];
 if(existing){try{await rest.patch(Routes.channelMessage(channel,existing),{body:adminPanel()});}catch(e){if(e.status!==404)throw e;existing=null;}}
 if(!existing){const message=await rest.post(Routes.channelMessages(channel),{body:adminPanel()});store.data.adminPanels[channel]=message.id;await store.save();}
 return {channel,message:store.data.adminPanels[channel]};
}
async function openCommand(rest,i){
 await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});
 const channel=i.channel?.id??i.channel_id;
 await ensureAdminPanel(rest,channel);
 await rest.delete(Routes.webhookMessage(config.appId,i.token));
}
export async function handleAdmin(rest,i){
 if(await handleProfile(rest,i))return true;
 const command=i.type===2&&i.data?.name==='admin';
 if(!command&&!([3,5].includes(i.type)&&i.data?.custom_id?.startsWith('admin:')))return false;
 if(i.guild_id!==config.guildId||!isOwner(i.member?.user?.id)){await reply(rest,i,'Only the configured bot owner can use these controls.');return true;}
 if(command){await openCommand(rest,i);return true;}
 const [,action,name]=i.data.custom_id.split(':');
 if(action==='pending'&&i.type===3){
  const entries=Object.entries(store.data.pendingTranscriptLogs||{}),offset=Math.max(0,Number(name)||0);
  const components=entries.slice(offset,offset+4).map(([id,item])=>({type:1,components:[
   {type:2,style:1,label:('View '+item.ownerName).slice(0,80),custom_id:transcriptButtonId(id)},
   {type:2,style:2,label:'Download '+id,custom_id:transcriptButtonId(id,'download')}
  ]}));
  if(offset||entries.length>4)components.push({type:1,components:[...(offset?[btn('Previous','pending:'+Math.max(0,offset-4))]:[]),...(entries.length>offset+4?[btn('Next','pending:'+(offset+4))]:[])]});
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:i.message?.flags&64?7:4,data:{flags:64,content:entries.length+' archived tickets waiting for a private channel.',components,allowed_mentions:{parse:[]}}}});return true;
 }
 if(action==='ticket-ai'&&i.type===3&&['on','off'].includes(name)){
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});let notice;
  try{
   await setTicketAi(i.member.user.id,name==='on');
   const result=await refreshTicketAiPanels();notice=`AI ${name==='on'?'enabled':'disabled'}.${result.failed?' Some panels could not be refreshed; use their controls to refresh them.':''}`;
  }catch(e){safeLog('[ticket-ai-toggle]',e);notice='Not changed. To enable AI, add and select a DeepSeek key first.';}
  await complete(rest,i,{channel:i.channel?.id??i.channel_id,message:i.message?.id},'support',notice);return true;
 }
 if(action==='ticket-access'&&i.type===3&&['verified','age'].includes(name)){
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});let notice;
  const old=structuredClone(store.data.ticketAccess||{}),before=ticketAccess(),key=name==='verified'?'verifiedOnly':'minAge';
  try{
   if(key==='verifiedOnly'&&!before.verifiedOnly&&!store.data.globalSetup?.verifiedRole)throw Object.assign(new Error('No verified role'),{safeMessage:'Set the verified role in Bot > Global setup first.'});
   store.data.ticketAccess={...old,[key]:!before[key]};
   const id=stageAudit(store,{category:'admin',action:'tickets.access_changed',actor:i.member.user.id,before,after:ticketAccess()});
   try{await store.save();}catch(e){store.data.ticketAccess=old;unstageAudit(store,id);throw e;}
   notice='Ticket access saved.';
  }catch(e){safeLog('[ticket-access]',e);notice=e.safeMessage?`Not changed. ${e.safeMessage}`:'Not changed.';}
  await complete(rest,i,{channel:i.channel?.id??i.channel_id,message:i.message?.id},'support',notice);return true;
 }
 if(action==='server-sources'&&i.type===3){
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});let notice;
  const work=serverChanges.then(async()=>{
   if(!Object.hasOwn(SERVER_SCOPES,name)||!Array.isArray(i.data.values)||i.data.values.length>20)throw new Error('Invalid source selection');
   const ids=[...new Set(i.data.values)];await validateServerSelections(rest,ids,name);
   const old=structuredClone(store.data.serverKnowledgeSources||{});store.data.serverKnowledgeSources={...old,[name]:ids};
   try{await store.save();}catch(e){store.data.serverKnowledgeSources=old;throw e;}
   config.revision=(config.revision||0)+1;clearServerCache();
  });serverChanges=work.catch(()=>{});
  try{await work;notice='Channel selection saved. Customer access is checked on every lookup.';}catch(e){safeLog('[server-sources]',e);notice='Not saved. Choose customer-visible channels; staff, tickets, logs, tests and private channels cannot be sources.';}
  await complete(rest,i,{channel:i.channel?.id??i.channel_id,message:i.message?.id},'serverSources',notice);return true;
 }
 if(action==='transcripts-delete'&&i.type===3){await modal(rest,i,{action:'transcripts-delete'},'Delete every transcript',[input('confirm','Type DELETE ALL to confirm','','',true,'Removes all ticket archives and replay/log messages. Git history is retained.')]);return true;}
 if(action==='knowledge-reload'&&i.type===3){await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});let notice;try{const result=await rebuildKnowledge(rest);notice=`Loaded ${result.passages} passages. ${result.failures.length} sources unavailable or excluded.`;}catch{notice='Reload failed. Check source configuration.';}await complete(rest,i,{channel:i.channel?.id??i.channel_id,message:i.message?.id},'knowledge',notice);return true;}
 if(action==='page'&&i.type===3){await show(rest,i,name);return true;}
 if(action==='group'&&i.type===3&&groups[name]){
  await modal(rest,i,{action:'group',group:name},name==='aiSettings'?'AI settings':name==='ticketSettings'?'Ticket settings':name==='botSetup'?'Bot setup':'Bot settings',groups[name].map(n=>input(n,spec[n][0],valueFor(n),false,!['siteUrl','supportNotes'].includes(n),spec[n][1])));return true;
 }
 if(action==='pick'&&i.type===3&&['staffRole','ticketCategory','logChannel','staffAlertChannel'].includes(name)){
  const data=await ticketSetupPanel(rest);
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:7,data}});return true;
 }
 if(action==='destination'&&i.type===3&&['staffRole','ticketCategory','logChannel','staffAlertChannel'].includes(name)){
  if(name!=='ticketCategory'){await show(rest,i,'global','Shared roles and destinations are managed here.');return true;}
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});let notice;
  try{const value=i.data.values?.[0]??'';await validateDestination(rest,name,value);await updateSetting(i.member.user.id,name,value);notice=`${spec[name][0]} saved.`;}catch(e){safeLog('[admin-destination]',e);notice='Not saved. Check the selection and channel privacy.';}
  await complete(rest,i,{channel:i.channel?.id??i.channel_id,message:i.message?.id},'ticketSetup',notice);return true;
 }
 if(action==='keys'&&i.type===3){
  if(name==='view'){
   const data=adminPanel('keys'),profiles=listProfiles();
   if(profiles.length)data.components[0].components.unshift({type:1,components:[{type:3,custom_id:'admin:activate',placeholder:'Select the active key',options:profiles.map(p=>({label:p.name,value:p.id,default:p.active}))}]});
   await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:7,data}});
  }else if(name==='add')await modal(rest,i,{action:'key-add'},'Add DeepSeek key',[input('name','Key name'),input('key','DeepSeek API key','',true)]);
  else if(['edit','delete'].includes(name))await modal(rest,i,{action:`key-${name}-lookup`},name==='edit'?'Find key to edit':'Find key to delete',[input('name','Saved key name')]);
  return true;
 }
 if(action==='activate'&&i.type===3){await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});let notice;try{await changeProfile(i.member.user.id,'activate',{id:i.data.values?.[0]});notice='Active key saved.';}catch{notice='Key unavailable. Refresh the panel.';}await complete(rest,i,{channel:i.channel?.id??i.channel_id,message:i.message?.id},'keys',notice);return true;}
 if(['edit-open','delete-confirm'].includes(action)&&i.type===3){
  const s=forms.get(name);
  if(!s||s.actor!==i.member.user.id||s.guild!==i.guild_id||s.channel!==(i.channel?.id??i.channel_id)||s.expires<Date.now()){await reply(rest,i,'This confirmation expired. Open the key action again.');return true;}
  forms.delete(name);const profile=listProfiles().find(p=>p.id===s.id);
  if(!profile){await show(rest,i,'keys','That key no longer exists.');return true;}
  if(action==='edit-open')await modal(rest,i,{action:'key-edit',id:s.id,version:s.version},'Edit DeepSeek key',[input('name','Key name',profile.name),input('key','New key (blank keeps existing)','',true,false)]);
  else{await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});await changeProfile(i.member.user.id,'delete',{id:s.id});await complete(rest,i,s,'keys','Key deleted.');}return true;
 }
 if(action==='form'&&i.type===5){
  const s=forms.get(name);
  if(!s||s.actor!==i.member.user.id||s.guild!==i.guild_id||s.channel!==(i.channel?.id??i.channel_id)||s.expires<Date.now()){await reply(rest,i,'This form expired. Open a new one.');return true;}
  forms.delete(name);await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:i.message?6:5,...(i.message?{}:{data:{flags:64}})}});
  let page=s.action==='transcripts-delete'?'transcripts':s.action==='group'?groupPage(s.group):'keys',notice;
  try{
   if(s.action==='transcripts-delete'){
    if(field(i.data,'confirm')!=='DELETE ALL')throw new Error('Confirmation did not match');
    await closeAllTranscriptViews(rest);
    const count=await deleteAllTranscripts();
    const logs=await deleteTranscriptLogs(rest);
    notice=`Deleted ${count} archive files and ${logs} transcript log messages. Git history is retained.`;
   }else if(s.action==='group'){
    const values=groups[s.group].map(n=>[n,parse(n,String(field(i.data,n)).trim())]);for(const [n,v]of values){try{validateSetting(n,v);}catch{const e=new Error('Invalid setting');e.safeMessage=`${spec[n][0]}: ${spec[n][1]}`;throw e;}}
    // Validate the entire form before applying any field.
    for(const [n,v]of values)await updateSetting(i.member.user.id,n,v);notice='Settings saved.';
   }else if(s.action.endsWith('-lookup')){
    const p=profileByName(field(i.data,'name'));if(!p)throw new Error('No key with that name.');
    const id=session(i,{id:p.id,version:store.data.aiProfiles[p.id].version||0});const data=adminPanel('keys',s.action.includes('delete')?`Delete ${p.name}? Deleting the active key stops AI until another is selected.`:`Edit ${p.name}`);
    data.components[0].components.unshift({type:1,components:[btn(s.action.includes('delete')?'Confirm delete':'Open editor',`${s.action.includes('delete')?'delete-confirm':'edit-open'}:${id}`,s.action.includes('delete')?4:1)]});
    if(s.message)await rest.patch(Routes.channelMessage(s.channel,s.message),{body:data});else await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:data});return true;
   }else{
    await changeProfile(i.member.user.id,s.action==='key-add'?'add':'edit',{id:s.id,version:s.version,name:field(i.data,'name'),key:field(i.data,'key')});notice='Key saved. Secret values stay hidden.';
   }
  }catch(e){safeLog('[admin-form]',e);notice=e.safeMessage?`Not saved. ${e.safeMessage}`:'Not saved. Check the input, duplicate key names, or whether the entry changed.';}
  await complete(rest,i,s,page,notice);
  if(!i.message&&s.message)await rest.delete(Routes.webhookMessage(config.appId,i.token));return true;
 }
 if(action==='audit'){await show(rest,i,'maintenance',store.data.audit.slice(-10).map(a=>`${a.at} | ${a.setting}`).join('\n')||'No changes recorded.');return true;}
 if(action==='backup'){
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});await store.save();
  await rest.post(Routes.webhook(config.appId,i.token),{body:{content:'Encrypted recovery backup. Keep the master key separately.',flags:64,allowed_mentions:{parse:[]},attachments:[{id:0,filename:'lithium-state.enc.json'}]},files:[{name:'lithium-state.enc.json',data:await readFile(store.path)}]});
  await rest.delete(Routes.webhookMessage(config.appId,i.token));return true;
 }
 if(action==='recover'){
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});let notice;
  try{await recoverTicket(i.channel?.id??i.channel_id);notice='Ticket recovered in this channel.';}catch{notice='Use recovery inside a ticket created by this installation.';}
  await complete(rest,i,{channel:i.channel?.id??i.channel_id,message:i.message?.id},'maintenance',notice);return true;
 }
 await reply(rest,i,'This control has been replaced. Open /admin again.');return true;
}

export async function serverSourcesPanel(rest,notice=''){
 const sources=serverSourceDefinitions(),states=await inspectServerSources(rest),parts=[];
 for(const [scope,label]of Object.entries(SERVER_SCOPES)){
  const selected=sources.filter(s=>s.scope===scope);const labels=[];
  for(const s of selected){const state=states.find(r=>r.source.id===s.id&&r.source.scope===scope);labels.push(state?.ready?`Ready: #${state.channel.name}`:`Unavailable / private: ${s.id}`);}
  const note=scope==='navigation'?'Names and directions only. Chat messages are never read.':scope==='resellers'?'Public forum starter posts from configured reseller/staff publishers.':scope==='status'?'Published status channels and customer-facing status channel names.':'Recent official posts from read-only customer channels. No general-chat history.';
  parts.push({type:10,content:`**${label}**\n${note}\n${labels.join('\n')||'Not selected'}`},{type:1,components:[{type:8,custom_id:`admin:server-sources:${scope}`,placeholder:label,min_values:0,max_values:20,channel_types:[0,5,15,...(['navigation','status'].includes(scope)?[2]:[])],default_values:selected.map(s=>({id:s.id,type:'channel'}))}]});
 }
 return adminCard({title:'Ticket support / Server channels',description:'Only these sources can reach customer replies. Verified-member access is supported; each customer?s permissions are checked again before a reply. Private staff, tickets, logs and tests are excluded.',fields:notice?[{name:'Result',value:notice}]:[],components:[...parts,{type:1,components:[btn('Back','page:knowledge')]}]});
}
