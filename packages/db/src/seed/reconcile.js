import { createHash } from "node:crypto";
import { validateBiltyIdentifier } from "../../../shared/src/bilty-identifier.js";
const norm = s => String(s ?? "").trim().replace(/\s+/g," ").toUpperCase();
const isoDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
const countBy = (list, key) => {const m=new Map();for(const value of list){const k=key(value);if(!m.has(k))m.set(k,[]);m.get(k).push(value);}return m;};
const unique = (map,key) => map.get(key)?.length===1 ? map.get(key)[0] : null;
const numeric = (v) => Number.isSafeInteger(Number(v)) && Number(v)>=0;
const count = (db,table) => Number(db.prepare("SELECT COUNT(*) n FROM "+table).get().n);
const snapshot = p => JSON.stringify({code:p.code,name:p.name,city:p.city,address:p.address,phone:p.phone,gstin:p.gstin});
const money = row => Number(row.amount_paise);
// Exact immutable identifiers and branch/party/employee references only.
// Keep delivered and financial history staged unless already represented in canonical tables.
export function reconciliation(db) {
  const source=db.prepare("SELECT * FROM workbook_bookings ORDER BY booking_id").all();
  const byNumber=countBy(source,r=>String(r.bilty_no));
  const branches=countBy(db.prepare("SELECT * FROM branches").all(),b=>norm(b.name));
  const parties=countBy(db.prepare("SELECT * FROM parties").all(),p=>p.branch_id+"|"+norm(p.name));
  const employees=db.prepare("SELECT id,branch_id,otp_destination,otp_secondary,active FROM employees").all();
  const byEmail=countBy(employees.flatMap(e=>[...new Set([norm(e.otp_destination),norm(e.otp_secondary)])].filter(v=>v.includes("@")).map(email=>({email,e}))),x=>x.email);
  const live=db.prepare(`SELECT c.*,d.payment_mode,d.created_by,p.name from_name,q.name to_name
    FROM consignments c LEFT JOIN booking_details d ON c.id=d.consignment_id
    LEFT JOIN parties p ON p.id=d.consignor_id LEFT JOIN parties q ON q.id=d.consignee_id`).all();
  const liveNumber=countBy(live,r=>String(r.bilty_no));
  const links=db.prepare("SELECT source_booking_id,consignment_id FROM migration_booking_ids").all();
  const bySource=new Map(links.map(r=>[r.source_booking_id,r.consignment_id]));
  const linkedLive=new Set(links.map(r=>String(r.consignment_id)));
  const reasons={}, candidates=[], ready=[];
  let linked=0, held=0;
  for(const r of source){
    if(bySource.has(r.booking_id)){linked++;continue;}
    const flags=[];
    const branch=unique(branches,norm(r.source_station));
    const from=branch&&unique(parties,branch.id+"|"+norm(r.from_party));
    const to=branch&&unique(parties,branch.id+"|"+norm(r.to_party));
    const bookedBy=unique(byEmail,norm(r.booked_by_email))?.e;
    let validBilty=true;try{validateBiltyIdentifier(String(r.bilty_no));}catch{validBilty=false;}
    if(!validBilty || byNumber.get(String(r.bilty_no)).length!==1)flags.push("Bilty identifier missing, invalid or repeated");
    if(!branch)flags.push("Source branch missing or ambiguous");
    if(!from||!to)flags.push("Party missing or ambiguous in source branch");
    if(!bookedBy||!branch||Number(bookedBy.branch_id)!==Number(branch.id))flags.push("Booking employee not uniquely mapped to source branch");
    if(!isoDay(r.booking_date)||!numeric(r.nag)||Number(r.nag)<1||!Number.isFinite(Number(r.weight_kg))||Number(r.weight_kg)<0||!numeric(r.amount_paise)||!norm(r.destination))flags.push("Invalid required booking fields");
    const old=unique(liveNumber,String(r.bilty_no));
    if(old){
      // Identities are linked only when the original source evidence agrees with live data.
      if(!flags.length && !linkedLive.has(String(old.id)) && Number(old.branch_id)===Number(branch.id)
         && old.booked_on===r.booking_date && norm(old.destination)===norm(r.destination)
         && Number(old.nag)===Number(r.nag) && Number(old.weight_grams)===Math.round(Number(r.weight_kg)*1000)
         && Number(old.amount_paise)===money(r) && old.payment_mode===r.payment_type
         && norm(old.from_name)===norm(r.from_party) && norm(old.to_name)===norm(r.to_party)
         && old.created_by===bookedBy.id){
        candidates.push({source:r.booking_id,id:old.id});continue;
      }
      flags.push("Existing bilty conflicts with source or is already linked");
    }else if(liveNumber.has(String(r.bilty_no)))flags.push("Live bilty not unique");
    // Do not fabricate delivery confirmations, cash receipts, credit rates, or courier weights.
    if(r.delivery_status!=="Pending"||!["TO-PAY","COURIER"].includes(r.payment_type)||Number(r.actual_received_paise)!==0||r.amount_received||r.payment_status||r.delivered_at||r.delivery_date)flags.push("Historical delivery or financial review required");
    if(r.payment_type==="TO-PAY"&&money(r)<=0)flags.push("Missing freight amount");
    if(r.payment_type==="COURIER"&&(money(r)!==0||Number(r.weight_kg)<=0))flags.push("Missing courier weight or unexpected freight");
    if(!branch?.active||!from?.active||!to?.active||!bookedBy?.active)flags.push("Inactive or unmatched branch, party or employee");
    if(!r.item_type)flags.push("Missing goods description");
    if(!flags.length){ready.push({r,branch,from,to,bookedBy});continue;}
    held++;
    for(const f of new Set(flags))reasons[f]=(reasons[f]||0)+1;
  }
  return {summary:{sourceBookings:source.length,linked,exactMatches:candidates.length,readyPending:ready.length,onHold:held,reasons},candidates,ready};
}
const mappings=[
  ["Branches","workbook_routes","branches","Master branch mapping; source stations must be explicit"],
  ["Party Master","workbook_bookings","parties","Party sync; verify branch and party identity"],
  ["Bilty booking / Tracking / Manifest","workbook_bookings","consignments","Exact links and verified pending activation; historical delivery remains archived"],
  ["Vehicle Master / Fleet & GPS","workbook_vehicle_gps","wheelseye_vehicles","Snapshot and live GPS are separate; verify registration/device mapping"],
  ["Employee Master / HR attendance","workbook_staff_attendance","hr_attendance","Employee identity and approved attendance status required"],
  ["Credit Rate Master / GST billing","workbook_billing_rates","credit_rates","Validate party, unit, branch and tariff before activating"],
  ["Staff Cash","workbook_cash_deposits","staff_deposits","Reconcile receipts and collector identities before posting"],
  ["Accounts","workbook_cash_deposits","account_vouchers","Approved balanced vouchers only; no synthetic accounting entries"],
  ["HR & salary","workbook_staff_attendance","hr_payroll","Approved payroll inputs required"],
  ["Vendor Payment","workbook_routes","delivery_vendors","Vendor master synced; contract and settlement evidence required"],
  ["Approvals","workbook_rows","booking_edits","Archive review only; do not recreate approvals"],
  ["Reports","workbook_bookings","consignments","Linked archive rows excluded from combined reports"]
];
export function mappingStatus(db) {
  const {summary}=reconciliation(db);
  return {...summary, domains:mappings.map(([screen,archive,live,note])=>({screen,archive,archiveRows:count(db,archive),live,liveRows:count(db,live),note}))};
}
export function reconcilePending(db,actor,{activate=false,limit=100}={}){
  const external=db.isTransaction;
  if(!external)db.exec("BEGIN IMMEDIATE");
  try{
    const {candidates,ready}=reconciliation(db);
    const link=db.prepare("INSERT INTO migration_booking_ids(source_booking_id,consignment_id) VALUES(?,?)");
    let linked=0,activated=0;
    for(const c of candidates.slice(0,limit)){link.run(c.source,c.id);linked++;}
    if(activate)for(const {r,branch,from,to,bookedBy} of ready.slice(0,Math.max(0,limit-linked))){
      const hash=createHash("sha256").update(r.raw_json).digest("hex");
      const id=db.prepare("INSERT INTO consignments(bilty_no,branch_id,booked_on,destination,nag,weight_grams,amount_paise,status) VALUES(?,?,?,?,?,?,?,'Booked')")
        .run(String(r.bilty_no),branch.id,r.booking_date,r.destination,Number(r.nag),Math.round(Number(r.weight_kg)*1000),money(r)).lastInsertRowid;
      const timestamp=new Date().toISOString();
      db.prepare(`INSERT INTO booking_details(consignment_id,client_id,initial_hash,created_by,created_at,captured_at,consignor_id,consignee_id,consignor_snapshot,consignee_snapshot,goods,rate_mode,rate_paise,freight_paise,other_paise,payment_mode)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,'FIXED',?,?,0,?)`).run(id,"workbook:"+r.booking_id,hash,bookedBy.id,timestamp,r.booking_saved_at||r.booking_date+"T00:00:00.000+05:30",from.id,to.id,snapshot(from),snapshot(to),r.item_type||"",money(r),money(r),r.payment_type);
      link.run(r.booking_id,id);
      db.prepare("INSERT INTO master_audit(actor_id,action,entity,target_id,occurred_at) VALUES(?,?,?,?,?)").run(actor.id,"workbook_booking_activated","consignment",String(id),timestamp);
      activated++;
    }
    if(linked)db.prepare("INSERT INTO master_audit(actor_id,action,entity,target_id,occurred_at) VALUES(?,?,?,?,?)").run(actor.id,"workbook_bookings_linked","workbook",String(linked),new Date().toISOString());
    const result={linked,activated,...mappingStatus(db)};
    // Do not overwrite counts of this operation with the cumulative total.
    result.linkedNow=linked;result.activatedNow=activated;
    if(!external)db.exec("COMMIT");
    return result;
  }catch(e){if(!external&&db.isTransaction)db.exec("ROLLBACK");throw e;}
}
