import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {createReadStream,createWriteStream} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {DatabaseSync} from 'node:sqlite';
import pg from 'pg';
import {put,get} from '@vercel/blob';
import {databaseUrl} from './transport.js';
import {snapshot} from './snapshot.js';
import {upgradeSchema} from './migrations.js';
import {createEncryptedBackup,restoreEncryptedBackup} from '../../../../apps/api/src/services/backup.js';

async function checksum(file) {
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function verifyArchive(client,dir,key,storage,stage) {
  const plain=join(dir,'snapshot.sqlite');
  stage('portable snapshot');
  const {tables}=await snapshot(client,plain,32);
  stage('owner validation');
  const db=new DatabaseSync(plain,{readOnly:true});
  let archive;
  try {
    if(db.prepare("SELECT count(*) n FROM employees WHERE role='owner' AND active=1").get().n!==1)
      throw Error('Expected one active owner');
    stage("archive encryption");
    archive=await createEncryptedBackup(db,dir,key);
  } finally { db.close(); }
  stage("archive size");
  if(archive.size>200*1024*1024) throw Error('Use an operator-managed backup for large archives');
  const path='release/v32/'+archive.name;
  stage("private upload");
  const result=await storage.put(path,createReadStream(join(dir,archive.name)),{
    access:'private',allowOverwrite:false,addRandomSuffix:false,contentType:'application/octet-stream',
    abortSignal:AbortSignal.timeout(60000)
  });
  if(result.pathname!==path) throw Error('Archive path mismatch');
  stage("private readback");
  let read;
  for(const wait of [0,500,1500,3000]) {
    if(wait) await delay(wait);
    read=await storage.get(path,{access:'private',useCache:false,abortSignal:AbortSignal.timeout(60000)});
    if(read) break;
  }
  if(read?.statusCode!==200 || !read.stream) throw Error('Backup readback failed');
  // Chunked downloads may omit Content-Length. Verify the actual bytes.
  stage("readback bytes");
  const downloaded=join(dir,'download.timexbak');
  await pipeline(read.stream,createWriteStream(downloaded,{flags:'wx',mode:0o600}));
  if((await stat(downloaded)).size!==archive.size ||
      await checksum(downloaded)!==await checksum(join(dir,archive.name)))
    throw Error('Backup readback mismatch');
  const restored=join(dir,'restored.sqlite');
  stage("archive restore");
  await restoreEncryptedBackup(downloaded,restored,key);
  const check=new DatabaseSync(restored,{readOnly:true});
  try {
    if(check.prepare("SELECT count(*) n FROM employees WHERE role='owner' AND active=1").get().n!==1)
      throw Error('Owner recovery failed');
  } finally { check.close(); }
  console.log('Private backup restored and integrity checked',path,tables,'tables, active owner verified');
}

// A failed upload, restore, schema check or concurrent revision change aborts the transaction.
export async function protectedRelease(url,key,storage={put,get}) {
  const client=new pg.Client({connectionString:databaseUrl(url),connectionTimeoutMillis:10000,
    statement_timeout:30000,lock_timeout:5000,idle_in_transaction_session_timeout:150000});
  const dir=await mkdtemp(join(tmpdir(),'timex-release-'));
  let phase='connection';
  try {
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await client.query('SELECT pg_advisory_xact_lock(782134)');
    phase='source schema check';
    const {rows}=await client.query('SELECT version FROM timex_meta');
    if(rows.length!==1 || ![32,33].includes(rows[0].version)) throw Error();
    if(rows[0].version===32) {
      phase='backup and restore';
      await verifyArchive(client,dir,key,storage,step=>{phase='backup and restore / '+step;});
      phase='transactional upgrade';
      await upgradeSchema((...args)=>client.query(...args),32);
    }
    phase='target validation';
    const check=await client.query("SELECT version FROM timex_meta WHERE version=33 AND to_regclass('api_mutations') IS NOT NULL");
    if(check.rowCount!==1) throw Error();
    await client.query('COMMIT');
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>{});
    const category=error.constructor?.name || '';
    if (/^Blob[A-Za-z]+Error$/.test(category)) phase+=' / '+category;
    if (['Schema mismatch','Row count mismatch','Integrity failure','Unexpected database version'].includes(error.message))
      phase+=' / '+error.message;
    const code=/^[A-Z0-9_]{1,30}$/.test(error.code)?error.code:'FAILED';
    throw Error('Release stopped during '+phase+' ('+code+'). Check schema before retrying.');
  } finally {
    await client.end().catch(()=>{});
    await rm(dir,{recursive:true,force:true});
  }
}
