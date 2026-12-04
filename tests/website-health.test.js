import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeHealth,fetchHealth,isHealthEmoji,normalizeHealthEmoji,renderHealthChannel,validateHealthTemplate} from '../src/website-health.js';
test('uses only the separately scoped website availability source',async()=>{
 const status=await fetchHealth(async(url,opts)=>{
  assert.match(url,/\/website-health$/);
  assert.equal(opts.redirect,'error');
  return {ok:true,json:async()=>({scope:'website-services',availability:'degraded',note:'not copied'})};
 });
 assert.deepEqual(status,{color:'yellow',label:'Limited service'});
 assert.throws(()=>decodeHealth({state:'working'}));
 assert.throws(()=>decodeHealth({scope:'website-services',availability:'unknown'}));
 await assert.rejects(fetchHealth(async()=>({ok:false})));
});
test('replaces only the intended slots and does not copy notes',()=>{
 const template=validateHealthTemplate('2026 | 0 1');
 assert.equal(renderHealthChannel({template,healthEmojis:{red:'R'}},decodeHealth({scope:'website-services',availability:'unavailable',note:'ignored'})),'2026 | R Unavailable');
 for(const t of ['0','1','0 0 1','10','0\n1'])assert.equal(validateHealthTemplate(t),null);
 assert(isHealthEmoji(String.fromCodePoint(0x1f7e2)));
 assert(isHealthEmoji(String.fromCodePoint(0x1f469,0x200d,0x1f4bb)));
 assert(!isHealthEmoji(String.fromCodePoint(0x1f7e2,0x1f7e1)));
 assert(!isHealthEmoji('red'));
});

test('supports adjacent placeholders, optional emoji and basic Discord shortcodes',()=>{
 const green=String.fromCodePoint(0x1f7e2);
 assert.equal(normalizeHealthEmoji('', 'green'),green);
 assert.equal(normalizeHealthEmoji(':green_circle:', 'green'),green);
 assert.equal(normalizeHealthEmoji('bad','green'),null);
 const template=validateHealthTemplate('2026 | 01');
 assert.equal(renderHealthChannel({template,healthEmojis:{green}},decodeHealth({scope:'website-services',availability:'operational'})),'2026 | '+green+'Operational');
});
