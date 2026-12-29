import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, hashPassword } from "../packages/db/src/db.js";
import { SCHEMA_VERSION } from "../packages/db/src/schema-version.js";
import { makeServer } from "../apps/api/src/server.js";
import {
  resolveDeployMode,
  assertDeployModeSafe,
} from "../packages/db/src/cloud/deploy-mode.js";
import { haversineMeters } from "../apps/api/src/routes/wheelseye.js";
import { presetWorkbookOnce } from "../packages/db/src/seed/preset-once.js";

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

test("resolveDeployMode defaults to retain and guards fresh deployments", () => {
  assert.deepEqual(resolveDeployMode({}), {
    mode: "retain",
    freshAllowed: false,
    confirmed: false,
    requiresConfirmation: false,
  });
  assert.equal(assertDeployModeSafe({ TIMEX_DEPLOY_MODE: "retain" }).mode, "retain");
  assert.throws(() => assertDeployModeSafe({ TIMEX_DEPLOY_MODE: "fresh" }), /YES_INITIALIZE_FRESH/);
  assert.equal(
    assertDeployModeSafe({
      TIMEX_DEPLOY_MODE: "fresh",
      TIMEX_CONFIRM_FRESH_DEPLOY: "YES_INITIALIZE_FRESH",
    }).freshAllowed,
    true,
  );
  assert.throws(() => resolveDeployMode({ TIMEX_DEPLOY_MODE: "wipe" }), /Invalid TIMEX_DEPLOY_MODE/);
});

test("haversineMeters computes Shahdol hub distance accurately", () => {
  assert.equal(haversineMeters(23.2974, 81.3623, 23.2974, 81.3623), 0);
  const nearby = haversineMeters(23.2974, 81.3623, 23.2979, 81.3623);
  assert.ok(nearby > 40 && nearby < 70, `Expected ~55m, got ${nearby}`);
});

test("WheelsEye integration, webhook, workbook GPS import, SQL snapshots, dry-run migrations, and fresh reset", async (t) => {
  const prevApiToken = process.env.TIMEX_WHEELSEYE_API_TOKEN;
  const prevHookToken = process.env.TIMEX_WHEELSEYE_WEBHOOK_TOKEN;
  t.after(() => {
    if (prevApiToken === undefined) delete process.env.TIMEX_WHEELSEYE_API_TOKEN;
    else process.env.TIMEX_WHEELSEYE_API_TOKEN = prevApiToken;
    if (prevHookToken === undefined) delete process.env.TIMEX_WHEELSEYE_WEBHOOK_TOKEN;
    else process.env.TIMEX_WHEELSEYE_WEBHOOK_TOKEN = prevHookToken;
  });

  const db = openDb(":memory:");
  presetWorkbookOnce(db, {
    schema: "timex-workbook-extract-v1",
    sourceFile: "Synthetic.xlsx",
    sourceSha256: "deadbeef",
    extractedAt: "2026-12-29T00:00:00Z",
    sheetCount: 2,
    sheetsMeta: [
      { index: 1, name: "Vehicle GPS", state: "visible", isRender: false, headers: ["Vehicle No", "Route", "Last Known Location", "GPS Updated IST", "Speed kmph", "GPS Status", "Map Position", "Checked At IST"], rowCount: 1 },
      { index: 2, name: "WDN Shahdol Checkpoints", state: "visible", isRender: false, headers: ["Booking Date", "MP20 Arrival IST", "5604 Arrival IST", "Evidence"], rowCount: 1 },
    ],
    sheets: {
      "Vehicle GPS": [
        {
          "Vehicle No": "MP20XF8741",
          Route: "Jabalpur Route",
          "Last Known Location": "Shahdol Hub",
          "GPS Updated IST": "29 Dec 2026 08:00 AM IST",
          "Speed kmph": "0",
          "GPS Status": "Stopped (GPS Pro)",
          "Map Position": "23.2974,81.3623",
          "Checked At IST": "29 Dec 2026 08:05 AM IST",
        },
      ],
      "WDN Shahdol Checkpoints": [
        {
          "Booking Date": "2026-12-24",
          "MP20 Arrival IST": "24 Dec 2026 07:43 AM IST",
          "5604 Arrival IST": "24 Dec 2026 09:58 AM IST",
          Evidence: "100m geofence",
        },
      ],
    },
  });

  const branchId = db.prepare("SELECT id FROM branches LIMIT 1").get().id;
  const pwd = "StrongTestPassword!123";
  const hash = hashPassword(pwd);
  db.prepare(
    "INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('OWNER-1','Owner',?,'owner@example.invalid','owner',NULL,1)",
  ).run(hash);
  db.prepare(
    "INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('ADMIN-1','Admin',?,'admin@example.invalid','admin',?,1)",
  ).run(hash, branchId);
  db.prepare(
    "INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('STAFF-1','Staff',?,'staff@example.invalid','staff',?,1)",
  ).run(hash, branchId);

  const otpMap = new Map();
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      data: {
        list: [
          {
            vehicleNumber: "MP18ZJ5604",
            lat: 23.29745,
            lng: 81.36235,
            speed: 0,
            location: "TimeX Shahdol Yard",
            status: "Stopped",
            route: "Waidhan Route",
          },
        ],
      },
    }),
  });

  const server = makeServer({
    db,
    secure: false,
    wheelseyeFetch: mockFetch,
    deliverOtp: async (dest, code) => {
      const id = dest.startsWith("owner")
        ? "OWNER-1"
        : dest.startsWith("admin")
          ? "ADMIN-1"
          : "STAFF-1";
      otpMap.set(id, code);
      return { accepted: true };
    },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = "http://127.0.0.1:" + server.address().port;

  // Unauthenticated & Staff blocked
  assert.equal((await fetch(base + "/api/integrations/wheelseye/status")).status, 401);
  assert.equal((await fetch(base + "/api/migrations/status")).status, 401);

  const ownerCookie = await signIn(base, otpMap, "OWNER-1", pwd);
  const adminCookie = await signIn(base, otpMap, "ADMIN-1", pwd);
  const staffCookie = await signIn(base, otpMap, "STAFF-1", pwd);

  assert.equal(
    (await fetch(base + "/api/integrations/wheelseye/status", { headers: { Cookie: staffCookie } })).status,
    403,
  );
  assert.equal(
    (await fetch(base + "/api/migrations/status", { headers: { Cookie: staffCookie } })).status,
    403,
  );

  // Admin can configure WheelsEye and sync workbook GPS
  const cfgSave = await fetch(base + "/api/integrations/wheelseye/config", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie },
    body: JSON.stringify({
      enabled: true,
      apiBaseUrl: "https://api.wheelseye.com",
      authMode: "query",
      pollIntervalMinutes: 5,
      geofenceHubName: "TimeX SHAHDOL",
      geofenceLat: 23.2974,
      geofenceLng: 81.3623,
      geofenceRadiusM: 100,
      autoCheckpoint: true,
    }),
  });
  assert.equal(cfgSave.status, 200);

  // Reject insecure HTTP base URL
  const badUrl = await fetch(base + "/api/integrations/wheelseye/config", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie },
    body: JSON.stringify({ apiBaseUrl: "http://127.0.0.1:9999" }),
  });
  assert.equal(badUrl.status, 400);

  // Unconfigured live sync returns structured unconfigured status
  delete process.env.TIMEX_WHEELSEYE_API_TOKEN;
  const unconf = await (
    await fetch(base + "/api/integrations/wheelseye/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: "{}",
    })
  ).json();
  assert.equal(unconf.status, "unconfigured");

  // One-click workbook GPS sync
  const wbSync = await (
    await fetch(base + "/api/integrations/wheelseye/import-workbook", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: "{}",
    })
  ).json();
  assert.equal(wbSync.ok, true);
  assert.equal(wbSync.vehiclesUpdated, 1);
  assert.ok(wbSync.checkpointsAdded >= 2);

  // Live WheelsEye sync with configured token creates geofence checkpoint
  process.env.TIMEX_WHEELSEYE_API_TOKEN = "synthetic-wheelseye-token";
  const liveSync = await (
    await fetch(base + "/api/integrations/wheelseye/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: "{}",
    })
  ).json();
  assert.equal(liveSync.ok, true);
  assert.equal(liveSync.vehiclesUpdated, 1);
  assert.equal(liveSync.checkpointsAdded, 1);

  // Webhook enforces timing-safe token
  process.env.TIMEX_WHEELSEYE_WEBHOOK_TOKEN = "webhook-secret-token-1234";
  assert.equal(
    (
      await fetch(base + "/api/integrations/wheelseye/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-WheelsEye-Token": "wrong" },
        body: JSON.stringify({ vehicleNo: "MP20XF8741", speed: 12 }),
      })
    ).status,
    401,
  );
  const hookOk = await fetch(base + "/api/integrations/wheelseye/webhook", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-WheelsEye-Token": "webhook-secret-token-1234",
    },
    body: JSON.stringify({ vehicleNo: "MP20XF8741", speed: 42, location: "Highway" }),
  });
  assert.equal(hookOk.status, 200);

  // Migrations API: SQLite & PostgreSQL snapshot export
  const meta = await (await fetch(base + "/api/meta", { headers: { Cookie: ownerCookie } })).json();
  assert.equal(meta.schemaVersion, SCHEMA_VERSION);
  assert.equal(meta.deployMode, "retain");
  assert.equal(meta.wheelseyeEnabled, true);

  const pgDumpRes = await fetch(base + "/api/migrations/export.sql?scope=all&dialect=postgres", {
    headers: { Cookie: ownerCookie },
  });
  assert.equal(pgDumpRes.status, 200);
  assert.match(pgDumpRes.headers.get("content-type"), /application\/sql/);
  assert.match(pgDumpRes.headers.get("x-content-sha256"), /^[a-f0-9]{64}$/);
  const pgSql = await pgDumpRes.text();
  assert.match(pgSql, /ON CONFLICT DO NOTHING;/);

  // Admin blocked from full SQL export, SQL execute, and fresh reset
  assert.equal(
    (await fetch(base + "/api/migrations/export.sql?scope=all", { headers: { Cookie: adminCookie } })).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + "/api/migrations/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({ name: "Test", sql: "SELECT 1;", dryRun: true }),
      })
    ).status,
    403,
  );

  // Owner dry-run SQL migration validates and rolls back
  const dryRes = await (
    await fetch(base + "/api/migrations/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({
        name: "Dry run route",
        sql: "INSERT INTO workbook_routes(destination, canonical_destination, route) VALUES('TESTDEST','TESTDEST','TEST');",
        dryRun: true,
      }),
    })
  ).json();
  assert.equal(dryRes.status, "dry_run");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM workbook_routes WHERE destination='TESTDEST'").get().n, 0);

  // Owner applied SQL migration commits
  const applyRes = await (
    await fetch(base + "/api/migrations/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({
        name: "Add route",
        sql: "INSERT INTO workbook_routes(destination, canonical_destination, route) VALUES('TESTDEST','TESTDEST','TEST');",
        dryRun: false,
      }),
    })
  ).json();
  assert.equal(applyRes.status, "applied");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM workbook_routes WHERE destination='TESTDEST'").get().n, 1);

  // Dangerous SQL directive rejected
  assert.equal(
    (
      await fetch(base + "/api/migrations/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie },
        body: JSON.stringify({ name: "Bad", sql: "ATTACH DATABASE '/tmp/x' AS x;", dryRun: true }),
      })
    ).status,
    400,
  );

  // Fresh reset requires confirmation and preserves Owner login
  assert.equal(
    (
      await fetch(base + "/api/migrations/fresh-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie },
        body: JSON.stringify({ confirm: "NO" }),
      })
    ).status,
    400,
  );
  const reset = await (
    await fetch(base + "/api/migrations/fresh-reset", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({ confirm: "RESET_FRESH_DEPLOY" }),
    })
  ).json();
  assert.equal(reset.ok, true);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM workbook_rows").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees WHERE role='owner'").get().n, 1);
});

test("Admin UI one-time seed API handles gzipped JSON upload, idempotency lock, RBAC, invalid input, and audit log", async (t) => {
  const { gzipSync } = await import("node:zlib");
  const db = openDb(":memory:");
  const branchId = db
    .prepare("INSERT INTO branches(code,name) VALUES('HUB','Hub') RETURNING id")
    .get().id;
  const pwd = "StrongTestPassword!123";
  const hash = hashPassword(pwd);
  db.prepare(
    "INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('ADMIN-1','Admin',?,'admin@example.invalid','admin',?,1)",
  ).run(hash, branchId);
  db.prepare(
    "INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('STAFF-1','Staff',?,'staff@example.invalid','staff',?,1)",
  ).run(hash, branchId);

  const otpMap = new Map();
  const server = makeServer({
    db,
    secure: false,
    deliverOtp: async (dest, code) => {
      otpMap.set(dest.startsWith("admin") ? "ADMIN-1" : "STAFF-1", code);
      return { accepted: true };
    },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = "http://127.0.0.1:" + server.address().port;

  const adminCookie = await signIn(base, otpMap, "ADMIN-1", pwd);
  const staffCookie = await signIn(base, otpMap, "STAFF-1", pwd);

  // Staff blocked from seed status and action
  assert.equal(
    (await fetch(base + "/api/migrations/seed/status", { headers: { Cookie: staffCookie } })).status,
    403,
  );
  assert.equal(
    (
      await fetch(base + "/api/migrations/seed", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: staffCookie },
        body: "{}",
      })
    ).status,
    403,
  );

  // Initially not seeded
  const s0 = await (
    await fetch(base + "/api/migrations/seed/status", { headers: { Cookie: adminCookie } })
  ).json();
  assert.equal(s0.preset, false);

  // Reject invalid upload
  const bad = await fetch(base + "/api/migrations/seed", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: adminCookie },
    body: JSON.stringify({ filename: "bad.txt", contentBase64: Buffer.from("nope").toString("base64") }),
  });
  assert.equal(bad.status, 400);

  // Admin seeds via gzipped JSON upload
  const bundle = {
    schema: "timex-workbook-extract-v1",
    sourceFile: "AdminUpload.json",
    sourceSha256: "0123456789abcdef",
    extractedAt: "2026-12-29T00:00:00Z",
    sheetCount: 1,
    sheetsMeta: [
      { index: 1, name: "Route Mapping", state: "visible", isRender: false, headers: ["Destination", "Route"], rowCount: 1 },
    ],
    sheets: {
      "Route Mapping": [
        { Destination: "WAIDHAN", "Canonical Destination": "WAIDHAN", Route: "WAIDHAN ROUTE" },
      ],
    },
  };
  const gz = gzipSync(Buffer.from(JSON.stringify(bundle))).toString("base64");
  const r1 = await (
    await fetch(base + "/api/migrations/seed", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({ filename: "AdminUpload.json.gz", contentBase64: gz, gzipped: true }),
    })
  ).json();
  assert.equal(r1.skipped, false);
  assert.equal(r1.preset, true);
  assert.equal(r1.summary.routes, 1);

  // Second click skips safely (idempotent)
  const r2 = await (
    await fetch(base + "/api/migrations/seed", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({ filename: "AdminUpload.json.gz", contentBase64: gz, gzipped: true }),
    })
  ).json();
  assert.equal(r2.skipped, true);
  assert.equal(r2.reason, "already_preset");

  // Recorded in sql_migrations_log
  const log = db.prepare("SELECT status, actor_id FROM sql_migrations_log ORDER BY id DESC LIMIT 1").get();
  assert.equal(log.status, "applied");
  assert.equal(log.actor_id, "ADMIN-1");
});

test("WheelsEye UI credentials are encrypted at rest, masked in status, usable for live sync/webhook, and toggleable", async (t) => {
  const prevApi = process.env.TIMEX_WHEELSEYE_API_TOKEN;
  const prevHook = process.env.TIMEX_WHEELSEYE_WEBHOOK_TOKEN;
  delete process.env.TIMEX_WHEELSEYE_API_TOKEN;
  delete process.env.TIMEX_WHEELSEYE_WEBHOOK_TOKEN;
  t.after(() => {
    if (prevApi !== undefined) process.env.TIMEX_WHEELSEYE_API_TOKEN = prevApi;
    if (prevHook !== undefined) process.env.TIMEX_WHEELSEYE_WEBHOOK_TOKEN = prevHook;
  });

  const db = openDb(":memory:");
  const branchId = db.prepare("INSERT INTO branches(code,name) VALUES('SDL','Shahdol') RETURNING id").get().id;
  const pwd = "StrongTestPassword!123";
  db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('ADMIN-U','Admin',?,'adminu@example.invalid','admin',?,1)").run(hashPassword(pwd), branchId);

  let seenUrl = "";
  const otpMap = new Map();
  const server = makeServer({
    db,
    secure: false,
    otpSecret: "a".repeat(48),
    publicOrigin: "https://timex-logicst.vercel.app",
    wheelseyeFetch: async (u) => {
      seenUrl = u;
      return { ok: true, status: 200, json: async () => ({ data: { list: [] } }) };
    },
    deliverOtp: async (_, code) => { otpMap.set("ADMIN-U", code); return { accepted: true }; },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = "http://127.0.0.1:" + server.address().port;
  const cookie = await signIn(base, otpMap, "ADMIN-U", pwd);

  // Toggle enabled via UI button endpoint
  const tog = await (await fetch(base + "/api/integrations/wheelseye/toggle", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ enabled: true }),
  })).json();
  assert.equal(tog.enabled, true);

  // Save API token & generate webhook secret via UI endpoint
  const saved = await (await fetch(base + "/api/integrations/wheelseye/credentials", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ apiToken: "ui-wheelseye-secret-9876", generateWebhookToken: true }),
  })).json();
  assert.equal(saved.ok, true);
  assert.match(saved.generatedWebhookToken, /^[a-f0-9]{48}$/);
  assert.equal(saved.config.tokenConfigured, true);
  assert.equal(saved.config.tokenSource, "ui");
  assert.equal(saved.config.tokenMasked, "••••9876");
  assert.equal(saved.config.webhookConfigured, true);
  assert.equal(saved.config.webhookSource, "ui");
  assert.equal(saved.config.webhookUrl, "https://timex-logicst.vercel.app/api/integrations/wheelseye/webhook");
  assert.equal(saved.config.api_token_enc, undefined);

  // Confirm DB stores ciphertext, never plaintext
  const row = db.prepare("SELECT api_token_enc, webhook_token_enc FROM wheelseye_config WHERE id=1").get();
  assert.ok(row.api_token_enc.startsWith("enc:v1:"));
  assert.ok(!row.api_token_enc.includes("ui-wheelseye-secret-9876"));
  assert.ok(row.webhook_token_enc.startsWith("enc:v1:"));

  // Live sync uses decrypted UI token
  const syncRes = await (await fetch(base + "/api/integrations/wheelseye/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: "{}",
  })).json();
  assert.equal(syncRes.ok, true);
  assert.ok(seenUrl.includes("accessToken=ui-wheelseye-secret-9876"));

  // Incoming webhook accepts generated UI secret
  const whOk = await fetch(base + "/api/integrations/wheelseye/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-WheelsEye-Token": saved.generatedWebhookToken },
    body: JSON.stringify({ vehicleNo: "MP20XF8741", speed: 15 }),
  });
  assert.equal(whOk.status, 200);

  // Clear API token
  const cleared = await (await fetch(base + "/api/integrations/wheelseye/credentials", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ clearApiToken: true }),
  })).json();
  assert.equal(cleared.config.tokenConfigured, false);
  assert.equal(cleared.config.tokenSource, "none");
});

test("WheelsEye config blocks private/metadata SSRF URLs and sync enforces redirect: error", async (t) => {
  const db = openDb(":memory:");
  const branchId = db.prepare("INSERT INTO branches(code,name) VALUES('SDL','Shahdol') RETURNING id").get().id;
  const pwd = "StrongTestPassword!123";
  db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id,active) VALUES('OWN-SSRF','Owner',?,'ownssrf@example.invalid','owner',?,1)").run(hashPassword(pwd), branchId);
  const otpSecret = "test-otp-secret-32-chars-minimum-length";
  const otpMap = new Map();
  let seenFetchOpts = null;

  const srv = makeServer({
    db,
    secure: false,
    otpSecret,
    publicOrigin: "https://timex-logicst.vercel.app",
    wheelseyeFetch: async (_url, opts) => {
      seenFetchOpts = opts;
      return { ok: true, status: 200, json: async () => ({ data: { list: [] } }) };
    },
    deliverOtp: async (_, code) => { otpMap.set("OWN-SSRF", code); return { accepted: true }; },
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => srv.close(r)));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const cookie = await signIn(base, otpMap, "OWN-SSRF", pwd);

  const ssrfTargets = [
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.1/api",
    "https://172.16.0.5/api",
    "https://192.168.1.10/api",
    "https://[::ffff:127.0.0.1]/api",
    "https://[fe80::1]/api",
    "https://metadata.google.internal/computeMetadata/v1",
  ];
  for (const apiBaseUrl of ssrfTargets) {
    const res = await fetch(base + "/api/integrations/wheelseye/config", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ apiBaseUrl }),
    });
    assert.equal(res.status, 400, `Expected 400 for SSRF URL: ${apiBaseUrl}`);
  }

  // Save valid HTTPS URL + token and verify redirect: "error" is passed to fetchFn
  await fetch(base + "/api/integrations/wheelseye/config", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ enabled: true, apiBaseUrl: "https://api.wheelseye.com" }),
  });
  await fetch(base + "/api/integrations/wheelseye/credentials", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ apiToken: "valid-token-123456" }),
  });
  const syncRes = await fetch(base + "/api/integrations/wheelseye/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: "{}",
  });
  assert.equal(syncRes.status, 200);
  assert.equal(seenFetchOpts?.redirect, "error");
});


