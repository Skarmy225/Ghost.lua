import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {renderAsync} from '@resvg/resvg-js';

const header=readFileSync(new URL('../assets/roblox-update-owner.png',import.meta.url));
const font=fileURLToPath(new URL('../assets/fonts/Inter.ttf',import.meta.url));
const headerHeight=Math.round(1600*header.readUInt32BE(20)/header.readUInt32BE(16));
const assetHash=createHash('sha256').update(header).digest('hex').slice(0,12);
const cache=new Map(),platforms=['Windows','Mac','Android','iOS'];
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const text=(x,y,size,value,color='#F2F3F5',weight=400)=>`<text x="${x}" y="${y}" font-family="Inter" font-size="${size}" font-weight="${weight}" fill="${color}">${escape(value)}</text>`;
export function relativeRobloxDate(timestamp,now=Date.now()){
 const seconds=Math.round((timestamp*1000-now)/1000),distance=Math.abs(seconds);
 const [unit,amount]=distance>=86400?['day',86400]:distance>=3600?['hour',3600]:['minute',60];
 return new Intl.RelativeTimeFormat('en',{numeric:'auto'}).format(Math.round(seconds/amount),unit);
}
export function robloxArtDescriptor(records,feed,now=Date.now()){
 if(!['current','future'].includes(feed)||!Array.isArray(records)||!records.length||records.length>4)throw new Error('Invalid Roblox artwork data');
 const rows=records.map(r=>{
  if(r.feed!==feed||!platforms.includes(r.platform)||typeof r.version!=='string'||!/^(?:version-[a-f0-9]{16,64}|\d{1,4}(?:\.\d{1,10}){2,3})$/.test(r.version)||typeof r.build!=='string'||!/^(?:version-[a-f0-9]{16,64}|\d{1,4}(?:\.\d{1,10}){2,3})$/.test(r.build)||!Number.isSafeInteger(r.timestamp)||r.timestamp<946684800||r.timestamp>4102444800)throw new Error('Invalid Roblox artwork row');
  return {feed:r.feed,platform:r.platform,version:r.version,build:r.build,timestamp:r.timestamp,age:relativeRobloxDate(r.timestamp,now)};
 });
 if(new Set(rows.map(r=>r.platform)).size!==rows.length)throw new Error('Duplicate Roblox artwork platform');
 const key=createHash('sha256').update(JSON.stringify({version:1,assetHash,feed,rows})).digest('hex').slice(0,20);
 return {name:`roblox-${feed}-${key}.png`,feed,rows};
}
export async function renderRobloxArt(descriptor){
 const {name,feed,rows}=descriptor;
 if(cache.has(name))return cache.get(name);
 const live=feed==='current',top=live?headerHeight:420,height=top+rows.length*350+40;
 let svg=`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1600" height="${height}" viewBox="0 0 1600 ${height}"><rect width="1600" height="${height}" fill="#2A2B30"/>`;
 if(live)svg+=`<image x="0" y="0" width="1600" height="${headerHeight}" xlink:href="data:image/png;base64,${header.toString('base64')}"/>`;
 else svg+=`<rect x="64" y="80" width="8" height="235" rx="4" fill="#E9B949"/>${text(112,160,84,'Upcoming Roblox update','#F0C76A',700)}${text(112,235,44,'A new build is on the upcoming channel.','#B8BBC2')}${text(112,300,44,'It can still change before release.','#B8BBC2')}`;
 svg+=`<line x1="96" y1="${top}" x2="1504" y2="${top}" stroke="#44464E" stroke-width="2"/>`;
 rows.forEach((r,n)=>{
  const y=top+n*350;
  svg+=text(96,y+86,64,r.platform,'#F2F3F5',700);
  if(!live)svg+=text(1030,y+86,38,'Not live yet','#F0C76A');
  svg+=text(96,y+157,42,'Release','#B8BBC2')+text(1000,y+157,42,'Date','#B8BBC2');
  const size=Math.min(64,Math.floor(840/(r.version.length*0.62)));
  svg+=text(96,y+232,size,r.version)+text(1000,y+232,52,r.age);
  if(r.build.startsWith('version-'))svg+=text(96,y+298,Math.min(40,Math.floor(1400/(r.build.length*0.62))),r.build,'#B8BBC2');
  if(n<rows.length-1)svg+=`<line x1="96" y1="${y+335}" x2="1504" y2="${y+335}" stroke="#44464E" stroke-width="2"/>`;
 });
 svg+='</svg>';
 const rendered=await renderAsync(svg,{font:{fontFiles:[font],loadSystemFonts:false,defaultFontFamily:'Inter'},logLevel:'off'});
 const data=rendered.asPng();
 if(data.length>4*1024*1024)throw new Error('Roblox artwork too large');
 cache.set(name,data);while(cache.size>8)cache.delete(cache.keys().next().value);
 return data;
}
