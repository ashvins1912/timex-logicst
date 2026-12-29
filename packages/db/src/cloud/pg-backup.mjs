// Run on a private operator machine or a trusted scheduled runner (not Vercel).
// PostgreSQL read-only snapshot -> authenticated encrypted archive -> restore
// verification -> optional independent HTTPS store and read-back verification.
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {pipeline} from 'node:stream/promises';
import {Transform,Readable} from 'node:stream';
import {createEncryptedBackup,validateBackupSettings} from '../../../../apps/api/src/services/backup.js';
import {verifyOffsiteArchive} from '../../../../apps/api/src/services/backup-offsite.js';

export async function backupPostgres({dir,key,env=process.env}){
 if(env.VERCEL||!env.DATABASE_URL)throw Error('Run outside Vercel with an approved direct PostgreSQL connection.');
 dir=resolve(dir);await validateBackupSettings({dir,key});
 const work=await mkdtemp(join(dir,'.postgres-export-')),snapshot=join(work,'snapshot.sqlite');
 try{
  const run=spawnSync(process.execPath,[fileURLToPath(new URL('./export.js',import.meta.url)),snapshot],{env,encoding:'utf8',timeout:600000});
  if(run.status!==0)throw Error('PostgreSQL snapshot failed. Check the connection, schema version and permissions.');
  const db=new DatabaseSync(snapshot,{readOnly:true});let archive;
  try{archive=await createEncryptedBackup(db,dir,key);}finally{db.close();}
  const verified=await verifyOffsiteArchive(join(dir,archive.name),null,key);
  return {...archive,sha256:verified.sha256,isolatedRestoreVerified:verified.isolatedRestoreVerified};
 }finally{await rm(work,{recursive:true,force:true});}
}
export async function storeAndVerifyBackup({file,archive,baseUrl,token,key,fetcher=fetch}){
 const base=new URL(baseUrl);
 if(base.protocol!=='https:'||base.username||base.password||base.search||base.hash||!token||/[\r\n]/.test(token))throw Error('Approved HTTPS backup storage and authorization token are required.');
 if(!/^timex-\d{8}T\d{9}Z-[a-f0-9]{12}\.timexbak$/.test(archive.name)||!/^([a-f0-9]{64})$/.test(archive.sha256))throw Error('Invalid encrypted backup metadata.');
 const target=new URL(base.href.replace(/\/$/,'')+'/'+archive.name);
 if(target.origin!==base.origin)throw Error('Unexpected backup store origin.');
 const headers={Authorization:'Bearer '+token};
 const size=(await stat(file)).size;
 if(size!==archive.size)throw Error('Local encrypted archive size changed.');
 const put=await fetcher(target,{method:'PUT',headers:{...headers,'Content-Type':'application/octet-stream','Content-Length':String(size),'If-None-Match':'*','X-Content-SHA256':archive.sha256},body:createReadStream(file),duplex:'half',redirect:'error',signal:AbortSignal.timeout(600000)});
 if(!put.ok)throw Error('Backup store did not accept the encrypted archive.');
 await put.body?.cancel();
 const get=await fetcher(target,{headers,redirect:'error',signal:AbortSignal.timeout(600000)});
 if(!get.ok||!get.body)throw Error('Backup store did not return the encrypted archive.');
 const work=await mkdtemp(join(resolve(file,'..'),'.store-check-')),downloaded=join(work,archive.name);
 try{
  let count=0;const hash=createHash('sha256');
  const verify=new Transform({transform(chunk,_enc,callback){count+=chunk.length;if(count>size)return callback(Error('Unexpected backup size.'));hash.update(chunk);callback(null,chunk);}});
  await pipeline(Readable.fromWeb(get.body),verify,createWriteStream(downloaded,{flags:'wx',mode:0o600}));
  if(count!==size||hash.digest('hex')!==archive.sha256)throw Error('Backup store read-back integrity failed.');
  const verified=await verifyOffsiteArchive(file,downloaded,key);
  if(!verified.localCopyMatch||!verified.isolatedRestoreVerified)throw Error('Independent archive restore verification failed.');
  return {...archive,offsiteReadbackVerified:true};
 }finally{await rm(work,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const dir=process.argv[2]||process.env.TIMEX_BACKUP_DIR,key=process.env.TIMEX_BACKUP_KEY;
  if(!dir||!key)throw Error('Set a private backup directory and independently held AES-256 key.');
  let result=await backupPostgres({dir,key});
  if(process.env.TIMEX_BACKUP_STORE_URL||process.env.TIMEX_BACKUP_STORE_TOKEN){
   result=await storeAndVerifyBackup({file:join(dir,result.name),archive:result,baseUrl:process.env.TIMEX_BACKUP_STORE_URL,token:process.env.TIMEX_BACKUP_STORE_TOKEN,key});
  }else if(process.env.TIMEX_REQUIRE_OFFSITE==='yes')throw Error('Offsite storage configuration is required for this scheduled run.');
  console.log(JSON.stringify({archive:result.name,size:result.size,sha256:result.sha256,isolatedRestoreVerified:result.isolatedRestoreVerified,offsiteReadbackVerified:result.offsiteReadbackVerified===true}));
 }catch{console.error('Encrypted PostgreSQL backup or independent restore verification failed. Check private operator configuration.');process.exitCode=1;}
}
