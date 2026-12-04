// Run on the bot host after uploading this script and src/supabase-archive.js.
// Default is read-only inventory. --apply copies and verifies; Git remains untouched.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {config} from '../src/config.js';
import {createArchiveStorage,validArchivePath} from '../src/supabase-archive.js';
const exec=promisify(execFile),apply=process.argv.includes('--apply');
const folder=await mkdtemp(join(tmpdir(),'lithium-archive-migrate-'));
try{
 const storage=createArchiveStorage({key:()=>config.supabaseServiceKey});await storage.checkPrivate();
 await writeFile(join(folder,'key'),await readFile('/run/lithium/github-archive-key'),{mode:0o600});
 await writeFile(join(folder,'hosts'),await readFile(new URL('../src/github-known-hosts',import.meta.url)),{mode:0o600});
 const env={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_SSH_COMMAND:`ssh -i '${join(folder,'key')}' -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile='${join(folder,'hosts')}'`};
 const git=(...args)=>exec('git',['-c','core.hooksPath=/dev/null',...args],{cwd:folder,env,timeout:120000,maxBuffer:65_000_000,encoding:'buffer'});
 await git('init','--quiet');await git('remote','add','origin','git@github.com:Skarmy225/Ghost.lua.git');
 await git('fetch','--quiet','--depth=1','origin','lithium-transcripts');
 const names=(await git('ls-tree','-r','--name-only','FETCH_HEAD')).stdout.toString('utf8').trim().split('\n').filter(validArchivePath).sort();
 let bytes=0,verified=0;const checksum=createHash('sha256');
 for(const name of names){const data=(await git('show',`FETCH_HEAD:${name}`)).stdout;if(data.length>64_000_000)throw new Error('Archive object exceeds safe bound');if(name.startsWith('files-')&&(data.length>8_000_000||createHash('sha256').update(data).digest('hex')!==name.split('/')[1]))throw new Error('Source asset integrity failed');
  bytes+=data.length;checksum.update(name).update('\0').update(createHash('sha256').update(data).digest());
  if(apply){await storage.put(name,data);const copy=await storage.get(name);if(!copy.equals(data))throw new Error('Migrated object integrity failed');verified++;}
 }
 console.log(JSON.stringify({mode:apply?'copied-and-verified':'inventory',objects:names.length,bytes,verified,sourceDigest:checksum.digest('hex'),gitBackupRetained:true}));
}catch{console.error('Archive migration failed; no Git data was deleted. Inspect configuration and retry.');process.exitCode=1;}
finally{const target=resolve(folder),base=resolve(tmpdir())+sep;if(!target.startsWith(base)||!target.includes('lithium-archive-migrate-'))throw new Error('Unsafe temporary path');await rm(target,{recursive:true,force:true});}
