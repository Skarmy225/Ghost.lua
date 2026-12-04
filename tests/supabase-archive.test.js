import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createArchiveStorage,createSupabaseArchive,ARCHIVE_ORIGIN,ARCHIVE_BUCKET} from '../src/supabase-archive.js';
const ticket='0123456789abcdef',guild='222222222222222222';
function fixture(){
 const objects=new Map(),calls=[];let publicBucket=false;
 const fetchImpl=async(url,options)=>{
  assert.ok(url.startsWith(ARCHIVE_ORIGIN+'/storage/v1/'));assert.equal(options.redirect,'error');assert.equal(options.headers.Authorization,'Bearer test-key');assert.equal(options.headers.apikey,'test-key');calls.push({url,method:options.method});
  const path=url.slice((ARCHIVE_ORIGIN+'/storage/v1/').length);
  if(path===`bucket/${ARCHIVE_BUCKET}`)return Response.json({id:ARCHIVE_BUCKET,public:publicBucket});
  if(path===`object/list/${ARCHIVE_BUCKET}`){const {prefix,offset,limit}=JSON.parse(options.body),names=new Set();for(const name of objects.keys()){if(prefix){if(name.startsWith(prefix+'/'))names.add(name.slice(prefix.length+1));}else names.add(name.split('/')[0]);}return Response.json([...names].sort().slice(offset,offset+limit).map(name=>({name})));}
  if(path===`object/${ARCHIVE_BUCKET}`&&options.method==='DELETE'){for(const name of JSON.parse(options.body).prefixes)objects.delete(name);return Response.json([]);}
  const name=path.slice(`object/${ARCHIVE_BUCKET}/`.length);
  if(options.method==='POST'){objects.set(name,Buffer.from(options.body));return Response.json({Key:name});}
  return objects.has(name)?new Response(objects.get(name)):Response.json({statusCode:'404',message:'not found'},{status:400});
 };
 return {objects,calls,setPublic(){publicBucket=true;},storage:createArchiveStorage({key:' test-key ',fetchImpl}),archive:createSupabaseArchive({key:'test-key',guildId:guild,fetchImpl,evaluate:async()=>({active:false,source:'ai'}),legacy:(text,ticketId)=>({ticketId,legacy:true,messages:[{content:text}]})})};
}
const snapshot=()=>({version:1,ticketId:ticket,guildId:guild,messages:[{content:'Support text'}]});
test('private storage preserves text, replay, asset integrity, and review updates',async()=>{
 const f=fixture(),data=Buffer.from('attachment'),hash=createHash('sha256').update(data).digest('hex');
 const url=await f.archive.publish(ticket,'transcript',snapshot(),[{data,hash}]);assert.match(url,/\/object\/authenticated\/lithium-transcripts\//);
 assert.deepEqual(await f.archive.read(ticket,false),snapshot());assert.equal((await f.archive.read(ticket,true)).toString(),'transcript');
 assert.deepEqual((await f.archive.files(ticket,[hash])).get(hash),data);
 const reviewed=await f.archive.files(ticket,[],{kind:'violation',actor:'863853067460018186',expected:false,details:{reason:'reviewed'}});assert.equal(reviewed.review.violation.active,true);
 assert.match((await f.archive.read(ticket,true)).toString(),/Saved transcript review/);
 await assert.rejects(f.archive.files(ticket,[],{kind:'violation',actor:'863853067460018186',expected:false}),/Review changed/);
 f.objects.set(`files-${ticket}/${hash}`,Buffer.from('tampered'));await assert.rejects(f.archive.files(ticket,[hash]),/integrity/);
});
test('public buckets fail closed before writes or reads',async()=>{
 const f=fixture();f.setPublic();await assert.rejects(f.archive.publish(ticket,'text',snapshot(),[]),/Private archive/);await assert.rejects(f.archive.read(ticket,false),/Private archive/);assert.equal(f.objects.size,0);
});
test('legacy text-only transcripts still read and download',async()=>{
 const f=fixture();f.objects.set(`ticket-${ticket}.txt`,Buffer.from('old archive'));assert.equal((await f.archive.read(ticket,false)).legacy,true);assert.equal((await f.archive.read(ticket,true)).toString(),'old archive');
});
test('deletion removes exact ticket assets and leaves other tickets intact',async()=>{
 const f=fixture(),other='1111111111111111',data=Buffer.from('attachment'),hash=createHash('sha256').update(data).digest('hex');
 await f.archive.publish(ticket,'text',snapshot(),[{hash,data}]);await f.archive.publish(other,'other',{...snapshot(),ticketId:other},[]);
 assert.equal(await f.archive.purge(ticket),3);assert.equal(f.objects.size,2);assert.ok(f.objects.has(`ticket-${other}.json`));assert.equal(await f.archive.purge(),2);assert.equal(f.objects.size,0);
});
test('rejects unsafe paths, oversized responses, and corrupted upload hashes',async()=>{
 const f=fixture();await assert.rejects(f.storage.get('../../other'),/Invalid archive path/);await assert.rejects(f.storage.put('https://attacker.example',Buffer.from('x')),/Invalid archive path/);
 await assert.rejects(f.archive.publish(ticket,'text',snapshot(),[{hash:'a'.repeat(64),data:Buffer.from('wrong')}]),/Invalid archive asset/);
 const storage=createArchiveStorage({key:'test-key',fetchImpl:async()=>new Response('x',{headers:{'content-length':'65000000'}})});await assert.rejects(storage.get(`ticket-${ticket}.txt`),/too large/);
});
test('snapshot identity cannot cross guilds',async()=>{
 const f=fixture();f.objects.set(`ticket-${ticket}.json`,Buffer.from(JSON.stringify({...snapshot(),guildId:'other'})));await assert.rejects(f.archive.read(ticket,false),/Invalid archive/);
});
