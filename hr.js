import {restricted} from './location-scope.js';
import {createHash} from 'node:crypto';
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const deny=()=>fail(403,'HR permission denied.');
const now=()=>new Date().toISOString();
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const tx=(db,f)=>{db.exec('BEGIN IMMEDIATE');try{const v=f();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}};
const audit=(db,a,action,id)=>db.prepare("INSERT INTO master_audit(actor_id,action,entity,target_id,occurred_at) VALUES(?,?,'hr',?,?)").run(a.id,action,String(id),now());
const text=(v,label,max=200,required=true)=>{if(typeof v!=='string'||v.length>max||(required&&!v.trim())||/[\u0000-\u001f\u007f]/.test(v))fail(400,'Invalid '+label+'.');return v.trim();};
const date=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||v<'1900-01-01'||v>'2100-12-31'||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)fail(400,'Invalid date.');return v;};
const month=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}$/.test(v))fail(400,'Invalid month.');date(v+'-01');return v;};
const money=(v,label)=>{if(typeof v!=='string'||!/^\d{1,7}(\.\d{1,2})?$/.test(v))fail(400,'Invalid '+label+'.');const [r,p='']=v.split('.');return Number(r)*100+Number(p.padEnd(2,'0'));};
const days=(from,to)=>{date(from);date(to);if(to<from||(Date.parse(to)-Date.parse(from))/86400000>365)fail(400,'Invalid date range.');const out=[];for(let t=Date.parse(from);t<=Date.parse(to);t+=86400000)out.push(new Date(t).toISOString().slice(0,10));return out;};
const monthDays=m=>{month(m);const [y,n]=m.split('-').map(Number);return days(m+'-01',new Date(Date.UTC(y,n,0)).toISOString().slice(0,10));};
const sunday=d=>new Date(d+'T00:00:00Z').getUTCDay()===0;
const workdays=list=>list.filter(d=>!sunday(d));
const nextDay=d=>new Date(Date.parse(d)+86400000).toISOString().slice(0,10);
const isDriver=e=>e.designation.trim().toUpperCase()==='DRIVER';
function shiftTime(v,label){
 if(v==null||v==='')return null;
 if(typeof v!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(v))fail(400,'Invalid '+label+'; use HH:MM.');
 return v;
}
function shiftData(e,data,status,list){
 const route=data.route||null,opening=shiftTime(data.openingTime,'opening time'),closing=shiftTime(data.closingTime,'closing time');
 if(route!==null&&(!isDriver(e)||!['WDN Route','ANU Route','JBP Route','Local'].includes(route)))fail(400,'Select a valid driver route.');
 if(closing&&route!=='WDN Route')fail(400,'Closing time is only for WDN Route.');
 if((route||opening||closing)&&(status!=='present'||list.length!==1))fail(400,'Shift times and route are available only for one Present day.');
 return {route,opening,closing};
}
function saveAttendance(db,a,e,d,status,note,shift){
 const old=db.prepare('SELECT * FROM hr_attendance_shifts WHERE employee_id=? AND day=?').get(e.id,d);
 // Remove only an untouched rest generated from this exact WDN shift if that
 // shift is cancelled. Never replace or delete an explicitly recorded day.
 if(old?.route==='WDN Route'&&shift.route!=='WDN Route'){
  const rest=db.prepare("SELECT s.day FROM hr_attendance_shifts s JOIN hr_attendance h USING(employee_id,day) WHERE s.employee_id=? AND s.rest_from_day=? AND h.status='present' AND h.note='Rest'").get(e.id,d);
  if(rest){unlocked(db,e.id,rest.day);db.prepare('DELETE FROM hr_attendance WHERE employee_id=? AND day=?').run(e.id,rest.day);audit(db,a,'auto_rest_removed',e.id+':'+rest.day);}
 }
 db.prepare('INSERT INTO hr_attendance VALUES(?,?,?,?,?,?) ON CONFLICT(employee_id,day) DO UPDATE SET status=excluded.status,note=excluded.note,actor_id=excluded.actor_id,updated_at=excluded.updated_at').run(e.id,d,status,note,a.id,now());
 db.prepare('DELETE FROM hr_attendance_shifts WHERE employee_id=? AND day=?').run(e.id,d);
 if(shift.route||shift.opening||shift.closing)db.prepare('INSERT INTO hr_attendance_shifts(employee_id,day,route,opening_time,closing_time) VALUES(?,?,?,?,?)').run(e.id,d,shift.route,shift.opening,shift.closing);
 if(shift.route==='WDN Route'){
  const next=nextDay(d);
  if(sunday(next))return 'Sunday excluded';
  if(db.prepare('SELECT 1 FROM hr_attendance WHERE employee_id=? AND day=?').get(e.id,next))return 'Existing next-day attendance preserved';
  if(db.prepare("SELECT 1 FROM hr_leave WHERE employee_id=? AND status IN('pending','approved') AND ? BETWEEN start_day AND end_day").get(e.id,next))return 'Existing leave request preserved';
  if(db.prepare('SELECT 1 FROM hr_payroll WHERE employee_id=? AND month=?').get(e.id,next.slice(0,7)))return 'Finalized next-day salary preserved';
  db.prepare('INSERT INTO hr_attendance VALUES(?,?,?,?,?,?)').run(e.id,next,'present','Rest',a.id,now());
  db.prepare('INSERT INTO hr_attendance_shifts(employee_id,day,rest_from_day) VALUES(?,?,?)').run(e.id,next,d);
  audit(db,a,'auto_rest_saved',e.id+':'+next);return 'Next working calendar day marked Present / Rest';
 }
 return null;
}
const joiningFields=['fatherName','dob','phone','address','emergencyName','emergencyPhone','qualification','experience','reference1Name','reference1Phone','reference2Name','reference2Phone','applicantName','managerName','accountsName','ownerName'];
const docKinds=['photo','identity','address','education','experience','bank','joining_signed','other'];
function employee(db,id){const e=db.prepare('SELECT e.id,e.name,e.role,e.branch_id,e.active,e.joining_date,e.designation,b.name branch_name FROM employees e LEFT JOIN branches b ON b.id=e.branch_id WHERE e.id=?').get(id);if(!e)fail(404,'Employee not found.');return e;}
const finance=(a,e)=>{if(a.role!=='owner'&&a.id!==e.id)deny();};
const branchManage=(a,e)=>a.role==='admin'&&!restricted(a)&&e.role==='staff'&&a.branch_id===e.branch_id;
const operational=(a,e)=>{if(a.role!=='owner'&&a.id!==e.id&&!branchManage(a,e))deny();};
const manager=(a,e)=>{if(a.role!=='owner'&&!branchManage(a,e))deny();};
const grantAccess=(db,a,e)=>Boolean(['staff','admin'].includes(a.role)&&e.active&&(['staff'].includes(e.role)||e.id===a.id&&e.role==='admin')&&a.branch_id!=null&&a.branch_id===e.branch_id&&db.prepare('SELECT 1 FROM hr_attendance_grants WHERE supervisor_id=? AND employee_id=? AND branch_id=?').get(a.id,e.id,a.branch_id));
const canMark=(db,a,e)=>a.role==='owner'||branchManage(a,e)||grantAccess(db,a,e);
function roster(db,a,data){
 owner(a);const sid=text(data.supervisorId,'supervisor ID',80),s=employee(db,sid);
 if(!['staff','admin'].includes(s.role)||!s.active||s.branch_id==null)fail(400,'Select an active Staff or Manager in a branch.');
 if(!Array.isArray(data.employeeIds)||data.employeeIds.length>200||new Set(data.employeeIds).size!==data.employeeIds.length)fail(400,'Select distinct employee IDs.');
 const ids=data.employeeIds.map(id=>text(id,'employee ID',80));
 for(const id of ids){const e=employee(db,id);if(!e.active||e.branch_id!==s.branch_id||(e.id!==s.id&&e.role!=='staff'))fail(403,'Attendance grants must be for active staff or self in the same branch.');}
 return tx(db,()=>{db.prepare('DELETE FROM hr_attendance_grants WHERE supervisor_id=?').run(sid);for(const id of ids)db.prepare('INSERT INTO hr_attendance_grants VALUES(?,?,?)').run(sid,id,s.branch_id);
  db.prepare('DELETE FROM sessions WHERE employee_id=?').run(sid);db.prepare('DELETE FROM challenges WHERE employee_id=?').run(sid);audit(db,a,'attendance_roster_changed',sid);return {ok:true,employeeIds:ids};});
}
const owner=a=>{if(a.role!=='owner')deny();};
function unlocked(db,id,day){if(db.prepare('SELECT 1 FROM hr_payroll WHERE employee_id=? AND month=?').get(id,day.slice(0,7)))fail(409,'Payroll finalized for this month.');}
function employed(e,day){if(e.joining_date&&day<e.joining_date)fail(409,'Date precedes employee joining.');}
// Whole ledger with payroll debits booked at month end. Group same-day movements.
function movements(db,id,kind){
 return db.prepare(`SELECT day,SUM(amount) amount FROM (
 SELECT day,amount FROM hr_balances WHERE employee_id=? AND kind=?
 UNION ALL SELECT day,-amount FROM hr_recoveries WHERE employee_id=? AND kind=?
 UNION ALL SELECT date(month||'-01','+1 month','-1 day'),-${kind==='advance'?'advance_recovery':'loan_recovery'} FROM hr_payroll WHERE employee_id=?
 ) GROUP BY day ORDER BY day`).all(id,kind,id,kind,id);
}
function balanceAt(db,id,kind,day='9999-12-31'){return movements(db,id,kind).filter(r=>r.day<=day).reduce((sum,r)=>sum+r.amount,0);}
function validateDebit(db,id,kind,day,amount){
 let running=0,at=0;
 for(const r of movements(db,id,kind)){running+=r.amount;if(r.day<=day)at=running;else if(running<amount)fail(409,'Recovery would overdraw a later balance.');}
 if(amount>at)fail(409,'Recovery exceeds outstanding balance on the selected date.');
}
function financialUnlocked(db,id,day){if(db.prepare('SELECT 1 FROM hr_payroll WHERE employee_id=? AND month>=?').get(id,day.slice(0,7)))fail(409,'Cannot change balances for finalized salary periods.');}
function periodBalances(db,id,kind,m,recovery){
 const first=m+'-01',last=monthDays(m).at(-1),previous=movements(db,id,kind).filter(r=>r.day<first).reduce((n,r)=>n+r.amount,0);
 const issued=db.prepare('SELECT COALESCE(SUM(amount),0) n FROM hr_balances WHERE employee_id=? AND kind=? AND day BETWEEN ? AND ?').get(id,kind,first,last).n;
 const direct=db.prepare('SELECT COALESCE(SUM(amount),0) n FROM hr_recoveries WHERE employee_id=? AND kind=? AND day BETWEEN ? AND ?').get(id,kind,first,last).n;
 return {opening:previous,issued,direct,payroll:recovery,pending:previous+issued-direct-recovery};
}
function summary(db,e,m){
 const dates=monthDays(m),working=workdays(dates),eligible=working.filter(d=>!e.joining_date||d>=e.joining_date);
 const attendance=db.prepare('SELECT h.day,h.status,h.note,s.opening_time,s.closing_time,s.route,s.rest_from_day FROM hr_attendance h LEFT JOIN hr_attendance_shifts s USING(employee_id,day) WHERE h.employee_id=? AND h.day BETWEEN ? AND ? ORDER BY h.day').all(e.id,dates[0],dates.at(-1)).filter(r=>eligible.includes(r.day));
 const byDay=new Map(attendance.map(x=>[x.day,x]));
 const units=eligible.reduce((n,d)=>n+({present:2,half:1,off:2,paid_leave:2,absent:0,unpaid_leave:0}[byDay.get(d)?.status]||0),0);
 const counts={present:attendance.filter(r=>r.status==='present').length,leave:attendance.filter(r=>r.status==='paid_leave').length,absent:attendance.filter(r=>r.status==='absent').length,legacy:attendance.filter(r=>!['present','paid_leave','absent'].includes(r.status)).length};
 return {attendance,calendarDays:dates.length,workingDays:working.length,eligibleDays:eligible.length,workingDates:eligible,paidHalfDays:units,counts,missing:eligible.filter(d=>!byDay.has(d))};
}
function payroll(db,e,m,data){const s=summary(db,e,m);const config=db.prepare('SELECT * FROM hr_salary WHERE employee_id=? AND effective_month<=? ORDER BY effective_month DESC LIMIT 1').get(e.id,m);if(!config)fail(409,'Set monthly salary first.');const fixed=config.calculation_mode==='fixed';if(!s.eligibleDays||m>=today().slice(0,7)||(!fixed&&s.missing.length))fail(409,'Finalize only a completed month with all eligible working-day attendance recorded (unless fixed salary).');if(db.prepare("SELECT 1 FROM hr_leave WHERE employee_id=? AND status='pending' AND start_day<=? AND end_day>=?").get(e.id,m+'-31',m+'-01'))fail(409,'Resolve pending leave first.');const bonus=money(data.bonus??'0','bonus'),deduction=money(data.deduction??'0','deduction'),advance=money(data.advanceRecovery??'0','advance recovery');const reason=text(data.deductionReason??'','deduction reason',250,deduction>0);const last=monthDays(m).at(-1);
 if(advance)validateDebit(db,e.id,'advance',last,advance);
 if(data.loanRecovery!==undefined&&money(data.loanRecovery,'legacy loan recovery')!==0)fail(400,'Loan recovery is no longer supported.');
 const advanceBalance=periodBalances(db,e.id,'advance',m,advance);
 if(advance>0&&advanceBalance.pending===0){
  let running=0,cleared='1900-01-01';for(const r of movements(db,e.id,'advance')){if(r.day>last)break;running+=r.amount;if(running===0)cleared=r.day;}
  const prev=db.prepare("SELECT COALESCE(SUM(advance_recovery),0) n FROM hr_payroll WHERE employee_id=? AND month<? AND date(month||'-01','+1 month','-1 day')>?").get(e.id,m,cleared).n+db.prepare("SELECT COALESCE(SUM(amount),0) n FROM hr_recoveries WHERE employee_id=? AND kind='advance' AND day>? AND day<=?").get(e.id,cleared,last).n;
  if(!prev||data.finalInstallment!==true)fail(409,'Use a partial salary deduction. Only explicitly confirmed final installments after earlier repayments can clear the balance.');
 }
 const fuel=db.prepare("SELECT COALESCE(SUM(amount),0) total,COALESCE(SUM(CASE WHEN mode='advance' THEN amount ELSE 0 END),0) recoverable FROM hr_fuel WHERE employee_id=? AND day BETWEEN ? AND ?").get(e.id,m+'-01',last);
 const deliveryFuel=db.prepare("SELECT COALESCE(SUM(amount),0) total,COALESCE(SUM(CASE WHEN settlement='separate' THEN amount ELSE 0 END),0) already_paid,COALESCE(SUM(CASE WHEN settlement='salary' THEN amount ELSE 0 END),0) payable FROM hr_delivery_fuel WHERE employee_id=? AND day BETWEEN ? AND ?").get(e.id,m+'-01',last);
 const basic=fixed?config.basic:Math.round(config.basic*s.paidHalfDays/(2*s.workingDays)),allowance=fixed?config.allowance:Math.round(config.allowance*s.paidHalfDays/(2*s.workingDays)),gross=basic+allowance+bonus,net=gross-deduction-advance;if(net<0)fail(400,'Deductions exceed gross salary.');
 return {employee_id:e.id,name:e.name,designation:e.designation,branch:e.branch_name||'Company-wide',month:m,calendar_days:s.calendarDays,working_days:s.workingDays,salary_mode:config.calculation_mode,eligible_days:s.eligibleDays,paid_days:s.paidHalfDays/2,monthly_basic:config.basic,monthly_allowance:config.allowance,basic,allowance,bonus,gross,deduction,deduction_reason:reason,advance_recovery:advance,net,advance_balance:advanceBalance,fuel_total:fuel.total,fuel_advance:fuel.recoverable,delivery_fuel_total:deliveryFuel.total,delivery_fuel_paid:deliveryFuel.already_paid,delivery_fuel_payable:deliveryFuel.payable,total_payment:net+deliveryFuel.payable};
}
function enqueueWhatsApp(db,a,e,payrollId,strict=false){
 const contact=db.prepare('SELECT number,consent FROM hr_whatsapp_contacts WHERE employee_id=?').get(e.id);
 if(!contact?.consent){if(strict)fail(409,'Set the employee verified WhatsApp number and consent first.');return null;}
 const existing=db.prepare('SELECT * FROM hr_whatsapp_outbox WHERE payroll_id=?').get(payrollId);
 if(existing){if(existing.recipient!==contact.number){if(strict)fail(409,'Recipient changed after queuing. Do not resend the old slip to an unverified replacement.');return null;}return existing.payroll_id;}
 db.prepare("INSERT INTO hr_whatsapp_outbox(payroll_id,employee_id,recipient,status,updated_at) VALUES(?,?,?,'pending',?)").run(payrollId,e.id,contact.number,now());audit(db,a,'whatsapp_queued',payrollId);return payrollId;
}
export function claimSalaryMessage(db,payrollId){
 return tx(db,()=>{const r=db.prepare('SELECT o.*,c.number,c.consent,p.snapshot,p.created_at,p.paid_at,p.payment_ref FROM hr_whatsapp_outbox o JOIN hr_payroll p ON p.id=o.payroll_id LEFT JOIN hr_whatsapp_contacts c ON c.employee_id=o.employee_id WHERE o.payroll_id=?').get(payrollId);
 if(!r||!r.paid_at||!r.consent||r.number!==r.recipient||r.status==='accepted'||(r.status==='sending'&&Date.now()-Date.parse(r.updated_at)<120000))return null;
 db.prepare("UPDATE hr_whatsapp_outbox SET status='sending',attempts=attempts+1,updated_at=? WHERE payroll_id=?").run(now(),payrollId);return {recipient:r.recipient,slip:{...JSON.parse(r.snapshot),id:r.payroll_id,created_at:r.created_at,paid_at:r.paid_at,payment_ref:r.payment_ref},attempt:r.attempts+1};
 });
}
export function finishSalaryMessage(db,payrollId,attempt,accepted,providerRef=null){
 db.prepare("UPDATE hr_whatsapp_outbox SET status=?,provider_ref=?,updated_at=? WHERE payroll_id=? AND attempts=? AND status='sending'").run(accepted?'accepted':'failed',providerRef,now(),payrollId,attempt);
}
export function salaryMessageStatus(db,payrollId){return db.prepare('SELECT status,attempts,updated_at FROM hr_whatsapp_outbox WHERE payroll_id=?').get(payrollId)||null;}
export function hrRoutes(db,a,path,method,data,url){
 if(a.must_change_password)deny();
 if(path==='/api/hr/attendance-grants'&&method==='POST')return roster(db,a,data);
 if(path==='/api/hr/context'&&method==='GET'){
  const ownerView=a.role==='owner',wide=a.role==='admin'&&!restricted(a);
  const scope=ownerView?'1=1':`(e.id=? ${wide?"OR (e.role='staff' AND e.branch_id=?)":''} OR (e.active=1 AND e.branch_id=? AND EXISTS(SELECT 1 FROM hr_attendance_grants g WHERE g.supervisor_id=? AND g.employee_id=e.id AND g.branch_id=e.branch_id)))`;
  const args=ownerView?[]:[a.id,...(wide?[a.branch_id]:[]),a.branch_id,a.id];
  const employees=db.prepare('SELECT e.id,e.name,e.role,e.active,e.designation,e.joining_date,e.branch_id,b.name branch_name FROM employees e LEFT JOIN branches b ON b.id=e.branch_id WHERE '+scope+' ORDER BY e.name').all(...args).map(e=>({...e,canMarkAttendance:canMark(db,a,e),attendanceOnly:!ownerView&&a.id!==e.id&&!branchManage(a,e)}));
  return {employees,today:today(),...(ownerView?{attendanceGrants:db.prepare('SELECT supervisor_id,employee_id,branch_id FROM hr_attendance_grants ORDER BY supervisor_id,employee_id').all()}:{})};
 }
 const match=/^\/api\/hr\/employees\/([^/]+)(?:\/(joining|documents|attendance|leave|salary|funds|fuel|delivery-fuel|whatsapp|payroll)(?:\/(\d+|preview|recover)(?:\/(decision|pdf|paid|recover|whatsapp))?)?)?$/.exec(path);if(!match)fail(404,'Not found.');
 let eid;try{eid=decodeURIComponent(match[1]);}catch{fail(400,'Invalid employee ID.');}
 const e=employee(db,eid),area=match[2],key=match[3],action=match[4];if(area!=='attendance'||!grantAccess(db,a,e))operational(a,e);
 if(area==='joining'){
  finance(a,e);
  if(method==='GET'){const j=db.prepare('SELECT * FROM hr_joining WHERE employee_id=?').get(e.id);return {record:j?{...j,profile:JSON.parse(j.profile_json)}:null};}
  return tx(db,()=>{const old=db.prepare('SELECT * FROM hr_joining WHERE employee_id=?').get(e.id);if((data.expectedRevision??0)!==(old?.revision??0))fail(409,'Joining form changed; refresh.');const p={};for(const k of joiningFields)p[k]=text(data[k]??'',k, k==='address'?500:120,false);if(p.dob){date(p.dob);if(p.dob>today())fail(400,'Invalid birth date.');}if(data.verify===true){owner(a);if(!p.phone||!p.address||!p.applicantName)fail(400,'Complete phone, address and applicant name before verification.');}if(a.role!=='owner'){for(const k of ['managerName','accountsName','ownerName'])p[k]=old?JSON.parse(old.profile_json)[k]||'':'';}
   db.prepare('INSERT INTO hr_joining(employee_id,profile_json,revision,verified_by,verified_at,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(employee_id) DO UPDATE SET profile_json=excluded.profile_json,revision=excluded.revision,verified_by=excluded.verified_by,verified_at=excluded.verified_at,updated_at=excluded.updated_at').run(e.id,JSON.stringify(p),(old?.revision||0)+1,data.verify===true?a.id:null,data.verify===true?now():null,now());audit(db,a,'joining_saved',e.id);return {ok:true};});
 }
 if(area==='documents'){
  finance(a,e);
  if(method==='GET'&&key){const row=db.prepare('SELECT * FROM hr_documents WHERE employee_id=? AND id=?').get(e.id,Number(key));if(!row)fail(404,'Document not found.');return {attachment:row.content,mime:row.mime,id:row.id};}
  if(method==='GET')return {documents:db.prepare('SELECT id,kind,name,mime,length(content) size,uploaded_at FROM hr_documents WHERE employee_id=? ORDER BY kind').all(e.id)};
  const kind=data.kind;if(!docKinds.includes(kind))fail(400,'Invalid document category.');const name=text(data.name,'file name',150);const mime=data.mime,raw=data.base64;if(typeof raw!=='string'||raw.length>7000000)fail(400,'Invalid file.');const b=Buffer.from(raw,'base64');if(!b.length||b.length>5*1024*1024||b.toString('base64')!==raw)fail(400,'Invalid file or file exceeds 5 MB.');
  if(!((mime==='application/pdf'&&b.subarray(0,5).toString()==='%PDF-')||(mime==='image/jpeg'&&b[0]===255&&b[1]===216&&b[2]===255)||(mime==='image/png'&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))))fail(400,'Use PDF, JPEG or PNG.');if(kind==='photo'&&mime==='application/pdf')fail(400,'Photo must be JPEG or PNG.');
  return tx(db,()=>{db.prepare('INSERT INTO hr_documents(employee_id,kind,name,mime,content,uploaded_by,uploaded_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(employee_id,kind) DO UPDATE SET name=excluded.name,mime=excluded.mime,content=excluded.content,uploaded_by=excluded.uploaded_by,uploaded_at=excluded.uploaded_at').run(e.id,kind,name,mime,b,a.id,now());db.prepare('UPDATE hr_joining SET verified_by=NULL,verified_at=NULL,revision=revision+1 WHERE employee_id=?').run(e.id);audit(db,a,'document_uploaded',e.id);return {ok:true};});
 }
 if(area==='attendance'){
  if(method==='GET')return summary(db,e,month(url.searchParams.get('month')));
  if(!canMark(db,a,e))deny();const all=days(data.from,data.to),list=workdays(all),status=data.status;
  if(!['present','absent','paid_leave'].includes(status)||all.at(-1)>today())fail(400,'Choose Present, Absent or Leave up to today.');
  if(!list.length)fail(400,'Sunday is excluded from attendance.');
  const note=text(data.note??'','remark',200,status==='paid_leave'),shift=shiftData(e,data,status,list);
  return tx(db,()=>{let rest=null;for(const d of list){employed(e,d);unlocked(db,e.id,d);if(db.prepare("SELECT 1 FROM hr_leave WHERE employee_id=? AND status='approved' AND ? BETWEEN start_day AND end_day").get(e.id,d))fail(409,'Approved leave cannot be overwritten.');rest=saveAttendance(db,a,e,d,status,note,shift)||rest;}audit(db,a,'attendance_saved',e.id);return {ok:true,savedDays:list.length,excludedSundays:all.length-list.length,rest};});
 }
 if(area==='leave'){
  if(method==='GET')return {requests:db.prepare('SELECT * FROM hr_leave WHERE employee_id=? ORDER BY id DESC LIMIT 250').all(e.id)};
  if(action==='decision'){manager(a,e);return tx(db,()=>{const l=db.prepare("SELECT * FROM hr_leave WHERE id=? AND employee_id=? AND status='pending'").get(Number(key),e.id);if(!l)fail(409,'Leave request is no longer pending.');if(!['approved','rejected'].includes(data.status))fail(400,'Invalid decision.');const note=text(data.note??'','decision note',200,data.status==='rejected');if(data.status==='approved'){for(const d of workdays(days(l.start_day,l.end_day))){unlocked(db,e.id,d);const old=db.prepare('SELECT status FROM hr_attendance WHERE employee_id=? AND day=?').get(e.id,d);if(old&&old.status!=='absent')fail(409,'Conflicting attendance; resolve before approving leave.');db.prepare('INSERT INTO hr_attendance VALUES(?,?,?,?,?,?) ON CONFLICT(employee_id,day) DO UPDATE SET status=excluded.status,note=excluded.note,actor_id=excluded.actor_id,updated_at=excluded.updated_at').run(e.id,d,l.kind+'_leave',l.reason,a.id,now());}}db.prepare('UPDATE hr_leave SET status=?,decided_by=?,decision_note=? WHERE id=?').run(data.status,a.id,note,l.id);audit(db,a,'leave_'+data.status,l.id);return {ok:true};});}
  if(a.id!==e.id&&a.role!=='owner')deny();const all=days(data.from,data.to),list=workdays(all);if(!list.length||all.length>90||data.kind!=='paid')fail(400,'Leave must include a working day and is paid under TimeX rules.');const reason=text(data.reason,'reason',250);return tx(db,()=>{for(const d of list){employed(e,d);unlocked(db,e.id,d);}if(db.prepare("SELECT 1 FROM hr_leave WHERE employee_id=? AND status IN('pending','approved') AND start_day<=? AND end_day>=?").get(e.id,data.to,data.from))fail(409,'Overlapping leave request.');const r=db.prepare('INSERT INTO hr_leave(employee_id,start_day,end_day,kind,reason,created_at) VALUES(?,?,?,?,?,?)').run(e.id,data.from,data.to,data.kind,reason,now());audit(db,a,'leave_requested',r.lastInsertRowid);return {ok:true};});
 }
 if(area==='salary'){
  finance(a,e);if(method==='GET')return {rates:db.prepare('SELECT * FROM hr_salary WHERE employee_id=? ORDER BY effective_month DESC').all(e.id)};
  owner(a);const m=month(data.month),basic=money(data.basic,'basic'),allowance=money(data.allowance??'0','allowance');const mode=data.calculationMode??db.prepare('SELECT calculation_mode FROM hr_salary WHERE employee_id=? AND effective_month<=? ORDER BY effective_month DESC LIMIT 1').get(e.id,m)?.calculation_mode??'attendance';if(basic+allowance<=0||!['attendance','fixed'].includes(mode))fail(400,'Positive salary and valid calculation mode required.');
  return tx(db,()=>{if(db.prepare('SELECT 1 FROM hr_payroll WHERE employee_id=? AND month>=?').get(e.id,m))fail(409,'Cannot change salary history affecting finalized payroll.');db.prepare('INSERT INTO hr_salary(employee_id,effective_month,basic,allowance,updated_at,calculation_mode) VALUES(?,?,?,?,?,?) ON CONFLICT(employee_id,effective_month) DO UPDATE SET basic=excluded.basic,allowance=excluded.allowance,updated_at=excluded.updated_at,calculation_mode=excluded.calculation_mode').run(e.id,m,basic,allowance,now(),mode);audit(db,a,'salary_configured',e.id);return {ok:true};});
 }
 if(area==='funds'){
  finance(a,e);
  if(method==='GET')return {balances:{advance:balanceAt(db,e.id,'advance')},issues:db.prepare("SELECT id,kind,amount,day,note FROM hr_balances WHERE employee_id=? AND kind='advance' ORDER BY id DESC").all(e.id),recoveries:db.prepare("SELECT id,kind,amount,day,note FROM hr_recoveries WHERE employee_id=? AND kind='advance' ORDER BY id DESC").all(e.id),salaryRecoveries:db.prepare('SELECT month,advance_recovery FROM hr_payroll WHERE employee_id=? ORDER BY month DESC').all(e.id)};
  owner(a);const amount=money(data.amount,'amount'),day=date(data.day),kind=data.kind??'advance',note=text(data.note,'reason/reference',250),request=text(data.requestId,'request ID',80);if(!amount||day>today()||kind!=='advance')fail(400,'Only advance transactions are supported.');employed(e,day);
  const recovery=key==='recover',table=recovery?'hr_recoveries':'hr_balances';
  return tx(db,()=>{const old=db.prepare('SELECT * FROM '+table+' WHERE request_id=?').get(request);if(old){if(old.employee_id!==e.id||old.kind!==kind||old.amount!==amount||old.day!==day||old.note!==note)fail(409,'Request ID already used.');return {ok:true,replayed:true};}
   financialUnlocked(db,e.id,day);if(recovery)validateDebit(db,e.id,kind,day,amount);
   const r=db.prepare('INSERT INTO '+table+'(employee_id,kind,amount,day,note,actor_id,request_id) VALUES(?,?,?,?,?,?,?)').run(e.id,kind,amount,day,note,a.id,request);audit(db,a,recovery?'funds_recovered':'funds_issued',r.lastInsertRowid);return {ok:true};});
 }
 if(area==='fuel'){
  finance(a,e);
  if(method==='GET'){
   const records=db.prepare('SELECT id,vehicle_registration,day,litres_milli,amount,odometer,mode,note FROM hr_fuel WHERE employee_id=? ORDER BY day DESC,id DESC').all(e.id);
   return {records,vehicles:a.role==='owner'?db.prepare('SELECT id,registration FROM vehicles WHERE active=1 ORDER BY registration').all():[]};
  }
  owner(a);
  const day=date(data.day),amount=money(data.amount,'fuel amount'),mode=data.mode,note=text(data.note,'pump / receipt reference',200),request=text(data.requestId,'request ID',80),vehicleId=data.vehicleId;
  const q=data.litres;if(typeof q!=='string'||!/^\d{1,5}(\.\d{1,3})?$/.test(q))fail(400,'Invalid litres.');const [l,frac='']=q.split('.');const litres=Number(l)*1000+Number(frac.padEnd(3,'0'));
  const odometer=data.odometer==null||data.odometer===''?null:Number(data.odometer);
  if(!amount||!litres||day>today()||!['company','advance'].includes(mode)||!Number.isSafeInteger(vehicleId)||vehicleId<1||(odometer!==null&&(!Number.isSafeInteger(odometer)||odometer<0||odometer>99999999)))fail(400,'Invalid fuel entry.');
  employed(e,day);
  return tx(db,()=>{const old=db.prepare('SELECT * FROM hr_fuel WHERE request_id=?').get(request);if(old){if(old.employee_id!==e.id||old.vehicle_id!==vehicleId||old.day!==day||old.litres_milli!==litres||old.amount!==amount||old.odometer!==odometer||old.mode!==mode||old.note!==note)fail(409,'Request ID already used.');return {ok:true,replayed:true};}
   financialUnlocked(db,e.id,day);const vehicle=db.prepare('SELECT id,registration FROM vehicles WHERE id=? AND active=1').get(vehicleId);if(!vehicle)fail(409,'Select an active vehicle.');
   let advanceId=null;if(mode==='advance'){const r=db.prepare('INSERT INTO hr_balances(employee_id,kind,amount,day,note,actor_id,request_id) VALUES(?,?,?,?,?,?,?)').run(e.id,'advance',amount,day,'Fuel advance · '+vehicle.registration+' · '+note,a.id,'fuel:'+createHash('sha256').update(request).digest('hex'));advanceId=r.lastInsertRowid;}
   const r=db.prepare('INSERT INTO hr_fuel(employee_id,vehicle_id,vehicle_registration,day,litres_milli,amount,odometer,mode,note,advance_id,actor_id,request_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(e.id,vehicleId,vehicle.registration,day,litres,amount,odometer,mode,note,advanceId,a.id,request);audit(db,a,'fuel_recorded',r.lastInsertRowid);return {ok:true};});
 }
 if(area==='delivery-fuel'){
  finance(a,e);
  if(method==='GET'){
   const records=db.prepare("SELECT d.id,d.day,d.route,d.vehicle,d.distance_milli,d.amount,d.reference,d.settlement,d.paid_day,d.payment_ref,b.name branch,CASE WHEN p.id IS NULL THEN NULL ELSE p.month END salary_month,p.paid_at salary_paid_at FROM hr_delivery_fuel d LEFT JOIN branches b ON b.id=d.branch_id LEFT JOIN hr_payroll p ON p.employee_id=d.employee_id AND p.month=substr(d.day,1,7) WHERE d.employee_id=? ORDER BY d.day DESC,d.id DESC").all(e.id);
   return {records};
  }
  owner(a);
  if(action==='paid'){
   const paymentDay=date(data.paidDay),paymentRef=text(data.paymentRef,'payment reference',200);
   return tx(db,()=>{const old=db.prepare('SELECT * FROM hr_delivery_fuel WHERE id=? AND employee_id=?').get(Number(key),e.id);if(!old)fail(404,'Delivery fuel entry not found.');
    if(old.settlement==='separate'){if(old.paid_day===paymentDay&&old.payment_ref===paymentRef)return {ok:true,replayed:true};fail(409,'Expense already paid.');}
    financialUnlocked(db,e.id,old.day);if(paymentDay<old.day||paymentDay>today())fail(400,'Invalid expense payment date.');
    db.prepare("UPDATE hr_delivery_fuel SET settlement='separate',paid_day=?,payment_ref=? WHERE id=?").run(paymentDay,paymentRef,old.id);audit(db,a,'delivery_fuel_paid',old.id);return {ok:true};
   });
  }
  const day=date(data.day),route=text(data.route,'delivery area / route',180),vehicle=text(data.vehicle??'','vehicle or transport',80,false),amount=money(data.amount,'delivery fuel amount'),reference=text(data.reference??'','bilty / receipt reference',180,false),request=text(data.requestId,'request ID',80),settlement=data.settlement;
  const raw=data.distance??'';let distance=null;if(raw!==''){if(typeof raw!=='string'||!/^\d{1,5}(\.\d{1,3})?$/.test(raw))fail(400,'Invalid distance.');const [km,frac='']=raw.split('.');distance=Number(km)*1000+Number(frac.padEnd(3,'0'));}
  if(!amount||day>today()||!['separate','salary'].includes(settlement))fail(400,'Invalid delivery fuel expense.');employed(e,day);
  const paidDay=settlement==='separate'?date(data.paidDay||day):null,paymentRef=settlement==='separate'?text(data.paymentRef,'payment reference',200):null;
  if(paidDay&&(paidDay<day||paidDay>today()))fail(400,'Invalid expense payment date.');
  return tx(db,()=>{const old=db.prepare('SELECT * FROM hr_delivery_fuel WHERE request_id=?').get(request);if(old){
   // Settlement may later change through the explicit paid action; a creation replay must never add another expense.
   if(old.employee_id!==e.id||old.day!==day||old.route!==route||old.vehicle!==vehicle||old.distance_milli!==distance||old.amount!==amount||old.reference!==reference||!(old.settlement===settlement&&(old.paid_day===paidDay&&old.payment_ref===paymentRef)||settlement==='salary'&&old.settlement==='separate'))fail(409,'Request ID already used.');return {ok:true,replayed:true};}
   financialUnlocked(db,e.id,day);
   const r=db.prepare('INSERT INTO hr_delivery_fuel(employee_id,branch_id,day,route,vehicle,distance_milli,amount,reference,settlement,paid_day,payment_ref,actor_id,request_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(e.id,e.branch_id,day,route,vehicle,distance,amount,reference,settlement,paidDay,paymentRef,a.id,request);
   audit(db,a,'delivery_fuel_recorded',r.lastInsertRowid);return {ok:true};
  });
 }
 if(area==='whatsapp'){
  finance(a,e);
  if(method==='GET'){const c=db.prepare('SELECT number,consent,updated_at FROM hr_whatsapp_contacts WHERE employee_id=?').get(e.id);return {contact:c||null};}
  owner(a);const number=text(data.number,'WhatsApp number',16);if(!/^\+[1-9]\d{7,14}$/.test(number)||typeof data.consent!=='boolean'||data.confirm!==true)fail(400,'Enter an international +country-code number and confirm recipient verification.');
  return tx(db,()=>{db.prepare('INSERT INTO hr_whatsapp_contacts VALUES(?,?,?,?,?) ON CONFLICT(employee_id) DO UPDATE SET number=excluded.number,consent=excluded.consent,verified_by=excluded.verified_by,updated_at=excluded.updated_at').run(e.id,number,data.consent?1:0,a.id,now());audit(db,a,'whatsapp_contact_updated',e.id);return {ok:true};});
 }
 if(area==='payroll'){
  finance(a,e);
  if(method==='GET'&&key){const p=db.prepare('SELECT * FROM hr_payroll WHERE id=? AND employee_id=?').get(Number(key),e.id);if(!p)fail(404,'Salary slip not found.');return {slip:{...JSON.parse(p.snapshot),id:p.id,created_at:p.created_at,paid_at:p.paid_at,payment_ref:p.payment_ref}};}
  if(method==='GET')return {slips:db.prepare("SELECT p.id,p.month,p.net,COALESCE(json_extract(p.snapshot,'$.total_payment'),p.net) total_payment,p.paid_at,p.payment_ref,o.status whatsapp_status FROM hr_payroll p LEFT JOIN hr_whatsapp_outbox o ON o.payroll_id=p.id WHERE p.employee_id=? ORDER BY p.month DESC").all(e.id)};
  owner(a);
  if(action==='whatsapp'){return tx(db,()=>{const p=db.prepare('SELECT * FROM hr_payroll WHERE id=? AND employee_id=?').get(Number(key),e.id);if(!p?.paid_at)fail(409,'Record salary payment before sending the slip.');return {ok:true,whatsappQueueId:enqueueWhatsApp(db,a,e,p.id,true)};});}
  if(action==='paid'){return tx(db,()=>{const p=db.prepare('SELECT * FROM hr_payroll WHERE id=? AND employee_id=?').get(Number(key),e.id);if(!p)fail(404,'Salary slip not found.');if(p.paid_at)fail(409,'Payment already recorded.');const ref=text(data.reference,'payment reference',200);db.prepare('UPDATE hr_payroll SET paid_at=?,payment_ref=? WHERE id=?').run(now(),ref,p.id);audit(db,a,'salary_paid',p.id);return {ok:true,whatsappQueueId:enqueueWhatsApp(db,a,e,p.id)};});}
  const m=month(data.month);
  return tx(db,()=>{if(db.prepare('SELECT 1 FROM hr_payroll WHERE employee_id=? AND month>=?').get(e.id,m))fail(409,'Payroll already exists or later payroll finalized.');const slip=payroll(db,e,m,data);const quote=createHash('sha256').update(JSON.stringify(slip)).digest('hex');if(key==='preview')return {slip,quote};if(data.confirm!==true||data.quote!==quote)fail(409,'Review current payroll preview before finalization.');const r=db.prepare('INSERT INTO hr_payroll(employee_id,month,snapshot,net,advance_recovery,loan_recovery,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)').run(e.id,m,JSON.stringify(slip),slip.net,slip.advance_recovery,0,a.id,now());audit(db,a,'salary_finalized',r.lastInsertRowid);return {slip:{...slip,id:r.lastInsertRowid}};});
 }
 fail(404,'Not found.');
}
