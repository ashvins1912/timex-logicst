import {SCHEMA_VERSION} from '../../../../packages/db/src/schema-version.js';
import {backup,DatabaseSync} from 'node:sqlite';
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {createReadStream,createWriteStream,constants} from 'node:fs';
import {mkdir,mkdtemp,rm,chmod,open,stat,readdir,lstat,link,rename,appendFile,writeFile} from 'node:fs/promises';
import {dirname,join,resolve,basename} from 'node:path';
import {pipeline} from 'node:stream/promises';
const MAGIC=Buffer.from('TIMEXBK1');
const HEAD=MAGIC.length+12,TAG=16;
const NAME=/^timex-\d{8}T\d{9}Z-[a-f0-9]{12}\.timexbak$/;
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const keyOf=value=>{if(typeof value!=='string')fail(503,'Backup key not configured.');const key=Buffer.from(value,'base64');if(key.length!==32||key.toString('base64')!==value)fail(503,'Backup key must be a base64-encoded 32-byte key.');return key;};
const indiaDay=d=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
const indiaHour=d=>Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',hour:'2-digit',hourCycle:'h23'}).format(d));
export function dueForBackup(latest,now,hour=2){return indiaHour(now)>=hour&&(!latest||indiaDay(new Date(latest))!==indiaDay(now));}
function verifySqlite(path){
 const db=new DatabaseSync(path,{readOnly:true});
 try{const version=db.prepare('PRAGMA user_version').get().user_version;if(version<12||version>SCHEMA_VERSION||!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='employees'").get()||!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='consignments'").get())fail(422,'Backup is not a supported TimeX database.');
  const integrity=db.prepare('PRAGMA integrity_check').all();if(integrity.length!==1||integrity[0].integrity_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)fail(422,'Database integrity check failed.');
 }finally{db.close();}
}
async function privateDir(path){await mkdir(path,{recursive:true,mode:0o700});const s=await lstat(path);if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)!==0)fail(503,'Backup directory must be a private directory (permissions 0700).');}
export async function validateBackupSettings({dir,key,hour='2'}){
 if(!dir||!/^([0-9]|1[0-9]|2[0-3])$/.test(String(hour)))fail(503,'Backup directory and hour (0–23) required.');
 keyOf(key).fill(0);await privateDir(resolve(dir));
}
async function assertNewRestoreTarget(target){
 for(const suffix of ['', '-wal', '-shm', '-journal']){
  try{await lstat(target+suffix);fail(409,'Restore target or SQLite sidecar already exists; select a NEW filename.');}catch(e){if(e.code!=='ENOENT')throw e;}
 }
}
export async function createEncryptedBackup(db,dir,keyValue){
 const key=keyOf(keyValue);dir=resolve(dir);await privateDir(dir);
 const tmp=await mkdtemp(join(dir,'.work-')),plain=join(tmp,'db.sqlite'),encrypted=join(tmp,'backup.tmp');
 try{
  await backup(db,plain);await chmod(plain,0o600);verifySqlite(plain);
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(MAGIC);
  await writeFile(encrypted,Buffer.concat([MAGIC,iv]),{flag:'wx',mode:0o600});
  await pipeline(createReadStream(plain),cipher,createWriteStream(encrypted,{flags:'a',mode:0o600}));await appendFile(encrypted,cipher.getAuthTag());const h=await open(encrypted,'r+');try{await h.sync();}finally{await h.close();}
  const name='timex-'+new Date().toISOString().replace(/[-:.]/g,'')+'-'+randomBytes(6).toString('hex')+'.timexbak';
  const out=join(dir,name);await rename(encrypted,out);const s=await stat(out);return {name,size:s.size,createdAt:s.mtime.toISOString()};
 }finally{key.fill(0);await rm(tmp,{recursive:true,force:true});}
}
export async function restoreEncryptedBackup(source,destination,keyValue){
 const key=keyOf(keyValue),target=resolve(destination);let tmp=null,handle=null;
 try{
  await mkdir(dirname(target),{recursive:true,mode:0o700});await assertNewRestoreTarget(target);
  tmp=await mkdtemp(join(dirname(target),'.restore-'));const plain=join(tmp,'restore.sqlite');
  handle=await open(source,constants.O_RDONLY|constants.O_NOFOLLOW);const st=await handle.stat();if(!st.isFile()||st.size<=HEAD+TAG)fail(422,'Invalid encrypted backup.');
  const header=Buffer.alloc(HEAD),tag=Buffer.alloc(TAG);const a=await handle.read(header,0,HEAD,0),b=await handle.read(tag,0,TAG,st.size-TAG);
  if(a.bytesRead!==HEAD||b.bytesRead!==TAG||!header.subarray(0,MAGIC.length).equals(MAGIC))fail(422,'Invalid backup format.');
  const decipher=createDecipheriv('aes-256-gcm',key,header.subarray(MAGIC.length));decipher.setAAD(MAGIC);decipher.setAuthTag(tag);
  try{await pipeline(handle.createReadStream({start:HEAD,end:st.size-TAG-1,autoClose:false}),decipher,createWriteStream(plain,{flags:'wx',mode:0o600}));}catch{fail(422,'Backup authentication failed or file is unreadable.');}
  verifySqlite(plain);
  // Never restore old authentication/session credentials; users must log in again.
  const db=new DatabaseSync(plain);try{db.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE; DELETE FROM sessions; DELETE FROM challenges; DELETE FROM rate_limits; COMMIT;");}finally{db.close();}
  await chmod(plain,0o600);verifySqlite(plain);const h=await open(plain,'r+');try{await h.sync();}finally{await h.close();}
  // Atomic no-overwrite publish (temp and target are on the same filesystem).
  await assertNewRestoreTarget(target);
  try{await link(plain,target);}catch(e){if(e.code==='EEXIST')fail(409,'Restore target already exists.');throw e;}
  return {target};
 }finally{key.fill(0);if(handle)await handle.close().catch(()=>{});if(tmp)await rm(tmp,{recursive:true,force:true});}
}
export class BackupManager{
 constructor(db,{dir=process.env.TIMEX_BACKUP_DIR,key=process.env.TIMEX_BACKUP_KEY,hour=process.env.TIMEX_BACKUP_HOUR??'2',auto=true,onEvent=()=>{}}={}){
  this.db=db;this.dir=dir?resolve(dir):null;this.key=key;this.hour=Number(hour);this.auto=auto;this.onEvent=onEvent;this.active=null;this.timer=null;this.lastError=false;this.stopped=false;this.lastAutoAttempt=0;
  this.configured=!!(this.dir&&key&&Number.isInteger(this.hour)&&this.hour>=0&&this.hour<=23);if(this.configured){try{keyOf(key).fill(0);}catch{this.configured=false;}}
 }
 async list(){if(!this.configured)return [];await privateDir(this.dir);const out=[];for(const name of await readdir(this.dir)){if(!NAME.test(name))continue;const s=await lstat(join(this.dir,name));if(s.isFile()&&!s.isSymbolicLink())out.push({name,size:s.size,createdAt:s.mtime.toISOString()});}return out.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
 async status(){let backups=[];let available=this.configured;try{backups=await this.list();}catch{available=false;}return {configured:available,scheduled:available&&this.auto,hour:this.hour,busy:!!this.active,lastError:this.lastError,backups};}
 async create(actor=null){if(!this.configured)fail(503,'Encrypted backup is not configured. Contact the server operator.');if(this.active)fail(409,'Backup already running.');
  const run=(async()=>{try{const b=await createEncryptedBackup(this.db,this.dir,this.key);this.lastError=false;this.onEvent(actor,'backup_created',b.name,'success');return b;}catch(e){this.lastError=true;this.onEvent(actor,'backup_failed','backup','failure');if(e.status)throw e;fail(503,'Backup failed. Check server storage and configuration.');}})();this.active=run;try{return await run;}finally{this.active=null;}
 }
 async getFile(name){if(!this.configured||!NAME.test(name)||basename(name)!==name)fail(404,'Backup not found.');await privateDir(this.dir);let f;try{f=await open(join(this.dir,name),constants.O_RDONLY|constants.O_NOFOLLOW);const s=await f.stat();if(!s.isFile()){await f.close();fail(404,'Backup not found.');}return {file:f,size:s.size};}catch(e){if(f)await f.close().catch(()=>{});fail(404,'Backup not found.');}}
 async tick(now=new Date()){if(!this.configured||this.active||!this.auto||this.stopped||now.getTime()-this.lastAutoAttempt<15*60000)return;try{const latest=(await this.list())[0]?.createdAt;if(!this.stopped&&dueForBackup(latest,now,this.hour)){this.lastAutoAttempt=now.getTime();await this.create();}}catch{this.lastAutoAttempt=now.getTime();this.lastError=true;}}
 start(){if(!this.configured||!this.auto||this.timer)return;this.stopped=false;this.timer=setInterval(()=>this.tick(),60000);this.timer.unref();}
 async stop(){this.stopped=true;if(this.timer)clearInterval(this.timer);this.timer=null;if(this.active)await this.active.catch(()=>{});}
}
