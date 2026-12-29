import { databaseUrl } from "./transport.js";
import {SCHEMA_VERSION} from "../schema-version.js";
// Export a consistent snapshot to a NEW SQLite file on an administrator's machine.
import { openSync, closeSync, linkSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { openDb } from "../db.js";
import pg from "pg";
const target = process.argv[2];
if (!target || !process.env.DATABASE_URL || process.env.VERCEL)
  throw Error("Run privately with DATABASE_URL and a new SQLite path");
const tmp = target + "." + randomUUID() + ".partial";
const remote = new pg.Client({ connectionString: databaseUrl(process.env.DATABASE_URL) });
await remote.connect();
let db;
try {
  await remote.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  if (
    (await remote.query("SELECT version FROM timex_meta")).rows[0]?.version !==
    SCHEMA_VERSION
  )
    throw Error("Unexpected database version");
  closeSync(openSync(tmp, "wx", 0o600));
  db = openDb(tmp);
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=OFF; BEGIN");
  const lockTrigger=db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='prevent_closed_period_post'").get().sql;
  db.exec("DROP TRIGGER prevent_closed_period_post");
  const names = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    )
    .all();
  const actual = await remote.query(
    "SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND tablename <> 'timex_meta'",
  );
  if (
    actual.rows.length !== names.length ||
    actual.rows.some((r) => !names.some((n) => n.name === r.tablename))
  )
    throw Error("Schema mismatch");
  let total = 0;
  for (const { name } of names) {
    const table = '"' + name + '"';
    db.exec("DELETE FROM " + table);
    if (["sessions", "challenges", "rate_limits"].includes(name)) continue;
    const cols = db.prepare("PRAGMA table_info(" + table + ")").all();
    const fields = cols.map((c) => '"' + c.name + '"').join(",");
    const insert = db.prepare(
      "INSERT INTO " +
        table +
        " (" +
        fields +
        ") VALUES (" +
        cols.map(() => "?").join(",") +
        ")",
    );
    await remote.query(
      "DECLARE records NO SCROLL CURSOR FOR SELECT " +
        fields +
        " FROM " +
        table,
    );
    let count = 0;
    for (;;) {
      const { rows } = await remote.query("FETCH FORWARD 16 FROM records");
      if (!rows.length) break;
      for (const row of rows) {
        insert.run(
          ...cols.map((c) =>
            row[c.name] != null && c.type === "INTEGER"
              ? BigInt(row[c.name])
              : row[c.name],
          ),
        );
        count++;
      }
    }
    await remote.query("CLOSE records");
    if (db.prepare("SELECT COUNT(*) n FROM " + table).get().n !== count)
      throw Error("Row count mismatch");
    total += count;
  }
  db.exec(lockTrigger);
  if (
    db.prepare("PRAGMA foreign_key_check").get() ||
    db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok"
  )
    throw Error("Integrity failure");
  db.exec("COMMIT");
  db.close();
  db = null;
  await remote.query("COMMIT");
  linkSync(tmp, target);
  console.log(
    "Export verified:",
    names.length,
    "tables,",
    total,
    "rows. Store this private file encrypted.",
  );
} finally {
  db?.close();
  await remote.end();
  try {
    unlinkSync(tmp);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
