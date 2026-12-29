import test from "node:test";
import assert from "node:assert/strict";
import { openDb, verifyPassword } from "../db.js";
import { setupConfig, startSetup, finishSetup, handleOwnerSetup } from "../cloud/owner-setup.js";
import { config } from "../vercel.mjs";
const now=Date.now(), secret="a".repeat(64);
const env={VERCEL_ENV:"production",TIMEX_OWNER_SETUP_TOKEN:secret,TIMEX_OWNER_SETUP_ID:"TX-OWNER",TIMEX_OWNER_SETUP_NAME:"Test Owner",TIMEX_OWNER_SETUP_EMAIL:"owner@example.invalid",TIMEX_OWNER_SETUP_EXPIRES:new Date(now+3600000).toISOString()};
const cfg=setupConfig(env,now),password="private-test-password";
function fixture(t){const db=openDb(":memory:");t.after(()=>db.close());return db;}
test("setup disabled outside production, for short token or expired deadline",()=>{
  assert.equal(setupConfig({...env,VERCEL_ENV:"preview"},now),null);
  assert.equal(setupConfig({...env,TIMEX_OWNER_SETUP_TOKEN:"wrong"},now),null);
  assert.equal(setupConfig(env,now+3600001),null);
});
test("real schema: token, fixed email, OTP, password hashing, one owner and replay closure",async t=>{
  const db=fixture(t);let code,sendCount=0;const deliver=async(email,otp,channel)=>{assert.equal(email,cfg.email);assert.equal(channel,"email");sendCount++;code=otp;};
  await assert.rejects(startSetup(db,cfg,{token:"b".repeat(64)},deliver,now),{status:403});assert.equal(sendCount,0);
  const {challenge}=await startSetup(db,cfg,{token:secret,email:"attacker@example.invalid"},deliver,now);
  const data={token:secret,challenge,code,password};
  assert.throws(()=>finishSetup(db,cfg,{...data,code:code==="123456"?"123457":"123456"},now),{status:401});
  assert.equal(db.prepare("SELECT count FROM rate_limits WHERE key LIKE 'owner-setup:v1:challenge:%'").get().count,1);
  assert.throws(()=>finishSetup(db,cfg,{...data,password:"short"},now),{status:400});
  assert.equal(finishSetup(db,cfg,data,now).employeeId,"TX-OWNER");
  const row=db.prepare("SELECT * FROM employees").get();assert.equal(row.role,"owner");assert.equal(row.otp_destination,cfg.email);assert.ok(verifyPassword(password,row.password_hash));assert.notEqual(row.password_hash,password);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM rate_limits").get().n,0);
  assert.throws(()=>finishSetup(db,cfg,data,now),{status:410});
  await assert.rejects(startSetup(db,cfg,{token:secret},deliver,now),{status:410});
});
test("expired, replaced, failed delivery, five failed attempts and durable send limit",async t=>{
  const db=fixture(t);let code;const deliver=async(_e,c)=>{code=c;};
  await assert.rejects(startSetup(db,cfg,{token:secret},async()=>{throw Error("provider");},now),{status:503});
  let {challenge}=await startSetup(db,cfg,{token:secret},deliver,now);
  assert.throws(()=>finishSetup(db,cfg,{token:secret,challenge,code,password},now+300001),{status:401});
  const old=challenge;({challenge}=await startSetup(db,cfg,{token:secret},deliver,now+1));
  assert.throws(()=>finishSetup(db,cfg,{token:secret,challenge:old,code,password},now+1),{status:401});
  await assert.rejects(startSetup(db,cfg,{token:secret},deliver,now+2),{status:429});
  for(let i=0;i<5;i++)assert.throws(()=>finishSetup(db,cfg,{token:secret,challenge,password,code:code==="111111"?"222222":"111111"},now+2),{status:401});
  assert.throws(()=>finishSetup(db,cfg,{token:secret,challenge,password,code},now+3),{status:401});
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees").get().n,0);
});
test("existing employee closes bootstrap, including when no owner exists",async t=>{
  const db=fixture(t);db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES(?,?,?,?,?)").run("LEGACY","Legacy","invalid","legacy@example.invalid","staff");
  await assert.rejects(startSetup(db,cfg,{token:secret},async()=>assert.fail(),now),{status:410});
});
test("routing and HTTP security, no token in HTML",async t=>{
  const db=fixture(t);const origin="https://time.example";const call=async(method,path,headers={},body)=>{
    let result={};const res={writeHead(status,headers){Object.assign(result,{status,headers});},end(body){result.body=body;}};
    await handleOwnerSetup({method,headers,body},res,db,origin,path,env,async()=>assert.fail());return result;
  };
  assert.ok(config.rewrites.some(r=>r.source==="/owner-setup"));assert.ok(config.rewrites.some(r=>r.source==="/owner-setup.js"));
  const page=await call("GET","/api/owner-setup-page");assert.equal(page.status,200);assert.ok(!page.body.includes(secret));assert.equal(page.headers["Cache-Control"],"private, no-store");
  assert.equal((await call("POST","/api/owner-setup/start",{"content-type":"application/json",origin:"https://evil.example"},{token:secret})).status,403);
  assert.equal((await call("POST","/api/owner-setup/start",{"content-type":"application/json",origin},{token:"bad"})).status,403);
});
