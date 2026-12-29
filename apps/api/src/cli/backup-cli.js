import {DatabaseSync} from 'node:sqlite';
import {stat} from 'node:fs/promises';
import {createEncryptedBackup,restoreEncryptedBackup} from '../services/backup.js';
const [command,source,target]=process.argv.slice(2);
try{
 if(command==='create'){
  const dbPath=source||process.env.TIMEX_DB||'data/timex.sqlite',dir=target||process.env.TIMEX_BACKUP_DIR;
  if(!dir||(await stat(dbPath)).isFile()===false)throw Error('Existing database and private backup directory required.');
  const db=new DatabaseSync(dbPath,{readOnly:true});try{const result=await createEncryptedBackup(db,dir,process.env.TIMEX_BACKUP_KEY);console.log('Encrypted backup created:',result.name);}finally{db.close();}
 }else if(command==='restore'){
  if(!source||!target)throw Error('Usage: npm run restore -- <encrypted backup> <new SQLite filename>');
  await restoreEncryptedBackup(source,target,process.env.TIMEX_BACKUP_KEY);console.log('Restored to new database. Existing database untouched; verify in isolation before rollout.');
 }else throw Error('Choose create or restore.');
}catch(e){console.error(e.status?e.message:'Backup/restore failed; verify paths, permission and configuration.');process.exitCode=1;}
