import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import { SCHEMA_VERSION } from "../../../../packages/db/src/schema-version.js";
import { resolveDeployMode } from "../../../../packages/db/src/cloud/deploy-mode.js";
import {
  DEFAULT_PRESET_KEY,
  getPresetStatus,
  presetWorkbookOnce,
} from "../../../../packages/db/src/seed/preset-once.js";
import { presetWorkbookPostgresOnce } from "../../../../packages/db/src/seed/preset-pg.js";
import { syncAllWorkbookDomains } from "../../../../packages/db/src/seed/sync-workbook-all.js";
import { extractXlsxBuffer } from "../../../../packages/db/src/seed/extract-xlsx.js";
import {
  runMigrationPreflight,
  generateSqlSnapshot,
  executeSqlMigration,
  performFreshReset,
} from "../services/sql-migration.js";
import { securityAudit } from "./security.js";

const fail = (status, message) => Object.assign(new Error(message), { status });

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_JSON_UNCOMPRESSED = 20 * 1024 * 1024;

function locateServerSeedFile() {
  const candidates = [
    process.env.TIMEX_AUTO_PRESET_FILE?.trim(),
    resolve("_build_seed/workbook-data.local.json.gz"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function parseUploadedBundle(payload) {
  if (payload.useServerFile === true) {
    const file = locateServerSeedFile();
    if (!file) {
      throw fail(404, "No server-side preset file is configured. Upload a .xlsx or .json/.json.gz file instead.");
    }
    const raw = readFileSync(file);
    return decodeSeedBuffer(raw, basename(file));
  }

  if (payload.bundle && typeof payload.bundle === "object") {
    if (payload.bundle.schema !== "timex-workbook-extract-v1") {
      throw fail(400, "Invalid workbook bundle schema.");
    }
    return payload.bundle;
  }

  const filename = String(payload.filename || "upload.xlsx").trim().slice(0, 180);
  const b64 = String(payload.contentBase64 || "").trim();
  if (!b64) {
    throw fail(400, "Upload a .xlsx, .json, or .json.gz workbook file.");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) {
    throw fail(400, "Invalid base64 upload encoding.");
  }
  const raw = Buffer.from(b64, "base64");
  if (!raw.length || raw.length > MAX_UPLOAD_BYTES) {
    throw fail(413, "Seed upload must be between 1 byte and 4 MB.");
  }
  return decodeSeedBuffer(raw, filename, Boolean(payload.gzipped));
}

function decodeSeedBuffer(raw, filename, forceGzip = false) {
  let buf = raw;
  const isGzip =
    forceGzip ||
    /\.gz$/i.test(filename) ||
    (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b);
  if (isGzip) {
    try {
      buf = gunzipSync(buf, { maxOutputLength: MAX_JSON_UNCOMPRESSED });
    } catch {
      throw fail(400, "Invalid or oversized gzip payload.");
    }
  }
  const cleanName = filename.replace(/\.gz$/i, "");
  // Detect XLSX by ZIP magic bytes (PK\x03\x04) or extension
  if (
    /\.xlsx$/i.test(cleanName) ||
    (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04)
  ) {
    try {
      return extractXlsxBuffer(buf, cleanName);
    } catch (err) {
      throw fail(400, `Unable to parse XLSX workbook: ${err.message}`);
    }
  }
  if (/\.json$/i.test(cleanName) || buf[0] === 0x7b) {
    let parsed;
    try {
      parsed = JSON.parse(buf.toString("utf8"));
    } catch {
      throw fail(400, "Invalid JSON seed file.");
    }
    if (parsed?.schema !== "timex-workbook-extract-v1") {
      throw fail(400, "JSON seed file must match schema timex-workbook-extract-v1.");
    }
    return parsed;
  }
  throw fail(400, "Unsupported seed file format. Upload .xlsx, .json, or .json.gz.");
}

function sanitizePresetKey(raw) {
  const key = String(raw || DEFAULT_PRESET_KEY).trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,80}$/.test(key)) {
    throw fail(400, "Invalid preset key format.");
  }
  return key;
}

export async function migrationsRoutes(db, employee, method, path, url, payload) {
  if (!path.startsWith("/api/migrations")) return undefined;

  if (!["owner", "admin"].includes(employee.role) || employee.must_change_password) {
    throw fail(403, "Owner or Admin access required for deployment and migrations.");
  }
  const isOwner = employee.role === "owner";

  // Dedicated seed status endpoint (Owner/Admin)
  if (method === "GET" && path === "/api/migrations/seed/status") {
    const presetKey = sanitizePresetKey(url.searchParams.get("key"));
    const status = getPresetStatus(db, presetKey);
    const serverFile = locateServerSeedFile();
    return {
      ...status,
      dialect: db.dialect === "postgres" ? "postgres" : "sqlite",
      serverFileAvailable: Boolean(serverFile),
      serverFileName: serverFile ? basename(serverFile) : null,
      maxUploadBytes: MAX_UPLOAD_BYTES,
    };
  }

  // Dedicated one-time UI seed operation (Owner/Admin, idempotent on both SQLite & PostgreSQL)
  if (method === "POST" && path === "/api/migrations/seed") {
    const presetKey = sanitizePresetKey(payload?.presetKey);
    const existing = getPresetStatus(db, presetKey);
    if (existing.preset) {
      securityAudit(db, employee.id, "workbook_seed_skipped", presetKey);
      return {
        skipped: true,
        reason: "already_preset",
        message: "Database is already seeded once for this preset key. No duplicates or overwrites were made.",
        ...existing,
      };
    }

    const bundle = parseUploadedBundle(payload || {});
    let result;
    if (db.dialect === "postgres") {
      result = await presetWorkbookPostgresOnce(bundle, {
        presetKey,
        appliedBy: employee.id,
      });
    } else {
      result = presetWorkbookOnce(db, bundle, {
        presetKey,
        appliedBy: employee.id,
      });
    }

    const now = new Date().toISOString();
    const migId = "seed-" + randomUUID().slice(0, 12);
    let syncSummary = null;
    if (!result.skipped) {
      try {
        syncSummary = syncAllWorkbookDomains(db, employee.id);
      } catch {
        // Non-fatal if partial schema; Owner can re-sync from Workbook Data Hub.
      }
      db.prepare(
        `INSERT INTO sql_migrations_log(migration_id, name, deploy_mode, schema_from, schema_to, checksum_sha256, status, statements_count, backup_file, summary_json, actor_id, executed_at)
         VALUES(?, ?, 'retain', ?, ?, ?, 'applied', ?, ?, ?, ?, ?)`,
      ).run(
        migId,
        `One-time seed: ${bundle.sourceFile || presetKey}`,
        SCHEMA_VERSION,
        SCHEMA_VERSION,
        String(result.sourceSha256 || "").slice(0, 64),
        Number(result.rowCount || 0),
        String(result.sourceFile || "").slice(0, 200),
        JSON.stringify(result.summary || {}),
        employee.id,
        now,
      );
      securityAudit(db, employee.id, "workbook_seed_applied", `${presetKey}:${result.rowCount}`);
    } else {
      securityAudit(db, employee.id, "workbook_seed_skipped", presetKey);
    }

    return {
      ...result,
      sync: syncSummary,
      migrationId: result.skipped ? null : migId,
      message: result.skipped
        ? "Database is already seeded once for this preset key."
        : `Seeded ${result.sheetCount} sheets and ${result.rowCount} rows once successfully.`,
    };
  }

  // Status overview
  if (method === "GET" && path === "/api/migrations/status") {
    const deployMode = resolveDeployMode();
    const preflight = runMigrationPreflight(db, deployMode);
    const preset = getPresetStatus(db);
    const serverFile = locateServerSeedFile();
    const history = db
      .prepare(
        "SELECT id, migration_id, name, deploy_mode, schema_from, schema_to, checksum_sha256, status, statements_count, backup_file, actor_id, executed_at FROM sql_migrations_log ORDER BY id DESC LIMIT 30",
      )
      .all();
    return {
      ...preflight,
      preset,
      serverFileAvailable: Boolean(serverFile),
      serverFileName: serverFile ? basename(serverFile) : null,
      history,
      canExecuteSql: isOwner,
      canResetFresh: isOwner,
      canSeed: true,
    };
  }

  // Run preflight report
  if (method === "POST" && path === "/api/migrations/preflight") {
    const deployMode = resolveDeployMode();
    return runMigrationPreflight(db, deployMode);
  }

  // History log
  if (method === "GET" && path === "/api/migrations/history") {
    const history = db
      .prepare("SELECT * FROM sql_migrations_log ORDER BY id DESC LIMIT 100")
      .all()
      .map((row) => ({
        ...row,
        summary: (() => {
          try {
            return JSON.parse(row.summary_json || "{}");
          } catch {
            return {};
          }
        })(),
      }));
    return { history };
  }

  // Export idempotent SQL dump/snapshot
  if (method === "GET" && path === "/api/migrations/export.sql") {
    const scope = url.searchParams.get("scope") || "all";
    const dialect = url.searchParams.get("dialect") || "sqlite";
    const includeSensitive = isOwner && url.searchParams.get("includeEmployees") === "1";
    if (!["all", "core", "workbook", "integrations"].includes(scope)) {
      throw fail(400, "Invalid export scope.");
    }
    if (!isOwner && scope === "all") {
      throw fail(403, "Only Owner can export full database snapshots.");
    }
    const snap = generateSqlSnapshot(db, { scope, dialect, includeSensitive });
    securityAudit(db, employee.id, "sql_snapshot_exported", `${scope}:${dialect}`);
    return { _rawSql: snap };
  }

  // Execute SQL migration (Owner-only, supports dryRun & retain/fresh)
  if (method === "POST" && path === "/api/migrations/execute") {
    if (!isOwner) throw fail(403, "Only the Owner can execute SQL migrations.");
    const dryRun = payload.dryRun !== false;
    const mode = payload.deployMode === "fresh" ? "fresh" : "retain";
    if (mode === "fresh" && !dryRun && payload.confirmFresh !== "RESET_FRESH_DEPLOY") {
      throw fail(400, "Confirm fresh deployment mode with confirmFresh='RESET_FRESH_DEPLOY'.");
    }
    const result = executeSqlMigration(db, {
      name: payload.name,
      sqlText: payload.sql,
      deployMode: mode,
      dryRun,
      actorId: employee.id,
    });
    securityAudit(
      db,
      employee.id,
      dryRun ? "sql_migration_dry_run" : "sql_migration_applied",
      result.migrationId,
    );
    return result;
  }

  // Controlled fresh deployment reset (Owner-only, preserves Owner account!)
  if (method === "POST" && path === "/api/migrations/fresh-reset") {
    if (!isOwner) throw fail(403, "Only the Owner can run a fresh deployment reset.");
    if (payload.confirm !== "RESET_FRESH_DEPLOY") {
      throw fail(400, "Type RESET_FRESH_DEPLOY to confirm wiping operational data.");
    }
    const result = performFreshReset(db, employee.id);
    securityAudit(db, employee.id, "fresh_deploy_reset", result.migrationId);
    return result;
  }

  return undefined;
}
