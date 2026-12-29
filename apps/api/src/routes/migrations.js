import { resolveDeployMode } from "../../../../packages/db/src/cloud/deploy-mode.js";
import { getPresetStatus } from "../../../../packages/db/src/seed/preset-once.js";
import {
  runMigrationPreflight,
  generateSqlSnapshot,
  executeSqlMigration,
  performFreshReset,
} from "../services/sql-migration.js";
import { securityAudit } from "./security.js";

const fail = (status, message) => Object.assign(new Error(message), { status });

export function migrationsRoutes(db, employee, method, path, url, payload) {
  if (!path.startsWith("/api/migrations")) return undefined;

  if (!["owner", "admin"].includes(employee.role) || employee.must_change_password) {
    throw fail(403, "Owner or Admin access required for deployment and migrations.");
  }
  const isOwner = employee.role === "owner";

  // Status overview
  if (method === "GET" && path === "/api/migrations/status") {
    const deployMode = resolveDeployMode();
    const preflight = runMigrationPreflight(db, deployMode);
    const preset = getPresetStatus(db);
    const history = db
      .prepare(
        "SELECT id, migration_id, name, deploy_mode, schema_from, schema_to, checksum_sha256, status, statements_count, backup_file, actor_id, executed_at FROM sql_migrations_log ORDER BY id DESC LIMIT 30",
      )
      .all();
    return {
      ...preflight,
      preset,
      history,
      canExecuteSql: isOwner,
      canResetFresh: isOwner,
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
