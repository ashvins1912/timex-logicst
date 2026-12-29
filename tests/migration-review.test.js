import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openTrial,runTrial,headersRequired,mappingRequired} from '../packages/db/src/migration/migration-stage.js';
import {reviewTrial,assessHistoricalRows} from '../packages/db/src/migration/migration-review.js';
const cell=v=>v===null?['',null,null]:[String(v),typeof v==='number'?{numberValue:v}:{stringValue:v},typeof v==='number'?{numberValue:v}:{stringValue:v}];
const row=(r,mode,extras={})=>{
 const raw={0:'ID'+r,1:'00'+r,2:46384,3:'Private sender',6:'Private recipient',9:'Test city',10:1,12:mode,22:'Pending',28:'Test branch',...extras};
 return {row:r,cells:Array.from({length:headersRequired.length},(_,i)=>cell(raw[i]??null))};
};
test('historical review preserves exact source data, distinguishes held collections and incomplete receipt evidence, no production writes',()=>{
 const rows=[
  row(2,'PAID',{13:450,16:'CASH',19:'private@example.test',20:'Private employee',25:46384}),
  row(3,'PAID',{13:50,16:'N/A',28:null}),
  row(4,'COURIER',{11:0,6:null,22:'Delivered'}),
  row(5,'TO-PAY',{13:120,22:'Delivered',25:46385,26:120,27:'NEELESH HOLD'}),
  row(6,'TO-PAY',{13:90,22:'Delivered',25:46385,26:90,27:'CASH'}),
  row(7,'TO-PAY',{13:80,22:'Pending',25:46384}),
  row(8,'CREDIT',{13:1.234}),
 ];
 const before=JSON.stringify(rows);const review=assessHistoricalRows(rows);
 assert.equal(review.bookings,7);assert.equal(review.heldCollectionReviewRows,1);assert.equal(review.flags.PAID_MODE_REVIEW,1);assert.equal(review.flags.SOURCE_UNASSIGNED,1);assert.equal(review.flags.COURIER_KG_REVIEW,1);assert.equal(review.flags.CONSIGNEE_MISSING,1);
 assert.equal(review.flags.DELIVERY_CASH_EVIDENCE_REVIEW,1);assert.equal(review.flags.PENDING_WITH_DELIVERY_DATE_REVIEW,undefined);
 assert.equal(review.additionalReconciliation.BILLING_HISTORY_RECONCILIATION_REQUIRED,2);assert.equal(review.readyForProduction,false);assert.equal(review.operationalWrites,0);assert.equal(JSON.stringify(rows),before);
 assert.doesNotMatch(JSON.stringify(review),/Private sender|Private employee|private@example|NEELESH HOLD|001/);
 const dir=mkdtempSync(join(tmpdir(),'timex-migration-review-'));try{
  const file=join(dir,'trial.sqlite'),db=openTrial(file);
  const snapshot={capturedAt:'2026-12-29T00:00:00Z',headers:headersRequired,rows,mapping:{headers:mappingRequired,rows:[]}};
  const result=runTrial(db,snapshot);db.close();
  assert.deepEqual(reviewTrial(file,result.snapshotHash),{snapshotHash:result.snapshotHash,...review});
  const corrupt=openTrial(file);corrupt.prepare("UPDATE trial_booking_rows SET row_hash='invalid' WHERE source_row=2").run();corrupt.close();assert.throws(()=>reviewTrial(file,result.snapshotHash),/checksum mismatch/);
 }finally{rmSync(dir,{force:true,recursive:true});}
});
