import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openDb} from '../packages/db/src/db.js';
import {operationsRoutes} from '../apps/api/src/routes/operations.js';
import {setCourierLane} from '../packages/shared/src/courier-numbering.js';
test('v20 booking schema upgrades without changing special courier IDs or cash receipts and allows generic courier',()=>{
 const dir=mkdtempSync(join(tmpdir(),'timex-courier-upgrade-')),file=join(dir,'test.sqlite');let db;
 try{
  db=openDb(file);
  db.exec("INSERT INTO branches(id,code,name) VALUES(1,'TEST','Test branch'); INSERT INTO parties(id,branch_id,code,name,city) VALUES(1,1,'P1','Generic Courier','Test'),(2,1,'P2','Recipient','Test'); INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES('STAFF','Synthetic staff','hash','staff@example.test','staff',1)");
  const a={id:'STAFF',role:'staff',branch_id:1};setCourierLane(db,a.id,3);
  const draft=(paymentMode,extra)=>({clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId:1,consignorId:1,consigneeId:2,vehicleId:null,destination:'Test city',goods:'Boxes',nag:1,weightKg:'5',rateMode:'FIXED',rate:'100',otherCharges:'0',paymentMode,...extra});
  const book=x=>operationsRoutes(db,a,'/api/bookings','POST',x).booking;
  const special=book(draft('COURIER',{courierFamily:'BLUE DART'})),paid=book(draft('PAID',{paymentStatus:'CASH'}));
  const raw=db.prepare('SELECT * FROM booking_details ORDER BY consignment_id').all(),oldCash=db.prepare('SELECT * FROM staff_collections').all();
  // Construct true previous CHECK on the otherwise equivalent development schema, preserving records.
  const ddl=db.prepare("SELECT sql FROM sqlite_master WHERE name='booking_details'").get().sql.replace(/^CREATE TABLE "?booking_details"?/,'CREATE TABLE booking_details_v20_fixture').replace("CHECK(payment_mode='COURIER' OR courier_family IS NULL)","CHECK((payment_mode='COURIER' AND courier_family IS NOT NULL) OR (payment_mode<>'COURIER' AND courier_family IS NULL))");
  assert.match(ddl,/courier_family IS NOT NULL/);
  db.exec(`DROP TRIGGER preserve_collected_booking_amount; CREATE TRIGGER preserve_collected_booking_amount BEFORE UPDATE OF amount_paise ON consignments WHEN NEW.amount_paise<>OLD.amount_paise AND EXISTS(SELECT 1 FROM staff_collections s WHERE s.consignment_id=OLD.id AND s.phase='BOOKING') BEGIN SELECT RAISE(ABORT,'Recorded PAID collection prevents changing booking amount'); END;`);
  db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE; '+ddl+'; INSERT INTO booking_details_v20_fixture SELECT * FROM booking_details; DROP TABLE booking_details; ALTER TABLE booking_details_v20_fixture RENAME TO booking_details; PRAGMA user_version=20; COMMIT; PRAGMA foreign_keys=ON;');
  db.close();db=openDb(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,32);
  assert.deepEqual(db.prepare('SELECT * FROM booking_details ORDER BY consignment_id').all(),raw);
  assert.deepEqual(db.prepare('SELECT * FROM staff_collections').all(),oldCash);
  assert.equal(db.prepare('SELECT bilty_no FROM consignments WHERE id=?').get(special.id).bilty_no,810300001);
  assert.throws(()=>db.prepare("UPDATE booking_details SET payment_mode='TO-PAY' WHERE consignment_id=?").run(paid.id),/Recorded collection/);
  const generic=book(draft('COURIER',{courierFamily:'OTHER'}));assert.equal(generic.courier_family,null);assert.equal(generic.amount_paise,0);assert.equal(generic.bilty_no,paid.bilty_no+1);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
 }finally{db?.close();rmSync(dir,{recursive:true,force:true});}
});
