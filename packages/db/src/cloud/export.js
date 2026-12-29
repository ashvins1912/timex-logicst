import { databaseUrl } from "./transport.js";
import {SCHEMA_VERSION} from "../schema-version.js";
// Export a consistent snapshot to a NEW SQLite file on an administrator's machine.
import { linkSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {snapshot} from "./snapshot.js";
import pg from "pg";
const target = process.argv[2];
if (!target || !process.env.DATABASE_URL || process.env.VERCEL)
  throw Error("Run privately with DATABASE_URL and a new SQLite path");
const tmp = target + "." + randomUUID() + ".partial";
const remote = new pg.Client({ connectionString: databaseUrl(process.env.DATABASE_URL) });
await remote.connect();

try {
  await remote.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  if (
    (await remote.query("SELECT version FROM timex_meta")).rows[0]?.version !==
    SCHEMA_VERSION
  )
    throw Error("Unexpected database version");
  const {tables,total}=await snapshot(remote,tmp,SCHEMA_VERSION);
  await remote.query("COMMIT");
  linkSync(tmp, target);
  console.log(
    "Export verified:",
    tables,
    "tables,",
    total,
    "rows. Store this private file encrypted.",
  );
} finally {
  await remote.end();
  try {
    unlinkSync(tmp);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
