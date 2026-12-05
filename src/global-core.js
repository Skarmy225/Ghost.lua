import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {channelPermissions} from './setup-ui.js';
import {snowflake} from './security.js';

export function migrateGlobalSetup(store){
 if(store.data.globalSetup)return;
 const verification=store.data.verification?.role||'',stats=store.data.statChannelViewer||'';
 store.data.globalSetup={verifiedRole:verification||stats,logChannel:store.data.verificationLogChannel||config.logChannel||'',notifications:{verification:true,tickets:false,giveaways:false,admin:false,moderation:false},...(verification&&stats&&verification!==stats?{roleConflict:true}:{})};
 // Keep aliases for existing modules; actual role/channel permissions are never rewritten by migration.
 store.data.statChannelViewer=verification||stats;
}
export async function validatePrivateDestination(rest,id){
 if(!snowflake(id))throw new Error('Choose a private staff text channel.');
 const [channel,roles,bot]=await Promise.all([rest.get(Routes.channel(id)),rest.get(Routes.guildRoles(config.guildId)),rest.get(Routes.guildMember(config.guildId,config.appId))]);
 const permissions=channelPermissions(roles,bot,channel);
 const allowed=new Set([config.staffRole,config.appId,...config.ownerIds]);
 if(channel.guild_id!==config.guildId||channel.type!==0||!channel.permission_overwrites?.some(o=>o.id===config.guildId&&(BigInt(o.deny||0)&1024n))||channel.permission_overwrites.some(o=>(BigInt(o.allow||0)&1024n)&&!allowed.has(o.id))||permissions===null||(permissions&3072n)!==3072n)throw new Error('Choose a private staff channel with Lithium View/Send permissions.');
 return channel;
}
