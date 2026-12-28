import { makeServer } from "../server.js";
import { postgres } from "../cloud/postgres.js";
import { otpConfiguration } from "../messaging.js";
import { settings } from "../cloud/settings.js";
export default async function handler(req, res) {
  const origin = process.env.TIMEX_PUBLIC_ORIGIN;
  const secret = process.env.TIMEX_OTP_SECRET;
  if (
    settings().deployment !== "vercel" ||
    !origin ||
    !origin.startsWith("https://") ||
    new URL(origin).origin !== origin ||
    !secret ||
    secret.length < 32 ||
    !process.env.DATABASE_URL ||
    !otpConfiguration(process.env) ||
    process.env.TIMEX_DEV_OTP === "1"
  ) {
    res.writeHead(503, { "Cache-Control": "no-store" });
    res.end("Configuration incomplete");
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
