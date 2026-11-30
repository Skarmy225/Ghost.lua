import { randomBytes } from 'node:crypto';
import { Routes } from '@discordjs/core';
import { config } from './config.js';
import { store, secretNames, isOwner, updateSetting, validateSetting } from './settings.js';
import { safeLog } from './security.js';
import { readFile } from 'node:fs/promises';
import { handleAiAdmin } from './ai-admin.js';
import { recoverTicket } from './tickets.js';

const visibleSettings = ['staffRole','ticketCategory','logChannel','supportNotes','siteUrl','brandColor'];
const labels = {staffRole:'Staff role',ticketCategory:'Ticket category',logChannel:'Ticket logs',supportNotes:'Support notes',siteUrl:'Dashboard link',brandColor:'Brand colour'};
export const adminCommand = {
  name: 'support-admin', description: 'Owner management (private replies)', type: 1,
  default_member_permissions: '0', contexts: [0],
  options: [
    {type:1,name:'ai',description:'Manage named DeepSeek keys',options:[{type:3,name:'action',description:'Choose an action',required:true,choices:[{name:'View',value:'view'},{name:'Delete',value:'delete'},{name:'Add',value:'add'}]}]},
    {type:1,name:'ai-edit',description:'Edit a saved AI key by name',options:[{type:3,name:'name',description:'Saved key name',required:true,min_length:1,max_length:40}]},
    { type: 1, name: 'status', description: 'Show support setup and active AI name' },
    { type: 1, name: 'set', description: 'Change a setting through a private form', options: [
      { type: 3, name: 'setting', description: 'Setting to change', required: true, choices: visibleSettings.map(name => ({name:labels[name], value: name})) },
    ] },
    { type: 1, name: 'audit', description: 'Show recent management actions without values' },
    { type: 1, name: 'backup', description: 'Download encrypted settings and ticket state (master key stays on host)' },
    { type: 1, name: 'recover', description: 'Recover a registered ticket in this channel after interrupted setup/closure' },
  ],
};
const forms = new Map();
export async function handleAdmin(rest, i) {
  if (await handleAiAdmin(rest,i)) return true;
  const isCommand = i.type === 2 && i.data?.name === 'support-admin';
  const isForm = i.type === 5 && i.data?.custom_id?.startsWith('admin:');
  if (!isCommand && !isForm) return false;
  const actor = i.member?.user?.id;
  const respond = (content) => rest.post(Routes.interactionCallback(i.id, i.token), { body: { type: 4, data: { content, flags: 64, allowed_mentions: { parse: [] } } } });
  if (i.guild_id !== config.guildId || !isOwner(actor)) { await respond('Only the configured owner can manage this bot.'); return true; }
  if (isCommand) {
    const option = i.data.options?.[0];
    if (option?.name === 'status') {
      await respond([
        `AI: ${config.activeAiName || 'none saved'}`,
        `Staff role: ${config.staffRole || 'missing'}; category: ${config.ticketCategory || 'missing'}; transcript channel: ${config.logChannel || 'missing'}`,
        `Open tickets: ${Object.keys(store.data.tickets).length}`,

      ].join('\n'));
    } else if (option?.name === 'backup') {
      await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});
      await store.save();
      const data = await readFile(store.path);
      await rest.post(Routes.webhook(config.appId,i.token),{body:{content:'Encrypted backup. Keep your host master key separately; it is needed for recovery.',flags:64,allowed_mentions:{parse:[]},attachments:[{id:0,filename:'lithium-state.enc.json'}]},files:[{name:'lithium-state.enc.json',data}]});
      await rest.delete(Routes.webhookMessage(config.appId,i.token));
    } else if (option?.name === 'recover') {
      await rest.post(Routes.interactionCallback(i.id,i.token),{body:{type:5,data:{flags:64}}});
      let content;
      try {await recoverTicket(i.channel?.id ?? i.channel_id);content='Ticket restored to staff-only mode, with control buttons.';}
      catch(e){safeLog('[ticket-recover]',e);content='Recovery failed. Use this command inside a ticket created by this installation.';}
      await rest.patch(Routes.webhookMessage(config.appId,i.token),{body:{content,allowed_mentions:{parse:[]}}});
    } else if (option?.name === 'audit') {
      await respond(store.data.audit.slice(-15).map(x => `${x.at} | ${x.actor} | ${x.setting}`).join('\n') || 'No setting changes.');
    } else if (option?.name === 'set') {
      const name = option.options?.find(x => x.name === 'setting')?.value;
      if (!visibleSettings.includes(name)) { await respond('Unknown setting.'); return true; }
      for (const [key, value] of forms) if (value.expires < Date.now() || value.actor === actor) forms.delete(key);
      const nonce = randomBytes(16).toString('hex');
      forms.set(nonce, {actor, guild: i.guild_id, channel: i.channel?.id ?? i.channel_id, name, expires: Date.now()+300000});
      const secret = secretNames.has(name);
      await rest.post(Routes.interactionCallback(i.id, i.token), { body: {type: 9, data: {
        custom_id: `admin:${nonce}`, title: labels[name] || name,
        components: [{type: 18, label: secret ? 'New key (blank removes saved key)' : (labels[name] || name),
          description: secret ? 'Discord processes this form. Keys are never echoed. Use only your own provider keys.' : 'Saved immediately. Role/category changes apply to newly opened tickets.',
          component: {type: 4, custom_id: 'value', style: name === 'supportNotes' ? 2 : 1, required: false,
            max_length: name === 'supportNotes' ? 3500 : secret ? 2000 : 200,
            ...(secret ? {} : {value: String(config[name] ?? '')})},
        }],
      } } });
    } else await respond('Choose status, set or audit.');
    return true;
  }
  const nonce = i.data.custom_id.slice(6), form = forms.get(nonce); forms.delete(nonce);
  if (!form || form.actor !== actor || form.guild !== i.guild_id || form.channel !== (i.channel?.id ?? i.channel_id) || form.expires < Date.now()) {
    await respond('This form expired. Open a new one.'); return true;
  }
  await rest.post(Routes.interactionCallback(i.id, i.token), {body: {type: 5, data: {flags: 64}}});
  let message;
  try {
    const value = i.data.components?.[0]?.component?.value ?? i.data.components?.[0]?.components?.[0]?.value ?? '';
    validateSetting(form.name, value);
    if (form.name === 'staffRole') {
      const roles = await rest.get(Routes.guildRoles(config.guildId));
      if (value === config.guildId || !roles.some(r => r.id === value && !r.managed)) throw new Error('Invalid staff role');
    }
    if (['ticketCategory', 'logChannel'].includes(form.name)) {
      const channel = await rest.get(Routes.channel(value));
      if (channel.guild_id !== config.guildId || channel.type !== (form.name === 'ticketCategory' ? 4 : 0)) throw new Error('Invalid channel');
      if (form.name === 'logChannel' && !channel.permission_overwrites?.some(p => p.id === config.guildId && (BigInt(p.deny) & 1024n))) throw new Error('Log channel must deny View Channel to everyone');
    }
    await updateSetting(actor, form.name, value);
    message = 'Setting saved. Keys and values are not echoed. Existing ticket permissions stay as created; review them before changing staff roles.';
  } catch (e) { safeLog('[admin-save]', e); message = 'Setting was not saved. Check its format, channel type/privacy, and the bot permissions. No values were logged.'; }
  await rest.patch(Routes.webhookMessage(config.appId, i.token), {body: {content: message, allowed_mentions: {parse: []}}});
  return true;
}
