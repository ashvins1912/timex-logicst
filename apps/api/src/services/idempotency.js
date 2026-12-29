import { createHmac } from "node:crypto";
const fail = (status, message) => Object.assign(Error(message), { status });
const canonical = (x) => Array.isArray(x) ? x.map(canonical) :
  x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])])) : x;
export function mutationKey(req, required = false) {
  const key = req.headers["idempotency-key"];
  if (key === undefined && required) throw fail(400, "Idempotency-Key is required.");
  if (key === undefined) return null; // Existing offline/domain-specific clients remain compatible.
  if (typeof key !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key))
    throw fail(400, "Invalid Idempotency-Key.");
  return key.toLowerCase();
}
// Keep route-local transactions inside the outer, durable request transaction.
// The route helpers are synchronous; a caught nested rollback still aborts the whole write.
function nested(db) {
  let depth = 0, rolledBack = false;
  const wrapped = new Proxy(db, {
    get(target, prop) {
      if (prop === "exec") return command => {
        if (command === "BEGIN" || command === "BEGIN IMMEDIATE") { depth++; return; }
        if (command === "COMMIT" && depth > 0) { depth--; return; }
        if (command === "ROLLBACK" && depth > 0) { depth--; rolledBack = true; return; }
        throw Error("Unsupported nested transaction command");
      };
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  return { wrapped, check() { if (depth || rolledBack) throw Error("Incomplete nested transaction"); } };
}
export function idempotentMutation(db, actor, route, body, key, secret, execute) {
  if (!key) return execute(db);
  const scope = actor.location_restricted ? db.prepare("SELECT * FROM employee_allowed_locations WHERE employee_id=? ORDER BY location_name").all(actor.id) : [];
  const fingerprint = createHmac("sha256", secret).update(JSON.stringify(canonical([route, actor, scope, body]))).digest("hex");
  db.exec("BEGIN IMMEDIATE");
  try {
    const old = db.prepare("SELECT route, fingerprint, response_json FROM api_mutations WHERE actor_id=? AND request_key=?").get(actor.id, key);
    if (old) {
      if (old.route !== route || old.fingerprint !== fingerprint) throw fail(409, "Idempotency key was already used with a different request or access scope.");
      db.exec("COMMIT");
      return JSON.parse(old.response_json);
    }
    const tx = nested(db);
    const result = execute(tx.wrapped);
    if (result && typeof result.then === "function") throw Error("Async operation requires its own durable outbox");
    tx.check();
    if (result === undefined) { db.exec("ROLLBACK"); return undefined; }
    const encoded = JSON.stringify(result);
    // Store the result atomically with the business mutation, never the raw request payload.
    db.prepare("INSERT INTO api_mutations(actor_id,request_key,route,fingerprint,response_json,created_at) VALUES(?,?,?,?,?,?)")
      .run(actor.id, key, route, fingerprint, encoded, new Date().toISOString());
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
