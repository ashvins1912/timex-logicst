import { databaseUrl } from "./transport.js";
import pg from "pg";
if (!process.env.DATABASE_URL) throw Error("Set DATABASE_URL");
const client = new pg.Client({ connectionString: databaseUrl(process.env.DATABASE_URL) });
await client.connect();
try {
  const {
    rows: [row],
  } = await client.query(
    "SELECT pg_database_size(current_database()) AS bytes",
  );
  console.log(
    "Database size (decimal MB):",
    (Number(row.bytes) / 1e6).toFixed(1),
  );
  console.log(
    "Check provider dashboard for billed storage, compute hours and egress.",
  );
} finally {
  await client.end();
}
