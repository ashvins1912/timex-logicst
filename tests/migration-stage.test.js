import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDb} from '../packages/db/src/db.js';
import {openTrial,runTrial,headersRequired,mappingRequired} from '../packages/db/src/migration/migration-stage.js';
const cell=v=>[String(v??''),v==null?null:{stringValue:String(v)},v==null?null:{stringValue:String(v)}];
const fixture=(row,id,number,source,delivery='Pending')=>{
 const cells=Array.from({length:headersRequired.length},()=>cell(null));for(const [index,v] of [[0,id],[1,number],[9,'Test city'],[12,'CREDIT'],[22,delivery],[28,source]])cells[index]=cell(v);
 return {row,cells};
};
test('trial stages exact bilties, duplicates, source blanks, status and mapping; identical retry does not duplicate',()=>{
 const dir=mkdtempSync(join(tmpdir(),'timex-test-stage-'));try{
  const trial=openTrial(join(dir,'trial.sqlite'));
  const snapshot={capturedAt:'2026-12-28T10:00:00Z',headers:headersRequired,rows:[fixture(2,'A','070890',null),fixture(3,'B','70890','SHAHDOL','Delivered'),fixture(4,'C','070890','JABALPUR'),fixture(5,'D','AA.','SHAHDOL')],mapping:{headers:mappingRequired,rows:[{row:2,cells:['A','2026-12-28','BLUE DART','810300001','Test'].map(cell)}]}};
  const first=runTrial(trial,snapshot),second=runTrial(trial,snapshot);
  assert.equal(first.bookings,4);assert.equal(first.mappings,1);assert.equal(first.sourceUnassigned,1);assert.equal(first.duplicateExactGroups,1);assert.equal(first.duplicateExactRows,2);assert.equal(first.leadingZero,2);assert.equal(first.deliveryCounts.Delivered,1);
  assert.equal(first.rawCellsVerified,4*38+5);assert.equal(first.operationalWrites,0);assert.equal(first.integrity,'ok');assert.equal(second.replayed,true);
  assert.equal(trial.prepare('SELECT COUNT(*) n FROM trial_booking_rows').get().n,4);
  assert.equal(trial.prepare('SELECT source_station FROM trial_booking_rows WHERE source_row=2').get().source_station,null);
  assert.deepEqual(trial.prepare('SELECT bilty_display FROM trial_booking_rows ORDER BY source_row').all().map(x=>x.bilty_display),['070890','70890','070890','AA.']);
  trial.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('trial importer rejects operational database and altered source schema',()=>{
 const dir=mkdtempSync(join(tmpdir(),'timex-test-stage-'));try{
  const operational=join(dir,'app.sqlite');openDb(operational).close();
  assert.throws(()=>openTrial(operational),/non-trial or operational/);
  const trial=openTrial(join(dir,'trial.sqlite'));
  assert.throws(()=>runTrial(trial,{headers:['Wrong'],rows:[],mapping:{headers:mappingRequired,rows:[]}}),/schema changed/);
  assert.equal(trial.prepare('SELECT COUNT(*) n FROM trial_snapshots').get().n,0);
  trial.close();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
