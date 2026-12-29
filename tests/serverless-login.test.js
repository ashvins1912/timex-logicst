import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, hashPassword } from '../packages/db/src/db.js';
import { makeServer } from '../apps/api/src/server.js';

test('serverless parsed login + OTP verification creates an authenticated session', async t => {
  const db = openDb(':memory:');
  t.after(()=>db.close());
  // Use the same schema, and exercise the PostgreSQL rate-limit branch's upsert on SQLite.
  db.dialect = 'postgres';
  db.exec("CREATE TABLE timex_meta(version INTEGER,revision INTEGER); INSERT INTO timex_meta VALUES(31,1)");
  db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES(?,?,?,?,?)")
    .run('TEST-OWNER','Test Owner',hashPassword('local-test-password'),'owner@example.invalid','owner');
  let otp;
  const origin='https://timex.example';
  const server=makeServer({db,secure:true,publicOrigin:origin,deliverOtp:async (destination,code,channel)=>{
    assert.equal(destination,'owner@example.invalid');assert.equal(channel,'email');otp=code;
  }});
  const listener=server.listeners('request')[0];
  async function call(url, body, cookie) {
    const req={method:body===undefined?'GET':'POST',url,body,readableEnded:false,headers:{'content-type':'application/json',origin,cookie:cookie??''},async *[Symbol.asyncIterator](){throw Error('serverless body is already parsed');}};
    const result={headers:{}};
    const res={setHeader(name,value){result.headers[name.toLowerCase()]=value;},writeHead(status,headers={}){result.status=status;this.headersSent=true;for(const [name,value] of Object.entries(headers))this.setHeader(name,value);},end(body){result.body=body?JSON.parse(body):undefined;}};
    await listener(req,res);return result;
  }
  const invalid = await call('/api/login',{employeeId:'TEST-OWNER',password:'wrong'});
  assert.equal(invalid.status,401);
  const login=await call('/api/login',Buffer.from(JSON.stringify({employeeId:'TEST-OWNER',password:'local-test-password',otpChannel:'email'})));
  assert.equal(login.status,200,JSON.stringify(login.body));assert.match(login.body.challenge,/^[a-f0-9]{64}$/);
  assert.match(otp,/^[0-9]{6}$/);
  const verified=await call('/api/verify',JSON.stringify({challenge:login.body.challenge,code:otp}));
  assert.equal(verified.status,200,JSON.stringify(verified.body));
  assert.match(verified.headers['set-cookie'],/HttpOnly; SameSite=Strict; Max-Age=28800; Secure/);
  const cookie=verified.headers['set-cookie'].split(';')[0];
  const me=await call('/api/me',undefined,cookie);
  assert.equal(me.status,200,JSON.stringify(me.body));assert.equal(me.body.employee.id,'TEST-OWNER');
  assert.equal((await call('/api/verify',{challenge:login.body.challenge,code:otp})).status,401);
});
