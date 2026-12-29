import {restricted,mayDeliverLocation,mayViewOutgoing,locationPredicate,outgoingPredicate} from '../../../../packages/shared/src/location-scope.js';
import {businessDate} from '../../../../packages/shared/src/business-date.js';
import {requireBilty} from '../../../../packages/shared/src/bilty-identifier.js';
const withBusinessDate = m => ({...m, manifest_date: businessDate(m.created_at)});
const error=(status,message)=>Object.assign(new Error(message),{status});
const deny=()=>{throw error(403,'You do not have permission for this action.');};
const now=()=>new Date().toISOString();
const id=(v,label)=>{if(!Number.isSafeInteger(v)||v<1)throw error(400,'Invalid '+label+'.');return v;};
const txt=(v,label,max,required=true)=>{if(typeof v!=='string'||v.trim().length>max||(required&&!v.trim())||/[\u0000-\u001f\u007f]/.test(v))throw error(400,'Invalid '+label+'.');return v.trim();};
const tx=(db,fn)=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}};
function branchAccess(a,branch){if(a.role!=='owner'&&a.branch_id!==branch)deny();}
function activeBranch(db,branch){const b=db.prepare('SELECT id,code,name,active FROM branches WHERE id=?').get(branch);if(!b?.active)throw error(409,'Select an active branch.');return b;}
function manifestRow(db,manifestId){const m=db.prepare('SELECT * FROM manifests WHERE id=?').get(manifestId);if(!m)throw error(404,'Manifest not found.');return m;}
function visible(a,m){if(a.role!=='owner'&&a.branch_id!==m.origin_branch_id&&!(a.branch_id===m.destination_branch_id&&['Dispatched','Received'].includes(m.status)))deny();}
// Filter shipments before pagination, rollups, detail or print. Historical location
// comes from the immutable manifest item snapshot, not a later booking edit.
function manifestScope(a){
 if(a.role==='owner')return {sql:'1=1',args:[]};
 const out=outgoingPredicate(a,'i.destination'),inc=locationPredicate(a,'i.destination');
 return {sql:`((m.origin_branch_id=? AND ${out.sql}) OR (m.destination_branch_id=? AND m.status IN('Dispatched','Received') AND ${inc.sql}))`,args:[a.branch_id,...out.args,a.branch_id,...inc.args]};
}
function wholeManifestAccess(db,a,m){
 if(!restricted(a))return true;
 if(a.branch_id!==m.origin_branch_id)return false;
 const scoped=outgoingPredicate(a,'i.destination');
 return !db.prepare(`SELECT 1 FROM manifest_items i LEFT JOIN booking_details d ON d.consignment_id=i.consignment_id WHERE i.manifest_id=? AND NOT COALESCE((${scoped.sql}),FALSE) LIMIT 1`).get(m.id,...scoped.args);
}
function safeManifest(a,m){
 if(!restricted(a))return withBusinessDate(m);
 // Remarks and driver telephone can contain unrelated operational/private information.
 return {...withBusinessDate(m),remarks:'',driver_phone:'',location_scoped:true};
}
function detail(db,a,manifestId){
 const m=manifestRow(db,manifestId);visible(a,m);
 const allowed=manifestScope(a);
 const items=db.prepare('SELECT i.*,c.bilty_no display_bilty,d.credit_pricing_pending,r.received_nag,r.damaged_nag,r.note receipt_note,r.resolved_received,r.resolved_damaged,r.resolved_at FROM manifest_items i JOIN manifests m ON m.id=i.manifest_id JOIN consignments c ON c.id=i.consignment_id JOIN booking_details d ON d.consignment_id=i.consignment_id LEFT JOIN shipment_receipts r ON r.item_id=i.id WHERE i.manifest_id=? AND '+allowed.sql+' ORDER BY i.id').all(m.id,...allowed.args).map(({display_bilty,...i})=>({...i,bilty_no:display_bilty}));
 if(restricted(a)&&!items.length)throw error(404,'Manifest not available for your locations.');
 const events=db.prepare('SELECT e.*,c.bilty_no,b.code branch_code FROM manifest_events e JOIN branches b ON b.id=e.branch_id LEFT JOIN manifest_items i ON i.id=e.item_id LEFT JOIN consignments c ON c.id=i.consignment_id WHERE e.manifest_id=? ORDER BY e.id').all(m.id);
 const ids=new Set(items.map(i=>i.id));
 return {manifest:safeManifest(a,m),items:items.map(i=>a.role!=='owner'&&i.payment_mode==='CREDIT'?{...i,amount_paise:null,credit_amount_hidden:true}:i),events:restricted(a)?events.filter(e=>ids.has(e.item_id)):events,canManageWhole:wholeManifestAccess(db,a,m)};
}
const event=(db,a,m,branch,name,item=null)=>db.prepare('INSERT INTO manifest_events(manifest_id,item_id,actor_id,branch_id,event,occurred_at) VALUES(?,?,?,?,?,?)').run(m.id,item,a.id,branch,name,now());
const name=s=>{try{return JSON.parse(s).name||'';}catch{return '';}};
const availableSql=`SELECT c.id,c.bilty_no,c.branch_id,c.destination,c.nag,c.weight_grams,d.goods,d.consignor_snapshot,d.consignee_snapshot,d.payment_mode,c.amount_paise
 FROM consignments c JOIN booking_details d ON d.consignment_id=c.id WHERE c.status='Booked' AND c.weight_grams>0
 AND NOT EXISTS(SELECT 1 FROM manifest_items i WHERE i.consignment_id=c.id AND i.released=0)
 AND NOT EXISTS(SELECT 1 FROM booking_edits e WHERE e.consignment_id=c.id AND e.status='pending')`;
function context(db,a){const owner=a.role==='owner',args=owner?[]:[a.branch_id],loc=outgoingPredicate(a);
 return {branches:db.prepare('SELECT id,code,name FROM branches WHERE active=1 ORDER BY name').all(),
 vehicles:db.prepare(`SELECT v.id,v.registration,v.vehicle_type,v.capacity_grams,COALESCE(p.branch_id,v.branch_id) current_branch_id FROM vehicles v LEFT JOIN vehicle_positions p ON p.vehicle_id=v.id
 WHERE v.active=1 AND NOT EXISTS(SELECT 1 FROM manifests m WHERE m.vehicle_id=v.id AND m.status IN('Draft','Loading','Dispatched'))`+(owner?'':' AND COALESCE(p.branch_id,v.branch_id)=?')+' ORDER BY v.registration').all(...args),
 consignments:db.prepare(availableSql+(owner?'':' AND c.branch_id=?')+' AND '+loc.sql+' ORDER BY c.bilty_no DESC LIMIT 1000').all(...args,...loc.args).map(c=>({id:c.id,bilty_no:c.bilty_no,branch_id:c.branch_id,destination:c.destination,nag:c.nag,weight_grams:c.weight_grams,goods:c.goods,consignor_name:name(c.consignor_snapshot),consignee_name:name(c.consignee_snapshot)}))};}
function create(db,a,data){
 const origin=id(data.originBranchId,'origin'),dest=id(data.destinationBranchId,'destination'),vehicleId=id(data.vehicleId,'vehicle');
 branchAccess(a,origin);if(origin===dest)throw error(400,'Origin and destination must differ.');
 if(!Array.isArray(data.consignmentIds)||!data.consignmentIds.length||data.consignmentIds.length>200||new Set(data.consignmentIds).size!==data.consignmentIds.length)throw error(400,'Select 1–200 distinct bilties.');
 const ids=data.consignmentIds.map(v=>id(v,'bilty')),driver=txt(data.driverName,'driver name',100),phone=txt(data.driverPhone??'','driver phone',40,false),remarks=txt(data.remarks??'','remarks',250,false);
 return tx(db,()=>{
  const ob=activeBranch(db,origin),de=activeBranch(db,dest);
  const vehicle=db.prepare('SELECT v.*,COALESCE(p.branch_id,v.branch_id) current_branch_id FROM vehicles v LEFT JOIN vehicle_positions p ON p.vehicle_id=v.id WHERE v.id=? AND v.active=1').get(vehicleId);
  if(!vehicle||vehicle.current_branch_id!==origin)throw error(409,'Vehicle must be active and at the origin branch.');
  if(db.prepare("SELECT id FROM manifests WHERE vehicle_id=? AND status IN('Draft','Loading','Dispatched')").get(vehicleId))throw error(409,'Vehicle already has an open manifest.');
  const scope=outgoingPredicate(a);
  const items=ids.map(cid=>{const r=db.prepare(availableSql+' AND c.id=? AND c.branch_id=? AND '+scope.sql).get(cid,origin,...scope.args);if(!r)throw error(409,'A selected bilty is unavailable, lacks positive weight, or has a pending edit. Refresh the list.');return r;});
  const weight=items.reduce((sum,r)=>sum+r.weight_grams,0);if(weight>vehicle.capacity_grams)throw error(409,'Selected consignment weight exceeds vehicle capacity.');
  const {last_number:no}=db.prepare('UPDATE manifest_sequence SET last_number=last_number+1 WHERE id=1 RETURNING last_number').get();
  const result=db.prepare("INSERT INTO manifests(manifest_no,origin_branch_id,destination_branch_id,vehicle_id,vehicle_registration,capacity_grams,origin_name,destination_name,driver_name,driver_phone,remarks,created_by,created_at,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'Draft')").run(no,origin,dest,vehicleId,vehicle.registration,vehicle.capacity_grams,ob.code+' · '+ob.name,de.code+' · '+de.name,driver,phone,remarks,a.id,now());
  const m=manifestRow(db,result.lastInsertRowid);
  for(const c of items)db.prepare('INSERT INTO manifest_items(manifest_id,consignment_id,bilty_no,nag,weight_grams,goods,destination,consignor_name,consignee_name,payment_mode,amount_paise) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(m.id,c.id,c.bilty_no,c.nag,c.weight_grams,c.goods,c.destination,name(c.consignor_snapshot),name(c.consignee_snapshot),c.payment_mode,c.amount_paise);
  event(db,a,m,origin,'created');return detail(db,a,m.id);
 });
}
function action(db,a,manifestId,what,data){return tx(db,()=>{
 const m=manifestRow(db,manifestId);
 const origin=m.origin_branch_id,dest=m.destination_branch_id,branch=what==='inscan'?dest:origin;branchAccess(a,branch);
 if(['cancel','dispatch'].includes(what)&&!wholeManifestAccess(db,a,m))deny();
 if(what==='cancel'){
  if(m.status==='Cancelled')return {...detail(db,a,m.id),replayed:true};
  if(m.status!=='Draft'||db.prepare('SELECT id FROM manifest_items WHERE manifest_id=? AND loaded_at IS NOT NULL').get(m.id))throw error(409,'Only an unloaded draft may be cancelled.');
  db.prepare("UPDATE manifests SET status='Cancelled',cancelled_at=? WHERE id=?").run(now(),m.id);db.prepare('UPDATE manifest_items SET released=1 WHERE manifest_id=?').run(m.id);event(db,a,m,origin,'cancelled');return detail(db,a,m.id);
 }
 if(what==='dispatch'){
  if(['Dispatched','Received'].includes(m.status))return {...detail(db,a,m.id),replayed:true};
  if(m.status!=='Loading'||db.prepare('SELECT id FROM manifest_items WHERE manifest_id=? AND outscan_at IS NULL').get(m.id))throw error(409,'All bilties must be loaded and outscanned before dispatch.');
  activeBranch(db,origin);activeBranch(db,dest);
  db.prepare("UPDATE manifests SET status='Dispatched',dispatched_at=? WHERE id=?").run(now(),m.id);
  db.prepare("UPDATE consignments SET status='In transit' WHERE id IN(SELECT consignment_id FROM manifest_items WHERE manifest_id=?)").run(m.id);event(db,a,m,origin,'dispatched');return detail(db,a,m.id);
 }
 const bilty=requireBilty(db,data.biltyNo),scope=what==='inscan'?locationPredicate(a,'i.destination'):outgoingPredicate(a,'i.destination'),item=db.prepare('SELECT i.* FROM manifest_items i LEFT JOIN booking_details d ON d.consignment_id=i.consignment_id WHERE i.manifest_id=? AND i.consignment_id=? AND i.released=0 AND '+scope.sql).get(m.id,bilty.id,...scope.args);
 if(!item)throw error(404,'Bilty is not assigned to this manifest.');
 const col={load:'loaded_at',outscan:'outscan_at',inscan:'inscan_at'}[what];if(!col)throw error(404,'Invalid scan.');
 let receipt;
 if(what==='inscan'){
  const received=data.nagReceived,damaged=data.damageNag??0,note=txt(data.exceptionNote??'','exception note',500,false);
  if(!Number.isSafeInteger(received)||received<0||received>item.nag||!Number.isSafeInteger(damaged)||damaged<0||damaged>received)throw error(400,'Invalid received or damaged NAG.');
  if((received<item.nag||damaged>0)&&!note)throw error(409,'Enter a shortage/damage reason to record a discrepancy.');
  receipt={received,damaged,note};
  if(item.inscan_at){
   const old=db.prepare('SELECT * FROM shipment_receipts WHERE item_id=?').get(item.id);
   if(!old||old.received_nag!==received||old.damaged_nag!==damaged||old.note!==note)throw error(409,'Receipt already recorded. Review the exception in Tracking.');
  }
 }
 if(item[col])return {...detail(db,a,m.id),replayed:true};
 if(what==='load'&&!['Draft','Loading'].includes(m.status))throw error(409,'Manifest is not open for loading.');
 if(what==='outscan'&&(m.status!=='Loading'||!item.loaded_at))throw error(409,'Load this bilty before outscan.');
 if(what==='inscan'&&(m.status!=='Dispatched'||!item.outscan_at))throw error(409,'Manifest must be dispatched before destination inscan.');
 db.prepare('UPDATE manifest_items SET '+col+'=? WHERE id=?').run(now(),item.id);
 if(what==='load'&&m.status==='Draft')db.prepare("UPDATE manifests SET status='Loading' WHERE id=?").run(m.id);
 if(receipt)db.prepare('INSERT INTO shipment_receipts(item_id,received_nag,damaged_nag,note) VALUES(?,?,?,?)').run(item.id,receipt.received,receipt.damaged,receipt.note);
 event(db,a,m,branch,what,item.id);
 if(what==='inscan'&&!db.prepare('SELECT id FROM manifest_items WHERE manifest_id=? AND inscan_at IS NULL').get(m.id)){
  db.prepare("UPDATE manifests SET status='Received',received_at=? WHERE id=?").run(now(),m.id);
  db.prepare('INSERT INTO vehicle_positions VALUES(?,?,?) ON CONFLICT(vehicle_id) DO UPDATE SET branch_id=excluded.branch_id,updated_at=excluded.updated_at').run(m.vehicle_id,dest,now());event(db,a,m,dest,'received');
 }
 return detail(db,a,m.id);
});}
export function manifestRoutes(db,a,path,method,data){
 if(a.must_change_password)deny();
 if(path==='/api/manifests/shipment-scan'&&method==='POST'){
  const what=data.action;
  if(!['outscan','inscan'].includes(what))throw error(400,'Select Shipment Outscan or Inscan.');
  const bilty=requireBilty(db,data.biltyNo),branchColumn=what==='outscan'?'origin_branch_id':'destination_branch_id';
  const match=db.prepare('SELECT m.id FROM manifest_items i JOIN manifests m ON m.id=i.manifest_id WHERE i.consignment_id=? AND i.released=0'+(a.role==='owner'?'':' AND m.'+branchColumn+'=?')).get(...(a.role==='owner'?[bilty.id]:[bilty.id,a.branch_id]));
  if(!match)throw error(404,'No matching shipment for this branch and scan action.');
  const r=action(db,a,match.id,what,data);
  const item=r.items.find(i=>i.consignment_id===bilty.id);
  return {biltyNo:bilty.bilty_no,manifestNo:r.manifest.manifest_no,manifestStatus:r.manifest.status,action:what,recordedAt:item[what+'_at'],receivedNag:item.received_nag,damageNag:item.damaged_nag,replayed:!!r.replayed};
 }
 if(path==='/api/manifest-context'&&method==='GET')return context(db,a);
 if(path==='/api/manifests'&&method==='GET'){
  const scope=manifestScope(a);
  return {manifests:db.prepare(`SELECT m.*,COUNT(i.id) bilties,COALESCE(SUM(i.nag),0) total_nag,COALESCE(SUM(i.weight_grams),0) total_grams,
   SUM(CASE WHEN i.loaded_at IS NOT NULL THEN 1 ELSE 0 END) loaded,SUM(CASE WHEN i.outscan_at IS NOT NULL THEN 1 ELSE 0 END) outscanned,SUM(CASE WHEN i.inscan_at IS NOT NULL THEN 1 ELSE 0 END) inscanned
   FROM manifests m JOIN manifest_items i ON i.manifest_id=m.id LEFT JOIN booking_details d ON d.consignment_id=i.consignment_id WHERE `+scope.sql+' GROUP BY m.id ORDER BY m.manifest_no DESC LIMIT 250').all(...scope.args).map(m=>safeManifest(a,m))};
 }
 if(path==='/api/manifests'&&method==='POST')return create(db,a,data);
 const match=/^\/api\/manifests\/(\d+)(?:\/(load|outscan|dispatch|inscan|cancel))?$/.exec(path);
 if(match){const mid=id(Number(match[1]),'manifest');if(!match[2]&&method==='GET')return detail(db,a,mid);if(match[2]&&method==='POST')return action(db,a,mid,match[2],data);}
 throw error(404,'Not found.');
}
export function biltyForPrint(db,a,biltyNo){
 if(a.must_change_password)deny();
 const row=db.prepare(`SELECT c.*,b.name branch_name,b.code branch_code,d.* FROM consignments c JOIN branches b ON b.id=c.branch_id JOIN booking_details d ON d.consignment_id=c.id WHERE c.id=?`).get(requireBilty(db,biltyNo).id);
 if(!row)throw error(404,'Final bilty not found.');
 if(a.role!=='owner'&&a.branch_id!==row.branch_id&&!db.prepare("SELECT i.id FROM manifest_items i JOIN manifests m ON m.id=i.manifest_id WHERE i.consignment_id=? AND i.released=0 AND m.destination_branch_id=? AND m.status IN('Dispatched','Received')").get(row.consignment_id,a.branch_id))deny();
 if(restricted(a)&&!((a.branch_id===row.branch_id&&mayViewOutgoing(db,a,row))||mayDeliverLocation(db,a,row.destination)))deny();
 const trip=db.prepare("SELECT m.manifest_no,m.vehicle_registration,m.destination_name,m.status,i.inscan_at,r.received_nag,r.damaged_nag,r.resolved_received,r.resolved_at FROM manifest_items i JOIN manifests m ON m.id=i.manifest_id LEFT JOIN shipment_receipts r ON r.item_id=i.id WHERE i.consignment_id=? AND i.released=0").get(row.consignment_id);
 const display_status=row.status==='Delivered'?'Delivered':trip?.resolved_received===0?'Exception closed':trip?.inscan_at&&!trip.resolved_at&&(trip.received_nag<row.nag||trip.damaged_nag>0)?'Exception open':trip?.inscan_at?'Pending delivery':row.status;
 const result={...row,trip,display_status};if(a.role!=='owner'&&row.payment_mode==='CREDIT'){for(const key of ['amount_paise','rate_paise','rate_mode','freight_paise','other_paise','credit_rate_snapshot','initial_hash'])delete result[key];result.credit_amount_hidden=true;}return result;
}
