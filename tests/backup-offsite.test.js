import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,copyFile,chmod,link,symlink,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {openDb} from '../packages/db/src/db.js';
import {createEncryptedBackup} from '../apps/api/src/services/backup.js';
import {verifyOffsiteArchive} from '../apps/api/src/services/backup-offsite.js';
test('offsite verification authenticates encrypted backup and separately copied bytes without provider or operational writes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'timex-test-offsite-'));const a=join(dir,'local'),b=join(dir,'download');
 await mkdir(a,{mode:0o700});await mkdir(b,{mode:0o700});const db=openDb(':memory:'),key=randomBytes(32).toString('base64');
 try{
  const backup=await createEncryptedBackup(db,a,key),source=join(a,backup.name),copy=join(b,backup.name);
  const initial=await readFile(source);const inspected=await verifyOffsiteArchive(source,null,key);assert.equal(inspected.authenticated,true);assert.equal(inspected.localCopyMatch,null);assert.equal(inspected.providerVerified,false);
  await copyFile(source,copy);await chmod(copy,0o600);const verified=await verifyOffsiteArchive(source,copy,key);
  assert.equal(verified.localCopyMatch,true);assert.equal(verified.sha256,inspected.sha256);assert.equal(verified.operationalWrites,0);assert.equal(verified.isolatedRestoreVerified,true);
  assert.deepEqual(await readFile(source),initial);assert.deepEqual(await readdir(a),[backup.name]);assert.deepEqual(await readdir(b),[backup.name]);
  await assert.rejects(verifyOffsiteArchive(source,source,key),/separately downloaded/);
  await assert.rejects(verifyOffsiteArchive(source,copy,randomBytes(32).toString('base64')),/authentication failed/);
  const damaged=Buffer.from(initial);damaged[damaged.length-1]^=0xff;await writeFile(copy,damaged);
  await assert.rejects(verifyOffsiteArchive(source,copy,key),/bytes do not match/);
  await assert.rejects(verifyOffsiteArchive(copy,null,key),/authentication failed/);
  await rm(copy);await link(source,copy);await assert.rejects(verifyOffsiteArchive(source,copy,key),/separately downloaded/);
  await rm(copy);await symlink(source,copy);await assert.rejects(verifyOffsiteArchive(copy,null,key));
  await rm(copy);await copyFile(source,copy);await chmod(copy,0o644);await assert.rejects(verifyOffsiteArchive(source,copy,key),/private regular/);
 }finally{db.close();await rm(dir,{recursive:true,force:true});}
});
