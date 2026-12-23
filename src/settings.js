import {postgresEnabled,postgresState} from './postgres-store.js';
import { config } from './config.js';
import {stateBackend} from './state-backend.js';
import {websiteEnabled,websiteState} from './website-backend.js';
import { EncryptedStore } from './store.js';
import { initializeProfiles } from './ai-profiles.js';
import { API_BASES, boundedInt, httpsOrigin, snowflake } from './security.js';
import {reserveSupportReply} from './support-storage.js';
import {stageAudit,unstageAudit} from './audit-log.js';
import {migrateGlobalSetup} from './global-core.js';

const scope=`${config.appId}:${config.guildId}`;
const backend=websiteEnabled()?websiteState():postgresEnabled()?postgresState(scope):process.env.DURABLE_STATE==='true'?stateBackend(config.supabaseServiceKey,scope):null;
export const store = new EncryptedStore(config.dataDir, process.env.CONFIG_MASTER_KEY, scope, backend);
export const isOwner = (id) => config.ownerIds.includes(id);
const rules = {
  adminChannel: v => {if(!snowflake(v))throw new Error('Invalid admin channel');return v;},
  ticketMaxOpen: v => boundedInt(v,1,500,'Maximum open tickets'),
  ticketCooldownSeconds: v => boundedInt(v,10,3600,'New-ticket cooldown (seconds)'),
  ticketUserMaxOpen: v => boundedInt(v,1,3,'Open tickets per user'),
  aiUserDailyLimit: v => boundedInt(v,1,30,'Daily replies per user'),
  staffRole: v => { if (!snowflake(v)) throw new Error('Invalid role ID'); return v; },
  ticketCategory: v => { if (!snowflake(v)) throw new Error('Invalid category ID'); return v; },
  logChannel: v => { if (!snowflake(v)) throw new Error('Invalid log channel ID'); return v; },
  staffAlertChannel: v => { if (!snowflake(v)) throw new Error('Invalid staff alert channel ID'); return v; },
  aiProvider: v => { if (!API_BASES[v]) throw new Error('Unsupported provider'); return v; },
  aiModel: v => { if (!/^[a-zA-Z0-9_./:-]{1,150}$/.test(v)) throw new Error('Invalid model name'); return v; },
  aiKey: v => { if (v.length > 500 || /\s/.test(v)) throw new Error('Invalid key'); return v; },
  aiEnabled: v => { if (!['true', 'false'].includes(v)) throw new Error('Use true or false'); return v === 'true'; },
  aiVision: v => { if (!['true', 'false'].includes(v)) throw new Error('Use true or false'); return v === 'true'; },
  aiMaxReplies: v => boundedInt(v, 1, 20, 'AI replies per ticket'),
  aiDailyLimit: v => boundedInt(v, 1, 1000, 'AI daily calls'),
  aiCooldownMs: v => boundedInt(v, 4000, 60000, 'AI cooldown in milliseconds'),
  supportNotes: v => { if (v.length > 3500) throw new Error('Notes too long'); return v; },
  siteUrl: v => v ? httpsOrigin(v) : '',
  brandColor: v => boundedInt(v, 0, 16777215, 'Brand color (decimal RGB)'),
  supabaseUrl: v => v ? httpsOrigin(v, 'supabase') : '',
  supabaseKey: v => {
    if (!v) return '';
    if (v.length > 2000 || /\s/.test(v)) throw new Error('Invalid key');
    let role; try {role = JSON.parse(Buffer.from(v.split('.')[1], 'base64url')).role;} catch {}
    if (role !== 'lithium_support_reader') throw new Error('Use a scoped lithium_support_reader JWT, never a service-role key');
    return v;
  },
};
export const settingNames = Object.keys(rules);
export const secretNames = new Set(['aiKey', 'supabaseKey']);
export function validateSetting(name, value) {
  if (!Object.hasOwn(rules, name)) throw new Error('This setting cannot be changed in Discord');
  return rules[name](String(value).trim());
}
export async function initSettings() {
  config.aiMaxReplies=Math.min(20,config.aiMaxReplies);config.aiCooldownMs=Math.max(4000,config.aiCooldownMs);
  for (const name of settingNames) if (config[name] !== undefined && config[name] !== '') validateSetting(name, String(config[name]));
  await store.init();
  for (const [name, value] of Object.entries(store.data.settings)) {
    const migrated=name==='aiMaxReplies'?Math.min(20,Number(value)):name==='aiCooldownMs'?Math.max(4000,Number(value)):value;
    config[name] = validateSetting(name, String(migrated));store.data.settings[name]=config[name];
  }
  config.aiBase = API_BASES[config.aiProvider];
  const sharedWasMissing=!store.data.globalSetup;
  const previousShared={verificationRole:store.data.verification?.role??null,statRole:store.data.statChannelViewer??null,verificationLogs:store.data.verificationLogChannel??null,transcripts:config.logChannel||null};
  migrateGlobalSetup(store);
  if(sharedWasMissing)stageAudit(store,{category:'admin',action:'global.migrated',actor:config.appId,before:previousShared,after:store.data.globalSetup,detail:{existing_channel_permissions_changed:false}});
  initializeProfiles();
  await store.save();
}
export async function updateSetting(actor, name, value) {
  if (!isOwner(actor)) throw new Error('Owner only');
  const parsed = validateSetting(name, value);
  const audit = { at: new Date().toISOString(), actor, setting: name }; // never the value
  const savedSettings = {...store.data.settings};
  const auditId=stageAudit(store,{category:'admin',action:'setting.changed',actor,resource:name,before:{[name]:savedSettings[name]??config[name]??null},after:{[name]:parsed}});
  store.data.settings[name] = parsed;
  // Never send a previously saved credential to a newly selected API origin.
  if (name === 'aiProvider' && parsed !== config.aiProvider) {store.data.settings.aiKey='';store.data.settings.aiEnabled=false;}
  if (name === 'supabaseUrl' && parsed !== config.supabaseUrl) store.data.settings.supabaseKey='';
  store.data.audit.push(audit); store.data.audit = store.data.audit.slice(-100);
  try { await store.save(); } catch (e) { store.data.settings=savedSettings;unstageAudit(store,auditId); throw e; }
  if (name === 'aiProvider' && parsed !== config.aiProvider) {config.aiKey='';config.aiEnabled=false;}
  if (name === 'supabaseUrl' && parsed !== config.supabaseUrl) config.supabaseKey='';
  config.revision = (config.revision || 0) + 1;
  config[name] = parsed; config.aiBase = API_BASES[config.aiProvider];
}
export async function reserveAiCall(ticket) {
  const date = new Date().toISOString().slice(0, 10);
  const used = store.data.usage[date] || 0;
  store.data.userUsage??={};
  const userUsed=store.data.userUsage[date]?.[ticket.owner]||0;
  if ((ticket.aiCalls || 0) >= Math.min(20,config.aiMaxReplies) || used >= config.aiDailyLimit || userUsed>=config.aiUserDailyLimit) return false;
  store.data.userUsage={[date]:{...store.data.userUsage[date],[ticket.owner]:userUsed+1}};
  ticket.aiCalls = (ticket.aiCalls || 0) + 1; store.data.usage = { [date]: used + 1 };
  if(ticket.owner&&ticket.ticketId){const reservation=await reserveSupportReply(ticket.owner,ticket.ticketId,config.aiUserDailyLimit);if(reservation.available&&!reservation.allowed){await store.save();return false;}}
  await store.save(); return true; // attempts count, including failed provider calls
}
