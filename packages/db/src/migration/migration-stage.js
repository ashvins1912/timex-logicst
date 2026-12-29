// Private trial-only snapshot staging. Never opens the operational database or
// allocates live bilty numbers. All raw values and displayed identifiers survive.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {closeSync,openSync,lstatSync,readFileSync,chmodSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {validateBiltyIdentifier} from '../../../shared/src/bilty-identifier.js';
const MAGIC=0x54584d47;
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const headersRequired=['Booking ID','Bilty No','Booking Date','From Party','From Party Phone','From Party Address','To Party','To Party Phone','To Party Address','Destination','Nag','Weight Kg','Payment Type','Amount','Item Type','Size','Payment Status','Staff Name','Driver Name','Booked By Email','Booked By','Last Edited By Email','Delivery Status','Delivered At','Manifest Sequence','Delivery Date','Actual Received Amount','Amount Received','Source Station','Booking Saved At','E-Way Bill','E-Way Bill Number','Invoice Value','Receipt Recorded By','Receipt Recorded Date','Other Item','POD Recipient Name','POD Photo'];
const mappingRequired=['Booking ID','Booking Date','Courier Party','New Bilty No','Booked By'];
const counts=values=>{const out=Object.create(null);for(const v of values)out[v]=(out[v]??0)+1;return Object.fromEntries(Object.entries(out).sort(([a],[b])=>a.localeCompare(b)));};
const text=(row,i)=>row.cells[i][0];
const rawCell=value=>value===null||typeof value==='object'&&!Array.isArray(value);
function validateRows(rows,headers){
 if(!Array.isArray(rows))throw Error('Snapshot rows must be an array.');
 const seen=new Set();
 for(const r of rows){
  if(!r||!Number.isSafeInteger(r.row)||r.row<2||seen.has(r.row)||!Array.isArray(r.cells)||r.cells.length!==headers.length)throw Error('Invalid or repeated source row.');
  seen.add(r.row);
  for(const c of r.cells)if(!Array.isArray(c)||c.length!==3||typeof c[0]!=='string'||!rawCell(c[1])||!rawCell(c[2]))throw Error('Invalid source cell shape.');
 }
}
function validate(snapshot){
 if(!snapshot||JSON.stringify(snapshot.headers)!==JSON.stringify(headersRequired)||JSON.stringify(snapshot.mapping?.headers)!==JSON.stringify(mappingRequired))throw Error('Source schema changed; stop and reconcile.');
 if(typeof snapshot.capturedAt!=='string'||!Number.isFinite(Date.parse(snapshot.capturedAt)))throw Error('Invalid snapshot time.');
 validateRows(snapshot.rows,snapshot.headers);validateRows(snapshot.mapping.rows,snapshot.mapping.headers);
}
export function classify(rows){
 const ids=counts(rows.map(r=>text(r,0))),bills=counts(rows.map(r=>text(r,1)));
 return rows.map(r=>{
  const id=text(r,0),bilty=text(r,1),source=text(r,28),dest=text(r,9),payment=text(r,12),delivery=text(r,22),flags=[];
  if(!id||id!==id.trim())flags.push('MISSING_OR_INVALID_ID');
  else if(ids[id]>1)flags.push('DUPLICATE_BOOKING_ID');
  try{validateBiltyIdentifier(bilty);}catch{flags.push('INVALID_DISPLAY_BILTY');}
  if(bilty&&bills[bilty]>1)flags.push('DUPLICATE_EXACT_BILTY');
  // Keep source blanks as NULL in the staging branch column and unchanged in raw cells.
  if(!source.trim())flags.push('SOURCE_UNASSIGNED');
  if(!dest.trim())flags.push('DESTINATION_MISSING');
  if(!['COURIER','CREDIT','PAID','TO-PAY'].includes(payment))flags.push('INVALID_PAYMENT_TYPE');
  if(!['Pending','Delivered'].includes(delivery))flags.push('DELIVERY_STATUS_REVIEW');
  return {row:r.row,id,bilty,source:source.trim()?source:null,payment,delivery,flags,raw:r.cells,hash:digest(r.cells)};
 });
}
function summary(rows,mappings){
 const flags=counts(rows.flatMap(r=>r.flags));
 const exactGroups=Object.values(counts(rows.filter(r=>r.bilty).map(r=>r.bilty))).filter(n=>n>1).length;
 return {bookings:rows.length,mappings,sourceUnassigned:flags.SOURCE_UNASSIGNED??0,leadingZero:rows.filter(r=>/^0\d/.test(r.bilty)).length,duplicateExactGroups:exactGroups,duplicateExactRows:flags.DUPLICATE_EXACT_BILTY??0,paymentCounts:counts(rows.map(r=>r.payment||'(blank)')),deliveryCounts:counts(rows.map(r=>r.delivery||'(blank)')),flags,heldForReview:rows.filter(r=>r.flags.length).length,unflaggedForLaterReconciliation:rows.filter(r=>r.flags.length===0).length};
}
export function openTrial(path){
 const absolute=resolve(path),dir=lstatSync(dirname(absolute));
 if(!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o077)!==0)throw Error('Trial database requires a private directory (0700).');
 let created=false;
 try{const fd=openSync(absolute,'wx',0o600);closeSync(fd);created=true;}catch(e){if(e.code!=='EEXIST')throw e;}
 const stat=lstatSync(absolute);
 if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o077)!==0)throw Error('Refusing non-private trial database.');
 if(!created){
  const read=new DatabaseSync(absolute,{readOnly:true});
  try{if(read.prepare('PRAGMA application_id').get().application_id!==MAGIC||!read.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='trial_snapshots'").get()||read.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('employees','consignments','booking_details')").get())throw Error('Refusing to open a non-trial or operational database.');}finally{read.close();}
 }
 const db=new DatabaseSync(absolute);
 if(created){
  db.exec(`PRAGMA application_id=${MAGIC}; PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE;
   CREATE TABLE trial_snapshots(hash TEXT PRIMARY KEY,captured_at TEXT NOT NULL,headers TEXT NOT NULL,mapping_headers TEXT NOT NULL,booking_count INTEGER NOT NULL,mapping_count INTEGER NOT NULL);
   CREATE TABLE trial_booking_rows(snapshot_hash TEXT NOT NULL REFERENCES trial_snapshots(hash),source_row INTEGER NOT NULL,source_booking_id TEXT NOT NULL,bilty_display TEXT NOT NULL,source_station TEXT,payment_type TEXT NOT NULL,delivery_status TEXT NOT NULL,flags TEXT NOT NULL,raw_cells TEXT NOT NULL,row_hash TEXT NOT NULL,PRIMARY KEY(snapshot_hash,source_row));
   CREATE TABLE trial_mapping_rows(snapshot_hash TEXT NOT NULL REFERENCES trial_snapshots(hash),source_row INTEGER NOT NULL,raw_cells TEXT NOT NULL,row_hash TEXT NOT NULL,PRIMARY KEY(snapshot_hash,source_row));
   CREATE INDEX trial_bilty_lookup ON trial_booking_rows(snapshot_hash,bilty_display);
   CREATE INDEX trial_id_lookup ON trial_booking_rows(snapshot_hash,source_booking_id);`);
 }else db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE;');
 chmodSync(absolute,0o600);return db;
}
export function runTrial(db,snapshot){
 validate(snapshot);
 if(db.prepare('PRAGMA application_id').get().application_id!==MAGIC)throw Error('Trial database required.');
 const hash=digest(snapshot),rows=classify(snapshot.rows),expected=summary(rows,snapshot.mapping.rows.length);
 db.exec('BEGIN IMMEDIATE');
 try{
  const existing=db.prepare('SELECT 1 FROM trial_snapshots WHERE hash=?').get(hash);
  if(!existing){
   db.prepare('INSERT INTO trial_snapshots VALUES(?,?,?,?,?,?)').run(hash,snapshot.capturedAt,JSON.stringify(snapshot.headers),JSON.stringify(snapshot.mapping.headers),rows.length,snapshot.mapping.rows.length);
   const insert=db.prepare('INSERT INTO trial_booking_rows VALUES(?,?,?,?,?,?,?,?,?,?)');
   for(const r of rows)insert.run(hash,r.row,r.id,r.bilty,r.source,r.payment,r.delivery,JSON.stringify(r.flags),JSON.stringify(r.raw),r.hash);
   const insertMap=db.prepare('INSERT INTO trial_mapping_rows VALUES(?,?,?,?)');
   for(const r of snapshot.mapping.rows)insertMap.run(hash,r.row,JSON.stringify(r.cells),digest(r.cells));
  }
  const saved=db.prepare('SELECT source_row,source_booking_id,bilty_display,source_station,payment_type,delivery_status,flags,raw_cells,row_hash FROM trial_booking_rows WHERE snapshot_hash=? ORDER BY source_row').all(hash);
  const expectedByRow=new Map(rows.map(r=>[r.row,r]));
  if(saved.length!==rows.length)throw Error('Booking row count mismatch.');
  for(const r of saved){
   const source=expectedByRow.get(r.source_row);
   if(!source||r.row_hash!==source.hash||digest(JSON.parse(r.raw_cells))!==source.hash||r.bilty_display!==source.bilty||r.source_booking_id!==source.id||r.source_station!==source.source||r.payment_type!==source.payment||r.delivery_status!==source.delivery||r.flags!==JSON.stringify(source.flags))throw Error('Booking snapshot readback mismatch.');
  }
  const savedMaps=db.prepare('SELECT source_row,raw_cells,row_hash FROM trial_mapping_rows WHERE snapshot_hash=?').all(hash);
  const mapsByRow=new Map(snapshot.mapping.rows.map(r=>[r.row,digest(r.cells)]));
  if(savedMaps.length!==snapshot.mapping.rows.length||savedMaps.some(r=>mapsByRow.get(r.source_row)!==r.row_hash||digest(JSON.parse(r.raw_cells))!==r.row_hash))throw Error('Courier mapping snapshot readback mismatch.');
  const verify=summary(saved.map(r=>({bilty:r.bilty_display,payment:r.payment_type,delivery:r.delivery_status,flags:JSON.parse(r.flags)})),savedMaps.length);
  if(JSON.stringify(verify)!==JSON.stringify(expected))throw Error('Summary mismatch.');
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Trial foreign keys invalid.');
  db.exec('COMMIT');
  const integrity=db.prepare('PRAGMA integrity_check').get().integrity_check;if(integrity!=='ok')throw Error('Trial integrity check failed.');
  return {...verify,snapshotHash:hash,replayed:!!existing,rawCellsVerified:rows.length*headersRequired.length+savedMaps.length*mappingRequired.length,integrity,operationalWrites:0};
 }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
}
export {headersRequired,mappingRequired};
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let db;
 try{
  if(process.argv.length!==4)throw Error('Usage: node migration-stage.js PRIVATE_SNAPSHOT.json PRIVATE_TRIAL.sqlite');
  const snapshot=JSON.parse(readFileSync(process.argv[2],'utf8'));validate(snapshot);
  db=openTrial(process.argv[3]);console.log(JSON.stringify(runTrial(db,snapshot),null,2));
 }catch(e){console.error(e.message);process.exitCode=1;}finally{db?.close();}
}
