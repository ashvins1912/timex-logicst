import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';
import {restoreEncryptedBackup} from '../apps/api/src/services/backup.js';

test('cross-module acceptance: concurrent booking retries, approval, CREDIT secrecy, shipment, invoice, payment, report and restored records',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'timex-final-')),db=openDb(join(dir,'live.sqlite')),key=randomBytes(32).toString('base64'),pw='SyntheticAcceptance123!';
 const rows=[['OWNER','owner',null],['ORIGIN','staff',1],['DEST','staff',2],['MANAGER','admin',1]];
 db.exec("INSERT INTO branches(id,code,name) VALUES(1,'A','Synthetic Origin'),(2,'B','Synthetic Destination'); INSERT INTO parties(id,branch_id,code,name,city,address,gstin) VALUES(1,1,'P1','Synthetic consignor','Origin','Test address','23ABCDE1234F1Z5'),(2,1,'P2','Synthetic consignee','Destination','Test address','23ABCDE1234F2Z5'),(3,2,'P1','Reverse consignor','Destination','Test address','23ABCDE1234F1Z5'),(4,2,'P2','Reverse consignee','Origin','Test address','23ABCDE1234F2Z5'); INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'TEST01','Truck',500000)");
 const insert=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)'),h=hashPassword(pw);
 for(const [id,role,branch] of rows)insert.run(id,'Synthetic '+id,h,id.toLowerCase()+'@example.invalid',role,branch);
 let code;const app=makeServer({db,deliverOtp:async(_,otp)=>{code=otp;},backupSettings:{dir:join(dir,'backup'),key,auto:false}});await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(async()=>{await new Promise(r=>app.close(r));await rm(dir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+app.address().port;
 async function req(path,data,cookie){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function ok(path,data,cookie){const r=await req(path,data,cookie);assert.equal(r.status,200,path+': '+JSON.stringify(r.data));return r.data;}
 async function login(employeeId){const l=await ok('login',{employeeId,password:pw});const v=await req('verify',{challenge:l.challenge,code});assert.equal(v.status,200);return v.cookie;}
 const owner=await login('OWNER'),origin=await login('ORIGIN'),dest=await login('DEST'),manager=await login('MANAGER');
 const draft=(branch=1,mode='PAID')=>({clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:branch,consignorId:branch===1?1:3,consigneeId:branch===1?2:4,destination:branch===1?'Destination':'Origin',goods:'Synthetic boxes',nag:2,weightKg:'10.000',rate:'30.00',otherCharges:'0',rateMode:'FIXED',paymentMode:mode,...(mode==='PAID'?{paymentStatus:'CASH'}:{})});
 // Concurrent cross-branch writes and repeated temporary references must be exactly-once.
 const drafts=Array.from({length:20},(_,i)=>draft(i%2+1));
 const results=await Promise.all(drafts.flatMap(d=>[ok('bookings',d,d.branchId===1?origin:dest),ok('bookings',d,d.branchId===1?origin:dest)]));
 for(let i=0;i<drafts.length;i++)assert.equal(results[i*2].booking.bilty_no,results[i*2+1].booking.bilty_no);
 const numbers=results.map(r=>r.booking.bilty_no);assert.equal(new Set(numbers).size,20);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM consignments').get().n,20);
 const creditDraft={...draft(1,'CREDIT'),creditPartyId:1,rate:'99999.99'};
 const b=(await ok('bookings',creditDraft,origin)).booking;assert.equal(b.credit_pricing_pending,1);assert.equal(Object.hasOwn(b,'amount_paise'),false);
 const edit={...creditDraft,nag:3,expectedRevision:1,reason:'Correct package count'};
 const e=await ok('bookings/'+b.id+'/edits',edit,origin);
 assert.equal(db.prepare('SELECT nag FROM consignments WHERE id=?').get(b.id).nag,2);
 assert.equal((await req('booking-edits/'+e.requestId+'/decision',{decision:'approved'},manager)).status,403);
 await ok('booking-edits/'+e.requestId+'/decision',{decision:'approved'},owner);
 assert.equal(db.prepare('SELECT nag FROM consignments WHERE id=?').get(b.id).nag,3);
 assert.equal(db.prepare('SELECT requested_by FROM booking_edits WHERE id=?').get(e.requestId).requested_by,'ORIGIN');
 assert.equal((await ok('booking-edits',undefined,origin)).requests.find(x=>x.id===e.requestId).status,'approved');
 const price={expectedRevision:2,rateMode:'FIXED',rate:'345.67',otherCharges:'0'};
 assert.equal((await req('bookings/'+b.id+'/credit-price',price,origin)).status,403);
 const priced=(await ok('bookings/'+b.id+'/credit-price',price,owner)).booking;assert.equal(priced.amount_paise,34567);
 const m=await ok('manifests',{originBranchId:1,destinationBranchId:2,vehicleId:1,driverName:'Synthetic Driver',consignmentIds:[b.id]},manager);
 assert.equal(m.items[0].amount_paise,null);
 const mid=m.manifest.id,no=b.bilty_no;
 await ok('manifests/'+mid+'/load',{biltyNo:no},origin);
 await ok('manifests/shipment-scan',{action:'outscan',biltyNo:no},origin);
 await ok('manifests/'+mid+'/dispatch',{},manager);
 await ok('manifests/shipment-scan',{action:'inscan',biltyNo:no,nagReceived:3},dest);
 const png='iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWP4DwYMEAoAU7oL9W/sIDEAAAAASUVORK5CYII=';
 await ok('tracking/'+no+'/deliver',{receiver:'Synthetic Receiver',deliveredNag:3,note:'Test receipt',podType:'image/png',podBase64:png},dest);
 assert.equal((await ok('tracking/'+no,undefined,dest)).shipment.status,'Delivered');
 const config=(await ok('accounts/profile',{branchId:1,supplier:'Synthetic legal entity',address:'Test address',gstin:'23ABCDE1234F1Z5',stateCode:'23',serviceCode:'9965',taxMode:'FCM',rate:'5.00',localTax:'SGST',confirm:true},owner)).profile;
 const inv=(await ok('accounts/invoices',{branchId:1,partyId:1,biltyNos:[no],placeOfSupply:'23',deliveryAddress:'Test',terms:'',profileVersion:config.updated_at,confirm:true,requestId:randomUUID()},owner)).invoice;
 assert.equal(inv.base_paise,34567);
 const ledgers=(await ok('accounts/context?branch=1',undefined,owner)).ledgers,L=c=>ledgers.find(x=>x.code===c).id;
 await ok('accounts/vouchers',{branchId:1,date:inv.invoice_date,kind:'receipt',narration:'Synthetic partial receipt',requestId:randomUUID(),invoiceId:inv.id,lines:[{ledgerId:L('CASH'),debit:'100.00',credit:'0'},{ledgerId:L('PARTY-1'),debit:'0',credit:'100.00'}]},owner);
 const period='from='+inv.invoice_date+'&to='+inv.invoice_date;
 const out=await ok('accounts/report?branch=1&type=outstanding&'+period,undefined,owner);
 assert.equal(out.rows.find(x=>x.id===inv.id||x.invoice_id===inv.id||x.invoice_no===inv.invoice_no).outstanding_paise,inv.total_paise-10000);
 const r=await ok('reports?type=payments&branch=1&'+period,undefined,origin);assert.ok(r.rows.every(x=>!Object.hasOwn(x,'freight')));
 assert.equal((await req('accounts/context?branch=1',undefined,origin)).status,403);
 const pdf=await fetch(base+'/api/bilties/'+no+'/pdf?format=thermal80',{headers:{Cookie:dest}});assert.equal(pdf.status,200);
 const text=execFileSync('pdftotext',['-','-'],{input:Buffer.from(await pdf.arrayBuffer())}).toString();assert.match(text,/Owner only/);assert.doesNotMatch(text,/345\.67/);
 const bk=(await ok('security/backups',{confirm:true},owner)).backup;
 const downloaded=await fetch(base+'/api/security/backups/'+bk.name,{headers:{Cookie:owner}});assert.equal(downloaded.status,200);
 const archive=join(dir,'download.timexbak');await writeFile(archive,Buffer.from(await downloaded.arrayBuffer()),{mode:0o600});
 const restoredPath=join(dir,'recovered.sqlite');await restoreEncryptedBackup(archive,restoredPath,key);
 const restored=new DatabaseSync(restoredPath,{readOnly:true});try{
  assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.equal(restored.prepare('PRAGMA foreign_key_check').all().length,0);
  assert.equal(restored.prepare('SELECT COUNT(*) n FROM consignments').get().n,21);
  assert.equal(restored.prepare('SELECT nag FROM consignments WHERE id=?').get(b.id).nag,3);
  assert.equal(restored.prepare('SELECT amount_paise FROM consignments WHERE id=?').get(b.id).amount_paise,34567);
  assert.equal(restored.prepare('SELECT actor_id FROM delivery_records WHERE consignment_id=?').get(b.id).actor_id,'DEST');
  assert.equal(restored.prepare("SELECT actor_id FROM manifest_events WHERE manifest_id=? AND event='outscan'").get(mid).actor_id,'ORIGIN');
  assert.equal(restored.prepare('SELECT total_paise FROM freight_invoices WHERE id=?').get(inv.id).total_paise,inv.total_paise);
  assert.equal(restored.prepare('SELECT SUM(amount_paise) amount FROM invoice_allocations WHERE invoice_id=?').get(inv.id).amount,10000);
  for(const table of ['sessions','challenges','rate_limits'])assert.equal(restored.prepare('SELECT COUNT(*) n FROM '+table).get().n,0);
 }finally{restored.close();}
});
