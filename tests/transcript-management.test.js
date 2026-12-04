import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
const dir=await mkdtemp(join(tmpdir(),'lithium-review-tests-'));
Object.assign(process.env,{DISCORD_TOKEN:'fake',DISCORD_APP_ID:'111111111111111111',DISCORD_GUILD_ID:'222222222222222222',CONFIG_MASTER_KEY:randomBytes(32).toString('base64'),DATA_DIR:dir});
const {config}=await import('../src/config.js');
const {store,initSettings}=await import('../src/settings.js');
const {handleTranscriptView,replayBodies}=await import('../src/transcript-view.js');
const {transcriptButtonId,archiveTranscript,deleteTranscriptLogs}=await import('../src/transcripts.js');
const {textsOf}=await import('../src/ui.js');
const {evaluateTranscriptReview}=await import('../src/transcript-review.js');
await initSettings();
after(async()=>{await store.close();await rm(dir,{recursive:true,force:true});});
const owner='863853067460018186',guest='333333333333333333',other='444444444444444444',view='555555555555555555',logs='666666666666666666',ref='0123456789abcdef';
config.ownerIds=[owner];config.logChannel=logs;config.staffRole='777777777777777777';
let snapshot,events,header,topic,services,rest;
function reset(){
 store.data.transcriptViews={};store.data.transcriptLogs={};events=[];
 snapshot={version:1,ticketId:ref,guildId:config.guildId,ownerId:guest,ownerName:'Customer',actorName:'Staff',messages:[{id:'100',author:{id:guest,name:'Customer'},content:'Hello'}]};
 services={deleteArchive:async id=>{events.push('archive-delete');assert.equal(id,ref);},deleteLogs:async()=>events.push('log-delete'),updateReview:async(id,kind,actor,expected,details)=>{assert.equal(id,ref);assert.equal(!!snapshot.review?.[kind]?.active,expected);snapshot.review??={};snapshot.review[kind]={active:!expected,updatedBy:actor,...details};events.push('review-save');return structuredClone(snapshot);}};
 rest={get:async route=>route.includes('/members/')?{user:{id:guest,bot:false}}:{guild_id:config.guildId,topic},
 post:async(route,o)=>{events.push({route,...o});if(route===`/guilds/${config.guildId}/channels`){topic=o.body.topic;return {id:view};}if(route===`/channels/${view}/webhooks`)return {id:'hook',token:'fake'};if(route==='/users/@me/channels')return {id:'dm'};return {id:'header'};},
 patch:async(route,o)=>{events.push({route,...o});if(route===`/channels/${view}/messages/header`)header=o.body;return {};},
 put:async(route,o)=>{events.push({route,...o});},delete:async route=>{events.push({delete:route});}};
}
const click=(action,actor=owner,extra={})=>({type:3,id:'i',token:'fake',guild_id:config.guildId,channel_id:view,message:{id:'header'},member:{user:{id:actor}},data:{custom_id:action},...extra});
async function open(){await handleTranscriptView(rest,{...click(transcriptButtonId(ref)),channel_id:logs},async()=>structuredClone(snapshot),undefined,services);}
const run=i=>handleTranscriptView(rest,i,async()=>structuredClone(snapshot),undefined,services);
test('delete confirmation is in the opening panel, actor-bound and removes archive then log then every view',async()=>{
 reset();await open();await run(click('transcript:delete'));assert.match(textsOf(header.components).join(' '),/Delete this transcript/);
 const buttons=header.components[0].components.flatMap(c=>c.components||[]),yes=buttons.find(c=>c.label==='Are you sure?').custom_id;
 await run(click(yes,other,{member:{user:{id:other},roles:[config.staffRole]}}));assert.ok(!events.includes('archive-delete'));
 await run(click('transcript:delete-cancel'));await run(click(yes));assert.ok(!events.includes('archive-delete'));
 await run(click('transcript:delete'));const fresh=header.components[0].components.flatMap(c=>c.components||[]).find(c=>c.label==='Are you sure?').custom_id;
 await run(click(fresh));assert.ok(events.indexOf('archive-delete')<events.indexOf('log-delete'));assert.ok(!store.data.transcriptViews[view]);assert.ok(events.some(e=>e.delete===`/channels/${view}`));
});
test('invites grant read/history while denying messages and management, privately notify, and block guest mutations',async()=>{
 reset();snapshot.messages=Array.from({length:30},(_,n)=>({id:String(n),author:{id:guest,name:'Customer'},content:'Message '+n}));await open();await run(click('transcript:invite'));await run(click('transcript:invite-select',owner,{data:{custom_id:'transcript:invite-select',values:[guest]}}));
 const permission=events.find(e=>e.route===`/channels/${view}/permissions/${guest}`);assert.equal(permission.body.allow,'66560');for(const bit of [2048n,16n,8192n,536870912n])assert.ok(BigInt(permission.body.deny)&bit);
 assert.ok(events.some(e=>e.route==='/channels/dm/messages'));assert.deepEqual(store.data.transcriptViews[view].guests,[guest]);
 for(const a of ['transcript:delete','transcript:violation','transcript:staff-report-toggle','transcript:invite'])await run(click(a,guest));
 assert.ok(!events.includes('archive-delete'));assert.ok(!events.includes('review-save'));
 await run(click('transcript:next',guest));assert.equal(store.data.transcriptViews[view].page,1);
 await run(click('transcript:close',guest));assert.ok(store.data.transcriptViews[view]);
});
test('staff flags save before UI updates; invited viewers can submit a bound report but cannot toggle it',async()=>{
 reset();await open();await run(click('transcript:violation'));assert.equal(snapshot.review.violation.active,true);await run(click('transcript:violation'));assert.equal(snapshot.review.violation.active,false);
 store.data.transcriptViews[view].guests=[guest];await run(click('transcript:report',guest));const form=events.filter(e=>e.body?.type===9).at(-1).body.data.custom_id;
 const submission=click(form,guest,{type:5,data:{custom_id:form,components:[{component:{custom_id:'staff',value:'StaffName'}},{component:{custom_id:'reason',value:'The staff member insulted me.'}}]}});
 await run({...submission,member:{user:{id:owner}}});assert.equal(snapshot.review.staffReport,undefined);
 await run(submission);assert.equal(snapshot.review.staffReport.active,true);assert.equal(snapshot.review.staffReport.reportedBy,guest);assert.equal(snapshot.review.staffReport.staffId,'StaffName');
 await run(click('transcript:staff-report-toggle',guest));assert.equal(snapshot.review.staffReport.active,true);
 await run(click('transcript:staff-report-toggle'));assert.equal(snapshot.review.staffReport.active,false);
});
test('attachment bytes are archived independently of links, original ticket panel stays an embed, and expiry fails safe',async()=>{
 reset();config.aiKey='';let saved,assets;
 const bytes=Buffer.from('attachment content'),hash=createHash('sha256').update(bytes).digest('hex'),oldFetch=globalThis.fetch;
 globalThis.fetch=async()=>new Response(bytes);
 const source={guild_id:config.guildId,type:0,permission_overwrites:[{id:config.guildId,allow:'0',deny:'1024'},{id:config.appId,allow:'65536',deny:'0'}]};let pages=0;
 const message={id:'123',author:{id:guest,username:'Customer'},content:'Hello',attachments:[{filename:'sample.txt',size:bytes.length,url:'https://cdn.discordapp.com/attachments/1/2/sample.txt',content_type:'text/plain'}]};
 const archiveRest={get:async route=>route.startsWith('/users/')?{username:'Person'}:route.endsWith('/messages')?(pages++?[]:[message]):source,post:async()=>({id:'log'}),patch:async()=>({})};
 try{await archiveTranscript(archiveRest,view,guest,owner,{ticketId:ref},async(id,t,s,a)=>{saved=s;assets=a;return `https://github.com/Skarmy225/Ghost.lua/blob/lithium-transcripts/ticket-${id}.txt`;});assert.equal(saved.messages[0].attachments[0].hash,hash);assert.deepEqual(assets[0].data,bytes);
 globalThis.fetch=async()=>new Response('',{status:404});pages=0;await assert.rejects(archiveTranscript(archiveRest,view,guest,owner,{ticketId:ref}),/unavailable/);
 }finally{globalThis.fetch=oldFetch;}
 assert.equal(replayBodies(saved.messages[0])[1].archiveFile.hash,hash);
 const panel=replayBodies({author:{bot:true},componentText:['## Support ticket\nOpened by Customer','Issue: Key not registering']});assert.equal(panel[0].embeds[0].title,'Support ticket');assert.match(panel[0].embeds[0].description,/Key not registering/);
});
test('delete logs matches only bot-owned records for the selected transcript across tracked channels',async()=>{
 reset();let deletes=[];store.data.transcriptLogs[ref]=[{channel:other,message:'x'}];const seen=new Set();
 await deleteTranscriptLogs({get:async route=>route.endsWith('/messages')?(seen.has(route)?[]:(seen.add(route),[{id:'yes',author:{id:config.appId},content:`ticket: ${ref} · owner: Customer`},{id:'other',author:{id:config.appId},content:'ticket: ffffffffffffffff · owner: Other'},{id:'forged',author:{id:guest},content:`ticket: ${ref} · owner: Customer`}] )):{guild_id:config.guildId,type:0,permission_overwrites:[{id:config.guildId,allow:'0',deny:'1024'}]},delete:async r=>deletes.push(r)},ref);
 assert.equal(deletes.length,2);assert.ok(deletes.every(x=>x.endsWith('/yes')));assert.equal(store.data.transcriptLogs[ref],undefined);
});
test('AI evaluation requires real customer evidence and preserves uncertainty rather than inventing a violation',async()=>{
 reset();config.aiKey='fake';const old=globalThis.fetch;let payload;
 try{globalThis.fetch=async(url,o)=>{payload=JSON.parse(o.body);return Response.json({choices:[{message:{content:JSON.stringify({violation:true,reason:'trolling',evidence:['invented']})}}]});};
 assert.equal((await evaluateTranscriptReview(snapshot)).active,false);assert.match(payload.messages[0].content,/confusion/);
 globalThis.fetch=async()=>Response.json({choices:[{message:{content:JSON.stringify({violation:true,reason:'Repeated unrelated requests',evidence:['100']})}}]});assert.equal((await evaluateTranscriptReview(snapshot)).active,true);
 globalThis.fetch=async()=>new Response('',{status:500});const failed=await evaluateTranscriptReview(snapshot);assert.equal(failed.active,false);assert.equal(failed.status,'unavailable');
 }finally{config.aiKey='';globalThis.fetch=old;}
});

test('staff and administrators cannot initiate transcript deletion',async()=>{reset();await open();for(const member of [{user:{id:other},roles:[config.staffRole]},{user:{id:other},permissions:'8'}]){await run(click('transcript:delete',other,{member}));assert.equal(store.data.transcriptViews[view].deleteConfirmation,undefined);}assert.ok(!events.includes('archive-delete'));});
