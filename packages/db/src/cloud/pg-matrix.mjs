import pg from 'pg';
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
const url=new URL(process.env.DATABASE_URL);
if(process.env.TIMEX_DISPOSABLE_DB!=='yes'||process.env.VERCEL||!['localhost','127.0.0.1'].includes(url.hostname))throw Error('Matrix requires a disposable localhost PostgreSQL service');
const scenarios=[
 ['pg-protected',null],['dashboard-ranking','combined rankings'],['accounting','branch accounting'],['accounting','Courier billing'],['accounting','Accountant separate login'],
 ['manifest','manifest selection'],['operations','master permissions'],['credit-rates','credit tariff'],
 ['customer-tracking','customer parcel tracking'],['hr','HR profile'],['hr-timex','TimeX attendance'],
 ['staff-cash','staff cash reconciliation'],['vendor-payments','owner vendor settlement'],['vendor-payments','vendor net debit'],
 ['reports','reports use India'],['invoice-format','invoice rounds'],['location-scope',null],
 ['db-sync','real authenticated HTTP creation'],['db-sync','reconciliation activates'],['pg-smoke',null],['account-controls',null],['pg-recovery',null],['pg-concurrency',null]
];
const admin=new pg.Client({connectionString:url.href});await admin.connect();
let failures=0;
try{
 for(const [index,[file,pattern]] of scenarios.entries()){
  const name='timex_ci_'+randomBytes(8).toString('hex')+'_'+index;
  await admin.query('CREATE DATABASE '+name);
  try{
   const target=new URL(url);target.pathname='/'+name;
   const env={...process.env,DATABASE_URL:target.href,TIMEX_DISPOSABLE_DB:'yes'};delete env.TIMEX_DISABLE_LOGIN_OTP;if(file==='account-controls')env.TIMEX_TEST_POSTGRES='1';
   function run(args){const r=spawnSync(process.execPath,args,{env,stdio:'inherit',timeout:90000});return r.status===0;}
   const testArgs=file==='pg-protected'?['packages/db/src/cloud/pg-protected-smoke.mjs']:file==='location-scope'?['packages/db/src/cloud/pg-location-smoke.mjs']:file==='pg-smoke'?['packages/db/src/cloud/pg-smoke.mjs']:file==='pg-recovery'?['packages/db/src/cloud/pg-recovery-smoke.mjs']:file==='pg-concurrency'?['packages/db/src/cloud/pg-concurrency-smoke.mjs']:file==='account-controls'?['--test','tests/account-controls.test.js']:['--import','./packages/db/src/cloud/test-fixtures/register.mjs','--test','--test-name-pattern',pattern,'tests/'+file+'.test.js'];
   console.log('MATRIX',file,pattern||'native');
   if(!run(['packages/db/src/cloud/migrate.js'])||!run(testArgs)){failures++;console.error('MATRIX FAILED',file,pattern||'native');}
  }finally{await admin.query('DROP DATABASE '+name+' WITH (FORCE)');}
 }
}finally{await admin.end();}
console.log('PostgreSQL matrix:',scenarios.length-failures+'/'+scenarios.length,'passed');
if(failures)process.exitCode=1;
