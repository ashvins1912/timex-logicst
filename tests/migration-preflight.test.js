import {test} from 'node:test';
import assert from 'node:assert/strict';
import {migrationPreflight,summarizeMigration} from '../packages/db/src/migration/migration-preflight.js';
const row=(id,bilty,more={})=>({id,bilty,type:'PAID',source:'BRANCH',dest:'DESTINATION',from:'EXAMPLE',...more});
test('migration preflight preserves leading zero and identifies exact and lossy numeric collisions without mutating source',()=>{
 const input={bookings:[row('id-a','070890'),row('id-b','70890'),row('id-c','70890'),row('id-d','09545')],courierMapping:[]};
 const before=JSON.stringify(input),result=migrationPreflight(input);
 assert.equal(JSON.stringify(input),before);
 assert.deepEqual(result.staged.map(r=>r.biltyDisplay),['070890','70890','70890','09545']);
 assert.deepEqual(result.staged.map(r=>r.legacyNumericKey),['70890','70890','70890','9545']);
 assert.equal(result.leadingZeroCount,2);
 assert.equal(result.readyForNumericImport,false);
 assert.deepEqual(summarizeMigration(result).blockers,{DUPLICATE_BILTY_TEXT:1,LOSSY_NUMERIC_COLLISION:1,DISPLAY_TEXT_MIGRATION_REQUIRED:1});
});
test('courier last-issued lower bounds combine live and mapping, never reuse historical numbers',()=>{
 const input={bookings:[row('a','810300017',{from:'BLUE DART',type:'COURIER'}),row('b','820300019',{from:'BLUE DART RTO',type:'COURIER'}),row('c','820300019',{from:'BLUE DART RTO',type:'COURIER'})],courierMapping:[{id:'a',family:'BLUE DART',bilty:'810300017'},{id:'removed',family:'BLUE DART',bilty:'810300020'},{id:'b',family:'BLUE DART RTO',bilty:'820300018'}]};
 const result=migrationPreflight(input);
 assert.deepEqual(result.sequenceLowerBounds,{'8103':20,'8203':19});
 assert.equal(result.readyForNumericImport,false);
 assert.equal(summarizeMigration(result).blockers.COURIER_MAPPING_MISMATCH,1);
 assert.equal(summarizeMigration(result).warnings.MAPPING_WITHOUT_LIVE_BOOKING,1);
 assert.equal(summarizeMigration(result).blockers.DUPLICATE_BILTY_TEXT,1);
});
test('preflight blocks non-string IDs, unsafe number, missing route, duplicate IDs, invalid payment and reserved regular series',()=>{
 const input={bookings:[row('a',123),row('b','9007199254740992'),row('a','100',{type:'OTHER',source:''}),row('c','810300001')],courierMapping:[]};
 const result=summarizeMigration(migrationPreflight(input));
 assert.equal(result.invalidBilty,2);
 for(const k of ['DUPLICATE_BOOKING_ID','MISSING_ROUTE','INVALID_PAYMENT_TYPE','RESERVED_SERIES_NON_COURIER'])assert.equal(result.blockers[k],1);
 assert.equal(result.readyForNumericImport,false);
});
test('clean synthetic numeric data passes preflight, no customer data in summary',()=>{
 const result=migrationPreflight({bookings:[row('a','100'),row('b','810300001',{from:'BLUE DART',type:'COURIER'})],courierMapping:[{id:'b',family:'BLUE DART',bilty:'810300001'}]});
 assert.equal(result.readyForNumericImport,true);
 const summary=JSON.stringify(summarizeMigration(result));
 assert(!summary.includes('EXAMPLE')&&!summary.includes('DESTINATION'));
 assert.equal(result.sequenceLowerBounds['8103'],1);
});
test('text-aware preflight allows distinct display values and flags exact duplicate nonnumeric bilties',()=>{
 const input={bookings:[row('a','070890'),row('b','70890'),row('c','70887A.'),row('d','AA')],courierMapping:[]};
 let result=migrationPreflight(input);
 assert.equal(result.readyForNumericImport,false);
 assert.equal(result.readyForTextImport,true);
 assert.equal(result.staged[2].biltyDisplay,'70887A.');
 assert.equal(result.staged[2].legacyNumericKey,null);
 result=migrationPreflight({...input,bookings:[...input.bookings,row('e','AA')]});
 assert.equal(result.readyForTextImport,false);
 assert.equal(summarizeMigration(result).textBlockers.DUPLICATE_BILTY_TEXT,1);
});
