import {postLinkedVendorVoucher} from './accounting.js';
import {createHash} from 'node:crypto';
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const now=()=>new Date().toISOString();
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const uuid=v=>{if(typeof v!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v))fail(400,'Invalid posting request ID.');return v;};
const line=(code,type,subtype,debit=0,credit=0)=>({code,type,subtype,debit,credit});
const payable=v=>'VENDOR-PAYABLE-'+v.id;
const expense='VENDOR-DELIVERY',clearing='VENDOR-HOLD-CLEARING';
function account(db,v,code,name,type){
 const prior=db.prepare('SELECT * FROM account_ledgers WHERE branch_id=? AND code=?').get(v.branch_id,code);
 if(prior){if(prior.type!==type||prior.subtype!=='general'||prior.party_id!=null)fail(409,'Reserved vendor account has conflicting mapping.');return;}
 db.prepare("INSERT INTO account_ledgers(branch_id,code,name,type,subtype) VALUES(?,?,?,?,'general')").run(v.branch_id,code,name,type);
}
function verifyContext(db,a,v,s){if(a.role!=='owner'||a.must_change_password||!db.isTransaction)fail(403,'Owner vendor posting required.');if(s.snapshot.vendorId!==v.id||s.snapshot.branchId!==v.branch_id)fail(409,'Vendor or branch mismatch.');}
function validateRequest(db,request,kind,fingerprint,entity){
 const q=db.prepare('SELECT settlement_id entity,request_hash FROM vendor_ledger_posts WHERE request_id=?').get(request),p=db.prepare('SELECT payment_id entity,request_hash FROM vendor_payment_ledger_posts WHERE request_id=?').get(request);
 if((q&&(kind!=='settlement'||q.entity!==entity||q.request_hash!==fingerprint))||(p&&(kind!=='payment'||p.entity!==entity||p.request_hash!==fingerprint)))fail(409,'Vendor ledger posting ID already used.');
}
export function settlementLedgerPost(db,a,v,s,data){
 verifyContext(db,a,v,s);
 const request=uuid(data.requestId),fingerprint=hash({kind:'settlement',id:s.id,snapshot:s.snapshot});
 if(data.confirm!==true||data.unpostedConfirmed!==true)fail(400,'Confirm reviewed amounts and that no manual duplicate accounting entries exist.');
 validateRequest(db,request,'settlement',fingerprint,s.id);
 const prior=db.prepare('SELECT * FROM vendor_ledger_posts WHERE settlement_id=?').get(s.id);
 if(prior){if(prior.request_hash!==fingerprint)fail(409,'Settlement posting differs.');return prior;}
 if(s.sourceChanged)fail(409,'Settlement source data changed; resolve before posting.');
 const snap=s.snapshot,earned=snap.gross-snap.terms.deduction,held=snap.holdAmount,net=snap.net;
 if(![earned,held,net].every(Number.isSafeInteger)||earned<0||held<0||net!==earned-held)fail(409,'Review unusual deduction before accounting posting.');
 const postingDate=new Date(Date.UTC(Number(snap.month.slice(0,4)),Number(snap.month.slice(5,7)),0)).toISOString().slice(0,10);
 account(db,v,payable(v),'Vendor payable: '+v.name,'liability');account(db,v,expense,'Delivery partner expense','expense');account(db,v,clearing,'Unallocated vendor-held TO-PAY receipts','liability');
 const lines=[];if(earned)lines.push(line(expense,'expense','general',earned));
 if(held)lines.push(line(clearing,'liability','general',0,held));
 if(net)lines.push(net>0?line(payable(v),'liability','general',0,net):line(payable(v),'liability','general',-net));
 // Held receipts are credited to an unallocated liability, not to income or a guessed debtor.
 // A future owner-approved reconciliation must allocate the exact receipt against a verified receivable.
 if(!lines.length&&db.prepare('SELECT 1 FROM account_vouchers WHERE request_id=?').get(request))fail(409,'Voucher request ID already used.');
 const voucher=lines.length?postLinkedVendorVoucher(db,a,{branch:v.branch_id,kind:'journal',day:postingDate,narration:'Vendor month settlement '+v.code+' '+snap.month,entries:lines,requestId:request,requestHash:fingerprint}):null;
 db.prepare('INSERT INTO vendor_ledger_posts VALUES(?,?,?,?,?,?,?)').run(s.id,voucher,request,fingerprint,postingDate,a.id,now());
 return db.prepare('SELECT * FROM vendor_ledger_posts WHERE settlement_id=?').get(s.id);
}
export function paymentLedgerPost(db,a,v,s,data){
 verifyContext(db,a,v,s);if(data.confirm!==true||data.unpostedConfirmed!==true)fail(400,'Confirm the actual payment was not already posted manually.');
 if(!Number.isSafeInteger(data.paymentId)||data.paymentId<1)fail(400,'Select a recorded vendor payment.');
 const p=s.payments.find(x=>x.id===data.paymentId);if(!p)fail(404,'Recorded vendor payment not found.');
 if(!s.ledgerPosting)fail(409,'Post the approved settlement first.');
 const request=uuid(data.requestId),liquidCode=data.liquidCode,expectedSubtype=p.mode==='CASH'?'cash':'bank';
 if(typeof liquidCode!=='string'||!liquidCode||liquidCode.length>100)fail(400,'Select the actual cash or bank ledger.');
 const selected=db.prepare('SELECT * FROM account_ledgers WHERE branch_id=? AND code=?').get(v.branch_id,liquidCode);if(!selected||selected.type!=='asset'||selected.subtype!==expectedSubtype)fail(400,'Select an actual cash or bank ledger of the correct type in the vendor branch.');
 const fingerprint=hash({kind:'payment',id:p.id,settlementId:s.id,day:p.day,amount:p.amount_paise,mode:p.mode,liquidCode,reference:p.reference});
 validateRequest(db,request,'payment',fingerprint,p.id);
 const prior=db.prepare('SELECT * FROM vendor_payment_ledger_posts WHERE payment_id=?').get(p.id);
 if(prior){if(prior.request_hash!==fingerprint)fail(409,'Payment posting differs.');return prior;}
 if(!s.ledgerPosting||s.sourceChanged)fail(409,'Post the unchanged approved settlement first.');
 const lines=[line(payable(v),'liability','general',p.amount_paise),line(liquidCode,'asset',expectedSubtype,0,p.amount_paise)];
 const voucher=postLinkedVendorVoucher(db,a,{branch:v.branch_id,kind:'payment',day:p.day,narration:'Recorded vendor payment '+v.code+' '+s.snapshot.month+' Ref: '+p.reference,entries:lines,requestId:request,requestHash:fingerprint});
 db.prepare('INSERT INTO vendor_payment_ledger_posts VALUES(?,?,?,?,?,?)').run(p.id,voucher,request,fingerprint,a.id,now());
 return db.prepare('SELECT * FROM vendor_payment_ledger_posts WHERE payment_id=?').get(p.id);
}
