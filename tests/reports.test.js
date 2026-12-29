import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';
import {reportCsv} from '../apps/api/src/routes/reports.js';
import {execFileSync} from 'node:child_process';

test('reports use India dates and branch scopes; exports, owner-only CREDIT/finance and staff activity privacy',async t=>{
 const db=openDb(':memory:');const pass='StrongPassword123',hash=hashPassword(pass);
 db.exec("INSERT INTO branches(id,code,name) VALUES(1,'JBP','Jabalpur'),(2,'RPR','Raipur')");
 const em=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 em.run('OWNER','Owner',hash,'o@example.com','owner',null);em.run('MGR','Manager',hash,'m@example.com','admin',1);em.run('STAFF','Staff A',hash,'s@example.com','staff',1);em.run('OTHER','Staff B',hash,'x@example.com','staff',2);
 db.exec(`
 INSERT INTO parties(id,branch_id,code,name,city) VALUES(1,1,'A','Party A','Jabalpur'),(2,1,'B','Party B','Jabalpur'),(3,2,'C','Party C','Raipur');
 INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'MP20TEST','Truck',100000);
 INSERT INTO consignments(id,bilty_no,branch_id,booked_on,destination,nag,weight_grams,amount_paise,status) VALUES
 (1,1,1,'2025-03-10','Raipur',8,10000,123456,'Delivered'),(2,2,1,'2025-03-10','Raipur',2,3000,0,'Booked'),(3,3,1,'2025-03-11','Raipur',4,5000,78900,'In transit'),(4,4,2,'2025-03-10','Jabalpur',7,7000,111100,'Booked'),(5,5,1,'2025-02-25','Raipur',1,1000,100,'Booked');
 `);
 const bd=db.prepare(`INSERT INTO booking_details(consignment_id,client_id,initial_hash,created_by,created_at,captured_at,consignor_id,consignee_id,consignor_snapshot,consignee_snapshot,goods,rate_mode,rate_paise,freight_paise,other_paise,payment_mode,credit_pricing_pending) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
 for(const [id,actor,party,consignee,mode,price,pending] of [[1,'STAFF',1,2,'CREDIT',123456,0],[2,'MGR',1,2,'CREDIT',0,1],[3,'STAFF',1,2,'PAID',78900,0],[4,'OTHER',3,3,'TO-PAY',111100,0],[5,'STAFF',1,2,'PAID',100,0]])bd.run(id,'test-'+id,'hash',actor,'2025-03-10T00:00:00Z','2025-03-10T00:00:00Z',party,consignee,'{}','{}','Boxes','FIXED',price,price,0,mode,pending);
 db.exec(`
 INSERT INTO manifests(id,manifest_no,origin_branch_id,destination_branch_id,vehicle_id,vehicle_registration,capacity_grams,origin_name,destination_name,driver_name,driver_phone,remarks,created_by,created_at,status) VALUES(1,1,1,2,1,'MP20TEST',100000,'JBP','RPR','Driver','','','MGR','2025-03-09T20:00:00Z','Received');
 INSERT INTO manifest_items(id,manifest_id,consignment_id,bilty_no,nag,weight_grams,goods,destination,consignor_name,consignee_name,payment_mode,amount_paise,inscan_at) VALUES(1,1,1,1,8,10000,'Boxes','Raipur','A','B','CREDIT',123456,'2025-03-10T19:00:00Z'),(2,1,3,3,4,5000,'Boxes','Raipur','A','B','PAID',78900,'2025-03-10T19:00:00Z');
 INSERT INTO shipment_receipts(item_id,received_nag,damaged_nag,note,resolved_received,resolved_damaged,resolved_at) VALUES(1,8,0,'',NULL,NULL,NULL),(2,3,1,'Short',NULL,NULL,NULL);
 INSERT INTO delivery_records(consignment_id,item_id,branch_id,delivered_nag,receiver,note,actor_id,delivered_at,pod_type,pod_bytes,pod_sha256) VALUES(1,1,2,8,'Customer','','OTHER','2025-03-10T19:10:00Z','application/pdf',X'25504446','hash');
 INSERT INTO manifest_events(manifest_id,item_id,actor_id,branch_id,event,occurred_at) VALUES(1,1,'STAFF',1,'outscan','2025-03-10T01:00:00Z'),(1,1,'OTHER',2,'inscan','2025-03-10T19:00:00Z'),(1,2,'MGR',1,'outscan','2025-03-10T01:00:00Z');
 INSERT INTO account_ledgers(id,branch_id,code,name,type,subtype) VALUES(1,1,'FREIGHT','Freight','income','income'),(2,1,'CASH','Cash','asset','cash'),(3,1,'FUEL','Fuel','expense','general');
 INSERT INTO account_vouchers(id,branch_id,kind,voucher_date,narration,created_by,created_at,request_id,request_hash) VALUES(1,1,'receipt','2025-03-10','Income','OWNER','2025-03-10','a','a'),(2,1,'payment','2025-03-10','Fuel','OWNER','2025-03-10','b','b');
 INSERT INTO account_entries(voucher_id,ledger_id,debit,credit) VALUES(1,1,0,100000),(1,2,100000,0),(2,2,0,30000),(2,3,30000,0);
 INSERT INTO account_vouchers(id,branch_id,kind,voucher_date,narration,created_by,created_at,request_id,request_hash) VALUES(3,1,'invoice','2025-02-28','Test invoice','OWNER','2025-02-28','c','c');
 INSERT INTO freight_invoices(id,invoice_no,voucher_id,branch_id,party_id,invoice_date,supplier_snapshot,party_snapshot,place_of_supply,delivery_address,tax_mode,rate_bps,base_paise,cgst,sgst,utgst,igst,total_paise,liability_gstin,terms) VALUES(1,'TESTINV',3,1,1,'2025-02-28','{}','{"name":"Party A"}','23','Jabalpur','FCM',500,100000,2500,2500,0,0,105000,'','');
 INSERT INTO invoice_allocations(voucher_id,invoice_id,amount_paise) VALUES(1,1,100000);
 INSERT INTO hr_delivery_fuel(employee_id,branch_id,day,route,vehicle,amount,reference,settlement,paid_day,payment_ref,actor_id,request_id) VALUES('STAFF',1,'2025-03-10','Local','Bike',40000,'Ref','separate','2025-03-10','Cash','OWNER','fuel-1'),('STAFF',1,'2025-03-11','Local','Bike',50000,'Ref','salary',NULL,NULL,'OWNER','fuel-2');
 INSERT INTO hr_payroll(employee_id,month,snapshot,net,advance_recovery,loan_recovery,created_by,created_at) VALUES('STAFF','2025-03','{"name":"Staff A","branch":"Jabalpur","total_payment":1500000,"delivery_fuel_payable":50000,"advance_balance":{"pending":20000}}',1450000,0,0,'OWNER','2025-04-01');
 `);
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>otp=code});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const base='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(employeeId){const l=await req('login',{employeeId,password:pass});assert.equal(l.status,200);return (await req('verify',{challenge:l.data.challenge,code:otp})).cookie;}
 const owner=await login('OWNER'),manager=await login('MGR'),staff=await login('STAFF'),other=await login('OTHER');
 const dates='from=2025-03-01&to=2025-03-31',query=(type,branch='')=>'reports?'+dates+'&type='+type+(branch?'&branch='+branch:'');
 assert.equal((await req(query('bookings'),undefined,null)).status,401);
 assert.equal((await req(query('bookings',2),undefined,manager)).status,403);
 assert.equal((await req('reports?from=2025-02-30&to=2025-03-31',undefined,staff)).status,400);
 assert.equal((await req('reports?from=2023-01-01&to=2025-03-31',undefined,owner)).status,400);
 const total=await req(query('bookings'),undefined,owner);assert.equal(total.status,200,JSON.stringify(total.data));assert.equal(total.data.rows.reduce((s,r)=>s+r.bilties,0),4);
 for(const [cookie,n] of [[manager,3],[staff,3],[other,1]]){const r=await req(query('bookings'),undefined,cookie);assert.equal(r.status,200);assert.equal(r.data.rows.reduce((s,a)=>s+a.bilties,0),n);}
 const modes=await req(query('payments',1),undefined,owner);assert.equal(modes.status,200,JSON.stringify(modes.data));const credit=modes.data.rows.find(x=>x.payment_mode==='CREDIT');assert.equal(credit.freight,123456);assert.equal(credit.pending,1);
 for(const cookie of [manager,staff]){const r=await req(query('payments'),undefined,cookie);assert.equal(r.status,200,JSON.stringify(r.data));assert.ok(r.data.rows.every(x=>!Object.hasOwn(x,'freight')&&!Object.hasOwn(x,'pending')));assert.doesNotMatch(JSON.stringify(r.data),/123456/);}
 const s=await req(query('status',1),undefined,owner);assert.equal(s.status,200,JSON.stringify(s.data));assert.deepEqual(s.data.rows.map(x=>x.phase).sort(),['Booked','Delivered','Exception open']);
 for(const type of ['consignors','consignees','vehicles','deliveries','exceptions','employees','finance','outstanding','salary','delivery-fuel']){
  const r=await req(query(type),undefined,owner);assert.equal(r.status,200,type+' '+JSON.stringify(r.data));assert.ok(r.data.rows.length,type);
 }
 const party=(await req(query('consignors',1),undefined,owner)).data.rows[0];assert.equal(party.nag,14);assert.equal(party.bilties,3);
 const veh=(await req(query('vehicles',1),undefined,owner)).data.rows[0];assert.equal(veh.manifests,1);assert.equal(veh.bilties,2);assert.equal(veh.nag,12);
 const del=(await req(query('deliveries',2),undefined,owner)).data.rows[0];assert.equal(del.day,'2025-03-11');assert.equal(del.nag,8);
 assert.equal((await req(query('deliveries'),undefined,staff)).data.rows.length,0);
 const short=(await req(query('exceptions',2),undefined,owner)).data.rows[0];assert.equal(short.shortage,1);assert.equal(short.damage,1);assert.equal(short.open,1);
 const personnel=(await req(query('employees'),undefined,staff)).data.rows;assert.equal(personnel.length,1);assert.match(personnel[0].employee,/STAFF/);assert.equal(personnel[0].bookings,2);assert.equal(personnel[0].outscan,1);
 const pnl=(await req(query('finance',1),undefined,owner)).data.rows[0];assert.equal(pnl.income,100000);assert.equal(pnl.expense,30000);assert.equal(pnl.profit,70000);
 const out=(await req(query('outstanding',1),undefined,owner)).data.rows[0];assert.equal(out.outstanding,5000);assert.equal(out.day,'2025-02-28');
 const fuel=(await req(query('delivery-fuel',1),undefined,owner)).data.rows[0];assert.equal(fuel.amount,90000);assert.equal(fuel.paid,40000);assert.equal(fuel.pending,50000);
 const salary=(await req(query('salary'),undefined,owner)).data.rows[0];assert.equal(salary.total,1500000);assert.equal(salary.advance,20000);
 assert.equal((await req(query('salary',1),undefined,owner)).status,400);
 for(const cookie of [staff,manager])for(const type of ['finance','outstanding','salary','delivery-fuel']){assert.equal((await req(query(type),undefined,cookie)).status,403);assert.equal((await fetch(base+'/api/reports/csv?'+dates+'&type='+type,{headers:{Cookie:cookie}})).status,403);assert.equal((await fetch(base+'/api/reports/pdf?'+dates+'&type='+type,{headers:{Cookie:cookie}})).status,403);}
 const csv=await fetch(base+'/api/reports/csv?'+dates+'&type=payments',{headers:{Cookie:manager}});assert.equal(csv.status,200);assert.equal(csv.headers.get('cache-control'),'no-store');assert.doesNotMatch(await csv.text(),/1234\.56|Priced booking amount/);
 const ownCsv=await fetch(base+'/api/reports/csv?'+dates+'&type=payments',{headers:{Cookie:owner}});assert.match(await ownCsv.text(),/1234\.56/);
 assert.match(reportCsv({columns:[{key:'x',label:'Name',type:'text'}],rows:[{x:'=CMD("x")'}]}),/"'=CMD/);
 const pdf=await fetch(base+'/api/reports/pdf?'+dates+'&type=payments',{headers:{Cookie:manager}});assert.equal(pdf.status,200,await pdf.clone().text().then(s=>s.slice(0,200)));const bytes=Buffer.from(await pdf.arrayBuffer());assert.equal(bytes.subarray(0,5).toString(),'%PDF-');const txt=execFileSync('pdftotext',['-','-'],{input:bytes}).toString();assert.doesNotMatch(txt,/1,234\.56|Priced booking amount/);assert.match(txt,/CREDIT/);
 if(process.env.TIMEX_REPORT_PDF){const {writeFileSync}=await import('node:fs');const ownPdf=await fetch(base+'/api/reports/pdf?'+dates+'&type=payments',{headers:{Cookie:owner}});assert.equal(ownPdf.status,200);writeFileSync(process.env.TIMEX_REPORT_PDF,Buffer.from(await ownPdf.arrayBuffer()));}
 assert.equal((await fetch(base+'/reports-client.js')).status,200);assert.match(await (await fetch(base+'/')).text(),/id="reports-page"/);
});
