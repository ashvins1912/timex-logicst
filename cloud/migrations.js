import {SCHEMA_VERSION} from '../schema-version.js';
// Ordered, additive, explicit PostgreSQL upgrades. Run in the migration
// transaction under the same advisory lock as business writes.
export const migrations=[{from:28,to:29,description:'Branch accounting period locks and bank reconciliation',async apply(query){
 await query(`CREATE TABLE account_period_locks(
  branch_id BIGINT PRIMARY KEY REFERENCES branches(id),
  closed_through TEXT NOT NULL,
  changed_by TEXT NOT NULL REFERENCES employees(id),
  changed_at TEXT NOT NULL,
  reason TEXT NOT NULL
 );
 CREATE TRIGGER changed AFTER INSERT OR UPDATE OR DELETE ON account_period_locks
 FOR EACH STATEMENT EXECUTE FUNCTION timex_changed();
 CREATE TABLE account_bank_reconciliations(
  entry_id BIGINT PRIMARY KEY REFERENCES account_entries(id),
  statement_date TEXT NOT NULL,statement_ref TEXT NOT NULL,
  amount_paise BIGINT NOT NULL CHECK(amount_paise<>0),
  matched_by TEXT NOT NULL REFERENCES employees(id),matched_at TEXT NOT NULL
 );
 CREATE TRIGGER changed AFTER INSERT OR UPDATE OR DELETE ON account_bank_reconciliations
 FOR EACH STATEMENT EXECUTE FUNCTION timex_changed();
 CREATE TABLE github_identities(
  employee_id TEXT PRIMARY KEY REFERENCES employees(id),
  github_user_id TEXT UNIQUE NOT NULL,
  linked_by TEXT NOT NULL REFERENCES employees(id),linked_at TEXT NOT NULL
 );
 CREATE TRIGGER changed AFTER INSERT OR UPDATE OR DELETE ON github_identities
 FOR EACH STATEMENT EXECUTE FUNCTION timex_changed();
 CREATE FUNCTION prevent_closed_period_post() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN
 IF EXISTS(SELECT 1 FROM account_period_locks WHERE branch_id=NEW.branch_id AND NEW.voucher_date<=closed_through)
 THEN RAISE EXCEPTION 'Accounting period closed'; END IF;
 RETURN NEW;
 END $$;
 CREATE TRIGGER prevent_closed_period_post BEFORE INSERT ON account_vouchers
 FOR EACH ROW EXECUTE FUNCTION prevent_closed_period_post()`);
}}];
export async function upgradeSchema(query,version){
 if(!Number.isInteger(version)||version<28||version>SCHEMA_VERSION)throw Error('Unsupported PostgreSQL schema version');
 while(version<SCHEMA_VERSION){
  const m=migrations.find(m=>m.from===version);
  if(!m||m.to!==version+1)throw Error('Missing ordered PostgreSQL migration from '+version);
  await m.apply(query);
  await query('UPDATE timex_meta SET version=$1 WHERE version=$2',[m.to,m.from]);
  version=m.to;
  console.log('Applied schema version',version,m.description);
 }
 return version;
}
