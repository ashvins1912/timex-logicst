import {openSync,closeSync} from 'node:fs';
import {openDb} from '../db.js';

// Caller holds a repeatable-read snapshot. Version 32 lacks only the
// mutation receipt table, which stays empty in the portable v33 file.
export async function snapshot(remote,tmp,version) {
 let db;
 try {
  closeSync(openSync(tmp, "wx", 0o600));
  db = openDb(tmp);
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=OFF; BEGIN");
  const lockTrigger=db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='prevent_closed_period_post'").get().sql;
  db.exec("DROP TRIGGER prevent_closed_period_post");
  const names = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    )
    .all().filter(t=>!(version===32 && t.name==="api_mutations"));
  const actual = await remote.query(
    "SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND tablename <> 'timex_meta'",
  );
  if (
    actual.rows.length !== names.length ||
    actual.rows.some((r) => !names.some((n) => n.name === r.tablename))
  )
  {
    // Only source-controlled names may be logged. Unknown tables are counted.
    const missing=names.filter(n=>!actual.rows.some(r=>r.tablename===n.name));
    console.warn('Snapshot schema mismatch', {expected:names.length,actual:actual.rows.length,missing:missing.map(n=>n.name)});
    throw Error("Schema mismatch");
  }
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
  return {tables:names.length,total};
 } finally { db?.close(); }
}
