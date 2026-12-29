import {locationKey} from '../../../../packages/shared/src/location-scope.js';
import {hashPassword, verifyPassword} from '../../../../packages/db/src/db.js';
import {validPair} from '../services/otp-contacts.js';
const fail=(status,message)=>Object.assign(new Error(message),{status});
const denied=()=>{throw fail(403,'You do not have permission for this action.');};
const now=()=>new Date().toISOString();
function clean(value,label,max,required=false){
  if(typeof value!=='string')throw fail(400,label+' must be text.');
  const v=value.trim();
  if(v.length>max||(required&&!v)||/[\u0000-\u001F\u007F]/.test(v))throw fail(400,'Invalid '+label+'.');
  return v;
}
function requiredPassword(value){if(typeof value!=='string'||value.length<12||value.length>512)throw fail(400,'Password must contain 12–512 characters.');return value;}
function flag(value){if(typeof value!=='boolean')throw fail(400,'Active status is required.');return Number(value);}
function date(value){if(value==='')return value;if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw fail(400,'Invalid joining date.');const d=new Date(value+'T00:00:00Z');if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==value)throw fail(400,'Invalid joining date.');return value;}
function tx(db,work){db.exec('BEGIN IMMEDIATE');try{const result=work();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
const branchFields='id,code,name,city,state,address,phone,active';
const employeeFields='e.id,e.name,e.role,e.branch_id,e.active,e.otp_destination,e.otp_secondary,e.designation,e.joining_date,e.created_at,e.must_change_password,e.accountant_all_branches,b.code branch_code,b.name branch_name,EXISTS(SELECT 1 FROM employee_location_scopes ls WHERE ls.employee_id=e.id) location_restricted,(SELECT COALESCE(json_group_array(location_name),\'[]\') FROM employee_allowed_locations ll WHERE ll.employee_id=e.id) allowed_locations_json';
const employeesQuery='SELECT '+employeeFields+' FROM employees e LEFT JOIN branches b ON b.id=e.branch_id';
export function accessible(user){return Boolean(user && user.active && (user.role==='owner'||(user.branch_id!==null&&user.branch_active===1)));}
export function revoke(db,id){db.prepare('DELETE FROM sessions WHERE employee_id=?').run(id);db.prepare('DELETE FROM challenges WHERE employee_id=?').run(id);}
function audit(db,actor,action,entity,target){db.prepare('INSERT INTO master_audit(actor_id,action,entity,target_id,occurred_at) VALUES(?,?,?,?,?)').run(actor.id,action,entity,String(target),now());}
function manager(actor){if(!['owner','admin'].includes(actor.role))denied();}
function owner(actor){if(actor.role!=='owner')denied();}
function targetEmployee(db,actor,id){manager(actor);const emp=db.prepare('SELECT * FROM employees WHERE id=?').get(id);if(!emp)throw fail(404,'Employee not found.');if(emp.role==='owner'||(actor.role==='admin'&&(emp.role!=='staff'||emp.branch_id!==actor.branch_id)))denied();return emp;}
function employeeData(db,actor,data){
  const name=clean(data.name,'employee name',100,true), contact=clean(data.otpDestination,'registered OTP contact',150,true);
  const alternate=clean(data.otpSecondary??'','alternate OTP contact',150);
  if(!validPair(contact,alternate))throw fail(400,'Enter a valid registered email or international phone; optional alternate must use the other channel.');
  const role=data.role;if(!['admin','staff','accountant'].includes(role))throw fail(400,'Role must be Admin, Staff or Accountant.');
  if(data.accountantAllBranches!==undefined&&typeof data.accountantAllBranches!=='boolean')throw fail(400,'Invalid accountant branch scope.');
  const allBranches=Number(role==='accountant'&&data.accountantAllBranches===true);
  const branchId=data.branchId;if(!Number.isSafeInteger(branchId)||branchId<=0)throw fail(400,'Select a branch.');
  if(actor.role==='admin'&&(role!=='staff'||branchId!==actor.branch_id||data.accountantAllBranches===true))denied();
  const branch=db.prepare('SELECT active FROM branches WHERE id=?').get(branchId);
  if(!branch)throw fail(400,'Branch not found.');
  const active=flag(data.active);
  if(active&&!branch.active)throw fail(409,'An active employee must belong to an active branch.');
  return {name,contact,alternate,role,branchId,active,allBranches,designation:clean(data.designation??'','designation',100),joiningDate:date(data.joiningDate??'')};
}
function locationData(db,actor,data,v,emp){
 const existing=emp?db.prepare('SELECT branch_id FROM employee_location_scopes WHERE employee_id=?').get(emp.id):null;
 const provided=data.locationMode!==undefined||data.allowedLocations!==undefined;
 if(provided)owner(actor);
 if(!provided){
  if(existing&&(emp.branch_id!==v.branchId||emp.role!==v.role))throw fail(409,'Owner must explicitly review location permissions when changing role or branch.');
  return null;
 }
 if(!['branch','selected'].includes(data.locationMode))throw fail(400,'Select branch-wide or selected location access.');
 if(!Array.isArray(data.allowedLocations)||data.allowedLocations.length>200)throw fail(400,'Provide a list of up to 200 locations.');
 if(data.locationMode==='selected'&&!['staff','admin'].includes(v.role))throw fail(400,'Selected location access is for operational employees only.');
 if(data.locationMode==='branch'&&data.allowedLocations.length)throw fail(400,'Branch-wide access must not contain selected locations.');
 const locations=new Map();
 for(const raw of data.allowedLocations){
  const name=clean(raw,'location',120,true),key=locationKey(name);
  if(!key||locations.has(key))throw fail(400,'Duplicate or invalid location.');
  locations.set(key,name);
 }
 return {branchId:v.branchId,selected:data.locationMode==='selected',locations};
}
function saveLocation(db,actor,id,scope){
 if(!scope)return;
 db.prepare('DELETE FROM employee_location_scopes WHERE employee_id=?').run(id);
 if(scope.selected){
  db.prepare('INSERT INTO employee_location_scopes VALUES(?,?)').run(id,scope.branchId);
  for(const [key,name] of scope.locations)db.prepare('INSERT INTO employee_allowed_locations VALUES(?,?,?)').run(id,key,name);
 }
 revoke(db,id);audit(db,actor,'location_scope_changed','employee',id);
}
function branchData(data){return {name:clean(data.name,'branch name',100,true),city:clean(data.city??'','city',80,true),state:clean(data.state??'','state',80,true),address:clean(data.address??'','address',250),phone:clean(data.phone??'','phone',40),active:flag(data.active)};}
export function masterRoutes(db,actor,path,method,data){
  if(path==='/api/account/password'&&method==='POST'){
    const current=data.currentPassword;if(typeof current!=='string'||!current||current.length>512)throw fail(400,'Enter your current password.');const pass=requiredPassword(data.newPassword);
    if(current===pass)throw fail(400,'New password must be different.');
    return tx(db,()=>{const old=db.prepare('SELECT password_hash FROM employees WHERE id=?').get(actor.id);if(!verifyPassword(data.currentPassword,old.password_hash))throw fail(403,'Current password is incorrect.');db.prepare('UPDATE employees SET password_hash=?,must_change_password=0 WHERE id=?').run(hashPassword(pass),actor.id);revoke(db,actor.id);audit(db,actor,'password_changed','employee',actor.id);return {ok:true};});
  }
  if(actor.must_change_password)throw fail(403,'Change your temporary password first.');
  if(path==='/api/branches'&&method==='GET'){
    manager(actor);return {branches:actor.role==='owner'?db.prepare('SELECT '+branchFields+' FROM branches ORDER BY name,code').all():db.prepare('SELECT '+branchFields+' FROM branches WHERE id=?').all(actor.branch_id)};
  }
  if(path==='/api/branches'&&method==='POST'){
    owner(actor);const code=clean(data.code,'branch code',12,true).toUpperCase();
    if(!/^[A-Z][A-Z0-9-]{1,11}$/.test(code))throw fail(400,'Branch code must be 2–12 uppercase letters, numbers or hyphens, starting with a letter.');
    const b=branchData(data);
    return tx(db,()=>{if(db.prepare('SELECT id FROM branches WHERE UPPER(code)=?').get(code))throw fail(409,'Branch code already exists.');const result=db.prepare('INSERT INTO branches(code,name,city,state,address,phone,active) VALUES(?,?,?,?,?,?,?)').run(code,b.name,b.city,b.state,b.address,b.phone,b.active);audit(db,actor,'created','branch',result.lastInsertRowid);return {branch:db.prepare('SELECT '+branchFields+' FROM branches WHERE id=?').get(result.lastInsertRowid)};});
  }
  const branchMatch=/^\/api\/branches\/(\d+)$/.exec(path);
  if(branchMatch&&method==='POST'){
    owner(actor);const id=Number(branchMatch[1]),b=branchData(data);
    return tx(db,()=>{if(!db.prepare('SELECT id FROM branches WHERE id=?').get(id))throw fail(404,'Branch not found.');if(!b.active&&db.prepare("SELECT id FROM manifests WHERE (origin_branch_id=? OR destination_branch_id=?) AND status IN('Draft','Loading','Dispatched') LIMIT 1").get(id,id))throw fail(409,'Complete or cancel open manifests before deactivating this branch.');if(!b.active&&db.prepare("SELECT i.id FROM manifest_items i JOIN manifests m ON m.id=i.manifest_id JOIN consignments c ON c.id=i.consignment_id JOIN shipment_receipts r ON r.item_id=i.id WHERE m.destination_branch_id=? AND i.released=0 AND c.status<>'Delivered' AND (r.resolved_received IS NULL OR r.resolved_received>0) LIMIT 1").get(id))throw fail(409,'Complete pending deliveries and exceptions before deactivating this branch.');if(!b.active&&db.prepare('SELECT id FROM employees WHERE branch_id=? AND active=1 LIMIT 1').get(id))throw fail(409,'Transfer or deactivate active employees before deactivating this branch.');db.prepare('UPDATE branches SET name=?,city=?,state=?,address=?,phone=?,active=? WHERE id=?').run(b.name,b.city,b.state,b.address,b.phone,b.active,id);audit(db,actor,'updated','branch',id);return {branch:db.prepare('SELECT '+branchFields+' FROM branches WHERE id=?').get(id)};});
  }
  if(path==='/api/employees'&&method==='GET'){
    manager(actor);return {employees:actor.role==='owner'?db.prepare(employeesQuery+' ORDER BY e.id').all():db.prepare(employeesQuery+" WHERE e.branch_id=? AND e.role='staff' ORDER BY e.id").all(actor.branch_id)};
  }
  if(path==='/api/employees'&&method==='POST'){
    manager(actor);const passwordHash=hashPassword(requiredPassword(data.password));
    return tx(db,()=>{const v=employeeData(db,actor,data),location=locationData(db,actor,data,v,null);let id;
      do{const {last_number:n}=db.prepare('UPDATE employee_sequence SET last_number=last_number+1 WHERE id=1 RETURNING last_number').get();id='TX-'+String(n).padStart(6,'0');}while(db.prepare('SELECT id FROM employees WHERE id=?').get(id));
      db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,otp_secondary,role,branch_id,active,designation,joining_date,created_at,must_change_password,accountant_all_branches) VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?)').run(id,v.name,passwordHash,v.contact,v.alternate,v.role,v.branchId,v.active,v.designation,v.joiningDate,now(),v.allBranches);
      saveLocation(db,actor,id,location);audit(db,actor,'created','employee',id);return {employee:db.prepare(employeesQuery+' WHERE e.id=?').get(id)};});
  }
  const employeeMatch=/^\/api\/employees\/([^/]+)(\/reset-password)?$/.exec(path);
  if(employeeMatch&&method==='POST'){
    let id;try{id=decodeURIComponent(employeeMatch[1]);}catch{throw fail(400,'Invalid employee ID.');}if(id.length>80)throw fail(400,'Invalid employee ID.');
    return tx(db,()=>{const emp=targetEmployee(db,actor,id);
      if(employeeMatch[2]){
        const hash=hashPassword(requiredPassword(data.password));db.prepare('UPDATE employees SET password_hash=?,must_change_password=1 WHERE id=?').run(hash,id);revoke(db,id);audit(db,actor,'password_reset','employee',id);return {ok:true};
      }
      const v=employeeData(db,actor,{...data,otpSecondary:data.otpSecondary??emp.otp_secondary,accountantAllBranches:data.accountantAllBranches??Boolean(emp.accountant_all_branches)}),location=locationData(db,actor,data,v,emp);db.prepare('UPDATE employees SET name=?,otp_destination=?,otp_secondary=?,role=?,branch_id=?,active=?,designation=?,joining_date=?,accountant_all_branches=? WHERE id=?').run(v.name,v.contact,v.alternate,v.role,v.branchId,v.active,v.designation,v.joiningDate,v.allBranches,id);
      if(emp.role!==v.role||emp.branch_id!==v.branchId||!v.active)db.prepare('DELETE FROM hr_attendance_grants WHERE supervisor_id=? OR employee_id=?').run(id,id);
      // Role, branch, login contact and activation changes invalidate existing credentials.
      if(emp.role!==v.role||emp.branch_id!==v.branchId||emp.otp_destination!==v.contact||emp.otp_secondary!==v.alternate||emp.active!==v.active||emp.accountant_all_branches!==v.allBranches)revoke(db,id);
      saveLocation(db,actor,id,location);audit(db,actor,'updated','employee',id);return {employee:db.prepare(employeesQuery+' WHERE e.id=?').get(id)};});
  }
  throw fail(404,'Not found.');
}
