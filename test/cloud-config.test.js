import test from "node:test";
import assert from "node:assert/strict";
import { settings } from "../cloud/settings.js";
import { sql } from "../cloud/sql.js";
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
