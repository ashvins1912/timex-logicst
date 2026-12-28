// Read-only review of private historical staging: do not create operational bookings,
// cash receipts, invoices, parties, or employee records from unverified evidence.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {headersRequired,classify} from './migration-stage.js';
const text=(r,i)=>r.cells[i][0];
const number=(r,i)=>r.cells[i][1]?.numberValue;
const blank=(r,i)=>text(r,i)===''&&r.cells[i][1]===null;
const validDate=(r,i)=>Number.isFinite(number(r,i))&&number(r,i)>=1&&number(r,i)<100000&&Number.isInteger(number(r,i));
const validAmount=(r,i,positive=false)=>{
 const n=number(r,i),p=Math.round(n*100);
 return Number.isFinite(n)&&Number.isSafeInteger(p)&&p<100000000000&&p>=(positive?1:0)&&Math.abs(n*100-p)<1e-6;
};
const validWeight=(r,i)=>{
 const n=number(r,i),g=Math.round(n*1000);
 return Number.isFinite(n)&&Number.isSafeInteger(g)&&g>0&&g<=1000000000&&Math.abs(n*1000-g)<1e-6;
};
const cashModes=new Set(['CASH','UPI']);
const heldModes=new Set(['N/A','SHOP CREDIT','NEELESH HOLD','STAFF HOLD','SHOP HOLD','SHOP C/A']);
const inc=(obj,key)=>obj[key]=(obj[key]??0)+1;
const order=o=>Object.fromEntries(Object.entries(o).sort(([a],[b])=>a.localeCompare(b)));
export function assessHistoricalRows(rows){
 const base=classify(rows),counts={},typeCounts={},reviewRows=[],categoryCounts={};
 let financialReview=0,partyReview=0,locationReview=0,liabilityReview=0;
 for(const [i,r] of rows.entries()){
  const {flags:stageFlags,payment,delivery}=base[i];const flags=new Set(stageFlags),financial=new Set(),parties=new Set();
  inc(typeCounts,payment);
  if(!validDate(r,2))flags.add('BOOKING_DATE_REVIEW');
  if(!Number.isSafeInteger(number(r,10))||number(r,10)<1||number(r,10)>1000000)flags.add('NAG_REVIEW');
  if(!text(r,3).trim())parties.add('CONSIGNOR_MISSING');
  if(!text(r,6).trim())parties.add('CONSIGNEE_MISSING');
  // A party name is only evidence, not an approved ID. Never auto-create a party.
  if(payment==='COURIER'&&!validWeight(r,11))financial.add('COURIER_KG_REVIEW');
  if(['PAID','TO-PAY'].includes(payment)&&!validAmount(r,13,true))financial.add('BOOKING_AMOUNT_REVIEW');
  // Legacy PAID bookings with blank or noncash modes cannot create new CASH/UPI
  // receipts automatically. Existing staff and receipt dates must be reconciled.
  if(payment==='PAID'){
   if(!cashModes.has(text(r,16)))financial.add('PAID_MODE_REVIEW');
   if(!text(r,19).trim()||!text(r,20).trim())financial.add('BOOKING_ACTOR_REVIEW');
  }
  const amountPresent=!blank(r,26),mode=text(r,27);
  if(payment==='TO-PAY'){
   if(delivery==='Delivered'){
    if(!amountPresent||!validAmount(r,26))financial.add('DELIVERY_RECEIPT_AMOUNT_REVIEW');
    if(!cashModes.has(mode)&&!heldModes.has(mode))financial.add('DELIVERY_RECEIPT_MODE_REVIEW');
    if(cashModes.has(mode)&&(!validAmount(r,26,true)||!text(r,33).trim()||!validDate(r,25)))financial.add('DELIVERY_CASH_EVIDENCE_REVIEW');
    if(heldModes.has(mode)){financial.add('HELD_COLLECTION_RECONCILIATION');liabilityReview++;}
   }else if(amountPresent||mode)financial.add('PENDING_DELIVERY_COLLECTION_REVIEW');
  }else if(amountPresent||mode)financial.add('NON_TOPAY_COLLECTION_REVIEW');
  if(delivery==='Delivered'&&!validDate(r,25)&&blank(r,23))flags.add('DELIVERY_DATE_REVIEW');
  // Pending AppSheet rows may carry the default booking day in Delivery Date.
  // Retain it as source data but do not infer delivery solely from that default.
  if(delivery==='Pending'&&(!blank(r,23)||(!blank(r,25)&&number(r,25)!==number(r,2))))flags.add('PENDING_WITH_DELIVERY_DATE_REVIEW');
  if(payment==='CREDIT'||payment==='COURIER'){
   // Existing confirmed invoices must be reconciled outside the initial import.
   // No generated freight or invoice is assumed solely from an old booking.
   inc(categoryCounts,'BILLING_HISTORY_RECONCILIATION_REQUIRED');
  }
  if(financial.size)financialReview++;if(parties.size)partyReview++;
  if(flags.has('SOURCE_UNASSIGNED')||flags.has('DESTINATION_MISSING'))locationReview++;
  const all=[...new Set([...flags,...financial,...parties])].sort();for(const f of all)inc(counts,f);
  if(all.length)reviewRows.push({sourceRow:r.row,flags:all});
 }
 return {bookings:rows.length,paymentCounts:order(typeCounts),reviewRows:reviewRows.length,unflaggedRows:rows.length-reviewRows.length,
  financialReviewRows:financialReview,partyReviewRows:partyReview,locationReviewRows:locationReview,heldCollectionReviewRows:liabilityReview,
  flags:order(counts),additionalReconciliation:order(categoryCounts),readyForProduction:false,operationalWrites:0,
  // Local review only: no customer names, amounts, phone, IDs or bilties printed.
  details:reviewRows};
}
export function reviewTrial(path,snapshotHash){
 const file=resolve(path),stat=lstatSync(file),parent=lstatSync(dirname(file));
 if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o077)!==0||!parent.isDirectory()||parent.isSymbolicLink()||(parent.mode&0o077)!==0)throw Error('Private trial file required.');
 const db=new DatabaseSync(file,{readOnly:true});
 try{
  if(db.prepare('PRAGMA application_id').get().application_id!==0x54584d47)throw Error('Trial database only.');
  if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Trial integrity check failed.');
  const snapshots=db.prepare('SELECT hash,headers,booking_count FROM trial_snapshots').all();
  if(!snapshotHash&&snapshots.length!==1)throw Error('Specify one exact snapshot hash.');
  const snap=snapshotHash?snapshots.find(s=>s.hash===snapshotHash):snapshots[0];
  if(!snap||snap.headers!==JSON.stringify(headersRequired))throw Error('Snapshot or source schema unavailable.');
  const saved=db.prepare('SELECT source_row,raw_cells,row_hash FROM trial_booking_rows WHERE snapshot_hash=? ORDER BY source_row').all(snap.hash);
  if(saved.length!==snap.booking_count)throw Error('Snapshot row count mismatch.');
  const rows=saved.map(row=>{
   const cells=JSON.parse(row.raw_cells);
   if(!Array.isArray(cells)||cells.length!==headersRequired.length||createHash('sha256').update(JSON.stringify(cells)).digest('hex')!==row.row_hash)throw Error('Staged row checksum mismatch.');
   return {row:row.source_row,cells};
  });
  return {snapshotHash:snap.hash,...assessHistoricalRows(rows)};
 }finally{db.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const [path,hash,details]=process.argv.slice(2);
  if(!path||hash&&!/^[a-f0-9]{64}$/.test(hash)||details&&details!=='--details')throw Error('Usage: node migration-review.js PRIVATE_TRIAL.sqlite [snapshot hash] [--details]');
  const {details:rows,...summary}=reviewTrial(path,hash);
  console.log(JSON.stringify(details?{...summary,details:rows}:summary,null,2));
 }catch(e){console.error(e.message);process.exitCode=1;}
}
