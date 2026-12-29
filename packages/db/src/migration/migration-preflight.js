// Read-only preflight for a private, flattened AppSheet export.
// Never writes a booking, changes a bilty, or seeds production numbering.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {validateBiltyIdentifier} from '../../../shared/src/bilty-identifier.js';

const families=Object.freeze({'BLUE DART':'81','BLUE DART RTO':'82',DTDC:'83','DTDC RTO':'84'});
const validPayment=new Set(['PAID','TO-PAY','CREDIT','COURIER']);
const canon=/^\d{1,16}$/;
const validBilty=v=>typeof v==='string'&&canon.test(v)&&BigInt(v)>0n&&BigInt(v)<=BigInt(Number.MAX_SAFE_INTEGER);
const key=v=>BigInt(v).toString();
const upper=v=>typeof v==='string'?v.trim().toUpperCase():'';
const add=(m,k,v)=>{if(!m.has(k))m.set(k,[]);m.get(k).push(v);};
const sortRows=rows=>rows.map(x=>x.row);
const parseCourier=(name,bilty)=>{
 const family=families[upper(name)];
 if(!family||typeof bilty!=='string'||!/^\d{9}$/.test(bilty)||bilty.slice(0,2)!==family)return null;
 const lane=Number(bilty.slice(2,4)),serial=Number(bilty.slice(4));
 if(lane<1||lane>99||serial<1||serial>99999)return null;
 return {prefix:bilty.slice(0,4),lane,serial};
};
export function migrationPreflight(input){
 if(!input||!Array.isArray(input.bookings)||!Array.isArray(input.courierMapping))throw Error('Expected bookings and courierMapping arrays.');
 const b=input.bookings,m=input.courierMapping;
 const problems=[],warnings=[],ids=new Map(),exact=new Map(),numeric=new Map(),byId=new Map(),mappings=new Map(),prefixMax={},paymentCounts={},staged=[];
 let leadingZeroCount=0,invalidBilty=0,invalidDisplayText=0;
 const raise=(code,details)=>problems.push({code,...details});
 const warn=(code,details)=>warnings.push({code,...details});
 const reserve=(parsed)=>{if(parsed)prefixMax[parsed.prefix]=Math.max(prefixMax[parsed.prefix]??0,parsed.serial);};
 for(const [i,row] of b.entries()){
  if(!row||typeof row!=='object'||Array.isArray(row)){raise('INVALID_BOOKING_ROW',{row:i+2});continue;}
  const ref={row:Number.isSafeInteger(row.row)&&row.row>=2?row.row:i+2,id:typeof row.id==='string'?row.id:'',bilty:typeof row.bilty==='string'?row.bilty:''};
  if(typeof row.id!=='string'||!row.id||row.id.trim()!==row.id)raise('INVALID_BOOKING_ID',{row:ref.row});
  else{add(ids,row.id,ref);if(!byId.has(row.id))byId.set(row.id,row);}
  const numericValid=validBilty(row.bilty);
  if(!numericValid){raise('INVALID_BILTY_TEXT',{row:ref.row});invalidBilty++;}
  let displayValid=false;
  try{if(typeof row.bilty==='string'){validateBiltyIdentifier(row.bilty);displayValid=true;}}catch{}
  if(!displayValid){raise('INVALID_DISPLAY_IDENTIFIER',{row:ref.row});invalidDisplayText++;}
  else{
   add(exact,row.bilty,ref);
   if(numericValid){add(numeric,key(row.bilty),ref);if(/^0\d/.test(row.bilty))leadingZeroCount++;}
   staged.push({sourceBookingId:ref.id,biltyDisplay:row.bilty,legacyNumericKey:numericValid?key(row.bilty):null,sourceRow:ref.row});
  }
  if(!validPayment.has(row.type))raise('INVALID_PAYMENT_TYPE',{row:ref.row});
  else paymentCounts[row.type]=(paymentCounts[row.type]??0)+1;
  if(!upper(row.source)||!upper(row.dest))raise('MISSING_ROUTE',{row:ref.row});
  const family=upper(row.from);
  if(Object.hasOwn(families,family)){
   const p=parseCourier(family,row.bilty);
   if(!p)warn('LEGACY_COURIER_NUMBER_REVIEW',{row:ref.row,bilty:ref.bilty});
   else reserve(p);
  }else if(validBilty(row.bilty)&&/^8[1-4]\d{7}$/.test(row.bilty)){
   raise('RESERVED_SERIES_NON_COURIER',{row:ref.row,bilty:ref.bilty});
  }
 }
 for(const [id,rows] of ids)if(rows.length>1)raise('DUPLICATE_BOOKING_ID',{id,rows:sortRows(rows)});
 for(const [bilty,rows] of exact)if(rows.length>1)raise('DUPLICATE_BILTY_TEXT',{bilty,rows:sortRows(rows)});
 for(const [numericKey,rows] of numeric)if(new Set(rows.map(r=>r.bilty)).size>1)raise('LOSSY_NUMERIC_COLLISION',{numericKey,rows:sortRows(rows),displayValues:[...new Set(rows.map(r=>r.bilty))]});
 for(const [i,row] of m.entries()){
  if(!row||typeof row!=='object'||typeof row.id!=='string'||!row.id||!validBilty(row.bilty)){
   raise('INVALID_COURIER_MAPPING',{row:i+2});continue;
  }
  const parsed=parseCourier(row.family,row.bilty);
  if(!parsed){raise('INVALID_COURIER_MAPPING_SERIES',{row:i+2,bilty:row.bilty});continue;}
  reserve(parsed);add(mappings,row.id,{row:i+2,bilty:row.bilty,family:upper(row.family)});
 }
 for(const [id,rows] of mappings){
  const book=byId.get(id);
  if(!book){warn('MAPPING_WITHOUT_LIVE_BOOKING',{rows:sortRows(rows)});continue;}
  if(!rows.some(row=>row.bilty===book.bilty&&row.family===upper(book.from)))raise('COURIER_MAPPING_MISMATCH',{id,rows:sortRows(rows)});
  if(new Set(rows.map(row=>row.bilty)).size>1)warn('MAPPING_MULTIPLE_ISSUED_NUMBERS',{id,rows:sortRows(rows)});
 }
 if(leadingZeroCount)raise('DISPLAY_TEXT_MIGRATION_REQUIRED',{count:leadingZeroCount});
 // Warnings do not erase source numbers; require review before cutover, including stale mappings.
 const textBlockers=problems.filter(p=>!['INVALID_BILTY_TEXT','LOSSY_NUMERIC_COLLISION','DISPLAY_TEXT_MIGRATION_REQUIRED'].includes(p.code));
 return {recordCount:b.length,mappingCount:m.length,leadingZeroCount,invalidBilty,invalidDisplayText,paymentCounts,sequenceLowerBounds:prefixMax,
  blockers:problems,textBlockers,warnings,readyForNumericImport:problems.length===0&&warnings.length===0,readyForTextImport:textBlockers.length===0&&warnings.length===0,staged};
}
export function summarizeMigration(result){
 const countBy=list=>Object.fromEntries([...new Set(list.map(x=>x.code))].map(code=>[code,list.filter(x=>x.code===code).length]));
 return {recordCount:result.recordCount,mappingCount:result.mappingCount,leadingZeroCount:result.leadingZeroCount,invalidBilty:result.invalidBilty,invalidDisplayText:result.invalidDisplayText,paymentCounts:result.paymentCounts,
  sequenceLowerBounds:result.sequenceLowerBounds,blockers:countBy(result.blockers),textBlockers:countBy(result.textBlockers),warnings:countBy(result.warnings),readyForNumericImport:result.readyForNumericImport,readyForTextImport:result.readyForTextImport};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  if(!process.argv[2]||process.argv.slice(3).some(x=>x!=='--details'))throw Error('Usage: node migration-preflight.js PRIVATE_EXPORT.json [--details]');
  const result=migrationPreflight(JSON.parse(readFileSync(process.argv[2],'utf8')));
  const summary=summarizeMigration(result);
  // Only local stdout; no customer names, address, phone or financial values.
  console.log(JSON.stringify(process.argv.includes('--details')?{...summary,blockerDetails:result.blockers,warningDetails:result.warnings}:summary,null,2));
  process.exitCode=result.readyForTextImport?0:2;
 }catch(error){console.error(error.message);process.exitCode=1;}
}
