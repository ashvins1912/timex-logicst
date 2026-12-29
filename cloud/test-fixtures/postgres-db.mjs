// Only imported by the isolated PostgreSQL matrix. Translate TEST FIXTURE SQL;
// the business server receives raw, not this wrapper.
import {postgres} from '../postgres.js';
export * from '../../db.js';
export const testDb=Symbol.for('timex.test.pg.raw');
export function openDb(path){
 if(path!==':memory:'||process.env.TIMEX_DISPOSABLE_DB!=='yes'||process.env.VERCEL||!['localhost','127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname))throw Error('Requires disposable local fixture database');
 const raw=postgres(),prepare=raw.prepare.bind(raw),exec=raw.exec.bind(raw);
 const identities=new Set(prepare("SELECT table_name FROM information_schema.columns WHERE table_schema=current_schema() AND column_name='id' AND is_identity='YES'").all().map(r=>r.table_name));
 function fixturePrepare(statement){
  if(/^PRAGMA foreign_key_check$/i.test(statement))return prepare("SELECT conname FROM pg_constraint WHERE contype='f' AND NOT convalidated");
  if(/^PRAGMA user_version$/i.test(statement))return prepare('SELECT version AS user_version FROM timex_meta');
  statement=statement.replace(/\bX'([0-9a-f]+)'/gi,"decode('$1','hex')");
  const prepared=prepare(statement),match=/^\s*INSERT INTO (\w+)\s*(?:\(([^)]+)\))?\s*VALUES/i.exec(statement);
  if(!match||!identities.has(match[1])||(match[2]&&!match[2].split(',').some(c=>c.trim().toLowerCase()==='id')))return prepared;
  return {...prepared,run(...args){const r=prepared.run(...args);prepare(`SELECT setval(pg_get_serial_sequence(?, 'id'),COALESCE(MAX(id),0)+1,false) FROM ${match[1]}`).get(match[1]);return r;}};
 }
 return {[testDb]:raw,dialect:raw.dialect,get isTransaction(){return raw.isTransaction;},prepare:fixturePrepare,close:()=>raw.close(),exec(statement){if(['BEGIN','BEGIN IMMEDIATE','ROLLBACK','COMMIT'].includes(statement))return exec(statement);for(const s of statement.split(/;(?=(?:[^']*'[^']*')*[^']*$)/).map(x=>x.trim()).filter(Boolean))fixturePrepare(s).run();}};
}
