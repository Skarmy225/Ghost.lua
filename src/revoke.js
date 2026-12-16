import {Routes} from '@discordjs/core';
import {randomBytes,createHash} from 'node:crypto';
import {postgresEnabled,postgresPool} from './postgres-store.js';
import {config} from './config.js';
import {isOwner} from './settings.js';
import {field} from './ui.js';

const pending=new Map();
export const canRevoke=()=>postgresEnabled()&&process.env.LITHIUM_KEY_REVOCATION==='true';
export async function revokeUnused(db,digest,user){
 const {rows}=await db.query(`UPDATE public.license_keys SET revoked_at=now(),revoked_by=$2
 WHERE encode(sha256(convert_to(key,'UTF8')),'hex')=$1 AND redeemed_by IS NULL AND redeemed_at IS NULL AND revoked_at IS NULL
 RETURNING revoked_at`,[digest,user]);
 return rows.length===1;
}
export async function revokeFlow(rest,i,action,nonce){
 const user=i.member?.user?.id;
 const respond=body=>rest.post(Routes.interactionCallback(i.id,i.token),{body});
 const say=content=>respond({type:4,data:{content,flags:64,allowed_mentions:{parse:[]}}});
 if(!canRevoke()||i.guild_id!==config.guildId||!isOwner(user))return say('Unavailable.');
 if(action==='revoke'&&i.type===3)return respond({type:9,data:{custom_id:'account:revoke-form',title:'Revoke an unused key',components:[{type:18,label:'Full unused key',component:{type:4,custom_id:'key',style:1,min_length:28,max_length:28,required:true}}]}});
 if(action==='revoke-form'&&i.type===5){
  const key=field(i.data,'key')?.value?.trim().toUpperCase();
  if(!/^LITH(?:-[A-Z0-9]{5}){4}$/.test(key))return say('Check the key format.');
  const id=randomBytes(16).toString('hex');
  pending.set(user,{id,until:Date.now()+60000,digest:createHash('sha256').update(key).digest('hex')});
  return respond({type:4,data:{flags:64,content:'Permanently revoke the unused key ending in '+key.slice(-5)+'? Existing plans stay active.',components:[{type:1,components:[{type:2,style:4,label:'Revoke key',custom_id:'account:revoke-yes:'+id},{type:2,style:2,label:'Cancel',custom_id:'account:revoke-no:'+id}]}]}});
 }
 const p=pending.get(user);
 if(i.type!==3||!p||p.id!==nonce||p.until<=Date.now()||!(i.message?.flags&64))return say('Confirmation expired.');
 pending.delete(user);
 if(action!=='revoke-yes')return respond({type:7,data:{content:'Cancelled.',components:[]}});
 await respond({type:6});
 let content;
 try{content=await revokeUnused(postgresPool(),p.digest,user)?'Key revoked.':'No unused key matched.';}
 catch{content='Could not confirm the change. Check the key history.';}
 await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content,components:[]}});
}
