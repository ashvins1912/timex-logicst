import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {openDb} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';

test('production process starts on loopback with private persistent database, health and security headers; stops on SIGTERM',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'timex-deploy-'));
 const env={...process.env,NODE_ENV:'production',PORT:'0',TIMEX_PUBLIC_ORIGIN:'https://timex.example.invalid',TIMEX_DB:join(dir,'data','timex.sqlite'),TIMEX_BACKUP_DIR:join(dir,'backups'),TIMEX_BACKUP_KEY:randomBytes(32).toString('base64'),TIMEX_BACKUP_HOUR:'2',TIMEX_OTP_SECRET:randomBytes(32).toString('hex'),TIMEX_OTP_WEBHOOK:'https://otp.example.invalid/send',TIMEX_OTP_WEBHOOK_TOKEN:'synthetic-only',TIMEX_DEV_OTP:'0'};
 const child=spawn(process.execPath,['apps/api/src/server.js'],{env,stdio:['ignore','pipe','pipe']});
 const exited=once(child,'exit');
 t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await exited;await rm(dir,{recursive:true,force:true});});
 const port=await new Promise((resolve,reject)=>{
  let output='';const timer=setTimeout(()=>reject(Error('startup timeout')),10000);
  child.stdout.on('data',x=>{output+=x;const m=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);if(m){clearTimeout(timer);resolve(m[1]);}});
  child.on('exit',code=>{clearTimeout(timer);reject(Error('server exited '+code));});
  child.on('error',e=>{clearTimeout(timer);reject(e);});
 });
 const base='http://127.0.0.1:'+port;
 const health=await fetch(base+'/healthz');assert.equal(health.status,200);assert.deepEqual(await health.json(),{status:'ok'});assert.equal(health.headers.get('cache-control'),'no-store');
 assert.match(health.headers.get('strict-transport-security'),/max-age=/);
 const home=await fetch(base+'/');assert.equal(home.status,200);assert.match(await home.text(),/TimeX Logistics/);assert.match(home.headers.get('content-security-policy'),/frame-ancestors 'none'/);
 assert.equal((await fetch(base+'/api/dashboard')).status,401);
 assert.equal((await stat(env.TIMEX_DB)).mode&0o777,0o600);
 assert.equal((await stat(env.TIMEX_BACKUP_DIR)).mode&0o777,0o700);
 child.kill('SIGTERM');const [code,signal]=await exited;assert.equal(code,0);assert.equal(signal,null);
});

test('production rejects missing persistent database path and development OTP mode',async()=>{
 const env={...process.env,NODE_ENV:'production',TIMEX_DB:'',TIMEX_DEV_OTP:'1'};
 const child=spawn(process.execPath,['apps/api/src/server.js'],{env,stdio:['ignore','ignore','pipe']});let stderr='';child.stderr.on('data',x=>stderr+=x);
 const [code]=await once(child,'exit');assert.equal(code,1);assert.match(stderr,/Production requires an absolute persistent database path/);
});

test('reverse-proxy client IP is accepted only when enabled, invalid forwarding falls back to peer',async()=>{
 for(const trusted of [false,true]){
  const db=openDb(':memory:');const server=makeServer({db,trustLoopbackProxy:trusted});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{
   const url='http://127.0.0.1:'+server.address().port+'/api/login';
   for(const ip of ['192.0.2.7','192.0.2.8','192.0.2.1, 192.0.2.2']){
    const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Real-IP':ip},body:JSON.stringify({employeeId:'TEST',password:'not-a-password'})});assert.equal(res.status,401);await res.text();
   }
   const keys=db.prepare("SELECT key,count FROM rate_limits WHERE key LIKE 'login-ip:%' ORDER BY key").all().map(x=>({...x}));
   assert.deepEqual(keys,trusted?[{key:'login-ip:127.0.0.1',count:1},{key:'login-ip:192.0.2.7',count:1},{key:'login-ip:192.0.2.8',count:1}]:[{key:'login-ip:127.0.0.1',count:3}]);
  }finally{await new Promise(r=>server.close(r));}
 }
});

test('production direct OTP pilot starts only with explicit email choice; partial full config rejected',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'timex-direct-deploy-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const env={...process.env,NODE_ENV:'production',PORT:'0',TIMEX_PUBLIC_ORIGIN:'https://timex.example.invalid',TIMEX_DB:join(dir,'data','timex.sqlite'),TIMEX_BACKUP_DIR:join(dir,'backups'),TIMEX_BACKUP_KEY:randomBytes(32).toString('base64'),TIMEX_BACKUP_HOUR:'2',TIMEX_OTP_SECRET:randomBytes(32).toString('hex'),TIMEX_RESEND_API_KEY:'synthetic-email-token',TIMEX_RESEND_FROM:'otp@example.invalid',TIMEX_DEV_OTP:'0'};
 for(const k of ['TIMEX_OTP_WEBHOOK','TIMEX_OTP_WEBHOOK_TOKEN','TIMEX_MSG91_AUTHKEY','TIMEX_MSG91_TEMPLATE_ID','TIMEX_MSG91_OTP_VARIABLE','TIMEX_OTP_CHANNELS','TIMEX_WHATSAPP_WEBHOOK','TIMEX_WHATSAPP_WEBHOOK_TOKEN'])delete env[k];
 const denied=spawn(process.execPath,['apps/api/src/server.js'],{env,stdio:['ignore','ignore','pipe']});let stderr='';denied.stderr.on('data',x=>stderr+=x);assert.equal((await once(denied,'exit'))[0],1);assert.match(stderr,/approved OTP gateway or direct provider/);assert.doesNotMatch(stderr,/synthetic-email-token/);
 const child=spawn(process.execPath,['apps/api/src/server.js'],{env:{...env,TIMEX_OTP_CHANNELS:'email'},stdio:['ignore','pipe','pipe']});const exit=once(child,'exit');
 t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await exit;});
 const port=await new Promise((resolve,reject)=>{let out='';const timer=setTimeout(()=>reject(Error('startup timeout')),10000);child.stdout.on('data',x=>{out+=x;const m=out.match(/http:\/\/127\.0\.0\.1:(\d+)/);if(m){clearTimeout(timer);resolve(m[1]);}});child.on('exit',code=>{clearTimeout(timer);reject(Error('server exited '+code));});});
 assert.equal((await fetch('http://127.0.0.1:'+port+'/healthz')).status,200);child.kill('SIGTERM');assert.equal((await exit)[0],0);
});
