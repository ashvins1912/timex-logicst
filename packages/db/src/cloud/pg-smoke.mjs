import { makeServer } from "../../../../apps/api/src/server.js";
import { postgres } from "./postgres.js";
import { hashPassword } from "../db.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
if (
  process.env.TIMEX_DISPOSABLE_DB !== "yes" ||
  process.env.VERCEL ||
  !["localhost", "127.0.0.1"].includes(
    new URL(process.env.DATABASE_URL).hostname,
  )
)
  throw Error("Requires disposable localhost PostgreSQL");
const db = postgres(),
  password = randomUUID();
db.prepare(
  "INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES('TX','Test',?,'owner@example.org','owner')",
).run(hashPassword(password));
let code,
  cookie = "";
const server = makeServer({
  db,
  secure: false,
  deliverOtp: async (_, otp) => {
    code = otp;
  },
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
async function request(path, body, status = 200, headers = {}) {
  const r = await fetch(
    "http://127.0.0.1:" + server.address().port + "/api/" + path,
    {
      headers: { cookie, "Content-Type": "application/json", ...headers },
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
    },
  );
  if (r.headers.has("set-cookie"))
    cookie = r.headers.get("set-cookie").split(";")[0];
  const value = r.status === 304 ? {} : await r.json();
  assert.equal(r.status, status, path + " " + JSON.stringify(value.error));
  return { ...value, tag: r.headers.get("etag") };
}
try {
  await request("me", null, 401);
  const { challenge } = await request("login", { employeeId: "TX", password });
  await request("verify", { challenge, code });
  await request("verify", { challenge, code }, 401);
  const { tag } = await request("me");
  await request("me", null, 304, { "If-None-Match": tag });
  await request("dashboard");
  const branch = {
    name: "Test",
    code: "TX",
    city: "Delhi",
    state: "Delhi",
    active: true,
  };
  await request("branches", branch);
  await request("branches", branch, 409);
  assert.notEqual((await request("me")).tag, tag);
  assert.equal((await request("dashboard")).branches.length, 1);
  const branchId = (await request("branches")).branches[0].id;
  const party = async (code) =>
    (
      await request("parties", {
        code,
        name: code,
        city: "Delhi",
        branchId,
        active: true,
      })
    ).record.id;
  const booking = {
    branchId,
    clientId: randomUUID(),
    capturedAt: new Date().toISOString(),
    consignorId: await party("FROM"),
    consigneeId: await party("TO"),
    destination: "Pune",
    goods: "Boxes",
    paymentMode: "PAID",
    paymentStatus: "CASH",
    nag: 2,
    weightKg: "3",
    rateMode: "NAG",
    rate: "150",
  };
  assert.equal((await request("bookings", booking)).replayed, false);
  assert.equal((await request("bookings", booking)).replayed, true);
  assert.equal((await request("dashboard")).totals.total, 1);
  assert.throws(
    () => db.prepare("UPDATE consignments SET amount_paise=1").run(),
    (e) => e.code === "P0001",
  );
  assert.throws(
    () => db.prepare("UPDATE booking_details SET payment_mode='CREDIT'").run(),
    (e) => e.code === "P0001",
  );
  assert.equal(
    db.prepare("SELECT amount_paise FROM consignments").get().amount_paise,
    30000,
  );
  for (const path of [
    "employees",
    "booking-context",
    "bookings",
    "parties",
    "vehicles",
    "manifest-context",
    "manifests",
    "reports/context",
    "security/sessions",
    "accounts/context",
    "hr/context",
    "staff-cash/context",
  ])
    await request(path);
  for (const type of "bookings status payments consignors consignees deliveries exceptions vehicles employees finance outstanding delivery-fuel salary".split(
    " ",
  ))
    await request("reports?type=" + type);
  await request("logout", {});
  await request("me", null, 401);
  console.log("PostgreSQL smoke OK");
} finally {
  server.close();
  db.close();
}
