import {fetchHealth,healthEmojiDefaults,normalizeHealthEmoji,renderHealthChannel,validateHealthTemplate} from './website-health.js';
import {adminCard} from './admin-layout.js';
import { ChannelType, PermissionFlagsBits as P, Routes } from '@discordjs/core';
import { config } from './config.js';
import { store, isOwner } from './settings.js';
import { safeLog } from './security.js';

const names={members:'Members (approximate)',role:'Members with a role',people:'People (no bots)',bots:'Bots',boosts:'Server boosts',roles:'Server roles',health:'Website service status'};
const maxCountedRoles=25;
const needsMembers=new Set(['role','people','bots']);
const str=(name,description,max_length,required=false)=>({type:3,name,description,max_length,required});
const voice={type:7,name:'channel',description:'Existing empty voice channel',channel_types:[ChannelType.GuildVoice],required:true};
export const statChannelCommand={name:'statchannel',description:'Manage display-only voice channels',type:1,contexts:[0],default_member_permissions:'0',options:[
 {type:1,name:'setup',description:'Replace channel overwrites with verified-only display access',options:[voice,{type:3,name:'metric',description:'What to track',required:true,choices:Object.entries(names).filter(([metric])=>metric!=='health').map(([value,name])=>({name,value}))},str('template','One line; use 0 for the value, e.g. Verified | (0)',85,true),{type:8,name:'role',description:'Role to count for Members with a role'}]},
 {type:1,name:'list',description:'List configured stat channels'},
 {type:1,name:'stop',description:'Stop updates without changing the channel or its permissions',options:[voice]}
]};
const forbid=['Connect','Speak','Stream','UseVAD','PrioritySpeaker','RequestToSpeak','UseSoundboard','UseExternalSounds','UseEmbeddedActivities','MoveMembers','SendMessages','SendTTSMessages','SendVoiceMessages','SendPolls','AddReactions','ReadMessageHistory','AttachFiles','EmbedLinks','UseApplicationCommands','UseExternalApps','CreatePublicThreads','CreatePrivateThreads','SendMessagesInThreads','CreateInstantInvite','ManageWebhooks','SetVoiceChannelStatus'].reduce((mask,key)=>mask|(P[key]??0n),0n);
const clean=s=>String(s??'').replace(/[\p{Cc}\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu,'').trim();
export function statOverwrites(guild,viewer,bot){
 if(guild===viewer)throw new Error('Choose a verified role other than @everyone.');
 const row=(id,type,allow,deny)=>({id,type,allow:String(allow),deny:String(deny)});
 return [row(guild,0,0n,forbid|P.ViewChannel),row(viewer,0,P.ViewChannel,forbid),row(bot,1,P.ViewChannel|P.ManageChannels|P.ManageRoles,forbid)];
}
const valueSlot = /(?<!\p{N})0(?!\p{N})/u;
export function validStatTemplate(raw){
 if(typeof raw!=='string'||/[\r\n]/u.test(raw))return null;
 const template=clean(raw);
 if(template.length>85||Array.from(template.matchAll(new RegExp(valueSlot.source,'gu'))).length!==1)return null;
 return template;
}
export function statName(entry,value){
 const text=entry.template ? entry.template.replace(valueSlot,()=>clean(value)) : [entry.label,entry.divider,entry.before,value,entry.after].map(clean).filter(Boolean).join(' ');
 let name='';
 for(const {segment} of new Intl.Segmenter().segment(text)){if(name.length+segment.length>100)break;name+=segment;}
 return name.trimEnd();
}
let queue=Promise.resolve(),timer,active=false,voicesKnown=false;
const voices=new Map(), cooldown=new Map();
const next=fn=>{const p=queue.then(fn);queue=p.catch(()=>{});return p;};
export function rememberStatVoice(data){
 if(data.guild_id!==config.guildId)return;
 if(data.channel_id)voices.set(data.user_id,data.channel_id);
 else voices.delete(data.user_id);
}
export function seedStatVoices(data){
 if(data.id!==config.guildId||!Array.isArray(data.voice_states))return;
 voices.clear();for(const state of data.voice_states)if(state.channel_id)voices.set(state.user_id,state.channel_id);
 voicesKnown=true;
}
export function statReaders(rest,guildId){
 let guild,roles,members;
 return {
 guild:()=>guild??=rest.get(Routes.guild(guildId),{query:new URLSearchParams({with_counts:'true'})}),
 roles:()=>roles??=rest.get(Routes.guildRoles(guildId)),
 members:()=>members??=(async()=>{
  // Discord enforces Server Members Intent on the API. Collect only fields used to aggregate counts.
  const all=[];let after='0';
  for(let page=0;page<50;page++){
   const batch=await rest.get(Routes.guildMembers(guildId),{query:new URLSearchParams({limit:'1000',after})});
   if(!Array.isArray(batch))throw new Error('Member list unavailable.');
   all.push(...batch.map(m=>({user:{bot:m.user?.bot===true},roles:m.roles??[]})));if(batch.length<1000)return all;
   const last=batch.at(-1)?.user?.id;if(!last||BigInt(last)<=BigInt(after))throw new Error('Member listing stalled.');
   after=last;
  }
  throw new Error('Server too large for exact role, people or bot counts.');
 })()
 };
}
export async function metricValue(entry,r){
 if(entry.metric==='members'){const g=await r.guild();return g.approximate_member_count??'Unavailable';}
 if(entry.metric==='boosts'){const g=await r.guild();return g.premium_subscription_count??0;}
 if(entry.metric==='roles')return Math.max(0,(await r.roles()).length-1);
 if(entry.metric==='role'){
  const configured=new Set(entry.roleIds??(entry.roleId?[entry.roleId]:[]));
  const live=new Set((await r.roles()).filter(role=>configured.has(role.id)).map(role=>role.id));
  if(!live.size)return 'Role deleted';
  return (await r.members()).filter(member=>member.roles?.some(role=>live.has(role))).length;
 }
 const members=await r.members();
 if(entry.metric==='people')return members.filter(m=>!m.user?.bot).length;
 if(entry.metric==='bots')return members.filter(m=>m.user?.bot).length;
 throw new Error('Unknown metric.');
}
export function startStatChannels(rest){
 if(timer)return;
 timer=setInterval(()=>{if(active)return;active=true;void next(async()=>{
  const read=statReaders(rest,config.guildId);
  let health;
  for(const entry of store.data.statChannels??[]){
   if((cooldown.get(entry.channelId)??0)>Date.now())continue;
   try{
    const ch=await rest.get(Routes.channel(entry.channelId));
    if(ch?.guild_id!==config.guildId||ch.type!==ChannelType.GuildVoice)continue;
    const name=entry.metric==='health'?renderHealthChannel(entry,await (health??=fetchHealth())):statName(entry,await metricValue(entry,read));
    if(name!==ch.name){await rest.patch(Routes.channel(ch.id),{body:{name},reason:'Refresh stat display'});cooldown.set(ch.id,Date.now()+360000);}
   }catch(e){
    if(e.code!==10003){safeLog('[stat-channel-refresh]',e);continue;}
    const entries=store.data.statChannels;
    store.data.statChannels=entries.filter(item=>item!==entry);
    try{await store.save();cooldown.delete(entry.channelId);}
    catch(error){store.data.statChannels=entries;safeLog('[stat-channel-save]',error);}
   }
  }
 }).finally(()=>{active=false;}).catch(e=>safeLog('[stat-channels]',e));},60000);
 timer.unref();
}
export function stopStatChannels(){clearInterval(timer);timer=undefined;return queue;}
export async function handleStatChannel(rest,i){
 const ui=[3,5].includes(i.type)&&i.data?.custom_id?.startsWith('statsui:');
 if(i.guild_id!==config.guildId||(!ui&&(i.type!==2||i.data?.name!=='statchannel')))return false;
 const callback=Routes.interactionCallback(i.id,i.token);
 const message=(content)=>({content,allowed_mentions:{parse:[]}});
 if(!isOwner(i.member?.user?.id)){await rest.post(callback,{body:{type:4,data:{...message('Only bot owners can manage stat channels.'),flags:64}}});return true;}
 if(ui&&['statsui:viewer','statsui:submit:viewer'].includes(i.data.custom_id)){await rest.post(callback,{body:{type:4,data:{...message('The shared verified role is managed in /admin > Bot > Global setup > Shared roles.'),flags:64}}});return true;}
 if(ui&&i.type===3){
  const action=i.data.custom_id.split(':')[1];
  if(['setup','setup-v2'].includes(action)&&!store.data.statChannelViewer){await rest.post(callback,{body:{type:4,data:{...message('Select the verified role in Global setup before setting up a display.'),flags:64}}});return true;}
  if(['setup','setup-v2','stop','viewer'].includes(action))await rest.post(callback,{body:{type:9,data:statModal(action)}});
  else await rest.post(callback,{body:{type:4,data:{...message('Open Stat channels again to continue.'),flags:64}}});
  return true;
 }
 if(ui&&i.data.custom_id==='statsui:submit:setup-v2'){
  const fields=Object.fromEntries((i.data.components??[]).map(row=>{const c=row.component??row.components?.[0];return [c?.custom_id,c];}));
  const channel=fields.channel?.values?.[0], template=validateHealthTemplate(fields.template?.value);
  const colors=['green','yellow','red'];
  const healthEmojis=Object.fromEntries(colors.map(color=>[color,normalizeHealthEmoji(fields[color]?.value,color)]));
  const invalidColor=colors.find(color=>!healthEmojis[color]);
  const error=!channel?'Voice channel: choose an empty voice channel.':!template?'Name template: use 0 for the emoji and 1 for the text, once each. Example: Website | 0 1.':invalidColor?invalidColor[0].toUpperCase()+invalidColor.slice(1)+' emoji: paste one Unicode emoji or leave the field blank for the default. Custom server emoji cannot render in channel names.':null;
  if(error){await rest.post(callback,{body:{type:4,data:{...message(error),flags:64}}});return true;}
  i={...i,data:{options:[{name:'setup',options:Object.entries({channel,template,metric:'health',healthEmojis}).map(([name,value])=>({name,value}))}]}};
 }else if(ui){
  const action=i.data.custom_id.split(':')[2], options=statModalOptions(i.data);
  if(!['setup','stop','viewer'].includes(action)||!options){await rest.post(callback,{body:{type:4,data:{...message('Use one line (up to 85 characters) with exactly one standalone 0 for the value.'),flags:64}}});return true;}
  i={...i,data:{options:[{name:action,options}]}};
 }
 await rest.post(callback,{body:{type:5,data:{flags:64}}});
 const reply=content=>rest.patch(Routes.webhookMessage(config.appId,i.token,'@original'),{body:message(content)});
 try {await next(async()=>{
  const sub=i.data.options?.[0], opts=Object.fromEntries((sub?.options??[]).map(o=>[o.name,o.value]));
  const entries=store.data.statChannels??[];
  if(sub?.name==='viewer'){
   const roles=await rest.get(Routes.guildRoles(config.guildId));
   if(!opts.verified||opts.verified===config.guildId||!roles.some(r=>r.id===opts.verified)){
    await reply('Select a server role other than @everyone.');return;
   }
   const previous=store.data.statChannelViewer;
   store.data.statChannelViewer=opts.verified;
   try{await store.save();}catch(e){if(previous===undefined)delete store.data.statChannelViewer;else store.data.statChannelViewer=previous;throw e;}
   await reply('Verified Role saved: <@&'+opts.verified+'>. New setups use this role automatically; existing channels are unchanged.');
   return;
  }
  if(sub?.name==='list'){
   await reply(entries.map(e=>'<#'+e.channelId+'> · '+(e.template??e.label)+' ('+names[e.metric]+')').join('\n').slice(0,1950)||'No stat channels are configured.');
   return;
  }
  if(sub?.name==='stop'){store.data.statChannels=entries.filter(e=>e.channelId!==opts.channel);try{await store.save();}catch(e){store.data.statChannels=entries;throw e;}await reply('Updates stopped. Name and permissions were not changed.');return;}
  const viewer=store.data.globalSetup?.verifiedRole||store.data.statChannelViewer;
  const template=opts.metric==='health'?validateHealthTemplate(opts.template):opts.template===undefined?null:validStatTemplate(opts.template);
  if(opts.template!==undefined&&!template){await reply('Use one line with exactly one standalone 0 for the value, for example: Verified | (0).');return;}
  if(sub?.name!=='setup'||!opts.channel||!Object.hasOwn(names,opts.metric)||(!template&&!clean(opts.label))){await reply('Choose a voice channel, metric and name template.');return;}
  if(!viewer||viewer===config.guildId){await reply('Select the verified role in Global setup first.');return;}
  if(opts.metric==='health'&&(!ui||!opts.healthEmojis)){await reply('Open Setup V2 to configure website service status.');return;}
  if(opts.metric==='health'&&entries.some(e=>e.channelId===opts.channel&&e.metric!=='health')){await reply('This channel already tracks another metric. Choose a different channel or stop its current tracking first.');return;}
  const countedRoles=opts.metric==='role'?[...new Set(Array.isArray(opts.roles)?opts.roles:(opts.role?[opts.role]:[]))]:[];
  if(opts.metric==='role'&&(!countedRoles.length||countedRoles.length>maxCountedRoles||countedRoles.includes(config.guildId))){await reply('Choose 1 to 25 roles to count, excluding @everyone. The saved Verified Role only controls visibility.');return;}
  if(!entries.some(e=>e.channelId===opts.channel)&&entries.length>=12){await reply('There can be at most 12 stat channels.');return;}
  const ch=await rest.get(Routes.channel(opts.channel)), read=statReaders(rest,config.guildId);
  const channelRoles=await read.roles();
  if(!channelRoles.some(r=>r.id===viewer)){await reply('The saved Verified Role was deleted. Choose a new one in Stat channels.');return;}
  if(countedRoles.some(id=>!channelRoles.some(r=>r.id===id))){await reply('One of the selected roles no longer exists.');return;}
  if(ch?.guild_id!==config.guildId||ch.type!==ChannelType.GuildVoice||!voicesKnown||[...voices.values()].includes(ch.id)){await reply('Select an empty voice channel in this server once the bot has loaded the voice state.');return;}
  const entry={channelId:ch.id,viewer,metric:opts.metric,...(opts.healthEmojis?{healthEmojis:opts.healthEmojis}:{}),roleIds:countedRoles,...(template?{template}:{}),label:clean(opts.label),divider:clean(opts.divider)||'│',before:clean(opts.before),after:clean(opts.after)};
  let value;
  try{value=entry.metric==='health'?await fetchHealth():await metricValue(entry,read);}catch(e){if(entry.metric==='health'){await reply('Website service status is not set or not reachable. No channel settings were changed.');return;}if(needsMembers.has(entry.metric)&&[401,403].includes(e.status)){await reply('Discord denied member-list access. Enable Server Members Intent on this bot in the Discord Developer Portal.');return;}throw e;}
  const name=entry.metric==='health'?renderHealthChannel(entry,value):statName(entry,value);
  await store.save();
  if([...voices.values()].includes(ch.id)){await reply('Someone joined the channel during setup. Try again once it is empty.');return;}
  const changed=name!==ch.name;
  await rest.patch(Routes.channel(ch.id),{body:{...(changed?{name}:{}),permission_overwrites:statOverwrites(config.guildId,viewer,config.appId)},reason:'Configure verified-only stat display'});
  store.data.statChannels=[...entries.filter(e=>e.channelId!==ch.id),entry];
  try {await store.save();}catch(e){
   store.data.statChannels=entries;
   try {await rest.patch(Routes.channel(ch.id),{body:{...(changed?{name:ch.name}:{}),permission_overwrites:ch.permission_overwrites??[]},reason:'Restore original permissions after settings write failed'});}
   catch {await reply('Settings could not be saved or rolled back. Check the selected channel permissions and name.');return;}
   throw e;
  }
  if(changed)cooldown.set(ch.id,Date.now()+360000);
  await reply('Tracking in <#'+ch.id+'>: '+name+'. Verified members can view only; Discord administrators bypass channel restrictions.');
 });}catch(e){safeLog('[stat-channel-setup]',e);await reply('Could not update the stat channel. Check bot permissions and try again.');}
 return true;
}


const statButton=(label,id,style=2)=>({type:2,style,label,custom_id:id});
const statLabel=(label,component,description)=>({type:18,label,...(description?{description}:{}),component});
const statSelect=(type,custom_id,required=true)=>({type,custom_id,required,min_values:required?1:0,max_values:1});
export function statAdminPanel(notice=''){
 const entries=store.data.statChannels??[];
 const summary=entries.map(e=>'<#'+e.channelId+'> · '+names[e.metric]).join('\n');
 return adminCard({title:'Functions / Stat channels',description:['Display server statistics in existing verified-only voice channels.',store.data.statChannelViewer?'**Verified Role:** <@&'+store.data.statChannelViewer+'>':'**Verified Role:** not set. Save it before configuring a display.',summary||'No stat channels are configured.',notice].filter(Boolean).join('\n\n'),components:[{type:1,components:[statButton('Setup','statsui:setup',1),statButton('Setup V2','statsui:setup-v2'),statButton('Global setup','admin:page:global',3),statButton('Stop tracking','statsui:stop'),statButton('Back','admin:page:functions')]}]});
}
export function statModal(action){
 if(action==='setup-v2')return {title:'Website service status',custom_id:'statsui:submit:setup-v2',components:[
  statLabel('Voice channel',{...statSelect(8,'channel'),channel_types:[ChannelType.GuildVoice]},'Use an empty voice channel. Its permissions will be replaced.'),
  statLabel('Name template',{type:4,custom_id:'template',style:1,required:true,max_length:85,placeholder:'Status | 0 1'},'0 is the status emoji. 1 is the website service status text.'),
  ...['Green','Yellow','Red'].map(color=>statLabel(color+' emoji',{type:4,custom_id:color.toLowerCase(),style:1,required:false,max_length:64,placeholder:healthEmojiDefaults[color.toLowerCase()]},'Paste one Unicode emoji, or leave blank for the default.'))
 ]};
 if(action==='viewer')return {title:'Save Verified Role',custom_id:'statsui:submit:viewer',components:[statLabel('Verified Role',statSelect(6,'verified'),'Who can see newly configured stat channels.')]};
 const channel=statLabel('Voice channel',{...statSelect(8,'channel'),channel_types:[ChannelType.GuildVoice]},action==='setup'?'Use an empty channel; its permissions will be replaced.':'Select a currently tracked display.');
 if(action==='stop')return {title:'Stop stat updates',custom_id:'statsui:submit:stop',components:[channel]};
 return {title:'Setup stat channel',custom_id:'statsui:submit:setup',components:[
  channel,
  statLabel('Metric',{...statSelect(3,'metric'),options:Object.entries(names).filter(([metric])=>metric!=='health').map(([value,label])=>({label,value}))}),
  statLabel('Roles to count',{...statSelect(6,'role',false),max_values:maxCountedRoles},'For Members with a role. A member with multiple selected roles counts once.'),
  statLabel('Name template',{type:4,custom_id:'template',style:1,required:true,min_length:1,max_length:85,placeholder:'Verified │ (0)'},'Enter the whole name. 0 updates to the selected value.')
 ]};
}
export function statModalOptions(data){
 const rows=Object.fromEntries((data.components??[]).map(row=>{const c=row.component??row.components?.[0];return [c?.custom_id,c];}));
 const options=['channel','verified','metric'].flatMap(name=>rows[name]?.values?.[0]?[{name,value:rows[name].values[0]}]:[]);
 const selectedRoles=rows.role?.values;
 if(Array.isArray(selectedRoles)&&selectedRoles.length)options.push({name:'roles',value:selectedRoles});
 if(rows.template?.value!=null){
  const template=validStatTemplate(rows.template.value);
  if(!template)return null;
  options.push({name:'template',value:template});
 }else if(rows.format?.value!=null){
  const [label,divider,before,after,...extra]=String(rows.format.value).replace(/\r/g,'').split('\n');
  if(extra.some(x=>x.trim())||[label,divider,before,after].some((x,n)=>clean(x).length>[40,8,20,20][n]))return null;
  options.push(...Object.entries({label,divider,before,after}).filter(([,value])=>value!==undefined).map(([name,value])=>({name,value})));
 }
 return options;
}
