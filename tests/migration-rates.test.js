import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDb} from '../packages/db/src/db.js';
import {openTrialRates,stageRates,trialQuote,headers,minimumHeaders} from '../packages/db/src/migration/migration-rates.js';
const row=(row,...values)=>({row,values});
const fixture=()=>({capturedAt:'2026-12-28T10:00:00Z',rates:{headers,rows:[row(2,'CREDIT','Sample Party','Test City',80),row(3,'COURIER','Courier A','Test City',5),row(4,'COURIER','Courier A','Other City',8),row(5,'CREDIT','Pending','Test City',null)]},minimums:{headers:minimumHeaders,rows:[row(2,'COURIER','Courier A','Test City',50)]}});
test('trial rates retain raw values; rate, minimum, edit snapshot, missing minimum and database isolation',()=>{
 const dir=mkdtempSync(join(tmpdir(),'timex-rate-'));let db;
 try{
  const op=join(dir,'op.sqlite');openDb(op).close();assert.throws(()=>openTrialRates(op),/non-trial or operational/);
  db=openTrialRates(join(dir,'rate.sqlite'));const s=fixture(),first=stageRates(db,s);assert.equal(first.rates,4);assert.equal(first.minimums,1);assert.equal(first.heldRates,2);assert.equal(first.activeRates,0);assert.equal(first.operationalWrites,0);assert.equal(stageRates(db,s).replayed,true);
  const h=first.snapshotHash;
  assert.deepEqual(trialQuote(db,h,'credit',' Sample  Party ','test city',3),{status:'TRIAL',basis:'NAG',amountPaise:24000});
  assert.equal(trialQuote(db,h,'COURIER','Courier A','Test City',4).amountPaise,5000);
  assert.equal(trialQuote(db,h,'COURIER','Courier A','Test City',15).amountPaise,7500);
  assert.throws(()=>trialQuote(db,h,'COURIER','Courier A','Other City',12),/pending/);
  assert.throws(()=>trialQuote(db,h,'CREDIT','Pending','Test City',1),/pending/);
  assert.throws(()=>trialQuote(db,h,'CREDIT','Sample Party','Test City',1.5),/quantity/);
  s.rates.rows[0].values[3]=90;const second=stageRates(db,s);
  assert.notEqual(h,second.snapshotHash);assert.equal(trialQuote(db,h,'CREDIT','Sample Party','Test City',1).amountPaise,8000);assert.equal(trialQuote(db,second.snapshotHash,'CREDIT','Sample Party','Test City',1).amountPaise,9000);
  assert.throws(()=>db.prepare('UPDATE trial_rate_rows SET active=1').run(),/CHECK/);
  const duplicate=fixture();duplicate.rates.rows.push(row(6,'CREDIT',' SAMPLE PARTY ','TEST CITY',90));const dup=stageRates(db,duplicate);assert.throws(()=>trialQuote(db,dup.snapshotHash,'CREDIT','Sample Party','Test City',1),/pending/);
  assert.throws(()=>stageRates(db,{...fixture(),rates:{headers:['bad'],rows:[]}}),/schema/);
 }finally{db?.close();rmSync(dir,{recursive:true,force:true});}
});
