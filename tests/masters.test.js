import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDb,hashPassword,verifyPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';

test('migrate 0.1 database without losing IDs, sessions or consignments',()=>{
 const dir=mkdtempSync(join(tmpdir(),'timex-legacy-'));const path=join(dir,'legacy.sqlite');
 try{
 const legacy=new DatabaseSync(path);legacy.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE branches(id INTEGER PRIMARY KEY,code TEXT UNIQUE NOT NULL,name TEXT NOT NULL);
 CREATE TABLE employees(id TEXT PRIMARY KEY,name TEXT NOT NULL,password_hash TEXT NOT NULL,otp_destination TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('owner','employee')),branch_id INTEGER REFERENCES branches(id),active INTEGER NOT NULL DEFAULT 1);
 CREATE TABLE sessions(token_hash TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), expires INTEGER NOT NULL);
 CREATE TABLE consignments(id INTEGER PRIMARY KEY, bilty_no INTEGER UNIQUE NOT NULL, branch_id INTEGER NOT NULL REFERENCES branches(id), booked_on TEXT NOT NULL, destination TEXT NOT NULL, nag INTEGER NOT NULL, weight_grams INTEGER NOT NULL, amount_paise INTEGER NOT NULL, status TEXT NOT NULL);
 INSERT INTO branches VALUES(3,'RPR','Raipur');
 INSERT INTO employees VALUES('TX-000012','Legacy employee','hash','old@example.com','employee',3,1);
 INSERT INTO sessions VALUES('legacy-session','TX-000012',100);
 INSERT INTO consignments VALUES(1,55,3,'2026-12-16','Jabalpur',5,1000,50000,'Booked');`);legacy.close();
 let db=openDb(path);assert.equal(db.prepare('PRAGMA user_version').get().user_version,33);
 assert.equal(db.prepare("SELECT role FROM employees WHERE id='TX-000012'").get().role,'staff');
 assert.equal(db.prepare('SELECT last_number FROM employee_sequence').get().last_number,12);
 assert.equal(db.prepare('SELECT active FROM branches WHERE id=3').get().active,1);
 assert.equal(db.prepare('SELECT employee_id FROM sessions').get().employee_id,'TX-000012');
 assert.equal(db.prepare('SELECT bilty_no FROM consignments').get().bilty_no,55);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
 db.close();db=openDb(path);assert.equal(db.prepare('SELECT COUNT(*) n FROM employees').get().n,1);db.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('migrate v4 received manifest to v5 receipt without changing bilty or manifest number',()=>{
 const dir=mkdtempSync(join(tmpdir(),'timex-v4-')),path=join(dir,'old.sqlite');
 try{
  let db=openDb(path);db.exec(`INSERT INTO branches(id,code,name) VALUES(1,'A','Origin'),(2,'B','Destination');
   INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES('OWNER','Owner','hash','owner@example.com','owner');
   INSERT INTO consignments(id,bilty_no,branch_id,booked_on,destination,nag,weight_grams,amount_paise,status) VALUES(1,71,1,'2026-12-16','Destination',4,1000,50000,'In transit');
   INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'MP00TEST','Truck',10000);
   INSERT INTO manifests(id,manifest_no,origin_branch_id,destination_branch_id,vehicle_id,vehicle_registration,capacity_grams,origin_name,destination_name,driver_name,driver_phone,remarks,created_by,created_at,status) VALUES(1,12,1,2,1,'MP00TEST',10000,'Origin','Destination','Driver','','','OWNER','2026-12-16','Received');
   INSERT INTO manifest_items(id,manifest_id,consignment_id,bilty_no,nag,weight_grams,goods,destination,consignor_name,consignee_name,payment_mode,amount_paise,inscan_at) VALUES(1,1,1,71,4,1000,'Boxes','Destination','A','B','PAID',50000,'2026-12-16');
   DROP TABLE security_audit; DROP TABLE hr_delivery_fuel; DROP TABLE hr_whatsapp_outbox; DROP TABLE hr_whatsapp_contacts; DROP TABLE hr_fuel; DROP TABLE hr_recoveries; DROP TABLE hr_payroll; DROP TABLE hr_balances; DROP TABLE hr_salary; DROP TABLE hr_leave; DROP TABLE hr_attendance; DROP TABLE hr_documents; DROP TABLE hr_joining; ALTER TABLE booking_details DROP COLUMN credit_pricing_pending; ALTER TABLE booking_details DROP COLUMN credit_rate_snapshot; ALTER TABLE booking_details DROP COLUMN credit_party_id; DROP TABLE credit_rates; DROP TABLE invoice_allocations; DROP TABLE freight_invoice_items; DROP TABLE freight_invoices; DROP TABLE invoice_sequences; DROP TABLE gst_profiles; DROP TABLE account_entries; DROP TABLE account_vouchers; DROP TABLE account_ledgers; DROP TABLE delivery_records; DROP TABLE shipment_receipts; PRAGMA user_version=4;`);db.close();
  db=openDb(path);assert.equal(db.prepare('PRAGMA user_version').get().user_version,33);
  assert.equal(db.prepare('SELECT received_nag FROM shipment_receipts').get().received_nag,4);
  assert.equal(db.prepare('SELECT bilty_no FROM consignments').get().bilty_no,71);
  assert.equal(db.prepare('SELECT manifest_no FROM manifests').get().manifest_no,12);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
  db.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('branch and employee masters, sequential IDs, role permissions, mandatory password rotation and revocation',async t=>{
 const db=openDb(':memory:');
 db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES(?,?,?,?,'owner')").run('OWNER','Owner',hashPassword('StrongOwner123'),'owner@example.com');
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 const login=async(id,password)=>{const r=await req('login',{employeeId:id,password});assert.equal(r.status,200,JSON.stringify(r.data));const v=await req('verify',{challenge:r.data.challenge,code:otp});assert.equal(v.status,200);return v.cookie;};
 const change=async(cookie,currentPassword,newPassword)=>{const r=await req('account/password',{currentPassword,newPassword},cookie);assert.equal(r.status,200,JSON.stringify(r.data));};
 const branch=(code,name,active=true)=>({code,name,city:name,state:'Madhya Pradesh',address:'',phone:'',active});
 const employee=(name,role,branchId,active=true)=>({name,role,branchId,active,designation:'Operations',joiningDate:'2026-12-16',otpDestination:name.toLowerCase().replaceAll(' ','')+'@example.com',password:'TempPassword123'});
 const owner=await login('OWNER','StrongOwner123');
 assert.equal((await req('branches')).status,401);
 let r=await req('branches',branch('JBP','Jabalpur'),owner);assert.equal(r.status,200);const a=r.data.branch.id;
 assert.equal((await req('branches',branch('jbp','Duplicate'),owner)).status,409);
 r=await req('branches',branch('SHD','Shahdol'),owner);const b=r.data.branch.id;assert.equal(r.status,200);
 assert.equal((await req('branches',branch('BAD',''),owner)).status,400);
 r=await req('employees',employee('Admin A','admin',a),owner);assert.equal(r.status,200,JSON.stringify(r.data));const adminId=r.data.employee.id;assert.equal(adminId,'TX-000001');assert.equal(r.data.employee.password_hash,undefined);
 r=await req('employees',employee('Staff B','staff',b),owner);assert.equal(r.status,200);const staffB=r.data.employee.id;assert.equal(staffB,'TX-000002');
 assert.equal((await req('employees',employee('Fake Owner','owner',a),owner)).status,400);
 assert.equal((await req('branches/'+a,branch('JBP','Jabalpur',false),owner)).status,409);
 let admin=await login(adminId,'TempPassword123');
 assert.equal((await req('me',undefined,admin)).data.employee.must_change_password,1);
 assert.equal((await req('dashboard',undefined,admin)).status,403);
 assert.equal((await req('employees',undefined,admin)).status,403);
 await change(admin,'TempPassword123','AdminPersonal123');assert.equal((await req('me',undefined,admin)).status,401);
 admin=await login(adminId,'AdminPersonal123');
 assert.equal((await req('branches',undefined,admin)).data.branches.length,1);
 assert.equal((await req('branches',branch('XX','Other'),admin)).status,403);
 assert.equal((await req('branches/'+a,branch('JBP','Modified'),admin)).status,403);
 assert.equal((await req('employees',employee('Admin 2','admin',a),admin)).status,403);
 assert.equal((await req('employees',employee('Outside','staff',b),admin)).status,403);
 r=await req('employees',employee('Staff A','staff',a),admin);assert.equal(r.status,200);const staffA=r.data.employee.id;assert.equal(staffA,'TX-000003');
 r=await req('employees',undefined,admin);assert.deepEqual(r.data.employees.map(e=>e.id),[staffA]);
 const parallel=await Promise.all([req('employees',employee('Extra 1','staff',a),admin),req('employees',employee('Extra 2','staff',a),admin)]);assert.deepEqual(parallel.map(x=>x.data.employee.id).sort(),['TX-000004','TX-000005']);
 assert.equal((await req('employees/'+staffB,employee('Modified','staff',a),admin)).status,403);
 assert.equal((await req('employees/'+adminId,employee('Self','staff',a),admin)).status,403);
 assert.equal((await req('employees/'+staffA,employee('Staff A','admin',a),admin)).status,403);
 assert.equal((await req('employees/'+staffA,employee('Staff A','staff',b),admin)).status,403);
 assert.equal((await req('employees/'+staffB+'/reset-password',{password:'NewPassword123'},admin)).status,403);
 assert.equal((await req('employees/OWNER/reset-password',{password:'NewPassword123'},owner)).status,403);
 let staff=await login(staffA,'TempPassword123');await change(staff,'TempPassword123','StaffPersonal123');staff=await login(staffA,'StaffPersonal123');
 assert.equal((await req('dashboard',undefined,staff)).status,200);
 assert.equal((await req('dashboard?branch='+b,undefined,staff)).status,403);
 assert.equal((await req('employees',undefined,staff)).status,403);
 assert.equal((await req('employees',employee('Unauthorized','staff',a),staff)).status,403);
 assert.equal((await req('branches',undefined,staff)).status,403);
 assert.equal((await req('branches/'+a,branch('JBP','Unallowed'),staff)).status,403);
 r=await req('employees/'+staffA,employee('Transferred','staff',b),owner);assert.equal(r.status,200);
 assert.equal((await req('dashboard',undefined,staff)).status,401);
 staff=await login(staffA,'StaffPersonal123');assert.equal((await req('dashboard',undefined,staff)).data.branches[0].id,b);
 r=await req('employees/'+staffA+'/reset-password',{password:'NewPassword123'},owner);assert.equal(r.status,200);
 assert.equal((await req('me',undefined,staff)).status,401);
 staff=await login(staffA,'NewPassword123');assert.equal((await req('dashboard',undefined,staff)).status,403);
 await change(staff,'NewPassword123','StaffChanged123');staff=await login(staffA,'StaffChanged123');
 r=await req('employees/'+staffA,employee('Transferred','staff',b,false),owner);assert.equal(r.status,200);
 assert.equal((await req('me',undefined,staff)).status,401);
 assert.equal((await req('login',{employeeId:staffA,password:'StaffChanged123'})).status,401);
 r=await req('employees/'+staffB,employee('Staff B','staff',b,false),owner);assert.equal(r.status,200);
 r=await req('branches/'+b,branch('SHD','Shahdol',false),owner);assert.equal(r.status,200);assert.equal(r.data.branch.active,0);
 assert.equal((await req('employees',employee('Inactive Branch','staff',b),owner)).status,409);
 assert.equal((await req('employees/'+staffB,employee('Staff B','staff',b,true),owner)).status,409);
 assert.equal((await req('employees/'+staffB,employee('Staff B','staff',a,true),owner)).status,200);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM master_audit').get().n>10,true);
 assert.equal(db.prepare('SELECT last_number FROM employee_sequence').get().last_number,5);
 assert.equal(verifyPassword('StaffChanged123',db.prepare('SELECT password_hash FROM employees WHERE id=?').get(staffA).password_hash),true);
});
