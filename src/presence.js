import {stageAudit,unstageAudit} from './audit-log.js';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {adminCard} from './admin-layout.js';
import {safeLog} from './security.js';

const defaults=['Here to help • Open a ticket','Keys, plans & setup • Ask support','Lithium • Your next step starts here'];
const modes={rotating:'Rotating messages',custom:'Custom message',off:'No activity'};
let gateway,timer,queue=Promise.resolve(),last='',lastSent=0,index=0;
const next=fn=>{const job=queue.then(fn);queue=job.catch(()=>{});return job;};
export function presenceSettings(){return {mode:'rotating',text:'Here to help • Open a ticket',...store.data.presence};}
export function validatePresenceText(value){
 const text=String(value??'').trim();
 if(!text||text.length>100||/[\p{Cc}\p{Cf}]/u.test(text)||/@(?:everyone|here)|<[@#]/i.test(text))throw new Error('Use 1–100 characters without mentions or control characters.');
 return text;
}
export function presencePayload(settings,position=0){
 return {op:3,d:{since:null,status:'online',afk:false,activities:settings.mode==='off'?[]:[{name:'Custom Status',type:4,state:settings.mode==='custom'?validatePresenceText(settings.text):defaults[position%defaults.length]}]}};
}
async function refresh(force=false){
 if(!gateway)return;
 const settings=presenceSettings(),payload=presencePayload(settings,index),key=JSON.stringify(payload);
 // Bound presence updates well below Discord's gateway limit, even if controls are clicked rapidly.
 if((!force&&key===last)||Date.now()-lastSent<15000)return;
 const shards=await gateway.getShardIds();
 for(const shard of shards)await gateway.send(shard,payload);
 last=key;lastSent=Date.now();if(settings.mode==='rotating')index++;
}
export function startPresence(connection){
 gateway=connection;if(timer)return;
 void next(()=>refresh()).catch(e=>safeLog('[presence]',e));
 timer=setInterval(()=>{void next(()=>refresh()).catch(e=>safeLog('[presence]',e));},60000);timer.unref();
}
export function resumePresence(){last='';lastSent=0;void next(()=>refresh()).catch(e=>safeLog('[presence]',e));}
export function stopPresence(){clearInterval(timer);timer=undefined;gateway=undefined;return queue;}
export function presenceAdmin(notice=''){
 const settings=presenceSettings();
 return adminCard({title:'Bot / Status',description:'The short line on Lithium’s profile. Rotating messages change once a minute; custom text stays until you change it.',color:0x2ecc71,fields:[
  {name:'Current mode',value:modes[settings.mode]??'No activity'},
  {name:'Messages',value:settings.mode==='rotating'?defaults.join('\n'):settings.mode==='custom'?settings.text:'No activity text is displayed. Lithium stays online.'},
  ...(notice?[{name:'Result',value:notice}]:[])
 ],components:[{type:1,components:[{type:3,custom_id:'presence:mode',placeholder:'Status mode',options:Object.entries(modes).map(([value,label])=>({label,value,default:settings.mode===value}))}]},
 {type:1,components:[{type:2,style:1,label:'Edit custom text',custom_id:'presence:edit'},{type:2,style:2,label:'Back',custom_id:'admin:page:bot'}]}]});
}
export async function handlePresence(rest,i){
 if(![3,5].includes(i.type)||!i.data?.custom_id?.startsWith('presence:'))return false;
 const callback=Routes.interactionCallback(i.id,i.token);
 if(i.guild_id!==config.guildId||!isOwner(i.member?.user?.id)){await rest.post(callback,{body:{type:4,data:{content:'Only bot owners can change the status.',flags:64,allowed_mentions:{parse:[]}}}});return true;}
 if(i.type===3&&i.data.custom_id==='presence:edit'){
  await rest.post(callback,{body:{type:9,data:{custom_id:'presence:save',title:'Custom bot status',components:[{type:18,label:'Status text',description:'One short line; 100 characters maximum.',component:{type:4,custom_id:'text',style:1,max_length:100,required:true,value:presenceSettings().text}}]}}});return true;
 }
 await rest.post(callback,{body:{type:6}});
 let notice;
 try{await next(async()=>{
  const updated=presenceSettings();
  if(i.type===3&&i.data.custom_id==='presence:mode'&&Object.hasOwn(modes,i.data.values?.[0]))updated.mode=i.data.values[0];
  else if(i.type===5&&i.data.custom_id==='presence:save'){
   updated.text=validatePresenceText(i.data.components?.flatMap(c=>[c.component,...(c.components??[])]).find(c=>c?.custom_id==='text')?.value);updated.mode='custom';
  }else throw new Error('Unknown status control.');
  const old=store.data.presence,auditId=stageAudit(store,{category:'admin',action:'presence.changed',actor:i.member.user.id,before:old??null,after:updated});store.data.presence=updated;
  try{await store.save();}catch(e){store.data.presence=old;unstageAudit(store,auditId);throw e;}
  await refresh();
 });notice='Saved. The profile updates within one minute.';}catch(e){safeLog('[presence-settings]',e);notice='Could not apply the change. Use a short line without mentions; try again if storage is unavailable.';}
 await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:presenceAdmin(notice)});return true;
}
