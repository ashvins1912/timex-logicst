import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';

test('TimeX attendance excludes Sundays, pays Present + Leave, fixed salary and WDN rest are precise',async t=>{
 const db=openDb(':memory:');db.exec("INSERT INTO branches(id,code,name) VALUES(1,'HUB','Hub'),(2,'OTHER','Other')");
 const pw='StrongTestPassword123',hash=hashPassword(pw),insert=db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,designation,joining_date) VALUES(?,?,?,?,?,?,?,'2025-01-01')");
 insert.run('OWNER','Owner',hash,'owner@example.com','owner',null,'OWNER');
 insert.run('STAFF','Synthetic staff',hash,'staff@example.com','staff',1,'HELPER');
 insert.run('DRIVER','Synthetic driver',hash,'driver@example.com','staff',1,'DRIVER');
 insert.run('FIXED','Synthetic fixed salary',hash,'fixed@example.com','staff',1,'OTHER');
 insert.run('REMOTE','Remote staff',hash,'remote@example.com','staff',2,'HELPER');
 insert.run('LIMITED','Selected manager',hash,'limited@example.com','admin',1,'INCHARGE');
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 const a=await req('login',{employeeId:'OWNER',password:pw});const b=await req('verify',{challenge:a.data.challenge,code:otp});assert.equal(b.status,200);const owner=b.cookie;
 const p=(id,area)=>'hr/employees/'+id+'/'+area;
 const mark=(id,from,to,status,extra={})=>req(p(id,'attendance'),{from,to,status,...extra},owner);
 const summary=id=>req(p(id,'attendance?month=2025-12'),undefined,owner);
 const full=await mark('STAFF','2025-12-01','2025-12-31','absent');assert.equal(full.status,200);assert.equal(full.data.savedDays,27);assert.equal(full.data.excludedSundays,4);
 assert.equal((await mark('STAFF','2025-12-07','2025-12-07','present')).status,400);
 assert.equal((await mark('STAFF','2025-12-01','2025-12-01','half')).status,400);
 const eligible=(await summary('STAFF')).data.workingDates;assert.equal(eligible.length,27);assert.ok(!eligible.includes('2025-12-07'));
 for(const d of eligible.slice(0,14))assert.equal((await mark('STAFF',d,d,'present')).status,200);
 for(const d of eligible.slice(14,16)){
  assert.equal((await mark('STAFF',d,d,'paid_leave')).status,400);
  assert.equal((await mark('STAFF',d,d,'paid_leave',{note:'Personal reason'})).status,200);
 }
 // Preserve historical Sunday rows, but exclude them from payroll and the visible calendar.
 db.prepare('INSERT INTO hr_attendance VALUES(?,?,?,?,?,?)').run('STAFF','2025-12-07','present','legacy Sunday','OWNER','2025-12-07T09:00:00Z');
 const s=(await summary('STAFF')).data;assert.deepEqual(s.counts,{present:14,leave:2,absent:11,legacy:0});assert.equal(s.paidHalfDays,32);assert.equal(s.missing.length,0);assert.equal(s.attendance.length,27);
 assert.equal((await req(p('STAFF','salary'),{month:'2025-12',basic:'6000',calculationMode:'attendance'},owner)).status,200);
 const r=await req(p('STAFF','payroll/preview'),{month:'2025-12'},owner);assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.slip.working_days,27);assert.equal(r.data.slip.paid_days,16);assert.equal(r.data.slip.basic,355556);
 assert.equal((await req(p('FIXED','salary'),{month:'2025-12',basic:'30000',calculationMode:'fixed'},owner)).status,200);
 const fixed=await req(p('FIXED','payroll/preview'),{month:'2025-12'},owner);assert.equal(fixed.status,200);assert.equal(fixed.data.slip.net,3000000);assert.equal(fixed.data.slip.salary_mode,'fixed');
 const wd={route:'WDN Route',openingTime:'07:30',closingTime:'23:00'};
 assert.equal((await mark('STAFF','2025-12-05','2025-12-05','present',wd)).status,400);
 assert.equal((await mark('DRIVER','2025-12-05','2025-12-05','present',{route:'Local',closingTime:'15:00'})).status,400);
 const first=await mark('DRIVER','2025-12-05','2025-12-05','present',wd);assert.equal(first.status,200,JSON.stringify(first.data));assert.match(first.data.rest,/Rest/);
 const get=d=>(db.prepare('SELECT h.status,h.note,s.route,s.opening_time,s.closing_time,s.rest_from_day FROM hr_attendance h LEFT JOIN hr_attendance_shifts s USING(employee_id,day) WHERE h.employee_id=? AND h.day=?').get('DRIVER',d));
 assert.equal(get('2025-12-05').opening_time,'07:30');assert.equal(get('2025-12-05').closing_time,'23:00');assert.equal(get('2025-12-06').status,'present');assert.equal(get('2025-12-06').note,'Rest');assert.equal(get('2025-12-06').rest_from_day,'2025-12-05');
 assert.equal((await mark('DRIVER','2025-12-05','2025-12-05','present',wd)).status,200);assert.equal(get('2025-12-06').rest_from_day,'2025-12-05');
 assert.equal((await mark('DRIVER','2025-12-06','2025-12-06','absent',{note:'Manual'})).status,200);
 assert.equal((await mark('DRIVER','2025-12-05','2025-12-05','present',{route:'Local'})).status,200);assert.equal(get('2025-12-06').status,'absent');
 assert.equal((await mark('DRIVER','2025-12-09','2025-12-09','paid_leave',{note:'Existing'})).status,200);
 assert.equal((await mark('DRIVER','2025-12-08','2025-12-08','present',wd)).status,200);assert.equal(get('2025-12-09').status,'paid_leave');
 assert.equal((await mark('DRIVER','2025-12-10','2025-12-10','present',wd)).status,200);assert.equal(get('2025-12-11').note,'Rest');
 assert.equal((await mark('DRIVER','2025-12-10','2025-12-10','present',{route:'ANU Route'})).status,200);assert.equal(get('2025-12-11'),undefined);
 assert.equal((await mark('DRIVER','2025-12-13','2025-12-13','present',wd)).data.rest,'Sunday excluded');assert.equal(get('2025-12-14'),undefined);

 // Explicit roster grants self + named employee, never branch-wide or financial access.
 async function login(id){const l=await req('login',{employeeId:id,password:pw});assert.equal(l.status,200);const v=await req('verify',{challenge:l.data.challenge,code:otp});assert.equal(v.status,200);return v.cookie;}
 const staffOld=await login('STAFF');
 assert.equal((await req(p('STAFF','attendance'),{from:'2025-11-01',to:'2025-11-01',status:'present'},staffOld)).status,403);
 const grant={supervisorId:'STAFF',employeeIds:['STAFF','DRIVER']};
 assert.equal((await req('hr/attendance-grants',grant,staffOld)).status,403);
 assert.equal((await req('hr/attendance-grants',{...grant,employeeIds:['REMOTE']},owner)).status,403);
 assert.equal((await req('hr/attendance-grants',grant,owner)).status,200);
 assert.equal((await req('me',undefined,staffOld)).status,401);
 let delegated=await login('STAFF');
 const scope=(await req('hr/context',undefined,delegated)).data.employees;
 assert.deepEqual(new Set(scope.map(x=>x.id)),new Set(['STAFF','DRIVER']));
 assert.equal(scope.find(x=>x.id==='DRIVER').attendanceOnly,true);assert.equal(scope.find(x=>x.id==='DRIVER').canMarkAttendance,true);
 assert.equal((await req(p('DRIVER','attendance'),{from:'2025-11-03',to:'2025-11-03',status:'present'},delegated)).status,200);
 assert.equal((await req(p('STAFF','attendance'),{from:'2025-11-01',to:'2025-11-01',status:'present'},delegated)).status,200);
 assert.equal((await req(p('DRIVER','attendance?month=2025-11'),undefined,delegated)).status,200);
 for(const area of ['salary','joining','documents','funds','leave','payroll'])assert.equal((await req(p('DRIVER',area),undefined,delegated)).status,403);
 assert.equal((await req(p('FIXED','attendance?month=2025-12'),undefined,delegated)).status,403);
 db.prepare('INSERT INTO employee_location_scopes VALUES(?,?)').run('LIMITED',1);
 const mgr=await login('LIMITED');assert.equal((await req('hr/context',undefined,mgr)).data.employees.length,1);
 assert.equal((await req(p('DRIVER','attendance?month=2025-11'),undefined,mgr)).status,403);
 assert.equal((await req('hr/attendance-grants',{supervisorId:'LIMITED',employeeIds:['DRIVER']},owner)).status,200);
 assert.equal((await req('me',undefined,mgr)).status,401);
 const mgr2=await login('LIMITED');
 assert.equal((await req(p('DRIVER','attendance?month=2025-11'),undefined,mgr2)).status,200);
 assert.equal((await req(p('DRIVER','salary'),undefined,mgr2)).status,403);
 // Moving the target to another branch invalidates grants in both directions.
 assert.equal((await req('employees/DRIVER',{name:'Synthetic driver',role:'staff',branchId:2,otpDestination:'driver@example.com',active:true,designation:'DRIVER',joiningDate:'2025-01-01'},owner)).status,200);
 assert.equal((await req(p('DRIVER','attendance?month=2025-11'),undefined,delegated)).status,403);
 assert.equal((await req(p('DRIVER','attendance?month=2025-11'),undefined,mgr2)).status,403);
 assert.equal((await req('hr/attendance-grants',{supervisorId:'STAFF',employeeIds:[]},owner)).status,200);
 assert.equal((await req('me',undefined,delegated)).status,401);delegated=await login('STAFF');
 assert.equal((await req(p('STAFF','attendance'),{from:'2025-11-04',to:'2025-11-04',status:'present'},delegated)).status,403);
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});
