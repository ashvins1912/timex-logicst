import test from "node:test";
import assert from "node:assert/strict";
import { settings } from "../packages/db/src/cloud/settings.js";
import { sql } from "../packages/db/src/cloud/sql.js";
test("property overrides are bounded and do not expose environment secrets", () => {
  const values = settings({
    TIMEX_REFRESH_SECONDS: "60",
    TIMEX_REMEMBER_PREFERENCES: "false",
    DATABASE_URL: "secret",
  });
  assert.equal(values.refreshSeconds, 60);
  assert.equal(values.rememberPreferences, false);
  assert.ok(!JSON.stringify(values).includes("secret"));
  for (const env of [
    { TIMEX_REFRESH_SECONDS: "0" },
    { TIMEX_DEPLOYMENT: "local" },
    { TIMEX_PDF: "public" },
    { TIMEX_REMEMBER_PREFERENCES: "yes" },
  ])
    assert.throws(() => settings(env));
});
test("Postgres statements bind values and preserve literal question marks", () => {
  assert.equal(
    sql("SELECT '?' AS literal, ? AS one, ? AS two"),
    "SELECT '?' AS literal, $1 AS one, $2 AS two",
  );
  assert.match(
    sql(
      "SELECT l.voucher_id ledgerVoucherId FROM vendor_payment_ledger_posts l",
    ),
    /"ledgerVoucherId"/,
  );
  assert.match(
    sql("INSERT OR IGNORE INTO courier_sequences VALUES(?,0)"),
    /VALUES\(\$1,0\) ON CONFLICT DO NOTHING/,
  );
});

import { publicOrigin, missingSettings } from "../packages/db/src/cloud/environment.js";
test("Vercel builds tolerate missing settings and use only trusted environment origins", () => {
  assert.equal(publicOrigin({ VERCEL: "1" }), null);
  const env = {
    VERCEL: "1",
    VERCEL_ENV: "production",
    VERCEL_PROJECT_PRODUCTION_URL: "timex-logicst.vercel.app",
    VERCEL_URL: "preview.vercel.app",
  };
  assert.equal(publicOrigin(env), "https://timex-logicst.vercel.app");
  assert.equal(
    publicOrigin({ ...env, VERCEL_ENV: "preview" }),
    "https://preview.vercel.app",
  );
  assert.equal(
    publicOrigin({ ...env, TIMEX_PUBLIC_ORIGIN: "https://example.org/" }),
    "https://example.org",
  );
  for (const value of [
    "undefined",
    "http://example.org",
    "https://example.org/admin",
    "https://user:pass@example.org",
  ])
    assert.equal(publicOrigin({ ...env, TIMEX_PUBLIC_ORIGIN: value }), null);
  assert.ok(missingSettings(env).includes("DATABASE_URL"));
  assert.deepEqual(
    missingSettings({
      ...env,
      DATABASE_URL: "postgres://localhost/test",
      TIMEX_OTP_SECRET: "X".repeat(32),
      TIMEX_OTP_WEBHOOK: "https://example.org/otp",
      TIMEX_OTP_WEBHOOK_TOKEN: "synthetic",
    }),
    [],
  );
});
