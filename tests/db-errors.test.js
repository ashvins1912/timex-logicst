import test from 'node:test';
import assert from 'node:assert/strict';
import {databaseError} from '../packages/db/src/cloud/db-errors.js';
test('known transient database errors produce redacted controlled 503 without auto-retry',()=>{
 for(const code of ['55P03','57014','40P01','40001','08006','53300','TIMEX_DB_TIMEOUT','TIMEX_DB_WORKER']){
  const e=databaseError(code,'private details');assert.equal(e.status,503);assert.equal(e.code,code);assert.doesNotMatch(e.message,/private/);
 }
 const duplicate=databaseError('23505','UNIQUE constraint failed');assert.equal(duplicate.message,'UNIQUE constraint failed');assert.equal(duplicate.status,undefined);
});
