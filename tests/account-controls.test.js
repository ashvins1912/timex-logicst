import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {accountingRoutes} from '../apps/api/src/routes/accounting.js';
import {postgres} from '../packages/db/src/cloud/postgres.js';

test('owner period close and exact bank reconciliation preserve ledger integrity',()=>{
 const pg=process.env.TIMEX_TEST_POSTGRES==='1';
 if(pg&&(process.env.TIMEX_DISPOSABLE_DB!=='yes'||process.env.VERCEL||!['localhost','127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname)))throw Error('Disposable local PG only');
 const db=pg?postgres():openDb(':memory:');
 try{
  assert.equal(db.prepare("SELECT COUNT(*) n FROM branches").get().n,0);
  db.prepare("INSERT INTO branches(id,code,name) VALUES(1,'ONE','One'),(2,'TWO','Two')").run();
  db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES('OWNER','Owner',?,'owner@example.invalid','owner')").run(hashPassword('syntheticPassword123!'));
  db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES('ACCT','Accountant',?,'acct@example.invalid','accountant',1)").run(hashPassword('syntheticPassword123!'));
  const owner={id:'OWNER',role:'owner',must_change_password:0},acct={id:'ACCT',role:'accountant',branch_id:1,must_change_password:0};
  const call=(path,method,data,query='branch=1',actor=owner)=>accountingRoutes(db,actor,'/api/accounts/'+path,method,data,new URL('https://test.invalid/?'+query));
  const ctx=call('context','GET',null),bank=ctx.ledgers.find(x=>x.code==='BANK'),capital=ctx.ledgers.find(x=>x.code==='CAPITAL');
  const draft={branchId:1,kind:'receipt',date:'2024-01-15',narration:'Test opening',requestId:randomUUID(),lines:[{ledgerId:bank.id,debit:'100.00',credit:'0'},{ledgerId:capital.id,debit:'0',credit:'100.00'}]};
  const posted=call('vouchers','POST',draft),entry=posted.entries.find(x=>x.ledger_id===bank.id);
  const match={branchId:1,entryId:entry.id,statementDate:'2024-01-16',statementRef:'TEST-001',amount:'100.00',direction:'inflow',confirm:true};
  assert.throws(()=>call('bank-reconciliation','POST',{...match,amount:'99.00'}),{status:409});
  assert.throws(()=>call('bank-reconciliation','POST',{...match,branchId:2}),{status:404});
  assert.throws(()=>call('bank-reconciliation','POST',match,'branch=1',acct),{status:403});
  assert.equal(call('bank-reconciliation','POST',match).replayed,false);
  assert.equal(call('bank-reconciliation','POST',match).replayed,true);
  assert.throws(()=>call('bank-reconciliation','POST',{...match,statementRef:'different'}),{status:409});
  assert.equal(call('bank-reconciliation','GET',null,'branch=1&from=2024-01-01&to=2024-01-31').rows[0].statement_ref,'TEST-001');
  const close={branchId:1,closedThrough:'2024-01-31',reason:'Verified month close',confirm:true};
  assert.throws(()=>call('period-lock','POST',close,'branch=1',acct),{status:403});
  assert.throws(()=>call('period-lock','POST',{...close,confirm:false}),{status:400});
  assert.equal(call('period-lock','POST',close).lock.closed_through,'2024-01-31');
  assert.throws(()=>call('period-lock','POST',{...close,closedThrough:'2024-01-01'}),{status:409});
  assert.throws(()=>call('vouchers','POST',{...draft,requestId:randomUUID()}),{status:409});
  assert.throws(()=>db.prepare('INSERT INTO account_vouchers(branch_id,kind,voucher_date,narration,created_by,created_at,request_id,request_hash) VALUES(?,?,?,?,?,?,?,?)').run(1,'journal','2024-01-20','Blocked','OWNER',new Date().toISOString(),randomUUID(),'hash'));
  assert.ok(call('vouchers','POST',{...draft,date:'2024-02-01',requestId:randomUUID()}).voucher.id);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM account_vouchers").get().n,2);
 }finally{db.close();}
});
