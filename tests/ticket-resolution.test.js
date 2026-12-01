import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmsResolution} from '../src/ticket-resolution.js';
test('only clear answers that no more help is needed confirm resolution',()=>{
 for(const s of ['No','No thanks','No, everything is fixed.','No, I do not need any more help','All sorted, thanks','Nothing else','You can close the ticket','No, close it'])assert.equal(confirmsResolution(s),true,s);
 for(const s of ['', 'Yes','Yes please','Thanks','Maybe','No, it still does not work','All fixed but another issue','No thanks, wait','Do not close','I need more help','No, not fixed'])assert.equal(confirmsResolution(s),false,s);
});
