import { settings } from "./settings.js";
import { otpConfiguration } from "../messaging.js";
import { spawnSync } from "node:child_process";
const config = settings();
if (config.deployment === "vercel" && process.env.VERCEL === "1") {
  const env = process.env,
    origin = new URL(env.TIMEX_PUBLIC_ORIGIN);
  if (
    origin.protocol !== "https:" ||
    origin.origin !== env.TIMEX_PUBLIC_ORIGIN ||
    !env.DATABASE_URL ||
    !otpConfiguration(env) ||
    !(env.TIMEX_OTP_SECRET?.length >= 32) ||
    env.TIMEX_DEV_OTP === "1" ||
    (config.pdf === "function" && !(env.TIMEX_PDF_SECRET?.length >= 32))
  )
    throw Error("Check TimeX environment settings. See docs/vercel.md");
  // Explicitly opt in. Never migrate a production database from a preview build.
  if (env.VERCEL_ENV === "production" && env.TIMEX_INITIALIZE === "1") {
    const run = spawnSync(process.execPath, ["cloud/migrate.js"], {
      stdio: "inherit",
      env: {
        ...env,
        DATABASE_URL: env.DATABASE_URL_UNPOOLED || env.DATABASE_URL,
      },
    });
    if (run.status !== 0) throw Error("Database initialization failed");
  }
}
await import("../deploy/build-vercel.mjs");
