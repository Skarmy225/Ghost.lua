import { randomBytes } from 'node:crypto';
import { Routes } from '@discordjs/core';
import { readFile } from 'node:fs/promises';
import { config } from './config.js';
import { store, isOwner, updateSetting, validateSetting } from './settings.js';
import { safeLog } from './security.js';
import { handleAiAdmin, openAiAction } from './ai-admin.js';
import { recoverTicket } from './tickets.js';

export const adminCommand = {name:'admin',description:'Open the private administration panel',type:1,default_member_permissions:'0',contexts:[0]};
const sessions=new Map();
const settings={
  staffRole:['Staff role','tickets','Select the support team role. Applies to new tickets.'],
  ticketCategory:['Ticket category','tickets','Select where new ticket channels are created.'],
  logChannel:['Transcript channel','tickets','Select a text channel hidden from @everyone.'],
  aiDailyLimit:['Daily AI calls','limits','1–1000 attempts across this bot each UTC day. Failed attempts count.'],
  aiMaxReplies:['Replies per ticket','limits','1–100 AI attempts per ticket. Failed attempts count.'],
  aiCooldownMs:['Reply delay (seconds)','limits','2–60 seconds between AI replies in a ticket.'],
  supportNotes:['Support notes','knowledge','Instructions and product facts the AI uses when answering. Up to 3500 characters.'],
  siteUrl:['Website link','appearance','Optional HTTPS website origin shown on the support panel. Blank removes it.'],
  brandColor:['Panel colour','appearance','Six hexadecimal digits, for example 5865F2.'],
};
function session(i,details) {
  for(const [id,s] of sessions)if(s.expires<Date.now())sessions.delete(id);
  while(sessions.size>=300)sessions.delete(sessions.keys().next().value);
  const id=randomBytes(16).toString('hex');
  sessions.set(id,{actor:i.member.user.id,guild:i.guild_id,channel:i.channel?.id??i.channel_id,expires:Date.now()+900000,...details});
  return `admin:${id}`;
}
const reply=(rest,i,content)=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:4,data:{content,flags:64,allowed_mentions:{parse:[]}}}});
function panel(i,page='home',notice='') {
  const button=(label,action)=>({type:2,style:2,label,custom_id:session(i,{action})});
  let title,description,buttons=[];
  if(page==='home') {
    title='Lithium administration';description='Choose what to manage. These panels are visible only to you.';
    buttons=[['Tickets','page:tickets'],['AI','page:ai'],['Support knowledge','page:knowledge'],['Appearance','page:appearance'],['Maintenance','page:maintenance']];
  } else if(page==='ai') {
    title='AI';description=`DeepSeek • Active key: ${config.activeAiName||'none'}\nKeys stores named API credentials. Settings controls usage limits.`;
    buttons=[['Keys','page:keys'],['Settings','page:limits']];
  } else if(page==='keys') {
    title='AI / Keys';description='Save DeepSeek keys with names. View lets you choose the active key. Secret values are never displayed.';
    buttons=[['View','ai:view'],['Add','ai:add'],['Edit','ai:edit'],['Delete','ai:delete']];
  } else if(page==='maintenance') {
    title='Maintenance';description='Status, recent changes, encrypted backup, and recovery of the ticket in this channel.';
    buttons=[['Status','status'],['Recent changes','audit'],['Download backup','backup'],['Recover this ticket','recover']];
  } else {
    const descriptions={tickets:['Tickets / Setup','Choose staff and channel destinations. Existing ticket permissions stay as created.'],limits:['AI / Settings',`Daily calls: ${config.aiDailyLimit} • Replies per ticket: ${config.aiMaxReplies} • Delay: ${config.aiCooldownMs/1000}s\nLimits apply across saved keys; changing keys does not reset usage.`],knowledge:['Support knowledge','Support notes tell the AI about your product and support rules. No database is required.'],appearance:['Appearance','Changes appear on newly posted support panels.']};
    [title,description]=descriptions[page]||descriptions.tickets;
    buttons=Object.entries(settings).filter(([,v])=>v[1]===page).map(([name,v])=>[v[0],`set:${name}`]);
  }
  const back=page==='home'?null:['keys','limits'].includes(page)?'ai':'home';
  if(back)buttons.push(['Back',`page:${back}`]);
  const components=[];for(let n=0;n<buttons.length;n+=5)components.push({type:1,components:buttons.slice(n,n+5).map(([label,action])=>button(label,action))});
  return {content:`**${title}**\n${description}${notice?`\n\n${notice}`:''}`,components,allowed_mentions:{parse:[]}};
}
async function show(rest,i,page,notice='') {
  return rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:i.type===3?7:4,data:{...panel(i,page,notice),...(i.type===3?{}:{flags:64})}}});
}
async function openSetting(rest,i,name) {
  const [label,,description]=settings[name];
  if(['staffRole','ticketCategory','logChannel'].includes(name)) {
    const picker={type:name==='staffRole'?6:8,custom_id:session(i,{action:`pick:${name}`}),placeholder:label,min_values:1,max_values:1,...(name==='staffRole'?{}:{channel_types:[name==='ticketCategory'?4:0]})};
    const data=panel(i,'tickets');data.content=`**${label}**\n${description}`;data.components.unshift({type:1,components:[picker]});
    return rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:7,data}});
  }
  const value=name==='aiCooldownMs'?String(config[name]/1000):name==='brandColor'?Number(config[name]).toString(16).padStart(6,'0'):String(config[name]??'');
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:9,data:{custom_id:session(i,{action:`save:${name}`}),title:label,components:[{type:18,label,description,component:{type:4,custom_id:'value',style:name==='supportNotes'?2:1,required:!['supportNotes','siteUrl'].includes(name),max_length:name==='supportNotes'?3500:200,value}}]}}});
}
async function saveSetting(rest,i,name,raw) {
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});
  let message;
  try {
    let value=String(raw).trim();
    if(name==='aiCooldownMs') {if(!/^\d+(\.\d+)?$/.test(value))throw new Error('Invalid seconds');value=String(Number(value)*1000);}
    if(name==='brandColor') {if(!/^#?[0-9a-f]{6}$/i.test(value))throw new Error('Invalid colour');value=String(parseInt(value.replace('#',''),16));}
    validateSetting(name,value);
    if(name==='staffRole') {
      const roles=await rest.get(Routes.guildRoles(config.guildId));
      if(value===config.guildId||!roles.some(r=>r.id===value&&!r.managed))throw new Error('Invalid staff role');
    }
    if(['ticketCategory','logChannel'].includes(name)) {
      const channel=await rest.get(Routes.channel(value));
      if(channel.guild_id!==config.guildId||channel.type!==(name==='ticketCategory'?4:0))throw new Error('Invalid channel');
      if(name==='logChannel'&&!channel.permission_overwrites?.some(p=>p.id===config.guildId&&(BigInt(p.deny)&1024n)))throw new Error('Private transcript channel required');
    }
    await updateSetting(i.member.user.id,name,value);message=`${settings[name][0]} saved.`;
  } catch(e){safeLog('[admin-save]',e);message=`Not saved. ${settings[name][2]} Check the input, channel privacy and bot permissions.`;}
  await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:panel(i,settings[name][1],message)});
}
export async function handleAdmin(rest,i) {
  if(await handleAiAdmin(rest,i))return true;
  const command=i.type===2&&i.data?.name==='admin';
  const component=[3,5].includes(i.type)&&(i.data?.custom_id?.startsWith('admin:')||i.data?.custom_id==='admin-home');
  if(!command&&!component)return false;
  if(i.guild_id!==config.guildId||!isOwner(i.member?.user?.id)){await reply(rest,i,'Only the configured owner can manage this bot.');return true;}
  if(command){await show(rest,i,'home');return true;}
  if(i.type===3&&i.data.custom_id==='admin-home'){await show(rest,i,'keys');return true;}
  const id=i.data.custom_id.slice(6),s=sessions.get(id);
  if(!s||s.actor!==i.member.user.id||s.guild!==i.guild_id||s.channel!==(i.channel?.id??i.channel_id)||s.expires<Date.now()){await reply(rest,i,'This panel expired. Open /admin again.');return true;}
  const [action,name]=s.action.split(':');
  // Navigation buttons can be reused. Forms and selections are single use.
  if(['save','pick'].includes(action))sessions.delete(id);
  if(action==='page'&&i.type===3)await show(rest,i,name);
  else if(action==='ai'&&i.type===3)await openAiAction(rest,i,name);
  else if(action==='set'&&i.type===3&&settings[name])await openSetting(rest,i,name);
  else if(action==='pick'&&i.type===3&&settings[name])await saveSetting(rest,i,name,i.data.values?.[0]??'');
  else if(action==='save'&&i.type===5&&settings[name])await saveSetting(rest,i,name,i.data.components?.flatMap(c=>[c.component,...(c.components||[])]).find(c=>c?.custom_id==='value')?.value??'');
  else if(action==='status')await show(rest,i,'maintenance',`AI: ${config.activeAiName||'none'}\nStaff: ${config.staffRole||'missing'}\nCategory: ${config.ticketCategory||'missing'}\nTranscripts: ${config.logChannel||'missing'}\nOpen tickets: ${Object.keys(store.data.tickets).length}`);
  else if(action==='audit')await show(rest,i,'maintenance',store.data.audit.slice(-15).map(x=>`${x.at} | ${x.setting}`).join('\n')||'No changes recorded.');
  else if(action==='backup') {
    await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});await store.save();
    const data=await readFile(store.path);
    await rest.post(Routes.webhook(config.appId,i.token),{body:{content:'Encrypted backup. Keep your host master key separately for recovery.',flags:64,allowed_mentions:{parse:[]},attachments:[{id:0,filename:'lithium-state.enc.json'}]},files:[{name:'lithium-state.enc.json',data}]});
    await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:panel(i,'maintenance','Backup attached in a private reply.')});
  } else if(action==='recover') {
    await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});let notice;
    try{await recoverTicket(i.channel?.id??i.channel_id);notice='Ticket restored to staff-only mode with controls.';}
    catch(e){safeLog('[ticket-recover]',e);notice='Recovery failed. Open /admin inside a ticket created by this installation.';}
    await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:panel(i,'maintenance',notice)});
  } else await reply(rest,i,'Open /admin to choose an action.');
  return true;
}
