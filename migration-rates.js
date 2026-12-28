// Trial tariff snapshots are deliberately isolated from operational billing.
// Source is company-wide; no branch/party ID is inferred during import.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {closeSync,openSync,lstatSync,readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const MAGIC=0x54585254;
const headers=['Party Type','Party Name','Location','Rate per Unit'];
const minimumHeaders=['Party Type','Party Name','Location','Minimum Freight (₹)'];
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const norm=x=>typeof x==='string'?x.trim().replace(/\s+/g,' ').toUpperCase(): '';
const key=v=>JSON.stringify(v.slice(0,3).map(norm));
function paise(value,minimum=false){
 if(typeof value!=='number'||!Number.isFinite(value)||value<(minimum?0:0.01))return null;
 const scaled=value*100,rounded=Math.round(scaled);
 return Number.isSafeInteger(rounded)&&Math.abs(scaled-rounded)<1e-7?rounded:null;
}
function validateTable(table,h){
 if(JSON.stringify(table?.headers)!==JSON.stringify(h)||!Array.isArray(table.rows))throw Error('Tariff source schema changed.');
 const seen=new Set();
 for(const r of table.rows){
  if(!Number.isSafeInteger(r?.row)||r.row<2||seen.has(r.row)||!Array.isArray(r.values)||r.values.length!==4||r.values.some(v=>v!==null&&!['string','number','boolean'].includes(typeof v)))throw Error('Invalid tariff source row.');
  seen.add(r.row);
 }
}
function classify(snapshot){
 if(!snapshot||typeof snapshot.capturedAt!=='string'||!Number.isFinite(Date.parse(snapshot.capturedAt)))throw Error('Invalid capture date.');
 validateTable(snapshot.rates,headers);validateTable(snapshot.minimums,minimumHeaders);
 const groups=rows=>{const map=new Map();for(const row of rows){const k=key(row.values);if(!map.has(k))map.set(k,[]);map.get(k).push(row);}return map;};
 const rr=groups(snapshot.rates.rows),mm=groups(snapshot.minimums.rows);
 const rates=snapshot.rates.rows.map(r=>{
  const [type,party,location]=r.values.slice(0,3).map(norm),k=key(r.values),flags=[];
  if(!['CREDIT','COURIER'].includes(type)||!party||!location)flags.push('INVALID_KEY');
  if(rr.get(k).length!==1)flags.push('DUPLICATE_RATE');
  const rate=paise(r.values[3]);
  if(rate===null)flags.push('RATE_PENDING');
  const matched=mm.get(k)??[];
  let minimum=null;
  if(type==='COURIER'){
   if(matched.length!==1)flags.push(matched.length?'DUPLICATE_MINIMUM':'MINIMUM_PENDING');
   else if((minimum=paise(matched[0].values[3],true))===null)flags.push('MINIMUM_PENDING');
  }else if(matched.length)flags.push('UNEXPECTED_MINIMUM');
  return {row:r.row,type,party,location,rate,minimum,basis:type==='CREDIT'?'NAG':type==='COURIER'?'WEIGHT':null,flags,raw:r.values};
 });
 const minimums=snapshot.minimums.rows.map(r=>{
  const k=key(r.values),flags=[];
  if(norm(r.values[0])!=='COURIER'||!norm(r.values[1])||!norm(r.values[2]))flags.push('INVALID_MINIMUM_KEY');
  if(mm.get(k).length!==1)flags.push('DUPLICATE_MINIMUM');
  if(paise(r.values[3],true)===null)flags.push('MINIMUM_PENDING');
  if(!rr.get(k)?.length)flags.push('ORPHAN_MINIMUM');
  return {row:r.row,raw:r.values,flags};
 });
 return {rates,minimums};
}
export function openTrialRates(path){
 const absolute=resolve(path),dir=lstatSync(dirname(absolute));
 if(!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o077))throw Error('Private trial directory required (0700).');
 let created=false;try{closeSync(openSync(absolute,'wx',0o600));created=true;}catch(e){if(e.code!=='EEXIST')throw e;}
 const stat=lstatSync(absolute);
 if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o077))throw Error('Private trial file required (0600).');
 if(!created){const check=new DatabaseSync(absolute,{readOnly:true});try{assertTrial(check);}finally{check.close();}}
 const db=new DatabaseSync(absolute);
 if(created)db.exec(`PRAGMA application_id=${MAGIC}; PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON;
 CREATE TABLE trial_rate_snapshots(hash TEXT PRIMARY KEY,captured_at TEXT NOT NULL,raw_snapshot TEXT NOT NULL);
 CREATE TABLE trial_rate_rows(snapshot_hash TEXT NOT NULL REFERENCES trial_rate_snapshots(hash),source_row INTEGER NOT NULL,party_type TEXT NOT NULL,party_name TEXT NOT NULL,location TEXT NOT NULL,rate_paise INTEGER,minimum_paise INTEGER,basis TEXT,flags_json TEXT NOT NULL,raw_json TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 0 CHECK(active=0),branch_id INTEGER CHECK(branch_id IS NULL),PRIMARY KEY(snapshot_hash,source_row));
 CREATE TABLE trial_minimum_rows(snapshot_hash TEXT NOT NULL REFERENCES trial_rate_snapshots(hash),source_row INTEGER NOT NULL,flags_json TEXT NOT NULL,raw_json TEXT NOT NULL,PRIMARY KEY(snapshot_hash,source_row));`);
 else db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE;');
 return db;
}
function assertTrial(db){
 if(db.prepare('PRAGMA application_id').get().application_id!==MAGIC||!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='trial_rate_snapshots'").get()||db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('employees','booking_details','consignments','credit_rates','courier_rates')").get())throw Error('Refusing non-trial or operational database.');
}
export function stageRates(db,snapshot){
 assertTrial(db);
 const {rates,minimums}=classify(snapshot),digest=hash(snapshot),raw=JSON.stringify(snapshot);
 db.exec('BEGIN IMMEDIATE');
 try{
 const existing=db.prepare('SELECT raw_snapshot FROM trial_rate_snapshots WHERE hash=?').get(digest);
 if(!existing){
  db.prepare('INSERT INTO trial_rate_snapshots VALUES(?,?,?)').run(digest,snapshot.capturedAt,raw);
  const ins=db.prepare('INSERT INTO trial_rate_rows(snapshot_hash,source_row,party_type,party_name,location,rate_paise,minimum_paise,basis,flags_json,raw_json) VALUES(?,?,?,?,?,?,?,?,?,?)');
  for(const r of rates)ins.run(digest,r.row,r.type,r.party,r.location,r.rate,r.minimum,r.basis,JSON.stringify(r.flags),JSON.stringify(r.raw));
  const min=db.prepare('INSERT INTO trial_minimum_rows VALUES(?,?,?,?)');
  for(const r of minimums)min.run(digest,r.row,JSON.stringify(r.flags),JSON.stringify(r.raw));
 }
 const ss=db.prepare('SELECT raw_snapshot FROM trial_rate_snapshots WHERE hash=?').get(digest);
 if(ss.raw_snapshot!==raw||hash(JSON.parse(ss.raw_snapshot))!==digest)throw Error('Snapshot mismatch.');
 const rows=db.prepare('SELECT * FROM trial_rate_rows WHERE snapshot_hash=?').all(digest),mins=db.prepare('SELECT * FROM trial_minimum_rows WHERE snapshot_hash=?').all(digest);
 const got=new Map(rows.map(r=>[r.source_row,r])),gotMin=new Map(mins.map(r=>[r.source_row,r]));
 if(rows.length!==rates.length||mins.length!==minimums.length||rates.some(r=>{const a=got.get(r.row);return !a||a.party_type!==r.type||a.party_name!==r.party||a.location!==r.location||a.rate_paise!==r.rate||a.minimum_paise!==r.minimum||a.basis!==r.basis||a.active!==0||a.branch_id!==null||a.raw_json!==JSON.stringify(r.raw)||a.flags_json!==JSON.stringify(r.flags);})||minimums.some(r=>{const a=gotMin.get(r.row);return !a||a.raw_json!==JSON.stringify(r.raw)||a.flags_json!==JSON.stringify(r.flags);}))throw Error('Trial rate readback mismatch.');
 if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Trial foreign keys invalid.');
 db.exec('COMMIT');
 if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Trial database integrity failed.');
 return {snapshotHash:digest,rates:rates.length,credit:rates.filter(r=>r.type==='CREDIT').length,courier:rates.filter(r=>r.type==='COURIER').length,minimums:minimums.length,heldRates:rates.filter(r=>r.flags.length).length,heldMinimums:minimums.filter(r=>r.flags.length).length,verifiedRawCells:(rates.length+minimums.length)*4,activeRates:0,branchAssignments:0,operationalWrites:0,replayed:!!existing};
 }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
}
// Separate draft-only calculation. Missing or ambiguous rate never becomes zero.
// Each courier consignment has its own minimum; no invoice is issued.
export function trialQuote(db,snapshotHash,type,party,location,quantity){
 assertTrial(db);
 const rows=db.prepare('SELECT * FROM trial_rate_rows WHERE snapshot_hash=? AND party_type=? AND party_name=? AND location=?').all(snapshotHash,norm(type),norm(party),norm(location));
 if(rows.length!==1||JSON.parse(rows[0].flags_json).length)throw Error('Rate pending review.');
 const r=rows[0];
 if(typeof quantity!=='number'||!Number.isFinite(quantity)||quantity<=0||(r.basis==='NAG'&&!Number.isSafeInteger(quantity)))throw Error('Invalid trial quantity.');
 const freight=Math.round(quantity*r.rate_paise);
 if(!Number.isSafeInteger(freight))throw Error('Invalid trial amount.');
 return {status:'TRIAL',basis:r.basis,amountPaise:Math.max(freight,r.minimum_paise??0)};
}
export {headers,minimumHeaders};
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let db;
 try{
  if(process.argv.length!==4)throw Error('Usage: node migration-rates.js PRIVATE_SNAPSHOT.json PRIVATE_TRIAL.sqlite');
  const snapshot=JSON.parse(readFileSync(process.argv[2],'utf8'));classify(snapshot);
  db=openTrialRates(process.argv[3]);console.log(JSON.stringify(stageRates(db,snapshot),null,2));
 }catch(e){console.error(e.message);process.exitCode=1;}finally{db?.close();}
}
