import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,stat,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';
import {BackupManager,restoreEncryptedBackup,dueForBackup,validateBackupSettings} from '../apps/api/src/services/backup.js';

test('owner security controls, encrypted database backup, tamper/wrong-key rejection and safe restore',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'timex-security-')),dbPath=join(dir,'live.sqlite'),backupDir=join(dir,'vault'),key=randomBytes(32).toString('base64');
 const db=openDb(dbPath);const pw='StrongPassword123',hash=hashPassword(pw);db.exec("INSERT INTO branches(id,code,name) VALUES(1,'JBP','Jabalpur')");const insert=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 insert.run('OWNER','Owner',hash,'owner@example.com','owner',null);insert.run('STAFF','Staff',hash,'staff@example.com','staff',1);
 db.exec("INSERT INTO consignments(id,bilty_no,branch_id,booked_on,destination,nag,weight_grams,amount_paise,status) VALUES(1,77,1,'2025-02-02','Private destination',4,1500,87500,'Booked'); INSERT INTO master_audit(actor_id,action,entity,target_id,occurred_at) VALUES('OWNER','created','branch','1','2025-02-02T20:00:00Z')");
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>otp=code,backupSettings:{dir:backupDir,key,auto:false},publicOrigin:'https://timex.example'});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});const base='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie,extra={}){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{}),...extra},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 assert.equal((await req('login',{employeeId:'STAFF',password:'wrong'})).status,401);
 async function login(employeeId){const l=await req('login',{employeeId,password:pw});assert.equal(l.status,200);const code=otp;if(employeeId==='STAFF')assert.equal((await req('verify',{challenge:l.data.challenge,code:code==='000000'?'111111':'000000'})).status,401);const v=await req('verify',{challenge:l.data.challenge,code});assert.equal(v.status,200);return v.cookie;}
 const owner=await login('OWNER'),staff=await login('STAFF');
 assert.equal((await req('security/backups',undefined,null)).status,401);
 for(const p of ['security/backups','security/sessions','security/audit'])assert.equal((await req(p,undefined,staff)).status,403,p);
 assert.equal((await req('security/backups',{confirm:true},staff)).status,403);
 assert.equal((await req('security/backups',{confirm:true},owner,{Origin:'https://wrong.example'})).status,403);
 const before=await req('security/backups',undefined,owner);assert.equal(before.status,200);assert.equal(before.data.configured,true);assert.equal(before.data.backups.length,0);assert.doesNotMatch(JSON.stringify(before.data),new RegExp(key.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&')));
 assert.equal((await req('security/backups',{confirm:false},owner)).status,400);
 const made=await req('security/backups',{confirm:true},owner);assert.equal(made.status,200,JSON.stringify(made.data));const name=made.data.backup.name,archive=join(backupDir,name);assert.match(name,/\.timexbak$/);
 const enc=await readFile(archive);assert.equal(enc.subarray(0,8).toString(),'TIMEXBK1');assert.doesNotMatch(enc.toString(),/Private destination|SQLite format 3|staff@example.com/);assert.equal((await stat(archive)).mode&0o777,0o600);
 assert.equal((await stat(dbPath)).mode&0o777,0o600);
 assert.equal((await req('security/backups',undefined,owner)).data.backups.length,1);
 const download=await fetch(base+'/api/security/backups/'+name,{headers:{Cookie:owner}});assert.equal(download.status,200);assert.equal(download.headers.get('cache-control'),'no-store');assert.deepEqual(Buffer.from(await download.arrayBuffer()),enc);
 assert.equal((await fetch(base+'/api/security/backups/'+name,{headers:{Cookie:staff}})).status,403);
 assert.equal((await fetch(base+'/api/security/backups/not-a-backup',{headers:{Cookie:owner}})).status,404);
 const dest=join(dir,'recovered.sqlite');await restoreEncryptedBackup(archive,dest,key);const restored=new DatabaseSync(dest,{readOnly:true});
 try{assert.equal(restored.prepare('SELECT bilty_no FROM consignments').get().bilty_no,77);assert.equal(restored.prepare('SELECT amount_paise FROM consignments').get().amount_paise,87500);assert.equal(restored.prepare('SELECT COUNT(*) n FROM sessions').get().n,0);assert.equal(restored.prepare('SELECT COUNT(*) n FROM challenges').get().n,0);assert.equal(restored.prepare('SELECT COUNT(*) n FROM rate_limits').get().n,0);}finally{restored.close();}
 assert.equal((await stat(dest)).mode&0o777,0o600);
 await assert.rejects(restoreEncryptedBackup(archive,dbPath,key),/already exists/);
 for(const suffix of ['-wal','-shm','-journal']){
  const sidecarTarget=join(dir,'stale.sqlite');await writeFile(sidecarTarget+suffix,'stale');
  await assert.rejects(restoreEncryptedBackup(archive,sidecarTarget,key),/sidecar already exists/);
  await assert.rejects(stat(sidecarTarget),{code:'ENOENT'});await rm(sidecarTarget+suffix);
 }
 const wrong=join(dir,'wrong.sqlite');await assert.rejects(restoreEncryptedBackup(archive,wrong,randomBytes(32).toString('base64')),/authentication failed/);await assert.rejects(stat(wrong),{code:'ENOENT'});
 const bad=join(dir,'tampered.timexbak');const modified=Buffer.from(enc);modified[modified.length-20]^=1;await writeFile(bad,modified);const target=join(dir,'tampered.sqlite');await assert.rejects(restoreEncryptedBackup(bad,target,key),/authentication failed/);await assert.rejects(stat(target),{code:'ENOENT'});
 const list=await req('security/sessions',undefined,owner);assert.equal(list.data.employees.find(e=>e.id==='STAFF').active_sessions,1);assert.doesNotMatch(JSON.stringify(list.data),/token_hash|password_hash/);
 assert.equal((await req('security/sessions/revoke',{employeeId:'OWNER',confirm:true},owner)).status,409);
 assert.equal((await req('security/sessions/revoke',{employeeId:'STAFF',confirm:true},staff)).status,403);
 assert.equal((await req('security/sessions/revoke',{employeeId:'STAFF',confirm:true},owner)).status,200);
 assert.equal((await req('me',undefined,staff)).status,401);
 const audits=await req('security/audit?source=security',undefined,owner);assert.equal(audits.status,200,JSON.stringify(audits.data));for(const action of ['login_password','otp_verify','login_success','backup_created','backup_downloaded','sessions_revoked'])assert.ok(audits.data.events.some(x=>x.action===action),action);
 assert.doesNotMatch(JSON.stringify(audits.data),/StrongPassword|token_hash|staff@example.com/);
 const historical=await req('security/audit?from=2025-02-03&to=2025-02-03&source=master',undefined,owner);assert.equal(historical.data.events[0].action,'created');
 assert.equal((await fetch(base+'/security-client.js')).status,200);assert.match(await (await fetch(base+'/')).text(),/id="security-page"/);
});

test('daily encrypted backup scheduler and unconfigured mode',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'timex-auto-')),db=openDb(':memory:');try{
  const now=new Date('2025-05-01T21:00:00Z');assert.equal(dueForBackup(null,now,2),true);assert.equal(dueForBackup('2025-05-01T20:00:00Z',now,2),false);assert.equal(dueForBackup(null,new Date('2025-05-01T19:00:00Z'),2),false);
  const no=new BackupManager(db,{dir:null,key:null,auto:false});assert.equal((await no.status()).configured,false);await assert.rejects(no.create(),/not configured/);
  const events=[];const mgr=new BackupManager(db,{dir:join(dir,'vault'),key:randomBytes(32).toString('base64'),hour:0,onEvent:(...x)=>events.push(x)});
  await mgr.tick(new Date());assert.equal((await mgr.list()).length,1);await mgr.tick(new Date());assert.equal((await mgr.list()).length,1);assert.equal(events[0][0],null);assert.equal(events[0][1],'backup_created');await mgr.stop();
 }finally{db.close();await rm(dir,{recursive:true,force:true});}
});

 test('production backup configuration rejects invalid or public settings',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'timex-config-')),key=randomBytes(32).toString('base64');
 try{
  await validateBackupSettings({dir:join(dir,'private'),key,hour:'2'});
  await assert.rejects(validateBackupSettings({dir,key:key+'=',hour:'2'}),/base64/);
  await assert.rejects(validateBackupSettings({dir,key,hour:'24'}),/hour/);
  const shared=join(dir,'public');await mkdir(shared,{mode:0o755});
  await assert.rejects(validateBackupSettings({dir:shared,key}),/private directory/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
