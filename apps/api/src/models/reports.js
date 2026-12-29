import {restricted,locationPredicate,outgoingPredicate} from '../../../../packages/shared/src/location-scope.js';
import {businessDate,businessDateSql} from '../../../../packages/shared/src/business-date.js';
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const today=businessDate;
const calendarDate=at=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at));
const operationalTypes=new Set(['bookings','status','payments','consignors','consignees','vehicles']);
export function reportDefaultDates(type,at=new Date()){
 const operational=businessDate(at),calendar=calendarDate(at),to=operationalTypes.has(type)?operational:calendar;
 // Employee activity combines the operational booking date and actual IST scan/delivery dates.
 const start=type==='employees'&&operational<calendar?operational:to;
 return {from:start.slice(0,7)+'-01',to};
}
const date=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||v<'1900-01-01'||v>'2100-12-31'||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)fail(400,'Invalid report date.');return v;};
const localDay=field=>`date(${field},'+05:30')`;
const col=(key,label,type='text')=>({key,label,type});
const count=col('bilties','Bilties','number'),nag=col('nag','NAG','number'),weight=col('grams','Weight (kg)','kg');
const branchCol=col('branch','Branch'),dateCol=col('day','Date');
const ranges=(a,url,type)=>{
 const defaults=reportDefaultDates(type);
 const from=date(url.searchParams.get('from')||defaults.from),to=date(url.searchParams.get('to')||defaults.to);
 if(to<from||(Date.parse(to)-Date.parse(from))/86400000>365)fail(400,'Choose a date range of at most 366 days.');
 const raw=url.searchParams.get('branch');let branch=null;if(raw){if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)<1)fail(400,'Invalid branch.');branch=Number(raw);}
 if(a.role!=='owner'){if(branch!==null&&branch!==a.branch_id)fail(403,'Branch access denied.');branch=a.branch_id;}
 return {from,to,branch,owner:a.role==='owner',role:a.role,actor:a.id,access:a};
};
function where(ctx,day,branch){return {sql:`${day} BETWEEN ? AND ?${ctx.branch===null?'':` AND ${branch}=?`}`,args:[ctx.from,ctx.to,...(ctx.branch===null?[]:[ctx.branch])]};}
function scopedWhere(w,loc){return {sql:w.sql+' AND '+loc.sql,args:[...w.args,...loc.args]};}
function rows(db,sql,args){const out=db.prepare(sql+' LIMIT 10001').all(...args);if(out.length>10000)fail(422,'Too many report rows. Select a shorter date range or branch.');return out;}
const branchName="b.code||' · '||b.name";
const phase=`CASE WHEN c.status='Delivered' THEN 'Delivered'
 WHEN r.resolved_at IS NOT NULL AND r.resolved_received=0 THEN 'Exception closed'
 WHEN r.item_id IS NOT NULL AND (r.received_nag<c.nag OR r.damaged_nag>0) AND r.resolved_at IS NULL THEN 'Exception open'
 WHEN i.inscan_at IS NOT NULL THEN 'Pending delivery' ELSE c.status END`;
const bookingFrom=`FROM consignments c JOIN branches b ON b.id=c.branch_id LEFT JOIN booking_details d ON d.consignment_id=c.id LEFT JOIN manifest_items i ON i.consignment_id=c.id AND i.released=0 LEFT JOIN shipment_receipts r ON r.item_id=i.id`;
function workbookBranchFilter(db,ctx){
 const unlinked='NOT EXISTS (SELECT 1 FROM migration_booking_ids l WHERE l.source_booking_id=workbook_bookings.booking_id)';
 if(ctx.branch===null)return {sql:unlinked,args:[],labelMap:null};
 const b=db.prepare('SELECT id,code,name FROM branches WHERE id=?').get(ctx.branch);
 if(!b)return {sql:'1=0',args:[],labelMap:null};
 const name=String(b.name||'').trim().toUpperCase();

 return {sql:'UPPER(TRIM(source_station))=? AND '+unlinked,args:[name],branchLabel:b.code+' · '+b.name};
}
function bookingReport(db,ctx,type){
 const isLocScoped=restricted(ctx.access);
 const w=scopedWhere(where(ctx,'c.booked_on','c.branch_id'),outgoingPredicate(ctx.access));
 let columns,chartLabel,chartValue='bilties',note='Booked during the selected dates. Status is the current shipment status, not historical as-of status.';
 if(type==='bookings'){
  const liveRows=rows(db,`SELECT c.booked_on day,${branchName} branch,COUNT(*) bilties,COALESCE(SUM(c.nag),0) nag,COALESCE(SUM(c.weight_grams),0) grams ${bookingFrom} WHERE ${w.sql} GROUP BY c.booked_on,b.id ORDER BY day,b.name`,w.args);
  columns=[dateCol,branchCol,count,nag,weight];chartLabel='day';
  if(isLocScoped)return {columns,rows:liveRows,chartLabel,chartValue,note};
  const map=new Map();
  const add=(day,branch,b,n,g)=>{const k=day+'|'+branch;const prev=map.get(k)||{day,branch,bilties:0,nag:0,grams:0};prev.bilties+=Number(b||0);prev.nag+=Number(n||0);prev.grams+=Number(g||0);map.set(k,prev);};
  for(const r of liveRows)add(r.day,r.branch,r.bilties,r.nag,r.grams);
  const bMap=new Map(db.prepare('SELECT code,name FROM branches').all().map(b=>[String(b.name).toUpperCase(),b.code+' · '+b.name]));
  const wf=workbookBranchFilter(db,ctx);
  try{
   const wbRows=rows(db,`SELECT booking_date day,UPPER(TRIM(source_station)) station,COUNT(*) bilties,COALESCE(SUM(nag),0) nag,COALESCE(SUM(weight_kg),0) weight_kg FROM workbook_bookings WHERE booking_date BETWEEN ? AND ? AND ${wf.sql} GROUP BY booking_date,UPPER(TRIM(source_station))`,[ctx.from,ctx.to,...wf.args]);
   for(const r of wbRows){const bLabel=wf.branchLabel||bMap.get(r.station)||r.station||'Unassigned';add(r.day,bLabel,r.bilties,r.nag,Math.round(Number(r.weight_kg||0)*1000));}
   if(wbRows.length)note+=' Includes seeded workbook bookings.';
  }catch{}
  return {columns,rows:[...map.values()].sort((a,b)=>a.day.localeCompare(b.day)||a.branch.localeCompare(b.branch)),chartLabel,chartValue,note};
 }
 if(type==='status'){
  const liveRows=rows(db,`SELECT ${branchName} branch,${phase} phase,COUNT(*) bilties,COALESCE(SUM(c.nag),0) nag,COALESCE(SUM(c.weight_grams),0) grams ${bookingFrom} WHERE ${w.sql} GROUP BY b.id,phase ORDER BY b.name,bilties DESC`,w.args);
  columns=[branchCol,col('phase','Current status'),count,nag,weight];chartLabel='phase';
  if(isLocScoped)return {columns,rows:liveRows,chartLabel,chartValue,note};
  const map=new Map();
  const add=(branch,ph,b,n,g)=>{const k=branch+'|'+ph;const prev=map.get(k)||{branch,phase:ph,bilties:0,nag:0,grams:0};prev.bilties+=Number(b||0);prev.nag+=Number(n||0);prev.grams+=Number(g||0);map.set(k,prev);};
  for(const r of liveRows)add(r.branch,r.phase,r.bilties,r.nag,r.grams);
  const bMap=new Map(db.prepare('SELECT code,name FROM branches').all().map(b=>[String(b.name).toUpperCase(),b.code+' · '+b.name]));
  const wf=workbookBranchFilter(db,ctx);
  try{
   const wbRows=rows(db,`SELECT UPPER(TRIM(source_station)) station,CASE WHEN delivery_status='Delivered' THEN 'Delivered' ELSE 'Pending delivery' END phase,COUNT(*) bilties,COALESCE(SUM(nag),0) nag,COALESCE(SUM(weight_kg),0) weight_kg FROM workbook_bookings WHERE booking_date BETWEEN ? AND ? AND ${wf.sql} GROUP BY UPPER(TRIM(source_station)),CASE WHEN delivery_status='Delivered' THEN 'Delivered' ELSE 'Pending delivery' END`,[ctx.from,ctx.to,...wf.args]);
   for(const r of wbRows){const bLabel=wf.branchLabel||bMap.get(r.station)||r.station||'Unassigned';add(bLabel,r.phase,r.bilties,r.nag,Math.round(Number(r.weight_kg||0)*1000));}
   if(wbRows.length)note+=' Includes seeded workbook bookings.';
  }catch{}
  return {columns,rows:[...map.values()].sort((a,b)=>a.branch.localeCompare(b.branch)||b.bilties-a.bilties),chartLabel,chartValue,note};
 }
 if(type==='payments'){
  columns=[branchCol,col('payment_mode','Payment mode'),count,nag,weight];chartLabel='payment_mode';
  if(ctx.owner){columns.push(col('pending','Unpriced bookings','number'),col('freight','Priced booking amount (₹)','money'));note+=' Monetary amounts are priced booking estimates excluding GST, not receipts or invoiced revenue. Unpriced CREDIT and COURIER excluded.';}
  else note+=' Financial amounts are restricted to Owner.';
  const amounts=ctx.owner?",SUM(CASE WHEN (d.payment_mode='CREDIT' AND d.credit_pricing_pending=1) OR d.payment_mode='COURIER' THEN 1 ELSE 0 END) pending,SUM(CASE WHEN d.credit_pricing_pending=1 OR d.payment_mode='COURIER' THEN 0 ELSE c.amount_paise END) freight":"";
  const liveRows=rows(db,`SELECT ${branchName} branch,COALESCE(d.payment_mode,'Legacy') payment_mode,COUNT(*) bilties,COALESCE(SUM(c.nag),0) nag,COALESCE(SUM(c.weight_grams),0) grams${amounts} ${bookingFrom} WHERE ${w.sql} GROUP BY b.id,COALESCE(d.payment_mode,'Legacy') ORDER BY b.name,bilties DESC`,w.args);
  if(isLocScoped)return {columns,rows:liveRows,chartLabel,chartValue,note};
  const map=new Map();
  const add=(branch,pm,b,n,g,pend=0,fr=0)=>{const k=branch+'|'+pm;const prev=map.get(k)||{branch,payment_mode:pm,bilties:0,nag:0,grams:0,...(ctx.owner?{pending:0,freight:0}:{})};prev.bilties+=Number(b||0);prev.nag+=Number(n||0);prev.grams+=Number(g||0);if(ctx.owner){prev.pending+=Number(pend||0);prev.freight+=Number(fr||0);}map.set(k,prev);};
  for(const r of liveRows)add(r.branch,r.payment_mode,r.bilties,r.nag,r.grams,r.pending,r.freight);
  const bMap=new Map(db.prepare('SELECT code,name FROM branches').all().map(b=>[String(b.name).toUpperCase(),b.code+' · '+b.name]));
  const wf=workbookBranchFilter(db,ctx);
  try{
   const wbAmt=ctx.owner?",SUM(CASE WHEN payment_type='COURIER' AND amount_paise=0 THEN 1 ELSE 0 END) pending,SUM(CASE WHEN payment_type='COURIER' THEN 0 ELSE amount_paise END) freight":"";
   const wbRows=rows(db,`SELECT UPPER(TRIM(source_station)) station,COALESCE(NULLIF(UPPER(TRIM(payment_type)),''),'Legacy') payment_mode,COUNT(*) bilties,COALESCE(SUM(nag),0) nag,COALESCE(SUM(weight_kg),0) weight_kg${wbAmt} FROM workbook_bookings WHERE booking_date BETWEEN ? AND ? AND ${wf.sql} GROUP BY UPPER(TRIM(source_station)),COALESCE(NULLIF(UPPER(TRIM(payment_type)),''),'Legacy')`,[ctx.from,ctx.to,...wf.args]);
   for(const r of wbRows){const bLabel=wf.branchLabel||bMap.get(r.station)||r.station||'Unassigned';add(bLabel,r.payment_mode,r.bilties,r.nag,Math.round(Number(r.weight_kg||0)*1000),r.pending,r.freight);}
   if(wbRows.length)note+=' Includes seeded workbook bookings.';
  }catch{}
  return {columns,rows:[...map.values()].sort((a,b)=>a.branch.localeCompare(b.branch)||b.bilties-a.bilties),chartLabel,chartValue,note};
 }
 const side=type==='consignees'?'consignee':'consignor';
 const wbCol=side==='consignee'?'to_party':'from_party';
 columns=[branchCol,col('party',side==='consignor'?'Consignor':'Consignee'),count,nag,weight];chartLabel='party';
 // Group live rows by party master identity; display current name within original booking branch.
 const liveRows=rows(db,`SELECT ${branchName} branch,COALESCE(p.code||' · '||p.name,'Legacy / unknown') party,COUNT(*) bilties,COALESCE(SUM(c.nag),0) nag,COALESCE(SUM(c.weight_grams),0) grams ${bookingFrom} LEFT JOIN parties p ON p.id=d.${side}_id WHERE ${w.sql} GROUP BY b.id,d.${side}_id,party ORDER BY b.name,bilties DESC,party`,w.args);
 if(isLocScoped)return {columns,rows:liveRows,chartLabel,chartValue,note:note+' Group by party ID, with current master name.'};
 const map=new Map();
 const add=(branch,party,b,n,g)=>{const k=branch+'|'+party;const prev=map.get(k)||{branch,party,bilties:0,nag:0,grams:0};prev.bilties+=Number(b||0);prev.nag+=Number(n||0);prev.grams+=Number(g||0);map.set(k,prev);};
 for(const r of liveRows)add(r.branch,r.party,r.bilties,r.nag,r.grams);
 const bMap=new Map(db.prepare('SELECT code,name FROM branches').all().map(b=>[String(b.name).toUpperCase(),b.code+' · '+b.name]));
 const partyLookup=new Map(db.prepare('SELECT name,code FROM parties').all().map(p=>[String(p.name||'').trim().replace(/\s+/g,' ').toUpperCase(),p.code+' · '+p.name]));
 const wf=workbookBranchFilter(db,ctx);
 try{
  const wbRows=rows(db,`SELECT UPPER(TRIM(source_station)) station,COALESCE(NULLIF(UPPER(TRIM(${wbCol})),''),'Unspecified') party_key,COUNT(*) bilties,COALESCE(SUM(nag),0) nag,COALESCE(SUM(weight_kg),0) weight_kg FROM workbook_bookings WHERE booking_date BETWEEN ? AND ? AND ${wf.sql} GROUP BY UPPER(TRIM(source_station)),COALESCE(NULLIF(UPPER(TRIM(${wbCol})),''),'Unspecified')`,[ctx.from,ctx.to,...wf.args]);
  for(const r of wbRows){
   const bLabel=wf.branchLabel||bMap.get(r.station)||r.station||'Unassigned';
   const pLabel=partyLookup.get(String(r.party_key||'').replace(/\s+/g,' ').toUpperCase())||r.party_key;
   add(bLabel,pLabel,r.bilties,r.nag,Math.round(Number(r.weight_kg||0)*1000));
  }
  if(wbRows.length)note+=' Includes seeded workbook bookings.';
 }catch{}
 return {columns,rows:[...map.values()].sort((a,b)=>a.branch.localeCompare(b.branch)||b.bilties-a.bilties||a.party.localeCompare(b.party)),chartLabel,chartValue,note:note+' Group by party ID, with current master name.'};
}
function deliveryReport(db,ctx,type){
 if(type==='deliveries'){
  const isLocScoped=restricted(ctx.access);
  const w=scopedWhere(where(ctx,localDay('l.delivered_at'),'l.branch_id'),locationPredicate(ctx.access,'i.destination')),detail=ctx.role!=='staff'&&!isLocScoped;
  const liveRows=rows(db,`SELECT ${localDay('l.delivered_at')} day,${branchName} branch,${detail?"l.actor_id||' · '||e.name employee,":''}COUNT(*) bilties,SUM(l.delivered_nag) nag,COUNT(*) pods FROM delivery_records l JOIN branches b ON b.id=l.branch_id JOIN employees e ON e.id=l.actor_id JOIN manifest_items i ON i.id=l.item_id WHERE ${w.sql} GROUP BY day,b.id${detail?',l.actor_id':''} ORDER BY day,b.name${detail?',employee':''}`,w.args);
  const columns=[dateCol,branchCol,...(detail?[col('employee','Delivered by')]:[]),count,nag,col('pods','PODs','number')];
  let note='Actual delivery date and receiving/delivery branch, not booking date. Each record has a POD.';
  if(isLocScoped)return {columns,rows:liveRows,chartLabel:'day',chartValue:'bilties',note};
  const bMap=new Map(db.prepare('SELECT code,name FROM branches').all().map(b=>[String(b.name).toUpperCase(),b.code+' · '+b.name]));
  const wf=workbookBranchFilter(db,ctx);
  const map=new Map();
  const add=(day,branch,emp,b,n,p)=>{const k=day+'|'+branch+'|'+(detail?emp:'');const prev=map.get(k)||{day,branch,...(detail?{employee:emp}:{}),bilties:0,nag:0,pods:0};prev.bilties+=Number(b||0);prev.nag+=Number(n||0);prev.pods+=Number(p||0);map.set(k,prev);};
  for(const r of liveRows)add(r.day,r.branch,r.employee||'',r.bilties,r.nag,r.pods);
  try{
   const dayExpr="COALESCE(NULLIF(delivery_date,''), NULLIF(substr(delivered_at,1,10),''), booking_date)";
   const empExpr="COALESCE(NULLIF(TRIM(receipt_recorded_by),''), NULLIF(TRIM(staff_name),''), 'Workbook')";
   const wbRows=rows(db,`SELECT ${dayExpr} day,UPPER(TRIM(source_station)) station,${detail?empExpr:'\'\''} employee,COUNT(*) bilties,COALESCE(SUM(nag),0) nag,SUM(CASE WHEN pod_recipient<>'' THEN 1 ELSE 0 END) pods FROM workbook_bookings WHERE delivery_status='Delivered' AND ${dayExpr} BETWEEN ? AND ? AND ${wf.sql} GROUP BY ${dayExpr},UPPER(TRIM(source_station))${detail?','+empExpr:''}`,[ctx.from,ctx.to,...wf.args]);
   for(const r of wbRows){const bLabel=wf.branchLabel||bMap.get(r.station)||r.station||'Unassigned';add(r.day,bLabel,r.employee||'Workbook',r.bilties,r.nag,r.pods);}
   if(wbRows.length)note+=' Includes delivered workbook bookings.';
  }catch{}
  return {columns,rows:[...map.values()].sort((a,b)=>a.day.localeCompare(b.day)||a.branch.localeCompare(b.branch)),chartLabel:'day',chartValue:'bilties',note};
 }
 const w=scopedWhere(where(ctx,localDay('i.inscan_at'),'m.destination_branch_id'),locationPredicate(ctx.access,'i.destination'));
 return {columns:[dateCol,branchCol,count,col('shortage','Original shortage NAG','number'),col('damage','Original damaged NAG','number'),col('open','Open cases','number'),col('resolved','Resolved cases','number')],rows:rows(db,`SELECT ${localDay('i.inscan_at')} day,${branchName} branch,COUNT(*) bilties,SUM(MAX(0,i.nag-r.received_nag)) shortage,SUM(r.damaged_nag) damage,SUM(r.resolved_at IS NULL) open,SUM(r.resolved_at IS NOT NULL) resolved FROM shipment_receipts r JOIN manifest_items i ON i.id=r.item_id JOIN manifests m ON m.id=i.manifest_id JOIN branches b ON b.id=m.destination_branch_id WHERE ${w.sql} AND (r.received_nag<i.nag OR r.damaged_nag>0) GROUP BY day,b.id ORDER BY day,b.name`,w.args),chartLabel:'day',chartValue:'bilties',note:'Original shortage/damage recorded on receipt date at destination; open/resolved state is current.'};
}
function vehicleReport(db,ctx){
 const w=where(ctx,businessDateSql('m.created_at'),'m.origin_branch_id'),loc=outgoingPredicate(ctx.access,'i.destination');
 const scoped=restricted(ctx.access);
 return {columns:[branchCol,col('vehicle','Vehicle'),col('manifests','Manifests','number'),col('dispatched','Dispatched / received','number'),col('received','Received','number'),col('cancelled','Cancelled','number'),count,nag,weight],rows:rows(db,`SELECT ${branchName} branch,m.vehicle_registration vehicle,COUNT(*) manifests,SUM(m.status IN('Dispatched','Received')) dispatched,SUM(m.status='Received') received,SUM(m.status='Cancelled') cancelled,SUM(CASE WHEN m.status<>'Cancelled' THEN COALESCE(v.bilties,0) ELSE 0 END) bilties,SUM(CASE WHEN m.status<>'Cancelled' THEN COALESCE(v.nag,0) ELSE 0 END) nag,SUM(CASE WHEN m.status<>'Cancelled' THEN COALESCE(v.grams,0) ELSE 0 END) grams FROM manifests m JOIN branches b ON b.id=m.origin_branch_id ${scoped?'JOIN':'LEFT JOIN'} (SELECT i.manifest_id,COUNT(*) bilties,SUM(i.nag) nag,SUM(i.weight_grams) grams FROM manifest_items i LEFT JOIN booking_details d ON d.consignment_id=i.consignment_id WHERE ${loc.sql} GROUP BY i.manifest_id) v ON v.manifest_id=m.id WHERE ${w.sql} GROUP BY b.id,m.vehicle_id,m.vehicle_registration ORDER BY b.name,manifests DESC,vehicle`,[...loc.args,...w.args]),chartLabel:'vehicle',chartValue:'manifests',note:'Manifest operational date (2 AM IST cutoff) and origin branch; statuses are current, cancelled loads excluded from packages/weight.'};
}
function employeeReport(db,ctx){
 const book=scopedWhere(where(ctx,'c.booked_on','c.branch_id'),outgoingPredicate(ctx.access)),scan=where(ctx,localDay('v.occurred_at'),'v.branch_id'),del=scopedWhere(where(ctx,localDay('l.delivered_at'),'l.branch_id'),locationPredicate(ctx.access,'i.destination'));
 const out=outgoingPredicate(ctx.access,'i.destination'),inc=locationPredicate(ctx.access,'i.destination'),self=ctx.role==='staff'||restricted(ctx.access);
 const scanScope=restricted(ctx.access)?` AND ((v.event='outscan' AND ${out.sql}) OR (v.event='inscan' AND ${inc.sql}))`:'';
 return {columns:[branchCol,col('employee','Employee'),col('bookings','Bookings','number'),col('outscan','Outscan','number'),col('inscan','Inscan','number'),col('deliveries','Deliveries','number'),col('total','Actions','number')],rows:rows(db,`WITH activity AS (SELECT c.branch_id,d.created_by actor,1 bookings,0 outscan,0 inscan,0 deliveries FROM booking_details d JOIN consignments c ON c.id=d.consignment_id WHERE ${book.sql}
 UNION ALL SELECT v.branch_id,v.actor_id,0,v.event='outscan',v.event='inscan',0 FROM manifest_events v LEFT JOIN manifest_items i ON i.id=v.item_id LEFT JOIN booking_details d ON d.consignment_id=i.consignment_id WHERE ${scan.sql} AND v.event IN('outscan','inscan')${scanScope}
 UNION ALL SELECT l.branch_id,l.actor_id,0,0,0,1 FROM delivery_records l JOIN manifest_items i ON i.id=l.item_id WHERE ${del.sql})
 SELECT ${branchName} branch,e.id||' · '||e.name employee,SUM(bookings) bookings,SUM(outscan) outscan,SUM(inscan) inscan,SUM(deliveries) deliveries,SUM(bookings+outscan+inscan+deliveries) total FROM activity a JOIN branches b ON b.id=a.branch_id JOIN employees e ON e.id=a.actor ${self?'WHERE a.actor=?':''} GROUP BY b.id,e.id ORDER BY b.name,total DESC,employee`,[...book.args,...scan.args,...(restricted(ctx.access)?[...out.args,...inc.args]:[]),...del.args,...(self?[ctx.actor]:[])]),chartLabel:'employee',chartValue:'total',note:'Booking uses the operational date (2 AM IST); scans and deliveries use actual IST dates. Attributed to branch at each action, not current assignment. Staff and selected-location managers see their own activity only.'};
}
function financeReport(db,ctx){
 const args=[ctx.from,ctx.to,...(ctx.branch===null?[]:[ctx.branch])];
 return {columns:[branchCol,col('income','Posted income (₹)','money'),col('expense','Posted expense (₹)','money'),col('profit','Posted profit / loss (₹)','money')],rows:rows(db,`SELECT ${branchName} branch,SUM(CASE WHEN l.type='income' THEN e.credit-e.debit ELSE 0 END) income,SUM(CASE WHEN l.type='expense' THEN e.debit-e.credit ELSE 0 END) expense,SUM(CASE WHEN l.type IN('income','expense') THEN e.credit-e.debit ELSE 0 END) profit FROM branches b LEFT JOIN account_vouchers v ON v.branch_id=b.id AND v.voucher_date BETWEEN ? AND ? LEFT JOIN account_entries e ON e.voucher_id=v.id LEFT JOIN account_ledgers l ON l.id=e.ledger_id ${ctx.branch===null?'':'WHERE b.id=?'} GROUP BY b.id ORDER BY b.name`,args),chartLabel:'branch',chartValue:'income',note:'Actual posted ledger entries (including reversals), not billed or booked estimates. Unposted salary/fuel excluded; not a statutory statement.'};
}
function outstandingReport(db,ctx){
 const args=[ctx.to,ctx.to,ctx.to,...(ctx.branch===null?[]:[ctx.branch])];
 return {columns:[branchCol,col('invoice','Invoice'),col('day','Invoice date'),col('party','Billing party'),col('billed','Invoice total (₹)','money'),col('paid','Allocated receipts (₹)','money'),col('outstanding','Outstanding (₹)','money')],rows:rows(db,`WITH balances AS (SELECT ${branchName} branch,f.invoice_no invoice,f.invoice_date day,COALESCE(json_extract(f.party_snapshot,'$.name'),p.name) party,f.total_paise billed,
 COALESCE((SELECT SUM(a.amount_paise) FROM invoice_allocations a JOIN account_vouchers v ON v.id=a.voucher_id WHERE a.invoice_id=f.id AND v.voucher_date<=? AND NOT EXISTS(SELECT 1 FROM account_vouchers r WHERE r.reversal_of=v.id AND r.voucher_date<=?)),0) paid
 FROM freight_invoices f JOIN branches b ON b.id=f.branch_id JOIN parties p ON p.id=f.party_id WHERE f.invoice_date<=?${ctx.branch===null?'':' AND f.branch_id=?'})
 SELECT *,billed-paid outstanding FROM balances WHERE billed>paid ORDER BY branch,day,invoice`,args),chartLabel:'party',chartValue:'outstanding',note:'Invoice-wise outstanding as at selected To date, including earlier invoices; From is not applied. Allocated receipts exclude reversals effective by that date.'};
}
function fuelReport(db,ctx){
 const w=where(ctx,'d.day','d.branch_id');
 return {columns:[branchCol,col('employee','Employee'),col('entries','Expense entries','number'),col('amount','Delivery fuel expense (₹)','money'),col('paid','Paid separately / salary (₹)','money'),col('pending','Pending reimbursement (₹)','money')],rows:rows(db,`SELECT COALESCE(${branchName},'Company-wide') branch,d.employee_id||' · '||e.name employee,COUNT(*) entries,SUM(d.amount) amount,SUM(CASE WHEN d.settlement='separate' OR p.paid_at IS NOT NULL THEN d.amount ELSE 0 END) paid,SUM(CASE WHEN d.settlement='salary' AND p.paid_at IS NULL THEN d.amount ELSE 0 END) pending FROM hr_delivery_fuel d JOIN employees e ON e.id=d.employee_id LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN hr_payroll p ON p.employee_id=d.employee_id AND p.month=substr(d.day,1,7) WHERE ${w.sql} GROUP BY d.branch_id,d.employee_id ORDER BY branch,amount DESC,employee`,w.args),chartLabel:'employee',chartValue:'amount',note:'Delivery staff fuel expense by recorded branch and expense date; settlement is current, not historical as-of. Not salary advance or automatically posted P&L.'};
}
function hrReport(db,ctx){
 // Pay period is a month; filters operate on the month end. Historical branch ID was not snapshotted in payroll.
 if(ctx.branch!==null)fail(400,'Salary report is company-wide; salary slips preserve their historical branch label, not branch ID. Select all branches.');
 return {columns:[col('month','Salary month'),branchCol,col('employee','Employee'),col('net','Net salary (₹)','money'),col('reimbursement','Delivery fuel reimbursement (₹)','money'),col('total','Total payment (₹)','money'),col('advance','Pending advance (₹)','money'),col('payment','Payment status')],rows:rows(db,`SELECT p.month,COALESCE(json_extract(p.snapshot,'$.branch'),'Historical') branch,p.employee_id||' · '||COALESCE(json_extract(p.snapshot,'$.name'),e.name) employee,p.net,COALESCE(json_extract(p.snapshot,'$.delivery_fuel_payable'),0) reimbursement,COALESCE(json_extract(p.snapshot,'$.total_payment'),p.net) total,json_extract(p.snapshot,'$.advance_balance.pending') advance,CASE WHEN p.paid_at IS NULL THEN 'Pending' ELSE 'Paid' END payment FROM hr_payroll p JOIN employees e ON e.id=p.employee_id WHERE date(p.month||'-01','+1 month','-1 day') BETWEEN ? AND ? ORDER BY p.month,branch,employee`,[ctx.from,ctx.to]),chartLabel:'month',chartValue:'total',note:'Company-wide finalized salary slips whose month-end falls within selected dates. Historical branch label retained. Not included in posted accounting P&L unless separately posted.'};
}
const choices=[['bookings','Daily booking'],['status','Shipment status'],['payments','PAID / TO-PAY / CREDIT'],['consignors','Consignor-wise NAG / weight'],['consignees','Consignee-wise NAG / weight'],['vehicles','Vehicle-wise manifest'],['deliveries','Delivery performance'],['exceptions','Shortage and damage'],['employees','Employee activity'],['finance','Posted branch P&L'],['outstanding','Invoice outstanding'],['salary','Salary payment register'],['delivery-fuel','Delivery staff fuel expense']];
export function reportsContext(db,a){
 if(a.must_change_password)fail(403,'Change your temporary password first.');
 const at=new Date();return {today:today(at),defaultDates:Object.fromEntries(choices.map(([type])=>[type,reportDefaultDates(type,at)])),branches:a.role==='owner'?db.prepare('SELECT id,code,name FROM branches ORDER BY name').all():db.prepare('SELECT id,code,name FROM branches WHERE id=?').all(a.branch_id),types:choices.filter(([id])=>a.role==='owner'||!['finance','outstanding','salary','delivery-fuel'].includes(id)).map(([id,label])=>({id,label}))};
}
export function report(db,a,url){
 if(a.must_change_password)fail(403,'Change your temporary password first.');
 const type=url.searchParams.get('type')||'bookings',title=choices.find(x=>x[0]===type)?.[1];if(!title)fail(400,'Invalid report type.');const ctx=ranges(a,url,type);
 if(['finance','outstanding','salary','delivery-fuel'].includes(type)&&!ctx.owner)fail(403,'Owner only financial report.');
 const b=ctx.branch===null?null:db.prepare('SELECT id,code,name FROM branches WHERE id=?').get(ctx.branch);if(ctx.branch!==null&&!b)fail(404,'Branch not found.');
 const data=['bookings','status','payments','consignors','consignees'].includes(type)?bookingReport(db,ctx,type):['deliveries','exceptions'].includes(type)?deliveryReport(db,ctx,type):type==='vehicles'?vehicleReport(db,ctx):type==='employees'?employeeReport(db,ctx):type==='finance'?financeReport(db,ctx):type==='outstanding'?outstandingReport(db,ctx):type==='delivery-fuel'?fuelReport(db,ctx):hrReport(db,ctx);
 const locationScoped=restricted(a);
 if(locationScoped){data.note+=' Selected locations and own outgoing bookings only; delivery/receipt reports use permitted destinations, not full branch totals.';data.columns=data.columns.map(c=>['bilties','nag','grams','manifests','pods','shortage','damage','open','resolved','count'].includes(c.key)?{...c,label:'Visible '+c.label}:c);}
 return {title,type,from:ctx.from,to:ctx.to,branch:b?b.code+' · '+b.name:'All branches',locationScoped,...data};
}
