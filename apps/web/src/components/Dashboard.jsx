import React from "react";
import { useData } from "../api/client.js";
const fmt = (n) => new Intl.NumberFormat("en-IN").format(n);
export default function Dashboard({ revision, branch, setBranch, go, items }) {
  const { data, error } = useData(
    "dashboard" + (branch ? "?branch=" + encodeURIComponent(branch) : ""),
    revision,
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
    recent,
    locationScoped,
  } = data;
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(date + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + i - 6);
    return [
      d.toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" }),
      trend.find((r) => r.day === d.toISOString().slice(0, 10))?.count || 0,
    ];
  });
  const max = Math.max(1, ...days.map((d) => d[1]));
  const stages = [
    ["Booked", t.total - t.transit - t.delivered - t.arrived - t.closed],
    ["In transit", t.transit],
    ["Pending delivery", t.pending],
    ["Exception open", t.exceptions],
    ["Exception closed", t.closed],
    ["Delivered", t.delivered],
  ];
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
      <div className="metrics">
        {[
          ["Total consignments", t.total],
          ["Total packages (NAG)", t.nag],
          stages[1],
          stages[2],
          stages[3],
          stages[5],
        ].map(([name, n]) => (
          <article className="metric" key={name}>
            <div className="metric-top">{name}</div>
            <strong>{fmt(n)}</strong>
            <small>
              {locationScoped
                ? "Authorized locations and own bookings"
                : "All time"}
            </small>
          </article>
        ))}
      </div>
      <div className="analytics">
        <section className="panel">
          <h2>Booking activity</h2>
          <p className="muted">Last 7 days</p>
          <div className="chart">
            {days.map(([day, n]) => (
              <div className="day" key={day}>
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
                <progress aria-label={name} max={t.total || 1} value={n} />
              </div>
            ))}
          </div>
        </section>
      </div>
      <section className="panel recent">
        <h2>Recent consignments</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {[
                  "Bilty no.",
                  "Destination",
                  "NAG",
                  "Booking date",
                  "Status",
                ].map((s) => (
                  <th key={s}>{s}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {recent.map((r) => (
                <tr key={r.bilty_no}>
                  {[
                    r.bilty_no,
                    r.destination,
                    r.nag,
                    r.booked_on,
                    r.status,
                  ].map((v, i) => (
                    <td key={i}>{v}</td>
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
