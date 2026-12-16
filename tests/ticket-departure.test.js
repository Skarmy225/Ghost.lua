import test,{after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
const dir=await mkdtemp(join(tmpdir(),'ticket-departure-'));
Object.assign(process.env,{DISCORD_TOKEN:'test-only-not-real',DISCORD_APP_ID:'111111111111111111',DISCORD_GUILD_ID:'222222222222222222',CONFIG_MASTER_KEY:randomBytes(32).toString('base64'),DATA_DIR:dir});
const {config}=await import('../src/config.js');
const {store,initSettings}=await import('../src/settings.js');
const {signTicket}=await import('../src/security.js');
const {initTickets,setBotUser,reconcileTicketOwners,onInteraction,stopTickets}=await import('../src/tickets.js');
await initSettings();
setBotUser(config.appId);
const owner='333333333333333333',channel='444444444444444444',staff='555555555555555555';
let actions,overwrites,memberError,failArchive,forged;
beforeEach(()=>{
  actions=[];overwrites=[];memberError={status:404,code:10007};failArchive=false;forged=false;
  store.data.tickets={[channel]:{owner,headerId:'header',ticketId:'0123456789abcdef'}};
  initTickets({
    async get(route){
      if(route==='/guilds/'+config.guildId+'/members/'+owner){if(memberError)throw memberError;return {user:{id:owner}};}
      if(route.endsWith('/messages'))return [{id:'latest'}];
      const id=route.split('/')[2];
      return {guild_id:config.guildId,topic:forged?'bad':'lithium-ticket:'+owner+':'+signTicket(store.key,config.guildId,id,owner),
        permission_overwrites:[{id:config.appId,allow:'117776',deny:'0'},{id:owner,allow:'117760',deny:'0'},{id:staff,allow:'117760',deny:'0'}]};
    },
    async post(){},
    async patch(route,{body}){if(body.permission_overwrites)overwrites.push(body.permission_overwrites.map(p=>p.id));},
    async delete(route){actions.push('delete '+route);}
  },async(rest,id,user,actor)=>{actions.push('archive '+id+' '+actor);if(failArchive)throw new Error('test failure');});
});
after(async()=>{await stopTickets();await store.close();await rm(dir,{recursive:true,force:true});});

test('startup and departure race archives each signed ticket once before deletion',async()=>{
  const second='444444444444444445';
  store.data.tickets[second]={owner,headerId:'other',ticketId:'1123456789abcdef'};
  await Promise.all([reconcileTicketOwners(),reconcileTicketOwners(owner)]);
  for(const id of [channel,second])assert.deepEqual(actions.filter(x=>x.includes(id)),['archive '+id+' '+config.appId,'delete /channels/'+id]);
  assert.deepEqual(overwrites,[[config.appId,staff],[config.appId,staff]]);
  assert.deepEqual(Object.keys(store.data.tickets),[]);
});
test('present members, uncertain membership and forged topics never auto-close',async()=>{
  for(memberError of [null,{status:403},{status:404,code:10004},{status:500}])await reconcileTicketOwners();
  memberError={status:404,code:10007};forged=true;await reconcileTicketOwners(owner);
  assert.deepEqual(actions,[]);assert.deepEqual(overwrites,[]);
});
test('archive failure restores valid permissions and allows manual staff retry',async()=>{
  failArchive=true;await reconcileTicketOwners(owner);
  const t=store.data.tickets[channel];
  assert.equal(t.closing,false);assert.deepEqual(actions,['archive '+channel+' '+config.appId]);
  assert.deepEqual(overwrites,[[config.appId,staff],[config.appId,staff]]);
  failArchive=false;
  const click=custom_id=>onInteraction({type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:channel,message:{id:'header'},member:{user:{id:staff},permissions:'8'},data:{custom_id}});
  await click('support:close');await click('support:close-yes:'+t.closeConfirmation.nonce);
  assert.deepEqual(overwrites[2],[config.appId,staff]);
  assert.deepEqual(actions.slice(1),['archive '+channel+' '+staff,'delete /channels/'+channel]);
});
