import {revoke} from './masters.js';
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const validDate=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)fail(400,'Invalid audit date.');return v;};
export function securityAudit(db,actor,action,target,outcome='success'){
 db.prepare('INSERT INTO security_audit(actor_id,action,target,outcome,occurred_at) VALUES(?,?,?,?,?)').run(actor||null,action,String(target),outcome,new Date().toISOString());
}
export function requireOwner(a){if(a.role!=='owner'||a.must_change_password)fail(403,'Owner-only security access.');}
const sources=['security','master','manifest','delivery','account'];
export function securityRoutes(db,a,path,method,data,url){
 requireOwner(a);
 if(path==='/api/security/sessions'&&method==='GET'){
  return {employees:db.prepare('SELECT e.id,e.name,e.role,e.active,b.code branch,COUNT(s.token_hash) active_sessions,MAX(s.expires) latest_expiry FROM employees e LEFT JOIN branches b ON b.id=e.branch_id LEFT JOIN sessions s ON s.employee_id=e.id AND s.expires>? GROUP BY e.id ORDER BY e.name').all(Date.now())};
 }
 if(path==='/api/security/sessions/revoke'&&method==='POST'){
  const id=data.employeeId;if(typeof id!=='string'||!id||id.length>80||data.confirm!==true)fail(400,'Confirm session revocation.');
  if(id===a.id)fail(409,'Use sign out or change password to revoke your own sessions.');
  if(!db.prepare('SELECT 1 FROM employees WHERE id=?').get(id))fail(404,'Employee not found.');
  db.exec('BEGIN IMMEDIATE');try{revoke(db,id);securityAudit(db,a.id,'sessions_revoked',id);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}return {ok:true};
 }
 if(path==='/api/security/audit'&&method==='GET'){
  const from=validDate(url.searchParams.get('from')||today()),to=validDate(url.searchParams.get('to')||today()),source=url.searchParams.get('source')||'';
  if(to<from||(Date.parse(to)-Date.parse(from))/86400000>365)fail(400,'Select a date range up to 366 days.');
  if(source&&!sources.includes(source))fail(400,'Invalid audit source.');
  const raw=url.searchParams.get('page')||'1',page=Number(raw);if(!/^\d+$/.test(raw)||!Number.isSafeInteger(page)||page<1||page>101)fail(400,'Invalid audit page.');
  // Identifiers and operation types only. No password, OTP, session token/hash, financial amount or uploaded data.
  const result=db.prepare(`WITH events AS (
   SELECT 'security' source,id,actor_id actor,action,target,outcome,occurred_at FROM security_audit
   UNION ALL SELECT 'master',id,actor_id,action,entity||':'||target_id,'recorded',occurred_at FROM master_audit
   UNION ALL SELECT 'manifest',id,actor_id,event,'manifest:'||manifest_id||CASE WHEN item_id IS NULL THEN '' ELSE ' item:'||item_id END,'recorded',occurred_at FROM manifest_events
   UNION ALL SELECT 'delivery',consignment_id,actor_id,'delivered','consignment:'||consignment_id,'recorded',delivered_at FROM delivery_records
   UNION ALL SELECT 'account',id,created_by,kind,'voucher:'||id,'recorded',created_at FROM account_vouchers
  ) SELECT source,id,actor,action,target,outcome,occurred_at FROM events WHERE date(occurred_at,'+05:30') BETWEEN ? AND ?${source?' AND source=?':''} ORDER BY occurred_at DESC,source,id DESC LIMIT 101 OFFSET ?`).all(from,to,...(source?[source]:[]),(page-1)*100);
  return {events:result.slice(0,100),hasMore:result.length>100,page,from,to,today:today()};
 }
 fail(404,'Not found.');
}
