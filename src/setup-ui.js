import {adminCard} from './admin-layout.js';
import {Routes} from '@discordjs/core';
import {config} from './config.js';

export function channelPermissions(roles,member,channel){
 if(!Array.isArray(roles)||!Array.isArray(member?.roles))return null;
 const ids=new Set([config.guildId,...member.roles]);let permissions=0n;
 for(const role of roles)if(ids.has(role.id))permissions|=BigInt(role.permissions||0);
 if(permissions&8n)return (1n<<53n)-1n;
 const overwrites=channel?.permission_overwrites||[],everyone=overwrites.find(p=>p.id===config.guildId);
 if(everyone)permissions=(permissions&~BigInt(everyone.deny||0))|BigInt(everyone.allow||0);
 let allow=0n,deny=0n;for(const p of overwrites)if(p.type===0&&p.id!==config.guildId&&ids.has(p.id)){allow|=BigInt(p.allow||0);deny|=BigInt(p.deny||0);}
 permissions=(permissions&~deny)|allow;const own=overwrites.find(p=>p.id===config.appId&&p.type===1);
 if(own)permissions=(permissions&~BigInt(own.deny||0))|BigInt(own.allow||0);
 return permissions;
}
export async function ticketSetupPanel(rest,notice=''){
 const read=async(route)=>{try{return await rest.get(route);}catch{return null;}};
 const [roles,category,logs,member,alerts]=await Promise.all([
  read(Routes.guildRoles(config.guildId)),config.ticketCategory?read(Routes.channel(config.ticketCategory)):null,
  config.logChannel?read(Routes.channel(config.logChannel)):null,read(Routes.guildMember(config.guildId,config.appId)),read(Routes.channel(config.staffAlertChannel||config.logChannel)),
 ]);
 const checks=[];
 const role=Array.isArray(roles)?roles.find(r=>r.id===config.staffRole):null;
 checks.push({name:'Moderator role',key:'staffRole',id:config.staffRole,valid:!!role&&role.id!==config.guildId&&!role.managed,
  detail:!config.staffRole?'Missing - select the support team role.':!roles?'Unverified - cannot read server roles.':!role?'Invalid - saved role no longer exists.':role.id===config.guildId||role.managed?'Invalid - select a normal support role.':`Ready - <@&${role.id}> (${role.name||'selected role'})`});
 const catValid=category?.guild_id===config.guildId&&category?.type===4;
 checks.push({name:'Ticket category',key:'ticketCategory',id:config.ticketCategory,valid:catValid,
  detail:!config.ticketCategory?'Missing - select where tickets should be created.':!catValid?'Invalid or inaccessible - select a category in this server.':`Ready - ${category.name||'Category'} (<#${category.id}>)`});
 const privateLog=logs?.guild_id===config.guildId&&logs?.type===0&&logs.permission_overwrites?.some(p=>p.id===config.guildId&&(BigInt(p.deny||0)&1024n));
 const unexpected=logs?.permission_overwrites?.some(p=>(BigInt(p.allow||0)&1024n)&&![config.staffRole,config.appId,...config.ownerIds].includes(p.id));
 const logValid=!!privateLog&&!unexpected;
 checks.push({name:'Transcript channel',key:'logChannel',id:config.logChannel,valid:logValid,
  detail:!config.logChannel?'Missing - select the private transcript text channel.':!logs?'Invalid or inaccessible - select a text channel in this server.':logs.guild_id!==config.guildId||logs.type!==0?'Invalid - the transcript destination must be a text channel here.':!privateLog?'Invalid - @everyone must be denied View Channel.':unexpected?'Invalid - an unexpected role or member can read transcripts.':`Ready - <#${logs.id}> (${logs.name||'transcripts'})`});
 const alertValid=alerts?.guild_id===config.guildId&&alerts?.type===0&&alerts.permission_overwrites?.some(p=>p.id===config.guildId&&(BigInt(p.deny||0)&1024n));
 checks.push({name:'Staff request channel',key:'staffAlertChannel',id:config.staffAlertChannel||config.logChannel,valid:alertValid,detail:alertValid?`Ready - <#${alerts.id}>. Receives the support-role alert when someone requests staff; removed when the ticket closes.`:'Missing or inaccessible - select the channel for staff requests.'});
 const categoryPerms=catValid?channelPermissions(roles,member,category):null,logPerms=logValid?channelPermissions(roles,member,logs):null;
 const alertPerms=alertValid?channelPermissions(roles,member,alerts):null;
 const createMask=1024n|16n|268435456n,logMask=1024n|2048n|65536n;
 const botReady=categoryPerms!==null&&logPerms!==null&&(categoryPerms&createMask)===createMask&&(logPerms&logMask)===logMask&&alertPerms!==null&&(alertPerms&3072n)===3072n;
 const permissionDetail=categoryPerms===null||logPerms===null?'Unverified - finish selecting valid channels, or check bot role access.':botReady?'Ready - bot can create private channels and read/send transcript logs.':'Invalid - bot needs View Channel, Manage Channels and Manage Roles for tickets, plus View/Send/Read History in logs.';
 const ready=checks.every(c=>c.valid)&&botReady;
 const components=[];
 for(const c of checks){
  components.push({type:10,content:`**${c.valid?'✅':'⚠️'} ${c.name}**\n${c.detail}`});
  if(c.key==='ticketCategory')components.push({type:1,components:[{type:c.key==='staffRole'?6:8,custom_id:`admin:destination:${c.key}`,placeholder:c.name,min_values:1,max_values:1,
   ...(c.key==='staffRole'?{}:{channel_types:[c.key==='ticketCategory'?4:0]}),...(c.valid?{default_values:[{id:c.id,type:c.key==='staffRole'?'role':'channel'}]}:{})}]});
 }
 components.push({type:10,content:`**${botReady?'✅':'⚠️'} Bot permissions**\n${permissionDetail}`});
 if(notice)components.push({type:10,content:`**Last change**\n${notice.slice(0,1000)}`});
 components.push({type:1,components:[{type:2,style:1,label:'Global setup',custom_id:'admin:page:global'},{type:2,style:1,label:'Refresh checks',custom_id:'admin:page:ticketSetup'},{type:2,style:2,label:'Back',custom_id:'admin:page:support'}]});
 return adminCard({title:'Ticket support / Setup',description:ready?'Configured. Each selection is labelled above its control.':'Select the required destinations. Labels and checks stay visible after selection.',color:ready?0x2ecc71:0xf1c40f,components});
}
