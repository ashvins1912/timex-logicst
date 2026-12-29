import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';

test('credit tariff by branch, party and destination, minimum freight, quote revision and invoice party',async t=>{
 const db=openDb(':memory:');
 db.exec("INSERT INTO branches(id,code,name) VALUES(1,'JBP','Jabalpur'),(2,'RPR','Raipur'); INSERT INTO parties(id,branch_id,code,name,city,address,gstin) VALUES(1,1,'A','Party A','Jabalpur','Address A','23ABCDE1234F1Z5'),(2,1,'B','Party B','Jabalpur','Address B','23ABCDE1234F2Z5'),(3,2,'A','Other party','Raipur','Other address','22ABCDE1234F1Z5'); INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'MP20TEST','Truck',100000);");
 const password='StrongPassword123',hash=hashPassword(password),insert=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 insert.run('OWNER','Owner',hash,'o@example.com','owner',null);insert.run('MANAGER','Manager',hash,'m@example.com','admin',1);insert.run('STAFF','Staff',hash,'s@example.com','staff',1);insert.run('OTHER','Other',hash,'x@example.com','admin',2);
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(employeeId){const l=await req('login',{employeeId,password});assert.equal(l.status,200);const v=await req('verify',{challenge:l.data.challenge,code:otp});assert.equal(v.status,200);return v.cookie;}
 const owner=await login('OWNER'),manager=await login('MANAGER'),staff=await login('STAFF'),other=await login('OTHER');
 const rate=(partyId=1,destination='',rateMode='WEIGHT',price='8.00',minimum='150.00')=>({branchId:1,partyId,destination,rateMode,rate:price,minimum,active:true});
 assert.equal((await req('credit-rates',rate(),staff)).status,403);assert.equal((await req('credit-rates',rate(),manager)).status,403);assert.equal((await req('credit-rates',rate(),other)).status,403);
 const fallback=await req('credit-rates',rate(),owner);assert.equal(fallback.status,200,JSON.stringify(fallback.data));const df=fallback.data.record;
 const r=await req('credit-rates',rate(1,'Raipur','WEIGHT','10.00','200.00'),owner);assert.equal(r.status,200);const loc=r.data.record;
 const fixed=(await req('credit-rates',rate(1,'Rewa','FIXED','450.00','0'),owner)).data.record;
 const nag=(await req('credit-rates',rate(2,'Raipur','NAG','60.00','100.00'),owner)).data.record;
 assert.equal((await req('credit-rates',rate(1,' raipur ','WEIGHT','12','100'),owner)).status,409);
 assert.equal((await req('credit-rates',undefined,other)).status,403);
 assert.equal((await req('booking-context',undefined,owner)).data.creditRates.length,4);assert.equal((await req('booking-context',undefined,staff)).data.creditRates.length,0);
 assert.equal((await req('booking-context',undefined,other)).data.creditRates.length,0);
 const draft=(changes={})=>({clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:1,consigneeId:2,creditPartyId:1,vehicleId:1,destination:'  RAIPUR  ',goods:'Boxes',nag:2,weightKg:'10.000',rate:'10.00',otherCharges:'5.00',rateMode:'WEIGHT',paymentMode:'CREDIT',creditRateId:loc.id,creditRateRevision:loc.revision,...changes});
 const low=draft();
 assert.equal((await req('bookings',{...low,rate:'9.00'},owner)).status,409);
 assert.equal((await req('bookings',{...low,creditRateId:df.id},owner)).status,409);
 const booked=await req('bookings',low,owner);assert.equal(booked.status,200,JSON.stringify(booked.data));const b=booked.data.booking;
 assert.equal(b.freight_paise,20000);assert.equal(b.amount_paise,20500);assert.equal(b.credit_party_id,1);assert.equal(JSON.parse(b.credit_rate_snapshot).basePaise,10000);
 const high=await req('bookings',draft({weightKg:'30.000'}),owner);assert.equal(high.data.booking.amount_paise,30500);
 const defaultBooking=await req('bookings',draft({destination:'Satna',rate:'8.00',creditRateId:df.id,creditRateRevision:df.revision}),owner);assert.equal(defaultBooking.data.booking.amount_paise,15500);
 const fixedBooking=await req('bookings',draft({destination:'Rewa',rateMode:'FIXED',rate:'450.00',creditRateId:fixed.id,creditRateRevision:fixed.revision}),owner);assert.equal(fixedBooking.data.booking.amount_paise,45500);
 const perNag=await req('bookings',draft({creditPartyId:2,rateMode:'NAG',rate:'60.00',creditRateId:nag.id,creditRateRevision:nag.revision}),owner);assert.equal(perNag.data.booking.amount_paise,12500);assert.equal(perNag.data.booking.credit_party_id,2);
 assert.equal((await req('bookings',draft({creditPartyId:2,destination:'Satna'}),owner)).status,409);
 // Bilties without a tariff ID cannot bypass an existing contract.
 const missing={...draft()};delete missing.creditRateId;delete missing.creditRateRevision;assert.equal((await req('bookings',missing,owner)).status,409);
 const update=await req('credit-rates/'+loc.id,{...rate(1,'Raipur','WEIGHT','12.00','250.00'),expectedRevision:loc.revision},owner);assert.equal(update.status,200);
 assert.equal((await req('bookings',low,owner)).data.replayed,true);assert.equal((await req('bookings',low,owner)).data.booking.amount_paise,20500);
 assert.equal((await req('bookings',draft(),owner)).status,409);
 const fresh=draft({rate:'12.00',creditRateRevision:update.data.record.revision});assert.equal((await req('bookings',fresh,owner)).data.booking.amount_paise,25500);
 assert.equal((await req('credit-rates/'+loc.id,{...rate(1,'Raipur','WEIGHT','12.00','250.00'),expectedRevision:loc.revision},owner)).status,409);
 // Owner-approved amendment uses the current rate and cannot be silently repriced while pending.
 const edit=await req('bookings/'+b.id+'/edits',{...fresh,weightKg:'35.000',expectedRevision:1,reason:'Correct weight'},owner);assert.equal(edit.status,200,JSON.stringify(edit.data));
 assert.equal((await req('booking-edits/'+edit.data.requestId+'/decision',{decision:'approved'},owner)).status,200);
 const after=(await req('bookings',undefined,owner)).data.bookings.find(x=>x.id===b.id);assert.equal(after.amount_paise,42500);assert.equal(after.revision,2);
 const config=(await req('accounts/profile',{branchId:1,supplier:'Test entity',address:'Test address',gstin:'23ABCDE1234F1Z5',stateCode:'23',serviceCode:'9965',taxMode:'FCM',rate:'5.00',localTax:'SGST',confirm:true},owner)).data.profile;
 const inv={branchId:1,partyId:1,biltyNos:[perNag.data.booking.bilty_no],placeOfSupply:'23',deliveryAddress:'Test',terms:'',confirm:true,profileVersion:config.updated_at,requestId:randomUUID()};
 assert.equal((await req('accounts/invoices',inv,owner)).status,409);
 const billed=await req('accounts/invoices',{...inv,partyId:2,requestId:randomUUID()},owner);assert.equal(billed.status,200,JSON.stringify(billed.data));assert.equal(billed.data.invoice.base_paise,12500);
 // No configured party pricing impacts non-credit payment modes.
 const paid=draft({paymentMode:'PAID',paymentStatus:'CASH',rateMode:'FIXED',rate:'30.00'});delete paid.creditPartyId;delete paid.creditRateId;delete paid.creditRateRevision;
 assert.equal((await req('bookings',paid,staff)).data.booking.amount_paise,3500);
 const pdf=await fetch(base+'/api/bilties/'+after.bilty_no+'/pdf?format=a5',{headers:{Cookie:staff}});assert.equal(pdf.status,200);assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
 // Staff may book and dispatch CREDIT without any rate, even if forged monetary input is sent.
 const privateDraft=draft({rate:'99999.99',otherCharges:'777.77'});
 const pending=await req('bookings',privateDraft,staff);
 assert.equal(pending.status,200,JSON.stringify(pending.data));const pb=pending.data.booking;
 assert.equal(pb.credit_pricing_pending,1);
 const secretKeys=['amount_paise','rate_paise','freight_paise','other_paise','credit_rate_snapshot','rate_mode','initial_hash'];
 const verifyHidden=x=>{assert.equal(x.credit_amount_hidden,true);for(const k of secretKeys)assert.equal(Object.hasOwn(x,k),false,k);};
 verifyHidden(pb);
 assert.equal((await req('bookings',undefined,owner)).data.bookings.find(x=>x.id===pb.id).amount_paise,0);
 const pricing={expectedRevision:1,rateMode:'WEIGHT',rate:'12.00',otherCharges:'13.63',creditRateId:loc.id,creditRateRevision:update.data.record.revision};
 const pricingPath='bookings/'+pb.id+'/credit-price';
 assert.equal((await req(pricingPath,pricing,manager)).status,403);
 assert.equal((await req(pricingPath,pricing,staff)).status,403);
 const pendingInvoice={...inv,partyId:1,biltyNos:[pb.bilty_no],requestId:randomUUID()};
 assert.equal((await req('accounts/invoices',pendingInvoice,owner)).status,409);
 const manifest=await req('manifests',{originBranchId:1,destinationBranchId:2,vehicleId:1,driverName:'Test Driver',consignmentIds:[pb.id]},manager);
 assert.equal(manifest.status,200,JSON.stringify(manifest.data));const mid=manifest.data.manifest.id;
 assert.equal(manifest.data.items[0].amount_paise,null);
 const priced=await req(pricingPath,pricing,owner);assert.equal(priced.status,200,JSON.stringify(priced.data));assert.equal(priced.data.booking.amount_paise,26363);
 assert.equal(priced.data.booking.credit_pricing_pending,0);
 for(const account of [staff,manager]){
  const list=await req('bookings',undefined,account);verifyHidden(list.data.bookings.find(x=>x.id===pb.id));
  assert.equal((await req('credit-rates',undefined,account)).status,403);
  assert.equal((await req('booking-context',undefined,account)).data.creditRates.length,0);
  assert.equal((await req('accounts/context?branch=1',undefined,account)).status,403);
  assert.equal((await req('manifests/'+mid,undefined,account)).data.items[0].amount_paise,null);
 }
 verifyHidden((await req('bookings',privateDraft,staff)).data.booking);
 assert.equal((await req('manifests/'+mid,undefined,owner)).data.items[0].amount_paise,26363);
 async function pdfText(path,cookie){const r=await fetch(base+'/api/'+path,{headers:{Cookie:cookie}});assert.equal(r.status,200);return execFileSync('pdftotext',['-','-'],{input:Buffer.from(await r.arrayBuffer())}).toString();}
 for(const path of ['bilties/'+pb.bilty_no+'/pdf?format=a4','manifests/'+mid+'/pdf']){
  const staffText=await pdfText(path,staff),ownerText=await pdfText(path,owner);
  assert.match(staffText,/Owner only/);assert.doesNotMatch(staffText,/263\.63/);assert.match(ownerText,/263\.63/);
 }
 assert.equal((await req('accounts/invoices',pendingInvoice,owner)).status,200);
 // A staff edit of a priced booking cannot see or preserve the private price.
 const change=await req('bookings/'+b.id+'/edits',{...fresh,weightKg:'40.000',expectedRevision:2,reason:'Update weight'},staff);
 assert.equal(change.status,200,JSON.stringify(change.data));
 const edits=(await req('booking-edits',undefined,staff)).data.requests.find(x=>x.id===change.data.requestId);
 verifyHidden(JSON.parse(edits.previous_values));assert.equal(Object.hasOwn(JSON.parse(edits.proposal),'total'),false);
 assert.equal((await req('booking-edits/'+change.data.requestId+'/decision',{decision:'approved'},owner)).status,200);
 assert.equal((await req('bookings',undefined,owner)).data.bookings.find(x=>x.id===b.id).credit_pricing_pending,1);

});
