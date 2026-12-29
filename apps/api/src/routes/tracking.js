import {restricted,shipmentPredicate,mayDeliverLocation} from '../../../../packages/shared/src/location-scope.js';
import {createHash} from 'node:crypto';
import {decodeUpload} from '../services/upload-policy.js';
import {recordCollectionInTx} from './staff-cash.js';
import {requireBilty,validateBiltyIdentifier} from '../../../../packages/shared/src/bilty-identifier.js';
const err=(status,message)=>Object.assign(new Error(message),{status});
const now=()=>new Date().toISOString();
const tx=(db,fn)=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}};
const string=(v,label,max,required=true)=>{if(typeof v!=='string'||v.trim().length>max||(required&&!v.trim())||/[\u0000-\u001f\u007f]/.test(v))throw err(400,'Invalid '+label+'.');return v.trim();};
const sql=`SELECT c.id,c.bilty_no,c.branch_id,c.booked_on,c.destination,c.nag,c.status base_status,
 b.name booking_branch,d.goods,d.created_at,d.created_by,d.consignor_snapshot,d.consignee_snapshot,d.payment_mode,CASE WHEN d.payment_mode='TO-PAY' THEN c.amount_paise ELSE NULL END booking_amount_paise,
 (SELECT mode FROM effective_staff_collections WHERE consignment_id=c.id AND phase='DELIVERY') delivery_payment_status,(SELECT amount_paise FROM effective_staff_collections WHERE consignment_id=c.id AND phase='DELIVERY') actual_received_paise,
 i.id item_id,i.loaded_at,i.outscan_at,i.inscan_at,m.id manifest_id,m.manifest_no,m.status manifest_status,m.origin_name,m.destination_name,m.destination_branch_id,m.dispatched_at,
 r.received_nag,r.damaged_nag,r.note receipt_note,r.resolved_received,r.resolved_damaged,r.resolution_note,r.resolved_by,r.resolved_at,
 l.delivered_nag,l.receiver,l.note delivery_note,l.actor_id delivery_actor,l.delivered_at,l.pod_type,l.pod_sha256
 FROM consignments c JOIN branches b ON b.id=c.branch_id LEFT JOIN booking_details d ON d.consignment_id=c.id
 LEFT JOIN manifest_items i ON i.consignment_id=c.id AND i.released=0 LEFT JOIN manifests m ON m.id=i.manifest_id
 LEFT JOIN shipment_receipts r ON r.item_id=i.id LEFT JOIN delivery_records l ON l.consignment_id=c.id`;
const scope=shipmentPredicate;
const name=s=>{try{return JSON.parse(s).name||'';}catch{return '';}};
function decorate(db,r,a){
 const received=r.resolved_received??r.received_nag,damaged=r.resolved_damaged??r.damaged_nag;
 const discrepancy=r.inscan_at&&(r.received_nag<r.nag||r.damaged_nag>0);
 const open=!!(discrepancy&&!r.resolved_at);
 const closed=!!(r.resolved_at&&received===0);
 const pending=!!(r.inscan_at&&r.base_status!=='Delivered'&&!closed);
 const status=r.base_status==='Delivered'?(r.delivered_nag!=null&&r.delivered_nag<r.nag?'Delivered (shortage)':damaged>0?'Delivered (damage)':'Delivered'):closed?'Exception closed':open?'Exception open':r.inscan_at?'Pending delivery':r.dispatched_at?'In transit':r.outscan_at?'Outscanned':r.loaded_at?'Loaded':r.base_status;
 const {consignor_snapshot,consignee_snapshot,...safe}=r;
 return {...safe,consignor:name(consignor_snapshot),consignee:name(consignee_snapshot),status,pending,exceptionOpen:open,discrepancy:!!discrepancy,effective_received:received,effective_damaged:damaged,
 canDeliver:pending&&!open&&received>0&&(a.role==='owner'||a.branch_id===r.destination_branch_id&&mayDeliverLocation(db,a,r.destination)),
 canResolve:open&&(a.role==='owner'||(a.role==='admin'&&a.branch_id===r.destination_branch_id&&mayDeliverLocation(db,a,r.destination)))};
}
function row(db,a,no){const s=scope(a);const r=db.prepare(sql+' WHERE c.id=? AND '+s.sql).get(requireBilty(db,no).id,...s.args);if(!r)throw err(404,'Shipment not found in your branch.');return decorate(db,r,a);}
function detail(db,a,no){
 const r=row(db,a,no);
 // Include previous cancelled assignments in history, without exposing other shipments on a manifest.
 const events=db.prepare(`SELECT e.event,e.occurred_at,e.actor_id,b.code branch_code,b.name branch_name,m.manifest_no
 FROM manifest_items i JOIN manifests m ON m.id=i.manifest_id JOIN manifest_events e ON e.manifest_id=m.id AND (e.item_id=i.id OR e.item_id IS NULL)
 JOIN branches b ON b.id=e.branch_id WHERE i.consignment_id=? ORDER BY e.id`).all(r.id);
 if(r.created_at)events.unshift({event:'booked',occurred_at:r.created_at,actor_id:r.created_by,branch_name:r.booking_branch});
 return {shipment:r,events};
}
function destination(db,a,r){if(a.role!=='owner'&&(a.branch_id!==r.destination_branch_id||!mayDeliverLocation(db,a,r.destination)))throw err(403,'Only the destination branch may change this shipment.');}
function audit(db,a,r,event){db.prepare('INSERT INTO manifest_events(manifest_id,item_id,actor_id,branch_id,event,occurred_at) VALUES(?,?,?,?,?,?)').run(r.manifest_id,r.item_id,a.id,r.destination_branch_id,event,now());}
function pod(data){
 const type=data.podType,raw=data.podBase64;
 if(!['application/pdf','image/png','image/jpeg'].includes(type))throw err(400,'Upload a PDF, PNG or JPEG POD, maximum 3 MB.');
 const bytes=decodeUpload(raw);
 const valid=type==='application/pdf'?bytes.subarray(0,5).toString()==='%PDF-':type==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
 if(!valid)throw err(400,'POD content does not match its file type.');
 return {type,bytes,hash:createHash('sha256').update(bytes).digest('hex')};
}
function workbookTrackingWhere(db,a,mode){
 const conds=['NOT EXISTS (SELECT 1 FROM migration_booking_ids l WHERE l.source_booking_id=workbook_bookings.booking_id)'];
 const args=[];
 if(a.role!=='owner'){
  const b=db.prepare('SELECT name FROM branches WHERE id=?').get(a.branch_id);
  if(!b)return {sql:'1=0',args:[]};
  conds.push('UPPER(TRIM(source_station))=?');
  args.push(String(b.name||'').trim().toUpperCase());
 }
 if(mode==='delivered')conds.push("delivery_status='Delivered'");
 else if(mode==='pending')conds.push("delivery_status<>'Delivered'");
 else if(mode==='exceptions')conds.push('1=0');
 return {sql:conds.join(' AND '),args};
}
function decorateWorkbookRow(r){
 const delivered=r.delivery_status==='Delivered';
 return {
  id:'wb-'+r.booking_id,
  bilty_no:String(r.bilty_no||r.booking_id),
  booked_on:r.booking_date||'',
  booking_branch:r.source_station||'Workbook',
  destination:r.destination||'',
  consignor:r.from_party||'',
  consignee:r.to_party||'',
  goods:r.item_type||'',
  nag:Number(r.nag||0),
  effective_received:null,
  effective_damaged:null,
  manifest_no:null,
  destination_name:r.destination||'',
  status:delivered?'Delivered':'Pending delivery',
  pending:!delivered,
  exceptionOpen:false,
  discrepancy:false,
  canDeliver:false,
  canResolve:false,
  delivered_at:r.delivered_at||r.delivery_date||null,
  delivered_nag:delivered?Number(r.nag||0):null,
  receiver:r.pod_recipient||'',
  delivery_actor:r.receipt_recorded_by||r.staff_name||'',
  delivery_note:'',
  delivery_payment_status:r.amount_received||'',
  actual_received_paise:Number(r.actual_received_paise||0),
  pod_type:null,
  source:'workbook',
 };
}
function workbookDetail(db,a,no){
 const wf=workbookTrackingWhere(db,a,'all');
 const r=db.prepare(`SELECT * FROM workbook_bookings WHERE ${wf.sql} AND UPPER(TRIM(bilty_no))=UPPER(?) ORDER BY booking_date DESC LIMIT 1`).get(...wf.args,String(no));
 if(!r)throw err(404,'Shipment not found in your branch.');
 const shipment=decorateWorkbookRow(r);
 const events=[];
 if(r.booking_date)events.push({event:'booked',occurred_at:r.booking_saved_at||r.booking_date,actor_id:r.booked_by||r.staff_name||'Workbook',branch_name:r.source_station||'Workbook',manifest_no:null});
 if(r.delivery_status==='Delivered'&&(r.delivered_at||r.delivery_date)){
  events.push({event:'delivered',occurred_at:r.delivered_at||r.delivery_date,actor_id:r.receipt_recorded_by||r.staff_name||'Workbook',branch_name:r.destination||'',manifest_no:null});
 }
 return {shipment,events};
}
export function trackingRoutes(db,a,path,method,data,url){
 if(a.must_change_password)throw err(403,'Change your temporary password first.');
 if(path==='/api/tracking'&&method==='GET'){
  const mode=url.searchParams.get('mode')||'pending',s=scope(a);
  if(!['all','pending','exceptions','delivered'].includes(mode))throw err(400,'Invalid filter.');
  const filters={all:'1=1',pending:"i.inscan_at IS NOT NULL AND c.status<>'Delivered' AND (r.resolved_received IS NULL OR r.resolved_received>0)",exceptions:'i.inscan_at IS NOT NULL AND (r.received_nag<c.nag OR r.damaged_nag>0)',delivered:"c.status='Delivered'"};
  const after=Number(url.searchParams.get('before')||Number.MAX_SAFE_INTEGER);
  if(!Number.isSafeInteger(after)||after<1)throw err(400,'Invalid page.');
  const wbOffset=Number(url.searchParams.get('wbOffset')||0);
  if(!Number.isSafeInteger(wbOffset)||wbOffset<0)throw err(400,'Invalid page.');
  const result=wbOffset>0?[]:db.prepare(sql+' WHERE '+s.sql+' AND '+filters[mode]+' AND c.id<? ORDER BY c.id DESC LIMIT 101').all(...s.args,after);
  const rows=result.slice(0,100).map(r=>decorate(db,r,a));
  let next=result.length>100?rows.at(-1).id:null;
  let nextWb=null;
  if(!next&&rows.length<100&&!restricted(a)&&mode!=='exceptions'){
   try{
    const wf=workbookTrackingWhere(db,a,mode);
    const take=100-rows.length;
    const wbRes=db.prepare(`SELECT * FROM workbook_bookings WHERE ${wf.sql} ORDER BY booking_date DESC, bilty_no DESC LIMIT ? OFFSET ?`).all(...wf.args,take+1,wbOffset);
    rows.push(...wbRes.slice(0,take).map(decorateWorkbookRow));
    if(wbRes.length>take)nextWb=wbOffset+take;
   }catch{}
  }
  return {shipments:rows,next,nextWb};
 }
 const match=/^\/api\/tracking\/([A-Za-z0-9.]{1,32})(?:\/(resolve|deliver|pod))?$/.exec(path);
 if(!match)throw err(404,'Not found.');
 const no=validateBiltyIdentifier(match[1]);
 const op=match[2];
 if(!op&&method==='GET'){
  try{return detail(db,a,no);}
  catch(e){
   if(e.status===404&&!restricted(a))return workbookDetail(db,a,no);
   throw e;
  }
 }
 if(op==='pod'&&method==='GET'){
  const r=row(db,a,no);const file=db.prepare('SELECT pod_type,pod_bytes FROM delivery_records WHERE consignment_id=?').get(r.id);
  if(!file)throw err(404,'POD not available.');return file;
 }
 if(op==='resolve'&&method==='POST')return tx(db,()=>{
  const r=row(db,a,no);destination(db,a,r);
  if(!['owner','admin'].includes(a.role))throw err(403,'Only Owner or destination Manager can resolve an exception.');
  if(!r.exceptionOpen)throw err(409,'No open exception.');
  const received=data.receivedNag,damaged=data.damageNag,note=string(data.note,'resolution note',500);
  if(!Number.isSafeInteger(received)||received<0||received>r.nag||!Number.isSafeInteger(damaged)||damaged<0||damaged>received)throw err(400,'Invalid final received or damaged count.');
  db.prepare('UPDATE shipment_receipts SET resolved_received=?,resolved_damaged=?,resolution_note=?,resolved_by=?,resolved_at=? WHERE item_id=?').run(received,damaged,note,a.id,now(),r.item_id);
  audit(db,a,r,'exception resolved');return detail(db,a,no);
 });
 if(op==='deliver'&&method==='POST'){
  const r=row(db,a,no);destination(db,a,r);
  if(!r.canDeliver)throw err(409,'Shipment must be received, have goods available and have no open exception.');
  const receiver=string(data.receiver,'receiver name',120),note=string(data.note??'','delivery note',500,false),file=pod(data);
  if(data.deliveredNag!==r.effective_received)throw err(409,'Delivered NAG must equal the confirmed received NAG.');
  return tx(db,()=>{
   const current=row(db,a,no);if(!current.canDeliver||current.effective_received!==data.deliveredNag)throw err(409,'Shipment changed. Refresh before delivery.');
   db.prepare('INSERT INTO delivery_records VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(r.id,r.item_id,r.destination_branch_id,data.deliveredNag,receiver,note,a.id,now(),file.type,file.bytes,file.hash);
   db.prepare("UPDATE consignments SET status='Delivered' WHERE id=?").run(r.id);
   if(current.payment_mode==='TO-PAY'){
    recordCollectionInTx(db,a,{biltyNo:no,phase:'DELIVERY',mode:data.paymentStatus,actualAmount:data.actualReceived});
   }else if(data.paymentStatus!==undefined||data.actualReceived!==undefined)throw err(400,'Actual collection is for TO-PAY delivery only.');
   audit(db,a,r,'delivered');return detail(db,a,no);
  });
 }
 throw err(404,'Not found.');
}
