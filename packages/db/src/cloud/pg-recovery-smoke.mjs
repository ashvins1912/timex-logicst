import assert from 'node:assert/strict';
import pg from 'pg';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {backupPostgres,storeAndVerifyBackup} from './pg-backup.mjs';
import {restoreEncryptedBackup} from '../../../../apps/api/src/services/backup.js';
const url=new URL(process.env.DATABASE_URL);
if(process.env.TIMEX_DISPOSABLE_DB!=='yes'||process.env.VERCEL||!['localhost','127.0.0.1'].includes(url.hostname))throw Error('Disposable local PostgreSQL only');
const client=new pg.Client({connectionString:url.href});await client.connect();
const dir=await mkdtemp(join(tmpdir(),'timex-recovery-')),newDb='timex_restore_'+randomBytes(8).toString('hex');
let destinationCreated=false;
try{
 assert.equal(Number((await client.query('SELECT count(*) n FROM employees')).rows[0].n),0,'Requires fresh migrated source');
 // Simulate an actual v28 source by removing only empty additive v29 structures.
 await client.query("DROP TABLE api_mutations,sql_migrations_log,wheelseye_sync_log,wheelseye_checkpoints,wheelseye_vehicles,wheelseye_config,workbook_rows,workbook_sheets,workbook_presets,workbook_bookings,workbook_routes,workbook_vehicle_gps,workbook_staff_attendance,workbook_billing_rates,workbook_cash_deposits; DROP TRIGGER prevent_closed_period_post ON account_vouchers; DROP FUNCTION prevent_closed_period_post(); DROP TABLE account_bank_reconciliations; DROP TABLE account_period_locks; DROP TABLE github_identities; UPDATE timex_meta SET version=28");
 await client.query("INSERT INTO branches(id,code,name) VALUES(1,'TEST','Synthetic branch'); INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES('OWNER','Synthetic owner','synthetic-hash','owner@example.invalid','owner')");
 function run(args,env=process.env){const p=spawnSync(process.execPath,args,{env,stdio:'inherit',timeout:90000});assert.equal(p.status,0,args.join(' '));}
 run(['packages/db/src/cloud/migrate.js']);run(['packages/db/src/cloud/migrate.js']);
 assert.equal((await client.query('SELECT version FROM timex_meta')).rows[0].version,33);
 assert.equal((await client.query("SELECT name FROM branches WHERE id=1")).rows[0].name,'Synthetic branch');
 // Seed a legitimate historical voucher and match, then close the period.
 const v=await client.query("INSERT INTO account_vouchers(branch_id,kind,voucher_date,narration,created_by,created_at,request_id,request_hash) VALUES(1,'receipt','2024-01-15','Fixture','OWNER',$1,$2,'fixture') RETURNING id",[new Date().toISOString(),randomUUID()]);
 const id=v.rows[0].id;
 const bank=(await client.query("INSERT INTO account_ledgers(branch_id,code,name,type,subtype) VALUES(1,'BANK','Bank','asset','bank') RETURNING id")).rows[0].id;
 const cap=(await client.query("INSERT INTO account_ledgers(branch_id,code,name,type,subtype) VALUES(1,'CAPITAL','Capital','equity','general') RETURNING id")).rows[0].id;
 const entry=(await client.query("INSERT INTO account_entries(voucher_id,ledger_id,debit,credit) VALUES($1,$2,100,0) RETURNING id",[id,bank])).rows[0].id;
 await client.query("INSERT INTO account_entries(voucher_id,ledger_id,debit,credit) VALUES($1,$2,0,100)",[id,cap]);
 await client.query("INSERT INTO account_period_locks VALUES(1,'2024-01-31','OWNER',$1,'Fixture')",[new Date().toISOString()]);
 await client.query("INSERT INTO account_bank_reconciliations VALUES($1,'2024-01-16','FIXTURE',100,'OWNER',$2)",[entry,new Date().toISOString()]);
 await client.query("INSERT INTO sessions VALUES('synthetic-token','OWNER',100)");
 const key=randomBytes(32).toString('base64'),archive=await backupPostgres({dir,key});
 assert.equal(archive.isolatedRestoreVerified,true);
 const file=join(dir,archive.name);let stored;
 const fakeFetch=async(_target,options)=>{
  if(options.method==='PUT'){const parts=[];for await(const part of options.body)parts.push(part);stored=Buffer.concat(parts);return new Response(null,{status:201});}
  return new Response(stored,{status:200});
 };
 const done=await storeAndVerifyBackup({file,archive,baseUrl:'https://backup.example.invalid/private',token:'synthetic-token',key,fetcher:fakeFetch});assert.equal(done.offsiteReadbackVerified,true);
 const restored=join(dir,'restored.sqlite');await restoreEncryptedBackup(file,restored,key);
 const sqlite=new DatabaseSync(restored,{readOnly:true});
 try{
  assert.equal(sqlite.prepare('PRAGMA user_version').get().user_version,33);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM sessions').get().n,0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM account_vouchers').get().n,1);
  assert.equal(sqlite.prepare('SELECT statement_ref FROM account_bank_reconciliations').get().statement_ref,'FIXTURE');
  assert.equal(sqlite.prepare('SELECT closed_through FROM account_period_locks').get().closed_through,'2024-01-31');
 }finally{sqlite.close();}
 await client.query('CREATE DATABASE '+newDb);destinationCreated=true;
 const target=new URL(url);target.pathname='/'+newDb;run(['packages/db/src/cloud/migrate.js',restored],{...process.env,DATABASE_URL:target.href});
 const restoredPg=new pg.Client({connectionString:target.href});await restoredPg.connect();
 try{
  assert.equal(Number((await restoredPg.query('SELECT COUNT(*) n FROM account_vouchers')).rows[0].n),1);
  assert.equal((await restoredPg.query('SELECT statement_ref FROM account_bank_reconciliations')).rows[0].statement_ref,'FIXTURE');
  assert.equal((await restoredPg.query('SELECT closed_through FROM account_period_locks')).rows[0].closed_through,'2024-01-31');
  await assert.rejects(restoredPg.query("INSERT INTO account_vouchers(branch_id,kind,voucher_date,narration,created_by,created_at,request_id,request_hash) VALUES(1,'receipt','2024-01-20','Blocked','OWNER',$1,$2,'fixture')",[new Date().toISOString(),randomUUID()]),/Accounting period closed/);
 }finally{await restoredPg.end();}
 console.log('PostgreSQL v28->v33 migration, encrypted backup, mocked offsite readback and independent restored PostgreSQL validation passed');
}finally{
 if(destinationCreated)await client.query('DROP DATABASE '+newDb+' WITH (FORCE)');
 await client.end();await rm(dir,{recursive:true,force:true});
}
