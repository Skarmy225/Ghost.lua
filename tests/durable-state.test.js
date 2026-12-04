import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {EncryptedStore} from '../src/store.js';
import {stateBackend} from '../src/state-backend.js';
test('fresh container restores encrypted settings and remote outage never falls back to empty state',async()=>{
 const a=await mkdtemp(join(tmpdir(),'state-a-')),b=await mkdtemp(join(tmpdir(),'state-b-')),key=randomBytes(32).toString('base64');let record=null;
 const backend={load:async()=>record,save:async value=>{record=structuredClone(value);}};
 const first=new EncryptedStore(a,key,'scope',backend);await first.init();first.data.settings={apiKey:'private-fixture'};await first.save();await first.close();assert.ok(!JSON.stringify(record).includes('private-fixture'));
 const second=new EncryptedStore(b,key,'scope',backend);await second.init();assert.equal(second.data.settings.apiKey,'private-fixture');await second.close();
 const failed=new EncryptedStore(a,key,'scope',{load:async()=>{throw Error('offline');},save:async()=>{throw Error('must not save');}});await assert.rejects(failed.init());await rm(a,{recursive:true,force:true});await rm(b,{recursive:true,force:true});
});
test('durable storage pins origin and rejects stale revision acknowledgement',async()=>{
 let request;const backend=stateBackend('fixture','scope',async(url,init)=>{request={url,init};return Response.json(init.method==='GET'?[]:9);});await backend.load();await assert.rejects(backend.save({version:1}));assert.ok(request.url.startsWith('https://osavauxqnqfecpxahwgp.supabase.co/rest/v1/'));assert.equal(request.init.redirect,'error');
});
