import {requireBilty} from '../../../../packages/shared/src/bilty-identifier.js';
import {securityAudit} from './security.js';
import {createHash} from 'node:crypto';
const error=(status,message)=>Object.assign(new Error(message),{status});
const deny=()=>{throw error(403,'Accounting permission denied.');};
const now=()=>new Date().toISOString();
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const tx=(db,fn)=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}};
const txt=(v,label,max,required=true)=>{if(typeof v!=='string'||v.trim().length>max||(required&&!v.trim())||/[\x00-\x1f\x7f]/.test(v))throw error(400,'Invalid '+label+'.');return v.trim();};
const int=(v,label,min=1,max=Number.MAX_SAFE_INTEGER)=>{if(!Number.isSafeInteger(v)||v<min||v>max)throw error(400,'Invalid '+label+'.');return v;};
const decimal=(v,label,max=100000000000)=>{if(typeof v!=='string'||!/^\d{1,10}(\.\d{1,2})?$/.test(v))throw error(400,'Invalid '+label+'.');const [a,b='']=v.split('.');return int(Number(a)*100+Number(b.padEnd(2,'0')),label,0,max);};
const date=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v||v<'2000-01-01'||v>today())throw error(400,'Invalid accounting date.');return v;};
const uuid=v=>{if(typeof v!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v))throw error(400,'Invalid request reference.');return v;};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const allBillingBranches=a=>a.role==='owner'||(a.role==='accountant'&&a.accountant_all_branches===1);
const branchScope=(db,a,id,write=false)=>{int(id,'branch');if(!allBillingBranches(a)&&a.branch_id!==id)deny();const b=db.prepare('SELECT * FROM branches WHERE id=?').get(id);if(!b)throw error(404,'Branch not found.');if(write&&!b.active)throw error(409,'Branch inactive.');return b;};
const chart=[
 ['CASH','Cash in hand','asset','cash'],['BANK','Bank account','asset','bank'],['FREIGHT','Freight income','income','income'],['ROUND-OFF','Invoice rounding adjustment','income','income'],
 ['CGST','Output CGST','liability','tax'],['SGST','Output SGST','liability','tax'],['UTGST','Output UTGST','liability','tax'],['IGST','Output IGST','liability','tax'],
 ['FUEL','Fuel expense','expense','general'],['VEHICLE','Vehicle operating expense','expense','general'],['SALARY','Salary expense','expense','general'],['RENT','Rent expense','expense','general'],['OTHER','Other expense','expense','general'],
 ['CAPITAL','Capital / opening equity','equity','general']];
function ensureChart(db,branch){
 for(const [code,name,type,subtype] of chart)db.prepare('INSERT OR IGNORE INTO account_ledgers(branch_id,code,name,type,subtype) VALUES(?,?,?,?,?)').run(branch,code,name,type,subtype);
 db.prepare("INSERT OR IGNORE INTO account_ledgers(branch_id,code,name,type,subtype,party_id) SELECT branch_id,'PARTY-'||id,name,'asset','party',id FROM parties WHERE branch_id=?").run(branch);
}
function ledger(db,branch,id){const r=db.prepare('SELECT * FROM account_ledgers WHERE branch_id=? AND id=?').get(branch,int(id,'ledger'));if(!r)throw error(400,'Ledger is not in this branch.');return r;}
const system=(db,branch,code)=>db.prepare('SELECT * FROM account_ledgers WHERE branch_id=? AND code=?').get(branch,code);
const liquid=l=>['cash','bank'].includes(l.subtype);
const reservedVendorCode=code=>code==='VENDOR-DELIVERY'||code==='VENDOR-HOLD-CLEARING'||code.startsWith('VENDOR-PAYABLE-');
const posted=(db,id)=>({voucher:db.prepare('SELECT * FROM account_vouchers WHERE id=?').get(id),entries:db.prepare('SELECT e.*,l.code,l.name,l.type FROM account_entries e JOIN account_ledgers l ON l.id=e.ledger_id WHERE e.voucher_id=? ORDER BY e.id').all(id)});
function replay(db,a,branch,requestId,requestHash){
 const old=db.prepare('SELECT * FROM account_vouchers WHERE request_id=?').get(requestId);
 if(!old)return null;
 if(old.branch_id!==branch||old.created_by!==a.id||old.request_hash!==requestHash)throw error(409,'Request reference already used; refresh.');
 return {...posted(db,old.id),replayed:true};
}
function post(db,a,branch,kind,day,narration,entries,requestId,requestHash,reversal=null){
 if(db.prepare('SELECT 1 FROM account_period_locks WHERE branch_id=? AND closed_through>=?').get(branch,day))throw error(409,'Accounting period closed. Post an approved correction in an open period.');
 if(entries.length<2||entries.length>40)throw error(400,'Enter 2–40 voucher lines.');
 const dr=entries.reduce((s,e)=>s+BigInt(e.debit),0n),cr=entries.reduce((s,e)=>s+BigInt(e.credit),0n);
 if(dr!==cr||dr<=0n||dr>1000000000000n)throw error(400,'Debit and credit must balance.');
 const id=db.prepare('INSERT INTO account_vouchers(branch_id,kind,voucher_date,narration,created_by,created_at,request_id,request_hash,reversal_of) VALUES(?,?,?,?,?,?,?,?,?)').run(branch,kind,day,narration,a.id,now(),requestId,requestHash,reversal).lastInsertRowid;
 for(const e of entries)db.prepare('INSERT INTO account_entries(voucher_id,ledger_id,debit,credit) VALUES(?,?,?,?)').run(id,e.ledgerId,e.debit,e.credit);
 return id;
}
const line=(ledgerId,debit=0,credit=0)=>({ledgerId,debit,credit});
// Internal-only vendor posting helper. No public endpoint accepts arbitrary lines here.
// Called inside the same transaction that records the unique immutable vendor link.
export function postLinkedVendorVoucher(db,a,{branch,kind,day,narration,entries,requestId,requestHash}){
 if(a.role!=='owner'||!db.isTransaction)throw error(403,'Owner vendor transaction required.');
 branchScope(db,a,branch,true);date(day);uuid(requestId);txt(narration,'narration',500);
 if(!['payment','journal'].includes(kind)||!Array.isArray(entries)||entries.length<2)throw error(400,'Invalid linked vendor voucher.');
 ensureChart(db,branch);const seen=new Set();
 const lines=entries.map(e=>{
  if(typeof e.code!=='string'||seen.has(e.code)||(e.debit>0)===(e.credit>0)||!Number.isSafeInteger(e.debit)||!Number.isSafeInteger(e.credit)||e.debit<0||e.credit<0)throw error(400,'Invalid linked vendor voucher line.');
  seen.add(e.code);const l=system(db,branch,e.code);
  if(!l||l.type!==e.type||l.subtype!==e.subtype||(!reservedVendorCode(l.code)&&!(kind==='payment'&&liquid(l)&&l.type==='asset')))throw error(409,'Vendor ledger mapping invalid.');
  return line(l.id,e.debit,e.credit);
 });
 const existing=replay(db,a,branch,requestId,requestHash);if(existing)throw error(409,'Voucher request ID already used; inspect the vendor link.');
 return Number(post(db,a,branch,kind,day,narration,lines,requestId,requestHash));
}
function openBalance(db,invoiceId,asOf=today()){
 const invoice=db.prepare('SELECT * FROM freight_invoices WHERE id=? AND invoice_date<=?').get(invoiceId,asOf);
 if(!invoice)throw error(404,'Invoice not found.');
 const paid=db.prepare(`SELECT COALESCE(SUM(a.amount_paise),0) paid FROM invoice_allocations a JOIN account_vouchers v ON v.id=a.voucher_id
  WHERE a.invoice_id=? AND v.voucher_date<=? AND NOT EXISTS(SELECT 1 FROM account_vouchers r WHERE r.reversal_of=v.id AND r.voucher_date<=?)`).get(invoiceId,asOf,asOf).paid;
 return {...invoice,paid_paise:paid,outstanding_paise:invoice.total_paise-paid};
}
function voucher(db,a,data){
 const branch=int(data.branchId,'branch'),kind=data.kind,day=date(data.date),note=txt(data.narration,'narration',500),request=uuid(data.requestId);
 branchScope(db,a,branch,true);
 if(!['receipt','payment','contra','journal'].includes(kind))throw error(400,'Select voucher type.');
 const fingerprint=hash(data);return tx(db,()=>{
  const old=replay(db,a,branch,request,fingerprint);if(old)return old;ensureChart(db,branch);
  if(!Array.isArray(data.lines)||data.lines.length<2||data.lines.length>40)throw error(400,'Enter voucher lines.');
  const seen=new Set();
  const lines=data.lines.map(e=>{const l=ledger(db,branch,e.ledgerId),dr=decimal(e.debit??'0','debit'),cr=decimal(e.credit??'0','credit');if(reservedVendorCode(l.code))throw error(409,'Vendor control accounts are posted only through Vendor Payment.');if((dr>0)===(cr>0)||seen.has(l.id))throw error(400,'Each ledger must appear once, on one side only.');seen.add(l.id);return {...line(l.id,dr,cr),ledger:l};});
  const debits=lines.filter(e=>e.debit),credits=lines.filter(e=>e.credit);
  if(kind==='receipt'&&(!debits.every(e=>liquid(e.ledger))||credits.some(e=>liquid(e.ledger))))throw error(400,'Receipt debits Cash/Bank and credits other ledgers.');
  if(kind==='payment'&&(!credits.every(e=>liquid(e.ledger))||debits.some(e=>liquid(e.ledger))))throw error(400,'Payment credits Cash/Bank and debits other ledgers.');
  if(kind==='contra'&&!lines.every(e=>liquid(e.ledger)))throw error(400,'Contra requires Cash/Bank ledgers only.');
  if(kind==='journal'&&lines.some(e=>liquid(e.ledger)))throw error(400,'Use receipt, payment or contra for Cash/Bank.');
  let allocation=null;
  if(data.invoiceId!=null){
   if(kind!=='receipt')throw error(400,'Invoice allocation is allowed only on receipt vouchers.');
   const invoice=openBalance(db,int(data.invoiceId,'invoice'));if(invoice.branch_id!==branch)deny();
   if(day<invoice.invoice_date||credits.length!==1||credits[0].ledger.party_id!==invoice.party_id||credits[0].credit>invoice.outstanding_paise)throw error(409,'Receipt must credit the invoice party, on/after invoice date and not exceed outstanding.');
   allocation={invoiceId:invoice.id,amount:credits[0].credit};
  }
  const id=post(db,a,branch,kind,day,note,lines,request,fingerprint);
  if(allocation)db.prepare('INSERT INTO invoice_allocations VALUES(?,?,?)').run(id,allocation.invoiceId,allocation.amount);
  return posted(db,id);
 });
}
function reverse(db,a,id,data){
 if(a.role!=='owner')deny();const day=date(data.date),note=txt(data.narration,'reason',500),request=uuid(data.requestId),fingerprint=hash({...data,id});
 return tx(db,()=>{const original=db.prepare('SELECT * FROM account_vouchers WHERE id=?').get(id);if(!original)throw error(404,'Voucher not found.');
  branchScope(db,a,original.branch_id,true);const old=replay(db,a,original.branch_id,request,fingerprint);if(old)return old;
  if(db.prepare('SELECT 1 FROM vendor_ledger_posts WHERE voucher_id=? UNION ALL SELECT 1 FROM vendor_payment_ledger_posts WHERE voucher_id=?').get(id,id))throw error(409,'Vendor-linked voucher is locked; use a reviewed vendor correction workflow.');
  if(['invoice','reversal'].includes(original.kind)||day<original.voucher_date||db.prepare('SELECT id FROM account_vouchers WHERE reversal_of=?').get(id))throw error(409,'Voucher cannot be reversed. Invoice correction requires a separate statutory workflow.');
  const lines=db.prepare('SELECT ledger_id,credit,debit FROM account_entries WHERE voucher_id=?').all(id).map(e=>line(e.ledger_id,e.credit,e.debit));
  return posted(db,post(db,a,original.branch_id,'reversal',day,note,lines,request,fingerprint,id));
 });
}
const gstin=(s,required=true)=>{const v=txt(s??'','GSTIN',15,required).toUpperCase();if(v&&!/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(v))throw error(400,'Invalid GSTIN format.');return v;};
const stateCode=s=>{if(typeof s!=='string'||!/^\d{2}$/.test(s)||Number(s)<1||Number(s)>38)throw error(400,'Enter valid two-digit state code.');return s;};
function profile(db,a,data){
 if(a.role!=='owner')deny();const branch=int(data.branchId,'branch');branchScope(db,a,branch,true);
 const supplier=txt(data.supplier,'supplier legal name',120),address=txt(data.address,'registered address',250),gst=gstin(data.gstin),state=stateCode(data.stateCode),sac=txt(data.serviceCode,'SAC',8),mode=data.taxMode,rate=decimal(data.rate,'tax rate',10000),local=data.localTax;
 if(!/^\d{4,8}$/.test(sac)||gst.slice(0,2)!==state||!['FCM','RCM','EXEMPT'].includes(mode)||!['SGST','UTGST'].includes(local)||(mode==='EXEMPT'?rate!==0:rate<=0)||data.confirm!==true)throw error(400,'Verify GST profile, tax treatment, state and rate with your accountant.');
 return tx(db,()=>{
  const old=db.prepare('SELECT * FROM gst_profiles WHERE branch_id=?').get(branch);
  const bankName=txt(data.bankName??old?.bank_name??'','bank name',100,false),accountName=txt(data.bankAccountName??old?.bank_account_name??'','account holder',120,false),accountNo=txt(data.bankAccountNo??old?.bank_account_no??'','account number',34,false),ifsc=txt(data.bankIfsc??old?.bank_ifsc??'','IFSC',11,false).toUpperCase();
  if([bankName,accountName,accountNo,ifsc].some(Boolean)&&(!bankName||!accountName||!/^\d{6,34}$/.test(accountNo)||!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)))throw error(400,'Complete valid verified bank name, account holder, account number and IFSC together.');
  if(data.roundInvoice!==undefined&&typeof data.roundInvoice!=='boolean')throw error(400,'Choose invoice rounding explicitly.');
  const rounding=Number(data.roundInvoice??Boolean(old?.round_invoice));
  db.prepare(`INSERT INTO gst_profiles(branch_id,supplier,address,gstin,state_code,service_code,tax_mode,rate_bps,local_tax,updated_by,updated_at,bank_name,bank_account_name,bank_account_no,bank_ifsc,round_invoice) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(branch_id) DO UPDATE SET supplier=excluded.supplier,address=excluded.address,gstin=excluded.gstin,state_code=excluded.state_code,service_code=excluded.service_code,tax_mode=excluded.tax_mode,rate_bps=excluded.rate_bps,local_tax=excluded.local_tax,updated_by=excluded.updated_by,updated_at=excluded.updated_at,bank_name=excluded.bank_name,bank_account_name=excluded.bank_account_name,bank_account_no=excluded.bank_account_no,bank_ifsc=excluded.bank_ifsc,round_invoice=excluded.round_invoice`).run(branch,supplier,address,gst,state,sac,mode,rate,local,a.id,now(),bankName,accountName,accountNo,ifsc,rounding);
  db.prepare('INSERT INTO master_audit(actor_id,action,entity,target_id,occurred_at) VALUES(?,?,?,?,?)').run(a.id,'updated','gst_profile',String(branch),now());
  return {profile:db.prepare('SELECT * FROM gst_profiles WHERE branch_id=?').get(branch)};
 });
}
function invoiceDetail(db,a,id){
 const inv=openBalance(db,id);branchScope(db,a,inv.branch_id);
 return {invoice:inv,items:db.prepare('SELECT snapshot,amount_paise FROM freight_invoice_items WHERE invoice_id=? ORDER BY consignment_id').all(id).map(x=>({...JSON.parse(x.snapshot),amount_paise:x.amount_paise}))};
}
export function taxAmounts(base,rate,mode,interstate,local){
 const tax=Number((BigInt(base)*BigInt(rate)+5000n)/10000n);
 const amounts={cgst:0,sgst:0,utgst:0,igst:0};
 if(mode==='FCM'){
  if(interstate)amounts.igst=tax;
  else{amounts.cgst=Math.floor(tax/2);amounts[local==='UTGST'?'utgst':'sgst']=tax-amounts.cgst;}
 }
 return {...amounts,total:base+Object.values(amounts).reduce((a,b)=>a+b,0)};
}
const courierLocation=r=>['BLUE DART RTO','DTDC RTO'].includes(r.courier_family)?r.origin:r.destination;
const locationKey=v=>v.trim().toUpperCase();
function courierQuote(db,r,partyId){
 if(r.consignor_id!==partyId)return null;
 const location=courierLocation(r),rate=db.prepare('SELECT * FROM courier_rates WHERE branch_id=? AND party_id=? AND location_key=? AND active=1').get(r.branch_id,partyId,locationKey(location));
 if(!rate||r.weight_grams<=0)return null;
 const raw=(BigInt(r.weight_grams)*BigInt(rate.rate_paise)+500n)/1000n;
 const amount=Number(raw>BigInt(rate.minimum_paise)?raw:BigInt(rate.minimum_paise));
 if(!Number.isSafeInteger(amount)||amount<=0||amount>100000000000)return null;
 const snapshot={id:rate.id,revision:rate.revision,location,rate_paise:rate.rate_paise,minimum_paise:rate.minimum_paise,weight_grams:r.weight_grams,amount_paise:amount};
 return {...snapshot,token:hash({id:r.id,partyId,bookingRevision:r.revision,...snapshot})};
}
function courierRate(db,a,data){
 const branch=int(data.branchId,'branch'),party=int(data.partyId,'party'),location=txt(data.location,'location',120),rate=decimal(data.rate,'rate'),minimum=decimal(data.minimum,'minimum');
 branchScope(db,a,branch,true);
 if(rate<=0||typeof data.active!=='boolean'||!db.prepare('SELECT 1 FROM parties WHERE id=? AND branch_id=?').get(party,branch))throw error(400,'Select a billing party and enter an approved positive rate and minimum (zero if none).');
 return tx(db,()=>{
  const key=locationKey(location),old=db.prepare('SELECT * FROM courier_rates WHERE branch_id=? AND party_id=? AND location_key=?').get(branch,party,key);
  if((old?.revision??0)!==data.expectedRevision)throw error(409,'Courier rate changed; reload.');
  db.prepare(`INSERT INTO courier_rates(branch_id,party_id,location_key,location,rate_paise,minimum_paise,active,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(branch_id,party_id,location_key) DO UPDATE SET location=excluded.location,rate_paise=excluded.rate_paise,minimum_paise=excluded.minimum_paise,active=excluded.active,revision=revision+1,updated_by=excluded.updated_by,updated_at=excluded.updated_at`).run(branch,party,key,location,rate,minimum,Number(data.active),a.id,now());
  return {rate:db.prepare('SELECT * FROM courier_rates WHERE branch_id=? AND party_id=? AND location_key=?').get(branch,party,key)};
 });
}
function createInvoice(db,a,data){
 const branch=int(data.branchId,'branch'),partyId=int(data.partyId,'party'),request=uuid(data.requestId),place=stateCode(data.placeOfSupply),address=txt(data.deliveryAddress,'delivery address',250),terms=txt(data.terms??'','terms',300,false);
 branchScope(db,a,branch,true);if(data.confirm!==true)throw error(400,'Confirm billing party, GST treatment and invoice contents.');
 if(!Array.isArray(data.biltyNos)||data.biltyNos.length<1||data.biltyNos.length>500||new Set(data.biltyNos).size!==data.biltyNos.length)throw error(400,'Select 1–500 distinct bilties.');
 const fingerprint=hash(data);
 return tx(db,()=>{
  const replayed=replay(db,a,branch,request,fingerprint);if(replayed){const inv=db.prepare('SELECT id FROM freight_invoices WHERE voucher_id=?').get(replayed.voucher.id);return {...invoiceDetail(db,a,inv.id),replayed:true};}
  ensureChart(db,branch);
  const config=db.prepare('SELECT * FROM gst_profiles WHERE branch_id=?').get(branch);if(!config)throw error(409,'Owner must configure GST profile first.');
  if(data.profileVersion!==config.updated_at)throw error(409,'GST profile changed. Reload and confirm the updated tax details.');
  const party=db.prepare('SELECT * FROM parties WHERE id=? AND branch_id=?').get(partyId,branch);if(!party)throw error(400,'Invalid billing party.');
  const pgst=gstin(party.gstin,false);if(!party.address)throw error(400,'Complete party address before invoicing.');
  if(config.tax_mode==='RCM'&&!pgst)throw error(400,'RCM invoice requires liable party GSTIN; review with accountant.');
  const day=today(),items=data.biltyNos.map(no=>{
   const r=db.prepare(`SELECT c.*,d.consignor_id,d.consignee_id,d.credit_party_id,d.credit_pricing_pending,d.consignor_snapshot,d.consignee_snapshot,d.goods,d.payment_mode,d.courier_family,d.revision,d.rate_mode,d.rate_paise,d.other_paise,
    COALESCE(m.vehicle_registration,NULLIF(d.vehicle_registration,''),'') vehicle_registration,b.name origin
    FROM consignments c JOIN booking_details d ON d.consignment_id=c.id JOIN branches b ON b.id=c.branch_id
    LEFT JOIN manifest_items i ON i.consignment_id=c.id AND i.released=0 LEFT JOIN manifests m ON m.id=i.manifest_id
    WHERE c.id=? AND c.branch_id=?`).get(requireBilty(db,no).id,branch);
   if(!r||![r.consignor_id,r.consignee_id].includes(partyId)||(r.payment_mode==='CREDIT'&&r.credit_party_id!=null&&r.credit_party_id!==partyId)||r.credit_pricing_pending||(r.payment_mode!=='COURIER'&&r.amount_paise<=0)||db.prepare('SELECT 1 FROM freight_invoice_items WHERE consignment_id=?').get(r.id)||db.prepare("SELECT 1 FROM booking_edits WHERE consignment_id=? AND status='pending'").get(r.id))throw error(409,'Bilty unavailable, already billed, pending edit, or not linked to billing party.');
   if(!r.vehicle_registration)throw error(409,'Assign vehicle before creating freight invoice.');
   const quote=r.payment_mode==='COURIER'?courierQuote(db,r,partyId):null;
   if(r.payment_mode==='COURIER'&&(!quote||data.courierQuotes?.[String(no)]!==quote.token))throw error(409,'Courier rate or weight pending/changed. Reload billing preview and confirm the approved rate.');
   return {id:r.id,bilty_no:r.bilty_no,nag:r.nag,weight_grams:r.weight_grams,origin:r.origin,destination:r.destination,goods:r.goods,vehicle:r.vehicle_registration,consignor:JSON.parse(r.consignor_snapshot).name,consignee:JSON.parse(r.consignee_snapshot).name,payment_mode:r.payment_mode,booked_on:r.booked_on,rate_mode:r.rate_mode,rate_paise:r.rate_paise,other_paise:r.other_paise,amount_paise:quote?.amount_paise??r.amount_paise,...(quote?{courier_rate_snapshot:quote}:{})};
  });
  if(new Set(items.map(r=>r.id)).size!==items.length)throw error(400,'Select distinct bilties.');
  if(items.some(r=>r.payment_mode==='COURIER')&&items.some(r=>r.payment_mode!=='COURIER'))throw error(400,'Create courier invoices separately from other booking modes.');
  const base=items.reduce((s,r)=>s+r.amount_paise,0);if(base>100000000000)throw error(400,'Invoice total exceeds supported limit.');
  const tax=taxAmounts(base,config.rate_bps,config.tax_mode,place!==config.state_code,config.local_tax);
  const yr=Number(day.slice(0,4))-(Number(day.slice(5,7))<4?1:0),fy=String(yr),seq=db.prepare('INSERT INTO invoice_sequences VALUES(?,1) ON CONFLICT(fy) DO UPDATE SET last_number=last_number+1 RETURNING last_number').get(fy).last_number;
  const number='TX'+String(yr).slice(-2)+'-'+String(seq).padStart(6,'0');if(number.length>16)throw error(409,'Invoice series exhausted.');
  const total=config.round_invoice?Math.floor((tax.total+50)/100)*100:tax.total,roundoff=total-tax.total;
  if(total<=0)throw error(400,'Rounded invoice total must be positive. Disable whole-rupee rounding or review freight.');
  const partyLedger=db.prepare('SELECT id FROM account_ledgers WHERE party_id=?').get(partyId);
  const entries=[line(partyLedger.id,total),line(system(db,branch,'FREIGHT').id,0,base)];
  for(const key of ['cgst','sgst','utgst','igst'])if(tax[key])entries.push(line(system(db,branch,key.toUpperCase()).id,0,tax[key]));
  if(roundoff){const l=system(db,branch,'ROUND-OFF');if(l?.type!=='income'||l.subtype!=='income')throw error(409,'Round-off ledger must be the designated income adjustment ledger.');entries.push(roundoff>0?line(l.id,0,roundoff):line(l.id,-roundoff,0));}
  const voucherId=post(db,a,branch,'invoice',day,'Freight invoice '+number,entries,request,fingerprint);
  const id=db.prepare('INSERT INTO freight_invoices(invoice_no,voucher_id,branch_id,party_id,invoice_date,supplier_snapshot,party_snapshot,place_of_supply,delivery_address,tax_mode,rate_bps,base_paise,cgst,sgst,utgst,igst,total_paise,liability_gstin,terms,roundoff_paise) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(number,voucherId,branch,partyId,day,JSON.stringify(config),JSON.stringify({name:party.name,address:party.address,city:party.city,gstin:pgst}),place,address,config.tax_mode,config.rate_bps,base,tax.cgst,tax.sgst,tax.utgst,tax.igst,total,config.tax_mode==='RCM'?pgst:config.gstin,terms,roundoff).lastInsertRowid;
  for(const item of items)db.prepare('INSERT INTO freight_invoice_items VALUES(?,?,?,?)').run(id,item.id,JSON.stringify(item),item.amount_paise);
  return invoiceDetail(db,a,id);
 });
}
function report(db,a,branch,from,to,type,ledgerId){
 branchScope(db,a,branch);const f=date(from),t=date(to);if(f>t)throw error(400,'Invalid date range.');
 const rows=db.prepare(`SELECT l.*,COALESCE(SUM(CASE WHEN v.voucher_date<? THEN e.debit-e.credit ELSE 0 END),0) opening,
   COALESCE(SUM(CASE WHEN v.voucher_date>=? THEN e.debit ELSE 0 END),0) debit,
   COALESCE(SUM(CASE WHEN v.voucher_date>=? THEN e.credit ELSE 0 END),0) credit
   FROM account_ledgers l LEFT JOIN account_entries e ON e.ledger_id=l.id
   LEFT JOIN account_vouchers v ON v.id=e.voucher_id AND v.voucher_date<=?
   WHERE l.branch_id=? GROUP BY l.id ORDER BY l.code`).all(f,f,f,t,branch).map(r=>({...r,balance:r.opening+r.debit-r.credit}));
 if(type==='ledger'||type==='cash'||type==='bank'){
  const l=ledger(db,branch,int(ledgerId,'ledger'));if(type!=='ledger'&&l.subtype!==type)throw error(400,'Select correct book ledger.');
  const items=db.prepare(`SELECT v.id,v.kind,v.voucher_date,v.narration,v.created_by,e.debit,e.credit FROM account_entries e JOIN account_vouchers v ON v.id=e.voucher_id WHERE e.ledger_id=? AND v.voucher_date BETWEEN ? AND ? ORDER BY v.voucher_date,v.id`).all(l.id,f,t);let running=rows.find(r=>r.id===l.id).opening;
  return {rows:items.map(e=>({...e,balance:running+=e.debit-e.credit})),ledger:rows.find(r=>r.id===l.id)};
 }
 if(type==='trial')return {rows};
 if(type==='pnl'){const income=rows.filter(r=>r.type==='income').reduce((s,r)=>s+r.credit-r.debit,0),expense=rows.filter(r=>r.type==='expense').reduce((s,r)=>s+r.debit-r.credit,0);return {rows:rows.filter(r=>['income','expense'].includes(r.type)),income,expense,profit:income-expense};}
 if(type==='balance'){const assets=rows.filter(r=>r.type==='asset').reduce((s,r)=>s+Math.max(r.balance,0),0),liability=rows.filter(r=>r.type==='liability'||r.type==='asset').reduce((s,r)=>s+Math.max(-r.balance,0),0)-rows.filter(r=>r.type==='liability').reduce((s,r)=>s+Math.max(r.balance,0),0),equity=-rows.filter(r=>['equity','income','expense'].includes(r.type)).reduce((s,r)=>s+r.balance,0);return {rows,assets,liability,equity};}
 if(['outstanding','gst'].includes(type)){const invoices=db.prepare('SELECT id FROM freight_invoices WHERE branch_id=? AND invoice_date<=?'+(type==='gst'?' AND invoice_date>=?':'')+' ORDER BY id DESC').all(...(type==='gst'?[branch,t,f]:[branch,t])).map(x=>openBalance(db,x.id,t));return {rows:type==='outstanding'?invoices.filter(x=>x.outstanding_paise>0):invoices};}
 if(type==='vouchers')return {rows:db.prepare('SELECT v.*,COALESCE(SUM(e.debit),0) total FROM account_vouchers v JOIN account_entries e ON e.voucher_id=v.id WHERE v.branch_id=? AND v.voucher_date BETWEEN ? AND ? GROUP BY v.id ORDER BY v.id DESC').all(branch,f,t)};
 throw error(400,'Select report.');
}
function accountingControls(db,a,path,method,data,url){
 if(a.role!=='owner')deny();
 const branch=method==='GET'?int(Number(url.searchParams.get('branch')),'branch'):int(data.branchId,'branch');
 branchScope(db,a,branch,method==='POST');
 if(path==='/api/accounts/period-lock'){
  if(method==='GET')return {lock:db.prepare('SELECT * FROM account_period_locks WHERE branch_id=?').get(branch)||null};
  if(method==='POST'){
   const through=date(data.closedThrough),reason=txt(data.reason,'close reason',250);
   if(data.confirm!==true)throw error(400,'Confirm that closing the period is permanent.');
   return tx(db,()=>{
    const previous=db.prepare('SELECT * FROM account_period_locks WHERE branch_id=?').get(branch);
    if(previous&&previous.closed_through>=through)throw error(409,'Closing date must move forward.');
    if(db.prepare(`SELECT v.id FROM account_vouchers v LEFT JOIN account_entries e ON e.voucher_id=v.id
     WHERE v.branch_id=? AND v.voucher_date<=? GROUP BY v.id HAVING COALESCE(SUM(e.debit),0)<>COALESCE(SUM(e.credit),0) OR COALESCE(SUM(e.debit),0)<=0`).get(branch,through))throw error(409,'Unbalanced or empty vouchers must be reviewed before close.');
    db.prepare('INSERT INTO account_period_locks(branch_id,closed_through,changed_by,changed_at,reason) VALUES(?,?,?,?,?) ON CONFLICT(branch_id) DO UPDATE SET closed_through=excluded.closed_through,changed_by=excluded.changed_by,changed_at=excluded.changed_at,reason=excluded.reason').run(branch,through,a.id,now(),reason);
    securityAudit(db,a.id,'account_period_closed',branch+':'+through);
    return {lock:db.prepare('SELECT * FROM account_period_locks WHERE branch_id=?').get(branch)};
   });
  }
 }
 if(path==='/api/accounts/bank-reconciliation'){
  if(method==='GET'){
   const from=date(url.searchParams.get('from')),to=date(url.searchParams.get('to'));if(from>to)throw error(400,'Invalid date range.');
   const rows=db.prepare(`SELECT e.id entry_id,v.id voucher_id,v.voucher_date,l.code,l.name,e.debit,e.credit,
      r.statement_date,r.statement_ref,r.matched_at FROM account_entries e JOIN account_vouchers v ON v.id=e.voucher_id
      JOIN account_ledgers l ON l.id=e.ledger_id LEFT JOIN account_bank_reconciliations r ON r.entry_id=e.id
      WHERE v.branch_id=? AND l.subtype='bank' AND v.voucher_date BETWEEN ? AND ? ORDER BY v.voucher_date,e.id LIMIT 501`).all(branch,from,to);
   if(rows.length>500)throw error(400,'Narrow the reconciliation period to 500 bank entries or fewer.');
   return {rows};
  }
  if(method==='POST'){
   const entryId=int(data.entryId,'bank entry'),day=date(data.statementDate),reference=txt(data.statementRef,'statement reference',120),amount=decimal(data.amount,'statement amount');
   if(!amount||!['inflow','outflow'].includes(data.direction)||data.confirm!==true)throw error(400,'Enter and confirm the matching bank statement amount and direction.');
   const signed=data.direction==='inflow'?amount:-amount;
   return tx(db,()=>{
    const entry=db.prepare("SELECT e.*,v.branch_id FROM account_entries e JOIN account_vouchers v ON v.id=e.voucher_id JOIN account_ledgers l ON l.id=e.ledger_id WHERE e.id=? AND v.branch_id=? AND l.subtype='bank'").get(entryId,branch);
    if(!entry)throw error(404,'Bank entry not found in this branch.');
    if(entry.debit-entry.credit!==signed)throw error(409,'Statement amount or direction does not match the ledger entry.');
    const old=db.prepare('SELECT * FROM account_bank_reconciliations WHERE entry_id=?').get(entryId);
    if(old){if(old.statement_ref===reference&&old.statement_date===day&&old.amount_paise===signed)return {match:old,replayed:true};throw error(409,'Bank entry already reconciled. Retain the original match and use a reviewed correction.');}
    db.prepare('INSERT INTO account_bank_reconciliations(entry_id,statement_date,statement_ref,amount_paise,matched_by,matched_at) VALUES(?,?,?,?,?,?)').run(entryId,day,reference,signed,a.id,now());
    securityAudit(db,a.id,'bank_entry_reconciled',entryId);
    return {match:db.prepare('SELECT * FROM account_bank_reconciliations WHERE entry_id=?').get(entryId),replayed:false};
   });
  }
 }
 throw error(404,'Not found.');
}
export function accountingRoutes(db,a,path,method,data,url){
 if(a.must_change_password||!['owner','accountant'].includes(a.role))deny();
 // Only explicitly enumerated invoice duties are available to the accountant.
 if(a.role==='accountant'){
  const allowed=method==='GET'&&(['/api/accounts/context','/api/accounts/unbilled','/api/accounts/courier-unbilled'].includes(path)||/^\/api\/accounts\/invoices\/\d+$/.test(path)||(path==='/api/accounts/report'&&url.searchParams.get('type')==='gst'))||method==='POST'&&path==='/api/accounts/invoices';
  if(!allowed)deny();
 }
 if(['/api/accounts/period-lock','/api/accounts/bank-reconciliation'].includes(path))return accountingControls(db,a,path,method,data,url);
 const branch=Number(url.searchParams.get('branch')||a.branch_id||0);
 if(path==='/api/accounts/context'&&method==='GET'){
  const branches=allBillingBranches(a)?db.prepare('SELECT id,code,name,active FROM branches ORDER BY name').all():db.prepare('SELECT id,code,name,active FROM branches WHERE id=?').all(a.branch_id);
  if(!branch)return {branches,ledgers:[],parties:[],profile:null};
  branchScope(db,a,branch);if(a.role==='owner')tx(db,()=>ensureChart(db,branch));
  return {branches,ledgers:a.role==='owner'?db.prepare('SELECT * FROM account_ledgers WHERE branch_id=? ORDER BY code').all(branch):[],parties:db.prepare('SELECT id,code,name,gstin,address FROM parties WHERE branch_id=? ORDER BY name').all(branch),profile:db.prepare('SELECT * FROM gst_profiles WHERE branch_id=?').get(branch)||null};
 }
 if(path==='/api/accounts/ledger'&&method==='POST'){
  const branch=int(data.branchId,'branch');branchScope(db,a,branch,true);const code=txt(data.code,'code',20).toUpperCase(),name=txt(data.name,'name',100),type=data.type,subtype=data.subtype||'general';
  if(!/^[A-Z0-9][A-Z0-9-]*$/.test(code)||code.startsWith('PARTY-')||!['asset','liability','equity','income','expense'].includes(type)||!['general','bank','cash'].includes(subtype)||(subtype!=='general'&&type!=='asset'))throw error(400,'Invalid ledger.');
  return tx(db,()=>{ensureChart(db,branch);if(reservedVendorCode(code))throw error(409,'Reserved vendor control account code.');if(system(db,branch,code))throw error(409,'Ledger code already exists.');const id=db.prepare('INSERT INTO account_ledgers(branch_id,code,name,type,subtype) VALUES(?,?,?,?,?)').run(branch,code,name,type,subtype).lastInsertRowid;return {ledger:ledger(db,branch,id)};});
 }
 if(path==='/api/accounts/profile'&&method==='POST')return profile(db,a,data);
 if(path==='/api/accounts/vouchers'&&method==='POST')return voucher(db,a,data);
 if(path==='/api/accounts/invoices'&&method==='POST')return createInvoice(db,a,data);
 if(path==='/api/accounts/branch-pnl'&&method==='GET'){
  if(a.role!=='owner')deny();
  const from=date(url.searchParams.get('from')),to=date(url.searchParams.get('to'));if(from>to)throw error(400,'Invalid date range.');
  return {rows:db.prepare(`SELECT b.id,b.code,b.name,COALESCE(SUM(CASE WHEN l.type='income' AND v.voucher_date BETWEEN ? AND ? THEN e.credit-e.debit ELSE 0 END),0) income,
   COALESCE(SUM(CASE WHEN l.type='expense' AND v.voucher_date BETWEEN ? AND ? THEN e.debit-e.credit ELSE 0 END),0) expense
   FROM branches b LEFT JOIN account_ledgers l ON l.branch_id=b.id LEFT JOIN account_entries e ON e.ledger_id=l.id LEFT JOIN account_vouchers v ON v.id=e.voucher_id GROUP BY b.id ORDER BY b.name`).all(from,to,from,to).map(r=>({...r,profit:r.income-r.expense}))};
 }
 if(path==='/api/accounts/report'&&method==='GET')return report(db,a,branch,url.searchParams.get('from'),url.searchParams.get('to'),url.searchParams.get('type'),Number(url.searchParams.get('ledger')));
 if(path==='/api/accounts/courier-rates'&&method==='POST')return courierRate(db,a,data);
 if(path==='/api/accounts/courier-rates'&&method==='GET'){branchScope(db,a,branch);return {rows:db.prepare('SELECT * FROM courier_rates WHERE branch_id=? ORDER BY party_id,location_key').all(branch)};}
 if(path==='/api/accounts/courier-unbilled'&&method==='GET'){
  branchScope(db,a,branch);
  const party=int(Number(url.searchParams.get('party')),'party'),from=date(url.searchParams.get('from')),to=date(url.searchParams.get('to'));if(from>to)throw error(400,'Invalid billing period.');
  if(!db.prepare('SELECT 1 FROM parties WHERE branch_id=? AND id=?').get(branch,party))throw error(400,'Invalid party.');
  const rows=db.prepare(`SELECT c.*,d.consignor_id,d.consignee_id,d.goods,d.payment_mode,d.courier_family,d.revision,d.rate_mode,d.rate_paise,d.other_paise,b.name origin,
   EXISTS(SELECT 1 FROM booking_edits e WHERE e.consignment_id=c.id AND e.status='pending') edit_pending
   FROM consignments c JOIN booking_details d ON d.consignment_id=c.id JOIN branches b ON b.id=c.branch_id
   WHERE c.branch_id=? AND d.consignor_id=? AND d.payment_mode='COURIER' AND c.booked_on BETWEEN ? AND ?
   AND NOT EXISTS(SELECT 1 FROM freight_invoice_items i WHERE i.consignment_id=c.id) ORDER BY c.booked_on,c.id`).all(branch,party,from,to);
  if(rows.length>500)throw error(400,'Narrow the billing period to 500 bilties or fewer.');
  return {rows:rows.map(r=>{const quote=courierQuote(db,r,party);return {...r,amount_paise:quote?.amount_paise??null,quote_token:quote?.token??null,billing_location:courierLocation(r),rate_pending:!quote,courier_rate:quote};})};
 }
 if(path==='/api/accounts/unbilled'&&method==='GET'){
  branchScope(db,a,branch);return {rows:db.prepare(`SELECT c.bilty_no,c.amount_paise,c.destination,d.payment_mode,d.consignor_id,d.consignee_id,d.credit_party_id,d.goods FROM consignments c JOIN booking_details d ON d.consignment_id=c.id WHERE c.branch_id=? AND d.credit_pricing_pending=0 AND d.payment_mode<>'COURIER' AND NOT EXISTS(SELECT 1 FROM freight_invoice_items i WHERE i.consignment_id=c.id) ORDER BY c.bilty_no DESC LIMIT 500`).all(branch)};
 }
 let match=/^\/api\/accounts\/vouchers\/(\d+)(?:\/(reverse))?$/.exec(path);
 if(match){const id=int(Number(match[1]),'voucher');if(match[2]&&method==='POST')return reverse(db,a,id,data);if(!match[2]&&method==='GET'){const r=posted(db,id);if(!r.voucher)throw error(404,'Voucher not found.');branchScope(db,a,r.voucher.branch_id);return r;}}
 match=/^\/api\/accounts\/invoices\/(\d+)$/.exec(path);
 if(match&&method==='GET')return invoiceDetail(db,a,int(Number(match[1]),'invoice'));
 throw error(404,'Not found.');
}
