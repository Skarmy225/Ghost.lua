import {stageAudit,unstageAudit} from './audit-log.js';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { store, isOwner, validateSetting } from './settings.js';

const normalized = value => String(value).trim().toLowerCase();
function checkName(value) {
  const name = String(value).trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,39}$/.test(name)) throw new Error('Use a name of 1–40 letters, numbers, spaces, hyphens or underscores.');
  return name;
}
function checkKey(value) {
  const key=validateSetting('aiKey',value);
  if (!key.startsWith('sk-') || key.length < 16 || key.startsWith('sk-proj-') || key.startsWith('sk-svcacct-') || key.startsWith('sk-or-')) throw new Error('Enter a DeepSeek API key, not a key from another service.');
  return key;
}
export function initializeProfiles() {
  const firstUse=!Object.hasOwn(store.data,'aiProfiles');
  store.data.aiProfiles ??= {};
  store.data.ticketAiEnabled ??= true;
  // Preserve a previously configured DeepSeek credential; never forward another provider's key.
  if (firstUse && config.aiProvider === 'deepseek' && config.aiKey) {
    const id=randomUUID();store.data.aiProfiles[id]={name:'Existing DeepSeek',key:checkKey(config.aiKey)};store.data.activeAi=id;
  }
  for (const name of ['aiProvider','aiModel','aiKey','aiEnabled','aiVision']) delete store.data.settings[name];
  applyProfile();
}
function applyProfile() {
  const profile=store.data.aiProfiles?.[store.data.activeAi];
  config.aiProvider='deepseek';config.aiBase='https://api.deepseek.com';config.aiModel='deepseek-flash';
  config.ticketAiEnabled=store.data.ticketAiEnabled!==false;
  config.aiKey=profile?.key || '';config.aiEnabled=config.ticketAiEnabled&&!!profile;
  config.activeAiName=profile?.name || '';
  config.revision=(config.revision || 0)+1;
}
export function listProfiles() {
  return Object.entries(store.data.aiProfiles || {}).map(([id,p])=>({id,name:p.name,active:id===store.data.activeAi}));
}
export function profileByName(name) {
  return listProfiles().find(p=>normalized(p.name)===normalized(name));
}
let writes=Promise.resolve();
export function setTicketAi(actor,enabled){
  const work=writes.then(async()=>{
    if(!isOwner(actor))throw new Error('Owner only.');
    if(typeof enabled!=='boolean')throw new Error('Invalid AI state');
    if(enabled&&!store.data.aiProfiles?.[store.data.activeAi])throw new Error('Add and select an AI key first.');
    const before={enabled:store.data.ticketAiEnabled,audit:[...store.data.audit]};
    const auditId=stageAudit(store,{category:'admin',action:'ticket_ai.toggled',actor,before:{enabled:before.enabled??true},after:{enabled}});
    store.data.ticketAiEnabled=enabled;store.data.audit.push({at:new Date().toISOString(),actor,setting:'ticketAiEnabled'});store.data.audit=store.data.audit.slice(-100);
    try{await store.save();applyProfile();}catch(e){store.data.ticketAiEnabled=before.enabled;store.data.audit=before.audit;unstageAudit(store,auditId);throw e;}
  });
  writes=work.catch(()=>{});return work;
}
export function changeProfile(actor, operation, input={}) {
  // Keep read/validate/write/activate in one queue so simultaneous forms cannot overwrite each other.
  const work=writes.then(async()=>{
    if(!isOwner(actor))throw new Error('Owner only.');
    const before=structuredClone({profiles:store.data.aiProfiles || {},active:store.data.activeAi,audit:store.data.audit});
    let auditId;
    try {
      let id=input.id;
      if(operation==='add') {
        const name=checkName(input.name),key=checkKey(input.key);
        if(profileByName(name))throw new Error('That name already exists. Use Edit AI.');
        if(listProfiles().length>=20)throw new Error('You can save up to 20 named keys.');
        id=randomUUID();store.data.aiProfiles[id]={name,key};
        if(!store.data.activeAi)store.data.activeAi=id;
      } else {
        const profile=store.data.aiProfiles?.[id];
        if(!profile)throw new Error('That named key no longer exists.');
        if(operation==='edit') {
          const name=checkName(input.name),duplicate=profileByName(name);
          if(duplicate && duplicate.id!==id)throw new Error('That name already exists.');
          // A stale edit form cannot silently overwrite a more recent edit.
          if(input.version!==undefined && input.version!==(profile.version || 0))throw new Error('This entry changed. Open Edit AI again.');
          store.data.aiProfiles[id]={...profile,name,key:input.key?checkKey(input.key):profile.key,version:(profile.version || 0)+1};
        } else if(operation==='delete') {delete store.data.aiProfiles[id];if(store.data.activeAi===id)store.data.activeAi=null;}
        else if(operation==='activate')store.data.activeAi=id;
        else throw new Error('Unknown action.');
      }
      store.data.audit.push({at:new Date().toISOString(),actor,setting:`ai:${operation}`});store.data.audit=store.data.audit.slice(-100);
      auditId=stageAudit(store,{category:'admin',action:'ai_profile.'+operation,actor,resource:id,before:{active:before.active??null,profile_count:Object.keys(before.profiles).length},after:{active:store.data.activeAi??null,profile_count:listProfiles().length},detail:{credential_values_recorded:false}});
      await store.save();applyProfile();return id;
    }catch(e){store.data.aiProfiles=before.profiles;store.data.activeAi=before.active;store.data.audit=before.audit;if(auditId)unstageAudit(store,auditId);throw e;}
  });
  writes=work.catch(()=>{});return work;
}
