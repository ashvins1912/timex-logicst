import { makeServer } from "../apps/api/src/server.js";
import { postgres } from "../packages/db/src/cloud/postgres.js";
import { publicOrigin, missingSettings } from "../packages/db/src/cloud/environment.js";
import { settings } from "../packages/db/src/cloud/settings.js";
import { databaseUrl } from "../packages/db/src/cloud/transport.js";
function validTransport() {
  try { databaseUrl(process.env.DATABASE_URL); return true; }
  catch { return false; }
}
export default async function handler(req, res) {
  const url = new URL(req.url, "https://localhost");
  if (["/api", "/api/", "/api/index"].includes(url.pathname)) {
    const path = url.searchParams.get("__route") || "";
    url.searchParams.delete("__route");
    url.pathname = path === "healthz" ? "/healthz" : "/api/" + path;
    req.url = url.pathname + url.search;
  }
  // Initial owner registration was a one-time bootstrap. Old bookmarks and
  // API routes are permanently closed, even with stale environment settings.
  if (/^\/(?:api\/)?owner-setup(?:\.js|-page|-script|\/.*)?\/?$/i.test(url.pathname)) {
    res.writeHead(404, {
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store",
    });
    res.end(JSON.stringify({ error: "Not found." }));
    return;
  }
  const origin = publicOrigin();
  const secret = process.env.TIMEX_OTP_SECRET;
  if (settings().deployment !== "vercel" || missingSettings().length || !validTransport()) {
    res.writeHead(503, {
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store",
    });
    res.end(
      JSON.stringify({
        code: "SETUP_REQUIRED",
        error: "TimeX setup is incomplete. Contact the administrator.",
      }),
    );
    return;
  }
  const db = postgres();
  try {
    const server = makeServer({
      db,
      secure: true,
      publicOrigin: origin,
      otpSecret: secret,
    });
    await server.listeners("request")[0](req, res);
  } finally {
    db.close();
  }
}

