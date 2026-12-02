import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {startTyping} from '../src/typing.js';
test('typing begins immediately and stops renewing on completion or handoff',async()=>{
 let calls=0,current=true;const rest={post:async route=>{assert.equal(route,'/channels/123/typing');calls++;}};
 const stop=startTyping(rest,'123',()=>current,{interval:10});assert.equal(calls,1);await wait(26);assert.ok(calls>=2);current=false;await wait(20);const stopped=calls;await wait(20);assert.equal(calls,stopped);stop();
 const done=startTyping(rest,'123',()=>true,{interval:10});assert.equal(calls,stopped+1);done();await wait(20);assert.equal(calls,stopped+1);
});
test('no typing for invalidated work and typing transport errors do not fail a reply',async()=>{let calls=0;const rest={post:async()=>{calls++;throw new Error('unavailable');}};const stop=startTyping(rest,'123',()=>false,{interval:10});await wait(15);assert.equal(calls,0);stop();const stop2=startTyping(rest,'123',()=>true,{interval:10});await wait(15);stop2();assert.ok(calls>=1);});
