import {handleGlobalSetup,stopGlobalSetup} from './global-setup.js';
import {startAudit,stopAudit} from './audit-log.js';
import {handleGiveaway,startGiveaways,stopGiveaways} from './giveaway.js';
import {handlePresence,startPresence,stopPresence,resumePresence} from './presence.js';
import {handleRules,stopRules} from './server-rules.js';
import {handleReleaseUpdates,startReleaseUpdates,stopReleaseUpdates} from './release-updates.js';
import {handleRobloxUpdates,startRobloxUpdates,stopRobloxUpdates} from './roblox-updates.js';
import {statChannelCommand,handleStatChannel,startStatChannels,stopStatChannels,rememberStatVoice,seedStatVoices} from './stat-channels.js';
// Lithium Support: an always-on Discord bot for AI-first support tickets.
// Runs anywhere Node 20+ runs (Northflank, a VPS, your PC). See README.md.
import { createServer } from "node:http";
import { REST } from "@discordjs/rest";
import { WebSocketManager, WebSocketShardStatus } from "@discordjs/ws";
import { Client, GatewayDispatchEvents, GatewayIntentBits, Routes } from "@discordjs/core";
import { config } from "./config.js";
import { initTickets, setBotUser, rememberChannel, forgetChannel, onInteraction, onMessage, stopTickets, reconcileTicketOwners } from "./tickets.js";

import { initSettings, store } from './settings.js';
import { handleAdmin, adminCommand } from './admin.js';
import { safeLog } from './security.js';
import {startKnowledge,stopKnowledge} from './knowledge.js';
import {purgeUploads} from './support-storage.js';
import {handleAccount,startPlanSync,stopPlanSync} from './account-panel.js';
import {createDiscordLogin} from './discord-login.js';
import {postgresPool} from './postgres-store.js';
import {memberCommand,handleMemberStats} from './member-stats.js';
import {communityCommand,handleCommunity} from './community.js';
import {panelCommand,handleVerification,startVerification,stopVerification} from './verification.js';
import {handleTranscriptView,rememberTranscriptView,forgetTranscriptView,startTranscriptCleanup,stopTranscriptViews} from './transcript-view.js';
await initSettings();
let shuttingDown = false;
const operations = new Set();
function track(operation) {operations.add(operation); operation.catch(e => safeLog('[operation]',e)).finally(()=>operations.delete(operation));}
const rest = new REST({ version: "10" }).setToken(config.token);
const gateway = new WebSocketManager({
  token: config.token,
  // Message Content is a privileged intent: switch it on in the Developer Portal → Bot.
  intents: GatewayIntentBits.Guilds | GatewayIntentBits.GuildMembers | GatewayIntentBits.GuildVoiceStates | GatewayIntentBits.GuildMessages | GatewayIntentBits.MessageContent,
  rest,
});
const client = new Client({ rest, gateway });
initTickets(rest);

let ready = false;
let retentionTimer,ownerTimer;
let checkingOwners=false;
function checkTicketOwners(){
  if(checkingOwners||shuttingDown||!ready)return;
  checkingOwners=true;
  track(reconcileTicketOwners().finally(()=>{checkingOwners=false;}));
}

client.once(GatewayDispatchEvents.Ready, async ({ data }) => {
  if (data.user.id !== config.appId) {safeLog('[identity-mismatch]',new Error()); return shutdown(1);}
  setBotUser(data.user.id);
  console.log(`Logged in as ${data.user.username} (${data.user.id})`);
  try {
    // Upsert only our commands: never bulk-delete unrelated commands from the application.
    for (const command of [adminCommand,panelCommand,statChannelCommand,memberCommand,communityCommand]) await rest.post(Routes.applicationGuildCommands(config.appId, config.guildId), {body: command});
    console.log("Lithium guild commands registered");
  } catch (e) {
    safeLog("[command-register]", e);
    return;
  }
  ready = true;
  startAudit(rest,store);
  checkTicketOwners();
  ownerTimer=setInterval(checkTicketOwners,600000);
  ownerTimer.unref();
  startPresence(gateway);
  startReleaseUpdates(rest);
  startRobloxUpdates(rest);
  startVerification(rest);
  startPlanSync(rest);
  startStatChannels(rest);
  startGiveaways(rest);
  startTranscriptCleanup(rest);
  startKnowledge(rest);
  const cleanup=()=>purgeUploads().catch(e=>safeLog('[upload-retention]',e));
  cleanup();retentionTimer=setInterval(cleanup,3600000);retentionTimer.unref();
});

// Keep a cache of ticket channels (their topic holds the ticket's owner and AI state).
client.on(GatewayDispatchEvents.GuildCreate, ({ data }) => {
  if (data.id !== config.guildId) return;
  seedStatVoices(data);
  for (const ch of data.channels ?? []) {rememberChannel(ch);rememberTranscriptView(ch);}
  checkTicketOwners();
  console.log(`Watching ${data.name}`);
});
client.on(GatewayDispatchEvents.GuildMemberRemove, ({ data }) => {
  if(ready&&data.guild_id===config.guildId && data.user?.id)track(reconcileTicketOwners(data.user.id));
});
client.on(GatewayDispatchEvents.ChannelCreate, ({ data }) => {rememberChannel(data);rememberTranscriptView(data);});
client.on(GatewayDispatchEvents.ChannelUpdate, ({ data }) => {rememberChannel(data);rememberTranscriptView(data);});
client.on(GatewayDispatchEvents.ChannelDelete, ({ data }) => {forgetChannel(data.id);forgetTranscriptView(data.id);});

client.on(GatewayDispatchEvents.VoiceStateUpdate, ({ data }) => rememberStatVoice(data));
client.on(GatewayDispatchEvents.Resumed, () => resumePresence());
client.on(GatewayDispatchEvents.InteractionCreate, ({ data }) => {
  if (shuttingDown) return;
  if(data.guild_id!==config.guildId){if(!data.guild_id&&data.data?.custom_id?.startsWith('giveaway:claim:'))track(handleGiveaway(rest,data));return;}
  track((async () => {
    if(await handleMemberStats(rest,data)||await handleCommunity(rest,data))return;
    if(!await handleGlobalSetup(rest,data)&&!await handleRules(rest,data)&&!await handlePresence(rest,data)&&!await handleReleaseUpdates(rest,data)&&!await handleRobloxUpdates(rest,data)&&!await handleGiveaway(rest,data)&&!await handleStatChannel(rest,data)&&!await handleAccount(rest,data)&&!await handleVerification(rest,data)&&!await handleAdmin(rest,data)&&!await handleTranscriptView(rest,data))await onInteraction(data);
  })());
});
client.on(GatewayDispatchEvents.MessageCreate, ({ data }) => {
  if (data.guild_id !== config.guildId) return;
  if (!shuttingDown) track(onMessage(data));
});

// Optional health check for hosts that want an open port (Northflank: set PORT and a health check on /).
if (config.port) {
  const login=createDiscordLogin({pool:process.env.DISCORD_LOGIN_ENABLED==='true'?postgresPool():undefined,origin:process.env.WEBSITE_ORIGIN,appId:config.appId});
  createServer(async (req, res) => {
    if(req.url.startsWith('/auth/')){
      try{if(ready&&!shuttingDown&&await login(req,res))return;}
      catch{res.statusCode=503;res.end();return;}
      res.statusCode=404;res.end();return;
    }
    const statuses = await gateway.fetchStatus().catch(() => new Map());
    const healthy = ready && !shuttingDown && [...statuses.values()].some(status => status === WebSocketShardStatus.Ready);
    res.writeHead(healthy ? 200 : 503, { "Content-Type": "text/plain" });
    res.end(healthy ? "ok" : "starting");
  }).listen(config.port, () => console.log(`Health check on :${config.port}`));
}

process.on('unhandledRejection', e => {safeLog('[unhandled]', e); shutdown(1);});
async function shutdown(code = 0) {
  clearInterval(ownerTimer);
  if (shuttingDown) return; shuttingDown = true; ready = false; stopVerification();stopTranscriptViews();stopKnowledge();clearInterval(retentionTimer); const answers = stopTickets(); const stats = Promise.allSettled([stopPlanSync(),stopStatChannels(),stopGiveaways(),stopPresence(),stopReleaseUpdates(),stopRobloxUpdates(),stopRules(),stopGlobalSetup(),stopAudit()]);
  // Let in-flight bounded requests finish before releasing the single-writer lease.
  setTimeout(() => process.exit(code), 28000).unref();
  await gateway.destroy().catch(() => {});
  await Promise.race([Promise.allSettled([...operations, answers, stats]), new Promise(resolve => setTimeout(resolve, 20000))]);
  await store.close(); process.exit(code);
}
process.on('SIGTERM', () => shutdown());
process.on('SIGINT', () => shutdown());
await gateway.connect();
