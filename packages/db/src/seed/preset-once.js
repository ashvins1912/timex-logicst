import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PRESET_KEY = "timex-topay-workbook-v1";

const EXTRACTOR_SCRIPT = fileURLToPath(
  new URL("./extract_xlsx.py", import.meta.url),
);

const BRANCH_CODES = {
  JABALPUR: "JBP",
  SHAHDOL: "SDL",
  WAIDHAN: "WDN",
  SIDHI: "SDH",
  ANUPPUR: "ANP",
  BEOHARI: "BHR",
  SINGRAULI: "SGL",
  KOTMA: "KTM",
  UMARIYA: "UMR",
  BURHAR: "BRH",
  DHANPURI: "DHP",
  MANDLA: "MDL",
  DINDORI: "DND",
  BHOPAL: "BPL",
};

function toPaise(value) {
  const s = String(value ?? "").replace(/[₹,\s]/g, "").trim();
  if (!s || !/^-?\d+(\.\d+)?$/.test(s)) return 0;
  return Math.round(Number(s) * 100);
}

function toInt(value) {
  const s = String(value ?? "").replace(/,/g, "").trim();
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function toFloat(value) {
  const s = String(value ?? "").replace(/,/g, "").trim();
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function text(value, max = 500) {
  return String(value ?? "").trim().slice(0, max);
}

function branchCodeFor(name, used) {
  const upper = text(name, 80).toUpperCase();
  let code =
    BRANCH_CODES[upper] ||
    upper.replace(/[^A-Z0-9]/g, "").slice(0, 4) ||
    "BR";
  let candidate = code;
  let seq = 1;
  while (used.has(candidate)) {
    candidate = code.slice(0, 4) + seq++;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Load an extracted JSON bundle directly, or invoke extract_xlsx.py for .xlsx files.
 */
export function loadWorkbookBundle(inputPath) {
  const resolved = resolve(inputPath);
  if (!existsSync(resolved)) {
    throw new Error(`Workbook file not found: ${resolved}`);
  }
  if (/\.json$/i.test(resolved)) {
    const bundle = JSON.parse(readFileSync(resolved, "utf8"));
    if (bundle?.schema !== "timex-workbook-extract-v1") {
      throw new Error("Invalid workbook bundle schema.");
    }
    return bundle;
  }
  if (/\.xlsx$/i.test(resolved)) {
    const tempDir = mkdtempSync(join(tmpdir(), "timex-extract-"));
    try {
      const outPath = join(tempDir, "bundle.json");
      execFileSync(
        process.env.TIMEX_PYTHON || "python3",
        [EXTRACTOR_SCRIPT, resolved, outPath],
        { stdio: "pipe" },
      );
      return JSON.parse(readFileSync(outPath, "utf8"));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
  throw new Error("Supply a .xlsx workbook or extracted .json bundle.");
}

/**
 * Check whether the one-time workbook preset has already been applied.
 */
export function getPresetStatus(db, presetKey = DEFAULT_PRESET_KEY) {
  const row = db
    .prepare(
      "SELECT preset_key, source_file, source_sha256, sheet_count, row_count, summary_json, applied_at, applied_by FROM workbook_presets WHERE preset_key=?",
    )
    .get(presetKey);
  if (!row) {
    return { preset: false, presetKey };
  }
  let summary = {};
  try {
    summary = JSON.parse(row.summary_json || "{}");
  } catch {
    summary = {};
  }
  return {
    preset: true,
    presetKey: row.preset_key,
    sourceFile: row.source_file,
    sourceSha256: row.source_sha256,
    sheetCount: Number(row.sheet_count),
    rowCount: Number(row.row_count),
    summary,
    appliedAt: row.applied_at,
    appliedBy: row.applied_by,
  };
}

/**
 * Idempotently preset ALL workbook data into the database ONCE ONLY.
 *
 * Guarantees:
 * - Protected by a unique PRIMARY KEY lock in `workbook_presets`.
 * - Runs inside a single atomic DB transaction (all-or-nothing rollback on error).
 * - Re-running with the same `presetKey` returns `{ skipped: true }` without
 *   touching or duplicating ANY row, even if existing seeded rows were edited.
 * - Also populates core `branches`, `vehicles`, and `parties` safely without
 *   overwriting existing records.
 */
export function presetWorkbookOnce(
  db,
  bundle,
  { presetKey = DEFAULT_PRESET_KEY, appliedBy = "cli-seed" } = {},
) {
  if (!bundle || !Array.isArray(bundle.sheetsMeta) || !bundle.sheets) {
    throw new Error("Invalid workbook bundle passed to presetWorkbookOnce.");
  }

  // Fast check before starting transaction
  const existing = getPresetStatus(db, presetKey);
  if (existing.preset) {
    return {
      skipped: true,
      reason: "already_preset",
      ...existing,
    };
  }

  const now = new Date().toISOString();
  const counts = {
    sheets: 0,
    archivedRows: 0,
    bookings: 0,
    routes: 0,
    vehicleGps: 0,
    attendance: 0,
    billingRates: 0,
    cashDeposits: 0,
    coreBranches: 0,
    coreVehicles: 0,
    coreParties: 0,
    duplicateBiltyNotes: [],
  };

  db.exec("BEGIN IMMEDIATE");
  try {
    // Re-check inside write lock for concurrent safety
    const locked = db
      .prepare("SELECT preset_key FROM workbook_presets WHERE preset_key=?")
      .get(presetKey);
    if (locked) {
      db.exec("ROLLBACK");
      return {
        skipped: true,
        reason: "already_preset",
        ...getPresetStatus(db, presetKey),
      };
    }

    // Reserve lock row first (FK target for workbook_sheets)
    db.prepare(
      `INSERT INTO workbook_presets(preset_key, source_file, source_sha256, sheet_count, row_count, summary_json, applied_at, applied_by)
       VALUES(?, ?, ?, 0, 0, '{}', ?, ?)`,
    ).run(
      presetKey,
      text(bundle.sourceFile, 255),
      text(bundle.sourceSha256, 128),
      now,
      text(appliedBy, 120),
    );

    const insertSheet = db.prepare(
      `INSERT INTO workbook_sheets(name, sheet_index, state, is_render, row_count, headers_json, preset_key)
       VALUES(?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertRow = db.prepare(
      `INSERT INTO workbook_rows(sheet_name, row_index, data_json)
       VALUES(?, ?, ?)`,
    );

    for (const meta of bundle.sheetsMeta) {
      const sheetPayload = bundle.sheets[meta.name];
      const rows = Array.isArray(sheetPayload)
        ? sheetPayload
        : Array.isArray(sheetPayload?.sampleRows)
          ? sheetPayload.sampleRows
          : [];
      insertSheet.run(
        meta.name,
        meta.index,
        text(meta.state || "visible", 32),
        meta.isRender ? 1 : 0,
        meta.rowCount || rows.length,
        JSON.stringify(meta.headers || []),
        presetKey,
      );
      counts.sheets++;
      for (let i = 0; i < rows.length; i++) {
        insertRow.run(meta.name, i + 1, JSON.stringify(rows[i]));
        counts.archivedRows++;
      }
    }

    // 1. Normalized To-Pay Bookings (all 1,383 rows, lossless)
    const bookings = Array.isArray(bundle.sheets["To-Pay Bookings"])
      ? bundle.sheets["To-Pay Bookings"]
      : [];
    const biltySeen = new Map();
    const insertBooking = db.prepare(
      `INSERT OR IGNORE INTO workbook_bookings(
        booking_id, bilty_no, booking_date, from_party, from_phone, from_address,
        to_party, to_phone, to_address, destination, nag, weight_kg,
        payment_type, amount_paise, item_type, size, payment_status,
        staff_name, driver_name, booked_by, booked_by_email, delivery_status,
        delivered_at, delivery_date, actual_received_paise, amount_received,
        source_station, booking_saved_at, eway_bill, eway_bill_number,
        invoice_value_paise, receipt_recorded_by, receipt_recorded_date,
        pod_recipient, raw_json
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const r of bookings) {
      const id = text(r["Booking ID"], 64);
      if (!id) continue;
      const bilty = text(r["Bilty No"], 64);
      if (bilty) {
        const prev = biltySeen.get(bilty);
        if (prev) counts.duplicateBiltyNotes.push({ bilty, ids: [prev, id] });
        else biltySeen.set(bilty, id);
      }
      insertBooking.run(
        id,
        bilty,
        text(r["Booking Date"], 32),
        text(r["From Party"], 200),
        text(r["From Party Phone"], 64),
        text(r["From Party Address"], 300),
        text(r["To Party"], 200),
        text(r["To Party Phone"], 64),
        text(r["To Party Address"], 300),
        text(r["Destination"], 120),
        toInt(r["Nag"]),
        toFloat(r["Weight Kg"]),
        text(r["Payment Type"], 32),
        toPaise(r["Amount"]),
        text(r["Item Type"], 64),
        text(r["Size"], 64),
        text(r["Payment Status"], 64),
        text(r["Staff Name"], 120),
        text(r["Driver Name"], 120),
        text(r["Booked By"], 120),
        text(r["Booked By Email"], 180),
        text(r["Delivery Status"], 64),
        text(r["Delivered At"], 64),
        text(r["Delivery Date"], 32),
        toPaise(r["Actual Received Amount"]),
        text(r["Amount Received"], 64),
        text(r["Source Station"], 120),
        text(r["Booking Saved At"], 64),
        text(r["E-Way Bill"], 32),
        text(r["E-Way Bill Number"], 64),
        toPaise(r["Invoice Value"]),
        text(r["Receipt Recorded By"], 120),
        text(r["Receipt Recorded Date"], 32),
        text(r["POD Recipient Name"], 160),
        JSON.stringify(r),
      );
      counts.bookings++;
    }

    // 2. Route Mapping
    const routes = Array.isArray(bundle.sheets["Route Mapping"])
      ? bundle.sheets["Route Mapping"]
      : [];
    const insertRoute = db.prepare(
      `INSERT OR IGNORE INTO workbook_routes(destination, canonical_destination, route, route_vehicle, jbp_to_shdl_note, gps_tracking)
       VALUES(?,?,?,?,?,?)`,
    );
    for (const r of routes) {
      const dest = text(r["Destination"], 120);
      if (!dest) continue;
      insertRoute.run(
        dest,
        text(r["Canonical Destination"], 120),
        text(r["Route"], 120),
        text(r["Route Vehicle"], 64),
        text(r["Jabalpur to Shahdol (Waidhan goods)"], 200),
        text(r["GPS Tracking"], 120),
      );
      counts.routes++;
    }

    // 3. Vehicle GPS snapshots
    const gpsRows = Array.isArray(bundle.sheets["Vehicle GPS"])
      ? bundle.sheets["Vehicle GPS"]
      : [];
    const insertGps = db.prepare(
      `INSERT INTO workbook_vehicle_gps(vehicle_no, route, last_location, gps_updated_ist, speed_kmph, gps_status, map_position, checked_at_ist)
       VALUES(?,?,?,?,?,?,?,?)`,
    );
    for (const r of gpsRows) {
      const vno = text(r["Vehicle No"], 120);
      if (!vno) continue;
      insertGps.run(
        vno,
        text(r["Route"], 120),
        text(r["Last Known Location"], 400),
        text(r["GPS Updated IST"], 80),
        toFloat(r["Speed kmph"]),
        text(r["GPS Status"], 200),
        text(r["Map Position"], 80),
        text(r["Checked At IST"], 80),
      );
      counts.vehicleGps++;
    }

    // 4. Staff Attendance (1,303 rows)
    const attendance = Array.isArray(bundle.sheets["Manager Staff Attendance"])
      ? bundle.sheets["Manager Staff Attendance"]
      : [];
    const insertAtt = db.prepare(
      `INSERT OR IGNORE INTO workbook_staff_attendance(attendance_id, day, staff_name, status, route, opening_time, closing_time, remark, extra_trip)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    );
    for (const r of attendance) {
      const aid = text(r["Attendance ID"], 80);
      if (!aid) continue;
      insertAtt.run(
        aid,
        text(r["Date"], 32),
        text(r["Staff Name"], 120),
        text(r["Attendance Status"], 64),
        text(r["Route"], 120),
        text(r["Opening Time"], 40),
        text(r["Closing Time"], 40),
        text(r["Remark"], 300),
        text(r["Extra Trip"], 64),
      );
      counts.attendance++;
    }

    // 5. Billing Rates + Courier Minimum Charges
    const rates = Array.isArray(bundle.sheets["Billing Rates"])
      ? bundle.sheets["Billing Rates"]
      : [];
    const minCharges = Array.isArray(bundle.sheets["Courier Minimum Charges"])
      ? bundle.sheets["Courier Minimum Charges"]
      : [];
    const insertRate = db.prepare(
      `INSERT INTO workbook_billing_rates(party_type, party_name, location, rate_paise, min_freight_paise, source_sheet)
       VALUES(?,?,?,?,?,?)`,
    );
    for (const r of rates) {
      if (!text(r["Party Name"], 160)) continue;
      insertRate.run(
        text(r["Party Type"], 40),
        text(r["Party Name"], 160),
        text(r["Location"], 120),
        toPaise(r["Rate per Unit"]),
        0,
        "Billing Rates",
      );
      counts.billingRates++;
    }
    for (const r of minCharges) {
      if (!text(r["Party Name"], 160)) continue;
      insertRate.run(
        text(r["Party Type"], 40),
        text(r["Party Name"], 160),
        text(r["Location"], 120),
        0,
        toPaise(r["Minimum Freight (₹)"]),
        "Courier Minimum Charges",
      );
      counts.billingRates++;
    }

    // 6. Staff Cash Deposits
    const deposits = Array.isArray(bundle.sheets["Staff Cash Deposits"])
      ? bundle.sheets["Staff Cash Deposits"]
      : [];
    const insertDeposit = db.prepare(
      `INSERT OR IGNORE INTO workbook_cash_deposits(deposit_id, hisaab_date, payment_date, staff_email, total_cash_paise, pay_paise, pay_cash_paise, pay_upi_paise, pay_person, saved_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const r of deposits) {
      const did = text(r["Deposit ID"], 80);
      if (!did) continue;
      insertDeposit.run(
        did,
        text(r["Hisaab Date"], 32),
        text(r["Payment Date"], 32),
        text(r["Staff Email"], 180),
        toPaise(r["Total Cash"]),
        toPaise(r["Pay"]),
        toPaise(r["Pay Cash"]),
        toPaise(r["Pay UPI"]),
        text(r["Pay Person"], 120),
        text(r["Saved At"], 64),
      );
      counts.cashDeposits++;
    }

    // 7. Seed core operational master tables safely (only adds missing records)
    const usedCodes = new Set(
      db
        .prepare("SELECT code FROM branches")
        .all()
        .map((b) => String(b.code).toUpperCase()),
    );
    const branchIdByName = new Map();
    for (const b of db.prepare("SELECT id, name FROM branches").all()) {
      branchIdByName.set(String(b.name).toUpperCase(), b.id);
    }

    const stationNames = new Set(["JABALPUR", "SHAHDOL"]);
    for (const r of bookings) {
      const s = text(r["Source Station"], 80).toUpperCase();
      if (s) stationNames.add(s);
    }
    for (const station of [...stationNames].sort()) {
      if (branchIdByName.has(station)) continue;
      const code = branchCodeFor(station, usedCodes);
      const display =
        station.charAt(0) + station.slice(1).toLowerCase();
      db.prepare(
        `INSERT OR IGNORE INTO branches(code, name, city, state, address, phone, active)
         VALUES(?, ?, ?, 'Madhya Pradesh', '', '', 1)`,
      ).run(code, display, display);
      const row = db
        .prepare("SELECT id FROM branches WHERE code=?")
        .get(code);
      if (row) {
        branchIdByName.set(station, row.id);
        counts.coreBranches++;
      }
    }

    const defaultBranchId =
      branchIdByName.get("JABALPUR") ||
      branchIdByName.get("SHAHDOL") ||
      db.prepare("SELECT id FROM branches ORDER BY id LIMIT 1").get()?.id;

    // Seed core vehicles from Route Mapping & Vehicle GPS
    if (defaultBranchId) {
      const vehicleRegs = new Set();
      for (const r of routes) {
        const reg = text(r["Route Vehicle"], 40).toUpperCase().replace(/\s+/g, "");
        if (/^[A-Z]{2}\d{2}[A-Z]{1,2}\d{4}$/.test(reg)) vehicleRegs.add(reg);
      }
      for (const g of gpsRows) {
        const reg = text(g["Vehicle No"], 40).toUpperCase().replace(/\s+/g, "");
        if (/^[A-Z]{2}\d{2}[A-Z]{1,2}\d{4}$/.test(reg)) vehicleRegs.add(reg);
      }
      for (const reg of [...vehicleRegs].sort()) {
        const existingV = db
          .prepare("SELECT id FROM vehicles WHERE registration=?")
          .get(reg);
        if (existingV) continue;
        const bId =
          reg.startsWith("MP18") && branchIdByName.has("SHAHDOL")
            ? branchIdByName.get("SHAHDOL")
            : defaultBranchId;
        db.prepare(
          `INSERT OR IGNORE INTO vehicles(branch_id, registration, vehicle_type, capacity_grams, active)
           VALUES(?, ?, 'Commercial Carrier', 5000000, 1)`,
        ).run(bId, reg);
        counts.coreVehicles++;
      }
    }

    // Seed core parties enriched with phone numbers & GSTINs
    if (defaultBranchId) {
      const partyMeta = new Map();
      const touchParty = (rawName) => {
        const name = text(rawName, 160).replace(/\s+/g, " ");
        if (!name) return null;
        const key = name.toUpperCase();
        if (!partyMeta.has(key)) {
          partyMeta.set(key, { name, phone: "", address: "", gstin: "", city: "" });
        }
        return partyMeta.get(key);
      };
      for (const r of bundle.sheets["Party Catalog"] || []) {
        touchParty(r["From Party"]);
        touchParty(r["To Party"]);
      }
      for (const r of bundle.sheets["Party Catalog - Phone Numbers"] || []) {
        const f = touchParty(r["FROM PARTY"]);
        if (f && r["FROM PARTY PHONE"] && !f.phone) f.phone = text(r["FROM PARTY PHONE"], 40);
        const t = touchParty(r["TO PARTY"]);
        if (t && r["TO PARTY PHONE"] && !t.phone) t.phone = text(r["TO PARTY PHONE"], 40);
      }
      for (const r of bundle.sheets["Billing Party Details"] || []) {
        const p = touchParty(r["Party Name"]);
        if (!p) continue;
        if (r["Party Address"] && !p.address) p.address = text(r["Party Address"], 240);
        if (r["Party GSTIN"] && !p.gstin) p.gstin = text(r["Party GSTIN"], 20);
        if (r["Party Contact No"] && !p.phone) p.phone = text(r["Party Contact No"], 40);
      }
      for (const r of bundle.sheets["Billing Party Profiles"] || []) {
        const p = touchParty(r["Party Name"]);
        if (!p) continue;
        if (r["Party Address"] && !p.address) p.address = text(r["Party Address"], 240);
        if (r["Party GSTIN"] && !p.gstin) p.gstin = text(r["Party GSTIN"], 20);
        if (r["Party Contact No"] && !p.phone) p.phone = text(r["Party Contact No"], 40);
      }

      const existingPartyKeys = new Set(
        db
          .prepare("SELECT UPPER(name) AS k FROM parties WHERE branch_id=?")
          .all(defaultBranchId)
          .map((p) => p.k),
      );
      let pSeq =
        db
          .prepare("SELECT COUNT(*) AS n FROM parties WHERE branch_id=?")
          .get(defaultBranchId).n + 1;

      const insertParty = db.prepare(
        `INSERT OR IGNORE INTO parties(branch_id, code, name, city, address, phone, gstin, active)
         VALUES(?, ?, ?, ?, ?, ?, ?, 1)`,
      );
      for (const [key, p] of [...partyMeta.entries()].sort((a, b) =>
        a[0].localeCompare(b[0]),
      )) {
        if (existingPartyKeys.has(key)) continue;
        const code = "WB-" + String(pSeq++).padStart(4, "0");
        insertParty.run(
          defaultBranchId,
          code,
          p.name,
          p.city || "Shahdol",
          p.address,
          p.phone,
          p.gstin,
        );
        counts.coreParties++;
      }
    }

    // Finalize preset record with accurate counts
    db.prepare(
      `UPDATE workbook_presets
       SET sheet_count=?, row_count=?, summary_json=?
       WHERE preset_key=?`,
    ).run(counts.sheets, counts.archivedRows, JSON.stringify(counts), presetKey);

    db.exec("COMMIT");
    return {
      skipped: false,
      preset: true,
      presetKey,
      sourceFile: bundle.sourceFile,
      sourceSha256: bundle.sourceSha256,
      sheetCount: counts.sheets,
      rowCount: counts.archivedRows,
      summary: counts,
      appliedAt: now,
      appliedBy,
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
