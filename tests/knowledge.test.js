import test from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env,{DISCORD_TOKEN:'test-token',DISCORD_APP_ID:'111111111111111111',DISCORD_GUILD_ID:'222222222222222222'});
const {stripHtml,parseDataLiteral,searchKnowledge,rebuildKnowledge,knowledgeStatus}=await import('../src/knowledge.js');
const {config}=await import('../src/config.js');
const {getWebsiteCatalog,parseWebsiteCatalog,COMMERCE_FEED}=await import('../src/knowledge.js');
const pricing=price=>`<section id="pricing"><article><h3 class="plan__name">Pro</h3><div class="plan__price-row"><span class="plan__price">${price}</span><span class="plan__period">/ 30 days</span></div><ul><li>All updates</li></ul></article></section>`;
const checkout="window.LITHIUM_KOMERZA = {pro:{productId:'11111111-2222-4333-8444-555555555555'}};";
test('live catalog reads current plan cards and never infers merchant payment methods from provider support',async()=>{
 const p=parseWebsiteCatalog(pricing('$10'),checkout);assert.deepEqual(p.plans[0],{name:'Pro',price:'$10',period:'/ 30 days',features:['All updates']});assert.equal(p.direct_sales,true);assert.equal(p.payment_methods.verified,false);assert.deepEqual(p.payment_methods.methods,[]);assert.throws(()=>parseWebsiteCatalog('<p>old pricing</p>',checkout));
 let price='$10';const fetchSource=async url=>url.endsWith('support-commerce.json')?'{}':url.endsWith('komerza-config.js')?checkout:pricing(price);
 assert.equal((await getWebsiteCatalog({fetchSource})).plans[0].price,'$10');price='$12';assert.equal((await getWebsiteCatalog({fetchSource})).plans[0].price,'$12');
});
test('only fresh strictly shaped merchant payment metadata is accepted; stale and unavailable data stay unknown',async()=>{
 let meta={schema:1,updated_at:new Date().toISOString(),payment_methods:['Visa','Mastercard']};const fetchSource=async url=>url.endsWith('support-commerce.json')?JSON.stringify(meta):url.endsWith('komerza-config.js')?checkout:pricing('$10');
 assert.equal((await getWebsiteCatalog({fetchSource})).payment_methods.verified,true);meta.updated_at='2001-01-01';assert.equal((await getWebsiteCatalog({fetchSource})).payment_methods.verified,false);meta.updated_at=new Date().toISOString();meta.payment_methods=['https://evil.test'];assert.equal((await getWebsiteCatalog({fetchSource})).payment_methods.verified,false);
 assert.equal((await getWebsiteCatalog({fetchSource:async()=>{throw new Error();}})).available,false);
});
test('deployed Supabase commerce feed takes priority and stays labelled as manual, without sending credentials',async()=>{
 const original=globalThis.fetch,requests=[];
 globalThis.fetch=async(url,options)=>{requests.push({url,options});if(url===COMMERCE_FEED)return Response.json({schema:1,updated_at:new Date().toISOString(),payment_methods:['Credit/debit card','PayPal'],source:'manual'});return new Response(url.endsWith('komerza-config.js')?checkout:pricing('$10'));};
 try{const result=await getWebsiteCatalog();assert.deepEqual(result.payment_methods.methods,['Credit/debit card','PayPal']);assert.equal(result.payment_methods.source,COMMERCE_FEED);assert.match(result.payment_methods.message,/manual list/);const request=requests.find(r=>r.url===COMMERCE_FEED);assert.equal(request.options.redirect,'error');assert.equal(request.options.headers,undefined);assert.ok(!requests.some(r=>r.url.endsWith('support-commerce.json')));}finally{globalThis.fetch=original;}
});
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
