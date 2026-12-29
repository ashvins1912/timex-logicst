import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {openDb,hashPassword} from "../packages/db/src/db.js";
import {makeServer} from "../apps/api/src/server.js";
import {idempotentMutation} from "../apps/api/src/services/idempotency.js";
import {createRequestClient,createBookingWriter} from "../apps/api/public/request-client.js";
import {mappingStatus,reconcilePending} from "../packages/db/src/seed/reconcile.js";
import {verifyReleaseSchema} from "../packages/db/src/cloud/release-schema.js";
import {sql} from "../packages/db/src/cloud/sql.js";
const owner={id:"OWNER",role:"owner",branch_id:null,location_restricted:0};
function setup(){
 const db=openDb(":memory:");
 db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES('OWNER','Owner',?,'owner@example.invalid','owner',NULL)").run(hashPassword("ExamplePassword123!"));
 db.prepare("INSERT INTO branches(id,code,name,city,state) VALUES(1,'JBP','Jabalpur','Jabalpur','MP')").run();
 db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES('STAFF','Staff',?,'staff@example.invalid','staff',1)").run(hashPassword("ExamplePassword123!"));
 db.prepare("INSERT INTO parties(id,branch_id,code,name,city) VALUES(1,1,'F','From','Jabalpur'),(2,1,'T','To','Jabalpur')").run();
 return db;
}
test("atomic idempotency: duplicate/reordered keys replay, mismatch fails, failed writes roll back",()=>{
 const db=setup(),key=randomUUID();
 const work=store=>{store.exec("BEGIN IMMEDIATE");const row=store.prepare("INSERT INTO branches(code,name) VALUES('NEW','New')").run();store.exec("COMMIT");return {id:row.lastInsertRowid};};
 const a=idempotentMutation(db,owner,"/api/branches",{a:1,b:2},key,"secret",work);
 assert.deepEqual(idempotentMutation(db,owner,"/api/branches",{b:2,a:1},key,"secret",()=>{throw Error("must not rerun");}),a);
 assert.throws(()=>idempotentMutation(db,owner,"/api/branches",{a:2},key,"secret",work),{status:409});
 assert.equal(db.prepare("SELECT count(*) n FROM branches WHERE code='NEW'").get().n,1);
 assert.throws(()=>idempotentMutation(db,owner,"/api/branches",{x:1},randomUUID(),"secret",store=>{
  store.exec("BEGIN");store.prepare("INSERT INTO branches(code,name) VALUES('BAD','Bad')").run();store.exec("ROLLBACK");throw Error("failed");
 }),/failed/);
 assert.equal(db.prepare("SELECT count(*) n FROM branches WHERE code='BAD'").get().n,0);
 assert.equal(db.prepare("SELECT count(*) n FROM api_mutations").get().n,1);
 db.close();
});
test("real authenticated HTTP creation replays with same key and rejects changed payload",async t=>{
 const db=setup();let otp;
 const server=makeServer({db,otpSecret:"test-secret",deliverOtp:async(_,code)=>{otp=code;}});
 await new Promise(r=>server.listen(0,"127.0.0.1",r));t.after(()=>new Promise(r=>server.close(r)));
 const base="http://127.0.0.1:"+server.address().port+"/api/";
 const post=(path,data,cookie,key)=>fetch(base+path,{method:"POST",headers:{"Content-Type":"application/json",...(cookie?{Cookie:cookie}:{}),...(key?{"Idempotency-Key":key}:{})},body:JSON.stringify(data)});
 const login=await post("login",{employeeId:"OWNER",password:"ExamplePassword123!"});
 const session=await post("verify",{challenge:(await login.json()).challenge,code:otp});
 assert.equal(session.status,200);
 const cookie=session.headers.get("set-cookie").split(";")[0],key=randomUUID();
 const payload={code:"PNEW",name:"New Party",city:"Jabalpur",branchId:1,address:"",phone:"",gstin:"",active:true};
 const rs=await Promise.all([post("parties",payload,cookie,key),post("parties",payload,cookie,key)]);
 assert.deepEqual(rs.map(r=>r.status),[200,200]);assert.deepEqual(rs.map(r=>r.headers.get("X-TimeX-DB-Commit")),[key,key]);const [x,y]=await Promise.all(rs.map(r=>r.json()));assert.equal(x.record.id,y.record.id);
 const conflict=await post("parties",{...payload,name:"Different"},cookie,key);
 assert.equal(conflict.status,409);assert.equal(conflict.headers.get("X-TimeX-DB-Commit"),null);
 assert.equal((await post("parties",payload,cookie,"bad")).status,400);
 assert.equal(db.prepare("SELECT count(*) n FROM parties WHERE code='PNEW'").get().n,1);
 // Independently authenticated read-side client must observe the committed update and deactivation.
 const staffLogin=await post("login",{employeeId:"STAFF",password:"ExamplePassword123!"});
 const staffSession=await post("verify",{challenge:(await staffLogin.json()).challenge,code:otp});
 const staffCookie=staffSession.headers.get("set-cookie").split(";")[0];
 const get=(path,c=staffCookie,headers={})=>fetch(base+path,{headers:{Cookie:c,...headers}});
 const etag=(await get("me")).headers.get("etag");
 assert.equal((await get("me",staffCookie,{"If-None-Match":etag})).status,304);
 const updateKey=randomUUID(),updated={...payload,name:"Updated Party"};
 const u=await post("parties/"+x.record.id,updated,cookie,updateKey);
 assert.equal(u.status,200);assert.equal(u.headers.get("X-TimeX-DB-Commit"),updateKey);
 assert.equal(db.prepare("SELECT name FROM parties WHERE id=?").get(x.record.id).name,updated.name);
 assert.equal((await get("me",staffCookie,{"If-None-Match":etag})).status,200);
 assert.equal((await (await get("parties")).json()).records.find(r=>r.id===x.record.id).name,updated.name);
 const deactivateKey=randomUUID(),deactivated=await post("parties/"+x.record.id,{...updated,active:false},cookie,deactivateKey);
 assert.equal(deactivated.status,200);assert.equal(deactivated.headers.get("X-TimeX-DB-Commit"),deactivateKey);
 assert.equal(Number(db.prepare("SELECT active FROM parties WHERE id=?").get(x.record.id).active),0);
 assert.equal(Number((await (await get("parties")).json()).records.find(r=>r.id===x.record.id).active),0);
 // A response lost after the DB commit must not create another booking on retry.
 let lose=true;
 const client=createRequestClient({fetcher:async(path,opts)=>{const r=await fetch(base+path.slice(5),{...opts,headers:{...opts.headers,Cookie:cookie}});if(lose&&path==="/api/bookings"){lose=false;await r.text();throw Error("response lost after database commit");}return r;}});
 const writer=createBookingWriter({request:client.request});
 const booking={branchId:1,consignorId:1,consigneeId:2,vehicleId:null,destination:"Sidhi",goods:"Box",nag:1,weightKg:"2.000",rateMode:"FIXED",rate:"50.00",otherCharges:"0.00",paymentMode:"TO-PAY"};
 await assert.rejects(writer.save("OWNER",booking),/not confirmed/);
 assert.equal(db.prepare("SELECT count(*) n FROM consignments").get().n,1);
 assert.equal(writer.pending("OWNER"),true);
 const saved=await writer.retry("OWNER");assert.ok(saved.booking.bilty_no);
 assert.equal(db.prepare("SELECT count(*) n FROM consignments").get().n,1);
 assert.equal(writer.pending("OWNER"),false);
 const readback=await (await get("bookings")).json();assert.ok(readback.bookings.some(b=>b.id===saved.booking.id));
 // Real hard delete: authorized session revocation must persist in DB before success.
 const revokeKey=randomUUID();const revoked=await post("security/sessions/revoke",{employeeId:"STAFF",confirm:true},cookie,revokeKey);
 assert.equal(revoked.status,200);assert.equal(revoked.headers.get("X-TimeX-DB-Commit"),revokeKey);
 assert.equal(db.prepare("SELECT count(*) n FROM sessions WHERE employee_id='STAFF'").get().n,0);
 assert.equal((await get("me")).status,401);
});
test("client deduplicates concurrent reads and keeps request key on ambiguous retry",async ()=>{
 const calls=[];let fail=true;
 const c=createRequestClient({fetcher:async(path,opts)=>{calls.push([path,opts]);if(opts.method==="POST"&&fail){fail=false;throw Error("network");}return Response.json({id:1},{headers:opts.method==="POST"?{"X-TimeX-DB-Commit":opts.headers["Idempotency-Key"]}:{}});}});
 await Promise.all([c.request("branches"),c.request("branches")]);assert.equal(calls.length,1);
 await assert.rejects(c.request("parties",{name:"X"}),/interrupted/);await c.request("parties",{name:"X"});
 assert.equal(calls[1][1].headers["Idempotency-Key"],calls[2][1].headers["Idempotency-Key"]);
 await c.request("parties",{name:"X"});assert.notEqual(calls[2][1].headers["Idempotency-Key"],calls[3][1].headers["Idempotency-Key"]);
});
test("reconciliation activates only unambiguous pending records and preserves archive/financial history",()=>{
 const db=setup();
 const insert=db.prepare(`INSERT INTO workbook_bookings(booking_id,bilty_no,booking_date,from_party,to_party,source_station,booked_by_email,destination,nag,weight_kg,payment_type,amount_paise,delivery_status,item_type,raw_json)
 VALUES(?,?,'2026-12-20','From','To',?,'staff@example.invalid','Sidhi',1,2,'TO-PAY',5000,?,'Box','{}')`);
 insert.run("a","00101","Jabalpur","Pending");insert.run("b","00102","","Pending");insert.run("c","00103","Jabalpur","Delivered");insert.run("d","00104","Jabalpur","Pending");insert.run("e","00104","Jabalpur","Pending");
 const before=mappingStatus(db);assert.equal(before.readyPending,1);assert.equal(before.onHold,4);
 const result=reconcilePending(db,owner,{activate:true});assert.equal(result.activatedNow,1);assert.equal(result.linked,1);assert.equal(result.onHold,4);
 assert.equal(db.prepare("SELECT bilty_no FROM consignments").get().bilty_no,"00101");
 assert.equal(db.prepare("SELECT COUNT(*) n FROM workbook_bookings").get().n,5);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM staff_collections").get().n,0);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM delivery_records").get().n,0);
 assert.equal(reconcilePending(db,owner,{activate:true}).activatedNow,0);
 assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
 db.close();
});
test("PostgreSQL preserves API camel-case aliases",()=>assert.match(sql("SELECT COUNT(*) AS totalBookings FROM workbook_bookings"),/AS "totalBookings"/));

test("client fails closed without commit proof and never refreshes on failed writes",async()=>{
 const ids=[],changes=[];let response="no-proof";
 const client=createRequestClient({onMutation:p=>changes.push(p),fetcher:async(_,o)=>{ids.push(o.headers["Idempotency-Key"]);return Response.json({ok:true},{status:response==="error"?503:200,headers:response==="committed"?{"X-TimeX-DB-Commit":ids.at(-1)}:{}});}});
 await assert.rejects(client.request("parties",{name:"A"}),{unconfirmed:true});assert.equal(changes.length,0);
 response="error";await assert.rejects(client.request("parties",{name:"A"}),{unconfirmed:true});assert.equal(changes.length,0);
 response="committed";await client.request("parties",{name:"A"});assert.deepEqual(changes,["parties"]);assert.equal(new Set(ids).size,1);
});
test("read started before committed write is reloaded, not rendered stale",async()=>{
 let resume,reads=0;
 const client=createRequestClient({fetcher:async(_,o)=>{
  if(o.method==="POST")return Response.json({ok:true},{headers:{"X-TimeX-DB-Commit":o.headers["Idempotency-Key"]}});
  if(++reads===1)return new Promise(r=>{resume=()=>r(Response.json({value:"old"}));});
  return Response.json({value:"new"});
 }});
 const old=client.request("parties");await client.request("parties",{name:"new"});resume();assert.deepEqual(await old,{value:"new"});assert.equal(reads,2);
});
test("direct booking writer keeps the same client ID and capture time, blocks different payload until confirmed",async()=>{
 const attempts=[];let fail=true;
 const writer=createBookingWriter({request:async(path,payload)=>{assert.equal(path,"bookings");attempts.push(payload);if(fail)throw Object.assign(Error("offline"),{unconfirmed:true});return {booking:{id:1,bilty_no:"00001"}};}});
 await assert.rejects(writer.save("A",{goods:"box"}),/offline/);
 await assert.rejects(writer.save("A",{goods:"other"}),/prior booking/);
 await assert.rejects(writer.retry("B"),/No unconfirmed/);
 fail=false;await writer.retry("A");assert.deepEqual(attempts[0],attempts[1]);assert.equal(writer.pending("A"),false);
 await writer.save("A",{goods:"box"});assert.notEqual(attempts[1].clientId,attempts[2].clientId);
});

test("production schema check refuses a mismatched or inaccessible database without writes",async()=>{
 const queries=[];const q=rows=>async sql=>{queries.push(sql);return {rows};};
 assert.equal(await verifyReleaseSchema(q([{version:33}])),33);
 await assert.rejects(verifyReleaseSchema(q([{version:32}])),/Release blocked/);
 await assert.rejects(verifyReleaseSchema(q([])),/Release blocked/);
 await assert.rejects(verifyReleaseSchema(async()=>{throw Error("secret database URL");}),/schema could not be verified/);
 assert.ok(queries.every(q=>q==="SELECT version FROM timex_meta"));
});
