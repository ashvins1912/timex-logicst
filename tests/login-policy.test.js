import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, hashPassword } from '../packages/db/src/db.js';
import { makeServer } from '../apps/api/src/server.js';
import { loginOtpRequired } from '../packages/db/src/cloud/login-policy.js';
import { missingSettings } from '../packages/db/src/cloud/environment.js';

test('OTP required by default, only exact server flag true disables delivery requirement',()=>{
  for(const value of [undefined,'false','1','TRUE','yes','']) assert.equal(loginOtpRequired({TIMEX_DISABLE_LOGIN_OTP:value}),true);
  const env={DATABASE_URL:'postgres://localhost/test',TIMEX_PUBLIC_ORIGIN:'https://test.example',TIMEX_OTP_SECRET:'x'.repeat(32)};
  assert.equal(loginOtpRequired({...env,TIMEX_DISABLE_LOGIN_OTP:'true'}),false);
  assert.ok(missingSettings(env).some(x=>x.startsWith('OTP provider')));
  assert.deepEqual(missingSettings({...env,TIMEX_DISABLE_LOGIN_OTP:'true'}),[]);
  assert.ok(missingSettings({...env,TIMEX_DISABLE_LOGIN_OTP:'true',TIMEX_OTP_SECRET:''}).some(x=>x.startsWith('TIMEX_OTP_SECRET')));
  assert.ok(missingSettings({...env,TIMEX_DISABLE_LOGIN_OTP:'true',TIMEX_DEV_OTP:'1'}).includes('disable TIMEX_DEV_OTP'));
});

test('password-only mode requires valid active account, keeps rate limits, issues short secure session and re-enabling OTP rejects it',async t=>{
  const previous=process.env.TIMEX_DISABLE_LOGIN_OTP;
  t.after(()=>{if(previous===undefined)delete process.env.TIMEX_DISABLE_LOGIN_OTP;else process.env.TIMEX_DISABLE_LOGIN_OTP=previous;});
  const db=openDb(':memory:');t.after(()=>db.close());db.dialect='postgres';
  db.exec('CREATE TABLE timex_meta(version INTEGER,revision INTEGER); INSERT INTO timex_meta VALUES(30,1)');
  const employee='TEST-OWNER', password='local-test-password', origin='https://test.example';
  db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES(?,?,?,?,?)").run(employee,'Test owner',hashPassword(password),'test@example.invalid','owner');
  let deliveries=0, lastCode;
  const options={db,secure:true,publicOrigin:origin,otpSecret:'x'.repeat(32),deliverOtp:async(_destination,code)=>{deliveries++;lastCode=code;}};
  function caller(){const server=makeServer(options),listener=server.listeners('request')[0];return async (url,body,cookie)=>{
    const req={method:body===undefined?'GET':'POST',url,body,headers:{'content-type':'application/json',origin,cookie:cookie??''}};
    const result={headers:{}};const res={setHeader(name,value){result.headers[name.toLowerCase()]=value;},writeHead(status,headers={}){result.status=status;this.headersSent=true;for(const [n,v] of Object.entries(headers))this.setHeader(n,v);},end(data){result.body=data?JSON.parse(data):undefined;}};
    await listener(req,res);return result;
  };}
  process.env.TIMEX_DISABLE_LOGIN_OTP='true';const call=caller();
  assert.deepEqual((await call('/api/auth/config')).body,{otpRequired:false});
  assert.equal((await call('/api/login',{employeeId:employee,password:'wrong',otpChannel:'email'})).status,401);
  db.prepare('UPDATE employees SET active=0 WHERE id=?').run(employee);
  assert.equal((await call('/api/login',{employeeId:employee,password})).status,401);
  db.prepare('UPDATE employees SET active=1 WHERE id=?').run(employee);
  const before=Date.now(), login=await call('/api/login',{employeeId:employee,password,otpChannel:'sms'});
  assert.equal(login.status,200,JSON.stringify(login.body));assert.deepEqual(login.body,{ok:true,otpRequired:false});
  assert.match(login.headers['set-cookie'],/^timex_session=pwd\.[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=3600; Secure$/);
  const cookie=login.headers['set-cookie'].split(';')[0];
  assert.equal((await call('/api/me',undefined,cookie)).body.employee.id,employee);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM challenges').get().n,0);assert.equal(deliveries,0);
  const expires=db.prepare('SELECT expires FROM sessions').get().expires;assert.ok(expires>=before+3600000&&expires<=Date.now()+3600000);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM security_audit WHERE action='login_password_only'").get().n,1);
  assert.equal((await call('/api/verify',{challenge:'a'.repeat(64),code:'123456'})).status,409);
  process.env.TIMEX_DISABLE_LOGIN_OTP='false';const restored=caller();
  assert.deepEqual((await restored('/api/auth/config')).body,{otpRequired:true});
  assert.equal((await restored('/api/me',undefined,cookie)).status,401);
  const normal=await restored('/api/login',{employeeId:employee,password,otpChannel:'email',disableOtp:true,otpRequired:false});
  assert.equal(normal.status,200);assert.equal(normal.body.otpRequired,true);assert.ok(normal.body.challenge);assert.equal(normal.headers['set-cookie'],undefined);assert.equal(deliveries,1);
  const verified=await restored('/api/verify',{challenge:normal.body.challenge,code:lastCode});assert.equal(verified.status,200);assert.match(verified.headers['set-cookie'],/^timex_session=[a-f0-9]{64};/);
  // The same persistent login rate limit remains effective in both modes.
  for(let i=0;i<4;i++)assert.equal((await call('/api/login',{employeeId:employee,password:'wrong'})).status,401);
  assert.equal((await call('/api/login',{employeeId:employee,password})).status,429);
});
