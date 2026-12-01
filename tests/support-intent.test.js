import test from 'node:test';
import assert from 'node:assert/strict';
import {recordSupportIntent} from '../src/support-intent.js';
test('three distinct unrelated turns are needed; a support turn resets the count and retries never add strikes',()=>{
 const t={};assert.equal(recordSupportIntent(t,'1','off_topic').handoff,false);
 assert.equal(recordSupportIntent(t,'1','off_topic').count,1);
 assert.equal(recordSupportIntent(t,'2','off_topic').handoff,false);
 assert.equal(recordSupportIntent(t,'3','support').count,0);
 assert.equal(recordSupportIntent(t,'4','off_topic').handoff,false);
 assert.equal(recordSupportIntent(t,'5','off_topic').handoff,false);
 assert.equal(recordSupportIntent(t,'6','off_topic').handoff,true);
});
test('an explicit admission of not seeking support can hand off; relevant repetition cannot',()=>{
 const t={};for(let n=0;n<20;n++)assert.equal(recordSupportIntent(t,String(n),'support').handoff,false);
 assert.equal(recordSupportIntent(t,'admission','explicit_no_support').handoff,true);
});
