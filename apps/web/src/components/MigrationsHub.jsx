import React, { useEffect, useState, useCallback, useRef } from "react";
import { api } from "../api/client";

const fmtNum = (n) => new Intl.NumberFormat("en-IN").format(Number(n) || 0);

function bytesToBase64(uint8) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < uint8.length; i += chunk) {
    binary += String.fromCharCode(...uint8.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function encodeSeedFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const isAlreadyGz = /\.gz$/i.test(file.name);
  // Gzip JSON files in browser when supported to stay well under serverless body limits
  if (!isAlreadyGz && /\.json$/i.test(file.name) && typeof CompressionStream === "function") {
    try {
      const cs = new CompressionStream("gzip");
      const stream = new Blob([buf]).stream().pipeThrough(cs);
      const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
      return {
        filename: file.name + ".gz",
        contentBase64: bytesToBase64(compressed),
        gzipped: true,
        size: compressed.byteLength,
      };
    } catch {}
  }
  return {
    filename: file.name,
    contentBase64: bytesToBase64(buf),
    gzipped: isAlreadyGz,
    size: buf.byteLength,
  };
}

export default function MigrationsHub({ employee, revision }) {
  const isOwner = employee?.role === "owner";
  const [tab, setTab] = useState("seed");
  const [status, setStatus] = useState(null);
  const [seedStatus, setSeedStatus] = useState(null);
  const [seedFile, setSeedFile] = useState(null);
  const [seedResult, setSeedResult] = useState(null);
  const fileInputRef = useRef(null);

  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const [exportScope, setExportScope] = useState(isOwner ? "all" : "workbook");
  const [exportDialect, setExportDialect] = useState("sqlite");

  const [migName, setMigName] = useState("");
  const [migSql, setMigSql] = useState("");
  const [migMode, setMigMode] = useState("retain");
  const [migDryRun, setMigDryRun] = useState(true);
  const [migConfirmFresh, setMigConfirmFresh] = useState("");
  const [migResult, setMigResult] = useState(null);

  const [freshConfirm, setFreshConfirm] = useState("");

  const load = useCallback(async () => {
    setErr("");
    try {
      const [st, ss] = await Promise.all([
        api("migrations/status"),
        api("migrations/seed/status"),
      ]);
      setStatus(st);
      setSeedStatus(ss);
    } catch (e) {
      setErr(e.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, revision]);

  async function verifySeedStatus() {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const ss = await api("migrations/seed/status");
      setSeedStatus(ss);
      setMsg(
        ss.preset
          ? `Verified: Preset locked (${fmtNum(ss.rowCount)} rows across ${ss.sheetCount} sheets).`
          : "Verified: Database has not been seeded yet.",
      );
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function runSeedUpload(e) {
    e.preventDefault();
    if (!seedFile) {
      setErr("Choose a .xlsx, .json, or .json.gz workbook file first.");
      return;
    }
    setBusy(true);
    setErr("");
    setMsg("");
    setSeedResult(null);
    try {
      const encoded = await encodeSeedFile(seedFile);
      if (encoded.size > 4 * 1024 * 1024) {
        throw new Error("File exceeds the 4 MB upload limit. Compress as .json.gz or run via CLI.");
      }
      const res = await api("migrations/seed", {
        filename: encoded.filename,
        contentBase64: encoded.contentBase64,
        gzipped: encoded.gzipped,
      });
      setSeedResult(res);
      setMsg(res.message || (res.skipped ? "Already seeded once." : "Seed completed."));
      setSeedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function runServerSeed() {
    setBusy(true);
    setErr("");
    setMsg("");
    setSeedResult(null);
    try {
      const res = await api("migrations/seed", { useServerFile: true });
      setSeedResult(res);
      setMsg(res.message || (res.skipped ? "Already seeded once." : "Seed completed."));
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function runPreflight() {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const res = await api("migrations/preflight", {});
      setStatus((old) => (old ? { ...old, ...res } : res));
      setMsg(res.ok ? "Pre-flight validation passed." : "Pre-flight completed with warnings.");
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function downloadSnapshot() {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const res = await fetch(
        `/api/migrations/export.sql?scope=${encodeURIComponent(exportScope)}&dialect=${encodeURIComponent(exportDialect)}`,
        { cache: "no-store" },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "SQL snapshot export failed.");
      }
      const checksum = res.headers.get("X-Content-SHA256") || "";
      const disposition = res.headers.get("Content-Disposition") || "";
      const nameMatch = /filename="([^"]+)"/.exec(disposition);
      const filename = nameMatch ? nameMatch[1] : `timex-snapshot-${exportDialect}.sql`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setMsg(`Downloaded ${filename} (SHA-256: ${checksum.slice(0, 16)}…).`);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function executeMigration(e) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    setMsg("");
    setMigResult(null);
    try {
      const res = await api("migrations/execute", {
        name: migName || "Manual SQL Migration",
        sql: migSql,
        deployMode: migMode,
        dryRun: migDryRun,
        confirmFresh: migConfirmFresh,
      });
      setMigResult(res);
      setMsg(
        res.status === "dry_run"
          ? `Dry run succeeded (${res.statementsExecuted} statements validated, rolled back cleanly).`
          : `Migration applied (${res.statementsExecuted} statements committed).`,
      );
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function runFreshReset(e) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const res = await api("migrations/fresh-reset", { confirm: freshConfirm });
      setMsg(
        `Fresh reset complete (${res.migrationId}). Pre-reset checksum: ${res.preSnapshotChecksum.slice(0, 16)}…`,
      );
      setFreshConfirm("");
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  const counts = status?.tableCounts || {};
  const warnings = status?.warnings || [];
  const history = status?.history || [];
  const isSeeded = Boolean(seedStatus?.preset);
  const activeSummary = seedResult?.summary || seedStatus?.summary || null;

  return (
    <section id="migrations-hub">
      <div className="heading">
        <div>
          <p className="eyebrow">DEPLOYMENT &amp; DATABASE OPS</p>
          <h1>Deploy &amp; SQL Migrations</h1>
          <p className="muted">
            Check deployment readiness, review history and manage one-time workbook imports.
          </p>
        </div>
        <div className="wb-head-actions">
          <button type="button" className="secondary" disabled={busy} onClick={verifySeedStatus}>
            Verify Seed Status
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={runPreflight}>
            Run Pre-Flight Check
          </button>
        </div>
      </div>

      {msg && <p className="master-message" role="status">{msg}</p>}
      {err && <p className="master-message error-message" role="alert">{err}</p>}

      {status && (
        <div className="wb-status-strip">
          <span>
            <strong>Seed Lock:</strong>{" "}
            <span className={"record-status " + (isSeeded ? "is-active" : "is-inactive")}>
              {isSeeded ? "Seeded & Locked" : "Not Seeded Yet"}
            </span>
          </span>
          <span>
            <strong>Deploy Mode:</strong>{" "}
            <span className="wb-chip">
              {status.deployMode?.mode === "fresh" ? "FRESH DEPLOYMENT" : "RETAIN OLD DATA"}
            </span>
          </span>
          <span><strong>Schema:</strong> v{status.schemaVersion} / v{status.targetSchemaVersion}</span>
          <span><strong>Dialect:</strong> {status.dialect}</span>
          <span>
            <strong>Integrity:</strong>{" "}
            <span className={"record-status " + (status.integrityOk ? "is-active" : "is-inactive")}>
              {status.integrityOk ? "OK" : "CHECK"}
            </span>
          </span>
          <span><strong>FK Violations:</strong> {status.fkViolations}</span>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="notice" role="status">
          {warnings.map((w, i) => (
            <div key={i}>• {w}</div>
          ))}
        </div>
      )}

      <div className="wb-tabs" role="tablist" aria-label="Migration views">
        {[
          ["seed", isSeeded ? "One-Time Seed (Locked)" : "One-Time Seed"],
          ...(isOwner ? [["overview", "SQL Snapshots"]] : []),
          ["tables", "Table Counts"],
          ...(isOwner && status?.canExecuteSql && status?.canResetFresh ? [["runner", "SQL Migration Runner"], ["fresh", "Fresh Deployment Reset"]] : []),
          ["history", `History (${history.length})`],
        ].map(([id, label]) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={tab === id}
            className={"wb-tab" + (tab === id ? " active" : "")}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "seed" && (
        <div className="wb-stack">
          <section className="panel">
            <div className="panel-head wb-sheet-head">
              <div>
                <h2>One-Time Workbook Database Seed</h2>
                <p className="muted">
                  Extract and push all sheets from <code>TimeX_To-Pay_Booking_Test.xlsx</code> (or extracted <code>.json</code> / <code>.json.gz</code>) directly into the active{" "}
                  <strong>{seedStatus?.dialect || status?.dialect || "database"}</strong>. Protected by an atomic one-time lock so it never duplicates or overwrites existing records.
                </p>
              </div>
              <span className={"record-status " + (isSeeded ? "is-active" : "is-inactive")}>
                {isSeeded ? "Preset Applied Once" : "Ready to Seed"}
              </span>
            </div>

            {isSeeded ? (
              <div className="notice" role="status">
                <strong>Seed locked:</strong> Applied from <code>{seedStatus.sourceFile}</code> on{" "}
                {seedStatus.appliedAt?.slice(0, 19).replace("T", " ")} UTC by{" "}
                <strong>{seedStatus.appliedBy}</strong> (SHA-256:{" "}
                <code>{(seedStatus.sourceSha256 || "").slice(0, 16)}…</code>).
                Re-running the seed button will safely skip without duplicating data.
              </div>
            ) : null}

            <form className="form-grid" onSubmit={runSeedUpload}>
              <label>
                Workbook File (.xlsx, .json, .json.gz)
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.json,.gz,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/json,application/gzip"
                  onChange={(e) => setSeedFile(e.target.files?.[0] || null)}
                  disabled={busy || isSeeded}
                />
              </label>
              <label>
                Preset Lock Key
                <input
                  readOnly
                  value={seedStatus?.presetKey || "timex-topay-workbook-v1"}
                />
              </label>
              <div className="form-actions wb-head-actions">
                <button
                  id="run-one-time-seed"
                  type="submit"
                  className="primary"
                  disabled={busy || isSeeded || !seedFile}
                >
                  {busy ? "Seeding…" : isSeeded ? "Already Seeded (Locked)" : "Run One-Time Seed"}
                </button>
                {seedStatus?.serverFileAvailable && !isSeeded && (
                  <button
                    id="run-server-seed"
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={runServerSeed}
                  >
                    Seed from Server File
                  </button>
                )}
              </div>
            </form>
          </section>

          {activeSummary && (
            <section className="panel">
              <h2>Preset Summary</h2>
              <div className="metrics wb-metrics">
                <article className="metric">
                  <div className="metric-top">Sheets Cataloged</div>
                  <strong>{fmtNum(activeSummary.sheets)}</strong>
                  <small>Operational &amp; render snapshots</small>
                </article>
                <article className="metric">
                  <div className="metric-top">Archived Rows</div>
                  <strong>{fmtNum(activeSummary.archivedRows)}</strong>
                  <small>Lossless raw row archive</small>
                </article>
                <article className="metric">
                  <div className="metric-top">To-Pay Bookings</div>
                  <strong>{fmtNum(activeSummary.bookings)}</strong>
                  <small>Normalized bookings register</small>
                </article>
                <article className="metric">
                  <div className="metric-top">Attendance Rows</div>
                  <strong>{fmtNum(activeSummary.attendance)}</strong>
                  <small>Staff attendance history</small>
                </article>
                <article className="metric">
                  <div className="metric-top">Routes / GPS</div>
                  <strong>{fmtNum(activeSummary.routes)} / {fmtNum(activeSummary.vehicleGps)}</strong>
                  <small>Route map &amp; GPS snapshots</small>
                </article>
                <article className="metric">
                  <div className="metric-top">Billing Rates</div>
                  <strong>{fmtNum(activeSummary.billingRates)}</strong>
                  <small>Rates &amp; courier minimums</small>
                </article>
                <article className="metric">
                  <div className="metric-top">Cash Deposits</div>
                  <strong>{fmtNum(activeSummary.cashDeposits)}</strong>
                  <small>Staff deposit records</small>
                </article>
                <article className="metric">
                  <div className="metric-top">Core Masters</div>
                  <strong>{fmtNum(activeSummary.coreParties)}</strong>
                  <small>
                    {fmtNum(activeSummary.coreBranches)} branches · {fmtNum(activeSummary.coreVehicles)} vehicles
                  </small>
                </article>
              </div>
              {Array.isArray(activeSummary.duplicateBiltyNotes) &&
                activeSummary.duplicateBiltyNotes.length > 0 && (
                  <p className="muted">
                    Flagged duplicate bilty numbers preserved safely by unique Booking ID:{" "}
                    {activeSummary.duplicateBiltyNotes
                      .map((d) => `${d.bilty} (${d.ids.join(", ")})`)
                      .join(" · ")}
                  </p>
                )}
            </section>
          )}
        </div>
      )}

      {tab === "overview" && isOwner && (
        <div className="wb-stack">
          <section className="panel">
            <h2>Deployment Mode Policy</h2>
            <p className="muted">
              Set <code>TIMEX_DEPLOY_MODE=retain</code> (default) to keep existing business data across deployments.
              Fresh environments require both <code>TIMEX_DEPLOY_MODE=fresh</code> and <code>TIMEX_CONFIRM_FRESH_DEPLOY=YES_INITIALIZE_FRESH</code>.
            </p>
            <div className="wb-mode-grid">
              <article className="metric">
                <div className="metric-top">Retain Old Data (Default)</div>
                <strong>Safe</strong>
                <small>Applies additive schema upgrades only; existing records remain untouched.</small>
              </article>
              <article className="metric">
                <div className="metric-top">Fresh Deployment</div>
                <strong>Guarded</strong>
                <small>Requires explicit confirmation flag; Owner account is always preserved during reset.</small>
              </article>
            </div>
          </section>

          <section className="panel">
            <h2>Export Idempotent SQL Snapshot</h2>
            <p className="muted">
              Generates a transactional <code>.sql</code> dump with SHA-256 checksum header using <code>INSERT OR IGNORE</code> (SQLite) or <code>ON CONFLICT DO NOTHING</code> (PostgreSQL).
            </p>
            <div className="form-grid">
              <label>
                Scope
                <select value={exportScope} onChange={(e) => setExportScope(e.target.value)}>
                  {isOwner && <option value="all">All non-sensitive tables</option>}
                  <option value="workbook">Workbook imported archive</option>
                  <option value="core">Core operational tables</option>
                  <option value="integrations">WheelsEye &amp; migrations logs</option>
                </select>
              </label>
              <label>
                Target SQL Dialect
                <select value={exportDialect} onChange={(e) => setExportDialect(e.target.value)}>
                  <option value="sqlite">SQLite</option>
                  <option value="postgres">PostgreSQL</option>
                </select>
              </label>
              <div className="form-actions">
                <button type="button" className="primary" disabled={busy} onClick={downloadSnapshot}>
                  Download .SQL Snapshot
                </button>
              </div>
            </div>
          </section>
        </div>
      )}

      {tab === "tables" && (
        <section className="panel">
          <h2>Live Database Table Counts</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Table</th>
                  <th>Rows</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(counts).map(([name, n]) => (
                  <tr key={name}>
                    <td><code>{name}</code></td>
                    <td><strong>{fmtNum(n)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === "runner" && isOwner && status?.canExecuteSql && (
        <section className="panel">
          <h2>Transactional SQL Migration Runner (Owner)</h2>
          <p className="muted">
            Always run with <strong>Dry Run</strong> first. Every execution validates against dangerous system pragmas and rolls back atomically on error.
          </p>
          <form onSubmit={executeMigration}>
            <div className="form-grid">
              <label>
                Migration Name
                <input
                  required
                  placeholder="e.g. Add route aliases for Waidhan"
                  value={migName}
                  onChange={(e) => setMigName(e.target.value)}
                />
              </label>
              <label>
                Deployment Mode Tag
                <select value={migMode} onChange={(e) => setMigMode(e.target.value)}>
                  <option value="retain">retain (keep existing data)</option>
                  <option value="fresh">fresh (clean init)</option>
                </select>
              </label>
              <label className="wb-check">
                <input
                  type="checkbox"
                  checked={migDryRun}
                  onChange={(e) => setMigDryRun(e.target.checked)}
                />
                Dry Run (validate &amp; rollback)
              </label>
            </div>
            {migMode === "fresh" && !migDryRun && (
              <label className="wb-confirm-box">
                Confirm fresh deployment by typing <code>RESET_FRESH_DEPLOY</code>
                <input
                  required
                  value={migConfirmFresh}
                  onChange={(e) => setMigConfirmFresh(e.target.value)}
                />
              </label>
            )}
            <label className="wb-sql-label">
              SQL Statements
              <textarea
                className="wb-textarea"
                rows="8"
                required
                placeholder="INSERT OR IGNORE INTO workbook_routes(...) VALUES(...);"
                value={migSql}
                onChange={(e) => setMigSql(e.target.value)}
              />
            </label>
            <div className="form-actions">
              <button type="submit" className="primary" disabled={busy}>
                {migDryRun ? "Validate Dry Run" : "Apply SQL Migration"}
              </button>
            </div>
          </form>
          {migResult && (
            <div className="notice" role="status">
              <strong>{migResult.migrationId}</strong> · {migResult.status} · {migResult.statementsExecuted} statements · SHA-256: <code>{migResult.checksum.slice(0, 16)}…</code>
            </div>
          )}
        </section>
      )}

      {tab === "fresh" && isOwner && status?.canResetFresh && (
        <section className="panel">
          <h2>Controlled Fresh Deployment Reset (Owner)</h2>
          <p className="muted">
            Clears operational consignments, manifests, workbook archives, and GPS telemetry logs while preserving the Owner login account and schema v{status?.schemaVersion}. A pre-reset SQL snapshot checksum is logged for audit.
          </p>
          <form className="form-grid" onSubmit={runFreshReset}>
            <label>
              Type <code>RESET_FRESH_DEPLOY</code> to confirm
              <input
                required
                placeholder="RESET_FRESH_DEPLOY"
                value={freshConfirm}
                onChange={(e) => setFreshConfirm(e.target.value)}
              />
            </label>
            <div className="form-actions">
              <button type="submit" className="primary" disabled={busy || freshConfirm !== "RESET_FRESH_DEPLOY"}>
                Execute Fresh Reset
              </button>
            </div>
          </form>
        </section>
      )}

      {tab === "history" && (
        <section className="panel">
          <h2>Migration &amp; Seed Audit History</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>ID</th>
                  <th>Name</th>
                  <th>Mode</th>
                  <th>Status</th>
                  <th>Rows/Stmts</th>
                  <th>Checksum</th>
                  <th>Actor</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.migration_id}>
                    <td>{h.executed_at?.slice(0, 19).replace("T", " ")}</td>
                    <td><code>{h.migration_id}</code></td>
                    <td>{h.name}</td>
                    <td><span className="wb-chip">{h.deploy_mode}</span></td>
                    <td>
                      <span
                        className={
                          "record-status " +
                          (h.status === "applied" ? "is-active" : "is-inactive")
                        }
                      >
                        {h.status}
                      </span>
                    </td>
                    <td>{h.statements_count}</td>
                    <td><code>{(h.checksum_sha256 || "").slice(0, 12)}…</code></td>
                    <td>{h.actor_id || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!history.length && <p className="empty">No SQL migrations or seeds executed yet.</p>}
        </section>
      )}
    </section>
  );
}
