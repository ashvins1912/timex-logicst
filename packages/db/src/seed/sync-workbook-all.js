import { randomBytes } from "node:crypto";
import { hashPassword } from "../db.js";
import {
  syncPartiesFromWorkbook,
  syncCreditRatesFromWorkbook,
} from "./sync-parties.js";

const normalizeKey = (raw) =>
  String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();

const cleanText = (raw, max = 160) =>
  String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, max);

const titleCase = (raw) =>
  cleanText(raw, 100)
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());

function toPaise(val) {
  const n = Number(String(val ?? "").replace(/,/g, "").trim());
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100);
}

function normalizeMonth(raw) {
  const s = cleanText(raw, 20);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.slice(0, 7);
  if (/^\d{4}-\d{2}$/.test(s)) return s;
  return "";
}

function parseShiftTime(raw) {
  const s = cleanText(raw, 24).toUpperCase();
  if (!s) return null;
  const m24 = /^([01]?\d|2[0-3]):([0-5]\d)(?::\d{2})?$/.exec(s);
  if (m24) {
    return `${String(Number(m24[1])).padStart(2, "0")}:${m24[2]}`;
  }
  const m12 = /^(1[0-2]|0?[1-9]):([0-5]\d)(?::\d{2})?\s*(AM|PM)$/.exec(s);
  if (m12) {
    let hh = Number(m12[1]);
    const mm = m12[2];
    const ap = m12[3];
    if (ap === "AM" && hh === 12) hh = 0;
    else if (ap === "PM" && hh < 12) hh += 12;
    return `${String(hh).padStart(2, "0")}:${mm}`;
  }
  return null;
}

const VALID_ROUTES = new Set(["WDN Route", "ANU Route", "JBP Route", "Local"]);

function parseSheetRows(db, sheetName) {
  try {
    return db
      .prepare(
        "SELECT row_index, data_json FROM workbook_rows WHERE sheet_name=? ORDER BY row_index",
      )
      .all(sheetName)
      .map((r) => {
        try {
          return JSON.parse(r.data_json || "{}");
        } catch {
          return {};
        }
      });
  } catch {
    return [];
  }
}

function buildBranchResolver(db) {
  const branches = db.prepare("SELECT id, code, name FROM branches ORDER BY id").all();
  const byName = new Map();
  let defaultBranchId = null;
  for (const b of branches) {
    const k = normalizeKey(b.name);
    byName.set(k, b.id);
    if (b.code) byName.set(normalizeKey(b.code), b.id);
    if (k === "SHAHDOL" || b.code === "SDL") defaultBranchId = b.id;
  }
  if (!defaultBranchId && branches.length) defaultBranchId = branches[0].id;
  return {
    defaultBranchId,
    resolve(rawLoc) {
      const k = normalizeKey(rawLoc);
      if (!k) return defaultBranchId;
      if (byName.has(k)) return byName.get(k);
      for (const [bKey, id] of byName.entries()) {
        if (k.includes(bKey) || bKey.includes(k)) return id;
      }
      return defaultBranchId;
    },
  };
}

function mapRole(position, hasOwner) {
  const p = normalizeKey(position);
  if (p === "OWNER") return hasOwner ? "admin" : "owner";
  if (["MANAGER", "INCHARGE", "BRANCH MANAGER", "ADMIN"].includes(p)) return "admin";
  if (["ACCOUNTANT", "ACCOUNTS"].includes(p)) return "accountant";
  return "staff";
}

function resolveEmployeeMatch(empByName, empByEmail, rawName, rawEmail) {
  const emailKey = normalizeKey(rawEmail);
  if (emailKey && empByEmail.has(emailKey)) return empByEmail.get(emailKey);
  const nameKey = normalizeKey(rawName);
  if (nameKey && empByName.has(nameKey)) return empByName.get(nameKey);
  // Fuzzy first-token match only when unique (e.g. "RAJESH" vs "RAJESH SONI" if unambiguous)
  if (nameKey) {
    const matches = [];
    for (const [k, emp] of empByName.entries()) {
      if (k.startsWith(nameKey + " ") || nameKey.startsWith(k + " ")) {
        matches.push(emp);
      }
    }
    if (matches.length === 1) return matches[0];
  }
  return null;
}

/**
 * Syncs Employees + Delivery Vendors from workbook sheets (`Manager Staff List`,
 * `Staff Basic Payment`, `Manager Payment Register`, `workbook_staff_attendance`,
 * `workbook_bookings`, `workbook_cash_deposits`).
 */
export function syncEmployeesAndVendorsFromWorkbook(
  db,
  actorId,
  { alreadyInTransaction = false } = {},
) {
  const run = () => {
    const branches = buildBranchResolver(db);
    const now = new Date().toISOString();
    const existingEmps = db
      .prepare(
        "SELECT id, name, otp_destination, otp_secondary, role, branch_id, designation, joining_date, active FROM employees",
      )
      .all();
    const empByName = new Map();
    const empByEmail = new Map();
    let hasOwner = false;
    for (const e of existingEmps) {
      if (e.role === "owner") hasOwner = true;
      const nk = normalizeKey(e.name);
      if (nk && !empByName.has(nk)) empByName.set(nk, e);
      for (const em of [e.otp_destination, e.otp_secondary]) {
        const ek = normalizeKey(em);
        if (ek && ek.includes("@") && !empByEmail.has(ek)) empByEmail.set(ek, e);
      }
    }

    // Ensure employee_sequence row exists
    db.prepare("INSERT INTO employee_sequence(id, last_number) VALUES(1, 0) ON CONFLICT(id) DO NOTHING").run();
    let seq = Number(db.prepare("SELECT last_number FROM employee_sequence WHERE id=1").get()?.last_number || 0);
    for (const e of existingEmps) {
      const m = /^TX-(\d{6,})$/.exec(e.id);
      if (m) seq = Math.max(seq, Number(m[1]));
    }
    const existingIds = new Set(existingEmps.map((e) => e.id));
    const nextEmpId = () => {
      do {
        seq += 1;
        var candidate = `TX-${String(seq).padStart(6, "0")}`;
      } while (existingIds.has(candidate));
      existingIds.add(candidate);
      return candidate;
    };

    const staffMeta = new Map();
    const touchStaff = (rawName, { location = "", position = "", email = "", joiningDate = "" } = {}) => {
      const name = cleanText(rawName, 100);
      if (!name) return null;
      const key = normalizeKey(name);
      if (!key) return null;
      let rec = staffMeta.get(key);
      if (!rec) {
        rec = { key, name: titleCase(name), location: "", position: "", email: "", joiningDate: "" };
        staffMeta.set(key, rec);
      }
      if (location && !rec.location) rec.location = cleanText(location, 80);
      if (position && !rec.position) rec.position = cleanText(position, 80);
      if (email && email.includes("@") && !rec.email) rec.email = cleanText(email, 160).toLowerCase();
      if (joiningDate && (!rec.joiningDate || joiningDate < rec.joiningDate)) rec.joiningDate = joiningDate;
      return rec;
    };

    const vendorCandidates = [];
    for (const r of parseSheetRows(db, "Manager Staff List")) {
      const pos = normalizeKey(r["Position"]);
      if (pos === "VENDER" || pos === "VENDOR") {
        vendorCandidates.push({
          name: cleanText(r["Staff Name"], 120),
          location: cleanText(r["Location"], 80),
        });
        continue;
      }
      touchStaff(r["Staff Name"], { location: r["Location"], position: r["Position"] });
    }
    for (const r of parseSheetRows(db, "Staff Basic Payment")) {
      const pos = normalizeKey(r["Position"]);
      if (pos === "VENDER" || pos === "VENDOR") continue;
      touchStaff(r["Staff Name"], { location: r["Location"], position: r["Position"] });
    }
    for (const r of parseSheetRows(db, "Manager Payment Register")) {
      const entryType = normalizeKey(r["Entry Type"]);
      if (entryType.includes("VENDOR") || entryType.includes("VENDER") || r["Vendor Category"]) {
        vendorCandidates.push({
          name: cleanText(r["Staff Name"], 120),
          location: cleanText(r["Location"], 80),
        });
      }
    }

    // Earliest attendance dates + any attendance staff not in Manager Staff List
    try {
      const attStaff = db
        .prepare("SELECT staff_name, MIN(day) AS first_day FROM workbook_staff_attendance WHERE TRIM(staff_name)<>'' GROUP BY staff_name")
        .all();
      for (const a of attStaff) {
        touchStaff(a.staff_name, { joiningDate: a.first_day || "" });
      }
    } catch {
      // Optional table
    }

    // Match emails from bookings and deposits to staff
    try {
      const bookingStaff = db
        .prepare(
          "SELECT DISTINCT booked_by, booked_by_email, source_station FROM workbook_bookings WHERE TRIM(booked_by)<>'' OR TRIM(booked_by_email)<>''",
        )
        .all();
      for (const b of bookingStaff) {
        if (b.booked_by) {
          touchStaff(b.booked_by, {
            location: b.source_station || "",
            email: b.booked_by_email || "",
            position: "STAFF",
          });
        }
      }
    } catch {
      // Optional
    }
    try {
      const depositEmails = db
        .prepare("SELECT DISTINCT staff_email FROM workbook_cash_deposits WHERE TRIM(staff_email)<>''")
        .all();
      for (const d of depositEmails) {
        const em = cleanText(d.staff_email, 160).toLowerCase();
        if (!em.includes("@")) continue;
        // Try matching to existing staffMeta by email or local-part
        let matched = false;
        for (const rec of staffMeta.values()) {
          if (rec.email === em) {
            matched = true;
            break;
          }
        }
        if (!matched) {
          const local = em.split("@")[0].replace(/[^a-zA-Z]/g, " ").trim();
          const existing = resolveEmployeeMatch(empByName, empByEmail, local, em);
          if (!existing && local) {
            touchStaff(local, { email: em, position: "STAFF" });
          }
        }
      }
    } catch {
      // Optional
    }

    const insertEmp = db.prepare(
      `INSERT INTO employees(id, name, password_hash, otp_destination, role, branch_id, active, designation, joining_date, created_at, must_change_password)
       VALUES(?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 1)`,
    );
    const enrichEmp = db.prepare(
      `UPDATE employees
       SET designation = CASE WHEN designation='' THEN ? ELSE designation END,
           branch_id = COALESCE(branch_id, ?),
           joining_date = CASE WHEN joining_date='' THEN ? ELSE joining_date END,
           otp_destination = CASE WHEN otp_destination='' THEN ? ELSE otp_destination END
       WHERE id = ?`,
    );

    let employeesInserted = 0;
    let employeesEnriched = 0;
    // Use a random strong placeholder hash; synced staff must have password/OTP set before login
    const placeholderHash = hashPassword(randomBytes(24).toString("hex"));

    for (const rec of staffMeta.values()) {
      const existing = resolveEmployeeMatch(empByName, empByEmail, rec.name, rec.email);
      const branchId = branches.resolve(rec.location);
      const designation = cleanText(rec.position || "STAFF", 60).toUpperCase();
      if (existing) {
        const needsUpdate =
          (!existing.designation && designation) ||
          (!existing.branch_id && branchId) ||
          (!existing.joining_date && rec.joiningDate) ||
          (!existing.otp_destination && rec.email);
        if (needsUpdate) {
          enrichEmp.run(designation, branchId, rec.joiningDate || "", rec.email || "", existing.id);
          employeesEnriched += 1;
        }
        if (rec.email && !empByEmail.has(normalizeKey(rec.email))) {
          empByEmail.set(normalizeKey(rec.email), existing);
        }
        continue;
      }

      const id = nextEmpId();
      const role = mapRole(rec.position, hasOwner);
      if (role === "owner") hasOwner = true;
      insertEmp.run(
        id,
        rec.name,
        placeholderHash,
        rec.email || "",
        role,
        branchId,
        designation,
        rec.joiningDate || "",
        now,
      );
      const created = {
        id,
        name: rec.name,
        otp_destination: rec.email || "",
        otp_secondary: "",
        role,
        branch_id: branchId,
        designation,
        joining_date: rec.joiningDate || "",
        active: 1,
      };
      empByName.set(rec.key, created);
      if (rec.email) empByEmail.set(normalizeKey(rec.email), created);
      employeesInserted += 1;
    }

    db.prepare("UPDATE employee_sequence SET last_number=? WHERE id=1").run(seq);

    // Sync Delivery Vendors
    let vendorsInserted = 0;
    if (actorId) {
      const existingVendorNames = new Set(
        db.prepare("SELECT name FROM delivery_vendors").all().map((v) => normalizeKey(v.name)),
      );
      const existingVendorCodes = new Set(
        db.prepare("SELECT code FROM delivery_vendors").all().map((v) => normalizeKey(v.code)),
      );
      const insertVendor = db.prepare(
        "INSERT INTO delivery_vendors(code, name, branch_id, created_by, created_at) VALUES(?, ?, ?, ?, ?) ON CONFLICT(code) DO NOTHING",
      );
      let vIdx = existingVendorCodes.size + 1;
      for (const vc of vendorCandidates) {
        const key = normalizeKey(vc.name);
        if (!key || existingVendorNames.has(key)) continue;
        let code;
        do {
          code = `WB-VND-${String(vIdx).padStart(3, "0")}`;
          vIdx += 1;
        } while (existingVendorCodes.has(code));
        insertVendor.run(code, titleCase(vc.name), branches.resolve(vc.location), actorId, now);
        existingVendorNames.add(key);
        existingVendorCodes.add(code);
        vendorsInserted += 1;
      }
    }

    return {
      employeesInserted,
      employeesEnriched,
      totalEmployees: Number(db.prepare("SELECT COUNT(*) AS n FROM employees").get()?.n || 0),
      vendorsInserted,
      totalVendors: Number(db.prepare("SELECT COUNT(*) AS n FROM delivery_vendors").get()?.n || 0),
      empByName,
      empByEmail,
    };
  };

  if (alreadyInTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = run();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Syncs `workbook_staff_attendance` into `hr_attendance` and `hr_attendance_shifts`.
 * Blank/unmarked rows are intentionally preserved as unmarked (never fabricated).
 */
export function syncAttendanceFromWorkbook(
  db,
  actorId,
  empMaps,
  { alreadyInTransaction = false } = {},
) {
  if (!actorId) return { inserted: 0, shiftsInserted: 0, unmarkedSkipped: 0, totalAttendance: 0 };
  const run = () => {
    const rows = db
      .prepare(
        "SELECT day, staff_name, status, route, opening_time, closing_time, remark, extra_trip FROM workbook_staff_attendance ORDER BY day, attendance_id",
      )
      .all();
    const existingAtt = new Set(
      db.prepare("SELECT employee_id, day FROM hr_attendance").all().map((r) => `${r.employee_id}|${r.day}`),
    );
    const existingShifts = new Set(
      db.prepare("SELECT employee_id, day FROM hr_attendance_shifts").all().map((r) => `${r.employee_id}|${r.day}`),
    );
    const insertAtt = db.prepare(
      "INSERT INTO hr_attendance(employee_id, day, status, note, actor_id, updated_at) VALUES(?, ?, ?, ?, ?, ?) ON CONFLICT(employee_id, day) DO NOTHING",
    );
    const insertShift = db.prepare(
      "INSERT INTO hr_attendance_shifts(employee_id, day, opening_time, closing_time, route) VALUES(?, ?, ?, ?, ?) ON CONFLICT(employee_id, day) DO NOTHING",
    );

    const now = new Date().toISOString();
    let inserted = 0;
    let shiftsInserted = 0;
    let unmarkedSkipped = 0;

    for (const r of rows) {
      const stRaw = normalizeKey(r.status);
      if (!stRaw) {
        unmarkedSkipped += 1;
        continue;
      }
      let status = null;
      if (stRaw === "PRESENT") status = "present";
      else if (stRaw === "ABSENT") status = "absent";
      else if (stRaw === "HALF" || stRaw === "HALF DAY") status = "half";
      else if (stRaw === "OFF" || stRaw === "WEEKLY OFF") status = "off";
      else if (stRaw.includes("UNPAID")) status = "unpaid_leave";
      else if (stRaw.includes("LEAVE")) status = "paid_leave";
      if (!status) {
        unmarkedSkipped += 1;
        continue;
      }

      const emp = resolveEmployeeMatch(empMaps.empByName, empMaps.empByEmail, r.staff_name, "");
      if (!emp || !/^\d{4}-\d{2}-\d{2}$/.test(r.day)) continue;

      const key = `${emp.id}|${r.day}`;
      if (!existingAtt.has(key)) {
        const note = cleanText([r.remark, r.extra_trip].filter(Boolean).join(" | "), 240);
        insertAtt.run(emp.id, r.day, status, note, actorId, now);
        existingAtt.add(key);
        inserted += 1;
      }

      if (status === "present" && !existingShifts.has(key)) {
        const route = VALID_ROUTES.has(cleanText(r.route, 40)) ? cleanText(r.route, 40) : null;
        const opening = parseShiftTime(r.opening_time);
        const closingRaw = parseShiftTime(r.closing_time);
        // DB CHECK constraint: closing_time IS NULL OR route='WDN Route'
        const closing = route === "WDN Route" ? closingRaw : null;
        if (route || opening || closing) {
          insertShift.run(emp.id, r.day, opening, closing, route);
          existingShifts.add(key);
          shiftsInserted += 1;
        }
      }
    }

    return {
      inserted,
      shiftsInserted,
      unmarkedSkipped,
      totalAttendance: Number(db.prepare("SELECT COUNT(*) AS n FROM hr_attendance").get()?.n || 0),
    };
  };

  if (alreadyInTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = run();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Syncs `Staff Basic Payment`, `Staff Monthly Payment`, and `Staff Payment Adjusted`
 * into `hr_salary` and `hr_payroll`.
 */
export function syncSalaryAndPayrollFromWorkbook(
  db,
  actorId,
  empMaps,
  { alreadyInTransaction = false } = {},
) {
  if (!actorId) return { salaryInserted: 0, payrollInserted: 0, totalSalary: 0, totalPayroll: 0 };
  const run = () => {
    const now = new Date().toISOString();
    const monthlyRows = parseSheetRows(db, "Staff Monthly Payment");
    const adjustedRows = parseSheetRows(db, "Staff Payment Adjusted");
    const basicRows = parseSheetRows(db, "Staff Basic Payment");

    const months = monthlyRows.map((r) => normalizeMonth(r["Month"])).filter(Boolean).sort();
    const defaultEffectiveMonth = months[0] || "2026-12";

    const insertSalary = db.prepare(
      `INSERT INTO hr_salary(employee_id, effective_month, basic, allowance, updated_at, calculation_mode)
       VALUES(?, ?, ?, 0, ?, 'attendance')
       ON CONFLICT(employee_id, effective_month) DO NOTHING`,
    );
    const existingSalaries = new Set(
      db.prepare("SELECT employee_id, effective_month FROM hr_salary").all().map((r) => `${r.employee_id}|${r.effective_month}`),
    );
    let salaryInserted = 0;
    for (const r of basicRows) {
      const emp = resolveEmployeeMatch(empMaps.empByName, empMaps.empByEmail, r["Staff Name"], "");
      const basicPaise = toPaise(r["Basic Payment"]);
      if (!emp || basicPaise <= 0) continue;
      const k = `${emp.id}|${defaultEffectiveMonth}`;
      if (existingSalaries.has(k)) continue;
      insertSalary.run(emp.id, defaultEffectiveMonth, basicPaise, now);
      existingSalaries.add(k);
      salaryInserted += 1;
    }

    // Merge Staff Monthly Payment + Staff Payment Adjusted by (month, staffName)
    const payrollByKey = new Map();
    for (const r of monthlyRows) {
      const month = normalizeMonth(r["Month"]);
      const nameKey = normalizeKey(r["Staff Name"]);
      if (!month || !nameKey) continue;
      payrollByKey.set(`${month}|${nameKey}`, {
        month,
        staffName: r["Staff Name"],
        basic_payment: toPaise(r["Basic Payment"]),
        working_days: Number(r["Working Days"] || 0),
        present_days: Number(r["Present Days"] || 0),
        leave_days: Number(r["Leave Days"] || 0),
        paid_days: Number(r["Paid Days"] || 0),
        payment: toPaise(r["Payment"]),
        pending_advance: 0,
        expense: 0,
        advance_debit: 0,
        remaining_advance: 0,
        total_payment: toPaise(r["Payment"]),
      });
    }
    for (const r of adjustedRows) {
      const month = normalizeMonth(r["Month"]);
      const nameKey = normalizeKey(r["Staff Name"]);
      if (!month || !nameKey) continue;
      const k = `${month}|${nameKey}`;
      const prev = payrollByKey.get(k) || {
        month,
        staffName: r["Staff Name"],
        basic_payment: toPaise(r["Basic Payment"]),
        working_days: Number(r["Working Days"] || 0),
        present_days: Number(r["Present Days"] || 0),
        leave_days: Number(r["Leave Days"] || 0),
        paid_days: Number(r["Paid Days"] || 0),
        payment: toPaise(r["Payment"]),
      };
      prev.pending_advance = toPaise(r["Pending Advance"]);
      prev.expense = toPaise(r["Expense"]);
      prev.advance_debit = toPaise(r["Advance Debit"]);
      prev.remaining_advance = toPaise(r["Remaining Advance"]);
      prev.total_payment = toPaise(r["Total Payment"]) || prev.payment;
      payrollByKey.set(k, prev);
    }

    const existingPayroll = new Set(
      db.prepare("SELECT employee_id, month FROM hr_payroll").all().map((r) => `${r.employee_id}|${r.month}`),
    );
    const insertPayroll = db.prepare(
      `INSERT INTO hr_payroll(employee_id, month, snapshot, net, advance_recovery, loan_recovery, created_by, created_at)
       VALUES(?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(employee_id, month) DO NOTHING`,
    );

    let payrollInserted = 0;
    for (const p of payrollByKey.values()) {
      const emp = resolveEmployeeMatch(empMaps.empByName, empMaps.empByEmail, p.staffName, "");
      if (!emp) continue;
      const k = `${emp.id}|${p.month}`;
      if (existingPayroll.has(k)) continue;
      const snapshot = JSON.stringify({
        source: "workbook",
        employee_id: emp.id,
        name: emp.name,
        month: p.month,
        working_days: p.working_days,
        present_days: p.present_days,
        leave_days: p.leave_days,
        paid_days: p.paid_days,
        monthly_basic: p.basic_payment,
        gross: p.payment,
        expense: p.expense,
        pending_advance: p.pending_advance,
        advance_recovery: p.advance_debit,
        remaining_advance: p.remaining_advance,
        net: p.total_payment,
        total_payment: p.total_payment,
      });
      insertPayroll.run(emp.id, p.month, snapshot, p.total_payment, p.advance_debit, actorId, now);
      existingPayroll.add(k);
      payrollInserted += 1;
    }

    return {
      salaryInserted,
      payrollInserted,
      totalSalary: Number(db.prepare("SELECT COUNT(*) AS n FROM hr_salary").get()?.n || 0),
      totalPayroll: Number(db.prepare("SELECT COUNT(*) AS n FROM hr_payroll").get()?.n || 0),
    };
  };

  if (alreadyInTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = run();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Syncs `workbook_cash_deposits` into `staff_deposits` idempotently using `client_id='workbook:' + deposit_id`.
 */
export function syncDepositsFromWorkbook(
  db,
  actorId,
  empMaps,
  { alreadyInTransaction = false } = {},
) {
  if (!actorId) return { inserted: 0, totalDeposits: 0 };
  const run = () => {
    const branches = buildBranchResolver(db);
    const rows = db.prepare("SELECT * FROM workbook_cash_deposits ORDER BY hisaab_date, deposit_id").all();
    const existing = new Set(
      db.prepare("SELECT client_id FROM staff_deposits").all().map((r) => r.client_id),
    );
    const insertDep = db.prepare(
      `INSERT INTO staff_deposits(client_id, branch_id, employee_id, collection_day, deposit_day, cash_paise, upi_paise, legacy_unsplit_paise, note, recorded_by, recorded_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(client_id) DO NOTHING`,
    );
    const now = new Date().toISOString();
    let inserted = 0;

    for (const r of rows) {
      const clientId = `workbook:${r.deposit_id}`;
      if (existing.has(clientId)) continue;
      const cash = Math.max(0, Number(r.pay_cash_paise || 0));
      const upi = Math.max(0, Number(r.pay_upi_paise || 0));
      const payTotal = Math.max(0, Number(r.pay_paise || 0));
      const legacy = cash + upi === 0 && payTotal > 0 ? payTotal : 0;
      if (cash + upi + legacy <= 0) continue;

      const emp = resolveEmployeeMatch(empMaps.empByName, empMaps.empByEmail, "", r.staff_email);
      if (!emp) continue;
      const branchId = emp.branch_id || branches.defaultBranchId;
      const collectionDay = /^\d{4}-\d{2}-\d{2}$/.test(r.hisaab_date) ? r.hisaab_date : r.payment_date;
      const depositDay = /^\d{4}-\d{2}-\d{2}$/.test(r.payment_date) ? r.payment_date : collectionDay;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(collectionDay)) continue;

      const note = cleanText(
        `Workbook deposit · Pay Person: ${r.pay_person || "—"}`,
        240,
      );
      insertDep.run(
        clientId,
        branchId,
        emp.id,
        collectionDay,
        depositDay,
        cash,
        upi,
        legacy,
        note,
        actorId,
        r.saved_at || now,
      );
      existing.add(clientId);
      inserted += 1;
    }

    return {
      inserted,
      totalDeposits: Number(db.prepare("SELECT COUNT(*) AS n FROM staff_deposits").get()?.n || 0),
    };
  };

  if (alreadyInTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = run();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Syncs `workbook_vehicle_gps` and `workbook_routes` vehicles into `vehicles` and `wheelseye_vehicles`.
 */
export function syncVehiclesFromWorkbook(
  db,
  { alreadyInTransaction = false } = {},
) {
  const run = () => {
    const branches = buildBranchResolver(db);
    const defaultBranchId = branches.defaultBranchId;
    const now = new Date().toISOString();

    const existingVeh = new Map(
      db.prepare("SELECT id, registration FROM vehicles").all().map((v) => [normalizeKey(v.registration), v.id]),
    );
    const insertVeh = db.prepare(
      "INSERT INTO vehicles(branch_id, registration, vehicle_type, capacity_grams, active) VALUES(?, ?, 'Truck', 10000000, 1) ON CONFLICT(registration) DO NOTHING",
    );
    const existingWe = new Set(
      db.prepare("SELECT vehicle_no FROM wheelseye_vehicles").all().map((v) => normalizeKey(v.vehicle_no)),
    );
    const insertWe = db.prepare(
      `INSERT INTO wheelseye_vehicles(vehicle_no, device_id, device_type, route, vehicle_id, active, last_location, speed_kmph, gps_status, gps_updated_at, synced_at, source)
       VALUES(?, '', 'GPS', ?, ?, 1, ?, ?, ?, ?, ?, 'workbook')
       ON CONFLICT(vehicle_no) DO NOTHING`,
    );

    let vehiclesInserted = 0;
    let gpsInserted = 0;

    const gpsRows = db.prepare("SELECT * FROM workbook_vehicle_gps ORDER BY id").all();
    for (const g of gpsRows) {
      const reg = normalizeKey(g.vehicle_no).replace(/\s+/g, "");
      if (!reg) continue;
      if (!existingVeh.has(reg) && defaultBranchId) {
        insertVeh.run(defaultBranchId, reg);
        const row = db.prepare("SELECT id FROM vehicles WHERE registration=?").get(reg);
        if (row) existingVeh.set(reg, row.id);
        vehiclesInserted += 1;
      }
      if (!existingWe.has(reg)) {
        insertWe.run(
          reg,
          cleanText(g.route, 80),
          existingVeh.get(reg) || null,
          cleanText(g.last_location, 200),
          Number(g.speed_kmph || 0),
          cleanText(g.gps_status, 120),
          cleanText(g.gps_updated_ist, 60),
          now,
        );
        existingWe.add(reg);
        gpsInserted += 1;
      }
    }

    const routeVehicles = db
      .prepare("SELECT DISTINCT route_vehicle, route FROM workbook_routes WHERE TRIM(route_vehicle)<>''")
      .all();
    for (const rv of routeVehicles) {
      const reg = normalizeKey(rv.route_vehicle).replace(/\s+/g, "");
      if (!reg || reg.includes("NO GPS")) continue;
      if (!existingVeh.has(reg) && defaultBranchId) {
        insertVeh.run(defaultBranchId, reg);
        const row = db.prepare("SELECT id FROM vehicles WHERE registration=?").get(reg);
        if (row) existingVeh.set(reg, row.id);
        vehiclesInserted += 1;
      }
      if (!existingWe.has(reg)) {
        insertWe.run(reg, cleanText(rv.route, 80), existingVeh.get(reg) || null, "", 0, "Route assigned", "", now);
        existingWe.add(reg);
        gpsInserted += 1;
      }
    }

    return {
      vehiclesInserted,
      gpsInserted,
      totalVehicles: Number(db.prepare("SELECT COUNT(*) AS n FROM vehicles").get()?.n || 0),
      totalWheelseyeVehicles: Number(db.prepare("SELECT COUNT(*) AS n FROM wheelseye_vehicles").get()?.n || 0),
    };
  };

  if (alreadyInTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = run();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Master idempotent sync across all workbook domains into live application tables:
 * parties, credit_rates, employees, delivery_vendors, hr_attendance, hr_attendance_shifts,
 * hr_salary, hr_payroll, staff_deposits, vehicles, and wheelseye_vehicles.
 */
export function syncAllWorkbookDomains(
  db,
  actorId,
  { alreadyInTransaction = false } = {},
) {
  const run = () => {
    const parties = syncPartiesFromWorkbook(db, { alreadyInTransaction: true });
    const creditRates = syncCreditRatesFromWorkbook(db, actorId, { alreadyInTransaction: true });
    const staffAndVendors = syncEmployeesAndVendorsFromWorkbook(db, actorId, { alreadyInTransaction: true });
    const attendance = syncAttendanceFromWorkbook(db, actorId, staffAndVendors, { alreadyInTransaction: true });
    const payroll = syncSalaryAndPayrollFromWorkbook(db, actorId, staffAndVendors, { alreadyInTransaction: true });
    const deposits = syncDepositsFromWorkbook(db, actorId, staffAndVendors, { alreadyInTransaction: true });
    const vehicles = syncVehiclesFromWorkbook(db, { alreadyInTransaction: true });

    return {
      ok: true,
      parties,
      creditRates,
      employees: {
        inserted: staffAndVendors.employeesInserted,
        enriched: staffAndVendors.employeesEnriched,
        total: staffAndVendors.totalEmployees,
      },
      vendors: {
        inserted: staffAndVendors.vendorsInserted,
        total: staffAndVendors.totalVendors,
      },
      attendance,
      payroll,
      deposits,
      vehicles,
    };
  };

  if (alreadyInTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = run();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
