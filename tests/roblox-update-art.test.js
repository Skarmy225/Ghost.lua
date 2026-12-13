import test from 'node:test';
import assert from 'node:assert/strict';
import {robloxArtDescriptor,renderRobloxArt,relativeRobloxDate} from '../src/roblox-update-art.js';
const record={feed:'current',platform:'Windows',build:'version-70bb79661b974de9',version:'0.750.0.7502041',timestamp:1796749213};
const now=record.timestamp*1000+3600000;
test('artwork inputs are bounded and cannot introduce SVG markup or external resources',()=>{
 for(const change of [{platform:'<image href="https://evil.test"/>'},{version:'<script/>'},{build:'file:///etc/passwd'},{timestamp:NaN},{feed:'past'}])assert.throws(()=>robloxArtDescriptor([{...record,...change}],'current',now));
 for(const rows of [[],Array(5).fill(record),[record,record]])assert.throws(()=>robloxArtDescriptor(rows,'current',now));
 assert.throws(()=>robloxArtDescriptor([record],'other',now));
 assert.deepEqual(Object.keys(robloxArtDescriptor([{...record,extra:'ignored'}],'current',now).rows[0]).sort(),['age','build','feed','platform','timestamp','version']);
});
test('image identity is stable for unchanged values and refreshes when the displayed relative date changes',()=>{
 assert.equal(relativeRobloxDate(record.timestamp,now),'1 hour ago');
 const first=robloxArtDescriptor([record],'current',now),same=robloxArtDescriptor([record],'current',now+1000),later=robloxArtDescriptor([record],'current',now+3600000);
 assert.equal(first.name,same.name);assert.notEqual(first.name,later.name);
 assert.match(first.name,/^roblox-current-[a-f0-9]{20}\.png$/);
});
test('bundled artwork and font render a bounded PNG and unchanged images reuse the render cache',async()=>{
 const descriptor=robloxArtDescriptor([record],'current',now),first=await renderRobloxArt(descriptor),second=await renderRobloxArt(descriptor);
 assert.equal(first,second);assert.equal(first.subarray(1,4).toString(),'PNG');assert.equal(first.readUInt32BE(16),1600);assert.equal(first.readUInt32BE(20),923);assert.ok(first.length<4194304);
});
