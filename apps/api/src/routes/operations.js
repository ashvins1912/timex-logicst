import {outgoingPredicate,mayViewOutgoing} from '../../../../packages/shared/src/location-scope.js';
import {calculateBooking} from '../../../../packages/shared/src/booking-pricing.js';
import {createHash} from 'node:crypto';
import {businessDate} from '../../../../packages/shared/src/business-date.js';
import {recordCollectionInTx} from './staff-cash.js';
import {resolveBilty} from '../../../../packages/shared/src/bilty-identifier.js';
import {validCourierFamily,setCourierLane,nextCourierBilty,nextRegularBilty} from '../../../../packages/shared/src/courier-numbering.js';
const error=(status,message)=>Object.assign(new Error(message),{status});
const now=()=>new Date().toISOString();
const deny=()=>{throw error(403,'You do not have permission for this action.');};
const txt=(v,name,max,required=true)=>{if(typeof v!=='string'||v.trim().length>max||(required&&!v.trim())||/[\u0000-\u001f\u007f]/.test(v))throw error(400,'Invalid '+name+'.');return v.trim();};
const integer=(v,label,min=1,max=1000000000)=>{if(!Number.isSafeInteger(v)||v<min||v>max)throw error(400,'Invalid '+label+'.');return v;};
const active=v=>{if(typeof v!=='boolean')throw error(400,'Invalid active status.');return Number(v);};
const tx=(db,fn)=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
const audit=(db,a,action,entity,id)=>db.prepare('INSERT INTO master_audit(actor_id,action,entity,target_id,occurred_at) VALUES(?,?,?,?,?)').run(a.id,action,entity,String(id),now());
const branchScope=(a,id)=>{integer(id,'branch');if(a.role!=='owner'&&a.branch_id!==id)deny();return id;};
function branchActive(db,a,id){branchScope(a,id);if(!db.prepare('SELECT id FROM branches WHERE id=? AND active=1').get(id))throw error(409,'Select an active branch.');return id;}
function manager(a){if(!['owner','admin'].includes(a.role))deny();}
const listScope=(a)=>a.role==='owner'?['1=1',[]]:['branch_id=?',[a.branch_id]];
function scopedRow(db,a,table,id){
 const row=db.prepare('SELECT * FROM '+table+' WHERE id=?').get(id);if(!row)throw error(404,'Record not found.');branchScope(a,row.branch_id);return row;
}
function decimal(value,places,label,max){
 if(typeof value!=='string'||!new RegExp('^\\d{1,10}(?:\\.\\d{1,'+places+'})?$').test(value))throw error(400,'Invalid '+label+'.');
 const [whole,fraction='']=value.split('.');let number=Number(whole)*10**places+Number(fraction.padEnd(places,'0'));return integer(number,label,0,max);
}
export {calculateBooking} from '../../../../packages/shared/src/booking-pricing.js';

function bookingInput(data){
 const payment=data.paymentMode;
 const c=calculateBooking(payment==='COURIER'?{...data,rateMode:'FIXED',rate:'0',otherCharges:'0'}:data);
 if(!['PAID','TO-PAY','CREDIT','COURIER'].includes(payment))throw error(400,'Select a payment mode.');
 const v={branchId:integer(data.branchId,'branch'),consignorId:integer(data.consignorId,'consignor'),consigneeId:integer(data.consigneeId,'consignee'),vehicleId:data.vehicleId===null||data.vehicleId===undefined?null:integer(data.vehicleId,'vehicle'),destination:txt(data.destination,'destination',120),goods:txt(data.goods,'goods description',250),payment,...c};
 if(payment==='COURIER'){
  if(data.courierFamily!=='OTHER'&&!validCourierFamily(data.courierFamily))throw error(400,'Select a valid courier family or Other courier.');
  if(c.grams<=0)throw error(400,'Courier weight is required.');
  v.courierFamily=data.courierFamily==='OTHER'?null:data.courierFamily;
 }else if(data.courierFamily!=null&&data.courierFamily!=='')throw error(400,'Courier family is only for COURIER booking.');
 // Preserve the legacy request hash shape when no tariff fields are supplied.
 if(payment==='CREDIT'){
  if(data.creditPartyId!=null)v.creditPartyId=integer(data.creditPartyId,'credit billing party');
  if(data.creditRateId!=null){v.creditRateId=integer(data.creditRateId,'credit rate');v.creditRateRevision=integer(data.creditRateRevision,'rate revision');}
 }else if(data.creditPartyId!=null||data.creditRateId!=null)throw error(400,'Credit rate is only for CREDIT booking.');
 return v;
}
function privateBookingInput(a,data){
 if(a.role==='owner'||data.paymentMode!=='CREDIT')return bookingInput(data);
 const clean={...data,rateMode:'FIXED',rate:'0',otherCharges:'0'};
 delete clean.creditRateId;delete clean.creditRateRevision;
 return {...bookingInput(clean),creditPricePending:true};
}
function priceBooking(db,v){
 if(v.payment==='CREDIT'&&v.creditPricePending){
  const party=v.creditPartyId??v.consignorId;
  if(![v.consignorId,v.consigneeId].includes(party))throw error(400,'Credit billing party must be consignor or consignee.');
  return {...v,mode:'FIXED',rate:0,other:0,freight:0,total:0,creditParty:party,creditSnapshot:null};
 }
 return creditQuote(db,v);
}
const moneyFields=['amount_paise','rate_mode','rate_paise','freight_paise','other_paise','credit_rate_snapshot','rate','other','freight','total','mode','creditRateId','creditRateRevision','creditSnapshot','initial_hash'];
function safeBooking(a,row){
 if(a.role==='owner'||!row||!(row.payment_mode==='CREDIT'||row.payment==='CREDIT'))return row;
 const copy={...row};for(const field of moneyFields)delete copy[field];
 copy.credit_amount_hidden=true;return copy;
}
function safeEdit(a,row){
 if(a.role==='owner')return row;
 const old=JSON.parse(row.previous_values),proposal=JSON.parse(row.proposal);
 return {...row,previous_values:JSON.stringify(safeBooking(a,old)),proposal:JSON.stringify(safeBooking(a,proposal))};
}
const destinationKey=s=>s.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
function creditQuote(db,v){
 if(v.payment!=='CREDIT')return {...v,creditParty:null,creditSnapshot:null};
 const partyId=v.creditPartyId??v.consignorId;
 if(![v.consignorId,v.consigneeId].includes(partyId))throw error(400,'Credit billing party must be consignor or consignee.');
 const match=db.prepare("SELECT * FROM credit_rates WHERE branch_id=? AND party_id=? AND active=1 AND destination_key IN (?, '') ORDER BY CASE WHEN destination_key='' THEN 1 ELSE 0 END LIMIT 1").get(v.branchId,partyId,destinationKey(v.destination));
 if(!match){
  if(v.creditRateId!=null||db.prepare('SELECT 1 FROM credit_rates WHERE branch_id=? AND party_id=? LIMIT 1').get(v.branchId,partyId))throw error(409,'No active credit rate for this destination. Ask your manager to configure one.');
  // Retain established manual CREDIT pricing for parties that have never used Rate Master.
  return {...v,creditParty:partyId,creditSnapshot:null};
 }
 if(v.creditRateId!==match.id||v.creditRateRevision!==match.revision)throw error(409,'Credit rate changed or is missing from this draft. Refresh the rate and confirm before booking.');
 if(v.mode!==match.rate_mode||v.rate!==match.rate_paise)throw error(409,'Credit rate does not match the approved Rate Master.');
 if(match.rate_mode==='WEIGHT'&&v.grams===0)throw error(400,'Weight is required for kg rate.');
 const base=match.rate_mode==='NAG'?BigInt(v.nag)*BigInt(match.rate_paise):match.rate_mode==='WEIGHT'?(BigInt(v.grams)*BigInt(match.rate_paise)+500n)/1000n:BigInt(match.rate_paise);
 const freight=base>BigInt(match.minimum_paise)?base:BigInt(match.minimum_paise),total=freight+BigInt(v.other);
 if(total>100000000000n)throw error(400,'Booking total exceeds the supported limit.');
 const creditSnapshot={id:match.id,revision:match.revision,partyId,destination:match.destination,mode:match.rate_mode,ratePaise:match.rate_paise,minimumPaise:match.minimum_paise,basePaise:Number(base),freightPaise:Number(freight)};
 return {...v,freight:Number(freight),total:Number(total),creditParty:partyId,creditSnapshot};
}
function rateMaster(db,a,path,method,data){
 if(a.role!=='owner')deny();
 if(path==='/api/credit-rates'&&method==='GET'){
  const [scope,args]=listScope(a);
  return {records:db.prepare('SELECT r.*,p.name party_name,p.code party_code,b.code branch_code FROM credit_rates r JOIN parties p ON p.id=r.party_id JOIN branches b ON b.id=r.branch_id WHERE '+scope.replace('branch_id','r.branch_id')+' ORDER BY p.name,r.destination_key').all(...args)};
 }
 const m=/^\/api\/credit-rates(?:\/(\d+))?$/.exec(path);
 if(!m||method!=='POST')throw error(404,'Not found.');
 return tx(db,()=>{
  const branch=branchActive(db,a,data.branchId),partyId=integer(data.partyId,'party'),destination=txt(data.destination??'','destination',120,false),key=destinationKey(destination),mode=data.rateMode;
  const rate=decimal(data.rate,2,'rate',1000000000),minimum=decimal(data.minimum??'0',2,'minimum freight',1000000000),enabled=active(data.active);
  if(!['NAG','WEIGHT','FIXED'].includes(mode)||rate<=0)throw error(400,'Enter positive credit rate and valid basis.');
  if(!db.prepare('SELECT id FROM parties WHERE id=? AND branch_id=? AND active=1').get(partyId,branch))throw error(409,'Select an active party in the same branch.');
  const old=m[1]?scopedRow(db,a,'credit_rates',Number(m[1])):null;
  if(old&&(old.branch_id!==branch||old.party_id!==partyId||old.destination_key!==key))throw error(409,'Rate party and location cannot change; create a new rate.');
  if(old&&data.expectedRevision!==old.revision)throw error(409,'Rate changed. Reload before editing.');
  if(db.prepare('SELECT id FROM credit_rates WHERE branch_id=? AND party_id=? AND destination_key=? AND id<>?').get(branch,partyId,key,old?.id??0))throw error(409,'Rate already exists for this party and destination.');
  let id;
  if(old){db.prepare('UPDATE credit_rates SET destination=?,rate_mode=?,rate_paise=?,minimum_paise=?,active=?,revision=revision+1,updated_by=?,updated_at=? WHERE id=?').run(destination,mode,rate,minimum,enabled,a.id,now(),old.id);id=old.id;}
  else id=db.prepare('INSERT INTO credit_rates(branch_id,party_id,destination,destination_key,rate_mode,rate_paise,minimum_paise,active,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(branch,partyId,destination,key,mode,rate,minimum,enabled,a.id,now()).lastInsertRowid;
  audit(db,a,old?'updated':'created','credit_rate',id);return {record:db.prepare('SELECT * FROM credit_rates WHERE id=?').get(id)};
 });
}
const partySnapshot=p=>JSON.stringify({code:p.code,name:p.name,city:p.city,address:p.address,phone:p.phone,gstin:p.gstin});
function references(db,a,v){
 branchActive(db,a,v.branchId);
 const party=(id)=>{const p=db.prepare('SELECT * FROM parties WHERE id=? AND branch_id=? AND active=1').get(id,v.branchId);if(!p)throw error(409,'Select active parties in the booking branch.');return p;};
 const consignor=party(v.consignorId),consignee=party(v.consigneeId);
 const namedFamily=consignor.name.trim().replace(/\s+/g,' ').toUpperCase();
 if(v.payment==='COURIER'&&validCourierFamily(namedFamily)&&v.courierFamily!==namedFamily)throw error(409,'Use the special courier series for '+namedFamily+'.');

 let vehicle='';if(v.vehicleId!==null){const row=db.prepare('SELECT registration FROM vehicles WHERE id=? AND branch_id=? AND active=1').get(v.vehicleId,v.branchId);if(!row)throw error(409,'Select an active vehicle in the booking branch.');vehicle=row.registration;}
 return {from:partySnapshot(consignor),to:partySnapshot(consignee),vehicle};
}
const selectBooking=`SELECT c.*,b.code branch_code,b.name branch_name,d.client_id,d.created_by,d.created_at,d.captured_at,d.consignor_id,d.consignee_id,d.consignor_snapshot,d.consignee_snapshot,d.vehicle_id,d.vehicle_registration,d.goods,d.rate_mode,d.rate_paise,d.freight_paise,d.other_paise,d.payment_mode,(SELECT mode FROM effective_staff_collections WHERE consignment_id=c.id AND phase='BOOKING') booking_payment_status,d.courier_family,d.revision,d.credit_party_id,d.credit_rate_snapshot,d.credit_pricing_pending,(SELECT i.manifest_id FROM manifest_items i WHERE i.consignment_id=c.id AND i.released=0) manifest_id,(SELECT i.inscan_at FROM manifest_items i WHERE i.consignment_id=c.id AND i.released=0) inscan_at,(SELECT CASE WHEN r.resolved_received=0 THEN 'Exception closed' WHEN r.resolved_at IS NULL AND (r.received_nag<c.nag OR r.damaged_nag>0) THEN 'Exception open' ELSE 'Pending delivery' END FROM manifest_items i JOIN shipment_receipts r ON r.item_id=i.id WHERE i.consignment_id=c.id AND i.released=0) receipt_status
 FROM consignments c JOIN branches b ON b.id=c.branch_id LEFT JOIN booking_details d ON d.consignment_id=c.id`;
const bookingRow=(db,id)=>db.prepare(selectBooking+' WHERE c.id=?').get(id);
function byId(db,a,id){const c=bookingRow(db,id);if(!c)throw error(404,'Bilty not found.');branchScope(a,c.branch_id);if(!mayViewOutgoing(db,a,c))throw error(404,'Bilty not available.');return c;}
const fingerprint=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');

function captureTime(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString()!==v||Date.parse(v)>Date.now()+300000)throw error(400,'Invalid draft capture time.');return v;}
function createBooking(db,a,data){
 const id=txt(data.clientId,'temporary ID',36);if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))throw error(400,'Invalid temporary ID.');
 let v=privateBookingInput(a,data);
 if(data.paymentStatus!==undefined){
  if(v.payment!=='PAID'||!['CASH','UPI'].includes(data.paymentStatus))throw error(400,'Select CASH or UPI for PAID booking only.');
  v.paymentStatus=data.paymentStatus;
 }
 const captured=captureTime(data.capturedAt),hash=fingerprint({...v,captured});
 branchScope(a,v.branchId);
 return tx(db,()=>{
  const existing=db.prepare('SELECT consignment_id,created_by,initial_hash FROM booking_details WHERE client_id=?').get(id);
  if(existing){const old=byId(db,a,existing.consignment_id);let legacyMatch=false;if(existing.created_by===a.id&&data.paymentMode==='CREDIT'&&a.role!=='owner'){try{legacyMatch=existing.initial_hash===fingerprint({...bookingInput(data),captured});}catch{}}if(existing.created_by!==a.id||(existing.initial_hash!==hash&&!legacyMatch))throw error(409,'Temporary ID already used for a different booking or user.');return {booking:safeBooking(a,old),replayed:true};}
  if(v.payment==='PAID'&&!v.paymentStatus)throw error(400,'Select CASH or UPI for PAID booking.');
  const ref=references(db,a,v);v=priceBooking(db,v);if(v.payment==='CREDIT'&&!v.creditPricePending&&v.total<=0)throw error(400,'Enter positive credit freight.');
  const n=v.payment==='COURIER'&&v.courierFamily?nextCourierBilty(db,a.id,v.courierFamily):nextRegularBilty(db);
  const savedAt=now();
  const row=db.prepare("INSERT INTO consignments(bilty_no,branch_id,booked_on,destination,nag,weight_grams,amount_paise,status) VALUES(?,?,?,?,?,?,?,'Booked')").run(n,v.branchId,businessDate(savedAt),v.destination,v.nag,v.grams,v.total);
  const cid=row.lastInsertRowid;
  db.prepare('INSERT INTO booking_details(consignment_id,client_id,initial_hash,created_by,created_at,captured_at,consignor_id,consignee_id,consignor_snapshot,consignee_snapshot,vehicle_id,vehicle_registration,goods,rate_mode,rate_paise,freight_paise,other_paise,payment_mode,courier_family) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(cid,id,hash,a.id,savedAt,captured,v.consignorId,v.consigneeId,ref.from,ref.to,v.vehicleId,ref.vehicle,v.goods,v.mode,v.rate,v.freight,v.other,v.payment,v.courierFamily??null);
  db.prepare('UPDATE booking_details SET credit_party_id=?,credit_rate_snapshot=?,credit_pricing_pending=? WHERE consignment_id=?').run(v.creditParty,v.creditSnapshot?JSON.stringify(v.creditSnapshot):null,Number(!!v.creditPricePending),cid);
  if(v.payment==='PAID')recordCollectionInTx(db,a,{biltyNo:String(n),phase:'BOOKING',mode:v.paymentStatus});
  audit(db,a,'booked','consignment',cid);return {booking:safeBooking(a,bookingRow(db,cid)),replayed:false};
 });
}
function master(db,a,path,method,data){
 const kind=path.startsWith('/api/parties')?'parties':'vehicles',isParty=kind==='parties',match=new RegExp('^/api/'+kind+'(?:/(\\d+))?$').exec(path);
 if(!match)throw error(404,'Not found.');
 if(method==='GET'&&!match[1]){const [where,args]=listScope(a);return {records:db.prepare('SELECT m.*,b.code branch_code,b.name branch_name FROM '+kind+' m JOIN branches b ON b.id=m.branch_id WHERE '+where.replace('branch_id','m.branch_id')+' ORDER BY m.id DESC').all(...args)};}
 if(method!=='POST')throw error(404,'Not found.');
 manager(a);
 return tx(db,()=>{
  const old=match[1]?scopedRow(db,a,kind,Number(match[1])):null;
  const branchId=branchActive(db,a,data.branchId);if(old&&old.branch_id!==branchId)throw error(409,'Master branch cannot be changed; create a separate branch record.');
  const enabled=active(data.active);let id;
  if(isParty){
   const code=txt(data.code,'party code',20).toUpperCase(),name=txt(data.name,'party name',120),city=txt(data.city,'city',100),address=txt(data.address??'','address',250,false),phone=txt(data.phone??'','phone',40,false),gstin=txt(data.gstin??'','GSTIN',15,false).toUpperCase();
   if(!/^[A-Z0-9][A-Z0-9-]{0,19}$/.test(code))throw error(400,'Use letters, digits or hyphens in party code.');
   if(gstin&&!/^[0-9A-Z]{15}$/.test(gstin))throw error(400,'GSTIN must contain 15 letters or digits (format only).');
   if(old&&old.code!==code)throw error(409,'Party code cannot be changed.');
   if(db.prepare('SELECT id FROM parties WHERE branch_id=? AND code=? AND id<>?').get(branchId,code,old?.id??0))throw error(409,'Party code already exists in this branch.');
   if(old){db.prepare('UPDATE parties SET name=?,city=?,address=?,phone=?,gstin=?,active=? WHERE id=?').run(name,city,address,phone,gstin,enabled,old.id);id=old.id;}
   else id=db.prepare('INSERT INTO parties(branch_id,code,name,city,address,phone,gstin,active) VALUES(?,?,?,?,?,?,?,?)').run(branchId,code,name,city,address,phone,gstin,enabled).lastInsertRowid;
  }else{
   const reg=txt(data.registration,'vehicle registration',20).replace(/[ -]/g,'').toUpperCase(),type=txt(data.vehicleType,'vehicle type',70),capacity=decimal(data.capacityKg,3,'capacity in kg',1000000000);
   if(!/^[A-Z0-9]{5,20}$/.test(reg)||capacity===0)throw error(400,'Enter valid registration and positive capacity.');
   if(old&&old.registration!==reg)throw error(409,'Vehicle registration cannot be changed.');
   if(old&&(!enabled||capacity!==old.capacity_grams)&&db.prepare("SELECT id FROM manifests WHERE vehicle_id=? AND status IN('Draft','Loading','Dispatched')").get(old.id))throw error(409,'Vehicle has an open manifest.');
   if(db.prepare('SELECT id FROM vehicles WHERE registration=? AND id<>?').get(reg,old?.id??0))throw error(409,'Vehicle registration already exists in the company.');
   if(old){db.prepare('UPDATE vehicles SET vehicle_type=?,capacity_grams=?,active=? WHERE id=?').run(type,capacity,enabled,old.id);id=old.id;}
   else id=db.prepare('INSERT INTO vehicles(branch_id,registration,vehicle_type,capacity_grams,active) VALUES(?,?,?,?,?)').run(branchId,reg,type,capacity,enabled).lastInsertRowid;
  }
  audit(db,a,old?'updated':'created',kind,id);return {record:db.prepare('SELECT * FROM '+kind+' WHERE id=?').get(id)};
 });
}
export function operationsRoutes(db,a,path,method,data,url){
 if(a.must_change_password)deny();
 if(path==='/api/courier-lanes'){
  if(a.role!=='owner')deny();
  if(method==='GET')return {records:db.prepare('SELECT e.id employee_id,e.name,l.lane FROM employees e LEFT JOIN courier_lanes l ON l.employee_id=e.id WHERE e.active=1 ORDER BY e.name,e.id').all()};
  if(method==='POST')return tx(db,()=>{const record=setCourierLane(db,data.employeeId,data.lane);audit(db,a,'courier_lane_configured','employee',data.employeeId);return {record};});
 }
 if(/^\/api\/credit-rates(?:\/|$)/.test(path))return rateMaster(db,a,path,method,data);
 if(/^\/api\/(parties|vehicles)(\/|$)/.test(path))return master(db,a,path,method,data);
 if(path==='/api/booking-context'&&method==='GET'){
  const [scope,args]=listScope(a),branchWhere=scope.replace('branch_id','id');
  return {branches:db.prepare('SELECT id,code,name FROM branches WHERE active=1 AND '+branchWhere+' ORDER BY name').all(...args),parties:db.prepare('SELECT id,branch_id,code,name,city FROM parties WHERE active=1 AND '+scope+' ORDER BY name').all(...args),vehicles:db.prepare('SELECT id,branch_id,registration,vehicle_type,capacity_grams FROM vehicles WHERE active=1 AND '+scope+' ORDER BY registration').all(...args),courierLane:db.prepare('SELECT lane FROM courier_lanes WHERE employee_id=?').get(a.id)?.lane??null,creditRates:a.role==='owner'?db.prepare('SELECT id,branch_id,party_id,destination,destination_key,rate_mode,rate_paise,minimum_paise,revision,active FROM credit_rates WHERE '+scope+' ORDER BY id').all(...args):[]};
 }
 if(path==='/api/bookings'&&method==='GET'){
  const [scope,args]=listScope(a),params=url.searchParams;let where=scope.replace('branch_id','c.branch_id');const loc=outgoingPredicate(a);where+=' AND '+loc.sql;args.push(...loc.args);
  const add=(condition,value)=>{where+=' AND '+condition;args.push(value);};
  const get=name=>params.get(name)?.trim()||'';
  const parsePositive=(value,label,max=Number.MAX_SAFE_INTEGER)=>{
   if(!/^\d{1,16}$/.test(value))throw error(400,'Invalid '+label+'.');
   return integer(Number(value),label,1,max);
  };
  if(get('branch')){const id=parsePositive(get('branch'),'branch',1000000000);branchScope(a,id);add('c.branch_id=?',id);}
  if(get('bilty')){const r=resolveBilty(db,get('bilty'));add('c.id=?',r?.id??-1);}
  if(get('date')){
   const day=get('date'),parsed=new Date(day+'T00:00:00.000Z');
   if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==day)throw error(400,'Invalid booking date.');
   add('c.booked_on=?',day);
  }
  if(get('payment')){const value=get('payment');if(!['PAID','TO-PAY','CREDIT','COURIER'].includes(value))throw error(400,'Invalid payment type.');add('d.payment_mode=?',value);}
  if(get('status')){const value=get('status');if(!['Pending','Booked','In transit','Delivered'].includes(value))throw error(400,'Invalid booking status.');if(value==='Pending')add('c.status<>?','Delivered');else add('c.status=?',value);}
  const page=get('page')?parsePositive(get('page'),'page',1000000):1;
  const pageSize=get('pageSize')?parsePositive(get('pageSize'),'page size',250):250;
  // Apply branch scope and every filter before counting or limiting rows; never include CREDIT in collection totals.
  const rawLiveSum=db.prepare(`SELECT COUNT(*) count,COALESCE(SUM(c.nag),0) nag,
    COALESCE(SUM(CASE WHEN d.payment_mode='PAID' THEN c.amount_paise ELSE 0 END),0) paid_paise,
    COALESCE(SUM(CASE WHEN d.payment_mode='TO-PAY' THEN c.amount_paise ELSE 0 END),0) to_pay_paise
    FROM consignments c LEFT JOIN booking_details d ON d.consignment_id=c.id WHERE `+where).get(...args);
  const liveCount=Number(rawLiveSum?.count||0);
  let wbCount=0,wbNag=0,wbPaid=0,wbToPay=0,wbWhere='1=1',wbArgs=[];
  const branchesAll=db.prepare('SELECT id,code,name FROM branches').all();
  const branchById=new Map(branchesAll.map(b=>[Number(b.id),b]));
  const branchByName=new Map(branchesAll.map(b=>[String(b.name||'').trim().toUpperCase(),b]));
  if(loc.sql==='1=1'){
   const wbConds=['NOT EXISTS (SELECT 1 FROM migration_booking_ids l WHERE l.source_booking_id=workbook_bookings.booking_id)'];
   const filterBranch=get('branch')?Number(get('branch')):null;
   const scopedBranchId=filterBranch??(a.role==='owner'?null:a.branch_id);
   if(scopedBranchId!==null){
    const bRow=branchById.get(Number(scopedBranchId));
    if(!bRow)wbConds.push('1=0');
    else{wbConds.push('UPPER(TRIM(source_station))=?');wbArgs.push(String(bRow.name||'').trim().toUpperCase());}
   }
   if(get('bilty')){wbConds.push('UPPER(TRIM(bilty_no))=UPPER(?)');wbArgs.push(get('bilty'));}
   if(get('date')){wbConds.push('booking_date=?');wbArgs.push(get('date'));}
   if(get('payment')){wbConds.push('UPPER(TRIM(payment_type))=?');wbArgs.push(get('payment'));}
   if(get('status')){
    const st=get('status');
    if(st==='Delivered')wbConds.push("delivery_status='Delivered'");
    else if(st==='Pending')wbConds.push("delivery_status<>'Delivered'");
    else wbConds.push('1=0');
   }
   wbWhere=wbConds.join(' AND ');
   try{
    const ws=db.prepare(`SELECT COUNT(*) count,COALESCE(SUM(nag),0) nag,
      COALESCE(SUM(CASE WHEN UPPER(TRIM(payment_type))='PAID' THEN amount_paise ELSE 0 END),0) paid_paise,
      COALESCE(SUM(CASE WHEN UPPER(TRIM(payment_type))='TO-PAY' THEN amount_paise ELSE 0 END),0) to_pay_paise
      FROM workbook_bookings WHERE `+wbWhere).get(...wbArgs);
    wbCount=Number(ws?.count||0);wbNag=Number(ws?.nag||0);wbPaid=Number(ws?.paid_paise||0);wbToPay=Number(ws?.to_pay_paise||0);
   }catch{wbCount=0;}
  }
  const summaries={
   count:liveCount+wbCount,
   nag:Number(rawLiveSum?.nag||0)+wbNag,
   paid_paise:Number(rawLiveSum?.paid_paise||0)+wbPaid,
   to_pay_paise:Number(rawLiveSum?.to_pay_paise||0)+wbToPay,
  };
  const total=summaries.count, pages=Math.max(1,Math.ceil(total/pageSize)), currentPage=Math.min(page,pages);
  const offset=(currentPage-1)*pageSize;
  const liveRows=offset<liveCount?db.prepare(selectBooking+' WHERE '+where+' ORDER BY '+(a.role==='owner'?'d.credit_pricing_pending DESC,':'')+'c.id DESC LIMIT ? OFFSET ?').all(...args,pageSize,offset).map(r=>safeBooking(a,r)):[];
  const remaining=pageSize-liveRows.length;
  let wbRows=[];
  if(remaining>0&&wbCount>0){
   const wbOffset=Math.max(0,offset-liveCount);
   const defaultB=branchByName.get('JABALPUR')||branchesAll[0]||{id:0,code:'WB',name:'Workbook'};
   wbRows=db.prepare(`SELECT booking_id,bilty_no,booking_date,from_party,to_party,destination,nag,weight_kg,payment_type,amount_paise,item_type,delivery_status,source_station FROM workbook_bookings WHERE ${wbWhere} ORDER BY booking_date DESC, bilty_no DESC LIMIT ? OFFSET ?`).all(...wbArgs,remaining,wbOffset).map(r=>{
    const b=branchByName.get(String(r.source_station||'').trim().toUpperCase())||defaultB;
    const pm=String(r.payment_type||'').trim().toUpperCase();
    return safeBooking(a,{
     id:'wb-'+r.booking_id,
     bilty_no:String(r.bilty_no||r.booking_id),
     booked_on:r.booking_date||'',
     branch_id:b.id,
     branch_code:b.code,
     branch_name:b.name,
     destination:r.destination||'',
     nag:Number(r.nag||0),
     weight_grams:Math.round(Number(r.weight_kg||0)*1000),
     amount_paise:Number(r.amount_paise||0),
     payment_mode:pm||'TO-PAY',
     courier_family:null,
     goods:r.item_type||'',
     status:r.delivery_status==='Delivered'?'Delivered':'Pending',
     receipt_status:r.delivery_status==='Delivered'?'Delivered':'Pending delivery',
     consignor_snapshot:JSON.stringify({name:r.from_party||'—'}),
     consignee_snapshot:JSON.stringify({name:r.to_party||'—'}),
     credit_pricing_pending:0,
     source:'workbook',
    });
   });
  }
  return {bookings:[...liveRows,...wbRows],total,page:currentPage,pageSize,pages,summary:summaries};
 }
 if(path==='/api/bookings'&&method==='POST')return createBooking(db,a,data);
 const pricing=/^\/api\/bookings\/(\d+)\/credit-price$/.exec(path);
 if(pricing&&method==='POST'){
  if(a.role!=='owner')deny();
  return tx(db,()=>{
   const old=byId(db,a,Number(pricing[1]));
   if(old.payment_mode!=='CREDIT'||!old.credit_pricing_pending)throw error(409,'Only unpriced CREDIT booking can be priced here.');
   if(old.revision!==integer(data.expectedRevision,'revision'))throw error(409,'Bilty changed; refresh before pricing.');
   if(db.prepare('SELECT 1 FROM freight_invoice_items WHERE consignment_id=?').get(old.id))throw error(409,'Billed shipment cannot be priced again.');
   if(db.prepare("SELECT 1 FROM booking_edits WHERE consignment_id=? AND status='pending'").get(old.id))throw error(409,'Review pending operational edit first.');
   const input={branchId:old.branch_id,consignorId:old.consignor_id,consigneeId:old.consignee_id,vehicleId:old.vehicle_id,destination:old.destination,goods:old.goods,nag:old.nag,weightKg:(old.weight_grams/1000).toFixed(3),paymentMode:'CREDIT',creditPartyId:old.credit_party_id??old.consignor_id,rateMode:data.rateMode,rate:data.rate,otherCharges:data.otherCharges??'0',creditRateId:data.creditRateId,creditRateRevision:data.creditRateRevision};
   const v=creditQuote(db,bookingInput(input));if(v.total<=0)throw error(400,'Enter positive credit freight.');
   db.prepare('UPDATE consignments SET amount_paise=? WHERE id=?').run(v.total,old.id);
   db.prepare('UPDATE booking_details SET rate_mode=?,rate_paise=?,freight_paise=?,other_paise=?,credit_party_id=?,credit_rate_snapshot=?,credit_pricing_pending=0,revision=revision+1 WHERE consignment_id=?').run(v.mode,v.rate,v.freight,v.other,v.creditParty,v.creditSnapshot?JSON.stringify(v.creditSnapshot):null,old.id);
   db.prepare('UPDATE manifest_items SET amount_paise=? WHERE consignment_id=? AND released=0').run(v.total,old.id);
   audit(db,a,'credit_priced','consignment',old.id);return {booking:bookingRow(db,old.id)};
  });
 }
 const edit=/^\/api\/bookings\/(\d+)\/edits$/.exec(path);
 if(edit&&method==='POST')return tx(db,()=>{
  const id=Number(edit[1]),old=byId(db,a,id);
  if(db.prepare('SELECT 1 FROM freight_invoice_items WHERE consignment_id=?').get(id))throw error(409,'Billed consignment cannot be edited.');
  if(db.prepare('SELECT id FROM manifest_items WHERE consignment_id=? AND released=0').get(id))throw error(409,'Bilty is locked in a manifest.');
  if(!old.revision||old.status!=='Booked')throw error(409,'Only new, booked consignments can be edited.');
  if(old.revision!==integer(data.expectedRevision,'revision'))throw error(409,'Bilty changed. Reload before requesting edits.');
  if(db.prepare("SELECT id FROM booking_edits WHERE consignment_id=? AND status='pending'").get(id))throw error(409,'An edit is already pending.');
  if((old.payment_mode==='COURIER')!==(data.paymentMode==='COURIER')||(old.payment_mode==='COURIER'&&old.courier_family!==(data.courierFamily==='OTHER'?null:data.courierFamily)))throw error(409,'Courier serial family cannot be changed.');
  if(a.role!=='owner'&&(old.payment_mode==='CREDIT')!==(data.paymentMode==='CREDIT'))throw error(403,'Only Owner may change to/from CREDIT.');
  let v=privateBookingInput(a,data);if(v.branchId!==old.branch_id)throw error(409,'Booking branch cannot change.');
  references(db,a,v);v=priceBooking(db,v);const reason=txt(data.reason,'reason for edit',300);
  const result=db.prepare('INSERT INTO booking_edits(consignment_id,requested_by,requested_at,reason,expected_revision,proposal,previous_values) VALUES(?,?,?,?,?,?,?)').run(id,a.id,now(),reason,old.revision,JSON.stringify(v),JSON.stringify(old));
  audit(db,a,'edit_requested','consignment',id);return {requestId:result.lastInsertRowid};
 });
 if(path==='/api/booking-edits'&&method==='GET'){
  const [scope,args]=listScope(a);const own=a.location_restricted===1?' AND e.requested_by=?':'';if(own)args.push(a.id);const loc=outgoingPredicate(a);args.push(...loc.args);
  return {requests:db.prepare('SELECT e.*,c.bilty_no,c.branch_id FROM booking_edits e JOIN consignments c ON c.id=e.consignment_id LEFT JOIN booking_details d ON d.consignment_id=c.id WHERE '+scope.replace('branch_id','c.branch_id')+own+' AND '+loc.sql+' ORDER BY e.id DESC LIMIT 250').all(...args).map(r=>safeEdit(a,r))};
 }
 const decision=/^\/api\/booking-edits\/(\d+)\/decision$/.exec(path);
 if(decision&&method==='POST'){
  if(a.role!=='owner')deny();
  return tx(db,()=>{
   const request=db.prepare('SELECT * FROM booking_edits WHERE id=?').get(Number(decision[1]));
   if(!request)throw error(404,'Edit request not found.');if(request.status!=='pending')throw error(409,'Request already decided.');
   const approve=data.decision==='approved';if(!approve&&data.decision!=='rejected')throw error(400,'Invalid decision.');
   const note=txt(data.note??'','decision note',300,false);
   if(approve){
    let v=JSON.parse(request.proposal);const old=bookingRow(db,request.consignment_id);
    if(db.prepare('SELECT 1 FROM freight_invoice_items WHERE consignment_id=?').get(old.id))throw error(409,'Billed consignment cannot be edited.');
    if(db.prepare('SELECT id FROM manifest_items WHERE consignment_id=? AND released=0').get(old.id))throw error(409,'Bilty is locked in a manifest.');
    if(old.status!=='Booked'||old.revision!==request.expected_revision)throw error(409,'Bilty has changed; reject this request and create a new one.');
    const ref=references(db,a,v);v=priceBooking(db,v);if(v.payment==='CREDIT'&&!v.creditPricePending&&v.total<=0)throw error(400,'Enter positive credit freight.');
    if(v.payment==='PAID'&&old.payment_mode!=='PAID')throw error(409,'Changing to PAID requires a separate audited receipt conversion.');
    if(db.prepare('SELECT 1 FROM staff_collections WHERE consignment_id=?').get(old.id)&&(v.payment!==old.payment_mode||(old.payment_mode==='PAID'&&v.total!==old.amount_paise)))throw error(409,'Recorded collection requires separate audited correction before changing payment type or amount.');
    db.prepare('UPDATE consignments SET destination=?,nag=?,weight_grams=?,amount_paise=? WHERE id=?').run(v.destination,v.nag,v.grams,v.total,old.id);
    db.prepare('UPDATE booking_details SET consignor_id=?,consignee_id=?,consignor_snapshot=?,consignee_snapshot=?,vehicle_id=?,vehicle_registration=?,goods=?,rate_mode=?,rate_paise=?,freight_paise=?,other_paise=?,payment_mode=?,revision=revision+1 WHERE consignment_id=?').run(v.consignorId,v.consigneeId,ref.from,ref.to,v.vehicleId,ref.vehicle,v.goods,v.mode,v.rate,v.freight,v.other,v.payment,old.id);
    db.prepare('UPDATE booking_details SET credit_party_id=?,credit_rate_snapshot=?,credit_pricing_pending=? WHERE consignment_id=?').run(v.creditParty,v.creditSnapshot?JSON.stringify(v.creditSnapshot):null,Number(!!v.creditPricePending),old.id);
   }
   db.prepare('UPDATE booking_edits SET status=?,decided_by=?,decided_at=?,decision_note=? WHERE id=?').run(data.decision,a.id,now(),note,request.id);
   audit(db,a,'edit_'+data.decision,'consignment',request.consignment_id);return {ok:true};
  });
 }
 throw error(404,'Not found.');
}
