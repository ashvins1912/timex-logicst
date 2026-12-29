import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {buffer} from 'node:stream/consumers';
import {Readable} from 'node:stream';
import pg from 'pg';
import {protectedRelease} from './protected-release.mjs';
const url=new URL(process.env.DATABASE_URL);
if(process.env.TIMEX_DISPOSABLE_DB!=='yes'||process.env.VERCEL||!['localhost','127.0.0.1'].includes(url.hostname))
  throw Error('Disposable localhost database required');
const client=new pg.Client({connectionString:url.href});
await client.connect();
try {
  assert.equal((await client.query('SELECT * FROM employees')).rowCount,0);
  await client.query("DROP TABLE api_mutations; UPDATE timex_meta SET version=32; INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES('OWNER','Test','unused','owner@example.invalid','owner')");
  const key=randomBytes(32).toString('base64');
  let archived,corrupt=true,writes=0;
  const store={
    async put(path,stream,opts){
      assert.equal(opts.access,'private');
      assert.equal(opts.allowOverwrite,false);
      archived=await buffer(stream); writes++;
      return {pathname:path};
    },
    async get(path,opts){
      assert.equal(opts.useCache,false);
      if(corrupt) archived[archived.length-1]^=1;
      return {statusCode:200,blob:{size:archived.length},stream:Readable.from([archived])};
    }
  };
  const run=()=>protectedRelease(url.href,key,store);
  await assert.rejects(run,/backup and restore/);
  assert.equal((await client.query('SELECT version FROM timex_meta')).rows[0].version,32);
  corrupt=false;
  await run();await run();
  assert.equal(writes,2);
  assert.equal((await client.query('SELECT version FROM timex_meta')).rows[0].version,33);
  assert.equal((await client.query("SELECT id FROM employees WHERE role='owner'")).rows[0].id,'OWNER');
} finally {await client.end();}
