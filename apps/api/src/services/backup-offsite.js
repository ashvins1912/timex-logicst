// Local, read-only encrypted archive verification for an optional off-site backup.
// This utility never contacts a provider, never uploads, and never opens a live DB.
import {createHash} from 'node:crypto';
import {createWriteStream,constants} from 'node:fs';
import {lstat,open,mkdtemp,rm} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {pathToFileURL} from 'node:url';
import {restoreEncryptedBackup} from './backup.js';
const archiveName=/^timex-\d{8}T\d{9}Z-[a-f0-9]{12}\.timexbak$/;
async function privateArchive(path){
 const file=resolve(path),dir=await lstat(dirname(file));
 if(!archiveName.test(basename(file))||!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o077)!==0)throw Error('Use an encrypted TimeX archive in a private directory.');
 const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const s=await handle.stat();if(!s.isFile()||(s.mode&0o077)!==0||s.size<=36)throw Error('Archive must be a private regular file.');return {file,handle,stat:s};}
 catch(e){await handle.close();throw e;}
}
const sameFile=(a,b)=>a.stat.dev===b.stat.dev&&a.stat.ino===b.stat.ino;
async function hashArchive(a,copy){
 const hasher=createHash('sha256');
 if(copy){
  const hashing=new Transform({transform(chunk,enc,cb){hasher.update(chunk);cb(null,chunk);}});
  await pipeline(a.handle.createReadStream({autoClose:false}),hashing,createWriteStream(copy,{flags:'wx',mode:0o600}));
 }else for await(const chunk of a.handle.createReadStream({autoClose:false}))hasher.update(chunk);
 const after=await a.handle.stat();
 if(after.size!==a.stat.size||after.mtimeMs!==a.stat.mtimeMs||after.ctimeMs!==a.stat.ctimeMs)throw Error('Archive changed while reading.');
 return hasher.digest('hex');
}
// A successfully downloaded copy must be an independent local file, not the source
// path or hard link. Copy provenance/provider location still require operator verification.
export async function verifyOffsiteArchive(source,downloaded,key){
 let a,b,work;
 try{
  a=await privateArchive(source);
  if(downloaded){
   b=await privateArchive(downloaded);
   if(sameFile(a,b)||basename(a.file)!==basename(b.file))throw Error('Select the separately downloaded archive with the same filename.');
  }
  work=await mkdtemp(join(dirname(a.file),'.offsite-check-'));
  // Authenticate the exact bytes we hash, in private temporary files only.
  const encrypted=join(work,basename(a.file)),sha=await hashArchive(a,encrypted);
  if(b&&(a.stat.size!==b.stat.size||sha!==await hashArchive(b)))throw Error('Downloaded archive bytes do not match.');
  await restoreEncryptedBackup(encrypted,join(work,'isolated.sqlite'),key);
  return {archive:basename(a.file),size:a.stat.size,sha256:sha,authenticated:true,isolatedRestoreVerified:true,localCopyMatch:b?true:null,providerVerified:false,operationalWrites:0};
 }finally{
  if(a)await a.handle.close().catch(()=>{});
  if(b)await b.handle.close().catch(()=>{});
  if(work)await rm(work,{recursive:true,force:true});
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{const [source,downloaded,...rest]=process.argv.slice(2);if(!source||rest.length)throw Error('Usage: node backup-offsite.js PRIVATE_ARCHIVE [SEPARATELY_DOWNLOADED_ARCHIVE]');
  console.log(JSON.stringify(await verifyOffsiteArchive(source,downloaded,process.env.TIMEX_BACKUP_KEY),null,2));
 }catch(e){console.error(e.status?e.message:'Backup verification failed: '+e.message);process.exitCode=1;}
}
