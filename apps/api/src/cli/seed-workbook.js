#!/usr/bin/env node
/**
 * TimeX Workbook Preset CLI (one-time idempotent seed)
 *
 * Usage:
 *   npm run db:seed -- /path/to/TimeX_To-Pay_Booking_Test.xlsx
 *   npm run db:seed -- /path/to/workbook-data.json
 *   npm run db:seed:status
 *
 * Supports both SQLite (default via TIMEX_DB or data/timex.sqlite) and
 * PostgreSQL (when --postgres flag is passed with DATABASE_URL set).
 */
import { openDb } from "../../../../packages/db/src/db.js";
import { postgres } from "../../../../packages/db/src/cloud/postgres.js";
import {
  DEFAULT_PRESET_KEY,
  getPresetStatus,
  loadWorkbookBundle,
  presetWorkbookOnce,
} from "../../../../packages/db/src/seed/preset-once.js";

const args = process.argv.slice(2);
const usePostgres = args.includes("--postgres");
const statusOnly = args.includes("--status");
const fileArg = args.find((a) => !a.startsWith("--"));

const keyArg = args.find((a) => a.startsWith("--key="));
const presetKey = keyArg ? keyArg.slice(6).trim() : DEFAULT_PRESET_KEY;

const db = usePostgres ? postgres() : openDb();

try {
  if (statusOnly) {
    const status = getPresetStatus(db, presetKey);
    console.log(JSON.stringify(status, null, 2));
  } else {
    if (!fileArg) {
      console.error(
        "Usage: npm run db:seed -- <path-to-xlsx-or-json> [--postgres] [--key=custom-key]",
      );
      process.exitCode = 2;
    } else {
      const existing = getPresetStatus(db, presetKey);
      if (existing.preset) {
        console.log(
          JSON.stringify(
            {
              skipped: true,
              reason: "already_preset",
              message:
                "Preset already applied once; refusing to duplicate or overwrite existing data.",
              ...existing,
            },
            null,
            2,
          ),
        );
      } else {
        const bundle = loadWorkbookBundle(fileArg);
        const result = presetWorkbookOnce(db, bundle, {
          presetKey,
          appliedBy: usePostgres ? "cli-postgres-seed" : "cli-sqlite-seed",
        });
        console.log(JSON.stringify(result, null, 2));
      }
    }
  }
} finally {
  db.close();
}
