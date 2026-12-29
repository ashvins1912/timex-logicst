import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, hashPassword } from "../packages/db/src/db.js";
import { SCHEMA_VERSION } from "../packages/db/src/schema-version.js";
import { makeServer } from "../apps/api/src/server.js";
import {
  presetWorkbookOnce,
  getPresetStatus,
} from "../packages/db/src/seed/preset-once.js";

const SAMPLE_BUNDLE = {
  schema: "timex-workbook-extract-v1",
  sourceFile: "Synthetic_Test.xlsx",
  sourceSha256: "abc123def456",
  extractedAt: "2026-12-29T00:00:00Z",
  sheetCount: 6,
  sheetsMeta: [
    { index: 1, name: "To-Pay Bookings", state: "visible", isRender: false, headers: ["Booking ID", "Bilty No", "Booking Date", "From Party", "To Party", "Destination", "Nag", "Weight Kg", "Payment Type", "Amount", "Delivery Status", "Source Station"], rowCount: 2 },
    { index: 2, name: "Party Catalog", state: "visible", isRender: false, headers: ["Party ID", "From Party", "To Party"], rowCount: 1 },
    { index: 3, name: "Route Mapping", state: "visible", isRender: false, headers: ["Destination", "Canonical Destination", "Route", "Route Vehicle", "GPS Tracking"], rowCount: 1 },
    { index: 4, name: "Vehicle GPS", state: "visible", isRender: false, headers: ["Vehicle No", "Route", "Last Known Location", "GPS Updated IST", "Speed kmph", "GPS Status", "Map Position", "Checked At IST"], rowCount: 1 },
    { index: 5, name: "Manager Staff Attendance", state: "visible", isRender: false, headers: ["Attendance ID", "Date", "Staff Name", "Attendance Status"], rowCount: 1 },
    { index: 6, name: "Billing Rates", state: "visible", isRender: false, headers: ["Party Type", "Party Name", "Location", "Rate per Unit"], rowCount: 1 },
  ],
  sheets: {
    "To-Pay Bookings": [
      {
        "Booking ID": "b-001",
        "Bilty No": "09336",
        "Booking Date": "2026-12-16",
        "From Party": "ALPHA TRADERS",
        "To Party": "BETA MEDICAL",
        "Destination": "SIDHI",
        "Nag": "3",
        "Weight Kg": "12.5",
        "Payment Type": "TO-PAY",
        "Amount": "450",
        "Delivery Status": "Delivered",
        "Source Station": "JABALPUR",
        "Actual Received Amount": "450",
      },
      {
        "Booking ID": "b-002",
        "Bilty No": "10400",
        "Booking Date": "2026-12-17",
        "From Party": "GAMMA CORP",
        "To Party": "DELTA STORE",
        "Destination": "SHAHDOL",
        "Nag": "2",
        "Weight Kg": "8",
        "Payment Type": "CREDIT",
        "Amount": "900",
        "Delivery Status": "Pending",
        "Source Station": "SHAHDOL",
      },
    ],
    "Party Catalog": [
      { "Party ID": "P-1", "From Party": "ALPHA TRADERS", "To Party": "BETA MEDICAL" },
    ],
    "Route Mapping": [
      {
        "Destination": "SIDHI",
        "Canonical Destination": "SIDHI",
        "Route": "WAIDHAN ROUTE",
        "Route Vehicle": "MP18ZJ5604",
        "GPS Tracking": "GPS Available",
      },
    ],
    "Vehicle GPS": [
      {
        "Vehicle No": "MP18ZJ5604",
        "Route": "Waidhan Route",
        "Last Known Location": "Shahdol Hub",
        "GPS Updated IST": "29 Dec 2026 12:08 AM IST",
        "Speed kmph": "0",
        "GPS Status": "Stopped",
        "Map Position": "23.3,81.3",
        "Checked At IST": "29 Dec 2026 12:09 AM IST",
      },
    ],
    "Manager Staff Attendance": [
      { "Attendance ID": "ATT-1", "Date": "2026-12-16", "Staff Name": "RAVI", "Attendance Status": "Present" },
    ],
    "Billing Rates": [
      { "Party Type": "CREDIT", "Party Name": "GAMMA CORP", "Location": "SHAHDOL", "Rate per Unit": "80" },
    ],
  },
};

async function signIn(base, otpMap, employeeId, password) {
  const login = await fetch(base + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ employeeId, password }),
  });
  assert.equal(login.status, 200);
  const { challenge } = await login.json();
  const verify = await fetch(base + "/api/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challenge, code: otpMap.get(employeeId) }),
  });
  assert.equal(verify.status, 200);
  return verify.headers.get("set-cookie").split(";")[0];
}

test("presetWorkbookOnce seeds atomically once only and never duplicates or overwrites", () => {
  const db = openDb(":memory:");
  try {
    assert.equal(getPresetStatus(db).preset, false);

    const first = presetWorkbookOnce(db, SAMPLE_BUNDLE, { appliedBy: "unit-test" });
    assert.equal(first.skipped, false);
    assert.equal(first.preset, true);
    assert.equal(first.summary.bookings, 2);
    assert.equal(first.summary.routes, 1);
    assert.equal(first.summary.attendance, 1);
    assert.equal(first.summary.billingRates, 1);
    assert.equal(first.summary.coreBranches, 2);
    assert.equal(first.summary.coreVehicles, 1);
    assert.equal(first.summary.coreParties, 4);

    // Simulate a user modifying a seeded booking
    db.prepare("UPDATE workbook_bookings SET destination='CUSTOM' WHERE booking_id='b-001'").run();

    // Re-running preset must skip completely and keep user edit intact
    const second = presetWorkbookOnce(db, SAMPLE_BUNDLE, { appliedBy: "unit-test-2" });
    assert.equal(second.skipped, true);
    assert.equal(second.reason, "already_preset");
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM workbook_bookings").get().n,
      2,
    );
    assert.equal(
      db.prepare("SELECT destination FROM workbook_bookings WHERE booking_id='b-001'").get().destination,
      "CUSTOM",
    );
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM workbook_rows").get().n,
      7,
    );
  } finally {
    db.close();
  }
});

test("workbook API enforces auth, owner-only rates/CREDIT privacy, accountant block, and meta endpoint", async (t) => {
  const db = openDb(":memory:");
  presetWorkbookOnce(db, SAMPLE_BUNDLE, { appliedBy: "test-setup" });
  const branchId = db.prepare("SELECT id FROM branches WHERE code='JBP'").get().id;
  const pwd = "StrongTestPassword!123";
  const hash = hashPassword(pwd);
  db.prepare(
    "INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('OWNER-1','Owner',?,'owner@example.invalid','owner',NULL,1)",
  ).run(hash);
  db.prepare(
    "INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('STAFF-1','Staff',?,'staff@example.invalid','staff',?,1)",
  ).run(hash, branchId);
  db.prepare(
    "INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('ACCT-1','Accountant',?,'acct@example.invalid','accountant',?,1)",
  ).run(hash, branchId);

  const otpMap = new Map();
  const server = makeServer({
    db,
    secure: false,
    deliverOtp: async (destination, code) => {
      const id = String(destination).startsWith("owner")
        ? "OWNER-1"
        : String(destination).startsWith("staff")
          ? "STAFF-1"
          : "ACCT-1";
      otpMap.set(id, code);
      return { accepted: true };
    },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = "http://127.0.0.1:" + server.address().port;

  // Unauthenticated access rejected
  assert.equal((await fetch(base + "/api/workbook/status")).status, 401);
  assert.equal((await fetch(base + "/api/meta")).status, 401);

  const ownerCookie = await signIn(base, otpMap, "OWNER-1", pwd);
  const staffCookie = await signIn(base, otpMap, "STAFF-1", pwd);
  const acctCookie = await signIn(base, otpMap, "ACCT-1", pwd);

  // Meta endpoint
  const meta = await (await fetch(base + "/api/meta", { headers: { Cookie: ownerCookie } })).json();
  assert.equal(meta.schemaVersion, SCHEMA_VERSION);
  assert.equal(meta.workbookPreset, true);

  // Owner sees everything including finance totals and billing rates
  const overviewOwner = await (
    await fetch(base + "/api/workbook/overview", { headers: { Cookie: ownerCookie } })
  ).json();
  assert.equal(overviewOwner.totals.totalBookings, 2);
  assert.equal(overviewOwner.finance.bookedAmountPaise, 135000);

  const ratesOwner = await fetch(base + "/api/workbook/rates", { headers: { Cookie: ownerCookie } });
  assert.equal(ratesOwner.status, 200);
  assert.equal((await ratesOwner.json()).total, 1);

  // Owner sees full CREDIT booking amount
  const ownerBookings = await (
    await fetch(base + "/api/workbook/bookings?paymentType=CREDIT", { headers: { Cookie: ownerCookie } })
  ).json();
  assert.equal(ownerBookings.rows.length, 1);
  assert.equal(ownerBookings.rows[0].amount_paise, 90000);

  // Staff sees operational bookings, CREDIT money redacted, and owner-only sheets/rates blocked
  const staffOverview = await (
    await fetch(base + "/api/workbook/overview", { headers: { Cookie: staffCookie } })
  ).json();
  assert.equal(staffOverview.finance, null);

  const staffCredit = await (
    await fetch(base + "/api/workbook/bookings?paymentType=CREDIT", { headers: { Cookie: staffCookie } })
  ).json();
  assert.equal(staffCredit.rows.length, 0, "Cross-branch workbook bookings must not be exposed");
  assert.equal(staffOverview.totals.totalBookings, 1);

  assert.equal(
    (await fetch(base + "/api/workbook/rates", { headers: { Cookie: staffCookie } })).status,
    403,
  );
  assert.equal(
    (await fetch(base + "/api/workbook/sheets/Billing%20Rates", { headers: { Cookie: staffCookie } })).status,
    403,
  );

  // Accountant blocked from workbook API
  assert.equal(
    (await fetch(base + "/api/workbook/status", { headers: { Cookie: acctCookie } })).status,
    403,
  );

  // Dashboard merges seeded workbook bookings, top consignors, payments, and recent rows
  const dashRes = await fetch(base + "/api/dashboard", { headers: { Cookie: ownerCookie } });
  assert.equal(dashRes.status, 200);
  const dash = await dashRes.json();
  assert.equal(dash.totals.total, 2);
  assert.equal(dash.totals.workbookTotal, 2);
  assert.equal(dash.totals.delivered, 1);
  assert.equal(dash.totals.pending, 1);
  assert.ok(dash.topConsignors.length >= 1);
  assert.ok(dash.paymentSummary.length >= 1);
  assert.equal(dash.recent.length, 2);
  assert.ok(dash.recent[0].consignor);

  // Workbook overview includes topConsignors and topConsignees
  assert.ok(Array.isArray(overviewOwner.topConsignors));
  assert.ok(Array.isArray(overviewOwner.topConsignees));
  assert.ok(overviewOwner.topConsignors.length >= 1);

  // Reports -> consignors / consignees / bookings / status / payments include workbook rows
  for (const rType of ["bookings", "status", "payments", "consignors", "consignees"]) {
    const rep = await fetch(
      base + `/api/reports?type=${rType}&from=2026-12-01&to=2026-12-31`,
      { headers: { Cookie: ownerCookie } },
    );
    assert.equal(rep.status, 200, rType);
    const body = await rep.json();
    assert.ok(body.rows.length >= 1, `expected rows for report type=${rType}`);
  }

  // Staff cannot call sync-parties
  assert.equal(
    (
      await fetch(base + "/api/workbook/sync-parties", {
        method: "POST",
        headers: { Cookie: staffCookie, "Content-Type": "application/json" },
        body: "{}",
      })
    ).status,
    403,
  );

  // Simulate an old locked DB missing a booking party and having hardcoded 'Shahdol' city
  db.prepare(
    "INSERT INTO workbook_bookings(booking_id,bilty_no,booking_date,from_party,from_phone,from_address,to_party,to_phone,to_address,destination,nag,weight_kg,payment_type,amount_paise,delivery_status,source_station,raw_json) VALUES('sync-1','99901','2026-12-20','NEW SHIPPER','9876543210','','NEW RECEIVER','','','SHAHDOL',2,5.5,'TO-PAY',10000,'Pending','SHAHDOL','{}')",
  ).run();
  const shahdolId = db.prepare("SELECT id FROM branches WHERE code='SDL'").get().id;
  const beforeDash = await (await fetch(base + "/api/dashboard", { headers: { Cookie: ownerCookie } })).json();
  assert.equal(beforeDash.partySummary.missingFromBookings, 2);

  // Owner sync-parties inserts missing consignor/consignee under real Shahdol branch & city
  const sync1 = await (
    await fetch(base + "/api/workbook/sync-parties", {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: "{}",
    })
  ).json();
  assert.equal(sync1.ok, true);
  assert.equal(sync1.inserted, 2);
  assert.equal(sync1.creditRatesInserted, 1);
  assert.equal(sync1.totalCreditRates, 1);
  const newShipper = db.prepare("SELECT * FROM parties WHERE UPPER(name)='NEW SHIPPER'").get();
  assert.equal(newShipper.branch_id, shahdolId);
  assert.equal(newShipper.city, "Shahdol");
  assert.equal(newShipper.phone, "9876543210");

  // Re-running sync-parties is strictly idempotent
  const sync2 = await (
    await fetch(base + "/api/workbook/sync-parties", {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: "{}",
    })
  ).json();
  assert.equal(sync2.inserted, 0);
  assert.equal(sync2.enriched, 0);
  assert.equal(sync2.cityUpdated, 0);
  assert.equal(sync2.reassigned, 0);
  assert.equal(sync2.creditRatesInserted, 0);

  // Bilty booking screen merges workbook_bookings and redacts CREDIT for staff
  const ownerOpsBookings = await (
    await fetch(base + "/api/bookings", { headers: { Cookie: ownerCookie } })
  ).json();
  assert.equal(ownerOpsBookings.total, 3);
  assert.equal(ownerOpsBookings.bookings.length, 3);
  assert.equal(ownerOpsBookings.bookings[0].source, "workbook");

  db.prepare(
    "INSERT INTO workbook_bookings(booking_id,bilty_no,booking_date,from_party,from_phone,from_address,to_party,to_phone,to_address,destination,nag,weight_kg,payment_type,amount_paise,delivery_status,source_station,raw_json) VALUES('sync-2','99902','2026-12-20','ACME TRADERS','','','NEW RECEIVER','','','SHAHDOL',1,2,'CREDIT',55000,'Pending','Jabalpur','{}')",
  ).run();
  const staffCreditBookings = await (
    await fetch(base + "/api/bookings?payment=CREDIT", { headers: { Cookie: staffCookie } })
  ).json();
  assert.equal(staffCreditBookings.total, 1);
  assert.equal(staffCreditBookings.bookings[0].credit_amount_hidden, true);
  assert.equal(staffCreditBookings.bookings[0].amount_paise, undefined);

  // Tracking screen lists and looks up workbook bilties
  const trackList = await (
    await fetch(base + "/api/tracking?mode=all", { headers: { Cookie: ownerCookie } })
  ).json();
  assert.equal(trackList.shipments.length, 4);

  const trackOne = await (
    await fetch(base + "/api/tracking/99901", { headers: { Cookie: ownerCookie } })
  ).json();
  assert.equal(trackOne.shipment.bilty_no, "99901");
  assert.equal(trackOne.shipment.consignor, "NEW SHIPPER");
  assert.ok(trackOne.events.length >= 1);

  // Reports -> Delivery performance includes delivered workbook bookings
  const delRep = await (
    await fetch(base + "/api/reports?type=deliveries&from=2026-12-01&to=2026-12-31", {
      headers: { Cookie: ownerCookie },
    })
  ).json();
  assert.ok(delRep.rows.length >= 1);
});

test("POST /api/workbook/sync-all resolves staff, attendance, shifts, salary, payroll, deposits, vehicles, and vendors idempotently", async (t) => {
  const db = openDb(":memory:");
  const bundle = structuredClone(SAMPLE_BUNDLE);
  bundle.sheetsMeta.push(
    { name: "Manager Staff List", index: 34, state: "visible", isRender: false, headers: ["Staff Name", "Location", "Position"], rowCount: 3 },
    { name: "Staff Basic Payment", index: 38, state: "visible", isRender: false, headers: ["Staff Name", "Location", "Position", "Basic Payment"], rowCount: 1 },
    { name: "Staff Monthly Payment", index: 39, state: "visible", isRender: false, headers: ["Payment ID", "Month", "Staff Name", "Location", "Position", "Basic Payment", "Working Days", "Present Days", "Leave Days", "Paid Days", "Per Day Payment", "Payment"], rowCount: 1 },
    { name: "Staff Payment Adjusted", index: 41, state: "visible", isRender: false, headers: ["Payment ID", "Month", "Staff Name", "Total Payment", "Advance Debit"], rowCount: 1 },
    { name: "Staff Cash Deposits", index: 28, state: "visible", isRender: false, headers: ["Deposit ID", "Hisaab Date", "Staff Email", "Total Cash", "Pay", "Pay Person", "Saved At", "Payment Date", "Pay Cash", "Pay UPI"], rowCount: 1 },
  );
  bundle.sheets["Manager Staff List"] = [
    { "Staff Name": "RICKY", Location: "JABALPUR", Position: "HELPER" },
    { "Staff Name": "MANOJ", Location: "SHAHDOL", Position: "DRIVER" },
    { "Staff Name": "AJAY VENDOR", Location: "JABALPUR", Position: "VENDER" },
  ];
  bundle.sheets["Staff Basic Payment"] = [
    { "Staff Name": "RICKY", Location: "JABALPUR", Position: "HELPER", "Basic Payment": "6000" },
  ];
  bundle.sheets["Staff Monthly Payment"] = [
    { "Payment ID": "2026-12|RICKY", Month: "2026-12-01", "Staff Name": "RICKY", Location: "JABALPUR", Position: "HELPER", "Basic Payment": "6000", "Working Days": "27", "Present Days": "20", "Leave Days": "2", "Paid Days": "22", Payment: "4888.89" },
  ];
  bundle.sheets["Staff Payment Adjusted"] = [
    { "Payment ID": "2026-12|RICKY", Month: "2026-12-01", "Staff Name": "RICKY", "Advance Debit": "500", "Total Payment": "4388.89" },
  ];
  bundle.sheets["Manager Staff Attendance"] = [
    { "Attendance ID": "ATT-1", Date: "2026-12-01", "Staff Name": "RICKY", "Attendance Status": "Present", Route: "", "Opening Time": "09:30 AM", "Closing Time": "", Remark: "On time" },
    { "Attendance ID": "ATT-2", Date: "2026-12-02", "Staff Name": "RICKY", "Attendance Status": "", Route: "", "Opening Time": "", "Closing Time": "", Remark: "" },
    { "Attendance ID": "ATT-3", Date: "2026-12-01", "Staff Name": "MANOJ", "Attendance Status": "Present", Route: "WDN Route", "Opening Time": "08:00 AM", "Closing Time": "07:15 PM", Remark: "" },
  ];
  bundle.sheets["Staff Cash Deposits"] = [
    { "Deposit ID": "DEP-1", "Hisaab Date": "2026-12-18", "Payment Date": "2026-12-18", "Staff Email": "ricky@example.invalid", "Total Cash": "1000", Pay: "1000", "Pay Cash": "600", "Pay UPI": "400", "Pay Person": "WASIM KHAN", "Saved At": "2026-12-18T18:00:00" },
  ];
  bundle.sheets["Vehicle GPS"] = [
    { "Vehicle No": "MP18AA1111", Route: "WDN Route", "Last Known Location": "Shahdol Hub", "Speed kmph": "42", "GPS Status": "Moving", "GPS Updated IST": "2026-12-20 10:00" },
  ];

  presetWorkbookOnce(db, bundle, { appliedBy: "test-seed" });
  const branchId = db.prepare("SELECT id FROM branches WHERE name='Shahdol'").get().id;
  const pwd = "StrongTestPassword!123";
  db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('OWN-SYNC','Owner',?,'ownsync@example.invalid','owner',?,1)").run(hashPassword(pwd), branchId);
  db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('STF-SYNC','Staff',?,'stfsync@example.invalid','staff',?,1)").run(hashPassword(pwd), branchId);

  const otpMap = new Map();
  const server = makeServer({
    db,
    secure: false,
    otpSecret: "b".repeat(48),
    deliverOtp: async (dest, code) => { otpMap.set(dest, code); return { accepted: true }; },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = "http://127.0.0.1:" + server.address().port;

  const signIn = async (id, dest) => {
    const l = await (await fetch(base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ employeeId: id, password: pwd }) })).json();
    const v = await fetch(base + "/api/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ challenge: l.challenge, code: otpMap.get(dest) }) });
    return v.headers.get("set-cookie").split(";")[0];
  };

  const ownerCookie = await signIn("OWN-SYNC", "ownsync@example.invalid");
  const staffCookie = await signIn("STF-SYNC", "stfsync@example.invalid");

  // Staff blocked from sync-all
  const denied = await fetch(base + "/api/workbook/sync-all", { method: "POST", headers: { "Content-Type": "application/json", Cookie: staffCookie }, body: "{}" });
  assert.equal(denied.status, 403);

  // Owner runs full sync
  const r1 = await (await fetch(base + "/api/workbook/sync-all", { method: "POST", headers: { "Content-Type": "application/json", Cookie: ownerCookie }, body: "{}" })).json();
  assert.equal(r1.ok, true);
  assert.equal(r1.employees.inserted, 2); // RICKY, MANOJ
  assert.equal(r1.vendors.inserted, 1); // AJAY VENDOR
  assert.equal(r1.attendance.inserted, 2); // ATT-1, ATT-3 (ATT-2 blank skipped)
  assert.equal(r1.attendance.unmarkedSkipped, 1);
  assert.equal(r1.attendance.shiftsInserted, 2);
  assert.equal(r1.payroll.salaryInserted, 1);
  assert.equal(r1.payroll.payrollInserted, 1);
  assert.ok(r1.vehicles.gpsInserted >= 1);

  // Second run is strictly idempotent
  const r2 = await (await fetch(base + "/api/workbook/sync-all", { method: "POST", headers: { "Content-Type": "application/json", Cookie: ownerCookie }, body: "{}" })).json();
  assert.equal(r2.employees.inserted, 0);
  assert.equal(r2.attendance.inserted, 0);
  assert.equal(r2.payroll.payrollInserted, 0);
  assert.equal(r2.vehicles.gpsInserted, 0);

  // Status reflects live counts
  const status = await (await fetch(base + "/api/workbook/status", { headers: { Cookie: ownerCookie } })).json();
  assert.equal(status.counts.coreEmployees, 4);
  assert.equal(status.counts.coreAttendance, 2);
  assert.equal(status.counts.corePayroll, 1);
  assert.equal(status.counts.coreVendors, 1);
  assert.ok(status.counts.coreWheelseyeVehicles >= 1);
});
