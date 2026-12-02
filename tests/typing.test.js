import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {startTyping,stopChannelTyping,stopAllTyping} from '../src/typing.js';
test('typing begins immediately and stops renewing on completion or handoff',async()=>{
 let calls=0,current=true;const rest={post:async route=>{assert.equal(route,'/channels/123/typing');calls++;}};
 const stop=startTyping(rest,'123',()=>current,{interval:10});assert.equal(calls,1);await wait(26);assert.ok(calls>=2);current=false;await wait(20);const stopped=calls;await wait(20);assert.equal(calls,stopped);stop();
 const done=startTyping(rest,'123',()=>true,{interval:10});assert.equal(calls,stopped+1);done();await wait(20);assert.equal(calls,stopped+1);
});
test('no typing for invalidated work and typing transport errors do not fail a reply',async()=>{let calls=0;const rest={post:async()=>{calls++;throw new Error('unavailable');}};const stop=startTyping(rest,'123',()=>false,{interval:10});await wait(15);assert.equal(calls,0);stop();const stop2=startTyping(rest,'123',()=>true,{interval:10});await wait(15);stop2();assert.ok(calls>=1);});
test('handoff immediately aborts queued typing before slow staff notification can extend it',async()=>{
 let signal,delivered=0;const rest={post:async(route,options)=>{signal=options.signal;await wait(25);if(!signal.aborted)delivered++;}};
 const cleanup=startTyping(rest,'handoff',()=>true,{interval:10});assert.equal(signal.aborted,false);stopChannelTyping('handoff');assert.equal(signal.aborted,true);await wait(40);assert.equal(delivered,0);cleanup();
});
test('replaced runs and shutdown abort their own requests without stopping a newer run',()=>{
 const signals=[];const rest={post:async(route,options)=>{signals.push(options.signal);}};const old=startTyping(rest,'same');const current=startTyping(rest,'same');assert.equal(signals[0].aborted,true);old();assert.equal(signals[1].aborted,false);stopAllTyping();assert.equal(signals[1].aborted,true);current();
});
