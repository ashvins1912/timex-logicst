import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';
import {calculateBooking,operationsRoutes} from '../apps/api/src/routes/operations.js';

test('exact paise calculations for NAG, weight and fixed-rate freight',()=>{
 const base={nag:7,weightKg:'2.005',rate:'10.00',otherCharges:'2.15'};
 assert.equal(calculateBooking({...base,rateMode:'NAG'}).total,7215);
 assert.equal(calculateBooking({...base,rateMode:'WEIGHT'}).total,2220);
 assert.equal(calculateBooking({...base,rateMode:'FIXED'}).total,1215);
 assert.equal(calculateBooking({...base,weightKg:'0.005',rate:'1.00',otherCharges:'0',rateMode:'WEIGHT'}).total,1);
 assert.throws(()=>calculateBooking({...base,rateMode:'WEIGHT',weightKg:'0'}),/Weight/);
 assert.throws(()=>calculateBooking({...base,rateMode:'NAG',rate:'1.001'}),/Invalid rate/);
 assert.throws(()=>calculateBooking({...base,rateMode:'NAG',nag:-1}),/Invalid NAG/);
 assert.throws(()=>calculateBooking({...base,rateMode:'NAG',nag:1000000,rate:'10000000'}),/exceeds/);
});

test('master permissions, transactional company numbering, duplicate-safe sync, booking approvals and dashboard',async t=>{
 const db=openDb(':memory:');
 db.prepare("INSERT INTO branches(id,code,name,city,state) VALUES(1,'JBP','Jabalpur','Jabalpur','MP')").run();
 db.prepare("INSERT INTO branches(id,code,name,city,state) VALUES(2,'RPR','Raipur','Raipur','CG')").run();
 const insert=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 const password='StrongPassword123', hash=hashPassword(password);
 insert.run('OWNER','Owner',hash,'owner@example.com','owner',null);
 insert.run('ADMIN','Admin',hash,'admin@example.com','admin',1);
 insert.run('STAFF1','Staff 1',hash,'staff1@example.com','staff',1);
 insert.run('STAFF2','Staff 2',hash,'staff2@example.com','staff',2);
 // Existing consignments must not be overwritten or renumbered.
 db.prepare("INSERT INTO consignments VALUES(1,125,1,'2026-12-16','Old City',2,3000,10000,'Booked')").run();
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const origin='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie){const r=await fetch(origin+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(employeeId){const a=await req('login',{employeeId,password});assert.equal(a.status,200);const b=await req('verify',{challenge:a.data.challenge,code:otp});assert.equal(b.status,200);return b.cookie;}
 const owner=await login('OWNER'),admin=await login('ADMIN'),staff=await login('STAFF1'),staff2=await login('STAFF2');
 const p=(branchId,code,name,active=true)=>({branchId,code,name,city:'Test city',address:'Test address',phone:'',gstin:'',active});
 const v=(branchId,registration,active=true)=>({branchId,registration,vehicleType:'Pickup',capacityKg:'1700.000',active});
 let r=await req('parties',p(1,'P1','Consignor'),admin);assert.equal(r.status,200);const p1=r.data.record.id;
 r=await req('parties',p(1,'P2','Consignee'),owner);assert.equal(r.status,200);const p2=r.data.record.id;
 r=await req('parties',p(2,'P1','Other consignor'),owner);assert.equal(r.status,200);const p3=r.data.record.id;
 r=await req('parties',p(2,'P2','Other consignee'),owner);const p4=r.data.record.id;
 assert.equal((await req('parties',p(1,'p1','Duplicate'),admin)).status,409);
 assert.equal((await req('parties',p(2,'P5','Forbidden'),admin)).status,403);
 assert.equal((await req('parties',p(1,'P5','Forbidden'),staff)).status,403);
 assert.equal((await req('parties/'+p3,p(2,'P1','Forbidden'),admin)).status,403);
 assert.equal((await req('parties',undefined,staff)).data.records.length,2);
 assert.equal((await req('parties',undefined,owner)).data.records.length,4);
 r=await req('vehicles',v(1,'MP-20 AB 1234'),admin);assert.equal(r.status,200);const vehicle=r.data.record.id;
 assert.equal((await req('vehicles',v(2,'MP20AB1234'),owner)).status,409);
 assert.equal((await req('vehicles',v(1,'MP20CD1111'),staff)).status,403);
 r=await req('booking-context',undefined,staff);assert.deepEqual(r.data.parties.map(x=>x.id).sort(),[p1,p2]);assert.equal(r.data.vehicles.length,1);assert.equal(r.data.branches.length,1);
 const draft=(changes={})=>({clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:p1,consigneeId:p2,vehicleId:vehicle,destination:'Indore',goods:'Boxes',nag:4,weightKg:'10.125',rate:'25.00',otherCharges:'5.00',rateMode:'NAG',paymentMode:'PAID',...((changes.paymentMode??'PAID')==='PAID'?{paymentStatus:'CASH'}:{}),...changes});
 const a=draft(),b=draft({branchId:2,consignorId:p3,consigneeId:p4,vehicleId:null,rateMode:'WEIGHT',paymentMode:'TO-PAY'}),c=draft({rateMode:'FIXED',paymentMode:'PAID',rate:'100.75'});
 assert.equal((await req('bookings',a)).status,401);
 assert.equal((await req('bookings',draft({consigneeId:p3}),staff)).status,409);
 assert.equal((await req('bookings',b,staff)).status,403);
 assert.equal((await req('bookings',draft({paymentMode:'INVALID'}),staff)).status,400);
 assert.equal((await req('bookings',draft({rate:'-1'}),staff)).status,400);
 const all=await Promise.all([req('bookings',a,staff),req('bookings',b,staff2),req('bookings',c,admin)]);
 for(const x of all)assert.equal(x.status,200,JSON.stringify(x.data));
 const numbers=all.map(x=>x.data.booking.bilty_no).sort((x,y)=>x-y);assert.deepEqual(numbers,[126,127,128]);
 assert.equal(all[0].data.booking.amount_paise,10500);assert.equal(all[1].data.booking.amount_paise,25813);assert.equal(all[2].data.booking.amount_paise,10575);
 const same=await Promise.all([req('bookings',a,staff),req('bookings',a,staff)]);for(const x of same){assert.equal(x.status,200);assert.equal(x.data.replayed,true);assert.equal(x.data.booking.bilty_no,all[0].data.booking.bilty_no);}
 assert.equal((await req('bookings',{...a,goods:'Different'},staff)).status,409);
 assert.equal((await req('bookings',{...a,paymentStatus:'UPI'},staff)).status,409);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM staff_collections WHERE consignment_id=?').get(all[0].data.booking.id).n,1);
 assert.equal((await req('bookings',a,admin)).status,409);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM consignments').get().n,4);
 // Deactivated master blocks new bookings but a retry of an already synced booking still acknowledges the original.
 await req('parties/'+p1,p(1,'P1','Consignor',false),admin);
 assert.equal((await req('bookings',draft(),staff)).status,409);
 assert.equal((await req('bookings',a,staff)).data.replayed,true);
 await req('parties/'+p1,p(1,'P1','Consignor renamed'),admin);
 const id=all[0].data.booking.id;
 assert.equal(JSON.parse((await req('bookings',undefined,staff)).data.bookings.find(x=>x.id===id).consignor_snapshot).name,'Consignor');
 assert.equal((await req('bookings?branch=2',undefined,staff)).status,403);
 assert.equal((await req('bookings',undefined,staff2)).data.bookings.length,1);
 // Server-side exact filters are evaluated before the page limit and branch scope cannot be bypassed.
 const found=await req('bookings?bilty=000'+all[0].data.booking.bilty_no,undefined,staff);
 assert.equal(found.status,200);assert.equal(found.data.total,1);assert.equal(found.data.bookings[0].id,id);
 const inaccessible=await req('bookings?bilty='+all[1].data.booking.bilty_no,undefined,staff);
 assert.equal(inaccessible.status,200);assert.equal(inaccessible.data.total,0);assert.equal(inaccessible.data.summary.nag,0);
 const paid=await req('bookings?payment=PAID&date='+all[0].data.booking.booked_on,undefined,staff);
 assert.equal(paid.data.total,2);assert.equal(paid.data.summary.nag,8);assert.equal(paid.data.summary.paid_paise,21075);assert.equal(paid.data.summary.to_pay_paise,0);
 const toPay=await req('bookings?payment=TO-PAY&status=Booked',undefined,owner);
 assert.equal(toPay.data.total,1);assert.equal(toPay.data.summary.to_pay_paise,25813);
 for(const query of ['bilty=1e%2B3','bilty=0','date=2026-02-30','payment=OTHER','status=UNKNOWN','page=0','pageSize=251'])assert.equal((await req('bookings?'+query,undefined,staff)).status,400,query);
 const pages=await req('bookings?page=2&pageSize=2',undefined,owner);assert.equal(pages.data.total,4);assert.equal(pages.data.page,2);assert.equal(pages.data.pages,2);assert.equal(pages.data.bookings.length,2);

 // PAID collection is already recorded: package details can change, but its money cannot silently change.
 const proposal={...a,expectedRevision:1,reason:'Correct package count',nag:6,goods:'Corrected boxes',rateMode:'FIXED',rate:'100.00'};
 r=await req('bookings/'+id+'/edits',proposal,staff);assert.equal(r.status,200);const request=r.data.requestId;
 assert.equal(db.prepare('SELECT nag FROM consignments WHERE id=?').get(id).nag,4);
 assert.equal((await req('bookings/'+id+'/edits',proposal,staff)).status,409);
 assert.equal((await req('booking-edits/'+request+'/decision',{decision:'approved'},admin)).status,403);
 assert.equal((await req('booking-edits',undefined,staff2)).data.requests.length,0);
 assert.equal((await req('booking-edits/'+request+'/decision',{decision:'approved'},owner)).status,200);
 assert.equal(db.prepare('SELECT nag FROM consignments WHERE id=?').get(id).nag,6);
 assert.equal(db.prepare('SELECT amount_paise FROM consignments WHERE id=?').get(id).amount_paise,10500);
 assert.equal(db.prepare('SELECT revision FROM booking_details WHERE consignment_id=?').get(id).revision,2);
 assert.equal((await req('booking-edits/'+request+'/decision',{decision:'approved'},owner)).status,409);
 assert.equal((await req('bookings',a,staff)).data.booking.bilty_no,all[0].data.booking.bilty_no);
 assert.equal((await req('bookings/'+id+'/edits',proposal,staff)).status,409);
 r=await req('bookings/'+id+'/edits',{...proposal,expectedRevision:2,nag:9},staff);assert.equal(r.status,200);
 assert.equal((await req('booking-edits/'+r.data.requestId+'/decision',{decision:'rejected'},owner)).status,200);
 assert.equal(db.prepare('SELECT nag FROM consignments WHERE id=?').get(id).nag,6);
 assert.equal((await req('dashboard',undefined,owner)).data.totals.total,4);
 assert.equal((await req('dashboard',undefined,staff2)).data.totals.total,1);
 assert.equal((await fetch(origin+'/operations-client.js')).status,200);
 const html=await (await fetch(origin+'/')).text();assert.match(html,/id="operations-page"/);assert.match(html,/operations-client.js/);
});

test('older bilties remain searchable outside the latest 250 and pages keep branch scope',()=>{
 const db=openDb(':memory:');
 try {
  db.exec("INSERT INTO branches(id,code,name) VALUES(1,'A','Branch A'),(2,'B','Branch B')");
  const insert=db.prepare("INSERT INTO consignments(bilty_no,branch_id,booked_on,destination,nag,weight_grams,amount_paise,status) VALUES(?,?,?,?,?,?,?,?)");
  for(let i=1;i<=320;i++)insert.run(i,1,'2026-12-15','Old sample',1,0,100,'Booked');
  insert.run(999,2,'2026-12-15','Private branch',5,0,500,'Delivered');
  const staff={role:'staff',branch_id:1};
  const lookup=(query,a=staff)=>operationsRoutes(db,a,'/api/bookings','GET',null,new URL('http://localhost/api/bookings?'+query));
  const last=lookup('');assert.equal(last.bookings.length,250);assert.equal(last.total,320);assert(!last.bookings.some(x=>x.bilty_no===1));
  const old=lookup('bilty=00001');assert.equal(old.total,1);assert.equal(old.bookings[0].bilty_no,1);
  const page=lookup('page=7&pageSize=50&date=2026-12-15');assert.equal(page.total,320);assert.equal(page.bookings.length,20);assert.equal(page.summary.nag,320);
  assert.equal(lookup('page=999&pageSize=50').page,7);
  assert.equal(lookup('bilty=999').total,0);assert.equal(lookup('bilty=999',{role:'owner'}).total,1);
  assert.throws(()=>lookup('branch=2'),/permission/);
  assert.equal(lookup('date=2026-12-16').total,0);assert.equal(lookup('status=Pending',{role:'owner'}).total,320);assert.equal(lookup('status=Delivered',{role:'owner'}).total,1);
 }finally{db.close();}
});

test('courier series are owner-configured, concurrent and idempotent, preserve regular series and skip occupied numbers',async t=>{
 const db=openDb(':memory:');
 db.exec("INSERT INTO branches(id,code,name) VALUES(1,'JBP','Jabalpur'),(2,'RPR','Raipur')");
 const hash=hashPassword('StrongPassword123');
 const ins=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 ins.run('OWNER','Owner',hash,'owner@example.test','owner',null);
 ins.run('STAFF1','Staff One',hash,'first@example.test','staff',1);
 ins.run('STAFF2','Staff Two',hash,'second@example.test','staff',1);
 ins.run('STAFF3','Other Branch',hash,'third@example.test','staff',2);
 db.exec("INSERT INTO parties(id,branch_id,code,name,city) VALUES(1,1,'A','Courier','Test'),(2,1,'B','Receiver','Test'),(3,2,'A','Courier','Test'),(4,2,'B','Receiver','Test')");
 db.exec("INSERT INTO consignments VALUES(1,125,1,'2026-12-16','City',1,1000,0,'Booked'),(2,810300013,1,'2026-12-16','City',1,1000,0,'Booked')");
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(employeeId){const a=await req('login',{employeeId,password:'StrongPassword123'});assert.equal(a.status,200);const b=await req('verify',{challenge:a.data.challenge,code:otp});assert.equal(b.status,200);return b.cookie;}
 const owner=await login('OWNER'),staff1=await login('STAFF1'),staff2=await login('STAFF2'),staff3=await login('STAFF3');
 const draft=(changes={})=>({clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:1,consigneeId:2,destination:'Test city',goods:'Boxes',nag:2,weightKg:'3.500',paymentMode:'COURIER',courierFamily:'BLUE DART',...changes});
 assert.equal((await req('bookings',draft(),staff1)).status,409);
 const genericOther=draft({branchId:2,consignorId:3,consigneeId:4,courierFamily:'OTHER'});
 const gOther=await req('bookings',genericOther,staff3);assert.equal(gOther.status,200,JSON.stringify(gOther.data));assert.equal(gOther.data.booking.bilty_no,126);assert.equal(gOther.data.booking.courier_family,null);
 assert.equal((await req('bookings',genericOther,staff3)).data.replayed,true);
 const generic=draft({courierFamily:'OTHER'});const genericFirst=await req('bookings',generic,staff1);assert.equal(genericFirst.status,200,JSON.stringify(genericFirst.data));assert.equal(genericFirst.data.booking.bilty_no,127);assert.equal(genericFirst.data.booking.amount_paise,0);assert.equal(genericFirst.data.booking.courier_family,null);
 const ge=await req('bookings/'+genericFirst.data.booking.id+'/edits',{...generic,weightKg:'4',expectedRevision:1,reason:'Correct generic courier weight'},staff1);
 assert.equal(ge.status,200,JSON.stringify(ge.data));assert.equal((await req('booking-edits/'+ge.data.requestId+'/decision',{decision:'approved'},owner)).status,200);
 assert.equal((await req('bookings?bilty=127',undefined,staff1)).data.bookings[0].courier_family,null);
 assert.equal((await req('bookings/'+genericFirst.data.booking.id+'/edits',{...generic,courierFamily:'DTDC',expectedRevision:2,reason:'Bad family change'},staff1)).status,409);

 assert.equal((await req('courier-lanes',{employeeId:'STAFF1',lane:3},staff1)).status,403);
 assert.equal((await req('courier-lanes',{employeeId:'STAFF1',lane:3},owner)).status,200);
 assert.equal((await req('courier-lanes',{employeeId:'STAFF2',lane:3},owner)).status,409);
 assert.equal((await req('courier-lanes',{employeeId:'STAFF1',lane:4},owner)).status,409);
 assert.equal((await req('courier-lanes',{employeeId:'STAFF2',lane:6},owner)).status,200);
 assert.equal((await req('booking-context',undefined,staff1)).data.courierLane,3);
 db.exec("INSERT INTO parties(id,branch_id,code,name,city) VALUES(5,1,'BD','BLUE DART','Test')");
 assert.equal((await req('bookings',draft({consignorId:5,courierFamily:'OTHER'}),staff1)).status,409);

 assert.equal((await req('courier-lanes',undefined,staff1)).status,403);
 assert.equal((await req('bookings',draft({courierFamily:'INVALID'}),staff1)).status,400);
 assert.equal((await req('bookings',draft({weightKg:'0'}),staff1)).status,400);
 const a=draft(),b=draft(),c=draft();
 const result=await Promise.all([req('bookings',a,staff1),req('bookings',b,staff1),req('bookings',c,staff1),req('bookings',a,staff1)]);
 for(const x of result)assert.equal(x.status,200,JSON.stringify(x.data));
 assert.deepEqual([...new Set(result.map(x=>x.data.booking.bilty_no))].sort((a,b)=>a-b),[810300014,810300015,810300016]);
 assert.equal(result[0].data.booking.id,result[3].data.booking.id);
 assert.equal(result.filter(x=>x.data.replayed).length,1);
 assert.equal(result[0].data.booking.amount_paise,0);
 const pdf=await fetch(base+'/api/bilties/'+result[0].data.booking.bilty_no+'/pdf?format=a5',{headers:{Cookie:staff1}});
 assert.equal(pdf.status,200);assert.equal(pdf.headers.get('content-type'),'application/pdf');assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');

 assert.equal((await req('bookings',{...a,courierFamily:'DTDC'},staff1)).status,409);
 for(const [family,number] of [['BLUE DART RTO',820300001],['DTDC',830300001],['DTDC RTO',840300001]]){
  const r=await req('bookings',draft({courierFamily:family}),staff1);assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.booking.bilty_no,number);
 }
 assert.equal((await req('bookings',draft(),staff2)).data.booking.bilty_no,810600001);
 const reg=await req('bookings',draft({paymentMode:'PAID',paymentStatus:'CASH',courierFamily:undefined,rateMode:'FIXED',rate:'10',otherCharges:'0'}),staff1);
 assert.equal(reg.status,200,JSON.stringify(reg.data));assert.equal(reg.data.booking.bilty_no,128);
 const found=await req('bookings?payment=COURIER',undefined,staff1);assert.equal(found.data.total,8);assert.equal(found.data.summary.paid_paise,0);
 const denied=await req('bookings?bilty=810300014',undefined,staff3);assert.equal(denied.data.total,0);
 const edit=await req('bookings/'+result[0].data.booking.id+'/edits',{...a,courierFamily:'DTDC',reason:'change family',expectedRevision:1},staff1);assert.equal(edit.status,409);
 assert.equal(db.prepare('SELECT COUNT(DISTINCT bilty_no) n FROM consignments').get().n,db.prepare('SELECT COUNT(*) n FROM consignments').get().n);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});
