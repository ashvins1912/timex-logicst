import {SCHEMA_VERSION} from '../../../../packages/db/src/schema-version.js';
import {DatabaseSync} from 'node:sqlite';
import {lstat} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {otpConfiguration,webhookConfig} from './messaging.js';
import {contactChannel,validPair} from './otp-contacts.js';
export const requiredManualGates=[
 'Verify actual India VPS location, encrypted volume, restricted firewall, real public HTTPS and certificate renewal.',
 'Verify real provider OTP delivery to registered consenting test users; confirm SMS DLT and sender domain for full rollout.',
 'Rehearse real device/mobile browser, printer and barcode scanner; validate offline retry, role isolation and credit secrecy.',
 'Reconcile source bookings, exact bilty identifiers, duplicate/blank-source quarantine, opening balances and rate/employee permissions.',
 'Verify independent offsite backup, restore rehearsal, retained key, operating monitoring and documented rollback.',
 'Approve GST/payroll/vendor accounting and owner sign-off before migrating real workflows.'
];
const privateStat=async(path,dir)=>{try{const st=await lstat(path);return !st.isSymbolicLink()&&(dir?st.isDirectory():st.isFile())&&(st.mode&0o077)===0;}catch{return false;}};
export async function releasePreflight({env=process.env,mode='full'}={}){
 if(!['pilot','full'].includes(mode))throw Error('Choose mode pilot or full.');
 const checks=[],add=(name,ok)=>checks.push({name,pass:Boolean(ok)});
 let validOrigin=false;try{const o=new URL(env.TIMEX_PUBLIC_ORIGIN);validOrigin=o.protocol==='https:'&&o.origin===env.TIMEX_PUBLIC_ORIGIN&&!o.username&&!o.password&&!['localhost','127.0.0.1','[::1]'].includes(o.hostname);}catch{}
 add('Production mode enabled',env.NODE_ENV==='production');
 add('Exact non-loopback public HTTPS origin',validOrigin);
 add('Random OTP secret configured (length only; entropy requires operator verification)',typeof env.TIMEX_OTP_SECRET==='string'&&env.TIMEX_OTP_SECRET.length>=32&&env.TIMEX_OTP_SECRET!=='REPLACE_ME');
 add('Development OTP disabled',env.TIMEX_DEV_OTP!=='1');
 const otp=otpConfiguration(env);
 add('OTP provider configured for release scope',otp&&(mode==='pilot'||otp.channels.length===2));
 if(mode==='full')add('Official salary document gateway configured',webhookConfig(env.TIMEX_WHATSAPP_WEBHOOK,env.TIMEX_WHATSAPP_WEBHOOK_TOKEN));
 const bkey=typeof env.TIMEX_BACKUP_KEY==='string'?Buffer.from(env.TIMEX_BACKUP_KEY,'base64'):Buffer.alloc(0);
 add('Canonical 32-byte backup key',bkey.length===32&&bkey.toString('base64')===env.TIMEX_BACKUP_KEY);bkey.fill(0);
 add('Backup hour valid',/^([0-9]|1[0-9]|2[0-3])$/.test(String(env.TIMEX_BACKUP_HOUR??'2')));
 add('Private existing absolute backup directory',Boolean(env.TIMEX_BACKUP_DIR&&isAbsolute(env.TIMEX_BACKUP_DIR)&&await privateStat(env.TIMEX_BACKUP_DIR,true)));
 const path=env.TIMEX_DB,dbPath=Boolean(path&&isAbsolute(path)&&await privateStat(path,false)&&await privateStat(dirname(path),true));add('Private existing absolute database and directory',dbPath);
 let stats=null;
 if(dbPath){let db;try{
  db=new DatabaseSync(path,{readOnly:true});db.exec('PRAGMA query_only=ON');
  const version=db.prepare('PRAGMA user_version').get().user_version;add('Database at supported schema v'+SCHEMA_VERSION,version===SCHEMA_VERSION);
  add('SQLite integrity and foreign keys valid',db.prepare('PRAGMA integrity_check').all().every(r=>r.integrity_check==='ok')&&!db.prepare('PRAGMA foreign_key_check').all().length);
  if(version===SCHEMA_VERSION){
   const staff=db.prepare('SELECT role,active,branch_id,otp_destination,otp_secondary,must_change_password FROM employees').all(),active=staff.filter(x=>x.active===1),owners=active.filter(x=>x.role==='owner');
   const owner=owners[0];add('Exactly one active owner with valid registered OTP contact',owners.length===1&&validPair(owner.otp_destination,owner.otp_secondary)&&otp?.channels.includes(contactChannel(owner.otp_destination)));
   const branches=db.prepare('SELECT id FROM branches WHERE active=1').all(),branchIds=new Set(branches.map(x=>x.id)),bookings=db.prepare('SELECT count(*) n FROM consignments').get().n;
   stats={activeEmployees:active.length,activeBranches:branches.length,bookings};
   if(mode==='pilot')add('Owner-only pilot database, no operational bookings or other employee accounts',staff.length===1&&bookings===0);
   else{
    add('All active users have valid primary OTP and branch permission',active.every(x=>validPair(x.otp_destination,x.otp_secondary)&&otp?.channels.includes(contactChannel(x.otp_destination))&&(x.role==='owner'||branchIds.has(x.branch_id))));
    add('Operational branches and employee accounts provisioned',branches.length>0&&active.some(x=>x.role!=='owner'));
    add('Operational bookings staged/imported and present (reconciliation still manual)',bookings>0);
    add('GST profiles for active branches present (tax approval still manual)',db.prepare("SELECT count(*) n FROM branches b LEFT JOIN gst_profiles g ON g.branch_id=b.id WHERE b.active=1 AND g.branch_id IS NULL").get().n===0);
    add('No duplicate exact textual bilty identities',db.prepare('SELECT count(*) n FROM (SELECT CAST(bilty_no AS TEXT) FROM consignments GROUP BY CAST(bilty_no AS TEXT) HAVING count(*)>1)').get().n===0);
   }
  }
 }catch{add('Read-only database inspection completed',false);}finally{db?.close();}}
 else add('Read-only database inspection completed',false);
 return {mode,deployMode:String(env.TIMEX_DEPLOY_MODE||'retain').toLowerCase(),wheelseyeTokenConfigured:Boolean(env.TIMEX_WHEELSEYE_API_TOKEN?.trim()),configurationChecksPassed:checks.every(x=>x.pass),checks,stats,manualGates:requiredManualGates,liveReady:false};
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
 try{const mode=process.argv[2]??'full';const result=await releasePreflight({mode});console.log(JSON.stringify(result,null,2));process.exitCode=result.configurationChecksPassed?0:2;}catch{console.error('Preflight could not complete. Specify pilot or full; inspect configuration privately.');process.exitCode=2;}
}
