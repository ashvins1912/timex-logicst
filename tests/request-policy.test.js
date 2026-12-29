import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import pg from 'pg';
import {databaseUrl} from '../packages/db/src/cloud/transport.js';
import {openDb} from '../packages/db/src/db.js';
import {createLimiter,localReadLimiter} from '../apps/api/src/models/rate-window.js';
import {makeServer} from '../apps/api/src/server.js';
import {readJsonBody} from '../apps/api/src/services/request-json.js';

test('remote TLS requires certificate validation and cannot use ambiguous settings', () => {
  const base='postgres://user:placeholder@db.example.invalid/test';
  for (const suffix of ['', '?sslmode=require', '?sslmode=verify-full&channel_binding=require']) {
    const connectionString=databaseUrl(base+suffix);
    assert.equal(new URL(connectionString).searchParams.get('sslmode'),'verify-full');
    const {ssl}=new pg.Client({connectionString}).connectionParameters;
    assert.ok(ssl && ssl.rejectUnauthorized!==false);
  }
  for (const suffix of ['?sslmode=disable','?sslmode=no-verify','?ssl=false','?host=localhost',
    '?sslmode=require&sslmode=disable','?uselibpqcompat=true','?options=x']) {
    assert.throws(()=>databaseUrl(base+suffix),e=>!e.message.includes('placeholder'));
  }
  const local='postgres://127.0.0.1/test';
  assert.equal(databaseUrl(local,{}),local);
  assert.match(databaseUrl(local,{VERCEL:'1'}),/verify-full/);
  assert.throws(()=>databaseUrl(base,{NODE_TLS_REJECT_UNAUTHORIZED:'0'}));
});

test('shared windows saturate, expire, clean stale counters and fail closed', () => {
  const db=openDb(':memory:');
  let now=0;
  const a=createLimiter(db,()=>now,()=>0), b=createLimiter(db,()=>now,()=>1);
  a('shared',2,10); b('shared',2,10);
  now=1001;
  for(let i=0;i<5;i++) assert.throws(()=>a('shared',2,10),{status:429,retryAfter:9});
  assert.equal(db.prepare("SELECT count FROM rate_limits WHERE key='shared'").get().count,3);
  now=10000;
  a('other',2,10);
  assert.equal(db.prepare("SELECT count(*) n FROM rate_limits").get().n,1);
  b('shared',2,10);
  db.close();
  assert.throws(()=>a('shared',2,10),{status:503});
});

test('SQLite read windows are bounded and recover when full',()=>{
  let now=0;
  const rate=localReadLimiter(()=>now,1);
  rate('a',1,60);
  assert.throws(()=>rate('a',1,60),{status:429});
  assert.throws(()=>rate('b',1,60),{status:503});
  now=60000;
  rate('b',1,60);
});

test('parsed and streamed input must be finite, shallow JSON with safe keys',async()=>{
  const headers={'content-type':'application/json'};
  for(const body of ['{"a":{"__proto__":1}}','{"a":1e999}',{x:'a\0b'},
    {a:{constructor:{}}},'{"a":'+'['.repeat(33)+'0'+']'.repeat(33)+'}',Buffer.from([123,34,255,34,58,49,125])])
    await assert.rejects(readJsonBody({headers,body}),{status:400});
});

test('secure HTTP policy protects writes, rejects browser SQL and sends retry hints',async t=>{
  const db=openDb(':memory:');
  const raw='a'.repeat(64);
  db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES('OWNER','Owner','unused','owner@example.invalid','owner')").run();
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(createHash('sha256').update(raw).digest('hex'),'OWNER',Date.now()+60000);
  const server=makeServer({db,secure:true,publicOrigin:'https://example.invalid'});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const call=(path,headers={},method='POST')=>fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,
    {method,headers:{Cookie:'timex_session='+raw,'Content-Type':'application/json',...headers},
    ...(method==='POST'?{body:'{}'}:{})});
  assert.equal((await call('parties',{Origin:'https://other.invalid'})).status,403);
  assert.equal((await call('parties',{'Content-Encoding':'gzip'})).status,415);
  assert.equal((await call('parties',{},'DELETE')).status,405);
  assert.match((await (await call('parties')).json()).error,/Idempotency-Key/);
  const status=await (await call('migrations/status',{},'GET')).json();
  assert.equal(status.canExecuteSql,false);
  assert.equal(status.canResetFresh,false);
  for(const path of ['migrations/execute','migrations/fresh-reset'])
    assert.equal((await call(path)).status,403);
  db.prepare("UPDATE rate_limits SET count=180 WHERE key='write-ip:127.0.0.1'").run();
  const busy=await call('parties',{'Idempotency-Key':randomUUID()});
  assert.equal(busy.status,429);
  assert.ok(Number(busy.headers.get('retry-after'))>0);
  assert.equal(busy.headers.get('x-timex-db-commit'),null);
  assert.match(busy.headers.get('strict-transport-security'),/max-age/);
});
