import {randomBytes} from 'node:crypto';
import {Routes, PermissionFlagsBits as P} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {stageAudit,unstageAudit} from './audit-log.js';
import {validatePrivateDestination} from './global-core.js';
import {channelPermissions} from './setup-ui.js';
import {adminCard} from './admin-layout.js';
import {safeLog,snowflake} from './security.js';

const guild=config.guildId, none={parse:[]};
const actions={warn:P.ModerateMembers,timeout:P.ModerateMembers,kick:P.KickMembers,ban:P.BanMembers};
export const communityCommand={name:'community',description:'Suggestions and moderation',type:1,contexts:[0],options:[
 {type:1,name:'suggest',description:'Post a public suggestion in the suggestions channel',options:[
  {type:3,name:'text',description:'Your public suggestion',required:true,max_length:800}]},
 {type:1,name:'moderate',description:'Review and confirm a moderation action (staff only)',options:[
  {type:6,name:'member',description:'Member to moderate',required:true},
  {type:3,name:'action',description:'Action to confirm',required:true,choices:Object.keys(actions).map(value=>({name:value,value}))},
  {type:3,name:'reason',description:'Reason recorded in moderation history',required:true,max_length:300},
  {type:4,name:'minutes',description:'Timeout duration in minutes (required for timeout)',min_value:1,max_value:40320}]}
]};
const row=(...components)=>({type:1,components});
const button=(label,key,style=2)=>({type:2,style,label,custom_id:'community:'+key});
const label=(label,component)=>({type:18,label,component});
const picker=(type,custom_id,max_values=1)=>({type,custom_id,...(type===8?{channel_types:[0]}:{}),required:max_values===1,min_values:max_values===1?1:0,max_values});
const state=()=>store.data.community??{ideas:{}};
export function communityAdmin(notice=''){
 const {channel,filters}=state();
 return adminCard({title:'Community',description:[
  'Suggestions '+(channel?'<#'+channel+'>':'off')+' · /community suggest',
  'Staff can review actions with /community moderate.',
  'AutoMod blocks spam and listed domains. Saving replaces Lithium exceptions. Other rules stay unchanged.',
  filters?'Last configured alerts <#'+filters.log+'> · '+filters.domains.length+' domains':'AutoMod has not been configured here.',notice
 ].filter(Boolean).join('\n\n'),components:[
  row({...picker(8,'channel'),placeholder:'Choose suggestions channel'}),
  row(button('Stop submissions','stop'),button('Set up AutoMod','filters',1),{type:2,label:'Back',style:2,custom_id:'admin:page:functions'})
 ]});
}
class Refusal extends Error{}
function check(ok,message='This action is unavailable.'){if(!ok)throw new Refusal(message);}
const staff=m=>isOwner(m?.user?.id)||!!(config.staffRole&&config.staffRole!==guild&&m?.roles?.includes(config.staffRole));
async function save(data,event){
 const previous=store.data.community;
 const key=event&&stageAudit(store,{category:'moderation',...event});
 store.data.community=data;
 try{await store.save();}catch(e){store.data.community=previous;if(key)unstageAudit(store,key);throw e;}
}
function ideaPanel(idea){
 const up=Object.values(idea.votes).filter(v=>v==='up').length;
 const down=Object.keys(idea.votes).length-up;
 return {content:'**Suggestion from <@'+idea.author+'>**\n'+idea.text+'\n\n**'+(idea.result||'Open')+'** · '+up+' for · '+down+' against',
  allowed_mentions:none,flags:4,components:idea.result?[]:[row(button('For','up',3),button('Against','down',4),button('Accept','accept'),button('Decline','decline'))]};
}
async function suggest(rest,actor,text){
 const {ideas,channel}=state();
 check(channel,'Suggestions are off.');
 check(text&&text.length<=800,'Enter a suggestion of up to 800 characters.');
 check(!Object.values(ideas).some(x=>x.author===actor&&Date.now()-x.created<60000),'Wait one minute between suggestions.');
 check(Object.keys(ideas).length<500,'The suggestions queue is full.');
 const idea={author:actor,channel,text,created:Date.now(),votes:{}};
 const msg=await rest.post(Routes.channelMessages(channel),{body:ideaPanel(idea)});
 try{await save({...state(),ideas:{...ideas,[msg.id]:idea}});}
 catch(e){await rest.delete(Routes.channelMessage(channel,msg.id)).catch(err=>safeLog('[community-cleanup]',err));throw e;}
 return 'Suggestion posted in <#'+channel+'>.';
}
async function vote(rest,i,key){
 const id=i.message?.id,actor=i.member.user.id,idea=state().ideas[id];
 check(idea&&idea.channel===i.channel_id&&i.message.author?.id===config.appId,'That suggestion is closed or unavailable.');
 const decision=['accept','decline'].includes(key);
 if(decision)check(staff(i.member),'Only staff can decide suggestions.');
 const ideas={...state().ideas};
 let next;
 if(decision){
  next={...idea,result:key==='accept'?'Accepted':'Declined'};
  delete ideas[id];
 }else{
  check(idea.votes[actor]||Object.keys(idea.votes).length<5000,'Voting has reached capacity.');
  next=ideas[id]={...idea,votes:{...idea.votes,[actor]:key}};
 }
 const route=Routes.channelMessage(idea.channel,id);
 try{await rest.patch(route,{body:ideaPanel(next)});}
 catch(e){
  if(e.code!==10008)throw e;
  delete ideas[id];await save({...state(),ideas});return 'The suggestion message was deleted.';
 }
 try{await save({...state(),ideas},decision&&{action:'suggestion.'+key,actor,target:idea.author,resource:id});}
 catch(e){await rest.patch(route,{body:ideaPanel(idea)}).catch(err=>safeLog('[community-restore]',err));throw e;}
 return decision?'Decision recorded.':'Vote recorded.';
}

const pending=new Map();
async function authorize(rest,actor,{member,action}){
 check(snowflake(member)&&member!==actor&&!isOwner(member)&&member!==config.appId&&Object.hasOwn(actions,action),'Invalid or protected target.');
 const [server,roles,who,target,bot]=await Promise.all([Routes.guild(guild),Routes.guildRoles(guild),...[actor,member,config.appId].map(id=>Routes.guildMember(guild,id))].map(route=>rest.get(route)));
 check(server.owner_id&&staff(who)&&who.user.id===actor&&target.user.id===member&&bot.user.id===config.appId&&!target.user.bot&&member!==server.owner_id&&!staff(target),'Protected member or missing staff role.');
 const rank=m=>{
  const held=[guild,...m.roles].map(id=>roles.find(r=>r.id===id));
  check(held.every(r=>r&&Number.isInteger(r.position)&&r.permissions!=null));
  return {top:Math.max(...held.map(r=>r.position)),permissions:held.reduce((n,r)=>n|BigInt(r.permissions),0n)};
 };
 const a=rank(who),b=rank(bot),t=rank(target),allow=actions[action]|P.Administrator;
 check(!(t.permissions&P.Administrator)&&b.top>t.top&&(b.permissions&allow)&&
  (actor===server.owner_id||a.top>t.top&&(a.permissions&allow)),'Check the moderator and bot permissions and role order.');
}
async function moderate(rest,i,opts){
 const actor=i.member.user.id;
 check(staff(i.member),'Staff only.');
 check(opts.reason?.trim()&&opts.reason.length<=300,'Provide a reason.');
 if(opts.action==='timeout')check(Number.isInteger(opts.minutes)&&opts.minutes>=1&&opts.minutes<=40320,'Set a timeout of 1 to 40320 minutes.');
 await authorize(rest,actor,opts);
 for(const [key,p] of pending)if(p.until<=Date.now())pending.delete(key);
 check(pending.size<100,'Try again in one minute.');
 const key=randomBytes(16).toString('hex');
 pending.set(key,{actor,opts,channel:i.channel_id,until:Date.now()+60000});
 return {content:'Confirm **'+opts.action+'** for <@'+opts.member+'> ('+opts.member+')'+(opts.action==='timeout'?' for '+opts.minutes+' minutes':'')+'?\n'+opts.reason,
  components:[row(button('Confirm','confirm:'+key,4),button('Cancel','cancel:'+key))]};
}
async function confirm(rest,i,key,token){
 const p=pending.get(token),actor=i.member.user.id;
 check(p&&p.actor===actor&&p.channel===i.channel_id&&p.until>Date.now(),'Confirmation expired or unavailable.');
 pending.delete(token);
 if(key==='cancel')return 'Cancelled.';
 check(staff(i.member),'Staff only.');
 await authorize(rest,actor,p.opts);
 const {member,action,reason,minutes}=p.opts;
 const audit={action:'community.'+action,actor,target:member,detail:{reason,minutes}};
 await save(state(),{...audit,outcome:'observed'});
 const route=Routes.guildMember(guild,member),why=actor+' / '+reason;
 try{
  if(action==='warn'){
   const dm=await rest.post(Routes.userChannels(),{body:{recipient_id:member}});
   await rest.post(Routes.channelMessages(dm.id),{body:{content:'**Server warning** ('+guild+')\n'+reason,allowed_mentions:none,flags:4}});
  }else if(action==='timeout')await rest.patch(route,{reason:why,body:{communication_disabled_until:new Date(Date.now()+minutes*60000).toISOString()}});
  else if(action==='kick')await rest.delete(route,{reason:why});
  else await rest.put(Routes.guildBan(guild,member),{reason:why,body:{delete_message_seconds:0}});
 }catch(e){await save(state(),{...audit,outcome:'failed'});throw e;}
 try{await save(state(),audit);}catch(e){safeLog('[community-audit]',e);return 'Action completed. Could not record the final audit result.';}
 return 'Completed '+action+' for <@'+member+'>.';
}

function filterModal(){
 const f=state().filters;
 const select=(type,id,max,ids)=>({...picker(type,id,max),...(ids?.length?{default_values:ids.map(id=>({type:type===8?'channel':'role',id}))}:{})});
 return {title:'Enable spam and domain blocking',custom_id:'community:apply',components:[
  label('Private staff alerts',select(8,'log',1,f&&[f.log])),
  label('Blocked domains (one per line)',{type:4,custom_id:'domains',style:2,required:true,max_length:1000,...(f?{value:f.domains.join('\n')}:{})}),
  label('Exempt roles',select(6,'roles',20,f?.roles)),
  label('Exempt text channels',select(8,'channels',25,f?.channels))
 ]};
}
async function autoMod(rest,i){
 const fields=Object.fromEntries(i.data.components.map(({component:c})=>[c.custom_id,c]));
 const log=fields.log.values[0],roles=fields.roles?.values??[],channels=fields.channels?.values??[];
 const domains=[...new Set(fields.domains.value.toLowerCase().trim().split(/\s+/))];
 check(domains.length<=50&&domains.every(d=>d.length<=58&&/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(d)),'Enter up to 50 domains without protocols or paths, up to 58 characters each.');
 check(!roles.includes(guild)&&roles.length<=20&&channels.length<=25&&[...roles,...channels].every(snowflake),'Choose valid exceptions excluding @everyone.');
 await validatePrivateDestination(rest,log).catch(()=>{throw new Refusal('Choose a private staff text channel where the bot can view and send messages.');});
 const route=Routes.guildAutoModerationRules(guild),rules=await rest.get(route);
 const actor=i.member.user.id,reason='Community AutoMod setup by '+actor;
 const plans=[{name:'Lithium spam',trigger_type:3},{name:'Lithium scam domains',trigger_type:1,trigger_metadata:{keyword_filter:domains.map(d=>'*'+d+'*')}}];
 const changes=plans.map(plan=>{
  const matches=rules.filter(r=>r.creator_id===config.appId&&r.name===plan.name&&r.trigger_type===plan.trigger_type);
  check(matches.length<=1,'Multiple Lithium rules found. Check AutoMod first.');
  if(plan.trigger_type===3)check(!rules.some(r=>r.trigger_type===3&&r!==matches[0]),'A different spam rule already exists. No rules changed.');
  return {...plan,id:matches[0]?.id};
 });
 const audit={action:'community.automod',actor,resource:log,detail:{roles,channels,domains}};
 await save(state(),{...audit,outcome:'observed'});
 try{
  for(const {id,trigger_type,...plan} of changes){
   const body={...plan,enabled:true,event_type:1,actions:[{type:1},{type:2,metadata:{channel_id:log}}],exempt_roles:roles,exempt_channels:channels};
   if(id)await rest.patch(Routes.guildAutoModerationRule(guild,id),{body,reason});
   else await rest.post(route,{body:{...body,trigger_type},reason});
  }
  await save({...state(),filters:{log,domains,roles,channels}},audit);
 }catch(e){safeLog('[community-automod]',e);throw new Refusal('Setup incomplete. Check Discord AutoMod for partial changes and verify Manage Server before retrying.');}
 return 'Enabled spam and domain blocking. Alerts go to <#'+log+'>.';
}
async function dispatch(rest,i,key,token){
 const actor=i.member.user.id;
 if(i.type===2){
  const sub=i.data.options?.[0],opts=Object.fromEntries((sub?.options??[]).map(o=>[o.name,o.value]));
  if(sub?.name==='suggest')return suggest(rest,actor,opts.text?.trim());
  check(sub?.name==='moderate');
  return moderate(rest,i,opts);
 }
 if(i.type===3&&['up','down','accept','decline'].includes(key))return vote(rest,i,key);
 if(i.type===3&&['confirm','cancel'].includes(key))return confirm(rest,i,key,token);
 check(isOwner(actor),'Owner only.');
 if(i.type===5&&key==='apply')return autoMod(rest,i);
 check(i.type===3&&['channel','stop'].includes(key));
 const channel=key==='channel'?i.data.values?.[0]:null;
 if(key==='channel'){
  check(snowflake(channel));
  const [ch,roles,bot]=await Promise.all([Routes.channel(channel),Routes.guildRoles(guild),Routes.guildMember(guild,config.appId)].map(route=>rest.get(route)));
  const perms=channelPermissions(roles,bot,ch);
  check(ch.guild_id===guild&&ch.type===0&&perms!==null&&(perms&3072n)===3072n,'Choose a text channel where the bot can view and send messages.');
 }
 await save({...state(),channel},{action:'suggestions.channel',actor,resource:channel});
 return channel?'Suggestions enabled in <#'+channel+'>.':'New submissions stopped.';
}
let queue=Promise.resolve();
export async function handleCommunity(rest,i){
 const custom=i.data?.custom_id??'';
 if(i.guild_id!==guild||!(i.type===2?i.data?.name==='community':[3,5].includes(i.type)&&custom.startsWith('community:')))return false;
 const [,key,token]=custom.split(':'),callback=Routes.interactionCallback(i.id,i.token);
 const ack=body=>rest.post(callback,{body});
 if(i.type===3&&key==='filters'&&isOwner(i.member?.user?.id)){
  await ack({type:9,data:filterModal()});return true;
 }
 const update=i.type===3&&['confirm','cancel'].includes(key)&&(i.message?.flags&64);
 await ack(update?{type:6}:{type:5,data:{flags:64}});
 const work=queue.then(()=>{check(snowflake(i.member?.user?.id)&&!i.member.user.bot);return dispatch(rest,i,key,token);});
 queue=work.catch(()=>{});
 let result;
 try{result=await work;}
 catch(e){
  if(!(e instanceof Refusal))safeLog('[community]',e);
  result=e instanceof Refusal?e.message:'Could not confirm completion. Check permissions and history before retrying.';
 }
 await rest.patch(Routes.webhookMessage(config.appId,i.token,'@original'),{body:{allowed_mentions:none,components:[],...(typeof result==='string'?{content:result}:result)}});
 return true;
}
