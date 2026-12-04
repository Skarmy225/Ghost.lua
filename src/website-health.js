import {readBounded} from './security.js';
const endpoint = 'https://osavauxqnqfecpxahwgp.supabase.co/functions/v1/site-status';
const statuses = new Map([
 ['operational',{color:'green',label:'Operational'}],
 ['degraded',{color:'yellow',label:'Limited service'}],
 ['unavailable',{color:'red',label:'Unavailable'}]
]);
const slots = /(?<!\p{N})(?:01|[01])(?!\p{N})/gu;
export function validateHealthTemplate(value) {
 if(typeof value!=='string'||value.length>85||/[\p{Cc}]/u.test(value))return null;
 const template=value.trim();
 return [...(template.match(slots)??[]).join('')].sort().join('')==='01'?template:null;
}
export function isHealthEmoji(value) {
 if(typeof value!=='string'||value.length>64)return false;
 return /^(?:\p{RGI_Emoji})$/v.test(value);
}
export const healthEmojiDefaults = Object.freeze({green:'\u{1f7e2}',yellow:'\u{1f7e1}',red:'\u{1f534}'});
const shortcodes = new Map([[':green_circle:',healthEmojiDefaults.green],[':yellow_circle:',healthEmojiDefaults.yellow],[':red_circle:',healthEmojiDefaults.red],[':green_square:','\u{1f7e9}'],[':yellow_square:','\u{1f7e8}'],[':red_square:','\u{1f7e5}']]);
export function normalizeHealthEmoji(value,color) {
 const raw=typeof value==='string'?value.trim():'';
 if(!raw)return healthEmojiDefaults[color]??null;
 const emoji=shortcodes.get(raw.toLowerCase())??raw;
 if(isHealthEmoji(emoji))return emoji;
 const normalized=emoji.replace(/\uFE0E/gu,'\uFE0F');
 return isHealthEmoji(normalized)?normalized:null;
}
export function decodeHealth(body) {
 if(body?.scope!=='website-services'||!statuses.has(body.availability))throw new Error('Website service status is not available.');
 return statuses.get(body.availability);
}
export async function fetchHealth(fetcher=fetch) {
 const response=await fetcher(endpoint,{redirect:'error',signal:AbortSignal.timeout(6000),headers:{accept:'application/json'}});
 if(!response.ok)throw new Error('Website service status request failed.');
 const body=JSON.parse((await readBounded(response,8000)).toString('utf8'));
 const availability={working:'operational',updating:'degraded',down:'unavailable'}[body?.state];
 return decodeHealth({scope:'website-services',availability});
}
export function renderHealthChannel(entry,status) {
 const name=entry.template.replace(slots,slot=>[...slot].map(digit=>digit==='0'?entry.healthEmojis[status.color]:status.label).join(''));
 let out='';
 for(const {segment} of new Intl.Segmenter().segment(name)){if(out.length+segment.length>100)break;out+=segment;}
 return out.trimEnd();
}
