import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer as createHttps,request as httpsRequest} from 'node:https';
import {request as httpRequest} from 'node:http';
import {randomBytes} from 'node:crypto';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';
const exec=promisify(execFile);
const HOST='app.timexlogistics.in',ORIGIN='https://'+HOST;
const listen=s=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',resolve);});
const close=s=>new Promise(resolve=>s.close(resolve));

test('deployment rendering is domain-specific, private and never overwrites a directory',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'timex-config-'));try{
  const dest=join(dir,'release');await exec(process.execPath,['config/deploy/prepare-config.mjs',dest]);
  const env=await readFile(join(dest,'timex.env.example'),'utf8');
  const bootstrap=await readFile(join(dest,'nginx-http-bootstrap.conf'),'utf8');
  const nginx=await readFile(join(dest,'nginx.conf'),'utf8');
  assert.match(env,/TIMEX_PUBLIC_ORIGIN=https:\/\/app\.timexlogistics\.in/);
  assert.match(env,/TIMEX_BACKUP_KEY=REPLACE_ME/);
  assert.equal((await stat(dest)).mode&0o777,0o700);
  assert.equal((await stat(join(dest,'timex.env.example'))).mode&0o777,0o600);
  assert.match(bootstrap,/server_name app\.timexlogistics\.in;/);
  assert.doesNotMatch(bootstrap,/proxy_pass/);
  assert.match(nginx,/live\/app\.timexlogistics\.in\/fullchain\.pem/);
  assert.match(nginx,/return 301 https:\/\/app\.timexlogistics\.in\$request_uri/);
  assert.match(nginx,/proxy_pass http:\/\/127\.0\.0\.1:3000/);
  await assert.rejects(exec(process.execPath,['config/deploy/prepare-config.mjs',dest]));
  assert.equal(await readFile(join(dest,'timex.env.example'),'utf8'),env);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('isolated TLS proxy rehearsal verifies hostname, secure login, branch authorization and encrypted backup',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'timex-tls-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const keyfile=join(dir,'key.pem'),certfile=join(dir,'cert.pem');
 // A local test-only trust anchor, never used publicly or in production.
 await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN='+HOST,'-addext','subjectAltName=DNS:'+HOST,'-keyout',keyfile,'-out',certfile]);
 const cert=await readFile(certfile),key=await readFile(keyfile);
 const db=openDb(join(dir,'data.sqlite'));db.exec("INSERT INTO branches(id,code,name) VALUES(1,'A','Synthetic A'),(2,'B','Synthetic B')");
 const pw='SyntheticOnly123!';const insert=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 insert.run('OWNER','Synthetic Owner',hashPassword(pw),'owner@example.invalid','owner',null);
 insert.run('STAFF','Synthetic Staff',hashPassword(pw),'staff@example.invalid','staff',1);
 let otp;const app=makeServer({db,secure:true,trustLoopbackProxy:true,publicOrigin:ORIGIN,deliverOtp:async(_,code)=>{otp=code;},backupSettings:{dir:join(dir,'vault'),key:randomBytes(32).toString('base64'),auto:false}});
 await listen(app);
 // Test harness mimics the essential local proxy behavior; this is not Nginx.
 const proxy=createHttps({key,cert},(req,res)=>{
  if(req.url==='/healthz'){res.writeHead(404);return res.end();}
  const upstream=httpRequest({hostname:'127.0.0.1',port:app.address().port,path:req.url,method:req.method,headers:{...req.headers,'x-real-ip':req.socket.remoteAddress,'x-forwarded-proto':'https'}},reply=>{res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);});
  upstream.on('error',()=>{res.writeHead(502);res.end();});req.pipe(upstream);
 });
 try{
  await listen(proxy);
  const req=(path,{data,cookie,origin=ORIGIN,servername=HOST}={})=>new Promise((resolve,reject)=>{
   const headers={Host:HOST,...(data===undefined?{}:{'Content-Type':'application/json',Origin:origin}),...(cookie?{Cookie:cookie}:{})};
   const r=httpsRequest({host:'127.0.0.1',port:proxy.address().port,servername,ca:cert,path,method:data===undefined?'GET':'POST',headers},res=>{const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));});r.on('error',reject);r.end(data===undefined?undefined:JSON.stringify(data));
  });
  await assert.rejects(req('/',{servername:'wrong.example.invalid'}),{code:'ERR_TLS_CERT_ALTNAME_INVALID'});
  const home=await req('/');assert.equal(home.status,200);assert.match(home.headers['strict-transport-security'],/max-age=/);assert.equal((await req('/healthz')).status,404);
  assert.equal((await req('/api/dashboard')).status,401);
  assert.equal((await req('/api/login',{data:{employeeId:'OWNER',password:pw},origin:'https://wrong.example.invalid'})).status,403);
  async function login(id){
   const l=await req('/api/login',{data:{employeeId:id,password:pw}});assert.equal(l.status,200);
   const v=await req('/api/verify',{data:{challenge:JSON.parse(l.body).challenge,code:otp}});assert.equal(v.status,200);
   const raw=v.headers['set-cookie'][0];assert.match(raw,/; Secure/);assert.match(raw,/HttpOnly/);assert.match(raw,/SameSite=Strict/);return raw.split(';')[0];
  }
  const owner=await login('OWNER'),staff=await login('STAFF');
  assert.equal((await req('/api/dashboard',{cookie:owner})).status,200);
  assert.equal((await req('/api/dashboard?branch=2',{cookie:staff})).status,403);
  assert.equal((await req('/api/security/backups',{cookie:staff})).status,403);
  const backup=await req('/api/security/backups',{cookie:owner,data:{confirm:true}});assert.equal(backup.status,200,backup.body.toString());
  const archive=await req('/api/security/backups/'+JSON.parse(backup.body).backup.name,{cookie:owner});assert.equal(archive.status,200);assert.equal(archive.body.subarray(0,8).toString(),'TIMEXBK1');
  assert.equal((await req('/api/logout',{cookie:owner,data:{}})).status,200);assert.equal((await req('/api/dashboard',{cookie:owner})).status,401);
 }finally{await close(proxy);await close(app);}
});
