import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {postgres} from './postgres.js';
import {hashPassword} from '../db.js';
import {makeServer} from '../../../../apps/api/src/server.js';
const url=new URL(process.env.DATABASE_URL);
if(process.env.TIMEX_DISPOSABLE_DB!=='yes'||process.env.VERCEL||!['localhost','127.0.0.1'].includes(url.hostname))throw Error('Disposable local PostgreSQL only');
if(process.argv[2]==='server'){
 process.env.TIMEX_DISABLE_LOGIN_OTP='true';
 const server=makeServer({db:postgres(),secure:false,otpSecret:'isolated-test-secret-32-characters'});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 process.send(server.address().port);process.on('disconnect',()=>server.close(()=>process.exit(0)));
}else{
 const db=postgres(),password=randomUUID(),children=[];
 db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES('TX','Synthetic owner',?,'owner@example.invalid','owner')").run(hashPassword(password));
 const open=()=>new Promise((resolve,reject)=>{const p=fork(new URL(import.meta.url),['server'],{stdio:['ignore','inherit','inherit','ipc']});children.push(p);p.once('message',port=>resolve(port));p.once('error',reject);p.once('exit',code=>reject(Error('Worker exited '+code)));});
 try{
  const ports=await Promise.all([open(),open()]);
  const request=async(idx,path,data,cookie='')=>{
   const r=await fetch('http://127.0.0.1:'+ports[idx]+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{cookie,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
   return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
  };
  const auth=await Promise.all(ports.map((_,i)=>request(i,'login',{employeeId:'TX',password})));assert.ok(auth.every(r=>r.status===200));
  const call=(i,path,data)=>request(i,path,data,auth[i].cookie);
  assert.equal((await call(0,'branches',{name:'Synthetic',code:'TX',city:'Delhi',state:'Delhi',active:true})).status,200);
  const branchId=(await call(0,'branches')).body.branches[0].id;
  const party=async(code)=>(await call(0,'parties',{code,name:code,city:'Delhi',branchId,active:true})).body.record.id;
  const booking={branchId,consignorId:await party('FROM'),consigneeId:await party('TO'),capturedAt:new Date().toISOString(),destination:'Pune',goods:'Boxes',paymentMode:'PAID',paymentStatus:'CASH',nag:2,weightKg:'3',rateMode:'NAG',rate:'150'};
  const jobs=Array.from({length:20},()=>({...booking,clientId:randomUUID()}));
  const times=[];const results=await Promise.all([...jobs,...jobs.slice(0,5)].map(async(job,i)=>{const start=performance.now();const result=await call(i%2,'bookings',job);times.push(performance.now()-start);return result;}));
  assert.ok(results.every(r=>r.status===200),JSON.stringify(results.filter(r=>r.status!==200)));
  assert.equal(results.filter(r=>r.body.replayed).length,5);
  assert.equal(db.prepare('SELECT count(*) n FROM consignments').get().n,20);
  assert.equal(db.prepare('SELECT count(DISTINCT bilty_no) n FROM consignments').get().n,20);
  assert.equal(db.prepare('SELECT sum(amount_paise) n FROM consignments').get().n,600000);
  const client=new pg.Client({connectionString:url.href});await client.connect();
  const blocked={...booking,clientId:randomUUID()};
  try{
   await client.query('BEGIN; SELECT pg_advisory_xact_lock(782134)');
   const r=await call(0,'bookings',blocked);assert.equal(r.status,503);assert.equal(db.prepare('SELECT count(*) n FROM consignments').get().n,20);
  }finally{await client.query('ROLLBACK');await client.end();}
  assert.equal((await call(1,'bookings',blocked)).status,200);
  assert.equal(db.prepare('SELECT count(*) n FROM consignments').get().n,21);
  times.sort((a,b)=>a-b);
  console.log('Two-process PostgreSQL: 25 concurrent requests, 20 unique bookings, 5 idempotent replays, exact amount, lock timeout 503 and retry verified; sample p95 '+Math.round(times[Math.ceil(times.length*.95)-1])+' ms');
 }finally{for(const p of children)p.disconnect();db.close();}
}
