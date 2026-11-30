import {access, copyFile, mkdir} from 'node:fs/promises';
import {join} from 'node:path';
// Preserve this controlled update's encrypted snapshot without buying persistent storage.
const seed='/run/lithium/ui-seed.enc.json', destination=join(process.env.DATA_DIR || '/data','state.enc.json');
try {await access(destination);} catch(e) {
  if(e.code!=='ENOENT')throw e;
  try {await access(seed);await mkdir(process.env.DATA_DIR || '/data',{recursive:true});await copyFile(seed,destination);} catch(seedError){if(seedError.code!=='ENOENT')throw seedError;}
}
// One-time transition for this existing application. Invoked explicitly by the host command.
const base='https://discord.com/api/v10';
const headers={Authorization:`Bot ${process.env.DISCORD_TOKEN}`,'Content-Type':'application/json'};
async function request(path,method='GET',body) {
  const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  if(!response.ok) {const error=await response.json().catch(()=>({}));throw new Error(`Discord migration ${method} failed: HTTP ${response.status}, code ${Number(error.code)||0}`);}
  return response.status===204?null:response.json();
}
try {
  const me=await request('/users/@me');
  if(me.id!==process.env.DISCORD_APP_ID)throw new Error('Discord application identity mismatch');
  const app=await request('/applications/@me');
  if(!(app.flags & (1<<19)) && !(app.flags & (1<<18))) {
    await request('/applications/@me','PATCH',{flags:(app.flags & ((1<<13)|(1<<15))) | (1<<19)});
    console.log('Migration: enabled Message Content Intent');
  }
  if(me.username!=='Lithium') {await request('/users/@me','PATCH',{username:'Lithium'});console.log('Migration: renamed existing bot to Lithium');}
  const guild=process.env.DISCORD_GUILD_ID;
  const member=await request(`/guilds/${guild}/members/${me.id}`);
  if(member.nick && member.nick!=='Lithium') await request(`/guilds/${guild}/members/@me`,'PATCH',{nick:'Lithium'});
  const legacy=new Set(['script','reset','setup','burn','count','stats','support-admin','support-panel']);
  for(const scope of [`/applications/${me.id}/guilds/${guild}/commands`,`/applications/${me.id}/commands`]) {
    const commands=await request(scope);
    for(const command of commands)if(legacy.has(command.name)) {await request(`${scope}/${command.id}`,'DELETE');console.log(`Migration: removed legacy command /${command.name}`);}
  }
  console.log('Migration: Discord transition completed');
}catch(e){console.error(e.message);process.exitCode=1;}
if (!process.exitCode) await import('./index.js');
