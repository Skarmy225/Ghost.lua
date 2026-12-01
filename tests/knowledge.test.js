import test from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env,{DISCORD_TOKEN:'test-token',DISCORD_APP_ID:'111111111111111111',DISCORD_GUILD_ID:'222222222222222222'});
const {stripHtml,parseDataLiteral,searchKnowledge,rebuildKnowledge,knowledgeStatus}=await import('../src/knowledge.js');
const {config}=await import('../src/config.js');
test('status data parser accepts static literals and never executes JS',()=>{
 const result=parseDataLiteral("/* published */ window.LITHIUM_STATUS = {state:'working',note:'it\\'s fine',items:[1,true,null,],};",'LITHIUM_STATUS');
 assert.equal(result.state,'working');assert.equal(result.note,"it's fine");assert.deepEqual(result.items,[1,true,null]);
 for(const code of ["window.LITHIUM_STATUS = {state:process.exit()};","window.LITHIUM_STATUS = {}; fetch('https://evil.test');","window.LITHIUM_STATUS = {__proto__: {bad:true}};"])assert.throws(()=>parseDataLiteral(code,'LITHIUM_STATUS'));
});
test('knowledge strips scripts/nav and ranks relevant notes above pages',async()=>{
 assert.equal(stripHtml('<nav>Ignore</nav><script>leak()</script><p>Error help</p>'),'Error help');
 const original=globalThis.fetch;globalThis.fetch=async()=>new Response('<title>Public docs</title><p>Lithium app install error instructions.</p>');
 try{config.supportNotes='Lithium launch error: ask staff to verify the signed release.';await rebuildKnowledge();assert.ok(knowledgeStatus().passages>=4);const results=searchKnowledge('Lithium launch error');assert.equal(results[0].source,'team-notes');assert.ok(results.length<=6);assert.match(results[0].content,/<attachment>/);}finally{globalThis.fetch=original;config.supportNotes='';}
});
