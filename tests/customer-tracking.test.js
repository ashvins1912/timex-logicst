import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';

test('customer parcel tracking is exact, scoped, revocable, expiring and exposes only confirmed public status',async t=>{
 const db=openDb(':memory:'),password='TestStrongPassword123';
 db.exec(`INSERT INTO branches(id,code,name) VALUES(1,'HUB','Hub'),(2,'OTHER','Other');
 INSERT INTO parties(id,branch_id,code,name,city) VALUES(1,1,'A','Private sender','Hub'),(2,1,'B','Private recipient','Hub');
 INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'PRIVATE VEHICLE','Truck',1000000);`);
 const insert=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)'),hash=hashPassword(password);
 for(const [id,role,branch] of [['OWNER','owner',null],['STAFF','staff',1],['PEER','staff',1],['REMOTE','staff',2],['ACC','accountant',1]])insert.run(id,id,hash,id.toLowerCase()+'@example.com',role,branch);
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 const req=async(path,data,cookie)=>{const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0],cache:r.headers.get('cache-control')};};
 async function login(employeeId){const a=await req('login',{employeeId,password});assert.equal(a.status,200);const b=await req('verify',{challenge:a.data.challenge,code:otp});assert.equal(b.status,200);return b.cookie;}
 const owner=await login('OWNER'),peer=await login('PEER'),remote=await login('REMOTE'),acc=await login('ACC');
 let staff=await login('STAFF');
 const draft=destination=>({clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:1,consigneeId:2,vehicleId:null,destination,goods:'Private goods',nag:1,weightKg:'1',rate:'50',rateMode:'NAG',otherCharges:'0',paymentMode:'TO-PAY'});
 const book=async(d,cookie)=>{const r=await req('bookings',draft(d),cookie);assert.equal(r.status,200,JSON.stringify(r.data));return r.data.booking;};
 const own=await book('Not listed',staff),visible=await book('North Road',peer),hidden=await book('South Road',peer);
 // Imported legacy identifiers retain exact leading zeroes; no alias lookup.
 db.prepare("UPDATE consignments SET bilty_no='000123' WHERE id=?").run(visible.id);
 const config={name:'STAFF',role:'staff',branchId:1,active:true,otpDestination:'staff@example.com',locationMode:'selected',allowedLocations:['North Road']};
 assert.equal((await req('employees/STAFF',config,owner)).status,200);
 staff=await login('STAFF');
 const key=id=>'bookings/'+id+'/customer-access',issue=(id,rev,c)=>req(key(id),{action:'issue',expectedRevision:rev,confirm:true},c);
 assert.equal((await req(key(visible.id),undefined)).status,401);
 assert.equal((await issue(visible.id,0,remote)).status,404);
 assert.equal((await issue(visible.id,0,acc)).status,403);
 assert.equal((await issue(hidden.id,0,staff)).status,404);
 assert.equal((await issue(own.id,0,staff)).status,200);
 const issued=await issue(visible.id,0,staff);assert.equal(issued.status,200);assert.equal(issued.cache,'no-store');const code=issued.data.code;
 assert.match(code,/^[A-F0-9]{20}$/);assert.equal(issued.data.bilty,'000123');
 assert.notEqual(db.prepare('SELECT token_hash FROM customer_tracking_tokens WHERE consignment_id=?').get(visible.id).token_hash,code);
 const access=await req(key(visible.id),undefined,staff);assert.equal(access.data.active,true);assert.equal(access.data.code,undefined);
 assert.equal((await issue(visible.id,0,owner)).status,409);
 const track=(bilty,code)=>req('customer-track',{bilty,code});
 const bad=await track('000123','0'.repeat(20));assert.equal(bad.status,404);
 assert.deepEqual((await track('99999',code)).data,bad.data);
 assert.deepEqual((await track('123',code)).data,bad.data);
 const booked=await track('000123',code);assert.equal(booked.status,200);assert.equal(booked.cache,'no-store');
 assert.deepEqual(Object.keys(booked.data).sort(),['bilty','destination','status','updatedAt']);
 assert.equal(booked.data.status,'Booked / preparing dispatch');assert.equal(booked.data.destination,'North Road');
 const m=await req('manifests',{originBranchId:1,destinationBranchId:2,vehicleId:1,driverName:'Private driver',driverPhone:'',remarks:'',consignmentIds:[visible.id]},owner);assert.equal(m.status,200,JSON.stringify(m.data));
 const mid=m.data.manifest.id;
 for(const action of ['load','outscan'])assert.equal((await req('manifests/'+mid+'/'+action,{biltyNo:'000123'},owner)).status,200);
 assert.equal((await req('manifests/'+mid+'/dispatch',{},owner)).status,200);
 assert.equal((await track('000123',code)).data.status,'In transit');
 // No incoming-branch permission to share the origin's secret.
 assert.equal((await issue(visible.id,1,remote)).status,404);
 const date=new Date().toISOString();db.prepare('UPDATE manifest_items SET inscan_at=? WHERE consignment_id=?').run(date,visible.id);
 assert.equal((await track('000123',code)).data.status,'Received at branch – pending delivery');
 db.prepare("UPDATE consignments SET status='Delivered' WHERE id=?").run(visible.id);
 assert.equal((await track('000123',code)).data.status,'Delivered');
 const replacement=await issue(visible.id,1,owner);assert.equal(replacement.status,200);assert.notEqual(replacement.data.code,code);
 assert.equal((await track('000123',code)).status,404);
 assert.equal((await track('000123',replacement.data.code)).status,200);
 db.prepare('UPDATE customer_tracking_tokens SET expires=0 WHERE consignment_id=?').run(visible.id);
 assert.equal((await track('000123',replacement.data.code)).status,404);
 const next=await issue(visible.id,2,owner);assert.equal(next.status,200);
 assert.equal((await req(key(visible.id),{action:'revoke',expectedRevision:3,confirm:true},owner)).status,200);
 assert.equal((await track('000123',next.data.code)).status,404);
 for(let i=0;i<35;i++){const r=await track('99999',code);if(r.status===429)return;assert.equal(r.status,404);}
 assert.fail('public rate limit not enforced');
});
