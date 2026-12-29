import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb} from '../packages/db/src/db.js';
import {dashboard} from '../apps/api/src/models/dashboard.js';

test('combined rankings include a destination ranked 21st in each source',t=>{
  const db=openDb(':memory:');
  t.after(()=>db.close());
  db.prepare("INSERT INTO branches(id,code,name,city,state) VALUES(1,'JBP','Jabalpur','Jabalpur','MP')").run();
  const live=db.prepare("INSERT INTO consignments(bilty_no,branch_id,booked_on,destination,nag,weight_grams,amount_paise,status) VALUES(?,1,'2026-01-01',?,1,1000,100,'Booked')");
  const imported=db.prepare("INSERT INTO workbook_bookings(booking_id,bilty_no,booking_date,source_station,destination,from_party,nag,raw_json) VALUES(?,?,'2026-01-01','Jabalpur',?,'Party',1,'{}')");
  let id=0;
  for(let i=0;i<=20;i++) for(let j=0;j<(i===20?2:3);j++) {
    live.run(String(++id),i===20?'Shared':'Live'+i);
    imported.run('W'+id,'WB'+id,i===20?'SHARED':'Import'+i);
  }
  const owner={role:'owner',branch_id:null};
  const result=dashboard(db,owner,'1');
  assert.equal(result.topDestinations.length,8);
  assert.equal(result.topDestinations[0].label,'SHARED');
  assert.equal(result.topDestinations[0].count,4);
  assert.equal(result.totals.total,124);
  assert.throws(()=>dashboard(db,owner,'unknown'),{status:403});
});
