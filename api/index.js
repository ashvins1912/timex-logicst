import { makeServer } from "../server.js";
import { postgres } from "../cloud/postgres.js";
import { publicOrigin, missingSettings } from "../cloud/environment.js";
import { settings } from "../cloud/settings.js";
import { isSetupRoute, handleOwnerSetup } from "../cloud/owner-setup.js";
export default async function handler(req, res) {
  const origin = publicOrigin();
  const secret = process.env.TIMEX_OTP_SECRET;
  if (settings().deployment !== "vercel" || missingSettings().length) {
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
  const url = new URL(req.url, "https://localhost");
  if (["/api", "/api/", "/api/index"].includes(url.pathname)) {
    const path = url.searchParams.get("__route") || "";
    url.searchParams.delete("__route");
    url.pathname = path === "healthz" ? "/healthz" : "/api/" + path;
    req.url = url.pathname + url.search;
  }
  const db = postgres();
  try {
    const setupPath = {"/owner-setup":"/api/owner-setup-page","/owner-setup.js":"/api/owner-setup-script"}[url.pathname] || url.pathname;
    if (isSetupRoute(setupPath)) {
      await handleOwnerSetup(req, res, db, origin, setupPath);
      return;
    }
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

