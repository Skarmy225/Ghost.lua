import {randomUUID,createHash} from 'node:crypto';
import {Routes,AuditLogEvent} from '@discordjs/core';
import {config} from './config.js';
import {supportRequest} from './account.js';
import {redactAuditData} from './support-storage.js';
import {snowflake,safeLog} from './security.js';

export const auditCategories={verification:'Verification',tickets:'Tickets',giveaways:'Giveaways',admin:'Bot management',moderation:'Server changes / moderation'};
let storage,rest,timer,queue=Promise.resolve(),stopped=true,lastError='',savedCount=0;
const next=fn=>{const job=queue.then(fn);queue=job.catch(()=>{});return job;};
export function auditId(source){const hex=createHash('sha256').update(source).digest('hex');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20,32)}`;}
function safeData(value,depth=0){
 if(depth>8)return '[TRUNCATED]';
 if(Array.isArray(value))return value.slice(0,50).map(v=>safeData(v,depth+1));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).slice(0,50).map(([k,v])=>[k,/(?:password|secret|token|key|credential|authorization|cookie|fingerprint|hwid|ip_address|raw_ip|^ip$|email)/i.test(k)?'[REDACTED]':safeData(v,depth+1)]));
 if(typeof value==='string')return value.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g,'[REDACTED_IP]').replace(/\b(?:[a-f0-9]{0,4}:){2,}[a-f0-9:]*\b/gi,'[REDACTED_IP]');
 return value;
}
export function makeAudit(input){
 if(!Object.hasOwn(auditCategories,input.category)||!/^[a-z0-9_.:-]{1,80}$/.test(input.action)||!['success','failed','blocked','observed'].includes(input.outcome??'success'))throw new Error('Invalid audit event');
 const event={event_id:input.event_id??randomUUID(),guild_id:config.guildId,category:input.category,action:input.action,actor_id:snowflake(input.actor)?input.actor:null,target_id:snowflake(input.target)?input.target:null,resource_id:String(input.resource??'').slice(0,100)||null,outcome:input.outcome??'success',occurred_at:input.at??new Date().toISOString(),before_data:safeData(redactAuditData(input.before??null)),after_data:safeData(redactAuditData(input.after??null)),detail:safeData(redactAuditData(input.detail??{}))};
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(event.event_id)||!Number.isFinite(Date.parse(event.occurred_at)))throw new Error('Invalid audit identity');
 if(Buffer.byteLength(JSON.stringify(event))>16000){event.before_data={truncated:true,sha256:createHash('sha256').update(JSON.stringify(event.before_data)).digest('hex')};event.after_data={truncated:true,sha256:createHash('sha256').update(JSON.stringify(event.after_data)).digest('hex')};event.detail={truncated:true,note:'Large event; full values were not retained.'};}
 return event;
}
/** Synchronous staging lets a configuration mutation and its audit intent share one durable save. */
export function stageAudit(store,input,{notify=true}={}){
 const event=makeAudit(input);store.data.auditOutbox??=[];
 if(store.data.auditOutbox.some(e=>e.event.event_id===event.event_id))return event.event_id;
 if(store.data.auditOutbox.length>=128)throw new Error('Audit buffer full; restore database delivery before making more changes');
 store.data.auditOutbox.push({event,notify});return event.event_id;
}
export function unstageAudit(store,id){store.data.auditOutbox=(store.data.auditOutbox??[]).filter(e=>e.event.event_id!==id);}
export async function recordAudit(input,options={}){
 if(!storage)return false;
 return next(async()=>{if(input.event_id&&(storage.data.auditOutbox??[]).some(e=>e.event.event_id===input.event_id))return true;const id=stageAudit(storage,input,options);try{await storage.save();}catch(e){unstageAudit(storage,id);throw e;}return true;});
}
export function auditStatus(){return {pending:storage?.data.auditOutbox?.length??0,saved:savedCount,error:lastError};}
export function logNotificationsEnabled(store,category){return store.data.globalSetup?.notifications?.[category]??category==='verification';}
export function sharedLogChannel(store){return store.data.globalSetup?.logChannel||store.data.verificationLogChannel||config.logChannel;}
export async function auditHistory({member='',before=''}={},request=supportRequest){
 if(member&&!snowflake(member)||before&&!/^\d{1,18}$/.test(before))throw new Error('Invalid history filter');
 const query=new URLSearchParams({guild_id:`eq.${config.guildId}`,select:'*',order:'id.desc',limit:'5'});
 if(member)query.set('or',`(actor_id.eq.${member},target_id.eq.${member})`);if(before)query.set('id',`lt.${before}`);
 const rows=await request('lithium_audit_events?'+query);if(!Array.isArray(rows)||rows.length>5)throw new Error('Invalid audit history');return rows;
}
export async function flushAudit(request=supportRequest){
 if(!storage)return;
 const batch=(storage.data.auditOutbox??[]).slice(0,10);if(!batch.length)return;
 // UUID uniqueness makes a lost response/restart safe to retry.
 await request('lithium_audit_events?on_conflict=event_id',{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=minimal'},body:JSON.stringify(batch.map(e=>e.event))});
 lastError='';savedCount+=batch.length;
 for(const item of batch){
  if(rest&&item.notify&&logNotificationsEnabled(storage,item.event.category)&&sharedLogChannel(storage)){
   // Preserve the existing verification message format: its original delivery path handles it.
   try{const event=item.event,channel=sharedLogChannel(storage);const {validatePrivateDestination}=await import('./global-core.js');await validatePrivateDestination(rest,channel);await rest.post(Routes.channelMessages(channel),{body:{content:`**${auditCategories[event.category]}** · ${event.action}\nActor: ${event.actor_id?`<@${event.actor_id}>`:'System'}${event.target_id?` · Member: <@${event.target_id}>`:''}\nResult: ${event.outcome}${event.resource_id?` · Resource: \`${event.resource_id.replace(/[\x00-\x1f`]/g,'')}\``:''}\n-# Audit ${event.event_id} · <t:${Math.floor(Date.parse(event.occurred_at)/1000)}:f>`,nonce:'a'+event.event_id.replaceAll('-','').slice(0,24),enforce_nonce:true,allowed_mentions:{parse:[]}}});}catch(e){lastError='Database saved; a Discord notification could not be delivered.';safeLog('[audit-discord]',e);}
  }
 }
 const ids=new Set(batch.map(e=>e.event.event_id));
 storage.data.auditOutbox=(storage.data.auditOutbox??[]).filter(e=>!ids.has(e.event.event_id));
 try{await storage.save();}catch(e){storage.data.auditOutbox=[...batch,...storage.data.auditOutbox.filter(e=>!ids.has(e.event.event_id))];throw e;}
}
export async function collectDiscordAudit(){
 const query=new URLSearchParams({limit:'30'});const cursor=storage.data.serverAuditCursor||'';
 if(cursor)query.set('after',cursor);
 const result=await rest.get(Routes.guildAuditLog(config.guildId),{query});
 const entries=result.audit_log_entries;if(!Array.isArray(entries))throw new Error('Invalid server audit batch');
 if(!cursor){storage.data.serverAuditCursor=entries[0]?.id??String((BigInt(Date.now())-1420070400000n)<<22n);await storage.save();return;}
 // With after, Discord returns oldest first. Stage a bounded batch and its cursor in one save.
 const capacity=128-(storage.data.auditOutbox?.length??0);
 const pending=entries.filter(entry=>snowflake(entry.id)&&BigInt(entry.id)>BigInt(cursor)).sort((a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1);
 if(pending.length&&!capacity)throw new Error('Audit buffer full');
 const staged=[],oldCursor=storage.data.serverAuditCursor;
 try{
  for(const entry of pending.slice(0,capacity)){
   const before=Object.fromEntries((entry.changes??[]).map(c=>[c.key,c.old_value??null])),after=Object.fromEntries((entry.changes??[]).map(c=>[c.key,c.new_value??null]));
   staged.push(stageAudit(storage,{event_id:auditId('discord:'+entry.id),category:'moderation',action:'discord.'+(AuditLogEvent[entry.action_type]??String(entry.action_type)).replace(/([a-z0-9])([A-Z])/g,'$1_$2').toLowerCase(),actor:entry.user_id,target:[20,22,23,24,25,26,27,28,143,144,145,146].includes(entry.action_type)?entry.target_id:null,resource:entry.target_id,outcome:'observed',at:new Date(Number((BigInt(entry.id)>>22n)+1420070400000n)).toISOString(),before,after,detail:{discord_audit_id:entry.id,action_type:entry.action_type,reason:entry.reason??null,options:entry.options??{}}}));
   storage.data.serverAuditCursor=entry.id;
  }
  if(staged.length)await storage.save();
 }catch(e){storage.data.serverAuditCursor=oldCursor;for(const id of staged)unstageAudit(storage,id);throw e;}

}
let serverAt=0;
export function startAudit(connection,store){
 rest=connection;storage=store;if(timer)return;stopped=false;
 const tick=()=>{void next(async()=>{if(stopped)return;try{await flushAudit();}catch(e){lastError='Database delivery unavailable; events remain in the encrypted retry buffer.';safeLog('[audit-database]',e);}if(Date.now()-serverAt>60000){serverAt=Date.now();try{await collectDiscordAudit();}catch(e){lastError=e.status===403?'Grant Lithium View Audit Log to capture native server changes.':'Server audit collection is temporarily unavailable.';safeLog('[audit-server]',e);}}});};
 tick();timer=setInterval(tick,10000);timer.unref();
}
export function stopAudit(){stopped=true;clearInterval(timer);timer=undefined;return queue;}
