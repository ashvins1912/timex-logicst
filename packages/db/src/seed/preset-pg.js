import { databaseUrl } from "../cloud/transport.js";
import pg from "pg";
import { gunzipSync } from "node:zlib";
import { readFileSync, existsSync } from "node:fs";
import { DEFAULT_PRESET_KEY } from "./preset-once.js";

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

const toPaise = (v) => {
  const s = String(v ?? "").replace(/[₹,\s]/g, "").trim();
  return s && /^-?\d+(\.\d+)?$/.test(s) ? Math.round(Number(s) * 100) : 0;
};
const toInt = (v) => {
  const s = String(v ?? "").replace(/,/g, "").trim();
  const n = Number(s);
  return s && Number.isFinite(n) ? Math.trunc(n) : 0;
};
const toFloat = (v) => {
  const s = String(v ?? "").replace(/,/g, "").trim();
  const n = Number(s);
  return s && Number.isFinite(n) ? n : 0;
};
const txt = (v, max = 500) => String(v ?? "").trim().slice(0, max);

function branchCodeFor(name, used) {
  const upper = txt(name, 80).toUpperCase();
  const base =
    BRANCH_CODES[upper] ||
    upper.replace(/[^A-Z0-9]/g, "").slice(0, 4) ||
    "BR";
  let candidate = base;
  let seq = 1;
  while (used.has(candidate)) candidate = base.slice(0, 4) + seq++;
  used.add(candidate);
  return candidate;
}

export function loadBundleFile(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`Seed bundle not found: ${filePath}`);
  }
  const raw = readFileSync(filePath);
  const text = filePath.endsWith(".gz")
    ? gunzipSync(raw).toString("utf8")
    : raw.toString("utf8");
  const bundle = JSON.parse(text);
  if (bundle?.schema !== "timex-workbook-extract-v1") {
    throw new Error("Invalid workbook bundle schema.");
  }
  return bundle;
}

async function batchInsert(client, table, cols, rows, { conflict = "DO NOTHING", chunkSize = 150 } = {}) {
  if (!rows.length) return;
  const colList = cols.map((c) => `"${c}"`).join(", ");
  for (let start = 0; start < rows.length; start += chunkSize) {
    const slice = rows.slice(start, start + chunkSize);
    const values = [];
    const tuples = slice.map((r, ri) => {
      const ph = r.map((v, ci) => {
        values.push(v);
        return "$" + (ri * cols.length + ci + 1);
      });
      return "(" + ph.join(", ") + ")";
    });
    await client.query(
      `INSERT INTO "${table}" (${colList}) VALUES ${tuples.join(", ")} ON CONFLICT ${conflict}`,
      values,
    );
  }
}

export async function getPresetStatusPostgres(
  connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
  presetKey = DEFAULT_PRESET_KEY,
) {
  if (!connectionString) throw new Error("DATABASE_URL is required.");
  const client = new pg.Client({ connectionString: databaseUrl(connectionString) });
  await client.connect();
  try {
    const res = await client.query(
      "SELECT preset_key, source_file, source_sha256, sheet_count, row_count, summary_json, applied_at, applied_by FROM workbook_presets WHERE preset_key=$1",
      [presetKey],
    );
    const row = res.rows[0];
    if (!row) return { preset: false, presetKey };
    return {
      preset: true,
      presetKey: row.preset_key,
      sourceFile: row.source_file,
      sourceSha256: row.source_sha256,
      sheetCount: Number(row.sheet_count),
      rowCount: Number(row.row_count),
      summary: JSON.parse(row.summary_json || "{}"),
      appliedAt: row.applied_at,
      appliedBy: row.applied_by,
    };
  } finally {
    await client.end();
  }
}

/**
 * Atomic, batched, one-time PostgreSQL preset seeder under advisory lock.
 * Safe to run repeatedly: returns `{ skipped: true, reason: 'already_preset' }`
 * without altering any existing row.
 */
export async function presetWorkbookPostgresOnce(
  bundle,
  {
    connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
    presetKey = DEFAULT_PRESET_KEY,
    appliedBy = "vercel-pg-seed",
  } = {},
) {
  if (!connectionString) throw new Error("DATABASE_URL is required.");
  const client = new pg.Client({ connectionString: databaseUrl(connectionString) });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(782134)");

    const existing = await client.query(
      "SELECT preset_key, source_file, source_sha256, sheet_count, row_count, summary_json, applied_at, applied_by FROM workbook_presets WHERE preset_key=$1",
      [presetKey],
    );
    if (existing.rows.length) {
      await client.query("COMMIT");
      const r = existing.rows[0];
      return {
        skipped: true,
        reason: "already_preset",
        preset: true,
        presetKey: r.preset_key,
        sourceFile: r.source_file,
        sourceSha256: r.source_sha256,
        sheetCount: Number(r.sheet_count),
        rowCount: Number(r.row_count),
        summary: JSON.parse(r.summary_json || "{}"),
        appliedAt: r.applied_at,
        appliedBy: r.applied_by,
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
      wheelseyeVehicles: 0,
      wheelseyeCheckpoints: 0,
      coreBranches: 0,
      coreVehicles: 0,
      coreParties: 0,
      duplicateBiltyNotes: [],
    };

    await client.query(
      `INSERT INTO workbook_presets(preset_key, source_file, source_sha256, sheet_count, row_count, summary_json, applied_at, applied_by)
       VALUES($1,$2,$3,0,0,'{}',$4,$5)`,
      [presetKey, txt(bundle.sourceFile, 255), txt(bundle.sourceSha256, 128), now, txt(appliedBy, 120)],
    );

    // 1. All 69 sheets & archived rows
    const sheetRows = [];
    const archiveRows = [];
    for (const meta of bundle.sheetsMeta) {
      const payload = bundle.sheets[meta.name];
      const rows = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.sampleRows)
          ? payload.sampleRows
          : [];
      sheetRows.push([
        meta.name,
        meta.index,
        txt(meta.state || "visible", 32),
        meta.isRender ? 1 : 0,
        meta.rowCount || rows.length,
        JSON.stringify(meta.headers || []),
        presetKey,
      ]);
      counts.sheets++;
      for (let i = 0; i < rows.length; i++) {
        archiveRows.push([meta.name, i + 1, JSON.stringify(rows[i])]);
        counts.archivedRows++;
      }
    }
    await batchInsert(client, "workbook_sheets", [
      "name", "sheet_index", "state", "is_render", "row_count", "headers_json", "preset_key",
    ], sheetRows);
    await batchInsert(client, "workbook_rows", [
      "sheet_name", "row_index", "data_json",
    ], archiveRows, { chunkSize: 120 });

    // 2. Normalized bookings
    const bookings = Array.isArray(bundle.sheets["To-Pay Bookings"])
      ? bundle.sheets["To-Pay Bookings"]
      : [];
    const biltySeen = new Map();
    const bookingRows = [];
    for (const r of bookings) {
      const id = txt(r["Booking ID"], 64);
      if (!id) continue;
      const bilty = txt(r["Bilty No"], 64);
      if (bilty) {
        const prev = biltySeen.get(bilty);
        if (prev) counts.duplicateBiltyNotes.push({ bilty, ids: [prev, id] });
        else biltySeen.set(bilty, id);
      }
      bookingRows.push([
        id, bilty, txt(r["Booking Date"], 32),
        txt(r["From Party"], 200), txt(r["From Party Phone"], 64), txt(r["From Party Address"], 300),
        txt(r["To Party"], 200), txt(r["To Party Phone"], 64), txt(r["To Party Address"], 300),
        txt(r["Destination"], 120), toInt(r["Nag"]), toFloat(r["Weight Kg"]),
        txt(r["Payment Type"], 32), toPaise(r["Amount"]),
        txt(r["Item Type"], 64), txt(r["Size"], 64), txt(r["Payment Status"], 64),
        txt(r["Staff Name"], 120), txt(r["Driver Name"], 120),
        txt(r["Booked By"], 120), txt(r["Booked By Email"], 180),
        txt(r["Delivery Status"], 64), txt(r["Delivered At"], 64), txt(r["Delivery Date"], 32),
        toPaise(r["Actual Received Amount"]), txt(r["Amount Received"], 64),
        txt(r["Source Station"], 120), txt(r["Booking Saved At"], 64),
        txt(r["E-Way Bill"], 32), txt(r["E-Way Bill Number"], 64),
        toPaise(r["Invoice Value"]), txt(r["Receipt Recorded By"], 120),
        txt(r["Receipt Recorded Date"], 32), txt(r["POD Recipient Name"], 160),
        JSON.stringify(r),
      ]);
      counts.bookings++;
    }
    await batchInsert(client, "workbook_bookings", [
      "booking_id", "bilty_no", "booking_date",
      "from_party", "from_phone", "from_address",
      "to_party", "to_phone", "to_address",
      "destination", "nag", "weight_kg",
      "payment_type", "amount_paise", "item_type", "size", "payment_status",
      "staff_name", "driver_name", "booked_by", "booked_by_email",
      "delivery_status", "delivered_at", "delivery_date",
      "actual_received_paise", "amount_received",
      "source_station", "booking_saved_at", "eway_bill", "eway_bill_number",
      "invoice_value_paise", "receipt_recorded_by", "receipt_recorded_date",
      "pod_recipient", "raw_json",
    ], bookingRows, { chunkSize: 80 });

    // 3. Routes
    const routes = Array.isArray(bundle.sheets["Route Mapping"]) ? bundle.sheets["Route Mapping"] : [];
    const routeRows = routes
      .filter((r) => txt(r["Destination"], 120))
      .map((r) => [
        txt(r["Destination"], 120),
        txt(r["Canonical Destination"], 120),
        txt(r["Route"], 120),
        txt(r["Route Vehicle"], 64),
        txt(r["Jabalpur to Shahdol (Waidhan goods)"], 200),
        txt(r["GPS Tracking"], 120),
      ]);
    await batchInsert(client, "workbook_routes", [
      "destination", "canonical_destination", "route", "route_vehicle", "jbp_to_shdl_note", "gps_tracking",
    ], routeRows);
    counts.routes = routeRows.length;

    // 4. Vehicle GPS
    const gpsRowsRaw = Array.isArray(bundle.sheets["Vehicle GPS"]) ? bundle.sheets["Vehicle GPS"] : [];
    const gpsRows = gpsRowsRaw
      .filter((r) => txt(r["Vehicle No"], 120))
      .map((r) => [
        txt(r["Vehicle No"], 120),
        txt(r["Route"], 120),
        txt(r["Last Known Location"], 400),
        txt(r["GPS Updated IST"], 80),
        toFloat(r["Speed kmph"]),
        txt(r["GPS Status"], 200),
        txt(r["Map Position"], 80),
        txt(r["Checked At IST"], 80),
      ]);
    await batchInsert(client, "workbook_vehicle_gps", [
      "vehicle_no", "route", "last_location", "gps_updated_ist", "speed_kmph", "gps_status", "map_position", "checked_at_ist",
    ], gpsRows);
    counts.vehicleGps = gpsRows.length;

    // 5. Attendance
    const attRaw = Array.isArray(bundle.sheets["Manager Staff Attendance"]) ? bundle.sheets["Manager Staff Attendance"] : [];
    const attRows = attRaw
      .filter((r) => txt(r["Attendance ID"], 80))
      .map((r) => [
        txt(r["Attendance ID"], 80),
        txt(r["Date"], 32),
        txt(r["Staff Name"], 120),
        txt(r["Attendance Status"], 64),
        txt(r["Route"], 120),
        txt(r["Opening Time"], 40),
        txt(r["Closing Time"], 40),
        txt(r["Remark"], 300),
        txt(r["Extra Trip"], 64),
      ]);
    await batchInsert(client, "workbook_staff_attendance", [
      "attendance_id", "day", "staff_name", "status", "route", "opening_time", "closing_time", "remark", "extra_trip",
    ], attRows, { chunkSize: 150 });
    counts.attendance = attRows.length;

    // 6. Billing rates + courier min charges
    const rateRows = [];
    for (const r of bundle.sheets["Billing Rates"] || []) {
      if (!txt(r["Party Name"], 160)) continue;
      rateRows.push([txt(r["Party Type"], 40), txt(r["Party Name"], 160), txt(r["Location"], 120), toPaise(r["Rate per Unit"]), 0, "Billing Rates"]);
    }
    for (const r of bundle.sheets["Courier Minimum Charges"] || []) {
      if (!txt(r["Party Name"], 160)) continue;
      rateRows.push([txt(r["Party Type"], 40), txt(r["Party Name"], 160), txt(r["Location"], 120), 0, toPaise(r["Minimum Freight (₹)"]), "Courier Minimum Charges"]);
    }
    await batchInsert(client, "workbook_billing_rates", [
      "party_type", "party_name", "location", "rate_paise", "min_freight_paise", "source_sheet",
    ], rateRows);
    counts.billingRates = rateRows.length;

    // 7. Cash deposits
    const depRows = (bundle.sheets["Staff Cash Deposits"] || [])
      .filter((r) => txt(r["Deposit ID"], 80))
      .map((r) => [
        txt(r["Deposit ID"], 80),
        txt(r["Hisaab Date"], 32),
        txt(r["Payment Date"], 32),
        txt(r["Staff Email"], 180),
        toPaise(r["Total Cash"]),
        toPaise(r["Pay"]),
        toPaise(r["Pay Cash"]),
        toPaise(r["Pay UPI"]),
        txt(r["Pay Person"], 120),
        txt(r["Saved At"], 64),
      ]);
    await batchInsert(client, "workbook_cash_deposits", [
      "deposit_id", "hisaab_date", "payment_date", "staff_email", "total_cash_paise", "pay_paise", "pay_cash_paise", "pay_upi_paise", "pay_person", "saved_at",
    ], depRows);
    counts.cashDeposits = depRows.length;

    // 8. Core operational masters (non-destructive: retain all existing live records!)
    const existingBranches = (await client.query("SELECT id, code, name FROM branches")).rows;
    const usedCodes = new Set(existingBranches.map((b) => String(b.code).toUpperCase()));
    const branchIdByName = new Map(existingBranches.map((b) => [String(b.name).toUpperCase(), Number(b.id)]));

    const stations = new Set(["JABALPUR", "SHAHDOL"]);
    for (const r of bookings) {
      const s = txt(r["Source Station"], 80).toUpperCase();
      if (s) stations.add(s);
    }
    for (const st of [...stations].sort()) {
      if (branchIdByName.has(st)) continue;
      const code = branchCodeFor(st, usedCodes);
      const display = st.charAt(0) + st.slice(1).toLowerCase();
      await client.query(
        `INSERT INTO branches(code, name, city, state, address, phone, active)
         VALUES($1,$2,$3,'Madhya Pradesh','','',1) ON CONFLICT DO NOTHING`,
        [code, display, display],
      );
      const row = (await client.query("SELECT id FROM branches WHERE code=$1", [code])).rows[0];
      if (row) {
        branchIdByName.set(st, Number(row.id));
        counts.coreBranches++;
      }
    }

    const defaultBranchId =
      branchIdByName.get("JABALPUR") ||
      branchIdByName.get("SHAHDOL") ||
      Number((await client.query("SELECT id FROM branches ORDER BY id LIMIT 1")).rows[0]?.id || 0);

    if (defaultBranchId) {
      const vehRegs = new Set();
      for (const r of routes) {
        const reg = txt(r["Route Vehicle"], 40).toUpperCase().replace(/\s+/g, "");
        if (/^[A-Z]{2}\d{2}[A-Z]{1,2}\d{4}$/.test(reg)) vehRegs.add(reg);
      }
      for (const g of gpsRowsRaw) {
        const reg = txt(g["Vehicle No"], 40).toUpperCase().replace(/\s+/g, "");
        if (/^[A-Z]{2}\d{2}[A-Z]{1,2}\d{4}$/.test(reg)) vehRegs.add(reg);
      }
      for (const reg of [...vehRegs].sort()) {
        const ex = (await client.query("SELECT id FROM vehicles WHERE registration=$1", [reg])).rows[0];
        if (ex) continue;
        const bId =
          reg.startsWith("MP18") && branchIdByName.has("SHAHDOL")
            ? branchIdByName.get("SHAHDOL")
            : defaultBranchId;
        await client.query(
          `INSERT INTO vehicles(branch_id, registration, vehicle_type, capacity_grams, active)
           VALUES($1,$2,'Commercial Carrier',5000000,1) ON CONFLICT DO NOTHING`,
          [bId, reg],
        );
        counts.coreVehicles++;
      }

      // Parties enriched from To-Pay Bookings + catalogs (phones, addresses, GSTINs, real city & branch)
      const normKey = (v) => txt(v, 160).replace(/\s+/g, " ").toUpperCase();
      const titleCity = (v) =>
        txt(v, 100)
          .replace(/\s+/g, " ")
          .toLowerCase()
          .replace(/\b([a-z])/g, (m) => m.toUpperCase());
      const bump = (m, k) => {
        if (k) m.set(k, (m.get(k) || 0) + 1);
      };
      const top = (m) => {
        let best = "";
        let bestN = 0;
        for (const [k, n] of m.entries()) {
          if (n > bestN || (n === bestN && k < best)) {
            best = k;
            bestN = n;
          }
        }
        return best;
      };
      const partyMeta = new Map();
      const touch = (raw) => {
        const name = txt(raw, 120).replace(/\s+/g, " ");
        if (!name) return null;
        const k = normKey(name);
        if (!partyMeta.has(k)) {
          partyMeta.set(k, {
            name,
            phone: "",
            address: "",
            gstin: "",
            sourceStations: new Map(),
            destinations: new Map(),
            isConsignor: false,
          });
        }
        return partyMeta.get(k);
      };
      for (const r of bookings) {
        const src = normKey(r["Source Station"]);
        const dst = normKey(r["Destination"]);
        const f = touch(r["From Party"]);
        if (f) {
          f.isConsignor = true;
          bump(f.sourceStations, src);
          if (!f.phone && r["From Party Phone"]) f.phone = txt(r["From Party Phone"], 40);
          if (!f.address && r["From Party Address"]) f.address = txt(r["From Party Address"], 240);
        }
        const t = touch(r["To Party"]);
        if (t) {
          bump(t.destinations, dst);
          if (!t.phone && r["To Party Phone"]) t.phone = txt(r["To Party Phone"], 40);
          if (!t.address && r["To Party Address"]) t.address = txt(r["To Party Address"], 240);
        }
      }
      for (const r of bundle.sheets["Party Catalog"] || []) {
        touch(r["From Party"]);
        touch(r["To Party"]);
      }
      for (const r of bundle.sheets["Party Catalog - Phone Numbers"] || []) {
        const f = touch(r["FROM PARTY"]);
        if (f && r["FROM PARTY PHONE"] && !f.phone) f.phone = txt(r["FROM PARTY PHONE"], 40);
        const t = touch(r["TO PARTY"]);
        if (t && r["TO PARTY PHONE"] && !t.phone) t.phone = txt(r["TO PARTY PHONE"], 40);
      }
      for (const sName of ["Billing Party Details", "Billing Party Profiles"]) {
        for (const r of bundle.sheets[sName] || []) {
          const p = touch(r["Party Name"]);
          if (!p) continue;
          if (r["Party Address"] && !p.address) p.address = txt(r["Party Address"], 240);
          if (r["Party GSTIN"] && !p.gstin) p.gstin = txt(r["Party GSTIN"], 15).toUpperCase();
          if (r["Party Contact No"] && !p.phone) p.phone = txt(r["Party Contact No"], 40);
        }
      }

      const existingPartyRows = (await client.query("SELECT branch_id, code, name FROM parties")).rows;
      const existingKeys = new Set(existingPartyRows.map((p) => normKey(p.name)));
      const usedCodesByBranch = new Map();
      const seqByBranch = new Map();
      for (const p of existingPartyRows) {
        const bId = Number(p.branch_id);
        if (!usedCodesByBranch.has(bId)) usedCodesByBranch.set(bId, new Set());
        usedCodesByBranch.get(bId).add(String(p.code).toUpperCase());
        const m = /^WB-(\d+)$/i.exec(String(p.code));
        if (m) seqByBranch.set(bId, Math.max(seqByBranch.get(bId) || 1, Number(m[1]) + 1));
      }
      const nextCode = (bId) => {
        if (!usedCodesByBranch.has(bId)) usedCodesByBranch.set(bId, new Set());
        const used = usedCodesByBranch.get(bId);
        let seq = seqByBranch.get(bId) || 1;
        let code;
        do {
          code = "WB-" + String(seq++).padStart(4, "0");
        } while (used.has(code));
        used.add(code);
        seqByBranch.set(bId, seq);
        return code;
      };
      const defaultBranchName =
        existingBranches.find((b) => Number(b.id) === defaultBranchId)?.name || "Jabalpur";
      const partyRows = [];
      for (const [k, p] of [...partyMeta.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (existingKeys.has(k)) continue;
        const topSrc = top(p.sourceStations);
        const topDst = top(p.destinations);
        const pref =
          (p.isConsignor && topSrc && branchIdByName.has(topSrc) && topSrc) ||
          (topDst && branchIdByName.has(topDst) && topDst) ||
          (topSrc && branchIdByName.has(topSrc) && topSrc) ||
          "";
        const bId = pref ? branchIdByName.get(pref) : defaultBranchId;
        const city = titleCity((p.isConsignor && topSrc) || topDst || topSrc || defaultBranchName);
        const gstin = p.gstin && /^[0-9A-Z]{15}$/.test(p.gstin) ? p.gstin : "";
        partyRows.push([
          bId,
          nextCode(bId),
          p.name,
          city,
          p.address,
          p.phone,
          gstin,
          1,
        ]);
        counts.coreParties++;
      }
      await batchInsert(client, "parties", [
        "branch_id", "code", "name", "city", "address", "phone", "gstin", "active",
      ], partyRows, { chunkSize: 150 });
    }

    // 9. Populate live WheelsEye vehicles & Shahdol hub checkpoints from workbook
    const weVehRows = [];
    for (const g of gpsRowsRaw) {
      const vno = txt(g["Vehicle No"], 40).toUpperCase().replace(/[^A-Z0-9-]/g, "");
      if (!vno || vno.startsWith("ARRIVED|") || ["NOTAPPLICABLE", "DELIVERED"].includes(vno)) continue;
      const coords = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(String(g["Map Position"] || ""));
      const lat = coords ? Number(coords[1]) : null;
      const lng = coords ? Number(coords[2]) : null;
      const linked = (await client.query("SELECT id FROM vehicles WHERE REPLACE(UPPER(registration),' ','')=$1", [vno.replace(/-/g, "")])).rows[0];
      weVehRows.push([
        vno, "", /dashcam/i.test(String(g["GPS Status"] || "")) ? "Dashcam GPS" : "GPS Pro",
        txt(g["Route"], 120), linked?.id ?? null, 1,
        lat, lng, txt(g["Last Known Location"], 400),
        toFloat(g["Speed kmph"]), "", txt(g["GPS Status"], 200),
        txt(g["GPS Updated IST"], 80), now, "workbook-gps",
      ]);
      counts.wheelseyeVehicles++;
    }
    await batchInsert(client, "wheelseye_vehicles", [
      "vehicle_no", "device_id", "device_type", "route", "vehicle_id", "active",
      "last_lat", "last_lng", "last_location", "speed_kmph", "ignition",
      "gps_status", "gps_updated_at", "synced_at", "source",
    ], weVehRows);

    const cpRows = [];
    for (const d of bundle.sheets["WDN Shahdol Checkpoints"] || []) {
      const bDate = txt(d["Booking Date"], 32);
      const evidence = txt(d["Evidence"] || "WheelsEye Entry/Exit report", 400);
      for (const [col, vno] of [["MP20 Arrival IST", "MP20XF8741"], ["5604 Arrival IST", "MP18ZJ5604"]]) {
        const ts = txt(d[col], 80);
        if (!ts) continue;
        cpRows.push([
          vno, "TimeX SHAHDOL", "ARRIVED", ts, null, null, null,
          vno.startsWith("MP20") ? "Jabalpur Route" : "Waidhan Route",
          evidence, bDate, null, now,
        ]);
        counts.wheelseyeCheckpoints++;
      }
    }
    await batchInsert(client, "wheelseye_checkpoints", [
      "vehicle_no", "hub_name", "event_type", "event_time_ist", "lat", "lng", "distance_m",
      "route", "evidence", "booking_date", "recorded_by", "created_at",
    ], cpRows);

    await client.query(
      `UPDATE workbook_presets SET sheet_count=$1, row_count=$2, summary_json=$3 WHERE preset_key=$4`,
      [counts.sheets, counts.archivedRows, JSON.stringify(counts), presetKey],
    );

    await client.query("COMMIT");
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
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}
