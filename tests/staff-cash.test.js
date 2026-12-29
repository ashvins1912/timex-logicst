import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';
import {businessDate} from '../packages/shared/src/business-date.js';
test('staff cash reconciliation uses actual booking and delivery actors, recorded collection, separate deposit modes, scopes, drilldown and idempotent writes',async t=>{
 const db=openDb(':memory:');const b=db.prepare('INSERT INTO branches(id,code,name,city,state) VALUES(?,?,?,?,?)');
 b.run(1,'JBP','Origin','Origin','MP');b.run(2,'SHD','Destination','Destination','MP');
 const p=db.prepare('INSERT INTO parties(id,branch_id,code,name,city,address) VALUES(?,?,?,?,?,?)');
 p.run(1,1,'P1','Party 1','Origin','Address');p.run(2,1,'P2','Party 2','Destination','Address');
 db.prepare("INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'MP20AB1234','Pickup',100000)").run();
 const pass='SafePassword123',hash=hashPassword(pass),e=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 e.run('OWNER','Owner',hash,'o@example.test','owner',null);e.run('M1','Manager',hash,'m@example.test','admin',1);e.run('S1','Staff 1',hash,'s1@example.test','staff',1);e.run('S2','Staff 2',hash,'s2@example.test','staff',2);e.run('ACC','Accountant',hash,'a@example.test','accountant',1);
 let otp;const server=makeServer({db,deliverOtp:async(_,v)=>{otp=v;}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 async function req(path,payload,cookie){let r=await fetch(base+'/api/'+path,{method:payload===undefined?'GET':'POST',headers:{...(payload===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(payload===undefined?{}:{body:JSON.stringify(payload)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(employeeId){const r=await req('login',{employeeId,password:pass});assert.equal(r.status,200);const v=await req('verify',{challenge:r.data.challenge,code:otp});assert.equal(v.status,200);return v.cookie;}
 const owner=await login('OWNER'),mgr=await login('M1'),s1=await login('S1'),s2=await login('S2'),acc=await login('ACC');
 const ownerCtx=(await req('staff-cash/context',undefined,owner)).data;
 assert.equal(ownerCtx.canDeposit,true);assert.equal(ownerCtx.branches.length,2);
 const staffCtx=(await req('staff-cash/context',undefined,s1)).data;
 assert.equal(staffCtx.canDeposit,false);assert.deepEqual(staffCtx.employees.map(e=>e.id),['S1']);assert.deepEqual(staffCtx.branches.map(b=>b.id),[1]);
 const managerCtx=(await req('staff-cash/context',undefined,mgr)).data;
 assert.equal(managerCtx.canDeposit,true);assert.deepEqual(managerCtx.branches.map(b=>b.id),[1]);assert.equal(managerCtx.employees.some(e=>e.id==='S2'),false);
 assert.equal((await req('staff-cash/context',undefined,acc)).status,403);

 const draft=(mode,rate='100')=>({clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:1,consigneeId:2,vehicleId:null,destination:'Destination',goods:'Boxes',nag:1,weightKg:'1',rate,otherCharges:'0',rateMode:'FIXED',paymentMode:mode,...(mode==='PAID'?{paymentStatus:'CASH'}:{})});
 const book=async(mode,rate)=>{const r=await req('bookings',draft(mode,rate),s1);assert.equal(r.status,200,JSON.stringify(r.data));return r.data.booking;};
 const paid=await book('PAID','100'),missing=await book('PAID','70'),tp=await book('TO-PAY','200'),held=await book('TO-PAY','300'),credit=await book('CREDIT','20');
 assert.equal(paid.booking_payment_status,'CASH');
 // Represent one pre-feature migrated booking that has no historical receipt method.
 db.prepare("DELETE FROM staff_collections WHERE consignment_id=? AND phase='BOOKING'").run(missing.id);
 const before=db.prepare('SELECT COUNT(*) n FROM consignments').get().n;
 const noMethod=draft('PAID');delete noMethod.paymentStatus;
 assert.equal((await req('bookings',noMethod,s1)).status,400);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM consignments').get().n,before);
 const invalid=draft('PAID');invalid.paymentStatus='N/A';assert.equal((await req('bookings',invalid,s1)).status,400);
 const forbidden=draft('TO-PAY');forbidden.paymentStatus='UPI';assert.equal((await req('bookings',forbidden,s1)).status,400);
 const day=paid.booked_on,range='staff-cash?from='+day+'&to='+new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 assert.equal((await req(range,undefined)).status,401);assert.equal((await req(range,undefined,acc)).status,403);
 let r=await req(range,undefined,s1);assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.rows[0].unrecorded,1);assert.equal(r.data.rows[0].collection,10000);assert.equal(r.data.collections.length,2);
 const collect=(b,phase,mode,actualAmount,cookie)=>req('staff-cash/collections',{biltyNo:String(b.bilty_no),phase,mode,...(actualAmount===undefined?{}:{actualAmount})},cookie);
 assert.equal((await collect(paid,'BOOKING','CASH',undefined,s2)).status,403);
 assert.equal((await collect(paid,'BOOKING','SHOP CREDIT',undefined,s1)).status,400);
 assert.equal((await collect(paid,'BOOKING','CASH','99',s1)).status,409);
 assert.equal((await collect(credit,'BOOKING','CASH',undefined,s1)).status,409);
 assert.equal((await collect(tp,'DELIVERY','CASH','123',s1)).status,409);
 r=await collect(paid,'BOOKING','CASH',undefined,s1);assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.collection.amount_paise,10000);
 assert.equal((await collect(paid,'BOOKING','CASH',undefined,s1)).data.replayed,true);
 assert.equal((await collect(paid,'BOOKING','UPI',undefined,s1)).status,409);
 assert.throws(()=>db.prepare('UPDATE consignments SET amount_paise=1 WHERE id=?').run(paid.id),/prevents changing/);
 const manifest=(await req('manifests',{originBranchId:1,destinationBranchId:2,vehicleId:1,driverName:'Test driver',driverPhone:'9000000000',remarks:'',consignmentIds:[tp.id,held.id]},mgr)).data.manifest;
 assert.ok(manifest);
 for(const c of [tp,held]){assert.equal((await req('manifests/'+manifest.id+'/load',{biltyNo:c.bilty_no},s1)).status,200);assert.equal((await req('manifests/'+manifest.id+'/outscan',{biltyNo:c.bilty_no},s1)).status,200);}
 assert.equal((await req('manifests/'+manifest.id+'/dispatch',{},mgr)).status,200);
 for(const c of [tp,held]){assert.equal((await req('manifests/'+manifest.id+'/inscan',{biltyNo:c.bilty_no,nagReceived:1},s2)).status,200);
 const delivery={receiver:'Receiver',deliveredNag:1,note:'',podType:'image/png',podBase64:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWP4DwYMEAoAU7oL9W/sIDEAAAAASUVORK5CYII='};
 assert.equal((await req('tracking/'+c.bilty_no+'/deliver',delivery,s2)).status,400);
 assert.notEqual(db.prepare('SELECT status FROM consignments WHERE id=?').get(c.id).status,'Delivered');
 assert.equal(db.prepare('SELECT 1 FROM delivery_records WHERE consignment_id=?').get(c.id),undefined);
 const withPayment={...delivery,paymentStatus:c.id===tp.id?'UPI':'NEELESH HOLD',actualReceived:c.id===tp.id?'150.00':'300.00'};
 const result=await req('tracking/'+c.bilty_no+'/deliver',withPayment,s2);assert.equal(result.status,200,JSON.stringify(result.data));
 assert.equal(result.data.shipment.delivery_payment_status,withPayment.paymentStatus);}

 assert.equal((await collect(tp,'DELIVERY','UPI','150.00',s1)).status,403);
 assert.equal((await collect(tp,'DELIVERY','UPI','150.00',s2)).status,200);
 assert.equal((await collect(held,'DELIVERY','NEELESH HOLD','300.00',s2)).status,200);
 assert.equal((await req(range+'&employee=S2',undefined,s1)).status,403);
 const deposit={clientId:randomUUID(),branchId:1,employeeId:'S1',collectionDay:day,depositDay:range.split('&to=')[1],cash:'40',upi:'20',note:'Deposit'};
 assert.equal((await req('staff-cash/deposits',deposit,s1)).status,403);
 r=await req('staff-cash/deposits',deposit,mgr);assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.deposit.cash_paise,4000);
 assert.equal((await req('staff-cash/deposits',deposit,mgr)).data.replayed,true);
 assert.equal((await req('staff-cash/deposits',{...deposit,cash:'41'},mgr)).status,409);
 // Legacy unsplit deposits are preserved, never assigned to Cash/UPI by guesswork.
 db.prepare("INSERT INTO staff_deposits(client_id,branch_id,employee_id,collection_day,deposit_day,cash_paise,upi_paise,legacy_unsplit_paise,note,recorded_by,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(randomUUID(),1,'S1',day,deposit.depositDay,0,0,500,'Legacy','OWNER',new Date().toISOString());
 r=await req(range,undefined,owner);assert.equal(r.status,200,JSON.stringify(r.data));
 const first=r.data.rows.find(x=>x.employee_id==='S1'),second=r.data.rows.find(x=>x.employee_id==='S2');
 assert.equal(first.cash_collection,10000);assert.equal(first.upi_collection,0);assert.equal(first.cash_deposited,4000);assert.equal(first.upi_deposited,2000);assert.equal(first.unsplit_deposit,500);assert.equal(first.pending,3500);assert.equal(first.needs_review,true);
 assert.equal(second.upi_collection,15000);assert.equal(second.excluded,1);assert.equal(second.collection,15000);
 assert.equal(r.data.collections.find(x=>x.consignment_id===tp.id).employee_id,'S2');
 assert.equal(r.data.collections.find(x=>x.consignment_id===held.id).included,false);
 assert.equal(r.data.collections.find(x=>x.consignment_id===missing.id).status,'UNRECORDED');
 assert.equal(r.data.collections.some(x=>x.consignment_id===credit.id),false);
 const extra={...deposit,clientId:randomUUID(),cash:'100',upi:'0'};
 assert.equal((await req('staff-cash/deposits',extra,mgr)).status,200);
 const own=await req(range,undefined,s1);assert.equal(own.data.rows[0].extra,6500);assert.equal(own.data.rows[0].pending,0);assert.equal(own.data.rows.length,1);
 assert.equal((await req(range+'&branch=2',undefined,mgr)).status,403);
 assert.equal((await req(range,undefined,mgr)).data.rows.length,1);
 assert.equal(db.prepare('SELECT count(*) n FROM staff_collections').get().n,3);
 // Owner-only append-only corrections: original receipts and deposits survive, effective ledger changes once.
 const corr=(payload,cookie=owner)=>req('staff-cash/corrections',payload,cookie);
 const change={requestId:randomUUID(),kind:'COLLECTION',biltyNo:String(paid.bilty_no),phase:'BOOKING',mode:'UPI',actualAmount:'100.00',expectedRevision:0,reason:'Correct mistaken collection mode'};
 assert.equal((await corr(change,s1)).status,403);assert.equal((await corr(change,mgr)).status,403);
 assert.equal((await corr({...change,actualAmount:'101.00'})).status,409);
 const corrected=await corr(change);assert.equal(corrected.status,200,JSON.stringify(corrected.data));assert.equal(corrected.data.correction.revision,1);
 assert.equal((await corr(change)).data.replayed,true);
 assert.equal((await corr({...change,reason:'Different reason'})).status,409);
 assert.equal((await corr({...change,requestId:randomUUID(),mode:'CASH'})).status,409);
 assert.equal(db.prepare("SELECT mode FROM staff_collections WHERE consignment_id=?").get(paid.id).mode,'CASH');
 assert.equal(db.prepare("SELECT mode FROM effective_staff_collections WHERE consignment_id=?").get(paid.id).mode,'UPI');
 assert.equal((await req('bookings?bilty='+paid.bilty_no,undefined,s1)).data.bookings[0].booking_payment_status,'UPI');
 const ca={requestId:randomUUID(),kind:'COLLECTION',biltyNo:String(tp.bilty_no),phase:'DELIVERY',mode:'UPI',actualAmount:'160.00',expectedRevision:0,reason:'Actual receipt amount corrected'};
 assert.equal((await corr(ca)).status,200);
 assert.equal(db.prepare('SELECT amount_paise FROM staff_collections WHERE consignment_id=?').get(tp.id).amount_paise,15000);
 assert.equal((await req('tracking/'+tp.bilty_no,undefined,s2)).data.shipment.actual_received_paise,16000);
 const depId=db.prepare('SELECT id FROM staff_deposits WHERE client_id=?').get(deposit.clientId).id;
 const dc={requestId:randomUUID(),kind:'DEPOSIT',depositId:depId,cash:'30.00',upi:'25.00',expectedRevision:0,reason:'Correct deposit breakdown'};
 assert.equal((await corr({...dc,legacyUnsplit:'0'})).status,400);
 assert.equal((await corr(dc)).status,200);assert.equal((await corr(dc)).data.replayed,true);
 assert.equal(db.prepare('SELECT cash_paise FROM staff_deposits WHERE id=?').get(depId).cash_paise,4000);
 const history='staff-cash/corrections?kind=COLLECTION&biltyNo='+paid.bilty_no+'&phase=BOOKING';
 assert.equal((await req(history,undefined,s1)).status,403);
 const hist=(await req(history,undefined,owner)).data;
 assert.deepEqual(hist.history[0].before,{mode:'CASH',amount_paise:10000});assert.deepEqual(hist.history[0].after,{mode:'UPI',amount_paise:10000});
 const result=(await req(range,undefined,owner)).data;const adj1=result.rows.find(x=>x.employee_id==='S1'),adj2=result.rows.find(x=>x.employee_id==='S2');
 assert.equal(adj1.cash_collection,0);assert.equal(adj1.upi_collection,10000);assert.equal(adj1.unsplit_deposit,500);assert.equal(adj1.extra,6000);assert.equal(adj2.upi_collection,16000);
 assert.equal(db.prepare('SELECT count(*) n FROM staff_cash_corrections').get().n,3);
 assert.equal(db.prepare('SELECT count(*) n FROM staff_collections').get().n,3);
 // PAID amount and original receipt are corrected atomically, with a separate Owner-only
 // revision and immutable raw receipt. Normal receipt editing cannot alter freight.
 const current=await req('staff-cash/paid-corrections?biltyNo='+paid.bilty_no,undefined,owner);assert.equal(current.status,200,JSON.stringify(current.data));assert.equal(current.data.current.amount_paise,10000);assert.equal(current.data.receiptRevision,1);
 assert.equal((await req('staff-cash/paid-corrections?biltyNo='+paid.bilty_no,undefined,s1)).status,403);
 const pc={requestId:randomUUID(),biltyNo:String(paid.bilty_no),expectedBookingRevision:current.data.bookingRevision,expectedReceiptRevision:current.data.receiptRevision,rateMode:'FIXED',rate:'120.00',otherCharges:'5.50',mode:'CASH',reason:'Verified freight correction',confirm:true,unpostedConfirmed:true};
 assert.equal((await req('staff-cash/paid-corrections',pc,s1)).status,403);
 assert.equal((await req('staff-cash/paid-corrections',{...pc,unpostedConfirmed:false},owner)).status,400);
 assert.equal((await req('staff-cash/paid-corrections',{...pc,expectedBookingRevision:999},owner)).status,409);
 const correctedPaid=await req('staff-cash/paid-corrections',pc,owner);assert.equal(correctedPaid.status,200,JSON.stringify(correctedPaid.data));assert.equal(correctedPaid.data.replayed,false);
 assert.equal((await req('staff-cash/paid-corrections',pc,owner)).data.replayed,true);
 assert.equal((await req('staff-cash/paid-corrections',{...pc,rate:'121'},owner)).status,409);
 const changedBooking=(await req('bookings?bilty='+paid.bilty_no,undefined,s1)).data.bookings[0];assert.equal(changedBooking.amount_paise,12550);assert.equal(changedBooking.freight_paise,12000);assert.equal(changedBooking.other_paise,550);assert.equal(changedBooking.booking_payment_status,'CASH');
 assert.equal(db.prepare("SELECT amount_paise FROM staff_collections WHERE consignment_id=? AND phase='BOOKING'").get(paid.id).amount_paise,10000);
 assert.equal(db.prepare("SELECT amount_paise FROM effective_staff_collections WHERE consignment_id=? AND phase='BOOKING'").get(paid.id).amount_paise,12550);
 const paidHistory=(await req('staff-cash/paid-corrections?biltyNo='+paid.bilty_no,undefined,owner)).data;
 assert.equal(paidHistory.history.length,1);assert.equal(paidHistory.history[0].before.amount_paise,10000);assert.equal(paidHistory.history[0].after.amount_paise,12550);assert.equal(paidHistory.receiptRevision,2);assert.equal(paidHistory.bookingRevision,current.data.bookingRevision+1);
 assert.equal((await req(range,undefined,owner)).data.rows.find(x=>x.employee_id==='S1').cash_collection,12550);
 assert.throws(()=>db.prepare('UPDATE consignments SET amount_paise=1 WHERE id=?').run(paid.id),/prevents changing/);
 // Old receipt-only requests still safely replay, even after a later freight correction.
 assert.equal((await corr(change)).data.replayed,true);
 // A bill locked into a manifest must retain its reviewed snapshot.
 db.prepare("INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(2,1,'MP20AB4321','Pickup',100000)").run();
 const locked=await req('manifests',{originBranchId:1,destinationBranchId:2,vehicleId:2,driverName:'Test driver',driverPhone:'9000000000',remarks:'',consignmentIds:[paid.id]},mgr);assert.equal(locked.status,200,JSON.stringify(locked.data));
 const blocked=(await req('staff-cash/paid-corrections?biltyNo='+paid.bilty_no,undefined,owner)).data;assert.equal(blocked.blocked,true);
 assert.equal((await req('staff-cash/paid-corrections',{...pc,requestId:randomUUID(),expectedBookingRevision:blocked.bookingRevision,expectedReceiptRevision:blocked.receiptRevision,rate:'130'},owner)).status,409);
 assert.equal(db.prepare('SELECT count(*) n FROM paid_booking_corrections').get().n,1);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});
