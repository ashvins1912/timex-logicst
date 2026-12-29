import {postgres} from '../../../../packages/db/src/cloud/postgres.js';
import { openDb,hashPassword } from '../../../../packages/db/src/db.js';
import {validPair} from '../services/otp-contacts.js';
const {TIMEX_OWNER_ID:id,TIMEX_OWNER_NAME:name,TIMEX_OWNER_PASSWORD:password,TIMEX_OWNER_OTP_DESTINATION:destination,TIMEX_OWNER_OTP_SECONDARY:alternate=''}=process.env;
if (!id?.trim() || id.trim().length>80 || !name?.trim() || !destination?.trim() || !validPair(destination.trim(),alternate.trim()) || !password || password.length<12 || password.length>512) {console.error('Set TIMEX_OWNER_ID, TIMEX_OWNER_NAME, TIMEX_OWNER_OTP_DESTINATION and TIMEX_OWNER_PASSWORD (12+ characters).');process.exit(1);}
const db=process.argv.includes('--postgres')?postgres():openDb();
if(db.prepare("SELECT id FROM employees WHERE role='owner'").get()) {console.error('Owner already exists. No changes made.');process.exit(1);}
db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,otp_secondary,role) VALUES(?,?,?,?,?,'owner')").run(id.trim().toUpperCase(),name.trim(),hashPassword(password),destination.trim(),alternate.trim());
console.log('Owner created.');db.close();
