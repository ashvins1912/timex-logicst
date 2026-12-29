import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';

test('owner vendor settlement: approved fixed, included trips, delivered bilty exclusions, actual held TO-PAY and immutable payment',async t=>{
 const db=openDb(':memory:');
 db.exec("INSERT INTO branches(id,code,name) VALUES(1,'ORIGIN','Origin'),(2,'DEST','Destination'); INSERT INTO parties(id,branch_id,code,name,city) VALUES(1,1,'A','Party A','Origin'),(2,1,'B','Party B','Destination'); INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'MP20AB1234','Pickup',100000)");
 const pw='StrongTestPassword123',hash=hashPassword(pw),insert=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 insert.run('OWNER','Owner',hash,'owner@example.test','owner',null);insert.run('STAFF','Staff',hash,'staff@example.test','staff',1);insert.run('DEST','Delivery',hash,'dest@example.test','staff',2);insert.run('MANAGER','Manager',hash,'manager@example.test','admin',1);insert.run('ACC','Accountant',hash,'acc@example.test','accountant',1);
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(employeeId){const r=await req('login',{employeeId,password:pw});assert.equal(r.status,200);const v=await req('verify',{challenge:r.data.challenge,code:otp});assert.equal(v.status,200);return v.cookie;}
 const owner=await login('OWNER'),staff=await login('STAFF'),dest=await login('DEST'),manager=await login('MANAGER'),acc=await login('ACC');
 assert.equal((await req('vendors/context')).status,401);for(const c of [staff,manager,acc])assert.equal((await req('vendors/context',undefined,c)).status,403);
 const add=async(code)=>{const r=await req('vendors',{code,name:'Synthetic '+code,branchId:2},owner);assert.equal(r.status,200,JSON.stringify(r.data));return r.data.vendor.id;};
 const first=await add('ONE'),second=await add('TWO'),m='2025-11',p='vendors/'+first+'/'+m,p2='vendors/'+second+'/'+m;
 const terms={approved:true,revision:0,fixed:'6000',deduction:'1000',perBilty:'20',locations:['Destination'],excludedFamilies:['BLUE DART','BLUE DART RTO'],trips:[{route:'LOCAL',included:3,period:'DAY',rate:'200'},{route:'ANU',included:0,period:'MONTH',rate:'1200'}]};
 assert.equal((await req(p+'/terms',{...terms,approved:false},owner)).status,400);
 assert.equal((await req(p+'/terms',{...terms,trips:[{route:'LOCAL',included:3,rate:'200'}]},owner)).status,400);
 assert.equal((await req(p+'/terms',terms,owner)).status,200);
 assert.equal((await req(p2+'/terms',terms,owner)).status,409);
 const trip=async(day,route,quantity)=>{let r=await req(p+'/trips',{day,route,quantity},owner);assert.equal(r.status,200,JSON.stringify(r.data));};
 await trip('2025-11-01','LOCAL',5);await trip('2025-11-02','LOCAL',2);await trip('2025-11-03','ANU',2);
 // Build actual delivered records through booking, manifest and delivery APIs, then set
 // historical timestamps in the isolated test database to exercise a closed month.
 const book=async(paymentMode)=>{const r=await req('bookings',{clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:1,consigneeId:2,vehicleId:null,destination:'Destination',goods:'Boxes',nag:1,weightKg:'1',rate:'100',otherCharges:'0',rateMode:'FIXED',paymentMode},staff);assert.equal(r.status,200,JSON.stringify(r.data));return r.data.booking;};
 const held=await book('TO-PAY'),cash=await book('TO-PAY'),excluded=await book('CREDIT');
 const mf=await req('manifests',{originBranchId:1,destinationBranchId:2,vehicleId:1,driverName:'Test driver',driverPhone:'9000000000',remarks:'',consignmentIds:[held.id,cash.id,excluded.id]},manager);assert.equal(mf.status,200,JSON.stringify(mf.data));const manifest=mf.data.manifest;
 for(const c of [held,cash,excluded]){for(const action of ['load','outscan'])assert.equal((await req('manifests/'+manifest.id+'/'+action,{biltyNo:c.bilty_no},staff)).status,200);}
 assert.equal((await req('manifests/'+manifest.id+'/dispatch',{},manager)).status,200);
 for(const c of [held,cash,excluded]){
  assert.equal((await req('manifests/'+manifest.id+'/inscan',{biltyNo:c.bilty_no,nagReceived:1},dest)).status,200);
  const r=await req('tracking/'+c.bilty_no+'/deliver',{receiver:'Receiver',deliveredNag:1,note:'',podType:'image/png',podBase64:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWP4DwYMEAoAU7oL9W/sIDEAAAAASUVORK5CYII=',...(c===excluded?{}:{paymentStatus:c===held?'NEELESH HOLD':'CASH',actualReceived:'100'})},dest);assert.equal(r.status,200,JSON.stringify(r.data));
 }
 db.prepare("UPDATE delivery_records SET delivered_at='2025-11-04T06:00:00.000Z'").run();
 db.prepare("UPDATE staff_collections SET collection_day='2025-11-04' WHERE phase='DELIVERY'").run();
 db.prepare("UPDATE booking_details SET payment_mode='COURIER',courier_family='BLUE DART' WHERE consignment_id=?").run(excluded.id);
 const heldInput={biltyNo:String(held.bilty_no),note:'Owner verified vendor receipt'};
 assert.equal((await req(p+'/holds',{biltyNo:String(cash.bilty_no),note:'Duplicate cash'},owner)).status,409);
 assert.equal((await req(p+'/holds',heldInput,owner)).status,200);
 assert.equal((await req(p+'/holds',heldInput,owner)).data.replayed,true);
 let pr=await req(p+'/preview',undefined,owner);assert.equal(pr.status,200,JSON.stringify(pr.data));
 const old=pr.data.quote;assert.equal(pr.data.snapshot.tripAmount,280000);assert.equal(pr.data.snapshot.deliveryAmount,4000);assert.equal(pr.data.snapshot.holdAmount,10000);assert.equal(pr.data.snapshot.net,774000);
 await trip('2025-11-01','LOCAL',6);
 assert.equal((await req(p+'/finalize',{confirm:true,quote:old},owner)).status,409);
 pr=await req(p+'/preview',undefined,owner);assert.equal(pr.data.snapshot.net,794000);
 const fin=await req(p+'/finalize',{confirm:true,quote:pr.data.quote},owner);assert.equal(fin.status,200,JSON.stringify(fin.data));assert.equal(fin.data.pending,794000);
 assert.equal((await req(p+'/trips',{day:'2025-11-01',route:'LOCAL',quantity:8},owner)).status,409);assert.equal((await req(p+'/holds',{...heldInput,remove:true},owner)).status,409);
 const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const payment={requestId:randomUUID(),day,amount:'5000',mode:'BANK',reference:'Synthetic transfer'};
 assert.equal((await req(p+'/payments',{...payment,amount:'9000'},owner)).status,409);
 const pay=await req(p+'/payments',payment,owner);assert.equal(pay.status,200,JSON.stringify(pay.data));assert.equal(pay.data.pending,294000);
 assert.equal((await req(p+'/payments',payment,owner)).data.pending,294000);
 assert.equal((await req(p+'/payments',{...payment,amount:'10'},owner)).status,409);
 // Recording a payment alone does not post the general ledger. Explicit Owner approval
 // creates exactly one settlement journal and one actual-payment voucher.
 assert.equal(db.prepare('SELECT count(*) n FROM account_vouchers').get().n,0);
 const posting={confirm:true,unpostedConfirmed:true,requestId:randomUUID()};
 const pp={...posting,requestId:randomUUID(),paymentId:pay.data.payments[0].id,liquidCode:'TESTBANK'};
 assert.equal((await req(p+'/payment-ledger',pp,owner)).status,409);
 assert.equal((await req(p+'/ledger',{...posting,unpostedConfirmed:false},owner)).status,400);
 assert.equal((await req(p+'/ledger',posting,acc)).status,403);
 const posted=await req(p+'/ledger',posting,owner);assert.equal(posted.status,200,JSON.stringify(posted.data));
 const vid=posted.data.ledgerPosting.voucher_id;assert.ok(vid);assert.equal(posted.data.ledgerPosting.posting_date,'2025-11-30');
 const lines=db.prepare('SELECT l.code,e.debit,e.credit FROM account_entries e JOIN account_ledgers l ON l.id=e.ledger_id WHERE e.voucher_id=? ORDER BY l.code').all(vid).map(x=>({...x}));
 assert.deepEqual(lines,[{code:'VENDOR-DELIVERY',debit:804000,credit:0},{code:'VENDOR-HOLD-CLEARING',debit:0,credit:10000},{code:'VENDOR-PAYABLE-'+first,debit:0,credit:794000}]);
 assert.equal((await req(p+'/ledger',posting,owner)).data.ledgerPosting.voucher_id,vid);
 assert.equal((await req(p+'/payment-ledger',{...pp,liquidCode:'CASH'},owner)).status,400);
 assert.equal((await req(p+'/payment-ledger',pp,owner)).status,400);
 const bank=await req('accounts/ledger',{branchId:2,code:'TESTBANK',name:'Synthetic Bank A/C',type:'asset',subtype:'bank'},owner);assert.equal(bank.status,200,JSON.stringify(bank.data));
 const paidLedger=await req(p+'/payment-ledger',pp,owner);assert.equal(paidLedger.status,200,JSON.stringify(paidLedger.data));const paymentVoucher=paidLedger.data.payments[0].ledgerVoucherId;
 assert.deepEqual(db.prepare('SELECT l.code,e.debit,e.credit FROM account_entries e JOIN account_ledgers l ON l.id=e.ledger_id WHERE e.voucher_id=? ORDER BY l.code').all(paymentVoucher).map(x=>({...x})),[{code:'TESTBANK',debit:0,credit:500000},{code:'VENDOR-PAYABLE-'+first,debit:500000,credit:0}]);
 assert.equal((await req(p+'/payment-ledger',pp,owner)).data.payments[0].ledgerVoucherId,paymentVoucher);
 assert.equal(db.prepare('SELECT count(*) n FROM account_vouchers').get().n,2);
 const ledger=db.prepare('SELECT id,code FROM account_ledgers WHERE branch_id=2').all(),l=code=>ledger.find(x=>x.code===code).id;
 assert.equal((await req('accounts/vouchers',{kind:'journal',branchId:2,date:day,narration:'Duplicate vendor expense',requestId:randomUUID(),lines:[{ledgerId:l('VENDOR-DELIVERY'),debit:'100',credit:'0'},{ledgerId:l('VENDOR-PAYABLE-'+first),debit:'0',credit:'100'}]},owner)).status,409);
 assert.equal((await req('accounts/vouchers/'+vid+'/reverse',{date:day,narration:'Test reversal',requestId:randomUUID()},owner)).status,409);
 assert.equal((await req('accounts/vouchers/'+paymentVoucher+'/reverse',{date:day,narration:'Test reversal',requestId:randomUUID()},owner)).status,409);
 assert.equal(db.prepare('SELECT sum(e.credit-e.debit) b FROM account_entries e JOIN account_ledgers l ON l.id=e.ledger_id WHERE l.code=?').get('VENDOR-PAYABLE-'+first).b,294000);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM invoice_allocations').get().n,0);

 assert.equal((await req(p,undefined,owner)).data.snapshot.net,794000);
 assert.equal((await req(p+'/finalize',{confirm:true,quote:pr.data.quote},owner)).data.id,fin.data.id);
 const correction={requestId:randomUUID(),kind:'COLLECTION',biltyNo:String(held.bilty_no),phase:'DELIVERY',mode:'NEELESH HOLD',actualAmount:'110',expectedRevision:0,reason:'Verified actual amount correction'};
 assert.equal((await req('staff-cash/corrections',correction,owner)).status,200);
 const drift=await req(p,undefined,owner);assert.equal(drift.data.sourceChanged,true);assert.equal(drift.data.snapshot.net,794000);
 assert.equal((await req(p+'/payments',{...payment,requestId:randomUUID(),amount:'100'},owner)).status,409);
 assert.equal((await req(p+'/payments',payment,owner)).data.pending,294000);
 const negative={...terms,locations:[],perBilty:'0',fixed:'100',deduction:'200',trips:[],excludedFamilies:[]};
 assert.equal((await req(p2+'/terms',negative,owner)).status,200);
 const negativePreview=await req(p2+'/preview',undefined,owner);assert.equal(negativePreview.data.snapshot.net,-10000);
 const negativeFinal=await req(p2+'/finalize',{confirm:true,quote:negativePreview.data.quote},owner);assert.equal(negativeFinal.data.vendorOwes,10000);assert.equal(negativeFinal.data.pending,0);
 assert.equal((await req(p2+'/payments',{...payment,requestId:randomUUID(),amount:'1'},owner)).status,409);
 assert.equal((await req(p2+'/ledger',{...posting,requestId:randomUUID()},owner)).status,409);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});

test('vendor net debit from held receipts and zero settlement post without inventing revenue',async()=>{
 const {settlementLedgerPost}=await import('../apps/api/src/routes/vendor-ledger.js');
 const db=openDb(':memory:');try{
  db.exec("INSERT INTO branches(id,code,name) VALUES(1,'B','Branch'); INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES('OWNER','Synthetic','unused','owner@example.test','owner',NULL)");
  const a={id:'OWNER',role:'owner',must_change_password:0},v={id:1,code:'TEST',name:'Synthetic',branch_id:1};
  db.prepare('INSERT INTO delivery_vendors(id,code,name,branch_id,created_by,created_at) VALUES(?,?,?,?,?,?)').run(v.id,v.code,v.name,1,a.id,'2025-01-01');
  const make=(id,month,gross,held)=>{const snapshot={vendorId:1,branchId:1,month,gross,holdAmount:held,net:gross-held,terms:{deduction:0}};
   db.prepare('INSERT INTO vendor_contracts VALUES(?,?,?,1,?,?)').run(1,month,'{}',a.id,'2025-01-01');
   db.prepare('INSERT INTO vendor_settlements(id,vendor_id,month,snapshot_json,net_paise,created_by,created_at) VALUES(?,?,?,?,?,?,?)').run(id,1,month,JSON.stringify(snapshot),snapshot.net,a.id,'2025-01-01');return {id,snapshot,sourceChanged:false};};
  const due=make(1,'2025-01',10000,15000),zero=make(2,'2025-02',0,0);
  const run=s=>{db.exec('BEGIN IMMEDIATE');try{const p=settlementLedgerPost(db,a,v,s,{confirm:true,unpostedConfirmed:true,requestId:randomUUID()});db.exec('COMMIT');return p;}catch(e){db.exec('ROLLBACK');throw e;}};
  const j=run(due);const lines=db.prepare('SELECT l.code,e.debit,e.credit FROM account_entries e JOIN account_ledgers l ON l.id=e.ledger_id WHERE voucher_id=? ORDER BY l.code').all(j.voucher_id).map(x=>({...x}));
  assert.deepEqual(lines,[{code:'VENDOR-DELIVERY',debit:10000,credit:0},{code:'VENDOR-HOLD-CLEARING',debit:0,credit:15000},{code:'VENDOR-PAYABLE-1',debit:5000,credit:0}]);
  assert.equal(run(zero).voucher_id,null);assert.equal(run(zero).voucher_id,null);assert.equal(db.prepare('SELECT count(*) n FROM account_vouchers').get().n,1);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
 }finally{db.close();}
});
