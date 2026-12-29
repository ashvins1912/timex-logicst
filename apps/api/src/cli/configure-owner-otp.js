import {openDb,verifyPassword} from '../../../../packages/db/src/db.js';
import {postgres} from '../../../../packages/db/src/cloud/postgres.js';
import {validPair} from '../services/otp-contacts.js';
import {revoke} from '../routes/masters.js';
import {securityAudit} from '../routes/security.js';
const {TIMEX_OWNER_ID:id,TIMEX_OWNER_PASSWORD:password,TIMEX_OWNER_OTP_DESTINATION:primary,TIMEX_OWNER_OTP_SECONDARY:secondary=''}=process.env;
if(!id||!password||password.length>512||!primary||!validPair(primary.trim(),secondary.trim())){console.error('Set Owner ID, current password, verified primary contact and optional alternate contact privately.');process.exit(1);}
const db=process.argv.includes('--postgres')?postgres():openDb();
try{
 db.exec('BEGIN IMMEDIATE');
 try{
  const owner=db.prepare("SELECT id,password_hash FROM employees WHERE id=? AND role='owner' AND active=1").get(id.trim().toUpperCase());
  if(!owner||!verifyPassword(password,owner.password_hash))throw Error();
  db.prepare('UPDATE employees SET otp_destination=?,otp_secondary=? WHERE id=?').run(primary.trim(),secondary.trim(),owner.id);
  revoke(db,owner.id);securityAudit(db,owner.id,'owner_otp_contacts_updated','employee');db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
 console.log('Owner contacts updated; existing login sessions and challenges cleared.');
}catch{console.error('Owner contact update failed. No changes made.');process.exitCode=1;}finally{db.close();}
