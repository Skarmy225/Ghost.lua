import {readBounded} from './security.js';
const origin='https://osavauxqnqfecpxahwgp.supabase.co';
// Only encrypted envelopes leave the process. The encryption key stays in the host secret store.
export function stateBackend(key,scope,fetcher=fetch){
 let revision=0;
 async function request(path,body){
  const response=await fetcher(origin+'/rest/v1/'+path,{method:body?'POST':'GET',redirect:'error',headers:{apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw new Error('Durable state unavailable or revision conflict');
  return JSON.parse((await readBounded(response,17*1024*1024)).toString('utf8'));
 }
 return {
  async load(){const rows=await request('lithium_bot_state?scope=eq.'+encodeURIComponent(scope)+'&select=revision,envelope&limit=1');if(!Array.isArray(rows)||rows.length>1)throw new Error('Invalid durable state');if(!rows.length)return null;revision=Number(rows[0].revision);if(!Number.isSafeInteger(revision)||revision<1)throw new Error('Invalid durable revision');return rows[0].envelope;},
  async save(envelope){const next=await request('rpc/save_lithium_bot_state',{p_scope:scope,p_revision:revision,p_envelope:envelope});if(!Number.isSafeInteger(next)||next!==revision+1)throw new Error('Invalid durable state acknowledgement');revision=next;}
 };
}
