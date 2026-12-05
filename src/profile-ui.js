import {recordAudit} from './audit-log.js';
import {adminCard} from './admin-layout.js';
import {randomBytes} from 'node:crypto';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {downloadAttachment} from './attachments.js';
import {safeLog} from './security.js';
const forms=new Map();
const actions=new Set(['global-avatar','global-banner','server-avatar','server-banner']);
const reply=(rest,i,content)=>rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:4,data:{content,flags:64,allowed_mentions:{parse:[]}}}});
export async function profilePanel(rest,notice=''){
 const [user,member]=await Promise.all([rest.get('/users/@me'),rest.get(`/guilds/${config.guildId}/members/${config.appId}`)]);
 const button=(label,action,style=1)=>({type:2,style,label,custom_id:`profile:${action}`});
 return profileCard({content:'',embeds:[{title:'Bot / Avatar and banner',description:'Global images belong to the bot account. Server images override them only in this server. Images change only after you upload a file.',color:0x5865f2,
  fields:[{name:'Global profile',value:`Avatar: ${user.avatar?'set':'default'}\nBanner: ${user.banner?'set':'not set'}`,inline:true},{name:'This server',value:`Avatar override: ${member.avatar?'set':'none; uses global'}\nBanner override: ${member.banner?'set':'none; uses global'}`,inline:true},...(notice?[{name:'Result',value:notice}]:[])],footer:{text:'Lithium · Owner controls'}}],
  components:[{type:1,components:[button('Global avatar','global-avatar'),button('Global banner','global-banner'),button('Server avatar','server-avatar',3),button('Server banner','server-banner',3)]},{type:1,components:[{type:2,style:2,label:'Back',custom_id:'admin:page:bot'}]}],allowed_mentions:{parse:[]}});
}
export function imageData(bytes){
 const mime=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':bytes[0]===255&&bytes[1]===216&&bytes[2]===255?'image/jpeg':/^GIF8[79]a$/.test(bytes.toString('ascii',0,6))?'image/gif':bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'?'image/webp':null;
 if(!mime||bytes.length>4_000_000)throw new Error('Unsupported image');return `data:${mime};base64,${bytes.toString('base64')}`;
}
export async function handleProfile(rest,i){
 if(![3,5].includes(i.type)||!i.data?.custom_id?.startsWith('profile:'))return false;
 if(i.guild_id!==config.guildId||!isOwner(i.member?.user?.id)){await reply(rest,i,'Only the configured bot owner can change bot images.');return true;}
 const action=i.data.custom_id.slice(8);
 if(i.type===3&&action==='home'){
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:6}});
  await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:await profilePanel(rest)});return true;
 }
 if(i.type===3&&actions.has(action)){
  for(const [id,f]of forms)if(f.expires<Date.now())forms.delete(id);
  while(forms.size>=50)forms.delete(forms.keys().next().value);
  const id=randomBytes(16).toString('hex');forms.set(id,{actor:i.member.user.id,guild:i.guild_id,channel:i.channel?.id??i.channel_id,message:i.message?.id,action,expires:Date.now()+300000});
  await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:9,data:{custom_id:`profile:form:${id}`,title:action.replace('-',' '),components:[{type:18,label:'Upload image',description:'PNG, JPEG, GIF or WebP, up to 4 MB. Discord also checks image dimensions.',component:{type:19,custom_id:'image',min_values:1,max_values:1,required:true}}]}}});return true;
 }
 if(i.type===5&&action.startsWith('form:')){
  const id=action.slice(5),f=forms.get(id);
  if(!f||f.actor!==i.member.user.id||f.guild!==i.guild_id||f.channel!==(i.channel?.id??i.channel_id)||f.expires<Date.now()){await reply(rest,i,'This image form expired. Open it again.');return true;}
  forms.delete(id);await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:i.message?6:5,...(i.message?{}:{data:{flags:64}})}});
  let notice;
  try{
   const field=i.data.components?.flatMap(c=>[c.component,...(c.components||[])]).find(c=>c?.custom_id==='image');
   const attachment=i.data.resolved?.attachments?.[field?.values?.[0]];
   const data=imageData(await downloadAttachment(attachment,4_000_000,{allowEphemeral:true}));
   const [scope,name]=f.action.split('-');
   await rest.patch(scope==='global'?'/users/@me':`/guilds/${config.guildId}/members/@me`,{body:{[name]:data}});
   await recordAudit({category:'admin',action:'profile.image_updated',actor:i.member.user.id,resource:scope+'-'+name,detail:{scope,image_type:name}});
   notice=`${scope==='global'?'Global':'Server'} ${name} updated.`;
  }catch(e){safeLog('[profile-image]',e);notice='Image was not updated. Check format, file size, Discord dimensions and rate limits.';}
  const body=await profilePanel(rest,notice);
  if(f.message)await rest.patch(Routes.channelMessage(f.channel,f.message),{body});else await rest.patch(Routes.webhookMessage(config.appId,i.token),{body});
  if(!i.message&&f.message)await rest.delete(Routes.webhookMessage(config.appId,i.token));return true;
 }
 await reply(rest,i,'Open Bot > Avatar and banner to choose an image.');return true;
}

function profileCard(body){return adminCard({...body.embeds[0],components:body.components});}
