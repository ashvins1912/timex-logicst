import { databaseUrl } from "./transport.js";
import { settings } from "./settings.js";
import { missingSettings } from "./environment.js";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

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
  const directUrl = env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;
  if(env.VERCEL_ENV === "production" && missing.length)throw Error("Production configuration incomplete. Release blocked.");
  if (env.VERCEL_ENV === "production") {
    databaseUrl(env.DATABASE_URL);
    databaseUrl(directUrl);
  }
  // Explicitly opt in. Never migrate a production database from a preview build.
  if (env.VERCEL_ENV === "production" && env.TIMEX_MIGRATE_SCHEMA === "1") {
    if (env.TIMEX_INITIALIZE === "1" || (env.TIMEX_DEPLOY_MODE || "retain") !== "retain" || env.TIMEX_SEED_WORKBOOK === "1")
      throw Error("Use a dedicated retain-only migration release");
    const {protectedRelease}=await import("./protected-release.mjs");
    await protectedRelease(directUrl,env.TIMEX_RELEASE_BACKUP_KEY);
  } else if (
    env.VERCEL_ENV === "production" &&
    env.TIMEX_INITIALIZE === "1" &&
    directUrl?.trim()
  ) {
    const { assertDeployModeSafe } = await import("./deploy-mode.js");
    const deploy = assertDeployModeSafe(env);
    console.log("TimeX deploy mode:", deploy.mode);
    const run = spawnSync(process.execPath, ["packages/db/src/cloud/migrate.js"], {
      stdio: "inherit",
      env: { ...env, DATABASE_URL: directUrl },
    });
    if (run.status !== 0) throw Error("Database initialization failed");
  }

  // Before publishing, reject incompatible production schema or missing database.
  // The read-only check never runs for preview/local builds.
  if(env.VERCEL_ENV === "production"){
    const {verifyProductionDatabase}=await import("./release-schema.js");
    const version=await verifyProductionDatabase(directUrl);
    console.log("Production database schema verified:",version);
  }

  // Explicitly opt in one-time workbook preset into PostgreSQL during production build.
  // Reads private build-only bundle at _build_seed/workbook-data.local.json.gz (never in Git).
  if (
    env.VERCEL_ENV === "production" &&
    env.TIMEX_SEED_WORKBOOK === "1" &&
    directUrl?.trim()
  ) {
    const seedPath = resolve(
      env.TIMEX_SEED_BUNDLE_PATH || "_build_seed/workbook-data.local.json.gz",
    );
    if (!existsSync(seedPath)) {
      throw Error("TIMEX_SEED_WORKBOOK=1 but seed bundle not found at " + seedPath);
    }
    const { loadBundleFile, presetWorkbookPostgresOnce, getPresetStatusPostgres } =
      await import("../seed/preset-pg.js");
    const bundle = loadBundleFile(seedPath);
    const first = await presetWorkbookPostgresOnce(bundle, {
      connectionString: directUrl,
      appliedBy: "vercel-build-seed",
    });
    console.log("=== TIMEX_SEED_RUN_1 ===");
    console.log(JSON.stringify(first));
    const second = await presetWorkbookPostgresOnce(bundle, {
      connectionString: directUrl,
      appliedBy: "vercel-build-seed-verify",
    });
    console.log("=== TIMEX_SEED_RUN_2_IDEMPOTENCY ===");
    console.log(JSON.stringify({ skipped: second.skipped, reason: second.reason }));
    const status = await getPresetStatusPostgres(directUrl);
    console.log("=== TIMEX_SEED_STATUS ===");
    console.log(JSON.stringify(status));
  }
}
await import("../../../../apps/web/build.mjs");
