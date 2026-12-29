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
