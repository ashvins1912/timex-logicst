import {createHash} from 'node:crypto';
import {businessDate} from '../../../../packages/shared/src/business-date.js';
import {requireBilty} from '../../../../packages/shared/src/bilty-identifier.js';
import {calculateBooking} from '../../../../packages/shared/src/booking-pricing.js';
const err=(status,message)=>Object.assign(Error(message),{status});
const fail=(status,message)=>{throw err(status,message);};
const now=()=>new Date().toISOString();
const calendarDay=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const allowed=['CASH','UPI','N/A','SHOP CREDIT','NEELESH HOLD','STAFF HOLD','SHOP HOLD'];
const tx=(db,fn)=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}};
const date=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||v<'1900-01-01'||v>'2100-12-31'||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)fail(400,'Invalid date.');return v;};
const id=v=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<1||!/^\d+$/.test(String(v)))fail(400,'Invalid branch.');return n;};
const money=v=>{if(typeof v!=='string'||!/^\d{1,9}(\.\d{1,2})?$/.test(v))fail(400,'Invalid amount.');const [r,p='']=v.split('.');return Number(r)*100+Number(p.padEnd(2,'0'));};
const txt=(v,max=250)=>{if(typeof v!=='string'||v.length>max||/[\u0000-\u001f\u007f]/.test(v))fail(400,'Invalid text.');return v.trim();};
const audit=(db,a,action,target)=>db.prepare("INSERT INTO master_audit(actor_id,action,entity,target_id,occurred_at) VALUES(?,?,'staff_cash',?,?)").run(a.id,action,String(target),now());
function authorize(a){if(a.must_change_password||!['owner','admin','staff'].includes(a.role))fail(403,'Staff cash access denied.');}
function scope(a,branch,employee){authorize(a);if(a.role!=='owner'&&a.branch_id!==branch)fail(403,'Branch access denied.');if(a.role==='staff'&&a.id!==employee)fail(403,'Own collection access only.');}
const collectionSources=`SELECT c.id consignment_id,c.bilty_no,c.branch_id,d.created_by employee_id,c.booked_on collection_day,'BOOKING' phase,c.amount_paise booked_amount
 FROM consignments c JOIN booking_details d ON d.consignment_id=c.id WHERE d.payment_mode='PAID'
 UNION ALL SELECT c.id,c.bilty_no,l.branch_id,l.actor_id,date(l.delivered_at,'+05:30'),'DELIVERY',c.amount_paise
 FROM consignments c JOIN booking_details d ON d.consignment_id=c.id JOIN delivery_records l ON l.consignment_id=c.id
 WHERE d.payment_mode='TO-PAY' AND c.status='Delivered'`;
function source(db,number,phase){
 if(!['BOOKING','DELIVERY'].includes(phase))fail(400,'Invalid collection phase.');
 const c=requireBilty(db,number);const r=db.prepare('SELECT * FROM ('+collectionSources+') WHERE consignment_id=? AND phase=?').get(c.id,phase);
 if(!r)fail(409,'No matching PAID booking or completed TO-PAY delivery.');
 return r;
}
export function recordCollectionInTx(db,a,data){
 if(!db.isTransaction)throw Error('Atomic collection transaction required.');
  const s=source(db,data.biltyNo,data.phase);scope(a,s.branch_id,s.employee_id);
  const mode=data.mode;if(!allowed.includes(mode)||(s.phase==='BOOKING'&&!['CASH','UPI'].includes(mode)))fail(400,'Select valid collection mode.');
  const amount=s.phase==='BOOKING'?s.booked_amount:money(data.actualAmount);
  if(s.phase==='BOOKING'&&data.actualAmount!==undefined&&money(data.actualAmount)!==amount)fail(409,'PAID amount must match the saved booking.');
  if(['CASH','UPI'].includes(mode)&&amount<=0)fail(400,'Collection amount must be positive.');
  const old=db.prepare('SELECT * FROM staff_collections WHERE consignment_id=? AND phase=?').get(s.consignment_id,s.phase);
  if(old){if(old.mode!==mode||old.amount_paise!==amount)fail(409,'Collection already recorded; correction requires a separate audited adjustment.');return {collection:old,replayed:true};}
  db.prepare('INSERT INTO staff_collections VALUES(?,?,?,?,?,?,?,?,?)').run(s.consignment_id,s.phase,s.branch_id,s.employee_id,s.collection_day,mode,amount,a.id,now());
  audit(db,a,'collection_recorded',s.consignment_id);
  return {collection:db.prepare('SELECT * FROM staff_collections WHERE consignment_id=? AND phase=?').get(s.consignment_id,s.phase),replayed:false};
}
function recordCollection(db,a,data){return tx(db,()=>recordCollectionInTx(db,a,data));}
function recordDeposit(db,a,data){
 if(!['owner','admin'].includes(a.role))fail(403,'Only Owner or Manager can record deposits.');
 const branch=id(data.branchId),employee=txt(data.employeeId,80),day=date(data.collectionDay),paid=date(data.depositDay),cash=money(data.cash),upi=money(data.upi),note=txt(data.note??'');
 scope(a,branch,employee);
 if(!employee||!db.prepare('SELECT 1 FROM employees WHERE id=?').get(employee)||!db.prepare('SELECT 1 FROM branches WHERE id=?').get(branch))fail(404,'Employee or branch not found.');
 if(paid<day||paid>calendarDay()||day>businessDate())fail(400,'Invalid deposit date.');
 if(cash+upi<=0)fail(400,'Deposit must include positive Cash or UPI.');
 if(typeof data.clientId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(data.clientId))fail(400,'Invalid deposit ID.');
 return tx(db,()=>{
  const existing=db.prepare('SELECT * FROM staff_deposits WHERE client_id=?').get(data.clientId);
  if(existing){scope(a,existing.branch_id,existing.employee_id);if(existing.branch_id!==branch||existing.employee_id!==employee||existing.collection_day!==day||existing.deposit_day!==paid||existing.cash_paise!==cash||existing.upi_paise!==upi||existing.note!==note||existing.recorded_by!==a.id)fail(409,'Deposit ID already used.');return {deposit:existing,replayed:true};}
  // A deposit belongs to a verified person's branch/activity day; never guess cross-branch attribution.
  const activity=db.prepare('SELECT 1 FROM ('+collectionSources+') WHERE branch_id=? AND employee_id=? AND collection_day=? LIMIT 1').get(branch,employee,day);
  if(!activity&&!db.prepare("SELECT 1 FROM employees WHERE id=? AND branch_id=?").get(employee,branch))fail(403,'Employee has no assignment or collection in this branch.');
  const row=db.prepare('INSERT INTO staff_deposits(client_id,branch_id,employee_id,collection_day,deposit_day,cash_paise,upi_paise,note,recorded_by,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(data.clientId,branch,employee,day,paid,cash,upi,note,a.id,now());
  audit(db,a,'deposit_recorded',row.lastInsertRowid);return {deposit:db.prepare('SELECT * FROM staff_deposits WHERE id=?').get(row.lastInsertRowid),replayed:false};
 });
}
function reportScope(a,url){
 authorize(a);
 const from=date(url.searchParams.get('from')||businessDate()),to=date(url.searchParams.get('to')||from);
 if(to<from||(Date.parse(to)-Date.parse(from))/86400000>365)fail(400,'Choose at most 366 days.');
 const raw=url.searchParams.get('branch');let branch=raw?id(raw):null;let employee=url.searchParams.get('employee')||null;
 if(a.role!=='owner'){if(branch!==null&&a.branch_id!==branch)fail(403,'Branch access denied.');branch=a.branch_id;}
 if(a.role==='staff'){if(employee!==null&&employee!==a.id)fail(403,'Own collection access only.');employee=a.id;}
 const terms=['collection_day BETWEEN ? AND ?'],params=[from,to];
 if(branch!==null){terms.push('branch_id=?');params.push(branch);}
 if(employee!==null){terms.push('employee_id=?');params.push(employee);}
 return {from,to,branch,employee,sql:terms.join(' AND '),params};
}
function report(db,a,url){
 const ctx=reportScope(a,url);
 const cs=db.prepare(`SELECT s.*,r.mode,r.amount_paise,r.recorded_by,r.recorded_at,r.correction_revision,r.corrected_by,r.corrected_at FROM (${collectionSources}) s LEFT JOIN effective_staff_collections r ON r.consignment_id=s.consignment_id AND r.phase=s.phase WHERE ${ctx.sql.replace(/\b(collection_day|branch_id|employee_id)\b/g,'s.$1')} ORDER BY s.collection_day,s.branch_id,s.employee_id,s.consignment_id LIMIT 10001`).all(...ctx.params);
 const ds=db.prepare('SELECT * FROM effective_staff_deposits WHERE '+ctx.sql+' ORDER BY collection_day,id LIMIT 10001').all(...ctx.params);
 if(cs.length>10000||ds.length>10000)fail(422,'Narrow date range or employee.');
 const buckets=new Map(),bucket=r=>{const key=JSON.stringify([r.branch_id,r.employee_id,r.collection_day]);if(!buckets.has(key))buckets.set(key,{branch_id:r.branch_id,employee_id:r.employee_id,collection_day:r.collection_day,cash_collection:0,upi_collection:0,cash_deposited:0,upi_deposited:0,unsplit_deposit:0,unrecorded:0,excluded:0,collection_count:0});return buckets.get(key);};
 for(const r of cs){const b=bucket(r);if(r.mode==='CASH'){b.cash_collection+=r.amount_paise;b.collection_count++;}else if(r.mode==='UPI'){b.upi_collection+=r.amount_paise;b.collection_count++;}else if(r.mode===null)b.unrecorded++;else b.excluded++;}
 for(const r of ds){const b=bucket(r);b.cash_deposited+=r.cash_paise;b.upi_deposited+=r.upi_paise;b.unsplit_deposit+=r.legacy_unsplit_paise;}
 const rows=[...buckets.values()].map(b=>{const collection=b.cash_collection+b.upi_collection,deposited=b.cash_deposited+b.upi_deposited+b.unsplit_deposit,net=collection-deposited;return {...b,collection,deposited,net,pending:Math.max(0,net),extra:Math.max(0,-net),needs_review:b.unrecorded>0};}).sort((a,b)=>a.collection_day.localeCompare(b.collection_day)||a.branch_id-b.branch_id||a.employee_id.localeCompare(b.employee_id));
 // Never infer actual cash from a booked amount. The source amount is context only.
 return {from:ctx.from,to:ctx.to,rows,collections:cs.map(r=>({...r,bilty_no:String(r.bilty_no),included:r.mode==='CASH'||r.mode==='UPI',status:r.mode===null?'UNRECORDED':r.mode==='CASH'||r.mode==='UPI'?'COLLECTED':'EXCLUDED'})),deposits:ds};
}
const correctionKey=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const contextCorrection=(db,data)=>{
 const kind=data.kind;
 if(kind==='COLLECTION'){
  if(!['BOOKING','DELIVERY'].includes(data.phase))fail(400,'Invalid collection phase.');
  const src=source(db,data.biltyNo,data.phase),row=db.prepare('SELECT * FROM effective_staff_collections WHERE consignment_id=? AND phase=?').get(src.consignment_id,src.phase);
  if(!row)fail(404,'Collection has not been recorded.');
  return {kind,src,row,consignment_id:row.consignment_id,phase:row.phase,deposit_id:null};
 }
 if(kind==='DEPOSIT'){
  const n=id(data.depositId),row=db.prepare('SELECT * FROM effective_staff_deposits WHERE id=?').get(n);
  if(!row)fail(404,'Deposit not found.');
  return {kind,row,consignment_id:null,phase:null,deposit_id:row.id};
 }
 fail(400,'Invalid correction type.');
};
function correct(db,a,data){
 if(a.role!=='owner')fail(403,'Only Owner can approve a receipt or deposit correction.');
 const requestId=data.requestId;
 if(typeof requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId))fail(400,'Invalid correction request ID.');
 const reason=txt(data.reason);if(reason.length<3)fail(400,'Enter a correction reason.');
 if(!Number.isSafeInteger(data.expectedRevision)||data.expectedRevision<0)fail(400,'Invalid correction revision.');
 return tx(db,()=>{
  const c=contextCorrection(db,data),r=c.row;
  let before,after;
  if(c.kind==='COLLECTION'){
   const mode=data.mode;
   if(!allowed.includes(mode)||(r.phase==='BOOKING'&&!['CASH','UPI'].includes(mode)))fail(400,'Select valid collection mode.');
   const amount=money(data.actualAmount);
   if(['CASH','UPI'].includes(mode)&&amount<=0)fail(400,'Collection amount must be positive.');
   before={mode:r.mode,amount_paise:r.amount_paise};after={mode,amount_paise:amount};
  }else{
   before={cash_paise:r.cash_paise,upi_paise:r.upi_paise,legacy_unsplit_paise:r.legacy_unsplit_paise};
   if(data.legacyUnsplit!==undefined)fail(400,'Legacy unsplit deposit requires separate reconciliation; it cannot be silently assigned.');
   after={cash_paise:money(data.cash),upi_paise:money(data.upi),legacy_unsplit_paise:r.legacy_unsplit_paise};
  }
  const key=correctionKey({kind:c.kind,consignment_id:c.consignment_id,phase:c.phase,deposit_id:c.deposit_id,revision:data.expectedRevision,after,reason});
  const found=db.prepare('SELECT * FROM staff_cash_corrections WHERE request_id=?').get(requestId);
  if(found){if(found.request_hash!==key||found.actor_id!==a.id)fail(409,'Correction request ID already used for another change.');return {correction:found,replayed:true};}
  if(c.kind==='COLLECTION'&&r.phase==='BOOKING'&&after.amount_paise!==c.src.booked_amount)fail(409,'PAID amount must match the saved booking. Use audited booking correction for freight changes.');
  if(r.correction_revision!==data.expectedRevision)fail(409,'Receipt or deposit changed. Reload before correcting.');
  if(JSON.stringify(before)===JSON.stringify(after))fail(400,'No changes to correct.');
  const saved=db.prepare('INSERT INTO staff_cash_corrections(request_id,request_hash,kind,consignment_id,phase,deposit_id,revision,before_json,after_json,reason,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
   .run(requestId,key,c.kind,c.consignment_id,c.phase,c.deposit_id,data.expectedRevision+1,JSON.stringify(before),JSON.stringify(after),reason,a.id,now());
  audit(db,a,'correction_approved',saved.lastInsertRowid);
  return {correction:db.prepare('SELECT * FROM staff_cash_corrections WHERE id=?').get(saved.lastInsertRowid),replayed:false};
 });
}
function paidContext(db,number){
 const c=requireBilty(db,number),b=db.prepare(`SELECT c.id,c.bilty_no,c.nag,c.weight_grams,c.amount_paise,c.status,d.rate_mode,d.rate_paise,d.freight_paise,d.other_paise,d.revision,d.payment_mode
 FROM consignments c JOIN booking_details d ON d.consignment_id=c.id WHERE c.id=?`).get(c.id);
 if(!b||b.payment_mode!=='PAID')fail(409,'Only PAID bookings are eligible.');
 const receipt=db.prepare("SELECT * FROM effective_staff_collections WHERE consignment_id=? AND phase='BOOKING'").get(c.id);
 if(!receipt)fail(409,'Record or reconcile the original receipt first.');
 return {b,receipt};
}
function paidSnapshot(b,r){return {rate_mode:b.rate_mode,rate_paise:b.rate_paise,freight_paise:b.freight_paise,other_paise:b.other_paise,amount_paise:b.amount_paise,mode:r.mode};}
function paidHistory(db,a,url){
 if(a.role!=='owner')fail(403,'Only Owner can see PAID amount corrections.');
 const {b,receipt}=paidContext(db,url.searchParams.get('biltyNo'));
 const history=db.prepare('SELECT * FROM paid_booking_corrections WHERE consignment_id=? ORDER BY booking_revision_after DESC').all(b.id).map(({request_hash,...r})=>({...r,before:JSON.parse(r.before_json),after:JSON.parse(r.after_json)}));
 const blocked=b.status!=='Booked'||Boolean(db.prepare('SELECT 1 FROM freight_invoice_items WHERE consignment_id=?').get(b.id))||Boolean(db.prepare('SELECT 1 FROM manifest_items WHERE consignment_id=? AND released=0').get(b.id))||Boolean(db.prepare("SELECT 1 FROM booking_edits WHERE consignment_id=? AND status='pending'").get(b.id))||receipt.amount_paise!==b.amount_paise;
 return {biltyNo:String(b.bilty_no),nag:b.nag,weightGrams:b.weight_grams,current:paidSnapshot(b,receipt),bookingRevision:b.revision,receiptRevision:receipt.correction_revision,blocked,history};
}
function correctPaid(db,a,data){
 if(a.role!=='owner')fail(403,'Only Owner can approve PAID freight correction.');
 if(data.confirm!==true||data.unpostedConfirmed!==true)fail(400,'Confirm the correction and that no corresponding invoice or accounting voucher has been posted.');
 const requestId=data.requestId;if(typeof requestId!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId))fail(400,'Invalid correction request ID.');
 const reason=txt(data.reason);if(reason.length<3)fail(400,'Enter a correction reason.');
 if(!Number.isSafeInteger(data.expectedBookingRevision)||data.expectedBookingRevision<1||!Number.isSafeInteger(data.expectedReceiptRevision)||data.expectedReceiptRevision<0||!['CASH','UPI'].includes(data.mode))fail(400,'Invalid revisions or payment method.');
 return tx(db,()=>{
  const {b,receipt}=paidContext(db,data.biltyNo);
  const v=calculateBooking({nag:b.nag,weightKg:(b.weight_grams/1000).toFixed(3),rateMode:data.rateMode,rate:data.rate,otherCharges:data.otherCharges});
  if(v.total<=0)fail(400,'Corrected PAID amount must be positive.');
  const after={rate_mode:v.mode,rate_paise:v.rate,freight_paise:v.freight,other_paise:v.other,amount_paise:v.total,mode:data.mode};
  const key=correctionKey({kind:'PAID_BOOKING',consignment_id:b.id,bookingRevision:data.expectedBookingRevision,receiptRevision:data.expectedReceiptRevision,after,reason});
  const prior=db.prepare('SELECT * FROM paid_booking_corrections WHERE request_id=?').get(requestId);
  if(prior){if(prior.request_hash!==key||prior.actor_id!==a.id)fail(409,'Correction request ID already used.');return {correction:prior,replayed:true};}
  if(db.prepare('SELECT 1 FROM staff_cash_corrections WHERE request_id=?').get(requestId))fail(409,'Correction request ID already used.');
  if(b.revision!==data.expectedBookingRevision||receipt.correction_revision!==data.expectedReceiptRevision)fail(409,'Booking or receipt changed; refresh before correcting.');
  if(b.status!=='Booked'||db.prepare('SELECT 1 FROM freight_invoice_items WHERE consignment_id=?').get(b.id)||db.prepare('SELECT 1 FROM manifest_items WHERE consignment_id=? AND released=0').get(b.id)||db.prepare("SELECT 1 FROM booking_edits WHERE consignment_id=? AND status='pending'").get(b.id))fail(409,'Billed, manifested or pending-edit booking needs a separate reviewed adjustment.');
  if(receipt.amount_paise!==b.amount_paise)fail(409,'Existing receipt and booked amount disagree; reconcile first.');
  if(v.total===b.amount_paise)fail(400,'Use receipt correction for mode-only changes; this workflow changes the freight amount.');
  const before=paidSnapshot(b,receipt);
  const cash=db.prepare("INSERT INTO staff_cash_corrections(request_id,request_hash,kind,consignment_id,phase,deposit_id,revision,before_json,after_json,reason,actor_id,created_at) VALUES(?,?,'COLLECTION',?,'BOOKING',NULL,?,?,?,?,?,?)")
   .run(requestId,key,b.id,receipt.correction_revision+1,JSON.stringify({mode:receipt.mode,amount_paise:receipt.amount_paise}),JSON.stringify({mode:data.mode,amount_paise:v.total}),reason,a.id,now());
  const r=db.prepare('INSERT INTO paid_booking_corrections(consignment_id,cash_correction_id,request_id,request_hash,booking_revision_before,booking_revision_after,before_json,after_json,reason,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
   .run(b.id,cash.lastInsertRowid,requestId,key,b.revision,b.revision+1,JSON.stringify(before),JSON.stringify(after),reason,a.id,now());
  // The trigger permits only this exact active linked old/new amount and revision.
  db.prepare('UPDATE consignments SET amount_paise=? WHERE id=?').run(v.total,b.id);
  db.prepare('UPDATE booking_details SET rate_mode=?,rate_paise=?,freight_paise=?,other_paise=?,revision=revision+1 WHERE consignment_id=?').run(v.mode,v.rate,v.freight,v.other,b.id);
  const check=paidContext(db,data.biltyNo);if(check.b.amount_paise!==v.total||check.receipt.amount_paise!==v.total||check.b.revision!==b.revision+1||check.receipt.correction_revision!==receipt.correction_revision+1)throw Error('Atomic correction verification failed.');
  audit(db,a,'paid_freight_correction_approved',r.lastInsertRowid);
  return {correction:db.prepare('SELECT * FROM paid_booking_corrections WHERE id=?').get(r.lastInsertRowid),replayed:false};
 });
}
function correctionHistory(db,a,url){
 if(a.role!=='owner')fail(403,'Only Owner can see financial correction history.');
 const c=contextCorrection(db,{kind:url.searchParams.get('kind'),biltyNo:url.searchParams.get('biltyNo'),phase:url.searchParams.get('phase'),depositId:url.searchParams.get('depositId')});
 const rows=c.kind==='COLLECTION'?db.prepare("SELECT * FROM staff_cash_corrections WHERE consignment_id=? AND phase=? ORDER BY revision DESC").all(c.consignment_id,c.phase):db.prepare("SELECT * FROM staff_cash_corrections WHERE deposit_id=? ORDER BY revision DESC").all(c.deposit_id);
 return {current:c.row,history:rows.map(({request_hash,...r})=>({...r,before:JSON.parse(r.before_json),after:JSON.parse(r.after_json)}))};
}
function context(db,a){
 authorize(a);
 const owner=a.role==='owner';
 const branches=owner?db.prepare('SELECT id,code,name FROM branches ORDER BY name').all():db.prepare('SELECT id,code,name FROM branches WHERE id=?').all(a.branch_id);
 const employees=owner?db.prepare('SELECT id,name,branch_id FROM employees ORDER BY name,id').all():a.role==='staff'?db.prepare('SELECT id,name,branch_id FROM employees WHERE id=?').all(a.id):db.prepare(`SELECT id,name,branch_id FROM employees WHERE branch_id=? OR id IN(SELECT employee_id FROM (${collectionSources}) WHERE branch_id=? UNION SELECT employee_id FROM staff_deposits WHERE branch_id=?) ORDER BY name,id`).all(a.branch_id,a.branch_id,a.branch_id);
 return {branches,employees,businessDay:businessDate(),calendarDay:calendarDay(),canDeposit:['owner','admin'].includes(a.role),canCorrect:a.role==='owner'};
}
export function staffCashRoutes(db,a,path,method,data,url){
 authorize(a);
 if(path==='/api/staff-cash/context'&&method==='GET')return context(db,a);
 if(path==='/api/staff-cash/paid-corrections'&&method==='POST')return correctPaid(db,a,data);
 if(path==='/api/staff-cash/paid-corrections'&&method==='GET')return paidHistory(db,a,url);
 if(path==='/api/staff-cash/corrections'&&method==='POST')return correct(db,a,data);
 if(path==='/api/staff-cash/corrections'&&method==='GET')return correctionHistory(db,a,url);
 if(path==='/api/staff-cash'&&method==='GET')return report(db,a,url);
 if(path==='/api/staff-cash/collections'&&method==='POST')return recordCollection(db,a,data);
 if(path==='/api/staff-cash/deposits'&&method==='POST')return recordDeposit(db,a,data);
 fail(404,'Not found.');
}
