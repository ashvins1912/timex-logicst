// Separate customer access: an unpredictable revocable secret and exact printed bilty.
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {mayViewOutgoing} from '../../../../packages/shared/src/location-scope.js';
import {securityAudit} from './security.js';
import {validateBiltyIdentifier} from '../../../../packages/shared/src/bilty-identifier.js';
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const missing=()=>fail(404,'Tracking details unavailable. Check the bilty and tracking code.');
const hash=(id,bilty,code)=>createHash('sha256').update(JSON.stringify(['timex-customer-track-v1',id,bilty,code])).digest('hex');
const display="CASE WHEN typeof(c.bilty_no) IN ('integer','real') THEN CAST(CAST(c.bilty_no AS INTEGER) AS TEXT) ELSE CAST(c.bilty_no AS TEXT) END";
const lifetime=90*24*3600*1000;
function authorized(db,a,id){
 if(a.must_change_password||!['owner','admin','staff'].includes(a.role))fail(403,'Booking access required.');
 if(!Number.isSafeInteger(id)||id<1)fail(404,'Booking not found.');
 const r=db.prepare(`SELECT c.id,${display} bilty,c.branch_id,c.destination,d.created_by FROM consignments c LEFT JOIN booking_details d ON d.consignment_id=c.id WHERE c.id=?`).get(id);
 if(!r||a.role!=='owner'&&(r.branch_id!==a.branch_id||!mayViewOutgoing(db,a,r)))fail(404,'Booking not found.');
 return r;
}
function tokenStatus(db,id){
 const r=db.prepare('SELECT revision,token_hash,expires FROM customer_tracking_tokens WHERE consignment_id=?').get(id);
 return {revision:r?.revision??0,active:!!r?.token_hash&&r.expires>Date.now(),expiresAt:r?.token_hash?new Date(r.expires).toISOString():null};
}
export function customerAccess(db,a,id,method,data){
 let r=authorized(db,a,id);
 if(method==='GET')return tokenStatus(db,id);
 if(method!=='POST'||!['issue','revoke'].includes(data?.action)||data.confirm!==true||!Number.isSafeInteger(data.expectedRevision)||data.expectedRevision<0)fail(400,'Confirm access change and provide the current revision.');
 db.exec('BEGIN IMMEDIATE');
 try{
  r=authorized(db,a,id);
  const current=tokenStatus(db,id);
  if(current.revision!==data.expectedRevision)fail(409,'Customer access changed. Refresh first.');
  let code=null,secret=null,expires=0;
  if(data.action==='issue'){code=randomBytes(10).toString('hex').toUpperCase();secret=hash(r.id,r.bilty,code);expires=Date.now()+lifetime;}
  db.prepare(`INSERT INTO customer_tracking_tokens(consignment_id,revision,token_hash,expires,changed_by,changed_at) VALUES(?,?,?,?,?,?)
   ON CONFLICT(consignment_id) DO UPDATE SET revision=excluded.revision,token_hash=excluded.token_hash,expires=excluded.expires,changed_by=excluded.changed_by,changed_at=excluded.changed_at`).run(id,current.revision+1,secret,expires,a.id,new Date().toISOString());
  securityAudit(db,a.id,data.action==='issue'?'customer_tracking_issued':'customer_tracking_revoked',id);
  const result=tokenStatus(db,id);db.exec('COMMIT');
  return code?{...result,bilty:r.bilty,code}:result;
 }catch(e){db.exec('ROLLBACK');throw e;}
}
export function customerTrack(db,data){
 let bilty;try{bilty=validateBiltyIdentifier(data.bilty);}catch{return missing();}
 const code=typeof data.code==='string'?data.code.trim().toUpperCase():'';
 if(!/^[A-F0-9]{20}$/.test(code))return missing();
 const r=db.prepare(`SELECT c.id,c.destination,c.status,c.nag,d.created_at,l.delivered_at,l.delivered_nag,i.inscan_at,m.dispatched_at,
  s.received_nag,s.damaged_nag,s.resolved_at,s.resolved_received,t.token_hash,t.expires
  FROM consignments c JOIN customer_tracking_tokens t ON t.consignment_id=c.id
  LEFT JOIN booking_details d ON d.consignment_id=c.id LEFT JOIN manifest_items i ON i.consignment_id=c.id AND i.released=0
  LEFT JOIN manifests m ON m.id=i.manifest_id LEFT JOIN shipment_receipts s ON s.item_id=i.id
  LEFT JOIN delivery_records l ON l.consignment_id=c.id WHERE ${display}=?`).get(bilty);
 const candidate=hash(r?.id??0,bilty,code);
 const match=timingSafeEqual(Buffer.from(candidate,'hex'),Buffer.from(r?.token_hash??'0'.repeat(64),'hex'));
 if(!r||!match||!r.token_hash||r.expires<=Date.now())return missing();
 let status='Booked / preparing dispatch',updatedAt=r.created_at??null;
 if(r.status==='Delivered'){status='Delivered';updatedAt=r.delivered_at??null;}
 else if(r.inscan_at){
  const exceptional=(r.received_nag!=null&&r.received_nag<r.nag||r.damaged_nag>0)&&(!r.resolved_at||r.resolved_received===0);
  status=exceptional?'Delivery update pending':'Received at branch – pending delivery';updatedAt=r.resolved_at??r.inscan_at;
 }else if(r.dispatched_at||r.status==='In transit'){status='In transit';updatedAt=r.dispatched_at??null;}
 return {bilty,destination:r.destination,status,updatedAt};
}
