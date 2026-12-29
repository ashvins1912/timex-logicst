import { settings } from "./settings.js";
import { missingSettings } from "./environment.js";
import { spawnSync } from "node:child_process";
const config = settings();
if (config.deployment === "vercel" && process.env.VERCEL === "1") {
  const env = process.env;
  const missing = missingSettings(env);
  if (missing.length) {
    console.warn(
      "TimeX setup required. API will return 503 until configured: " +
        missing.join(", "),
    );
  }
  if (config.pdf === "function" && !(env.TIMEX_PDF_SECRET?.length >= 32)) {
    console.warn(
      "PDF rendering unavailable. Set TIMEX_PDF_SECRET (32+ characters) or TIMEX_PDF=disabled.",
    );
  }
  // Explicitly opt in. Never migrate a production database from a preview build.
  if (
    env.VERCEL_ENV === "production" &&
    (env.TIMEX_INITIALIZE === "1" || env.TIMEX_MIGRATE_SCHEMA === "1") &&
    env.DATABASE_URL?.trim()
  ) {
    const { assertDeployModeSafe } = await import("./deploy-mode.js");
    const deploy = assertDeployModeSafe(env);
    console.log("TimeX deploy mode:", deploy.mode);
    const run = spawnSync(process.execPath, ["packages/db/src/cloud/migrate.js"], {
      stdio: "inherit",
      env: {
        ...env,
        DATABASE_URL: env.DATABASE_URL_UNPOOLED || env.DATABASE_URL,
      },
    });
    if (run.status !== 0) throw Error("Database initialization failed");
  }
}
await import("../../../../apps/web/build.mjs");
