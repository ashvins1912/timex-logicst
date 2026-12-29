#!/usr/bin/env node
/**
 * TimeX Workbook Preset CLI (one-time idempotent seed)
 *
 * Usage:
 *   npm run db:seed -- /path/to/TimeX_To-Pay_Booking_Test.xlsx            # SQLite
 *   npm run db:seed -- /path/to/TimeX_To-Pay_Booking_Test.xlsx --postgres # PostgreSQL
 *   npm run db:seed:status [--postgres]
 */
import { openDb } from "../../../../packages/db/src/db.js";
import {
  DEFAULT_PRESET_KEY,
  getPresetStatus,
  loadWorkbookBundle,
  presetWorkbookOnce,
} from "../../../../packages/db/src/seed/preset-once.js";
import {
  loadBundleFile,
  getPresetStatusPostgres,
  presetWorkbookPostgresOnce,
} from "../../../../packages/db/src/seed/preset-pg.js";

const args = process.argv.slice(2);
const usePostgres = args.includes("--postgres");
const statusOnly = args.includes("--status");
const fileArg = args.find((a) => !a.startsWith("--"));
const keyArg = args.find((a) => a.startsWith("--key="));
const presetKey = keyArg ? keyArg.slice(6).trim() : DEFAULT_PRESET_KEY;

function loadAny(path) {
  if (/\.gz$/i.test(path)) return loadBundleFile(path);
  return loadWorkbookBundle(path);
}

if (usePostgres) {
  if (statusOnly) {
    console.log(JSON.stringify(await getPresetStatusPostgres(undefined, presetKey), null, 2));
  } else if (!fileArg) {
    console.error("Usage: npm run db:seed -- <path-to-xlsx-or-json(.gz)> --postgres [--key=custom-key]");
    process.exitCode = 2;
  } else {
    const existing = await getPresetStatusPostgres(undefined, presetKey);
    if (existing.preset) {
      console.log(
        JSON.stringify(
          {
            skipped: true,
            reason: "already_preset",
            message: "Preset already applied once; refusing to duplicate or overwrite existing data.",
            ...existing,
          },
          null,
          2,
        ),
      );
    } else {
      const bundle = loadAny(fileArg);
      const res = await presetWorkbookPostgresOnce(bundle, {
        presetKey,
        appliedBy: "cli-postgres-seed",
      });
      console.log(JSON.stringify(res, null, 2));
    }
  }
} else {
  const db = openDb();
  try {
    if (statusOnly) {
      console.log(JSON.stringify(getPresetStatus(db, presetKey), null, 2));
    } else if (!fileArg) {
      console.error("Usage: npm run db:seed -- <path-to-xlsx-or-json(.gz)> [--postgres] [--key=custom-key]");
      process.exitCode = 2;
    } else {
      const existing = getPresetStatus(db, presetKey);
      if (existing.preset) {
        console.log(
          JSON.stringify(
            {
              skipped: true,
              reason: "already_preset",
              message: "Preset already applied once; refusing to duplicate or overwrite existing data.",
              ...existing,
            },
            null,
            2,
          ),
        );
      } else {
        const bundle = loadAny(fileArg);
        const res = presetWorkbookOnce(db, bundle, {
          presetKey,
          appliedBy: "cli-sqlite-seed",
        });
        console.log(JSON.stringify(res, null, 2));
      }
    }
  } finally {
    db.close();
  }
}
