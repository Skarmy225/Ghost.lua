import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {snowflake} from './security.js';
import {supportRequest,resolveOwner,maskKey,maskOrder} from './account.js';
import {loadTranscript} from './github-archive.js';

export const memberCommand={type:1,name:'member',description:'View private member history for support staff',contexts:[0],
 options:[{type:6,name:'user',description:'Discord member (defaults to ticket owner)',required:false}]};
const staff=m=>isOwner(m?.user?.id)||!!(config.staffRole&&m?.roles?.includes(config.staffRole))||(/^\d+$/.test(m?.permissions)&&!!(BigInt(m.permissions)&40n));
const plan=p=>['free','starter','pro','lifetime'].includes(p)?p:'Unknown';
const date=value=>value&&Number.isFinite(Date.parse(value))?`<t:${Math.floor(Date.parse(value)/1000)}:d>`:'Unknown';
const field=(name,value)=>({name,value:value||'None recorded'});
const unavailable='Unavailable';
const lines=(items,render)=>items?.map(render).join('\n')??unavailable;
const mentions={parse:[]};

async function accountFields(member){
 const id=await resolveOwner(member);
 if(!id)return [field('Account','No linked account')];
 async function lookup(table,column,columns,order,limit){
  const rows=await supportRequest(`${table}?${column}=eq.${id}&select=${column},${columns}&${order?'order='+order+'.desc&':''}limit=${limit}`);
  if(!Array.isArray(rows)||rows.length>limit||rows.some(r=>r[column]!==id))throw new Error('Invalid scope');
  return rows;
 }
 const [plans,orders,used]=await Promise.all([
  lookup('entitlements','user_id','plan,starts_at,expires_at,hwid_last_seen_at','',1).catch(()=>null),
  lookup('license_keys','buyer_user','key,plan,order_id,created_at,redeemed_at,redeemed_by','created_at',5).catch(()=>null),
  lookup('redemptions','user_id','key,redeemed_at','redeemed_at',5).catch(()=>null),
 ]);
 const e=plans?.[0];
 const fields=[field('Plan',!plans?unavailable:!e?'No plan':`${plan(e.plan)} · ${e.expires_at===null?'No expiry':(Date.parse(e.expires_at)<=Date.now()?'Expired ':'Expires ')+date(e.expires_at)}\nStarted ${date(e.starts_at)} · Last PC activity ${date(e.hwid_last_seen_at)}`)];
 fields.push(field('Latest orders',lines(orders,r=>`${date(r.created_at)} · ${maskOrder(r.order_id)||'—'} · ${plan(r.plan)} · ${maskKey(r.key)||'—'} · ${r.redeemed_at||r.redeemed_by?'Redeemed':'Unredeemed'}`)));
 fields.push(field('Latest keys redeemed by member',lines(used,r=>`${date(r.redeemed_at)} · ${maskKey(r.key)||'—'}`)));
 return fields;
}
const events=new Map([
 ['ticket.opened','Ticket opened'],['ticket.archived','Ticket archived'],['ticket.staff_requested','Staff requested'],
 ['discord.member_kick','Kick'],['discord.member_ban_add','Ban'],['discord.member_ban_remove','Unban'],
 ['discord.member_update','Member updated'],['discord.member_role_update','Roles changed'],
 ['discord.auto_moderation_user_communication_disabled','AutoMod timeout'],
]);
async function historyFields(member,load){
 const open=Object.values(store.data.tickets||{}).filter(t=>t.owner===member);
 const fields=[field('Open tickets',String(open.length))];
 async function history(archived){
  const query=new URLSearchParams({guild_id:'eq.'+config.guildId,select:'guild_id,actor_id,target_id,category,action,occurred_at,resource_id',order:'id.desc',limit:archived?'3':'5'});
  if(archived){query.set('target_id','eq.'+member);query.set('action','eq.ticket.archived');query.set('category','eq.tickets');}
  else query.set('or',`(actor_id.eq.${member},target_id.eq.${member})`);
  const rows=await supportRequest('lithium_audit_events?'+query);
  if(!Array.isArray(rows)||rows.length>Number(query.get('limit'))||rows.some(r=>r.guild_id!==config.guildId||(archived?r.target_id!==member||r.category!=='tickets'||r.action!=='ticket.archived':r.target_id!==member&&r.actor_id!==member)))throw new Error('Invalid audit scope');
  return rows;
 }
 const [audit,closed]=await Promise.all([history(false).catch(()=>null),history(true).catch(()=>null)]);
 fields.push(field('Recent audit history',lines(audit,r=>`${date(r.occurred_at)} · ${events.get(r.action)||({tickets:'Support',verification:'Verification',moderation:'Moderation',admin:'Administration',giveaways:'Giveaway'})[r.category]||'Event'} · ${r.actor_id===member?'Actor':'Target'}`)));
 const reviews=closed&&await Promise.all(closed.map(async r=>{
  const id=r.resource_id;
  const snapshot=/^[a-f0-9]{16}$/.test(id)?await load(id).catch(()=>null):null;
  const review=snapshot?.ownerId===member&&snapshot.guildId===config.guildId&&snapshot.ticketId===id?snapshot.review?.violation:null;
  const label=!review||review.status==='unavailable'&&review.source!=='staff'?'Review unavailable':review.active?(review.source==='staff'?'Staff violation':'AI flag · advisory'):'No active violation';
  return `${date(r.occurred_at)} · ${label}`;
 }));
 fields.push(field('Violation reviews · latest archived tickets',reviews?.join('\n')??unavailable));
 return fields;
}
export async function handleMemberStats(rest,i,{load=loadTranscript}={}){
 const slash=i.type===2&&i.data?.name==='member',action=i.type===3?i.data?.custom_id:'';
 if(!slash&&!action?.startsWith('member:'))return false;
 const route=Routes.interactionCallback(i.id,i.token);
 const deny=async content=>{await rest.post(route,{body:{type:4,data:{content,flags:64,allowed_mentions:mentions}}});return true;};
 if(i.guild_id!==config.guildId||!snowflake(i.member?.user?.id)||!staff(i.member))return deny('Staff only.');
 let member;
 if(slash)member=i.data.options?.find(o=>o.name==='user')?.value??store.data.tickets?.[i.channel_id??i.channel?.id]?.owner;
 else member=/^member:refresh:(\d{17,20})$/.exec(action)?.[1];
 if(typeof member!=='string'||!snowflake(member))return deny('Select a member with /member.');
 await rest.post(route,{body:{type:5,data:{flags:64}}});
 const [account,history]=await Promise.all([accountFields(member).catch(()=>[field('Account',unavailable)]),historyFields(member,load).catch(()=>[field('Support history',unavailable)])]);
 const body={embeds:[{title:'Member history',description:`<@${member}> · ${member}`,fields:[...account,...history]}],
  components:[{type:1,components:[{type:2,style:2,label:'Refresh',custom_id:'member:refresh:'+member}]}],allowed_mentions:mentions};
 await rest.patch(Routes.webhookMessage(config.appId,i.token),{body});return true;
}
