import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb} from '../packages/db/src/db.js';
import {operationsRoutes} from '../apps/api/src/routes/operations.js';
import {manifestRoutes,biltyForPrint} from '../apps/api/src/routes/manifest.js';
import {trackingRoutes} from '../apps/api/src/routes/tracking.js';
import {resolveBilty} from '../packages/shared/src/bilty-identifier.js';
import {renderPdf} from '../apps/api/src/services/printing.js';

test('padded and punctuation legacy bilties remain exact through search, scans, tracking and print',async()=>{
 const db=openDb(':memory:');
 const owner={id:'OWNER',role:'owner'},origin={id:'A',role:'staff',branch_id:1},dest={id:'B',role:'staff',branch_id:2};
 db.exec("INSERT INTO branches(id,code,name) VALUES(1,'ONE','Origin'),(2,'TWO','Destination')");
 const e=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)');
 e.run(owner.id,'Owner','hash','owner@example.test','owner',null);e.run(origin.id,'Origin','hash','a@example.test','staff',1);e.run(dest.id,'Destination','hash','b@example.test','staff',2);
 db.exec("INSERT INTO parties(id,branch_id,code,name,city) VALUES(1,1,'A','Sender','Test'),(2,1,'B','Receiver','Test'); INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,1,'MP00TEST','Truck',100000)");
 const create=()=>operationsRoutes(db,origin,'/api/bookings','POST',{clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:1,consigneeId:2,vehicleId:1,destination:'Test destination',goods:'Boxes',nag:2,weightKg:'3.5',rateMode:'FIXED',rate:'10',otherCharges:'0',paymentMode:'PAID',paymentStatus:'CASH'}).booking;
 const a=create(),b=create(),c=create();
 // Synthetic import fixture only: never expose any API for changing issued bilties.
 const set=db.prepare('UPDATE consignments SET bilty_no=? WHERE id=?');
 set.run('070890',a.id);set.run(70890,b.id);set.run('70887A.',c.id);
 db.prepare('INSERT INTO migration_booking_ids VALUES(?,?)').run('old-booking-id',a.id);
 assert.throws(()=>set.run('70890',a.id),/UNIQUE/);
 assert.throws(()=>set.run('070890',c.id),/UNIQUE/);
 assert.equal(resolveBilty(db,'070890').id,a.id);assert.equal(resolveBilty(db,'70890').id,b.id);assert.equal(resolveBilty(db,'70887A.').id,c.id);
 const query=bilty=>new URL('http://localhost/api/bookings?bilty='+encodeURIComponent(bilty));
 const found=(actor,bilty)=>operationsRoutes(db,actor,'/api/bookings','GET',null,query(bilty));
 assert.equal(found(origin,'070890').bookings[0].bilty_no,'070890');
 assert.equal(found(origin,'70890').bookings[0].bilty_no,70890);
 assert.equal(found(dest,'070890').total,0);
 assert.equal(found(origin,'70887A.').bookings[0].bilty_no,'70887A.');
 const next=create();assert.equal(next.bilty_no,70891);
 const manifest=manifestRoutes(db,origin,'/api/manifests','POST',{originBranchId:1,destinationBranchId:2,vehicleId:1,consignmentIds:[a.id,c.id],driverName:'Test driver'}).manifest;
 const path='/api/manifests/'+manifest.id;
 let detail=manifestRoutes(db,origin,path,'GET');
 assert.deepEqual(detail.items.map(x=>x.bilty_no),['070890','70887A.']);
 for(const biltyNo of ['070890','70887A.']){
  manifestRoutes(db,origin,path+'/load','POST',{biltyNo});
  const out=manifestRoutes(db,origin,'/api/manifests/shipment-scan','POST',{action:'outscan',biltyNo});
  assert.equal(out.biltyNo,biltyNo);
 }
 manifestRoutes(db,origin,path+'/dispatch','POST',{});
 const inScan=manifestRoutes(db,dest,'/api/manifests/shipment-scan','POST',{action:'inscan',biltyNo:'070890',nagReceived:2,damageNag:0,exceptionNote:''});
 assert.equal(inScan.biltyNo,'070890');
 const track=trackingRoutes(db,dest,'/api/tracking/070890','GET',null,new URL('http://localhost'));
 assert.equal(track.shipment.bilty_no,'070890');assert.equal(track.shipment.status,'Pending delivery');
 assert.throws(()=>trackingRoutes(db,dest,'/api/tracking/70890','GET',null,new URL('http://localhost')),/not found/i);
 const printed=biltyForPrint(db,origin,'70887A.');
 assert.equal(printed.bilty_no,'70887A.');
 const bytes=await renderPdf('bilty','a5',printed);assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
 assert.equal(db.prepare('SELECT source_booking_id FROM migration_booking_ids WHERE consignment_id=?').get(a.id).source_booking_id,'old-booking-id');
 assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
 db.close();
});
