import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';
import {renderPdf} from '../apps/api/src/services/printing.js';

const pdfPage=(bytes,n)=>execFileSync('pdftotext',['-f',String(n),'-l',String(n),'-','-'],{input:bytes}).toString();
test('invoice rounds only configured totals, posts exact reversible-sign adjustment, snapshots bank and prints support on page two',async t=>{
 const db=openDb(':memory:');db.exec("INSERT INTO branches(id,code,name) VALUES(1,'HUB','Test branch'); INSERT INTO parties(id,branch_id,code,name,city,address,gstin) VALUES(1,1,'A','Synthetic consignor','Test city','Test address','23ABCDE1234F1Z5'),(2,1,'B','Synthetic consignee','Test city','Other address','23ABCDE1234F2Z5'); INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'TEST VEHICLE','Truck',1000000)");
 const pw='StrongTestPassword123',hash=hashPassword(pw),u=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');u.run('OWNER','Owner',hash,'o@example.com','owner',null);u.run('ACCT','Accountant',hash,'acct@example.com','accountant',1);u.run('STAFF','Staff',hash,'s@example.com','staff',1);
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port,raw=(path,data,cookie)=>fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});
 async function req(path,data,cookie){const r=await raw(path,data,cookie);return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(id){const l=await req('login',{employeeId:id,password:pw});assert.equal(l.status,200);return (await req('verify',{challenge:l.data.challenge,code:otp})).cookie;}
 const owner=await login('OWNER'),acct=await login('ACCT'),staff=await login('STAFF');
 const cfg={branchId:1,supplier:'Synthetic transport entity',address:'Sample registered address',gstin:'23ABCDE1234F1Z5',stateCode:'23',serviceCode:'9965',taxMode:'FCM',rate:'5.00',localTax:'SGST',confirm:true,roundInvoice:true,bankName:'Example bank',bankAccountName:'Sample account holder',bankAccountNo:'000012345678',bankIfsc:'TEST0ABC123'};
 assert.equal((await req('accounts/profile',cfg,acct)).status,403);assert.equal((await req('accounts/profile',{...cfg,bankIfsc:'TEST1ABC123'},owner)).status,400);
 assert.equal((await req('accounts/profile',{...cfg,bankAccountNo:''},owner)).status,400);
 const config=(await req('accounts/profile',cfg,owner)).data.profile;
 const book=async(rate,destination='Synthetic delivery location')=>{const r=await req('bookings',{clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:1,consigneeId:2,vehicleId:1,destination,goods:'Synthetic packages',nag:1,weightKg:'1',rate,rateMode:'NAG',otherCharges:'0',paymentMode:'CREDIT'},owner);assert.equal(r.status,200,JSON.stringify(r.data));return r.data.booking;};
 const invoice=async(b,profileVersion=config.updated_at,cookie=acct)=>req('accounts/invoices',{branchId:1,partyId:1,biltyNos:[b.bilty_no],placeOfSupply:'23',deliveryAddress:'Sample delivery address',confirm:true,profileVersion,requestId:randomUUID()},cookie);
 const down=await invoice(await book('100.20'));assert.equal(down.status,200,JSON.stringify(down.data));const d=down.data.invoice;
 assert.equal(d.base_paise,10020);assert.equal(d.cgst+d.sgst,501);assert.equal(d.roundoff_paise,-21);assert.equal(d.total_paise,10500);
 const up=await invoice(await book('100.80'));assert.equal(up.status,200);const u1=up.data.invoice;assert.equal(u1.roundoff_paise,16);assert.equal(u1.total_paise,10600);assert.equal(u1.cgst+u1.sgst,504);
 const ledger=db.prepare("SELECT id FROM account_ledgers WHERE code='ROUND-OFF' AND branch_id=1").get().id;
 assert.deepEqual({...db.prepare('SELECT debit,credit FROM account_entries WHERE voucher_id=? AND ledger_id=?').get(d.voucher_id,ledger)},{debit:21,credit:0});
 assert.deepEqual({...db.prepare('SELECT debit,credit FROM account_entries WHERE voucher_id=? AND ledger_id=?').get(u1.voucher_id,ledger)},{debit:0,credit:16});
 assert.equal(db.prepare('SELECT COUNT(*) n FROM account_vouchers v WHERE (SELECT SUM(debit-credit) FROM account_entries WHERE voucher_id=v.id)<>0').get().n,0);
 assert.equal((await req('accounts/invoices/'+d.id,undefined,acct)).data.invoice.outstanding_paise,10500);
 const changed=(await req('accounts/profile',{...cfg,roundInvoice:false,bankAccountNo:'999998888877'},owner)).data.profile;
 const next=await book('100.20');assert.equal((await invoice(next)).status,409);
 const exact=await invoice(next,changed.updated_at);assert.equal(exact.status,200);assert.equal(exact.data.invoice.total_paise,10521);assert.equal(exact.data.invoice.roundoff_paise,0);
 assert.equal(JSON.parse(d.supplier_snapshot).bank_account_no,'000012345678');
 assert.equal((await raw('accounts/invoices/'+d.id+'/pdf',undefined,staff)).status,403);
 const pdf=await raw('accounts/invoices/'+d.id+'/pdf',undefined,acct);assert.equal(pdf.status,200,await pdf.clone().text().then(s=>s.slice(0,100)));const bytes=Buffer.from(await pdf.arrayBuffer());
 const first=pdfPage(bytes,1),second=pdfPage(bytes,2);
 assert.match(first,/TAX INVOICE \/ CREDIT BILL/);assert.match(first,/BILL TO/);assert.match(first,/PAN: ABCDE1234F/);assert.match(first,/GRAND TOTAL/);assert.match(first,/Rupees One Hundred Five Only/);assert.match(first,/Round off/);assert.match(first,/0\.21/);
 assert.match(first,/000012345678/);assert.match(first,/TEST0 \(ZERO\) ABC123/);assert.doesNotMatch(first,/999998888877/);assert.match(first,/Authorized signatory/);
 assert.match(second,/BILTY-WISE SUPPORTING DETAILS/);assert.match(second,new RegExp(String(down.data.items[0].bilty_no)));assert.match(second,/TOTAL/);assert.doesNotMatch(first,/BILTY-WISE SUPPORTING DETAILS/);
 if(process.env.TIMEX_INVOICE_FORMAT_PDF)writeFileSync(process.env.TIMEX_INVOICE_FORMAT_PDF,bytes);
 const exactPdf=await raw('accounts/invoices/'+exact.data.invoice.id+'/pdf',undefined,acct);assert.equal(exactPdf.status,200);assert.match(pdfPage(Buffer.from(await exactPdf.arrayBuffer()),1),/Rupees One Hundred Five and Twenty One Paise Only/);
});
test('large invoice keeps legal summary and signature on page 1 and all supporting details starting page 2',async()=>{
 const items=Array.from({length:32},(_,i)=>({id:i+1,bilty_no:String(410001+i),nag:1,weight_grams:2000,destination:'Synthetic location '+String(i+1).padStart(2,'0')+' '+('Long locality name '.repeat(3)),goods:'Test packages',vehicle:'TEST VEHICLE',origin:'Test branch',consignor:'Test consignor',consignee:'Test consignee',payment_mode:'CREDIT',booked_on:'2025-12-01',rate_mode:'NAG',rate_paise:10000,other_paise:0,amount_paise:10000}));
 const invoice={invoice_no:'TEST-0001',invoice_date:'2025-12-31',supplier_snapshot:JSON.stringify({supplier:'Synthetic supplier',address:'Long synthetic address '.repeat(9),gstin:'23ABCDE1234F1Z5',service_code:'9965',bank_name:'Synthetic bank',bank_account_name:'Test account holder',bank_account_no:'000000001234',bank_ifsc:'TEST0ABC123',round_invoice:1}),party_snapshot:JSON.stringify({name:'Synthetic customer',address:'Synthetic customer address '.repeat(8),city:'Test city',gstin:'23ABCDE1234F2Z5'}),place_of_supply:'23',delivery_address:'Sample delivery address '.repeat(8),liability_gstin:'23ABCDE1234F1Z5',tax_mode:'FCM',rate_bps:1800,base_paise:320000,cgst:28800,sgst:28800,utgst:0,igst:0,roundoff_paise:0,total_paise:377600,terms:'Test payment terms '.repeat(12)};
 const bytes=await renderPdf('invoice','a4',{invoice,items});
 const first=pdfPage(bytes,1),second=pdfPage(bytes,2);
 assert.match(first,/Authorized signatory/);assert.match(first,/BANK ACCOUNT DETAILS/);assert.match(first,/Other locations/);assert.match(second,/BILTY-WISE SUPPORTING DETAILS/);
 const whole=execFileSync('pdftotext',['-','-'],{input:bytes}).toString();assert.match(whole,/410032/);assert.match(whole,/FULL LOCATION-WISE APPENDIX/);assert.match(whole,/3,200\.00/);
 if(process.env.TIMEX_LARGE_INVOICE_PDF)writeFileSync(process.env.TIMEX_LARGE_INVOICE_PDF,bytes);
});
