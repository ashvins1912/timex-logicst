import "pg"; // Include the pool driver in the Vercel function trace.
import {
  Worker,
  MessageChannel,
  receiveMessageOnPort,
} from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { sql } from "./sql.js";
import { databaseError } from "./db-errors.js";

// Preserve the synchronous business transaction boundary. The worker owns the
// pool, including checkout/release. A transaction never changes connections.
let worker;
export function postgres() {
  if (!process.env.DATABASE_URL) throw Error("DATABASE_URL is required");
  if (!worker) {
    worker = new Worker(new URL("./pool.js", import.meta.url), {
      execArgv: [],
    });
    const created=worker;
    const clear=()=>{if(worker===created)worker=undefined;};
    created.on("error",clear);
    created.on("exit",clear);
    created.unref();
  }
  const id = randomUUID();
  let active = false, broken=false;
  const ownedWorker=worker;
  function query(text, values = []) {
    // A timed-out or crashed worker may have rolled back an in-flight transaction.
    // Never let an adapter resume on a different connection after such a failure.
    if(broken||worker!==ownedWorker)throw databaseError("TIMEX_DB_WORKER");
    const { port1, port2 } = new MessageChannel();
    const ready = new Int32Array(new SharedArrayBuffer(4));
    try {
      ownedWorker.postMessage({ id, text, values, ready, port: port2 }, [port2]);
      if (Atomics.wait(ready, 0, 0, 20000) === "timed-out") {
        void ownedWorker.terminate();
        if(worker===ownedWorker)worker=undefined;
        active=false;broken=true;
        throw databaseError("TIMEX_DB_TIMEOUT");
      }
      const result = receiveMessageOnPort(port1)?.message;
      if(!result){broken=true;active=false;void ownedWorker.terminate();if(worker===ownedWorker)worker=undefined;throw databaseError("TIMEX_DB_WORKER");}
      if (result.error)throw databaseError(result.code,result.error);
      return result;
    } finally {
      port1.close();
    }
  }
  return {
    dialect: "postgres",
    get isTransaction() {
      return active;
    },
    exec(statement) {
      const command = statement === "BEGIN IMMEDIATE" ? "BEGIN" : statement;
      if (!["BEGIN", "ROLLBACK", "COMMIT"].includes(command))
        throw Error("Unexpected transaction command");
      if(command==="ROLLBACK"&&!active)return;
      try{query(command);active=command==="BEGIN";}
      catch(error){if(command==="COMMIT"||command==="ROLLBACK")active=false;throw error;}
    },
    prepare(statement) {
      const text = sql(statement);
      const rows = (values) =>
        query(text, values).rows.map((row) => {
          // Legacy API exposes generated numbers as numbers. Keep padded and mixed IDs exact.
          if (
            typeof row.bilty_no === "string" &&
            /^[1-9][0-9]{0,8}$/.test(row.bilty_no)
          )
            row.bilty_no = Number(row.bilty_no);
          for (const key in row) {
            if (typeof row[key] === "boolean") row[key] = Number(row[key]);
            if (row[key] instanceof Uint8Array)
              row[key] = Buffer.from(row[key]);
          }
          return row;
        });
      return {
        get: (...v) => rows(v)[0],
        all: (...v) => rows(v),
        run: (...v) => query(text, v),
      };
    },
    close() {
      if(active&&!broken){try{this.exec("ROLLBACK");}catch{active=false;}}
    },
  };
}
