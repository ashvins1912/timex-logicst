import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {businessDate,businessDateSql} from '../packages/shared/src/business-date.js';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {operationsRoutes} from '../apps/api/src/routes/operations.js';
import {manifestRoutes} from '../apps/api/src/routes/manifest.js';
import {report,reportsContext,reportDefaultDates} from '../apps/api/src/routes/reports.js';

test('operational date changes at 02:00 IST including month and year boundaries',()=>{
 const db=openDb(':memory:');
 try{
  for(const [at,expected] of [
   ['2026-12-27T23:59:59+05:30','2026-12-27'],
   ['2026-12-28T00:00:00+05:30','2026-12-27'],
   ['2026-12-28T01:59:59.999+05:30','2026-12-27'],
   ['2026-12-28T02:00:00+05:30','2026-12-28'],
   ['2027-01-01T01:59:59+05:30','2026-12-31'],
   ['2027-01-01T02:00:00+05:30','2027-01-01'],
   ['2028-03-01T01:00:00+05:30','2028-02-29']
  ]){
    assert.equal(businessDate(at),expected);
    assert.equal(db.prepare('SELECT '+businessDateSql('?')+' AS day').get(new Date(at).toISOString()).day,expected);
  }
 }finally{db.close();}
});

test('booking, manifest detail/list and vehicle report share cutoff; audit timestamps stay actual',t=>{
 const db=openDb(':memory:');t.after(()=>db.close());
 db.exec("INSERT INTO branches(id,code,name) VALUES(1,'A','Test origin'),(2,'B','Test destination'); INSERT INTO parties(id,branch_id,code,name,city) VALUES(1,1,'P1','Test sender','A'),(2,1,'P2','Test recipient','A'); INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'TEST1','Van',1000000),(2,1,'TEST2','Van',1000000);");
 db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES(?,?,?,?,?)').run('TEST','Synthetic Owner',hashPassword('SyntheticPassword123'),'test@example.com','owner');
 const a={id:'TEST',role:'owner',branch_id:null};
 const before=new Date('2027-01-01T01:59:59.999+05:30'),after=new Date('2027-01-01T02:00:00+05:30');
 t.mock.timers.enable({apis:['Date'],now:before});
 const draft=()=>({clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:1,consigneeId:2,vehicleId:null,destination:'Test destination',goods:'Boxes',nag:2,weightKg:'1',rate:'10',otherCharges:'0',rateMode:'NAG',paymentMode:'TO-PAY'});
 const book=d=>operationsRoutes(db,a,'/api/bookings','POST',d).booking;
 const manifest=(b,vehicleId)=>manifestRoutes(db,a,'/api/manifests','POST',{originBranchId:1,destinationBranchId:2,vehicleId,consignmentIds:[b.id],driverName:'Test driver'}).manifest;
 const d1=draft(),b1=book(d1),m1=manifest(b1,1);
 assert.equal(b1.booked_on,'2026-12-31');assert.equal(m1.manifest_date,'2026-12-31');
 assert.equal(m1.created_at,before.toISOString());assert.equal(reportsContext(db,a).today,'2026-12-31');
 t.mock.timers.setTime(after.getTime());
 const b2=book(draft()),m2=manifest(b2,2);
 assert.equal(b2.booked_on,'2027-01-01');assert.equal(m2.manifest_date,'2027-01-01');assert.equal(m2.created_at,after.toISOString());
 assert.equal(book(d1).booked_on,'2026-12-31');
 const list=manifestRoutes(db,a,'/api/manifests','GET',{}).manifests;
 assert.deepEqual(list.map(x=>x.manifest_date),['2027-01-01','2026-12-31']);
 for(const [day,vehicle] of [['2026-12-31','TEST1'],['2027-01-01','TEST2']]){
   const url=new URL('http://localhost/api/reports?type=vehicles&from='+day+'&to='+day);
   const rows=report(db,a,url).rows;assert.equal(rows.length,1);assert.equal(rows[0].vehicle,vehicle);
 }
});

test('calendar-date reports include activity after midnight without advancing booking or manifest dates',()=>{
 const at=new Date('2027-01-01T01:00:00+05:30');
 assert.deepEqual(reportDefaultDates('bookings',at),{from:'2026-12-01',to:'2026-12-31'});
 assert.deepEqual(reportDefaultDates('vehicles',at),{from:'2026-12-01',to:'2026-12-31'});
 assert.deepEqual(reportDefaultDates('deliveries',at),{from:'2027-01-01',to:'2027-01-01'});
 assert.deepEqual(reportDefaultDates('employees',at),{from:'2026-12-01',to:'2027-01-01'});
 assert.deepEqual(reportDefaultDates('finance',at),{from:'2027-01-01',to:'2027-01-01'});
});
