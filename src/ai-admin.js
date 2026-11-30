import { randomBytes } from 'node:crypto';
import { Routes } from '@discordjs/core';
import { config } from './config.js';
import { isOwner, store } from './settings.js';
import { listProfiles, profileByName, changeProfile } from './ai-profiles.js';
import { safeLog } from './security.js';

const sessions=new Map();
function session(i,details) {
  for(const [id,s]of sessions)if(s.expires<Date.now() || s.actor===i.member.user.id)sessions.delete(id);
  const id=randomBytes(16).toString('hex');
  sessions.set(id,{actor:i.member.user.id,guild:i.guild_id,channel:i.channel?.id??i.channel_id,expires:Date.now()+300000,...details});return id;
}
const field=(data,name)=>data.components?.flatMap(c=>[c.component,...(c.components||[])]).find(c=>c?.custom_id===name)?.value || '';
const input=(name,label,{secret=false,value='',required=true}={})=>({type:18,label,component:{type:4,custom_id:name,style:1,required,max_length:secret?500:40,...(secret?{}:{value})}});
const back=()=>({type:1,components:[{type:2,style:2,label:'Back to AI keys',custom_id:'admin-home'}]});
const respond=(rest,i,content,components=[])=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:4,data:{content,components:[...components,back()],flags:64,allowed_mentions:{parse:[]}}}});
async function modal(rest,i,details,title,components) {
  const nonce=session(i,details);
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:9,data:{custom_id:`aikey:${nonce}`,title,components}}});
}
async function view(rest,i) {
  const profiles=listProfiles();
  const content=profiles.length?profiles.map(p=>`${p.name}${p.active?' — in use':''}`).join('\n'):'No AI keys saved. Choose Add to save a DeepSeek key.';
  const components=profiles.length?[{type:1,components:[{type:3,custom_id:`aikey:${session(i,{action:'activate'})}`,placeholder:'Choose the AI key to use',options:profiles.map(p=>({label:p.name,value:p.id,default:p.active}))}]}]:[];
  await respond(rest,i,content,components);
}
export async function openAiAction(rest,i,action) {
  if(i.guild_id!==config.guildId || !isOwner(i.member?.user?.id)){await respond(rest,i,'Only the configured owner can manage AI keys.');return;}
  if(action==='view')await view(rest,i);
  else if(action==='add')await modal(rest,i,{action},'Add DeepSeek AI',[input('name','Key name'),input('key','DeepSeek API key',{secret:true})]);
  else if(action==='delete'||action==='edit')await modal(rest,i,{action:`${action}-lookup`},action==='edit'?'Find AI to edit':'Delete AI',[input('name','Saved key name')]);
}
export async function handleAiAdmin(rest,i) {
  if(![3,5].includes(i.type)||!i.data?.custom_id?.startsWith('aikey:'))return false;
  if(i.guild_id!==config.guildId || !isOwner(i.member?.user?.id)){await respond(rest,i,'Only the configured owner can manage AI keys.');return true;}
  const nonce=i.data.custom_id.slice(6),s=sessions.get(nonce);
  if(!s || s.actor!==i.member.user.id || s.guild!==i.guild_id || s.channel!==(i.channel?.id??i.channel_id) || s.expires<Date.now()) {await respond(rest,i,'This panel expired. Open the command again.');return true;}
  sessions.delete(nonce);
  if(s.action==='edit-lookup') {
    const profile=profileByName(field(i.data,'name'));
    if(!profile){await respond(rest,i,'No AI key with that name.');return true;}
    const id=session(i,{action:'edit-open',id:profile.id,version:store.data.aiProfiles[profile.id].version||0});
    await respond(rest,i,`Edit ${profile.name}`,[{type:1,components:[{type:2,style:1,label:'Open editor',custom_id:`aikey:${id}`}]}]);return true;
  }
  if(s.action==='edit-open' && i.type===3) {
    const profile=listProfiles().find(p=>p.id===s.id);
    if(!profile){await respond(rest,i,'That named key no longer exists.');return true;}
    await modal(rest,i,{action:'edit',id:s.id,version:s.version},'Edit AI',[input('name','Key name',{value:profile.name}),input('key','New API key (blank keeps existing)',{secret:true,required:false})]);return true;
  }
  if(s.action==='delete-lookup') {
    const profile=profileByName(field(i.data,'name'));
    if(!profile){await respond(rest,i,'No AI key with that name.');return true;}
    const id=session(i,{action:'delete',id:profile.id});
    await respond(rest,i,`Delete “${profile.name}”?${profile.active?' This stops AI assistance until you choose or add another key.':''}`,[{type:1,components:[{type:2,style:4,label:'Delete AI',custom_id:`aikey:${id}`}]}]);return true;
  }
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});
  let message;
  try {
    const action=s.action,id=action==='activate'?i.data.values?.[0]:s.id;
    await changeProfile(i.member.user.id,action,{id,name:field(i.data,'name'),key:field(i.data,'key'),version:s.version});
    message=action==='add'?'AI saved. The first saved key is used automatically.':action==='edit'?'AI updated.':action==='delete'?'AI deleted.':'AI selected.';
  } catch(e) {safeLog('[ai-key-action]',e);message=e.message.startsWith('Use a name')||['That name already exists. Use Edit AI.','That name already exists.','That named key no longer exists.','You can save up to 20 named keys.','This entry changed. Open Edit AI again.','Enter a DeepSeek API key, not a key from another service.'].includes(e.message)?e.message:'Could not save this change. Check the input and try again.';}
  await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content:message,components:[back()],allowed_mentions:{parse:[]}}});
  return true;
}
