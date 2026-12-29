import { createHash, randomUUID } from "node:crypto";
import { SCHEMA_VERSION } from "../../../../packages/db/src/schema-version.js";

const SCOPE_TABLES = {
  core: [
    "branches",
    "parties",
    "vehicles",
    "employees",
    "consignments",
    "booking_details",
    "booking_edits",
    "manifests",
    "manifest_items",
    "manifest_events",
    "vehicle_positions",
    "shipment_receipts",
    "delivery_records",
    "gst_profiles",
    "credit_rates",
    "courier_rates",
    "account_ledgers",
    "account_vouchers",
    "account_entries",
    "freight_invoices",
    "freight_invoice_items",
    "invoice_allocations",
    "staff_collections",
    "staff_deposits",
    "delivery_vendors",
    "vendor_contracts",
  ],
  workbook: [
    "workbook_presets",
    "workbook_sheets",
    "workbook_rows",
    "workbook_bookings",
    "workbook_routes",
    "workbook_vehicle_gps",
    "workbook_staff_attendance",
    "workbook_billing_rates",
    "workbook_cash_deposits",
  ],
  integrations: [
    "wheelseye_config",
    "wheelseye_vehicles",
    "wheelseye_checkpoints",
    "wheelseye_sync_log",
    "sql_migrations_log",
  ],
};

// Tables safe to wipe during controlled fresh operational deployment (NEVER wipes owner login!)
const FRESH_RESET_TABLES = [
  "workbook_rows",
  "workbook_sheets",
  "workbook_presets",
  "workbook_bookings",
  "workbook_routes",
  "workbook_vehicle_gps",
  "workbook_staff_attendance",
  "workbook_billing_rates",
  "workbook_cash_deposits",
  "wheelseye_checkpoints",
  "wheelseye_sync_log",
  "wheelseye_vehicles",
  "manifest_events",
  "shipment_receipts",
  "delivery_records",
  "manifest_items",
  "manifests",
  "booking_edits",
  "booking_details",
  "invoice_allocations",
  "freight_invoice_items",
  "freight_invoices",
  "account_entries",
  "account_vouchers",
  "staff_cash_corrections",
  "staff_collections",
  "staff_deposits",
  "customer_tracking_tokens",
  "migration_booking_ids",
  "consignments",
];

const BLOCKED_SQL_PATTERNS = [
  /\bATTACH\s+DATABASE\b/i,
  /\bDETACH\s+DATABASE\b/i,
  /\bLOAD_EXTENSION\b/i,
  /\bWRITABLE_SCHEMA\b/i,
  /\bCOPY\b[\s\S]*\bPROGRAM\b/i,
  /\bpg_read_file\b/i,
  /\bpg_ls_dir\b/i,
];

function existingTables(db) {
  if (db.dialect === "postgres") {
    return new Set(
      db
        .prepare(
          "SELECT tablename AS name FROM pg_tables WHERE schemaname='public'",
        )
        .all()
        .map((r) => r.name),
    );
  }
  return new Set(
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
      )
      .all()
      .map((r) => r.name),
  );
}

function sqlLiteral(val, dialect) {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : "NULL";
  if (typeof val === "bigint") return val.toString();
  if (typeof val === "boolean") return dialect === "postgres" ? (val ? "TRUE" : "FALSE") : val ? "1" : "0";
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
    const hex = Buffer.from(val).toString("hex");
    return dialect === "postgres" ? `'\\x${hex}'::bytea` : `X'${hex}'`;
  }
  return `'${String(val).replaceAll("'", "''")}'`;
}

function quoteIdent(name) {
  return '"' + String(name).replaceAll('"', '""') + '"';
}

export function collectTableCounts(db) {
  const present = existingTables(db);
  const all = [...SCOPE_TABLES.core, ...SCOPE_TABLES.workbook, ...SCOPE_TABLES.integrations];
  const counts = {};
  for (const name of all) {
    if (!present.has(name)) continue;
    counts[name] = Number(
      db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(name)}`).get()?.n || 0,
    );
  }
  return counts;
}

export function runMigrationPreflight(db, deployModeState) {
  const version =
    db.dialect === "postgres"
      ? Number(db.prepare("SELECT version FROM timex_meta").get()?.version || 0)
      : Number(db.prepare("PRAGMA user_version").get()?.user_version || 0);

  let integrityOk = true;
  let fkViolations = 0;
  if (db.dialect !== "postgres") {
    integrityOk =
      db.prepare("PRAGMA integrity_check").all().every((r) => r.integrity_check === "ok");
    fkViolations = db.prepare("PRAGMA foreign_key_check").all().length;
  }

  const present = existingTables(db);
  const duplicateBilties = present.has("workbook_bookings")
    ? Number(
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM (SELECT bilty_no FROM workbook_bookings GROUP BY bilty_no HAVING COUNT(*)>1) t",
          )
          .get()?.n || 0,
      )
    : 0;

  const warnings = [];
  if (duplicateBilties > 0) {
    warnings.push(
      `${duplicateBilties} duplicate bilty number group(s) exist in workbook_bookings (preserved safely by unique booking_id).`,
    );
  }
  if (deployModeState.mode === "fresh" && !deployModeState.confirmed) {
    warnings.push(
      "TIMEX_DEPLOY_MODE=fresh is set without TIMEX_CONFIRM_FRESH_DEPLOY=YES_INITIALIZE_FRESH.",
    );
  }
  if (version < SCHEMA_VERSION) {
    warnings.push(
      `Database schema v${version} is behind application schema v${SCHEMA_VERSION}.`,
    );
  }

  return {
    ok: integrityOk && fkViolations === 0 && !deployModeState.requiresConfirmation,
    schemaVersion: version,
    targetSchemaVersion: SCHEMA_VERSION,
    dialect: db.dialect === "postgres" ? "postgres" : "sqlite",
    deployMode: deployModeState,
    integrityOk,
    fkViolations,
    duplicateBilties,
    warnings,
    tableCounts: collectTableCounts(db),
    checkedAt: new Date().toISOString(),
  };
}

export function generateSqlSnapshot(
  db,
  { scope = "all", dialect = "sqlite", includeSensitive = false } = {},
) {
  const targetDialect = dialect === "postgres" ? "postgres" : "sqlite";
  const present = existingTables(db);
  const selected =
    scope === "core"
      ? SCOPE_TABLES.core
      : scope === "workbook"
        ? SCOPE_TABLES.workbook
        : scope === "integrations"
          ? SCOPE_TABLES.integrations
          : [...SCOPE_TABLES.core, ...SCOPE_TABLES.workbook, ...SCOPE_TABLES.integrations];

  const tables = selected.filter((t) => {
    if (!present.has(t)) return false;
    if (!includeSensitive && t === "employees") return false;
    return true;
  });

  const lines = [
    "-- TimeX Logistics SQL Data Migration Snapshot",
    `-- Generated At: ${new Date().toISOString()}`,
    `-- Target Dialect: ${targetDialect.toUpperCase()}`,
    `-- Schema Version: ${SCHEMA_VERSION}`,
    `-- Scope: ${scope}`,
    `-- Mode: Idempotent (retains existing rows on conflict)`,
    targetDialect === "postgres" ? "BEGIN;" : "PRAGMA foreign_keys = OFF;\nBEGIN TRANSACTION;",
    "",
  ];

  let totalRows = 0;
  const exportedCounts = {};

  for (const table of tables) {
    const rows = db.prepare(`SELECT * FROM ${quoteIdent(table)}`).all();
    exportedCounts[table] = rows.length;
    if (!rows.length) continue;

    lines.push(`-- Table: ${table} (${rows.length} rows)`);
    for (const row of rows) {
      const cols = Object.keys(row);
      const vals = cols.map((c) => sqlLiteral(row[c], targetDialect));
      if (targetDialect === "postgres") {
        lines.push(
          `INSERT INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(", ")}) VALUES (${vals.join(", ")}) ON CONFLICT DO NOTHING;`,
        );
      } else {
        lines.push(
          `INSERT OR IGNORE INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(", ")}) VALUES (${vals.join(", ")});`,
        );
      }
      totalRows++;
    }
    lines.push("");
  }

  lines.push(
    targetDialect === "postgres" ? "COMMIT;" : "COMMIT;\nPRAGMA foreign_keys = ON;",
  );

  const body = lines.join("\n") + "\n";
  const checksum = createHash("sha256").update(body).digest("hex");
  const finalSql = `-- SHA256: ${checksum}\n` + body;

  return {
    sql: finalSql,
    checksum,
    dialect: targetDialect,
    scope,
    tablesCount: tables.length,
    totalRows,
    exportedCounts,
    filename: `timex-snapshot-v${SCHEMA_VERSION}-${scope}-${targetDialect}-${new Date().toISOString().slice(0, 10)}.sql`,
  };
}

export function splitSqlStatements(rawSql) {
  const statements = [];
  let buf = "";
  let inSingle = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < rawSql.length; i++) {
    const ch = rawSql[i];
    const next = rawSql[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (!inSingle && ch === "-" && next === "-") {
      inLineComment = true;
      i++;
      continue;
    }
    if (!inSingle && ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'") {
      if (inSingle && next === "'") {
        buf += "''";
        i++;
        continue;
      }
      inSingle = !inSingle;
      buf += ch;
      continue;
    }
    if (!inSingle && ch === ";") {
      const stmt = buf.trim();
      if (stmt) statements.push(stmt);
      buf = "";
      continue;
    }
    buf += ch;
  }
  const trailing = buf.trim();
  if (trailing) statements.push(trailing);
  return statements;
}

export function validateMigrationSql(rawSql) {
  if (typeof rawSql !== "string" || !rawSql.trim()) {
    throw Object.assign(new Error("SQL migration script cannot be empty."), {
      status: 400,
    });
  }
  if (Buffer.byteLength(rawSql, "utf8") > 5 * 1024 * 1024) {
    throw Object.assign(new Error("SQL migration script exceeds 5 MB limit."), {
      status: 413,
    });
  }
  for (const pat of BLOCKED_SQL_PATTERNS) {
    if (pat.test(rawSql)) {
      throw Object.assign(
        new Error("SQL migration contains disallowed system/filesystem directive."),
        { status: 400 },
      );
    }
  }
  const statements = splitSqlStatements(rawSql);
  if (!statements.length) {
    throw Object.assign(new Error("No executable SQL statements found."), {
      status: 400,
    });
  }
  return statements;
}

export function executeSqlMigration(
  db,
  { name, sqlText, deployMode = "retain", dryRun = true, actorId = null },
) {
  const statements = validateMigrationSql(sqlText);
  const checksum = createHash("sha256").update(sqlText).digest("hex");
  const migrationId = "mig-" + randomUUID().slice(0, 12);
  const now = new Date().toISOString();
  const mode = deployMode === "fresh" ? "fresh" : "retain";

  const beforeCounts = collectTableCounts(db);
  let executedCount = 0;

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const stmt of statements) {
      // Skip explicit outer transaction wrappers so our outer rollback/dryRun controls atomicity
      if (/^(BEGIN|COMMIT|ROLLBACK)(\s+TRANSACTION|\s+IMMEDIATE)?$/i.test(stmt)) {
        continue;
      }
      if (/^PRAGMA\s+foreign_keys\s*=/i.test(stmt)) {
        continue;
      }
      db.exec(stmt);
      executedCount++;
    }
    const afterCounts = collectTableCounts(db);
    if (dryRun) {
      db.exec("ROLLBACK");
      db.prepare(
        `INSERT INTO sql_migrations_log(migration_id, name, deploy_mode, schema_from, schema_to, checksum_sha256, status, statements_count, backup_file, summary_json, actor_id, executed_at)
         VALUES(?,?,?,?,?,?, 'dry_run', ?, '', ?, ?, ?)`,
      ).run(
        migrationId,
        String(name || "Unnamed SQL Migration").slice(0, 160),
        mode,
        SCHEMA_VERSION,
        SCHEMA_VERSION,
        checksum,
        executedCount,
        JSON.stringify({ beforeCounts, afterCounts }),
        actorId,
        now,
      );
      return {
        ok: true,
        status: "dry_run",
        migrationId,
        checksum,
        statementsExecuted: executedCount,
        beforeCounts,
        afterCounts,
      };
    }

    db.prepare(
      `INSERT INTO sql_migrations_log(migration_id, name, deploy_mode, schema_from, schema_to, checksum_sha256, status, statements_count, backup_file, summary_json, actor_id, executed_at)
       VALUES(?,?,?,?,?,?, 'applied', ?, '', ?, ?, ?)`,
    ).run(
      migrationId,
      String(name || "Unnamed SQL Migration").slice(0, 160),
      mode,
      SCHEMA_VERSION,
      SCHEMA_VERSION,
      checksum,
      executedCount,
      JSON.stringify({ beforeCounts, afterCounts }),
      actorId,
      now,
    );
    db.exec("COMMIT");
    return {
      ok: true,
      status: "applied",
      migrationId,
      checksum,
      statementsExecuted: executedCount,
      beforeCounts,
      afterCounts,
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    db.prepare(
      `INSERT INTO sql_migrations_log(migration_id, name, deploy_mode, schema_from, schema_to, checksum_sha256, status, statements_count, backup_file, summary_json, actor_id, executed_at)
       VALUES(?,?,?,?,?,?, 'failed', ?, '', ?, ?, ?)`,
    ).run(
      migrationId,
      String(name || "Unnamed SQL Migration").slice(0, 160),
      mode,
      SCHEMA_VERSION,
      SCHEMA_VERSION,
      checksum,
      executedCount,
      JSON.stringify({ error: String(err.message || err).slice(0, 300) }),
      actorId,
      now,
    );
    throw Object.assign(new Error(`SQL migration rolled back: ${err.message}`), {
      status: 400,
    });
  }
}

export function performFreshReset(db, actorId) {
  const present = existingTables(db);
  const preSnapshot = generateSqlSnapshot(db, { scope: "all", dialect: db.dialect === "postgres" ? "postgres" : "sqlite" });
  const cleared = {};
  const now = new Date().toISOString();
  const migrationId = "fresh-" + randomUUID().slice(0, 12);

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const table of FRESH_RESET_TABLES) {
      if (!present.has(table)) continue;
      const before = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)}`).get()?.n || 0);
      db.prepare(`DELETE FROM ${quoteIdent(table)}`).run();
      cleared[table] = before;
    }
    db.prepare(
      `INSERT INTO sql_migrations_log(migration_id, name, deploy_mode, schema_from, schema_to, checksum_sha256, status, statements_count, backup_file, summary_json, actor_id, executed_at)
       VALUES(?, 'Controlled Fresh Deployment Reset', 'fresh', ?, ?, ?, 'applied', ?, ?, ?, ?, ?)`,
    ).run(
      migrationId,
      SCHEMA_VERSION,
      SCHEMA_VERSION,
      preSnapshot.checksum,
      Object.keys(cleared).length,
      preSnapshot.filename,
      JSON.stringify({ cleared, preSnapshotRows: preSnapshot.totalRows }),
      actorId,
      now,
    );
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return {
    ok: true,
    migrationId,
    deployMode: "fresh",
    cleared,
    preSnapshotChecksum: preSnapshot.checksum,
    preSnapshotFilename: preSnapshot.filename,
    preSnapshotRows: preSnapshot.totalRows,
  };
}
