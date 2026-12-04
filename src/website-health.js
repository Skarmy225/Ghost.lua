const endpoint = 'https://osavauxqnqfecpxahwgp.supabase.co/functions/v1/website-health';
const statuses = new Map([
 ['operational',{color:'green',label:'Operational'}],
 ['degraded',{color:'yellow',label:'Limited service'}],
 ['unavailable',{color:'red',label:'Unavailable'}]
]);
const slots = /(?<!\p{N})[01](?!\p{N})/gu;
export function validateHealthTemplate(value) {
 if(typeof value!=='string'||value.length>85||/[\p{Cc}]/u.test(value))return null;
 const template=value.trim();
 return (template.match(slots)??[]).sort().join('')==='01'?template:null;
}
export function isHealthEmoji(value) {
 if(typeof value!=='string'||value.length>64)return false;
 return /^(?:\p{RGI_Emoji})$/v.test(value);
}
export function decodeHealth(body) {
 if(body?.scope!=='website-services'||!statuses.has(body.availability))throw new Error('Website service status is not available.');
 return statuses.get(body.availability);
}
export async function fetchHealth(fetcher=fetch) {
 const response=await fetcher(endpoint,{redirect:'error',signal:AbortSignal.timeout(6000),headers:{accept:'application/json'}});
 if(!response.ok)throw new Error('Website service status request failed.');
 return decodeHealth(await response.json());
}
export function renderHealthChannel(entry,status) {
 const name=entry.template.replace(slots,slot=>slot==='0'?entry.healthEmojis[status.color]:status.label);
 let out='';
 for(const {segment} of new Intl.Segmenter().segment(name)){if(out.length+segment.length>100)break;out+=segment;}
 return out.trimEnd();
}
