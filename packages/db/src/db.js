import { DatabaseSync } from 'node:sqlite';
import {locationKey} from '../../shared/src/location-scope.js';
import { mkdirSync, openSync, closeSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
export function openDb(path = process.env.TIMEX_DB || 'data/timex.sqlite') {
  if (path !== ':memory:') {mkdirSync(dirname(path), {recursive:true, mode:0o700});const fd=openSync(path,'a',0o600);closeSync(fd);chmodSync(path,0o600);}
  const db = new DatabaseSync(path);
  db.function('location_key',{deterministic:true},locationKey);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS branches(id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS employees(id TEXT PRIMARY KEY, name TEXT NOT NULL, password_hash TEXT NOT NULL, otp_destination TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','employee')), branch_id INTEGER REFERENCES branches(id), active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), code_hash TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS rate_limits(key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS consignments(id INTEGER PRIMARY KEY, bilty_no INTEGER UNIQUE NOT NULL, branch_id INTEGER NOT NULL REFERENCES branches(id), booked_on TEXT NOT NULL, destination TEXT NOT NULL, nag INTEGER NOT NULL CHECK(nag>0), weight_grams INTEGER NOT NULL CHECK(weight_grams>=0), amount_paise INTEGER NOT NULL CHECK(amount_paise>=0), status TEXT NOT NULL CHECK(status IN ('Booked','In transit','Delivered')));`);
  // Preserve existing 0.1 databases, including branch and employee references.
  if (db.prepare('PRAGMA user_version').get().user_version < 2) {
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
    try {
      if (db.prepare('PRAGMA user_version').get().user_version < 2) {
        db.exec(`ALTER TABLE branches ADD COLUMN city TEXT NOT NULL DEFAULT '';
          ALTER TABLE branches ADD COLUMN state TEXT NOT NULL DEFAULT '';
          ALTER TABLE branches ADD COLUMN address TEXT NOT NULL DEFAULT '';
          ALTER TABLE branches ADD COLUMN phone TEXT NOT NULL DEFAULT '';
          ALTER TABLE branches ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1));
          CREATE TABLE employees_new(
            id TEXT PRIMARY KEY, name TEXT NOT NULL, password_hash TEXT NOT NULL,
            otp_destination TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','admin','staff')),
            branch_id INTEGER REFERENCES branches(id), active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
            designation TEXT NOT NULL DEFAULT '', joining_date TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '', must_change_password INTEGER NOT NULL DEFAULT 0 CHECK(must_change_password IN (0,1))
          );
          INSERT INTO employees_new(id,name,password_hash,otp_destination,role,branch_id,active)
            SELECT id,name,password_hash,otp_destination,CASE role WHEN 'employee' THEN 'staff' ELSE role END,branch_id,active FROM employees;
          DROP TABLE employees;
          ALTER TABLE employees_new RENAME TO employees;
          CREATE UNIQUE INDEX single_owner ON employees(role) WHERE role='owner';
          CREATE TABLE employee_sequence(id INTEGER PRIMARY KEY CHECK(id=1), last_number INTEGER NOT NULL);
          INSERT INTO employee_sequence VALUES(1,0);
          CREATE TABLE master_audit(id INTEGER PRIMARY KEY, actor_id TEXT NOT NULL REFERENCES employees(id), action TEXT NOT NULL, entity TEXT NOT NULL, target_id TEXT NOT NULL, occurred_at TEXT NOT NULL);
          PRAGMA user_version=2;`);
        // Never reuse an existing numeric employee ID, even after migration.
        let max=0;
        for(const {id} of db.prepare('SELECT id FROM employees').all()){
          const match=/^TX-(\d{6,})$/.exec(id);
          if(match&&Number.isSafeInteger(Number(match[1])))max=Math.max(max,Number(match[1]));
        }
        db.prepare('UPDATE employee_sequence SET last_number=? WHERE id=1').run(max);
      }
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Existing database has invalid references');
      db.exec('COMMIT');
    } catch(error) {db.exec('ROLLBACK');db.close();throw error;}
    db.exec('PRAGMA foreign_keys=ON');
  }
  if(db.prepare('PRAGMA user_version').get().user_version<3){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<3){
        db.exec(`CREATE TABLE parties(
          id INTEGER PRIMARY KEY, branch_id INTEGER NOT NULL REFERENCES branches(id),
          code TEXT NOT NULL, name TEXT NOT NULL, city TEXT NOT NULL, address TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '', gstin TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),
          UNIQUE(branch_id,code));
          CREATE TABLE vehicles(
          id INTEGER PRIMARY KEY, branch_id INTEGER NOT NULL REFERENCES branches(id),
          registration TEXT UNIQUE NOT NULL, vehicle_type TEXT NOT NULL, capacity_grams INTEGER NOT NULL CHECK(capacity_grams>0),
          active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)));
          CREATE TABLE bilty_sequence(id INTEGER PRIMARY KEY CHECK(id=1), last_number INTEGER NOT NULL);
          INSERT INTO bilty_sequence SELECT 1,COALESCE(MAX(bilty_no),0) FROM consignments;
          CREATE TABLE booking_details(
          consignment_id INTEGER PRIMARY KEY REFERENCES consignments(id),
          client_id TEXT UNIQUE NOT NULL, initial_hash TEXT NOT NULL,
          created_by TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL, captured_at TEXT NOT NULL,
          consignor_id INTEGER NOT NULL REFERENCES parties(id), consignee_id INTEGER NOT NULL REFERENCES parties(id),
          consignor_snapshot TEXT NOT NULL, consignee_snapshot TEXT NOT NULL,
          vehicle_id INTEGER REFERENCES vehicles(id), vehicle_registration TEXT NOT NULL DEFAULT '',
          goods TEXT NOT NULL, rate_mode TEXT NOT NULL CHECK(rate_mode IN('NAG','WEIGHT','FIXED')),
          rate_paise INTEGER NOT NULL CHECK(rate_paise>=0), freight_paise INTEGER NOT NULL CHECK(freight_paise>=0),
          other_paise INTEGER NOT NULL CHECK(other_paise>=0), payment_mode TEXT NOT NULL CHECK(payment_mode IN('PAID','TO-PAY','CREDIT')),
          revision INTEGER NOT NULL DEFAULT 1);
          CREATE TABLE booking_edits(
          id INTEGER PRIMARY KEY, consignment_id INTEGER NOT NULL REFERENCES consignments(id),
          requested_by TEXT NOT NULL REFERENCES employees(id), requested_at TEXT NOT NULL, reason TEXT NOT NULL,
          expected_revision INTEGER NOT NULL, proposal TEXT NOT NULL, previous_values TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected')),
          decided_by TEXT REFERENCES employees(id), decided_at TEXT, decision_note TEXT NOT NULL DEFAULT '');
          CREATE UNIQUE INDEX one_pending_edit ON booking_edits(consignment_id) WHERE status='pending';
          CREATE INDEX consignments_branch ON consignments(branch_id,bilty_no);
          PRAGMA user_version=3;`);
      }
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<4){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<4){
        db.exec(`CREATE TABLE manifest_sequence(id INTEGER PRIMARY KEY CHECK(id=1),last_number INTEGER NOT NULL);
          INSERT INTO manifest_sequence VALUES(1,0);
          CREATE TABLE manifests(id INTEGER PRIMARY KEY, manifest_no INTEGER UNIQUE NOT NULL,
            origin_branch_id INTEGER NOT NULL REFERENCES branches(id), destination_branch_id INTEGER NOT NULL REFERENCES branches(id),
            vehicle_id INTEGER NOT NULL REFERENCES vehicles(id), vehicle_registration TEXT NOT NULL, capacity_grams INTEGER NOT NULL CHECK(capacity_grams>0),
            origin_name TEXT NOT NULL,destination_name TEXT NOT NULL,driver_name TEXT NOT NULL,driver_phone TEXT NOT NULL,
            remarks TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES employees(id),created_at TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN('Draft','Loading','Dispatched','Received','Cancelled')),
            dispatched_at TEXT, received_at TEXT, cancelled_at TEXT, CHECK(origin_branch_id<>destination_branch_id));
          CREATE UNIQUE INDEX vehicle_active_manifest ON manifests(vehicle_id) WHERE status IN('Draft','Loading','Dispatched');
          CREATE TABLE manifest_items(id INTEGER PRIMARY KEY,manifest_id INTEGER NOT NULL REFERENCES manifests(id),consignment_id INTEGER NOT NULL REFERENCES consignments(id),
            bilty_no INTEGER NOT NULL,nag INTEGER NOT NULL,weight_grams INTEGER NOT NULL, goods TEXT NOT NULL,destination TEXT NOT NULL,
            consignor_name TEXT NOT NULL,consignee_name TEXT NOT NULL,payment_mode TEXT NOT NULL,amount_paise INTEGER NOT NULL,
            loaded_at TEXT,outscan_at TEXT,inscan_at TEXT,released INTEGER NOT NULL DEFAULT 0 CHECK(released IN(0,1)),UNIQUE(manifest_id,consignment_id));
          CREATE UNIQUE INDEX consignment_one_manifest ON manifest_items(consignment_id) WHERE released=0;
          CREATE TABLE manifest_events(id INTEGER PRIMARY KEY,manifest_id INTEGER NOT NULL REFERENCES manifests(id),item_id INTEGER REFERENCES manifest_items(id),
            actor_id TEXT NOT NULL REFERENCES employees(id),branch_id INTEGER NOT NULL REFERENCES branches(id),event TEXT NOT NULL,occurred_at TEXT NOT NULL);
          CREATE TABLE vehicle_positions(vehicle_id INTEGER PRIMARY KEY REFERENCES vehicles(id),branch_id INTEGER NOT NULL REFERENCES branches(id),updated_at TEXT NOT NULL);
          PRAGMA user_version=4;`);
      }
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<5){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<5){
        db.exec(`CREATE TABLE shipment_receipts(
          item_id INTEGER PRIMARY KEY REFERENCES manifest_items(id), received_nag INTEGER NOT NULL CHECK(received_nag>=0),
          damaged_nag INTEGER NOT NULL CHECK(damaged_nag>=0 AND damaged_nag<=received_nag), note TEXT NOT NULL,
          resolved_received INTEGER, resolved_damaged INTEGER, resolution_note TEXT, resolved_by TEXT REFERENCES employees(id), resolved_at TEXT,
          CHECK(resolved_received IS NULL OR (resolved_received>=0 AND resolved_damaged>=0 AND resolved_damaged<=resolved_received)));
          INSERT INTO shipment_receipts(item_id,received_nag,damaged_nag,note) SELECT id,nag,0,'' FROM manifest_items WHERE inscan_at IS NOT NULL;
          CREATE TABLE delivery_records(consignment_id INTEGER PRIMARY KEY REFERENCES consignments(id),item_id INTEGER NOT NULL UNIQUE REFERENCES manifest_items(id),
            branch_id INTEGER NOT NULL REFERENCES branches(id), delivered_nag INTEGER NOT NULL CHECK(delivered_nag>0),
            receiver TEXT NOT NULL, note TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES employees(id), delivered_at TEXT NOT NULL,
            pod_type TEXT NOT NULL CHECK(pod_type IN('application/pdf','image/jpeg','image/png')),pod_bytes BLOB NOT NULL,pod_sha256 TEXT NOT NULL);
          CREATE INDEX receipts_resolved ON shipment_receipts(resolved_at);
          PRAGMA user_version=5;`);
      }
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<6){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<6){
        db.exec(`CREATE TABLE account_ledgers(id INTEGER PRIMARY KEY, branch_id INTEGER NOT NULL REFERENCES branches(id),
           code TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN('asset','liability','equity','income','expense')),
           subtype TEXT NOT NULL CHECK(subtype IN('cash','bank','party','income','tax','general')),
           party_id INTEGER UNIQUE REFERENCES parties(id), UNIQUE(branch_id,code));
          CREATE TABLE account_vouchers(id INTEGER PRIMARY KEY,branch_id INTEGER NOT NULL REFERENCES branches(id),
           kind TEXT NOT NULL CHECK(kind IN('receipt','payment','contra','journal','invoice','reversal')),
           voucher_date TEXT NOT NULL,narration TEXT NOT NULL,created_by TEXT NOT NULL REFERENCES employees(id),created_at TEXT NOT NULL,
           request_id TEXT UNIQUE NOT NULL,request_hash TEXT NOT NULL, reversal_of INTEGER UNIQUE REFERENCES account_vouchers(id));
          CREATE TABLE account_entries(id INTEGER PRIMARY KEY,voucher_id INTEGER NOT NULL REFERENCES account_vouchers(id),
           ledger_id INTEGER NOT NULL REFERENCES account_ledgers(id),debit INTEGER NOT NULL DEFAULT 0,credit INTEGER NOT NULL DEFAULT 0,
           CHECK((debit>0 AND credit=0) OR (credit>0 AND debit=0)));
          CREATE INDEX account_entries_ledger ON account_entries(ledger_id,voucher_id);
          CREATE INDEX account_vouchers_branch ON account_vouchers(branch_id,voucher_date,id);
          CREATE TABLE gst_profiles(branch_id INTEGER PRIMARY KEY REFERENCES branches(id),supplier TEXT NOT NULL,address TEXT NOT NULL,gstin TEXT NOT NULL,
           state_code TEXT NOT NULL,service_code TEXT NOT NULL,tax_mode TEXT NOT NULL CHECK(tax_mode IN('FCM','RCM','EXEMPT')),rate_bps INTEGER NOT NULL CHECK(rate_bps>=0),
           local_tax TEXT NOT NULL CHECK(local_tax IN('SGST','UTGST')),updated_by TEXT NOT NULL REFERENCES employees(id),updated_at TEXT NOT NULL);
          CREATE TABLE invoice_sequences(fy TEXT PRIMARY KEY,last_number INTEGER NOT NULL);
          CREATE TABLE freight_invoices(id INTEGER PRIMARY KEY,invoice_no TEXT UNIQUE NOT NULL,voucher_id INTEGER NOT NULL UNIQUE REFERENCES account_vouchers(id),
           branch_id INTEGER NOT NULL REFERENCES branches(id),party_id INTEGER NOT NULL REFERENCES parties(id),invoice_date TEXT NOT NULL,
           supplier_snapshot TEXT NOT NULL,party_snapshot TEXT NOT NULL,place_of_supply TEXT NOT NULL,delivery_address TEXT NOT NULL,tax_mode TEXT NOT NULL,
           rate_bps INTEGER NOT NULL,base_paise INTEGER NOT NULL,cgst INTEGER NOT NULL,sgst INTEGER NOT NULL,utgst INTEGER NOT NULL,igst INTEGER NOT NULL,
           total_paise INTEGER NOT NULL,liability_gstin TEXT NOT NULL,terms TEXT NOT NULL);
          CREATE TABLE freight_invoice_items(invoice_id INTEGER NOT NULL REFERENCES freight_invoices(id),
           consignment_id INTEGER UNIQUE NOT NULL REFERENCES consignments(id),snapshot TEXT NOT NULL,amount_paise INTEGER NOT NULL,PRIMARY KEY(invoice_id,consignment_id));
          CREATE TABLE invoice_allocations(voucher_id INTEGER PRIMARY KEY REFERENCES account_vouchers(id),invoice_id INTEGER NOT NULL REFERENCES freight_invoices(id),amount_paise INTEGER NOT NULL CHECK(amount_paise>0));
          PRAGMA user_version=6;`);
      }
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<7){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<7){
        db.exec(`CREATE TABLE credit_rates(id INTEGER PRIMARY KEY,branch_id INTEGER NOT NULL REFERENCES branches(id),party_id INTEGER NOT NULL REFERENCES parties(id),
          destination TEXT NOT NULL,destination_key TEXT NOT NULL,rate_mode TEXT NOT NULL CHECK(rate_mode IN('NAG','WEIGHT','FIXED')),
          rate_paise INTEGER NOT NULL CHECK(rate_paise>=0),minimum_paise INTEGER NOT NULL CHECK(minimum_paise>=0),
          revision INTEGER NOT NULL DEFAULT 1,active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),
          updated_by TEXT NOT NULL REFERENCES employees(id),updated_at TEXT NOT NULL,UNIQUE(branch_id,party_id,destination_key));
          ALTER TABLE booking_details ADD COLUMN credit_party_id INTEGER REFERENCES parties(id);
          ALTER TABLE booking_details ADD COLUMN credit_rate_snapshot TEXT;
          PRAGMA user_version=7;`);
      }
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<8){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<8){
        db.exec(`ALTER TABLE booking_details ADD COLUMN credit_pricing_pending INTEGER NOT NULL DEFAULT 0 CHECK(credit_pricing_pending IN(0,1)); PRAGMA user_version=8;`);
      }
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<9){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`
        CREATE TABLE hr_joining(employee_id TEXT PRIMARY KEY REFERENCES employees(id),profile_json TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,verified_by TEXT REFERENCES employees(id),verified_at TEXT,updated_at TEXT NOT NULL);
        CREATE TABLE hr_documents(id INTEGER PRIMARY KEY,employee_id TEXT NOT NULL REFERENCES employees(id),kind TEXT NOT NULL,name TEXT NOT NULL,mime TEXT NOT NULL,content BLOB NOT NULL,uploaded_by TEXT NOT NULL REFERENCES employees(id),uploaded_at TEXT NOT NULL,UNIQUE(employee_id,kind));
        CREATE TABLE hr_attendance(employee_id TEXT NOT NULL REFERENCES employees(id),day TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN('present','half','absent','off','paid_leave','unpaid_leave')),note TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES employees(id),updated_at TEXT NOT NULL,PRIMARY KEY(employee_id,day));
        CREATE TABLE hr_leave(id INTEGER PRIMARY KEY,employee_id TEXT NOT NULL REFERENCES employees(id),start_day TEXT NOT NULL,end_day TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN('paid','unpaid')),reason TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected')),decided_by TEXT REFERENCES employees(id),decision_note TEXT,created_at TEXT NOT NULL);
        CREATE TABLE hr_salary(employee_id TEXT NOT NULL REFERENCES employees(id),effective_month TEXT NOT NULL,basic INTEGER NOT NULL,allowance INTEGER NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(employee_id,effective_month));
        CREATE TABLE hr_balances(id INTEGER PRIMARY KEY,employee_id TEXT NOT NULL REFERENCES employees(id),kind TEXT NOT NULL CHECK(kind IN('advance','loan')),amount INTEGER NOT NULL CHECK(amount>0),day TEXT NOT NULL,note TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES employees(id),request_id TEXT NOT NULL UNIQUE);
        CREATE TABLE hr_payroll(id INTEGER PRIMARY KEY,employee_id TEXT NOT NULL REFERENCES employees(id),month TEXT NOT NULL,snapshot TEXT NOT NULL,net INTEGER NOT NULL,advance_recovery INTEGER NOT NULL,loan_recovery INTEGER NOT NULL,created_by TEXT NOT NULL REFERENCES employees(id),created_at TEXT NOT NULL,paid_at TEXT,payment_ref TEXT,UNIQUE(employee_id,month));
        PRAGMA user_version=9;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<10){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`
        CREATE TABLE hr_recoveries(id INTEGER PRIMARY KEY,employee_id TEXT NOT NULL REFERENCES employees(id),kind TEXT NOT NULL CHECK(kind IN('advance','loan')),amount INTEGER NOT NULL CHECK(amount>0),day TEXT NOT NULL,note TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES employees(id),request_id TEXT NOT NULL UNIQUE);
        CREATE TABLE hr_fuel(id INTEGER PRIMARY KEY,employee_id TEXT NOT NULL REFERENCES employees(id),vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),vehicle_registration TEXT NOT NULL,day TEXT NOT NULL,litres_milli INTEGER NOT NULL CHECK(litres_milli>0),amount INTEGER NOT NULL CHECK(amount>0),odometer INTEGER,mode TEXT NOT NULL CHECK(mode IN('company','advance')),note TEXT NOT NULL,advance_id INTEGER UNIQUE REFERENCES hr_balances(id),actor_id TEXT NOT NULL REFERENCES employees(id),request_id TEXT NOT NULL UNIQUE);
        CREATE INDEX hr_recoveries_employee_day ON hr_recoveries(employee_id,day);
        CREATE INDEX hr_fuel_employee_day ON hr_fuel(employee_id,day);
        PRAGMA user_version=10;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<11){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`
        CREATE TABLE hr_whatsapp_contacts(employee_id TEXT PRIMARY KEY REFERENCES employees(id),number TEXT NOT NULL,consent INTEGER NOT NULL CHECK(consent IN(0,1)),verified_by TEXT NOT NULL REFERENCES employees(id),updated_at TEXT NOT NULL);
        CREATE TABLE hr_whatsapp_outbox(payroll_id INTEGER PRIMARY KEY REFERENCES hr_payroll(id),employee_id TEXT NOT NULL REFERENCES employees(id),recipient TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN('pending','sending','accepted','failed')),attempts INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL,provider_ref TEXT);
        PRAGMA user_version=11;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<12){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`
        CREATE TABLE hr_delivery_fuel(id INTEGER PRIMARY KEY,employee_id TEXT NOT NULL REFERENCES employees(id),branch_id INTEGER REFERENCES branches(id),day TEXT NOT NULL,route TEXT NOT NULL,vehicle TEXT NOT NULL,distance_milli INTEGER CHECK(distance_milli IS NULL OR distance_milli>=0),amount INTEGER NOT NULL CHECK(amount>0),reference TEXT NOT NULL,settlement TEXT NOT NULL CHECK(settlement IN('separate','salary')),paid_day TEXT,payment_ref TEXT,actor_id TEXT NOT NULL REFERENCES employees(id),request_id TEXT NOT NULL UNIQUE);
        CREATE INDEX hr_delivery_fuel_employee_day ON hr_delivery_fuel(employee_id,day);
        PRAGMA user_version=12;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<13){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`
        CREATE TABLE security_audit(id INTEGER PRIMARY KEY,actor_id TEXT REFERENCES employees(id),action TEXT NOT NULL,target TEXT NOT NULL,outcome TEXT NOT NULL,occurred_at TEXT NOT NULL);
        CREATE INDEX security_audit_time ON security_audit(occurred_at,id);
        PRAGMA user_version=13;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<14){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(!db.prepare('PRAGMA table_info(employees)').all().some(c=>c.name==='otp_secondary'))db.exec("ALTER TABLE employees ADD COLUMN otp_secondary TEXT NOT NULL DEFAULT ''");
      db.exec('PRAGMA user_version=14; COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<15){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(!db.prepare('PRAGMA table_info(booking_details)').all().some(c=>c.name==='courier_family')){
        db.exec(`CREATE TABLE booking_details_new(
          consignment_id INTEGER PRIMARY KEY REFERENCES consignments(id), client_id TEXT UNIQUE NOT NULL, initial_hash TEXT NOT NULL,
          created_by TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL, captured_at TEXT NOT NULL,
          consignor_id INTEGER NOT NULL REFERENCES parties(id), consignee_id INTEGER NOT NULL REFERENCES parties(id),
          consignor_snapshot TEXT NOT NULL, consignee_snapshot TEXT NOT NULL,
          vehicle_id INTEGER REFERENCES vehicles(id), vehicle_registration TEXT NOT NULL DEFAULT '',
          goods TEXT NOT NULL, rate_mode TEXT NOT NULL CHECK(rate_mode IN('NAG','WEIGHT','FIXED')),
          rate_paise INTEGER NOT NULL CHECK(rate_paise>=0), freight_paise INTEGER NOT NULL CHECK(freight_paise>=0),
          other_paise INTEGER NOT NULL CHECK(other_paise>=0), payment_mode TEXT NOT NULL CHECK(payment_mode IN('PAID','TO-PAY','CREDIT','COURIER')),
          revision INTEGER NOT NULL DEFAULT 1, credit_party_id INTEGER REFERENCES parties(id), credit_rate_snapshot TEXT,
          credit_pricing_pending INTEGER NOT NULL DEFAULT 0 CHECK(credit_pricing_pending IN(0,1)),
          courier_family TEXT CHECK(courier_family IN('BLUE DART','BLUE DART RTO','DTDC','DTDC RTO')),
          CHECK((payment_mode='COURIER' AND courier_family IS NOT NULL) OR (payment_mode<>'COURIER' AND courier_family IS NULL)));
          INSERT INTO booking_details_new SELECT *,NULL FROM booking_details;
          DROP TABLE booking_details; ALTER TABLE booking_details_new RENAME TO booking_details;`);
      }
      db.exec(`CREATE TABLE IF NOT EXISTS courier_lanes(employee_id TEXT PRIMARY KEY REFERENCES employees(id), lane INTEGER NOT NULL UNIQUE CHECK(lane BETWEEN 1 AND 99));
        CREATE TABLE IF NOT EXISTS courier_sequences(prefix INTEGER PRIMARY KEY CHECK(prefix BETWEEN 8101 AND 8499), last_number INTEGER NOT NULL CHECK(last_number BETWEEN 0 AND 99999));
        PRAGMA user_version=15;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<16){
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<16){
        // No affinity: numeric series remain integers and imported exact identifiers stay strings.
        // Keep all existing IDs, booking/manifest references and rows.
        const type=db.prepare('PRAGMA table_info(consignments)').all().find(c=>c.name==='bilty_no').type;
        if(type){
          db.exec(`CREATE TABLE consignments_new(id INTEGER PRIMARY KEY, bilty_no NOT NULL CHECK(typeof(bilty_no)='text' OR (typeof(bilty_no) IN ('integer','real') AND bilty_no=CAST(bilty_no AS INTEGER) AND bilty_no>0)), branch_id INTEGER NOT NULL REFERENCES branches(id), booked_on TEXT NOT NULL, destination TEXT NOT NULL, nag INTEGER NOT NULL CHECK(nag>0), weight_grams INTEGER NOT NULL CHECK(weight_grams>=0), amount_paise INTEGER NOT NULL CHECK(amount_paise>=0), status TEXT NOT NULL CHECK(status IN ('Booked','In transit','Delivered')));
            INSERT INTO consignments_new SELECT * FROM consignments;
            DROP TABLE consignments; ALTER TABLE consignments_new RENAME TO consignments;
            CREATE INDEX consignments_branch ON consignments(branch_id,bilty_no);`);
        }
        db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS bilty_exact_text ON consignments(CASE WHEN typeof(bilty_no) IN ('integer','real') THEN CAST(CAST(bilty_no AS INTEGER) AS TEXT) ELSE CAST(bilty_no AS TEXT) END);
          CREATE TABLE IF NOT EXISTS migration_booking_ids(source_booking_id TEXT PRIMARY KEY,consignment_id INTEGER UNIQUE NOT NULL REFERENCES consignments(id));
          PRAGMA user_version=16;`);
      }
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
    db.exec('PRAGMA foreign_keys=ON');
  }
  if(db.prepare('PRAGMA user_version').get().user_version<17){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`CREATE TABLE IF NOT EXISTS courier_rates(id INTEGER PRIMARY KEY,branch_id INTEGER NOT NULL REFERENCES branches(id),party_id INTEGER NOT NULL REFERENCES parties(id),location_key TEXT NOT NULL,location TEXT NOT NULL,rate_paise INTEGER NOT NULL CHECK(rate_paise>0),minimum_paise INTEGER NOT NULL CHECK(minimum_paise>=0),revision INTEGER NOT NULL DEFAULT 1,active INTEGER NOT NULL CHECK(active IN(0,1)),updated_by TEXT NOT NULL REFERENCES employees(id),updated_at TEXT NOT NULL,UNIQUE(branch_id,party_id,location_key));
        PRAGMA user_version=17;`);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<18){
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
    try{
      if(!db.prepare('PRAGMA table_info(employees)').all().some(c=>c.name==='accountant_all_branches')){
        db.exec(`CREATE TABLE employees_new(
          id TEXT PRIMARY KEY,name TEXT NOT NULL,password_hash TEXT NOT NULL,otp_destination TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('owner','admin','staff','accountant')),
          branch_id INTEGER REFERENCES branches(id),active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),
          designation TEXT NOT NULL DEFAULT '',joining_date TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT '',
          must_change_password INTEGER NOT NULL DEFAULT 0 CHECK(must_change_password IN(0,1)),
          otp_secondary TEXT NOT NULL DEFAULT '',accountant_all_branches INTEGER NOT NULL DEFAULT 0 CHECK(accountant_all_branches IN(0,1)),
          CHECK(role='accountant' OR accountant_all_branches=0));
          INSERT INTO employees_new(id,name,password_hash,otp_destination,role,branch_id,active,designation,joining_date,created_at,must_change_password,otp_secondary)
          SELECT id,name,password_hash,otp_destination,role,branch_id,active,designation,joining_date,created_at,must_change_password,otp_secondary FROM employees;
          DROP TABLE employees; ALTER TABLE employees_new RENAME TO employees;
          CREATE UNIQUE INDEX single_owner ON employees(role) WHERE role='owner';`);
      }
      db.exec('PRAGMA user_version=18;');
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
    db.exec('PRAGMA foreign_keys=ON');
  }
  if(db.prepare('PRAGMA user_version').get().user_version<19){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`CREATE TABLE IF NOT EXISTS staff_collections(
        consignment_id INTEGER NOT NULL REFERENCES consignments(id),phase TEXT NOT NULL CHECK(phase IN('BOOKING','DELIVERY')),
        branch_id INTEGER NOT NULL REFERENCES branches(id),employee_id TEXT NOT NULL REFERENCES employees(id),collection_day TEXT NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN('CASH','UPI','N/A','SHOP CREDIT','NEELESH HOLD','STAFF HOLD','SHOP HOLD')),
        amount_paise INTEGER NOT NULL CHECK(amount_paise>=0),recorded_by TEXT NOT NULL REFERENCES employees(id),recorded_at TEXT NOT NULL,
        CHECK(phase<>'BOOKING' OR mode IN('CASH','UPI')),
        PRIMARY KEY(consignment_id,phase));
        CREATE TABLE IF NOT EXISTS staff_deposits(
        id INTEGER PRIMARY KEY,client_id TEXT NOT NULL UNIQUE,branch_id INTEGER NOT NULL REFERENCES branches(id),employee_id TEXT NOT NULL REFERENCES employees(id),
        collection_day TEXT NOT NULL,deposit_day TEXT NOT NULL,cash_paise INTEGER NOT NULL CHECK(cash_paise>=0),upi_paise INTEGER NOT NULL CHECK(upi_paise>=0),
        legacy_unsplit_paise INTEGER NOT NULL DEFAULT 0 CHECK(legacy_unsplit_paise>=0),note TEXT NOT NULL,recorded_by TEXT NOT NULL REFERENCES employees(id),recorded_at TEXT NOT NULL,
        CHECK(cash_paise+upi_paise+legacy_unsplit_paise>0));
        CREATE INDEX IF NOT EXISTS staff_collections_day ON staff_collections(branch_id,collection_day,employee_id);
        CREATE INDEX IF NOT EXISTS staff_deposits_day ON staff_deposits(branch_id,collection_day,employee_id);
        CREATE TRIGGER IF NOT EXISTS preserve_collected_booking_amount BEFORE UPDATE OF amount_paise ON consignments 
          WHEN NEW.amount_paise<>OLD.amount_paise AND EXISTS(SELECT 1 FROM staff_collections s WHERE s.consignment_id=OLD.id AND s.phase='BOOKING')
          BEGIN SELECT RAISE(ABORT,'Recorded PAID collection prevents changing booking amount'); END;
        CREATE TRIGGER IF NOT EXISTS preserve_collected_booking_type BEFORE UPDATE OF payment_mode ON booking_details
          WHEN NEW.payment_mode<>OLD.payment_mode AND EXISTS(SELECT 1 FROM staff_collections s WHERE s.consignment_id=OLD.consignment_id)
          BEGIN SELECT RAISE(ABORT,'Recorded collection prevents changing payment type'); END;
        PRAGMA user_version=19;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<20){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`CREATE TABLE IF NOT EXISTS staff_cash_corrections(
        id INTEGER PRIMARY KEY,request_id TEXT NOT NULL UNIQUE,request_hash TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN('COLLECTION','DEPOSIT')),
        consignment_id INTEGER,phase TEXT,deposit_id INTEGER REFERENCES staff_deposits(id),
        revision INTEGER NOT NULL CHECK(revision>0),before_json TEXT NOT NULL CHECK(json_valid(before_json)),after_json TEXT NOT NULL CHECK(json_valid(after_json)),
        reason TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES employees(id),created_at TEXT NOT NULL,
        FOREIGN KEY(consignment_id,phase) REFERENCES staff_collections(consignment_id,phase),
        CHECK((kind='COLLECTION' AND consignment_id IS NOT NULL AND phase IN('BOOKING','DELIVERY') AND deposit_id IS NULL) OR
              (kind='DEPOSIT' AND deposit_id IS NOT NULL AND consignment_id IS NULL AND phase IS NULL)));
        CREATE UNIQUE INDEX IF NOT EXISTS one_collection_correction_revision ON staff_cash_corrections(consignment_id,phase,revision) WHERE kind='COLLECTION';
        CREATE UNIQUE INDEX IF NOT EXISTS one_deposit_correction_revision ON staff_cash_corrections(deposit_id,revision) WHERE kind='DEPOSIT';
        CREATE VIEW IF NOT EXISTS effective_staff_collections AS SELECT s.consignment_id,s.phase,s.branch_id,s.employee_id,s.collection_day,
          COALESCE(json_extract(c.after_json,'$.mode'),s.mode) mode,COALESCE(json_extract(c.after_json,'$.amount_paise'),s.amount_paise) amount_paise,
          s.recorded_by,s.recorded_at,COALESCE(c.revision,0) correction_revision,c.actor_id corrected_by,c.created_at corrected_at
          FROM staff_collections s LEFT JOIN staff_cash_corrections c ON c.id=(SELECT id FROM staff_cash_corrections x WHERE x.kind='COLLECTION' AND x.consignment_id=s.consignment_id AND x.phase=s.phase ORDER BY x.revision DESC LIMIT 1);
        CREATE VIEW IF NOT EXISTS effective_staff_deposits AS SELECT s.id,s.client_id,s.branch_id,s.employee_id,s.collection_day,s.deposit_day,
          COALESCE(json_extract(c.after_json,'$.cash_paise'),s.cash_paise) cash_paise,COALESCE(json_extract(c.after_json,'$.upi_paise'),s.upi_paise) upi_paise,
          s.legacy_unsplit_paise,s.note,s.recorded_by,s.recorded_at,COALESCE(c.revision,0) correction_revision,c.actor_id corrected_by,c.created_at corrected_at
          FROM staff_deposits s LEFT JOIN staff_cash_corrections c ON c.id=(SELECT id FROM staff_cash_corrections x WHERE x.kind='DEPOSIT' AND x.deposit_id=s.id ORDER BY x.revision DESC LIMIT 1);
        PRAGMA user_version=20;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<21){
    db.exec('PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE');
    try{
      // Rebuild only the prior stricter CHECK; retain original identifiers and every existing field.
      const oldSql=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='booking_details'").get()?.sql||'';
      if(oldSql.includes("payment_mode='COURIER' AND courier_family IS NOT NULL")){
        db.exec(`CREATE TABLE booking_details_v21(
          consignment_id INTEGER PRIMARY KEY REFERENCES consignments(id), client_id TEXT UNIQUE NOT NULL, initial_hash TEXT NOT NULL,
          created_by TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL, captured_at TEXT NOT NULL,
          consignor_id INTEGER NOT NULL REFERENCES parties(id), consignee_id INTEGER NOT NULL REFERENCES parties(id),
          consignor_snapshot TEXT NOT NULL, consignee_snapshot TEXT NOT NULL,
          vehicle_id INTEGER REFERENCES vehicles(id), vehicle_registration TEXT NOT NULL DEFAULT '',
          goods TEXT NOT NULL, rate_mode TEXT NOT NULL CHECK(rate_mode IN('NAG','WEIGHT','FIXED')),
          rate_paise INTEGER NOT NULL CHECK(rate_paise>=0), freight_paise INTEGER NOT NULL CHECK(freight_paise>=0),
          other_paise INTEGER NOT NULL CHECK(other_paise>=0), payment_mode TEXT NOT NULL CHECK(payment_mode IN('PAID','TO-PAY','CREDIT','COURIER')),
          revision INTEGER NOT NULL DEFAULT 1, credit_party_id INTEGER REFERENCES parties(id), credit_rate_snapshot TEXT,
          credit_pricing_pending INTEGER NOT NULL DEFAULT 0 CHECK(credit_pricing_pending IN(0,1)),
          courier_family TEXT CHECK(courier_family IN('BLUE DART','BLUE DART RTO','DTDC','DTDC RTO')),
          CHECK(payment_mode='COURIER' OR courier_family IS NULL));
          INSERT INTO booking_details_v21 SELECT * FROM booking_details;
          DROP TABLE booking_details; ALTER TABLE booking_details_v21 RENAME TO booking_details;
          CREATE TRIGGER IF NOT EXISTS preserve_collected_booking_type BEFORE UPDATE OF payment_mode ON booking_details
            WHEN NEW.payment_mode<>OLD.payment_mode AND EXISTS(SELECT 1 FROM staff_collections s WHERE s.consignment_id=OLD.consignment_id)
            BEGIN SELECT RAISE(ABORT,'Recorded collection prevents changing payment type'); END;`);
      }else if(!oldSql.includes("payment_mode='COURIER' OR courier_family IS NULL"))throw Error('Unknown booking schema; refuse migration');
      db.exec('PRAGMA user_version=21;');
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
    db.exec('PRAGMA foreign_keys=ON');
  }
  if(db.prepare('PRAGMA user_version').get().user_version<22){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`CREATE TABLE IF NOT EXISTS employee_location_scopes(
        employee_id TEXT PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
        branch_id INTEGER NOT NULL REFERENCES branches(id));
        CREATE TABLE IF NOT EXISTS employee_allowed_locations(
        employee_id TEXT NOT NULL REFERENCES employee_location_scopes(employee_id) ON DELETE CASCADE,
        location_key TEXT NOT NULL, location_name TEXT NOT NULL,
        PRIMARY KEY(employee_id,location_key));
        PRAGMA user_version=22;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<23){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(!db.prepare('PRAGMA table_info(hr_salary)').all().some(c=>c.name==='calculation_mode'))db.exec("ALTER TABLE hr_salary ADD COLUMN calculation_mode TEXT NOT NULL DEFAULT 'attendance' CHECK(calculation_mode IN('attendance','fixed'))");
      db.exec(`CREATE TABLE IF NOT EXISTS hr_attendance_shifts(
        employee_id TEXT NOT NULL, day TEXT NOT NULL,
        opening_time TEXT, closing_time TEXT, route TEXT CHECK(route IN('WDN Route','ANU Route','JBP Route','Local')),
        rest_from_day TEXT,
        PRIMARY KEY(employee_id,day),
        FOREIGN KEY(employee_id,day) REFERENCES hr_attendance(employee_id,day) ON DELETE CASCADE,
        CHECK(closing_time IS NULL OR route='WDN Route'),
        CHECK(rest_from_day IS NULL OR (route IS NULL AND opening_time IS NULL AND closing_time IS NULL)));
        CREATE TABLE IF NOT EXISTS hr_attendance_grants(
          supervisor_id TEXT NOT NULL REFERENCES employees(id),employee_id TEXT NOT NULL REFERENCES employees(id),branch_id INTEGER NOT NULL REFERENCES branches(id),
          PRIMARY KEY(supervisor_id,employee_id));
        PRAGMA user_version=23;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<24){
    db.exec('BEGIN IMMEDIATE');
    try{
      const existing=new Set(db.prepare('PRAGMA table_info(gst_profiles)').all().map(c=>c.name));
      for(const col of ['bank_name','bank_account_name','bank_account_no','bank_ifsc'])if(!existing.has(col))db.exec("ALTER TABLE gst_profiles ADD COLUMN "+col+" TEXT NOT NULL DEFAULT ''");
      if(!existing.has('round_invoice'))db.exec("ALTER TABLE gst_profiles ADD COLUMN round_invoice INTEGER NOT NULL DEFAULT 0 CHECK(round_invoice IN(0,1))");
      if(!db.prepare('PRAGMA table_info(freight_invoices)').all().some(c=>c.name==='roundoff_paise'))db.exec("ALTER TABLE freight_invoices ADD COLUMN roundoff_paise INTEGER NOT NULL DEFAULT 0 CHECK(roundoff_paise BETWEEN -49 AND 50)");
      db.exec('PRAGMA user_version=24;');
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<25){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`CREATE TABLE IF NOT EXISTS delivery_vendors(
        id INTEGER PRIMARY KEY,code TEXT NOT NULL UNIQUE,name TEXT NOT NULL,branch_id INTEGER NOT NULL REFERENCES branches(id),created_by TEXT NOT NULL REFERENCES employees(id),created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS vendor_contracts(
          vendor_id INTEGER NOT NULL REFERENCES delivery_vendors(id),month TEXT NOT NULL,terms_json TEXT NOT NULL CHECK(json_valid(terms_json)),revision INTEGER NOT NULL CHECK(revision>0),approved_by TEXT NOT NULL REFERENCES employees(id),approved_at TEXT NOT NULL,PRIMARY KEY(vendor_id,month));
        CREATE TABLE IF NOT EXISTS vendor_locations(
          vendor_id INTEGER NOT NULL,month TEXT NOT NULL,branch_id INTEGER NOT NULL REFERENCES branches(id),location_key TEXT NOT NULL,location TEXT NOT NULL,
          FOREIGN KEY(vendor_id,month) REFERENCES vendor_contracts(vendor_id,month),PRIMARY KEY(month,branch_id,location_key));
        CREATE TABLE IF NOT EXISTS vendor_trip_counts(
          vendor_id INTEGER NOT NULL,month TEXT NOT NULL,day TEXT NOT NULL,route TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity>0),recorded_by TEXT NOT NULL REFERENCES employees(id),updated_at TEXT NOT NULL,
          FOREIGN KEY(vendor_id,month) REFERENCES vendor_contracts(vendor_id,month),PRIMARY KEY(vendor_id,month,day,route));
        CREATE TABLE IF NOT EXISTS vendor_held_collections(
          consignment_id INTEGER PRIMARY KEY REFERENCES consignments(id),vendor_id INTEGER NOT NULL,month TEXT NOT NULL,note TEXT NOT NULL,assigned_by TEXT NOT NULL REFERENCES employees(id),assigned_at TEXT NOT NULL,
          FOREIGN KEY(vendor_id,month) REFERENCES vendor_contracts(vendor_id,month));
        CREATE TABLE IF NOT EXISTS vendor_settlements(
          id INTEGER PRIMARY KEY,vendor_id INTEGER NOT NULL,month TEXT NOT NULL,snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),net_paise INTEGER NOT NULL,created_by TEXT NOT NULL REFERENCES employees(id),created_at TEXT NOT NULL,
          FOREIGN KEY(vendor_id,month) REFERENCES vendor_contracts(vendor_id,month),UNIQUE(vendor_id,month));
        CREATE TABLE IF NOT EXISTS vendor_disbursements(
          id INTEGER PRIMARY KEY,settlement_id INTEGER NOT NULL REFERENCES vendor_settlements(id),request_id TEXT NOT NULL UNIQUE,request_hash TEXT NOT NULL,day TEXT NOT NULL,amount_paise INTEGER NOT NULL CHECK(amount_paise>0),mode TEXT NOT NULL CHECK(mode IN('CASH','UPI','BANK')),reference TEXT NOT NULL,recorded_by TEXT NOT NULL REFERENCES employees(id),created_at TEXT NOT NULL);
        PRAGMA user_version=25;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<26){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`CREATE TABLE IF NOT EXISTS vendor_ledger_posts(
        settlement_id INTEGER PRIMARY KEY REFERENCES vendor_settlements(id),voucher_id INTEGER UNIQUE REFERENCES account_vouchers(id),request_id TEXT NOT NULL UNIQUE,request_hash TEXT NOT NULL,posting_date TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES employees(id),created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS vendor_payment_ledger_posts(
        payment_id INTEGER PRIMARY KEY REFERENCES vendor_disbursements(id),voucher_id INTEGER NOT NULL UNIQUE REFERENCES account_vouchers(id),request_id TEXT NOT NULL UNIQUE,request_hash TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES employees(id),created_at TEXT NOT NULL);
        PRAGMA user_version=26;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<27){
    db.exec('BEGIN IMMEDIATE');
    try{
      db.exec(`CREATE TABLE IF NOT EXISTS paid_booking_corrections(
       id INTEGER PRIMARY KEY,consignment_id INTEGER NOT NULL REFERENCES consignments(id),cash_correction_id INTEGER NOT NULL UNIQUE REFERENCES staff_cash_corrections(id),request_id TEXT NOT NULL UNIQUE,request_hash TEXT NOT NULL,
       booking_revision_before INTEGER NOT NULL CHECK(booking_revision_before>0),booking_revision_after INTEGER NOT NULL CHECK(booking_revision_after=booking_revision_before+1),
       before_json TEXT NOT NULL CHECK(json_valid(before_json)),after_json TEXT NOT NULL CHECK(json_valid(after_json)),reason TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES employees(id),created_at TEXT NOT NULL,UNIQUE(consignment_id,booking_revision_before));
       DROP TRIGGER IF EXISTS preserve_collected_booking_amount;
       CREATE TRIGGER preserve_collected_booking_amount BEFORE UPDATE OF amount_paise ON consignments
       WHEN NEW.amount_paise<>OLD.amount_paise AND EXISTS(SELECT 1 FROM staff_collections s WHERE s.consignment_id=OLD.id AND s.phase='BOOKING') AND NOT EXISTS(
        SELECT 1 FROM paid_booking_corrections p JOIN booking_details b ON b.consignment_id=p.consignment_id JOIN staff_cash_corrections s ON s.id=p.cash_correction_id
        WHERE p.consignment_id=OLD.id AND b.payment_mode='PAID' AND p.booking_revision_before=b.revision
         AND json_extract(p.before_json,'$.amount_paise')=OLD.amount_paise AND json_extract(p.after_json,'$.amount_paise')=NEW.amount_paise
         AND s.kind='COLLECTION' AND s.consignment_id=OLD.id AND s.phase='BOOKING'
         AND s.revision=(SELECT MAX(x.revision) FROM staff_cash_corrections x WHERE x.kind='COLLECTION' AND x.consignment_id=OLD.id AND x.phase='BOOKING')
         AND json_extract(s.before_json,'$.amount_paise')=OLD.amount_paise AND json_extract(s.after_json,'$.amount_paise')=NEW.amount_paise)
       BEGIN SELECT RAISE(ABORT,'Recorded PAID collection prevents changing booking amount'); END;
       PRAGMA user_version=27;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<28){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<28)db.exec(`CREATE TABLE IF NOT EXISTS customer_tracking_tokens(
        consignment_id INTEGER PRIMARY KEY REFERENCES consignments(id), revision INTEGER NOT NULL CHECK(revision>0),
        token_hash TEXT CHECK(token_hash IS NULL OR length(token_hash)=64), expires INTEGER NOT NULL,
        changed_by TEXT NOT NULL REFERENCES employees(id), changed_at TEXT NOT NULL);
        PRAGMA user_version=28;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<29){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<29)db.exec(`CREATE TABLE IF NOT EXISTS account_period_locks(
        branch_id INTEGER PRIMARY KEY REFERENCES branches(id),
        closed_through TEXT NOT NULL,changed_by TEXT NOT NULL REFERENCES employees(id),
        changed_at TEXT NOT NULL,reason TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS account_bank_reconciliations(
          entry_id INTEGER PRIMARY KEY REFERENCES account_entries(id),
          statement_date TEXT NOT NULL,statement_ref TEXT NOT NULL,
          amount_paise INTEGER NOT NULL CHECK(amount_paise<>0),
          matched_by TEXT NOT NULL REFERENCES employees(id),matched_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS github_identities(
          employee_id TEXT PRIMARY KEY REFERENCES employees(id),
          github_user_id TEXT UNIQUE NOT NULL,
          linked_by TEXT NOT NULL REFERENCES employees(id),linked_at TEXT NOT NULL);
        CREATE TRIGGER IF NOT EXISTS prevent_closed_period_post BEFORE INSERT ON account_vouchers
        WHEN EXISTS(SELECT 1 FROM account_period_locks WHERE branch_id=NEW.branch_id AND NEW.voucher_date<=closed_through)
        BEGIN SELECT RAISE(ABORT,'Accounting period closed'); END;
        PRAGMA user_version=29;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<30){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<30)db.exec(`
        CREATE TABLE IF NOT EXISTS workbook_presets(
          preset_key TEXT PRIMARY KEY,
          source_file TEXT NOT NULL,
          source_sha256 TEXT NOT NULL,
          sheet_count INTEGER NOT NULL CHECK(sheet_count>=0),
          row_count INTEGER NOT NULL CHECK(row_count>=0),
          summary_json TEXT NOT NULL,
          applied_at TEXT NOT NULL,
          applied_by TEXT NOT NULL DEFAULT 'system'
        );
        CREATE TABLE IF NOT EXISTS workbook_sheets(
          name TEXT PRIMARY KEY,
          sheet_index INTEGER NOT NULL,
          state TEXT NOT NULL,
          is_render INTEGER NOT NULL CHECK(is_render IN(0,1)),
          row_count INTEGER NOT NULL CHECK(row_count>=0),
          headers_json TEXT NOT NULL,
          preset_key TEXT NOT NULL REFERENCES workbook_presets(preset_key)
        );
        CREATE TABLE IF NOT EXISTS workbook_rows(
          id INTEGER PRIMARY KEY,
          sheet_name TEXT NOT NULL REFERENCES workbook_sheets(name),
          row_index INTEGER NOT NULL,
          data_json TEXT NOT NULL,
          UNIQUE(sheet_name,row_index)
        );
        CREATE INDEX IF NOT EXISTS workbook_rows_sheet ON workbook_rows(sheet_name,row_index);
        CREATE TABLE IF NOT EXISTS workbook_bookings(
          booking_id TEXT PRIMARY KEY,
          bilty_no TEXT NOT NULL,
          booking_date TEXT NOT NULL DEFAULT '',
          from_party TEXT NOT NULL DEFAULT '',
          from_phone TEXT NOT NULL DEFAULT '',
          from_address TEXT NOT NULL DEFAULT '',
          to_party TEXT NOT NULL DEFAULT '',
          to_phone TEXT NOT NULL DEFAULT '',
          to_address TEXT NOT NULL DEFAULT '',
          destination TEXT NOT NULL DEFAULT '',
          nag INTEGER NOT NULL DEFAULT 0,
          weight_kg REAL NOT NULL DEFAULT 0,
          payment_type TEXT NOT NULL DEFAULT '',
          amount_paise INTEGER NOT NULL DEFAULT 0,
          item_type TEXT NOT NULL DEFAULT '',
          size TEXT NOT NULL DEFAULT '',
          payment_status TEXT NOT NULL DEFAULT '',
          staff_name TEXT NOT NULL DEFAULT '',
          driver_name TEXT NOT NULL DEFAULT '',
          booked_by TEXT NOT NULL DEFAULT '',
          booked_by_email TEXT NOT NULL DEFAULT '',
          delivery_status TEXT NOT NULL DEFAULT '',
          delivered_at TEXT NOT NULL DEFAULT '',
          delivery_date TEXT NOT NULL DEFAULT '',
          actual_received_paise INTEGER NOT NULL DEFAULT 0,
          amount_received TEXT NOT NULL DEFAULT '',
          source_station TEXT NOT NULL DEFAULT '',
          booking_saved_at TEXT NOT NULL DEFAULT '',
          eway_bill TEXT NOT NULL DEFAULT '',
          eway_bill_number TEXT NOT NULL DEFAULT '',
          invoice_value_paise INTEGER NOT NULL DEFAULT 0,
          receipt_recorded_by TEXT NOT NULL DEFAULT '',
          receipt_recorded_date TEXT NOT NULL DEFAULT '',
          pod_recipient TEXT NOT NULL DEFAULT '',
          raw_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS workbook_bookings_date ON workbook_bookings(booking_date,bilty_no);
        CREATE INDEX IF NOT EXISTS workbook_bookings_bilty ON workbook_bookings(bilty_no);
        CREATE INDEX IF NOT EXISTS workbook_bookings_payment ON workbook_bookings(payment_type,delivery_status);
        CREATE INDEX IF NOT EXISTS workbook_bookings_dest ON workbook_bookings(destination);
        CREATE TABLE IF NOT EXISTS workbook_routes(
          destination TEXT PRIMARY KEY,
          canonical_destination TEXT NOT NULL DEFAULT '',
          route TEXT NOT NULL DEFAULT '',
          route_vehicle TEXT NOT NULL DEFAULT '',
          jbp_to_shdl_note TEXT NOT NULL DEFAULT '',
          gps_tracking TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS workbook_vehicle_gps(
          id INTEGER PRIMARY KEY,
          vehicle_no TEXT NOT NULL,
          route TEXT NOT NULL DEFAULT '',
          last_location TEXT NOT NULL DEFAULT '',
          gps_updated_ist TEXT NOT NULL DEFAULT '',
          speed_kmph REAL NOT NULL DEFAULT 0,
          gps_status TEXT NOT NULL DEFAULT '',
          map_position TEXT NOT NULL DEFAULT '',
          checked_at_ist TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS workbook_staff_attendance(
          attendance_id TEXT PRIMARY KEY,
          day TEXT NOT NULL DEFAULT '',
          staff_name TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT '',
          route TEXT NOT NULL DEFAULT '',
          opening_time TEXT NOT NULL DEFAULT '',
          closing_time TEXT NOT NULL DEFAULT '',
          remark TEXT NOT NULL DEFAULT '',
          extra_trip TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS workbook_attendance_day ON workbook_staff_attendance(day,staff_name);
        CREATE TABLE IF NOT EXISTS workbook_billing_rates(
          id INTEGER PRIMARY KEY,
          party_type TEXT NOT NULL DEFAULT '',
          party_name TEXT NOT NULL DEFAULT '',
          location TEXT NOT NULL DEFAULT '',
          rate_paise INTEGER NOT NULL DEFAULT 0,
          min_freight_paise INTEGER NOT NULL DEFAULT 0,
          source_sheet TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS workbook_billing_rates_party ON workbook_billing_rates(party_type,party_name,location);
        CREATE TABLE IF NOT EXISTS workbook_cash_deposits(
          deposit_id TEXT PRIMARY KEY,
          hisaab_date TEXT NOT NULL DEFAULT '',
          payment_date TEXT NOT NULL DEFAULT '',
          staff_email TEXT NOT NULL DEFAULT '',
          total_cash_paise INTEGER NOT NULL DEFAULT 0,
          pay_paise INTEGER NOT NULL DEFAULT 0,
          pay_cash_paise INTEGER NOT NULL DEFAULT 0,
          pay_upi_paise INTEGER NOT NULL DEFAULT 0,
          pay_person TEXT NOT NULL DEFAULT '',
          saved_at TEXT NOT NULL DEFAULT ''
        );
        PRAGMA user_version=30;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<31){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<31)db.exec(`
        CREATE TABLE IF NOT EXISTS wheelseye_config(
          id INTEGER PRIMARY KEY CHECK(id=1),
          enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
          provider_name TEXT NOT NULL DEFAULT 'WheelsEye',
          api_base_url TEXT NOT NULL DEFAULT 'https://api.wheelseye.com',
          auth_mode TEXT NOT NULL DEFAULT 'query' CHECK(auth_mode IN('query','bearer')),
          poll_interval_minutes INTEGER NOT NULL DEFAULT 5 CHECK(poll_interval_minutes BETWEEN 1 AND 1440),
          geofence_hub_name TEXT NOT NULL DEFAULT 'TimeX SHAHDOL',
          geofence_lat REAL NOT NULL DEFAULT 23.2974,
          geofence_lng REAL NOT NULL DEFAULT 81.3623,
          geofence_radius_m INTEGER NOT NULL DEFAULT 100 CHECK(geofence_radius_m BETWEEN 25 AND 50000),
          auto_checkpoint INTEGER NOT NULL DEFAULT 1 CHECK(auto_checkpoint IN(0,1)),
          last_sync_at TEXT NOT NULL DEFAULT '',
          last_sync_status TEXT NOT NULL DEFAULT 'never',
          last_sync_message TEXT NOT NULL DEFAULT '',
          updated_by TEXT REFERENCES employees(id),
          updated_at TEXT NOT NULL DEFAULT ''
        );
        INSERT OR IGNORE INTO wheelseye_config(id) VALUES(1);
        CREATE TABLE IF NOT EXISTS wheelseye_vehicles(
          vehicle_no TEXT PRIMARY KEY,
          device_id TEXT NOT NULL DEFAULT '',
          device_type TEXT NOT NULL DEFAULT 'GPS',
          route TEXT NOT NULL DEFAULT '',
          vehicle_id INTEGER REFERENCES vehicles(id),
          active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),
          last_lat REAL,
          last_lng REAL,
          last_location TEXT NOT NULL DEFAULT '',
          speed_kmph REAL NOT NULL DEFAULT 0,
          ignition TEXT NOT NULL DEFAULT '',
          gps_status TEXT NOT NULL DEFAULT '',
          gps_updated_at TEXT NOT NULL DEFAULT '',
          synced_at TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT 'manual'
        );
        CREATE TABLE IF NOT EXISTS wheelseye_checkpoints(
          id INTEGER PRIMARY KEY,
          vehicle_no TEXT NOT NULL,
          hub_name TEXT NOT NULL DEFAULT 'TimeX SHAHDOL',
          event_type TEXT NOT NULL CHECK(event_type IN('ENTRY','EXIT','STOP','MOVING','ARRIVED')),
          event_time_ist TEXT NOT NULL DEFAULT '',
          lat REAL,
          lng REAL,
          distance_m REAL,
          route TEXT NOT NULL DEFAULT '',
          evidence TEXT NOT NULL DEFAULT '',
          booking_date TEXT NOT NULL DEFAULT '',
          recorded_by TEXT REFERENCES employees(id),
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS wheelseye_checkpoints_vehicle ON wheelseye_checkpoints(vehicle_no,created_at);
        CREATE TABLE IF NOT EXISTS wheelseye_sync_log(
          id INTEGER PRIMARY KEY,
          trigger_type TEXT NOT NULL CHECK(trigger_type IN('manual','webhook','import','scheduled')),
          actor_id TEXT REFERENCES employees(id),
          status TEXT NOT NULL CHECK(status IN('success','partial','failed','unconfigured')),
          vehicles_updated INTEGER NOT NULL DEFAULT 0,
          checkpoints_added INTEGER NOT NULL DEFAULT 0,
          message TEXT NOT NULL DEFAULT '',
          occurred_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sql_migrations_log(
          id INTEGER PRIMARY KEY,
          migration_id TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          deploy_mode TEXT NOT NULL DEFAULT 'retain' CHECK(deploy_mode IN('retain','fresh')),
          schema_from INTEGER NOT NULL DEFAULT 0,
          schema_to INTEGER NOT NULL DEFAULT 0,
          checksum_sha256 TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL CHECK(status IN('dry_run','applied','rolled_back','failed')),
          statements_count INTEGER NOT NULL DEFAULT 0,
          backup_file TEXT NOT NULL DEFAULT '',
          summary_json TEXT NOT NULL DEFAULT '{}',
          actor_id TEXT REFERENCES employees(id),
          executed_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sql_migrations_log_time ON sql_migrations_log(executed_at,id);
        PRAGMA user_version=31;`);
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<32){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<32){
        const cols=new Set(db.prepare('PRAGMA table_info(wheelseye_config)').all().map(c=>c.name));
        if(!cols.has('api_token_enc'))db.exec("ALTER TABLE wheelseye_config ADD COLUMN api_token_enc TEXT NOT NULL DEFAULT ''");
        if(!cols.has('webhook_token_enc'))db.exec("ALTER TABLE wheelseye_config ADD COLUMN webhook_token_enc TEXT NOT NULL DEFAULT ''");
        db.exec('PRAGMA user_version=32;');
      }
      if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Invalid references');
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  if(db.prepare('PRAGMA user_version').get().user_version<33){
    db.exec('BEGIN IMMEDIATE');
    try{
      if(db.prepare('PRAGMA user_version').get().user_version<33)db.exec(`CREATE TABLE IF NOT EXISTS api_mutations(
        actor_id TEXT NOT NULL REFERENCES employees(id), request_key TEXT NOT NULL,
        route TEXT NOT NULL, fingerprint TEXT NOT NULL,response_json TEXT NOT NULL,
        created_at TEXT NOT NULL,PRIMARY KEY(actor_id,request_key));
        PRAGMA user_version=33;`);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');db.close();throw error;}
  }
  return db;
}
export function hashPassword(password) {
  const salt=randomBytes(16).toString('hex');
  return salt+':'+scryptSync(password,salt,64).toString('hex');
}
export function verifyPassword(password,stored) {
  try { const [salt,hash]=stored.split(':'); return timingSafeEqual(Buffer.from(hash,'hex'),scryptSync(password,salt,64)); } catch {return false;}
}
