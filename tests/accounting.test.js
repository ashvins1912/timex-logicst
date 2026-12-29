import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';
import {taxAmounts} from '../apps/api/src/routes/accounting.js';

test('GST arithmetic uses paise, interstate, local split, UTGST and reverse charge',()=>{
 assert.deepEqual(taxAmounts(10000,500,'FCM',false,'SGST'),{cgst:250,sgst:250,utgst:0,igst:0,total:10500});
 assert.deepEqual(taxAmounts(10010,500,'FCM',true,'SGST'),{cgst:0,sgst:0,utgst:0,igst:501,total:10511});
 assert.deepEqual(taxAmounts(10010,500,'FCM',false,'UTGST'),{cgst:250,sgst:0,utgst:251,igst:0,total:10511});
 assert.equal(taxAmounts(10000,500,'RCM',true,'SGST').total,10000);
 assert.equal(taxAmounts(10000,0,'EXEMPT',false,'SGST').total,10000);
});

test('branch accounting, tax profiles, invoice posting, receipt allocation, reversals, books and profit',async t=>{
 const db=openDb(':memory:');
 db.exec("INSERT INTO branches(id,code,name) VALUES(1,'JBP','Jabalpur'),(2,'RPR','Raipur'); INSERT INTO parties(id,branch_id,code,name,city,address,gstin) VALUES(1,1,'A','Test consignor','Jabalpur','Test address','23ABCDE1234F1Z5'),(2,1,'B','Test consignee','Jabalpur','Other address','23ABCDE1234F2Z5'),(3,2,'A','Other party','Raipur','Other address','22ABCDE1234F1Z5'),(4,2,'B','Other consignee','Raipur','Other address','22ABCDE1234F2Z5'); INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'MP20TEST','Truck',100000),(2,2,'CG01TEST','Truck',100000);");
 const password='StrongPassword123',h=hashPassword(password),u=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 u.run('OWNER','Owner',h,'o@example.com','owner',null);u.run('MANAGER','Manager',h,'m@example.com','admin',1);u.run('OTHER','Other',h,'x@example.com','admin',2);u.run('STAFF','Staff',h,'s@example.com','staff',1);
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(employeeId){const l=await req('login',{employeeId,password});assert.equal(l.status,200);const v=await req('verify',{challenge:l.data.challenge,code:otp});assert.equal(v.status,200);return v.cookie;}
 const owner=await login('OWNER'),manager=await login('MANAGER'),other=await login('OTHER'),staff=await login('STAFF');
 const ctx=await req('accounts/context?branch=1',undefined,owner);assert.equal(ctx.status,200);
 assert.equal((await req('accounts/context?branch=1',undefined,manager)).status,403);
 const ledgers=ctx.data.ledgers,L=code=>ledgers.find(x=>x.code===code).id;
 assert.equal((await req('accounts/context?branch=2',undefined,manager)).status,403);
 assert.equal((await req('accounts/context?branch=1',undefined,staff)).status,403);
 assert.equal((await req('accounts/context?branch=1',undefined,undefined)).status,401);
 const p={branchId:1,supplier:'TimeX Test Legal Entity',address:'Test address',gstin:'23ABCDE1234F1Z5',stateCode:'23',serviceCode:'9965',taxMode:'FCM',rate:'5.00',localTax:'SGST',confirm:true};
 assert.equal((await req('accounts/profile',p,manager)).status,403);
 assert.equal((await req('accounts/profile',{...p,confirm:false},owner)).status,400);
 const config=await req('accounts/profile',p,owner);assert.equal(config.status,200);
 const book=(paymentMode,branchId=1)=>({clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId,consignorId:branchId===1?1:3,consigneeId:branchId===1?2:4,vehicleId:branchId,destination:'Test city',goods:'Boxes',nag:2,weightKg:'10.000',rate:'1000.00',otherCharges:'0',rateMode:'FIXED',paymentMode,...(paymentMode==='PAID'?{paymentStatus:'CASH'}:{})});
 const bookings=[];
 for(const mode of ['PAID','TO-PAY','CREDIT']){const r=await req('bookings',book(mode),mode==='CREDIT'?owner:staff);assert.equal(r.status,200);bookings.push(r.data.booking);}
 const a=bookings[0],b=bookings[1],c=bookings[2];
 const request={branchId:1,partyId:1,biltyNos:[a.bilty_no,c.bilty_no],placeOfSupply:'23',deliveryAddress:'Delivery address',terms:'Test terms',profileVersion:config.data.profile.updated_at,confirm:true,requestId:randomUUID()};
 assert.equal((await req('accounts/invoices',request,other)).status,403);
 assert.equal((await req('accounts/invoices',{...request,profileVersion:'stale'},owner)).status,409);
 let result=await req('accounts/invoices',request,owner);assert.equal(result.status,200,JSON.stringify(result.data));
 const inv=result.data.invoice,day=inv.invoice_date;
 assert.equal(inv.base_paise,200000);assert.equal(inv.cgst,5000);assert.equal(inv.sgst,5000);assert.equal(inv.total_paise,210000);
 assert.equal((await req('accounts/invoices',request,owner)).data.replayed,true);
 assert.equal((await req('accounts/invoices',{...request,requestId:randomUUID()},owner)).status,409);
 assert.equal((await req('accounts/invoices/'+inv.id,undefined,other)).status,403);
 assert.equal((await req('bookings/'+a.id+'/edits',{...book('PAID'),expectedRevision:1,reason:'Edit billed booking'},manager)).status,409);
 const pdf=await fetch(base+'/api/accounts/invoices/'+inv.id+'/pdf',{headers:{Cookie:owner}});assert.equal(pdf.status,200);const bytes=Buffer.from(await pdf.arrayBuffer());assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
 if(process.env.TIMEX_ACCOUNT_PDF_DIR){mkdirSync(process.env.TIMEX_ACCOUNT_PDF_DIR,{recursive:true});writeFileSync(process.env.TIMEX_ACCOUNT_PDF_DIR+'/invoice.pdf',bytes);}
 assert.equal((await fetch(base+'/api/accounts/invoices/'+inv.id+'/pdf',{headers:{Cookie:staff}})).status,403);
 const report=(type,cookie=owner,ledger)=>req('accounts/report?branch=1&type='+type+'&from='+day+'&to='+day+(ledger?'&ledger='+ledger:''),undefined,cookie);
 assert.equal((await report('outstanding')).data.rows[0].outstanding_paise,210000);
 const v=(kind,lines,invoiceId=null)=>({branchId:1,date:day,kind,narration:'Test '+kind,requestId:randomUUID(),lines,invoiceId});
 const line=(ledgerId,debit,credit)=>({ledgerId,debit,credit});
 const receipt=v('receipt',[line(L('CASH'),'500.00','0'),line(L('PARTY-1'),'0','500.00')],inv.id);
 assert.equal((await req('accounts/vouchers',{...receipt,lines:[line(L('CASH'),'500.01','0'),line(L('PARTY-1'),'0','500.00')]},owner)).status,400);
 assert.equal((await req('accounts/vouchers',{...receipt,requestId:randomUUID(),lines:[line(L('CASH'),'2200','0'),line(L('PARTY-1'),'0','2200')]},owner)).status,409);
 assert.equal((await req('accounts/vouchers',receipt,staff)).status,403);
 const cashReceipt=await req('accounts/vouchers',receipt,owner);assert.equal(cashReceipt.status,200,JSON.stringify(cashReceipt.data));
 assert.equal((await req('accounts/vouchers',receipt,owner)).data.replayed,true);
 assert.equal((await report('outstanding')).data.rows[0].outstanding_paise,160000);
 const payment=v('payment',[line(L('FUEL'),'100','0'),line(L('CASH'),'0','100')]);assert.equal((await req('accounts/vouchers',payment,owner)).status,200);
 const contra=v('contra',[line(L('BANK'),'100','0'),line(L('CASH'),'0','100')]);assert.equal((await req('accounts/vouchers',contra,owner)).status,200);
 const journal=v('journal',[line(L('OTHER'),'50','0'),line(L('CAPITAL'),'0','50')]);assert.equal((await req('accounts/vouchers',journal,owner)).status,200);
 assert.equal((await report('cash',owner,L('CASH'))).data.ledger.balance,30000);
 assert.equal((await report('bank',owner,L('BANK'))).data.ledger.balance,10000);
 assert.equal((await report('ledger',owner,L('PARTY-1'))).data.ledger.balance,160000);
 const pnl=(await report('pnl')).data;assert.equal(pnl.income,200000);assert.equal(pnl.expense,15000);assert.equal(pnl.profit,185000);
 const trial=(await report('trial')).data.rows;assert.equal(trial.reduce((s,x)=>s+x.debit,0),trial.reduce((s,x)=>s+x.credit,0));
 const bs=(await report('balance')).data;assert.equal(bs.assets,bs.liability+bs.equity);
 assert.equal((await report('gst')).data.rows[0].cgst,5000);
 const reverse={date:day,narration:'Reverse duplicate receipt',requestId:randomUUID()};
 const reversePath='accounts/vouchers/'+cashReceipt.data.voucher.id+'/reverse';
 assert.equal((await req(reversePath,reverse,manager)).status,403);
 assert.equal((await req(reversePath,reverse,owner)).status,200);
 assert.equal((await req(reversePath,reverse,owner)).data.replayed,true);
 assert.equal((await report('outstanding')).data.rows[0].outstanding_paise,210000);
 assert.equal((await req('accounts/vouchers/'+inv.voucher_id+'/reverse',{...reverse,requestId:randomUUID()},owner)).status,409);
 // Inter-state TO-PAY invoice uses confirmed consignee, never assumes that freight is collected.
 const inter=await req('accounts/invoices',{...request,partyId:2,biltyNos:[b.bilty_no],placeOfSupply:'22',requestId:randomUUID()},owner);assert.equal(inter.status,200,JSON.stringify(inter.data));assert.equal(inter.data.invoice.igst,5000);assert.equal(inter.data.invoice.paid_paise,0);
 // Branch 2 independent configuration and reverse-charge accounting.
 const config2=await req('accounts/profile',{...p,branchId:2,gstin:'22ABCDE1234F1Z5',stateCode:'22',taxMode:'RCM'},owner);assert.equal(config2.status,200);
 const otherBooking=(await req('bookings',book('CREDIT',2),owner)).data.booking;
 const rcm=await req('accounts/invoices',{...request,branchId:2,partyId:3,profileVersion:config2.data.profile.updated_at,biltyNos:[otherBooking.bilty_no],placeOfSupply:'22',requestId:randomUUID()},owner);
 assert.equal(rcm.status,200,JSON.stringify(rcm.data));assert.equal(rcm.data.invoice.total_paise,100000);assert.equal(rcm.data.invoice.liability_gstin,'22ABCDE1234F1Z5');
 const otherPnl=await req('accounts/report?branch=2&type=pnl&from='+day+'&to='+day,undefined,owner);
 assert.equal(otherPnl.data.income,100000);assert.equal(otherPnl.data.expense,0);
 const compare=await req('accounts/branch-pnl?from='+day+'&to='+day,undefined,owner);assert.equal(compare.status,200);assert.equal(compare.data.rows.find(x=>x.id===2).profit,100000);assert.equal((await req('accounts/branch-pnl?from='+day+'&to='+day,undefined,manager)).status,403);
 assert.equal((await req('accounts/report?branch=2&type=pnl&from='+day+'&to='+day,undefined,manager)).status,403);
 assert.equal((await req('accounts/invoices/'+rcm.data.invoice.id,undefined,manager)).status,403);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM account_vouchers v WHERE (SELECT SUM(debit-credit) FROM account_entries WHERE voucher_id=v.id)<>0').get().n,0);
});

test('Courier billing uses approved per-bilty minimum, scoped party period, stale-rate guard and immutable invoice lines',async t=>{
 const db=openDb(':memory:');
 db.exec("INSERT INTO branches(id,code,name) VALUES(1,'JBP','Jabalpur'),(2,'RPR','Raipur'); INSERT INTO parties(id,branch_id,code,name,city,address,gstin) VALUES(1,1,'A','Test courier','Jabalpur','Test address','23ABCDE1234F1Z5'),(2,1,'B','Test consignee','Jabalpur','Other address','23ABCDE1234F2Z5'); INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'MP20TEST','Truck',100000);");
 const password='StrongPassword123',h=hashPassword(password),u=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 u.run('OWNER','Owner',h,'o@example.com','owner',null);u.run('STAFF','Staff',h,'s@example.com','staff',1);
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(employeeId){const l=await req('login',{employeeId,password});assert.equal(l.status,200);return (await req('verify',{challenge:l.data.challenge,code:otp})).cookie;}
 const owner=await login('OWNER'),staff=await login('STAFF');
 assert.equal((await req('courier-lanes',{employeeId:'STAFF',lane:3},owner)).status,200);
 const config=(await req('accounts/profile',{branchId:1,supplier:'Test Legal Entity',address:'Test address',gstin:'23ABCDE1234F1Z5',stateCode:'23',serviceCode:'9965',taxMode:'FCM',rate:'18.00',localTax:'SGST',confirm:true},owner)).data.profile;
 const book=async (kg,family='BLUE DART')=>{const r=await req('bookings',{clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:1,consigneeId:2,vehicleId:1,destination:'Test city',goods:'Boxes',nag:2,weightKg:kg,paymentMode:'COURIER',courierFamily:family},staff);assert.equal(r.status,200,JSON.stringify(r.data));return r.data.booking;};
 const a=await book('4'),b=await book('15'),c=await book('2','BLUE DART RTO');
 const period='&from='+a.booked_on+'&to='+a.booked_on, path='accounts/courier-unbilled?branch=1&party=1'+period;
 const preview=async()=>{const r=await req(path,undefined,owner);assert.equal(r.status,200,JSON.stringify(r.data));return r.data.rows;};
 assert.equal((await req(path,undefined,staff)).status,403);
 assert.equal((await preview()).filter(x=>x.rate_pending).length,3);
 const rate={branchId:1,partyId:1,location:'Test city',rate:'5',minimum:'50',active:true,expectedRevision:0};
 assert.equal((await req('accounts/courier-rates',rate,staff)).status,403);
 assert.equal((await req('accounts/courier-rates',rate,owner)).status,200);
 assert.equal((await req('accounts/courier-rates',rate,owner)).status,409);
 const rows=await preview();assert.equal(rows.find(x=>x.id===a.id).amount_paise,5000);assert.equal(rows.find(x=>x.id===b.id).amount_paise,7500);assert.equal(rows.find(x=>x.id===c.id).rate_pending,true);assert.equal(rows.find(x=>x.id===c.id).billing_location,'Jabalpur');
 const invoice={branchId:1,partyId:1,biltyNos:[a.bilty_no,b.bilty_no],courierQuotes:Object.fromEntries(rows.map(x=>[x.bilty_no,x.quote_token])),placeOfSupply:'23',deliveryAddress:'Test address',terms:'Test terms',profileVersion:config.updated_at,confirm:true,requestId:randomUUID()};
 assert.equal((await req('accounts/invoices',{...invoice,courierQuotes:{}},owner)).status,409);
 assert.equal((await req('accounts/courier-rates',{...rate,expectedRevision:1,rate:'6'},owner)).status,200);
 assert.equal((await req('accounts/invoices',invoice,owner)).status,409);
 const updated=await preview();invoice.courierQuotes=Object.fromEntries(updated.map(x=>[x.bilty_no,x.quote_token]));
 const posted=await req('accounts/invoices',invoice,owner);assert.equal(posted.status,200,JSON.stringify(posted.data));assert.equal(posted.data.invoice.base_paise,14000);assert.equal(posted.data.invoice.cgst,1260);assert.equal(posted.data.invoice.sgst,1260);
 assert.equal(posted.data.items[0].courier_rate_snapshot.revision,2);
 assert.equal((await req('accounts/invoices',invoice,owner)).data.replayed,true);
 assert.equal((await req('accounts/invoices',{...invoice,requestId:randomUUID()},owner)).status,409);
 assert.equal((await preview()).length,1);
 assert.equal(db.prepare('SELECT SUM(amount_paise) n FROM consignments').get().n,0);
 assert.equal((await req('accounts/courier-unbilled?branch=1&party=2'+period,undefined,owner)).data.rows.length,0);
 assert.equal((await req('accounts/courier-rates',{...rate,expectedRevision:2,rate:'8'},owner)).status,200);
 assert.equal((await req('accounts/invoices/'+posted.data.invoice.id,undefined,owner)).data.invoice.base_paise,14000);
 const generic=await book('9','OTHER');assert.equal(generic.courier_family,null);
 const g=(await preview()).find(x=>x.id===generic.id);assert.equal(g.billing_location,'Test city');assert.equal(g.amount_paise,7200);
 const genericInvoice={...invoice,biltyNos:[generic.bilty_no],courierQuotes:{[generic.bilty_no]:g.quote_token},requestId:randomUUID()};
 const gen=await req('accounts/invoices',genericInvoice,owner);assert.equal(gen.status,200,JSON.stringify(gen.data));assert.equal(gen.data.invoice.base_paise,7200);

 const pdf=await fetch(base+'/api/accounts/invoices/'+posted.data.invoice.id+'/pdf',{headers:{Cookie:owner}});assert.equal(pdf.status,200);const courierPdf=Buffer.from(await pdf.arrayBuffer());assert.equal(courierPdf.subarray(0,5).toString(),'%PDF-');const first=execFileSync('pdftotext',['-f','1','-l','1','-','-'],{input:courierPdf}).toString();const second=execFileSync('pdftotext',['-f','2','-l','2','-','-'],{input:courierPdf}).toString();assert.match(first,/TAX INVOICE \/ COURIER BILL/);assert.match(first,/Minimum \/ bilty/);assert.match(first,/Authorized signatory/);assert.match(second,/BILTY-WISE SUPPORTING DETAILS/);
});

test('Accountant separate login can prepare and print invoices only, owner controls branch scope and role revokes sessions',async t=>{
 const db=openDb(':memory:');
 db.exec("INSERT INTO branches(id,code,name) VALUES(1,'JBP','Jabalpur'),(2,'SHD','Shahdol'); INSERT INTO parties(id,branch_id,code,name,city,address,gstin) VALUES(1,1,'A','Test consignor','Jabalpur','Test address','23ABCDE1234F1Z5'),(2,1,'B','Test consignee','Jabalpur','Other address','23ABCDE1234F2Z5'),(3,2,'A','Other consignor','Shahdol','Test address','23ABCDE1234F1Z5'),(4,2,'B','Other consignee','Shahdol','Other address','23ABCDE1234F2Z5'); INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'MP20TEST','Truck',100000),(2,2,'MP18TEST','Truck',100000);");
 const password='StrongPassword123',h=hashPassword(password),u=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 u.run('OWNER','Owner',h,'o@example.com','owner',null);u.run('MANAGER','Manager',h,'m@example.com','admin',1);u.run('STAFF','Staff',h,'s@example.com','staff',1);
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(employeeId,p=password){const l=await req('login',{employeeId,password:p});assert.equal(l.status,200);const v=await req('verify',{challenge:l.data.challenge,code:otp});assert.equal(v.status,200);return v.cookie;}
 const owner=await login('OWNER'),manager=await login('MANAGER'),staff=await login('STAFF');
 const newAccountant={name:'Test Accountant',role:'accountant',branchId:1,active:true,designation:'Accountant',joiningDate:'2026-12-16',otpDestination:'acct@example.com',password:'TempPassword123',accountantAllBranches:false};
 assert.equal((await req('employees',newAccountant,manager)).status,403);
 const created=await req('employees',newAccountant,owner);assert.equal(created.status,200,JSON.stringify(created.data));const id=created.data.employee.id;
 assert.equal(created.data.employee.role,'accountant');assert.equal(created.data.employee.accountant_all_branches,0);
 assert.equal((await req('employees/'+id+'/reset-password',{password:'OtherPass123456'},manager)).status,403);
 let accountant=await login(id,'TempPassword123');
 assert.equal((await req('accounts/context?branch=1',undefined,accountant)).status,403);
 assert.equal((await req('account/password',{currentPassword:'TempPassword123',newPassword:password},accountant)).status,200);
 accountant=await login(id);
 const ctx=await req('accounts/context?branch=1',undefined,accountant);assert.equal(ctx.status,200);assert.equal(ctx.data.ledgers.length,0);assert.equal(ctx.data.branches.length,1);
 assert.equal((await req('accounts/context?branch=2',undefined,accountant)).status,403);
 for(const path of ['dashboard','bookings','booking-context','parties','vehicles','manifest-context','tracking/123','branches','employees','hr/context','reports/context','security/sessions','accounts/courier-rates?branch=1','accounts/report?branch=1&type=pnl&from=2026-12-01&to=2026-12-28','accounts/vouchers/1','accounts/branch-pnl'])assert.equal((await req(path,undefined,accountant)).status,403,path);
 for(const path of ['bookings','accounts/profile','accounts/courier-rates','accounts/vouchers','accounts/ledger','accounts/vouchers/1/reverse','employees'])assert.equal((await req(path,{},accountant)).status,403,path);
 const config=(await req('accounts/profile',{branchId:1,supplier:'Test Legal Entity',address:'Test address',gstin:'23ABCDE1234F1Z5',stateCode:'23',serviceCode:'9965',taxMode:'FCM',rate:'18.00',localTax:'SGST',confirm:true},owner)).data.profile;
 const billBooking=(await req('bookings',{clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:1,consigneeId:2,vehicleId:1,destination:'Test city',goods:'Boxes',nag:2,weightKg:'4',rate:'100',otherCharges:'0',rateMode:'FIXED',paymentMode:'CREDIT'},owner)).data.booking;
 const list=await req('accounts/unbilled?branch=1',undefined,accountant);assert.equal(list.status,200);assert.equal(list.data.rows[0].bilty_no,billBooking.bilty_no);
 const invoice={branchId:1,partyId:1,biltyNos:[billBooking.bilty_no],placeOfSupply:'23',deliveryAddress:'Test address',terms:'Test terms',profileVersion:config.updated_at,confirm:true,requestId:randomUUID()};
 assert.equal((await req('accounts/invoices',invoice,staff)).status,403);
 assert.equal((await req('accounts/invoices',{...invoice,branchId:2},accountant)).status,403);
 const posted=await req('accounts/invoices',invoice,accountant);assert.equal(posted.status,200,JSON.stringify(posted.data));const inv=posted.data.invoice;
 assert.equal(inv.total_paise,11800);
 assert.equal(db.prepare('SELECT created_by FROM account_vouchers WHERE id=?').get(inv.voucher_id).created_by,id);
 const history=await req('accounts/report?branch=1&type=gst&from='+inv.invoice_date+'&to='+inv.invoice_date,undefined,accountant);assert.equal(history.status,200);assert.equal(history.data.rows[0].id,inv.id);
 const print=await fetch(base+'/api/accounts/invoices/'+inv.id+'/pdf',{headers:{Cookie:accountant}});assert.equal(print.status,200);assert.equal(Buffer.from(await print.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
 assert.equal((await fetch(base+'/api/bilties/'+billBooking.bilty_no+'/pdf',{headers:{Cookie:accountant}})).status,403);
 assert.equal((await fetch(base+'/api/accounts/invoices/'+inv.id+'/pdf',{headers:{Cookie:staff}})).status,403);
 assert.equal((await req('employees/'+id,{...newAccountant,accountantAllBranches:true},owner)).status,200);
 assert.equal((await req('me',undefined,accountant)).status,401);accountant=await login(id);
 assert.equal((await req('accounts/context?branch=2',undefined,accountant)).status,200);
 assert.equal((await req('accounts/context?branch=2',undefined,accountant)).data.branches.length,2);
 assert.equal((await req('bookings?branch=2',undefined,accountant)).status,403);
 assert.equal((await req('employees/'+id,{...newAccountant,role:'staff',accountantAllBranches:false},owner)).status,200);
 assert.equal((await req('me',undefined,accountant)).status,401);accountant=await login(id);
 assert.equal((await req('accounts/invoices/'+inv.id,undefined,accountant)).status,403);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});
