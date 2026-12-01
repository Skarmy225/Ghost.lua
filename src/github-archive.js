import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {config} from './config.js';
export const archiveRepo='Skarmy225/Ghost.lua',archiveBranch='lithium-transcripts';
const exec=promisify(execFile);
let queue=Promise.resolve();
let archiveVersion=0;
export const transcriptArchiveVersion=()=>archiveVersion;
export function deleteAllTranscripts(){
 const task=queue.then(()=>purgeArchive());queue=task.catch(()=>{});return task;
}
async function purgeArchive(){
 const folder=await mkdtemp(join(tmpdir(),'lithium-purge-'));
 try{
  const check=await fetch(`https://api.github.com/repos/${archiveRepo}`,{headers:{'User-Agent':'Lithium-Archive'},signal:AbortSignal.timeout(15000),redirect:'error'});
  if(check.status!==404)throw new Error('Private archive repository could not be verified');
  await writeFile(join(folder,'key'),await readFile('/run/lithium/github-archive-key','utf8'),{mode:0o600});
  await writeFile(join(folder,'hosts'),await readFile(new URL('./github-known-hosts',import.meta.url)),{mode:0o600});
  const env={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_SSH_COMMAND:`ssh -i '${join(folder,'key')}' -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile='${join(folder,'hosts')}'`};
  const git=(...args)=>exec('git',['-c','core.hooksPath=/dev/null',...args],{cwd:folder,env,timeout:60000,maxBuffer:2_000_000});
  await git('init','--quiet');await git('remote','add','origin',`git@github.com:${archiveRepo}.git`);
  for(let attempt=0;attempt<3;attempt++){
   await git('fetch','--quiet','--depth=1','origin',archiveBranch);await git('checkout','--quiet','-B',archiveBranch,'FETCH_HEAD');
   const files=(await git('ls-files')).stdout.split('\n').filter(f=>/^ticket-[a-f0-9]{16}\.(txt|json)$/.test(f));
   if(!files.length){archiveVersion++;return 0;}
   for(let at=0;at<files.length;at+=100)await git('rm','--quiet','--',...files.slice(at,at+100));
   await git('-c','user.name=Lithium','-c','user.email=lithium@users.noreply.github.com','commit','--quiet','-m','Delete all ticket transcripts');
   try{await git('push','--quiet','origin',`HEAD:refs/heads/${archiveBranch}`);archiveVersion++;return files.length;}catch{if(attempt===2)throw new Error('Archive changed; retry deletion');}
  }
 }finally{await rm(folder,{recursive:true,force:true});}
}
export function publishTranscript(ticketId,content,snapshot){
  if(!/^[a-f0-9]{16}$/.test(ticketId))return Promise.reject(new Error('Invalid ticket reference'));
  const task=queue.then(()=>publish(ticketId,content,snapshot));queue=task.catch(()=>{});return task;
}
async function publish(ticketId,content,snapshot){
  const folder=await mkdtemp(join(tmpdir(),'lithium-archive-'));
  try{
    // Fail closed if this private repository is ever made public.
    const check=await fetch(`https://api.github.com/repos/${archiveRepo}`,{headers:{'User-Agent':'Lithium-Archive'},signal:AbortSignal.timeout(15000),redirect:'error'});
    if(check.status!==404)throw new Error('Private archive repository could not be verified');
    const key=await readFile('/run/lithium/github-archive-key','utf8');
    await writeFile(join(folder,'key'),key,{mode:0o600});
    await writeFile(join(folder,'hosts'),await readFile(new URL('./github-known-hosts',import.meta.url)),{mode:0o600});
    const env={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_SSH_COMMAND:`ssh -i '${join(folder,'key')}' -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile='${join(folder,'hosts')}'`};
    const git=(...args)=>exec('git',['-c','core.hooksPath=/dev/null',...args],{cwd:folder,env,timeout:60000,maxBuffer:16384});
    await git('init','--quiet');await git('remote','add','origin',`git@github.com:${archiveRepo}.git`);
    for(let attempt=0;attempt<3;attempt++){
      await git('fetch','--quiet','--depth=1','origin',archiveBranch);
      await git('checkout','--quiet','-B',archiveBranch,'FETCH_HEAD');
      await writeFile(join(folder,`ticket-${ticketId}.txt`),content,{mode:0o600});
      if(snapshot)await writeFile(join(folder,`ticket-${ticketId}.json`),JSON.stringify(snapshot),{mode:0o600});
      await git('add','--',`ticket-${ticketId}.txt`,...(snapshot?[`ticket-${ticketId}.json`]:[]));
      const diff=await git('diff','--cached','--name-only');
      if(!diff.stdout.trim())return `https://github.com/${archiveRepo}/blob/${archiveBranch}/ticket-${ticketId}.txt`;
      await git('-c','user.name=Lithium','-c','user.email=lithium@users.noreply.github.com','commit','--quiet','-m',`Archive ticket ${ticketId}`);
      try{await git('push','--quiet','origin',`HEAD:refs/heads/${archiveBranch}`);return `https://github.com/${archiveRepo}/blob/${archiveBranch}/ticket-${ticketId}.txt`;}
      catch{if(attempt===2)throw new Error('Archive push failed');}
    }
  }catch{throw new Error('GitHub archive failed; ticket retained');}
  finally{await rm(folder,{recursive:true,force:true});}
}

export function loadTranscript(ticketId){
 if(!/^[a-f0-9]{16}$/.test(ticketId))return Promise.reject(new Error('Invalid ticket reference'));
 const work=queue.then(()=>readArchive(ticketId));queue=work.catch(()=>{});return work;
}
export function loadTranscriptText(ticketId){
 if(!/^[a-f0-9]{16}$/.test(ticketId))return Promise.reject(new Error('Invalid ticket reference'));
 const work=queue.then(()=>readArchive(ticketId,true));queue=work.catch(()=>{});return work;
}
async function readArchive(ticketId,textOnly=false){
 const folder=await mkdtemp(join(tmpdir(),'lithium-read-'));
 try{
  const key=await readFile('/run/lithium/github-archive-key','utf8');await writeFile(join(folder,'key'),key,{mode:0o600});
  await writeFile(join(folder,'hosts'),await readFile(new URL('./github-known-hosts',import.meta.url)),{mode:0o600});
  const env={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_SSH_COMMAND:`ssh -i '${join(folder,'key')}' -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile='${join(folder,'hosts')}'`};
  const git=(...args)=>exec('git',['-c','core.hooksPath=/dev/null',...args],{cwd:folder,env,timeout:60000,maxBuffer:16384});
  await git('init','--quiet');await git('remote','add','origin',`git@github.com:${archiveRepo}.git`);
  await git('config','remote.origin.promisor','true');await git('config','remote.origin.partialclonefilter','blob:none');
  await git('fetch','--quiet','--depth=1','--filter=blob:none','origin',archiveBranch);
  await git('sparse-checkout','init','--no-cone');await git('sparse-checkout','set','--no-cone','--',`/ticket-${ticketId}.txt`,...(!textOnly?[`/ticket-${ticketId}.json`]:[]));
  await git('checkout','--quiet','-B',archiveBranch,'FETCH_HEAD');
  if(textOnly){const bytes=await readFile(join(folder,`ticket-${ticketId}.txt`));if(bytes.length>64_000_000)throw new Error('Archive too large');return bytes;}
  let bytes;try{bytes=await readFile(join(folder,`ticket-${ticketId}.json`));}catch(e){if(e.code!=='ENOENT')throw e;const text=await readFile(join(folder,`ticket-${ticketId}.txt`),'utf8');if(Buffer.byteLength(text)>64_000_000)throw new Error('Archive too large');return legacySnapshot(text,ticketId);}if(bytes.length>64_000_000)throw new Error('Archive too large');
  const snapshot=JSON.parse(bytes.toString('utf8'));
  if(snapshot.version!==1||snapshot.ticketId!==ticketId||!Array.isArray(snapshot.messages)||snapshot.messages.length>10000)throw new Error('Invalid archive');
  return snapshot;
 }catch{throw new Error('Replay unavailable. Older text-only archives can still be downloaded.');}
 finally{await rm(folder,{recursive:true,force:true});}
}

export function legacySnapshot(text,ticketId){
 const messages=[],pattern=/^\[([^\]\r\n]*)\] ([^\r\n]*)\r?\n/gm;let current,next;
 while((next=pattern.exec(text))){if(current)current.content=text.slice(current.start,next.index).trimEnd();current={timestamp:next[1],author:{name:next[2],avatar:null},start:pattern.lastIndex,content:''};messages.push(current);}
 if(current)current.content=text.slice(current.start).trimEnd();
 if(!messages.length)messages.push({timestamp:null,author:{name:'Legacy transcript',avatar:null},content:text});
 return {version:1,ticketId,guildId:config.guildId,legacy:true,messages:messages.map(({start,...m})=>m)};
}
