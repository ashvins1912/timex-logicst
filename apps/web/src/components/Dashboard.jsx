import React, { useState } from "react";
import { api, useData } from "../api/client.js";
const fmt = (n) => new Intl.NumberFormat("en-IN").format(Number(n) || 0);
export default function Dashboard({ revision, branch, setBranch, go, items }) {
  const [syncState, setSyncState] = useState({ busy: false, msg: "", err: "" });
  const [localRev, setLocalRev] = useState(0);
  const { data, error } = useData(
    "dashboard" + (branch ? "?branch=" + encodeURIComponent(branch) : ""),
    revision + localRev,
  );
  if (error)
    return (
      <p role="alert">
        {error} <button onClick={() => setBranch("")}>Reset branch</button>
      </p>
    );
  if (!data) return <p role="status">Loading dashboard…</p>;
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
      "Booked",
      Math.max(
        0,
        total -
          Number(t.transit || 0) -
          Number(t.delivered || 0) -
          Number(t.arrived || 0) -
          Number(t.closed || 0),
      ),
    ],
    ["In transit", Number(t.transit || 0)],
    ["Pending delivery", Number(t.pending || 0)],
    ["Exception open", Number(t.exceptions || 0)],
    ["Exception closed", Number(t.closed || 0)],
    ["Delivered", Number(t.delivered || 0)],
  ];
  const sourceNote = locationScoped
    ? "Authorized locations and own bookings"
    : t.liveTotal > 0 && t.workbookTotal > 0
      ? `Live (${fmt(t.liveTotal)}) + Workbook (${fmt(t.workbookTotal)})`
      : t.workbookTotal > 0
        ? "Seeded workbook data"
        : "All time";
  const maxConsignor = Math.max(1, ...topConsignors.map((c) => Number(c.bookings || 0)));
  const maxPayment = Math.max(1, ...paymentSummary.map((p) => Number(p.count || 0)));
  const maxDest = Math.max(1, ...topDestinations.map((d) => Number(d.count || 0)));
  const canSyncParties =
    !locationScoped && ["owner", "admin"].includes(employee.role);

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
          <p className="eyebrow">OPERATIONS OVERVIEW</p>
          <h1>Dashboard</h1>
          <p>
            Welcome, {employee.name} · {employee.role} · {date}
          </p>
        </div>
        <div>
          <select
            id="branch"
            aria-label="Branch"
            value={
              branch || (employee.role === "owner" ? "" : employee.branch_id)
            }
            onChange={(e) => setBranch(e.target.value)}
          >
            {employee.role === "owner" && (
              <option value="">All branches</option>
            )}
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} · {b.code}
                {!b.active && " (Inactive)"}
              </option>
            ))}
          </select>
          <button className="secondary" onClick={() => go("Reports")}>
            Reports
          </button>
        </div>
      </div>
      {employee.role === "owner" && !branches.some((b) => b.active) && (
        <p className="notice">Create your first branch in Branches.</p>
      )}
      {canSyncParties && partySummary?.missingFromBookings > 0 && (
        <div className="notice" role="status">
          <strong>{fmt(partySummary.missingFromBookings)}</strong> consignor/consignee
          parties from seeded bookings are missing from Party Master.{" "}
          <button
            type="button"
            className="primary small-button"
            disabled={syncState.busy}
            onClick={syncParties}
          >
            {syncState.busy ? "Syncing…" : "Sync Parties Now"}
          </button>
        </div>
      )}
      {syncState.msg && <p className="notice" role="status">{syncState.msg}</p>}
      {syncState.err && <p className="error" role="alert">{syncState.err}</p>}
      <div className="metrics">
        {[
          ["Total consignments", total],
          ["Total packages (NAG)", Number(t.nag || 0)],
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
          <h2>Booking activity</h2>
          <p className="muted">
            {trendFallback ? `Latest 7 days ending ${activeEnd}` : "Last 7 days"}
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
          <h2>Shipment status</h2>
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
              <h2>Top consignors</h2>
              <button
                type="button"
                className="secondary small-button"
                onClick={() => go("Party Master")}
              >
                Party Master
              </button>
            </div>
            {topConsignors.length ? (
              <div className="status-list">
                {topConsignors.map((c) => (
                  <div key={c.name} className="status-row">
                    <div className="status-caption">
                      <span>{c.name}</span>
                      <strong>
                        {fmt(c.bookings)} bilties · {fmt(c.nag)} NAG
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
              <p className="empty">No consignor data yet.</p>
            )}
          </section>
          <section className="panel">
            <h2>Payment modes &amp; destinations</h2>
            <div className="status-list">
              {paymentSummary.map((p) => (
                <div key={p.label} className="status-row">
                  <div className="status-caption">
                    <span>{p.label}</span>
                    <strong>
                      {fmt(p.count)} · {fmt(p.nag)} NAG
                    </strong>
                  </div>
                  <progress aria-label={p.label} max={maxPayment} value={p.count} />
                </div>
              ))}
            </div>
            {topDestinations.length > 0 && (
              <>
                <p className="muted">Top destinations</p>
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
        <h2>Recent consignments</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {[
                  "Bilty no.",
                  "Consignor",
                  "Destination",
                  "NAG",
                  "Payment",
                  "Booking date",
                  "Status",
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
        {!recent.length && <p className="empty">No consignments yet.</p>}
      </section>
      <section className="panel modules">
        <h2>Business modules</h2>
        <div className="module-grid">
          {items
            .filter(([n]) => !["Dashboard", "My password"].includes(n))
            .map(([n, i, d]) => (
              <button key={n} onClick={() => go(n)}>
                <strong>
                  {i} {n}
                </strong>
                <small>{d}</small>
              </button>
            ))}
        </div>
      </section>
    </section>
  );
}
