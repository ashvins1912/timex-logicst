import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {openDb,hashPassword} from "../packages/db/src/db.js";
import {makeServer} from "../apps/api/src/server.js";
import {idempotentMutation} from "../apps/api/src/services/idempotency.js";
import {createRequestClient} from "../apps/api/public/request-client.js";
import {mappingStatus,reconcilePending} from "../packages/db/src/seed/reconcile.js";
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
 assert.deepEqual(rs.map(r=>r.status),[200,200]);const [x,y]=await Promise.all(rs.map(r=>r.json()));assert.equal(x.record.id,y.record.id);
 assert.equal((await post("parties",{...payload,name:"Different"},cookie,key)).status,409);
 assert.equal((await post("parties",payload,cookie,"bad")).status,400);
 assert.equal(db.prepare("SELECT count(*) n FROM parties WHERE code='PNEW'").get().n,1);
});
test("client deduplicates concurrent reads and keeps request key on ambiguous retry",async ()=>{
 const calls=[];let fail=true;
 const c=createRequestClient({fetcher:async(path,opts)=>{calls.push([path,opts]);if(opts.method==="POST"&&fail){fail=false;throw Error("network");}return {ok:true,status:200,json:async()=>({id:1})};}});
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
