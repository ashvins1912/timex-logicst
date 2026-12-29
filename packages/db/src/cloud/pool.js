import { databaseUrl } from "./transport.js";
import { parentPort } from "node:worker_threads";
import pg from "pg";
for (const type of [20, 1700])
  pg.types.setTypeParser(type, (value) => {
    const n = Number(value);
    if (!Number.isSafeInteger(n)) throw Error("Unsafe numeric result");
    return n;
  });
const poolSize=Number(process.env.TIMEX_PG_POOL_MAX??3);
if(!Number.isInteger(poolSize)||poolSize<1||poolSize>10)throw Error("Invalid TIMEX_PG_POOL_MAX");
const pool = new pg.Pool({
  connectionString: databaseUrl(process.env.DATABASE_URL),
  max: poolSize,
  connectionTimeoutMillis: 6000,
  idleTimeoutMillis: 10000,
  statement_timeout: 12000,
  lock_timeout: 4000,
  idle_in_transaction_session_timeout: 15000,
});
pool.on("error", () => console.error("Idle database connection lost"));
const transactions = new Map();
let identities;
parentPort.on("message", async ({ port, id, text, values, ready }) => {
  let client = transactions.get(id);
  try {
    if (!client) client = await pool.connect();
    if (!identities)
      identities = new Set(
        (
          await client.query(
            "SELECT table_name FROM information_schema.columns WHERE table_schema=current_schema() AND column_name='id' AND is_identity='YES'",
          )
        ).rows.map((r) => r.table_name),
      );
    if (text === "BEGIN") {
      await client.query("BEGIN");
      // Do not retain a failed/aborted transaction or return it to the pool.
      // Preserve sequential allocation of booking numbers and financial postings.
      try {await client.query("SELECT pg_advisory_xact_lock(782134)");}
      catch(error){try{await client.query("ROLLBACK");}catch{client.release(true);client=null;}throw error;}
      transactions.set(id, client);
      port.postMessage({});
    } else {
      const table = /^\s*INSERT INTO (\w+)/i.exec(text)?.[1];
      if (identities.has(table) && !/\bRETURNING\b/i.test(text)) text += " RETURNING id";
      const result = await client.query(text, values);
      port.postMessage({
        rows: result.rows,
        changes: result.rowCount,
        lastInsertRowid: result.rows[0]?.id,
      });
    }
  } catch (e) {
    if (process.env.TIMEX_SQL_DEBUG === "1" && !process.env.VERCEL)
      console.error(e.message, text);
    if(client&&["COMMIT","ROLLBACK"].includes(text)){transactions.delete(id);client.release(true);client=null;}
    port.postMessage({
      error:
        e.code === "P0001" && e.message.startsWith("Recorded ")
          ? e.message
          : e.code === "23505"
            ? "UNIQUE constraint failed"
            : "Database operation failed",
      code: e.code,
    });
  } finally {
    if (["COMMIT", "ROLLBACK"].includes(text)) transactions.delete(id);
    if (client && !transactions.has(id)) client.release();
    port.close();
    Atomics.store(ready, 0, 1);
    Atomics.notify(ready, 0);
  }
});
