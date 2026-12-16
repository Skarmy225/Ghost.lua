import {createHash} from 'node:crypto';
export const ARCHIVE_ORIGIN='https://osavauxqnqfecpxahwgp.supabase.co';
export const ARCHIVE_BUCKET='lithium-transcripts';
export const validArchivePath=path=>/^ticket-[a-f0-9]{16}\.(txt|json)$/.test(path)||/^files-[a-f0-9]{16}\/[a-f0-9]{64}$/.test(path);
const digest=data=>createHash('sha256').update(data).digest('hex');
const MAX=64_000_000;

// Fixed origin and strict paths prevent credentials being redirected or sent to customer URLs.
export function createArchiveStorage({key,fetchImpl=(...args)=>fetch(...args),strict=false}){
 async function request(path,{method='GET',body,limit=MAX,missing=false,headers={}}={}){
  const secret=String(typeof key==='function'?key():key||'').trim();if(!secret)throw new Error('Archive credential missing');
  const response=await fetchImpl(`${ARCHIVE_ORIGIN}/storage/v1/${path}`,{method,redirect:'error',signal:AbortSignal.timeout(15000),headers:{apikey:secret,Authorization:`Bearer ${secret}`,...headers},body});
  if(Number(response.headers.get('content-length'))>limit){await response.body?.cancel();throw new Error('Archive response too large');}
  const reader=response.body?.getReader(),chunks=[];let total=0;
  if(reader)try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>limit)throw new Error('Archive response too large');chunks.push(Buffer.from(value));}}catch(error){await reader.cancel();throw error;}
  const bytes=Buffer.concat(chunks);
  if(!response.ok){let code;try{const data=JSON.parse(bytes);code=String(data.statusCode??data.status??'');}catch{}
   if(missing&&(response.status===404||response.status===400&&code==='404'))return null;
   throw new Error(`Private archive request failed (${response.status})`);
  }
  return bytes;
 }
 const pathOf=path=>{if(!validArchivePath(path))throw new Error('Invalid archive path');return `object/${ARCHIVE_BUCKET}/${path}`;};
 return {
  async checkPrivate(){const bucket=JSON.parse(await request(`bucket/${ARCHIVE_BUCKET}`,{limit:16384}));if(bucket.id!==ARCHIVE_BUCKET||bucket.public!==false)throw new Error('Private archive bucket required');},
  async get(path,{limit=MAX,missing=false}={}){return request(pathOf(path),{limit,missing});},
  async put(path,data){if(!Buffer.isBuffer(data))data=Buffer.from(data);if(data.length>MAX)throw new Error('Archive object too large');await request(pathOf(path),{method:'POST',body:data,limit:16384,headers:{'Content-Type':'application/octet-stream','x-upsert':'true'}});},
  async list(prefix=''){
   if(prefix&&!/^files-[a-f0-9]{16}$/.test(prefix))throw new Error('Invalid archive prefix');
   const names=[];for(let offset=0;offset<100000;offset+=1000){const page=JSON.parse(await request(`object/list/${ARCHIVE_BUCKET}`,{method:'POST',body:JSON.stringify({prefix,limit:1000,offset,sortBy:{column:'name',order:'asc'}}),limit:2_000_000,headers:{'Content-Type':'application/json'}}));
    if(!Array.isArray(page)||page.length>1000)throw new Error('Invalid archive listing');
    for(const entry of page){if(typeof entry.name!=='string')throw new Error('Invalid archive listing');const path=prefix?`${prefix}/${entry.name}`:entry.name;if(validArchivePath(path))names.push(path);else if(!prefix&&/^files-[a-f0-9]{16}$/.test(entry.name))names.push(entry.name);else if(strict)throw new Error('Unexpected archive object');}
    if(page.length<1000)return names;
   }throw new Error('Archive listing exceeds safe limit');
  },
  async remove(paths){if(paths.some(path=>!validArchivePath(path)))throw new Error('Invalid archive deletion');for(let at=0;at<paths.length;at+=100)await request(`object/${ARCHIVE_BUCKET}`,{method:'DELETE',body:JSON.stringify({prefixes:paths.slice(at,at+100)}),limit:2_000_000,headers:{'Content-Type':'application/json'}});},
 };
}

export function createSupabaseArchive({key,guildId,evaluate,legacy,fetchImpl,storage=createArchiveStorage({key,fetchImpl})}){
 const validate=(snapshot,ticketId)=>{if(snapshot.version!==1||snapshot.ticketId!==ticketId||snapshot.guildId!==guildId||!Array.isArray(snapshot.messages)||snapshot.messages.length>10000)throw new Error('Invalid archive');return snapshot;};
 async function snapshotOf(ticketId){const bytes=await storage.get(`ticket-${ticketId}.json`,{missing:true});if(bytes)return validate(JSON.parse(bytes),ticketId);return legacy((await storage.get(`ticket-${ticketId}.txt`)).toString('utf8'),ticketId);}
 return {
  async publish(ticketId,content,snapshot,assets){
   await storage.checkPrivate();const text=Buffer.from(content);if(text.length>MAX)throw new Error('Archive too large');if(snapshot)validate(snapshot,ticketId);
   let total=0;for(const asset of assets){total+=asset.data?.length||0;if(!/^[a-f0-9]{64}$/.test(asset.hash)||!Buffer.isBuffer(asset.data)||asset.data.length>8_000_000||total>32_000_000||digest(asset.data)!==asset.hash)throw new Error('Invalid archive asset');}
   for(const asset of assets)await storage.put(`files-${ticketId}/${asset.hash}`,asset.data);
   if(snapshot)await storage.put(`ticket-${ticketId}.json`,Buffer.from(JSON.stringify(snapshot)));
   await storage.put(`ticket-${ticketId}.txt`,text);
   return storage.reference?.(`ticket-${ticketId}.txt`)??`${ARCHIVE_ORIGIN}/storage/v1/object/authenticated/${ARCHIVE_BUCKET}/ticket-${ticketId}.txt`;
  },
  async read(ticketId,textOnly){
   await storage.checkPrivate();if(!textOnly)return snapshotOf(ticketId);
   let bytes=await storage.get(`ticket-${ticketId}.txt`);const json=await storage.get(`ticket-${ticketId}.json`,{missing:true});
   if(json){const snapshot=validate(JSON.parse(json),ticketId);if(snapshot.review)bytes=Buffer.concat([Buffer.from('Saved transcript review (current):\n'+JSON.stringify(snapshot.review,null,2)+'\n\n'),bytes]);}
   if(bytes.length>MAX)throw new Error('Archive too large');return bytes;
  },
  async files(ticketId,hashes,edit){
   await storage.checkPrivate();const snapshot=await snapshotOf(ticketId);
   if(!edit){let total=0;const files=new Map();for(const hash of hashes){const bytes=await storage.get(`files-${ticketId}/${hash}`,{limit:8_000_000});total+=bytes.length;if(total>32_000_000||digest(bytes)!==hash)throw new Error('Archive asset integrity failed');files.set(hash,bytes);}return files;}
   snapshot.review??={};if(edit.kind==='evaluate'&&snapshot.review.violation)return snapshot;
   const old=snapshot.review[edit.kind]||{};if(edit.kind!=='evaluate'&&!!old.active!==edit.expected)throw new Error('Review changed; refresh the panel');
   const entry=edit.kind==='evaluate'?await evaluate(snapshot):{...old,active:!edit.expected,updatedBy:edit.actor,updatedAt:new Date().toISOString(),source:'staff'};
   const kind=edit.kind==='evaluate'?'violation':edit.kind;
   if(edit.details?.reason)entry.reason=String(edit.details.reason).slice(0,1000);
   if(edit.details?.staffId)entry.staffId=String(edit.details.staffId);
   if(edit.details?.reportedBy)entry.reportedBy=String(edit.details.reportedBy);
   snapshot.review[kind]=entry;snapshot.reviewHistory=[...(snapshot.reviewHistory||[]),{kind,...entry}].slice(-100);
   await storage.put(`ticket-${ticketId}.json`,Buffer.from(JSON.stringify(snapshot)));return snapshot;
  },
  async purge(ticketId){
   await storage.checkPrivate();const roots=ticketId?[`ticket-${ticketId}.txt`,`ticket-${ticketId}.json`,`files-${ticketId}`]:await storage.list();
   const paths=[];for(const path of roots){if(/^files-/.test(path))paths.push(...await storage.list(path));else paths.push(path);}
   await storage.remove(paths);return paths.length;
  }
 };
}
