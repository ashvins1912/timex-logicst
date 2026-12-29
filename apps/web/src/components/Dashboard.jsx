import React, { useState } from "react";
import { api, useData } from "../api/client.js";
import { useTranslation } from "../i18n/index.jsx";
const fmt = (n) => new Intl.NumberFormat("en-IN").format(Number(n) || 0);
export default function Dashboard({ revision, branch, setBranch, go, items }) {
  const { t: tr } = useTranslation();
  const [syncState, setSyncState] = useState({ busy: false, msg: "", err: "" });
  const [localRev, setLocalRev] = useState(0);
  const { data, error } = useData(
    "dashboard" + (branch ? "?branch=" + encodeURIComponent(branch) : ""),
    revision + localRev,
  );
  if (error)
    return (
      <p role="alert">
        {error} <button onClick={() => setBranch("")}>{tr("dash.resetBranch")}</button>
      </p>
    );
  if (!data) return <p role="status">{tr("dash.loading")}</p>;
  const {
    employee,
    branches,
    totals: t,
    date,
    trend,
    trendDate,
    trendFallback,
    recent,
    topConsignors = [],
    paymentSummary = [],
    topDestinations = [],
    partySummary,
    locationScoped,
  } = data;
  const activeEnd = trendDate || date;
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(activeEnd + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + i - 6);
    const iso = d.toISOString().slice(0, 10);
    return [
      d.toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" }),
      Number(trend.find((r) => r.day === iso)?.count || 0),
    ];
  });
  const max = Math.max(1, ...days.map((d) => d[1]));
  const total = Number(t.total || 0);
  const stages = [
    [
      tr("dash.booked"),
      Math.max(
        0,
        total -
          Number(t.transit || 0) -
          Number(t.delivered || 0) -
          Number(t.arrived || 0) -
          Number(t.closed || 0),
      ),
    ],
    [tr("dash.inTransit"), Number(t.transit || 0)],
    [tr("dash.pendingDelivery"), Number(t.pending || 0)],
    [tr("dash.exceptionOpen"), Number(t.exceptions || 0)],
    [tr("dash.exceptionClosed"), Number(t.closed || 0)],
    [tr("dash.delivered"), Number(t.delivered || 0)],
  ];
  const sourceNote = locationScoped
    ? tr("dash.authorizedScope")
    : t.liveTotal > 0 && t.workbookTotal > 0
      ? `Live (${fmt(t.liveTotal)}) + Workbook (${fmt(t.workbookTotal)})`
      : t.workbookTotal > 0
        ? tr("dash.seededWorkbookData")
        : tr("dash.allTime");
  const maxConsignor = Math.max(1, ...topConsignors.map((c) => Number(c.bookings || 0)));
  const maxPayment = Math.max(1, ...paymentSummary.map((p) => Number(p.count || 0)));
  const maxDest = Math.max(1, ...topDestinations.map((d) => Number(d.count || 0)));
  const canSyncParties =
    !locationScoped && employee.role === "owner";

  async function syncParties() {
    setSyncState({ busy: true, msg: "", err: "" });
    try {
      const res = await api("workbook/sync-parties", {});
      setSyncState({
        busy: false,
        msg: `Synced parties: ${res.inserted} added, ${res.enriched} enriched, ${res.cityUpdated} cities corrected, ${res.reassigned} branch assignments updated (${fmt(res.totalParties)} total).`,
        err: "",
      });
      setLocalRev((v) => v + 1);
    } catch (e) {
      setSyncState({ busy: false, msg: "", err: e.message || "Failed to sync parties." });
    }
  }

  return (
    <section id="dashboard">
      <div className="heading">
        <div>
          <p className="eyebrow">{tr("dash.eyebrow")}</p>
          <h1>{tr("dash.title")}</h1>
          <p>
            {tr("dash.welcome")}, {employee.name} · {employee.role} · {date}
          </p>
        </div>
        <div>
          <select
            id="branch"
            aria-label={tr("nav.Branches")}
            value={
              branch || (employee.role === "owner" ? "" : employee.branch_id)
            }
            onChange={(e) => setBranch(e.target.value)}
          >
            {employee.role === "owner" && (
              <option value="">{tr("dash.allBranches")}</option>
            )}
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} · {b.code}
                {!b.active && ` (${tr("common.inactive")})`}
              </option>
            ))}
          </select>
          <button className="secondary" onClick={() => go("Reports")}>
            {tr("dash.reportsBtn")}
          </button>
        </div>
      </div>
      {employee.role === "owner" && !branches.some((b) => b.active) && (
        <p className="notice">{tr("dash.createBranchNotice")}</p>
      )}
      {canSyncParties && partySummary?.missingFromBookings > 0 && (
        <div className="notice" role="status">
          <strong>{fmt(partySummary.missingFromBookings)}</strong> {tr("dash.missingPartiesPrefix")}{" "}
          <button
            type="button"
            className="primary small-button"
            disabled={syncState.busy}
            onClick={syncParties}
          >
            {syncState.busy ? tr("dash.syncing") : tr("dash.syncPartiesNow")}
          </button>
        </div>
      )}
      {syncState.msg && <p className="notice" role="status">{syncState.msg}</p>}
      {syncState.err && <p className="error" role="alert">{syncState.err}</p>}
      <div className="metrics">
        {[
          [tr("dash.totalConsignments"), total],
          [tr("dash.totalNag"), Number(t.nag || 0)],
          stages[1],
          stages[2],
          stages[3],
          stages[5],
        ].map(([name, n]) => (
          <article className="metric" key={name}>
            <div className="metric-top">{name}</div>
            <strong>{fmt(n)}</strong>
            <small>{sourceNote}</small>
          </article>
        ))}
      </div>
      <div className="analytics">
        <section className="panel">
          <h2>{tr("dash.bookingActivity")}</h2>
          <p className="muted">
            {trendFallback ? `${tr("dash.last7Days")} (${activeEnd})` : tr("dash.last7Days")}
          </p>
          <div className="chart">
            {days.map(([day, n], idx) => (
              <div className="day" key={`${day}-${idx}`}>
                <strong>{n}</strong>
                <svg viewBox="0 0 44 150" aria-hidden="true">
                  <rect
                    x="4"
                    width="36"
                    rx="4"
                    y={150 - Math.max(2, (150 * n) / max)}
                    height={Math.max(2, (150 * n) / max)}
                    fill="currentColor"
                  />
                </svg>
                <span>{day}</span>
              </div>
            ))}
          </div>
        </section>
        <section className="panel">
          <h2>{tr("dash.shipmentStatus")}</h2>
          <div className="status-list">
            {stages.map(([name, n]) => (
              <div key={name} className="status-row">
                <div className="status-caption">
                  <span>{name}</span>
                  <strong>{fmt(n)}</strong>
                </div>
                <progress aria-label={name} max={total || 1} value={n} />
              </div>
            ))}
          </div>
        </section>
      </div>
      {(topConsignors.length > 0 || paymentSummary.length > 0) && (
        <div className="analytics">
          <section className="panel">
            <div className="panel-head">
              <h2>{tr("dash.topConsignors")}</h2>
              <button
                type="button"
                className="secondary small-button"
                onClick={() => go("Party Master")}
              >
                {tr("nav.Party Master")}
              </button>
            </div>
            {topConsignors.length ? (
              <div className="status-list">
                {topConsignors.map((c) => (
                  <div key={c.name} className="status-row">
                    <div className="status-caption">
                      <span>{c.name}</span>
                      <strong>
                        {fmt(c.bookings)} · {fmt(c.nag)} {tr("dash.colNag")}
                      </strong>
                    </div>
                    <progress
                      aria-label={c.name}
                      max={maxConsignor}
                      value={c.bookings}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <p className="empty">{tr("dash.noConsignors")}</p>
            )}
          </section>
          <section className="panel">
            <h2>{tr("dash.paymentsDestinations")}</h2>
            <div className="status-list">
              {paymentSummary.map((p) => (
                <div key={p.label} className="status-row">
                  <div className="status-caption">
                    <span>{p.label}</span>
                    <strong>
                      {fmt(p.count)} · {fmt(p.nag)} {tr("dash.colNag")}
                    </strong>
                  </div>
                  <progress aria-label={p.label} max={maxPayment} value={p.count} />
                </div>
              ))}
            </div>
            {topDestinations.length > 0 && (
              <>
                <p className="muted">{tr("dash.topDestinations")}</p>
                <div className="status-list">
                  {topDestinations.map((d) => (
                    <div key={d.label} className="status-row">
                      <div className="status-caption">
                        <span>{d.label}</span>
                        <strong>{fmt(d.count)}</strong>
                      </div>
                      <progress aria-label={d.label} max={maxDest} value={d.count} />
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        </div>
      )}
      <section className="panel recent">
        <h2>{tr("dash.recentConsignments")}</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {[
                  tr("dash.colBilty"),
                  tr("dash.colConsignor"),
                  tr("dash.colDestination"),
                  tr("dash.colNag"),
                  tr("dash.colPayment"),
                  tr("dash.colDate"),
                  tr("dash.colStatus"),
                ].map((s) => (
                  <th key={s}>{s}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {recent.map((r, i) => (
                <tr key={`${r.source || "live"}-${r.bilty_no}-${i}`}>
                  {[
                    r.bilty_no,
                    r.consignor || "—",
                    r.destination,
                    r.nag,
                    r.payment_type || "—",
                    r.booked_on,
                    r.status,
                  ].map((v, j) => (
                    <td key={j}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!recent.length && <p className="empty">{tr("dash.noConsignments")}</p>}
      </section>
      <section className="panel modules">
        <h2>{tr("dash.businessModules")}</h2>
        <div className="module-grid">
          {items
            .filter(([n]) => !["Dashboard", "My password"].includes(n))
            .map(([n, i]) => (
              <button key={n} onClick={() => go(n)}>
                <strong>
                  {i} {tr("nav." + n)}
                </strong>
                <small>{tr("navDesc." + n)}</small>
              </button>
            ))}
        </div>
      </section>
    </section>
  );
}
