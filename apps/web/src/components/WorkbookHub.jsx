import React, { useEffect, useState, useCallback } from "react";
import { api, useData } from "../api/client";

const fmtNum = (n) => new Intl.NumberFormat("en-IN").format(Number(n) || 0);
const fmtRs = (paise) => {
  if (paise === null || paise === undefined) return "Restricted";
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number(paise) / 100);
};

function Pager({ page, pages, total, onChange }) {
  if (pages <= 1 && !total) return null;
  return (
    <div className="wb-pager">
      <button
        type="button"
        className="secondary small-button"
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
      >
        Previous
      </button>
      <span className="muted">
        Page {page} of {pages} · {fmtNum(total)} records
      </span>
      <button
        type="button"
        className="secondary small-button"
        disabled={page >= pages}
        onClick={() => onChange(page + 1)}
      >
        Next
      </button>
    </div>
  );
}

function BarList({ items, maxValue, unit = "" }) {
  const max = maxValue
    ? Math.max(1, maxValue)
    : Math.max(1, ...items.map((i) => Number(i.count) || 0));
  if (!items.length) return <p className="empty">No data yet.</p>;
  return (
    <div className="wb-bars">
      {items.map((item) => {
        const val = Number(item.count) || 0;
        return (
          <div className="report-chart-line" key={item.label}>
            <span className="report-chart-label">{item.label}</span>
            <progress max={max} value={val} />
            <strong>
              {fmtNum(val)}
              {unit}
            </strong>
          </div>
        );
      })}
    </div>
  );
}

function OverviewTab({ overview, isOwner }) {
  if (!overview) return <p role="status">Loading workbook overview…</p>;
  const { totals, byPayment, byStatus, topDestinations, topConsignors = [], topConsignees = [], dailyTrend, attendanceSummary, finance } =
    overview;
  const maxTrend = Math.max(1, ...dailyTrend.map((d) => Number(d.count) || 0));

  return (
    <>
      <div className="metrics wb-metrics">
        <article className="metric">
          <div className="metric-top">Total bookings</div>
          <strong>{fmtNum(totals.totalBookings)}</strong>
          <small>
            {totals.minDate && totals.maxDate
              ? `${totals.minDate} to ${totals.maxDate}`
              : "Imported register"}
          </small>
        </article>
        <article className="metric">
          <div className="metric-top">Total packages (NAG)</div>
          <strong>{fmtNum(totals.totalNag)}</strong>
          <small>Weight: {fmtNum(totals.totalWeightKg)} kg</small>
        </article>
        <article className="metric">
          <div className="metric-top">Delivered</div>
          <strong>{fmtNum(totals.deliveredCount)}</strong>
          <small>
            {totals.totalBookings
              ? `${Math.round((totals.deliveredCount / totals.totalBookings) * 100)}% completion`
              : "0%"}
          </small>
        </article>
        <article className="metric">
          <div className="metric-top">Pending delivery</div>
          <strong>{fmtNum(totals.pendingCount)}</strong>
          <small>Awaiting delivery confirmation</small>
        </article>
      </div>

      {isOwner && finance && (
        <div className="metrics wb-finance-metrics">
          <article className="metric">
            <div className="metric-top">Booked freight value</div>
            <strong>{fmtRs(finance.bookedAmountPaise)}</strong>
            <small>Owner-only workbook total</small>
          </article>
          <article className="metric">
            <div className="metric-top">Actual received</div>
            <strong>{fmtRs(finance.actualReceivedPaise)}</strong>
            <small>Recorded on delivered bilties</small>
          </article>
          <article className="metric">
            <div className="metric-top">Cash deposits total</div>
            <strong>{fmtRs(finance.totalDepositsPaise)}</strong>
            <small>
              Cash {fmtRs(finance.cashDepositsPaise)} · UPI {fmtRs(finance.upiDepositsPaise)}
            </small>
          </article>
        </div>
      )}

      <div className="analytics">
        <section className="panel">
          <h2>Daily booking volume</h2>
          <p className="muted">Latest {dailyTrend.length} active dates</p>
          {dailyTrend.length ? (
            <div className="chart wb-chart">
              {dailyTrend.map((d) => {
                const h = Math.max(3, (140 * (Number(d.count) || 0)) / maxTrend);
                return (
                  <div className="day" key={d.day} title={`${d.day}: ${d.count} bookings, ${d.nag} NAG`}>
                    <strong>{d.count}</strong>
                    <svg viewBox="0 0 36 150" aria-hidden="true">
                      <rect x="4" width="28" rx="4" y={150 - h} height={h} fill="currentColor" />
                    </svg>
                    <span>{d.day.slice(5)}</span>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="empty">No dated bookings loaded.</p>
          )}
        </section>

        <section className="panel">
          <h2>Payment modes & status</h2>
          <BarList items={byPayment} />
          <hr className="wb-divider" />
          <BarList items={byStatus} />
        </section>
      </div>

      <div className="analytics">
        <section className="panel">
          <h2>Top 12 consignors</h2>
          <p className="muted">By consignment count (From Party)</p>
          <BarList items={topConsignors} />
        </section>
        <section className="panel">
          <h2>Top 12 consignees</h2>
          <p className="muted">By consignment count (To Party)</p>
          <BarList items={topConsignees} />
        </section>
      </div>

      <div className="analytics">
        <section className="panel">
          <h2>Top 12 destinations</h2>
          <p className="muted">By consignment count</p>
          <BarList items={topDestinations} />
        </section>
        <section className="panel">
          <h2>Staff attendance breakdown</h2>
          <p className="muted">From Manager Staff Attendance sheet</p>
          <BarList items={attendanceSummary} />
        </section>
      </div>
    </>
  );
}

function BookingsTab({ isOwner, revision }) {
  const [filters, setFilters] = useState({
    q: "",
    paymentType: "",
    deliveryStatus: "",
    dateFrom: "",
    dateTo: "",
  });
  const [applied, setApplied] = useState(filters);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");

  useEffect(()=>{
    let active=true;setErr("");setData(null);
    const qs=new URLSearchParams({page:String(page),limit:"40"});
    for(const [k,v] of Object.entries(applied))if(v)qs.set(k,v);
    api("workbook/bookings?"+qs).then(d=>{if(active)setData(d);},e=>{if(active)setErr(e.message);});
    return ()=>{active=false;};
  },[applied,page,revision]);

  function onSubmit(e) {
    e.preventDefault();
    setPage(1);
    setApplied({ ...filters });
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>To-Pay Bookings Register</h2>
          <p className="muted">
            Complete extracted booking rows. CREDIT monetary amounts are Owner-only.
          </p>
        </div>
      </div>
      <form className="booking-filters wb-filters" onSubmit={onSubmit}>
        <label>
          Search
          <input
            placeholder="Bilty, party, destination, ID…"
            value={filters.q}
            onChange={(e) => setFilters({ ...filters, q: e.target.value })}
          />
        </label>
        <label>
          Payment Type
          <select
            value={filters.paymentType}
            onChange={(e) => setFilters({ ...filters, paymentType: e.target.value })}
          >
            <option value="">All</option>
            <option>TO-PAY</option>
            <option>PAID</option>
            <option>CREDIT</option>
            <option>COURIER</option>
          </select>
        </label>
        <label>
          Status
          <select
            value={filters.deliveryStatus}
            onChange={(e) => setFilters({ ...filters, deliveryStatus: e.target.value })}
          >
            <option value="">All</option>
            <option>Delivered</option>
            <option>Pending</option>
          </select>
        </label>
        <label>
          From Date
          <input
            type="date"
            value={filters.dateFrom}
            onChange={(e) => setFilters({ ...filters, dateFrom: e.target.value })}
          />
        </label>
        <label>
          To Date
          <input
            type="date"
            value={filters.dateTo}
            onChange={(e) => setFilters({ ...filters, dateTo: e.target.value })}
          />
        </label>
        <div className="booking-filter-actions">
          <button type="submit" className="primary small-button">
            Apply
          </button>
          <button
            type="button"
            className="secondary small-button"
            onClick={() => {
              const empty = { q: "", paymentType: "", deliveryStatus: "", dateFrom: "", dateTo: "" };
              setFilters(empty);
              setApplied(empty);
              setPage(1);
            }}
          >
            Reset
          </button>
        </div>
      </form>
      {err && <p className="error" role="alert">{err}</p>}
      {!data ? (
        <p role="status">Loading bookings…</p>
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Bilty</th>
                  <th>From Party</th>
                  <th>To Party</th>
                  <th>Destination</th>
                  <th>NAG</th>
                  <th>Weight kg</th>
                  <th>Type</th>
                  {isOwner && <th>Amount</th>}
                  <th>Status</th>
                  <th>Booked By</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.booking_id}>
                    <td>{r.booking_date}</td>
                    <td><strong>{r.bilty_no}</strong></td>
                    <td>{r.from_party}</td>
                    <td>{r.to_party || "—"}</td>
                    <td>{r.destination}</td>
                    <td>{r.nag}</td>
                    <td>{r.weight_kg}</td>
                    <td>
                      <span className="wb-chip">{r.payment_type}</span>
                    </td>
                    {isOwner && <td>{fmtRs(r.amount_paise)}</td>}
                    <td>
                      <span
                        className={
                          "record-status " +
                          (r.delivery_status === "Delivered" ? "is-active" : "is-inactive")
                        }
                      >
                        {r.delivery_status || "Pending"}
                      </span>
                    </td>
                    <td>{r.booked_by || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!data.rows.length && <p className="empty">No matching bookings found.</p>}
          <Pager page={data.page} pages={data.pages} total={data.total} onChange={setPage} />
        </>
      )}
    </section>
  );
}

function RoutesTab({revision}) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let active=true;setErr("");
    api("workbook/routes").then(d=>{if(active)setData(d);},e=>{if(active)setErr(e.message);});
    return ()=>{active=false;};
  }, [revision]);
  if (err) return <p className="error" role="alert">{err}</p>;
  if (!data) return <p role="status">Loading routes & GPS…</p>;
  return (
    <div className="wb-stack">
      <section className="panel">
        <h2>Vehicle GPS snapshots</h2>
        <p className="muted">Latest imported vehicle positions and route checkpoints</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Vehicle</th>
                <th>Route</th>
                <th>Last Known Location</th>
                <th>Speed</th>
                <th>Status</th>
                <th>Updated (IST)</th>
              </tr>
            </thead>
            <tbody>
              {data.gps.map((g) => (
                <tr key={g.id}>
                  <td><strong>{g.vehicle_no}</strong></td>
                  <td>{g.route}</td>
                  <td className="wb-wrap-cell">{g.last_location}</td>
                  <td>{g.speed_kmph} km/h</td>
                  <td className="wb-wrap-cell">{g.gps_status}</td>
                  <td>{g.gps_updated_ist}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel">
        <h2>Route mapping ({data.routes.length})</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Destination</th>
                <th>Canonical</th>
                <th>Route</th>
                <th>Vehicle</th>
                <th>GPS Tracking</th>
              </tr>
            </thead>
            <tbody>
              {data.routes.map((r) => (
                <tr key={r.destination}>
                  <td><strong>{r.destination}</strong></td>
                  <td>{r.canonical_destination}</td>
                  <td>{r.route}</td>
                  <td>{r.route_vehicle || "—"}</td>
                  <td>{r.gps_tracking || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function AttendanceTab({revision}) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [day, setDay] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    const qs = new URLSearchParams({ page: String(page), limit: "40" });
    if (q) qs.set("q", q);
    if (status) qs.set("status", status);
    if (day) qs.set("day", day);
    let active=true;setErr("");setData(null);
    api("workbook/attendance?" + qs.toString()).then(d=>{if(active)setData(d);},e=>{if(active)setErr(e.message);});
    return ()=>{active=false;};
  }, [q, status, day, page,revision]);

  return (
    <section className="panel">
      <h2>Staff attendance archive</h2>
      <div className="master-toolbar wb-toolbar">
        <label className="search-label">
          Staff / Route
          <input
            placeholder="Filter by name or route…"
            value={q}
            onChange={(e) => { setQ(e.target.value); setPage(1); }}
          />
        </label>
        <label>
          Status
          <input
            placeholder="Present, Leave…"
            value={status}
            onChange={(e) => { setStatus(e.target.value); setPage(1); }}
          />
        </label>
        <label>
          Date
          <input
            type="date"
            value={day}
            onChange={(e) => { setDay(e.target.value); setPage(1); }}
          />
        </label>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      {!data ? (
        <p role="status">Loading attendance…</p>
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Staff Name</th>
                  <th>Status</th>
                  <th>Route</th>
                  <th>Opening</th>
                  <th>Closing</th>
                  <th>Remark</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.attendance_id}>
                    <td>{r.day}</td>
                    <td><strong>{r.staff_name}</strong></td>
                    <td>
                      <span
                        className={
                          r.status === "Absent"
                            ? "attendance-absent"
                            : /leave/i.test(r.status)
                              ? "attendance-leave"
                              : "record-status is-active"
                        }
                      >
                        {r.status || "—"}
                      </span>
                    </td>
                    <td>{r.route || "—"}</td>
                    <td>{r.opening_time || "—"}</td>
                    <td>{r.closing_time || "—"}</td>
                    <td className="wb-wrap-cell">{r.remark || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={data.page} pages={data.pages} total={data.total} onChange={setPage} />
        </>
      )}
    </section>
  );
}

function FinanceTab({revision}) {
  const [rates, setRates] = useState(null);
  const [deposits, setDeposits] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let active=true;setErr("");
    Promise.all([api("workbook/rates"), api("workbook/deposits")])
      .then(([r, d]) => {
        if(active){setRates(r);setDeposits(d);}
      })
      .catch((e) => {if(active)setErr(e.message);});
    return ()=>{active=false;};
  }, [revision]);
  if (err) return <p className="error" role="alert">{err}</p>;
  if (!rates || !deposits) return <p role="status">Loading rates & deposits…</p>;
  return (
    <div className="wb-stack">
      <section className="panel">
        <h2>Staff cash deposits ({deposits.total})</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Hisaab Date</th>
                <th>Payment Date</th>
                <th>Staff Email</th>
                <th>Total Cash</th>
                <th>Paid Total</th>
                <th>Cash</th>
                <th>UPI</th>
                <th>Received By</th>
              </tr>
            </thead>
            <tbody>
              {deposits.rows.map((d) => (
                <tr key={d.deposit_id}>
                  <td>{d.hisaab_date}</td>
                  <td>{d.payment_date}</td>
                  <td>{d.staff_email}</td>
                  <td>{fmtRs(d.total_cash_paise)}</td>
                  <td><strong>{fmtRs(d.pay_paise)}</strong></td>
                  <td>{fmtRs(d.pay_cash_paise)}</td>
                  <td>{fmtRs(d.pay_upi_paise)}</td>
                  <td>{d.pay_person}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel">
        <h2>Billing rates & courier minimum charges ({rates.total})</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Source Sheet</th>
                <th>Type</th>
                <th>Party Name</th>
                <th>Location</th>
                <th>Rate / Unit</th>
                <th>Min Freight</th>
              </tr>
            </thead>
            <tbody>
              {rates.rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.source_sheet}</td>
                  <td><span className="wb-chip">{r.party_type}</span></td>
                  <td><strong>{r.party_name}</strong></td>
                  <td>{r.location}</td>
                  <td>{r.rate_paise ? fmtRs(r.rate_paise) : "—"}</td>
                  <td>{r.min_freight_paise ? fmtRs(r.min_freight_paise) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function SheetsTab({revision}) {
  const [sheets, setSheets] = useState([]);
  const [selected, setSelected] = useState("");
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    api("workbook/sheets")
      .then((res) => {
        setSheets(res.sheets);
        if (res.sheets.length && !selected) {
          const preferred =
            res.sheets.find((s) => s.name === "Party Catalog") || res.sheets[0];
          setSelected(preferred.name);
        }
      })
      .catch((e) => setErr(e.message));
  }, []);

  useEffect(() => {
    if (!selected) return;
    setErr("");setDetail(null);let active=true;
    api(`workbook/sheets/${encodeURIComponent(selected)}?page=${page}&limit=30`).then(d=>{if(active)setDetail(d);},e=>{if(active)setErr(e.message);});
    return ()=>{active=false;};
  }, [selected, page,revision]);

  const cols = detail?.sheet?.headers?.length
    ? detail.sheet.headers.slice(0, 12)
    : detail?.rows?.[0]
      ? Object.keys(detail.rows[0]).filter((k) => k !== "rowIndex").slice(0, 12)
      : [];

  return (
    <section className="panel">
      <div className="panel-head wb-sheet-head">
        <div>
          <h2>Workbook sheet archive ({sheets.length} sheets)</h2>
          <p className="muted">Inspect raw rows extracted from any workbook sheet</p>
        </div>
        <label className="wb-sheet-picker">
          <span className="sr-only">Choose sheet</span>
          <select
            value={selected}
            onChange={(e) => {
              setSelected(e.target.value);
              setPage(1);
            }}
          >
            {sheets.map((s) => (
              <option key={s.name} value={s.name}>
                [{String(s.index).padStart(2, "0")}] {s.name} ({s.rowCount} rows)
                {s.isRender ? " · Snapshot" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      {detail && (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  {cols.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {detail.rows.map((r) => (
                  <tr key={r.rowIndex}>
                    <td className="muted">{r.rowIndex}</td>
                    {cols.map((c) => (
                      <td key={c} className="wb-wrap-cell">
                        {r[c] ?? ""}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!detail.rows.length && <p className="empty">No data rows in this sheet.</p>}
          <Pager page={detail.page} pages={detail.pages} total={detail.total} onChange={setPage} />
        </>
      )}
    </section>
  );
}

function ReconciliationTab({revision}) {
  const {data,error,loading}=useData("workbook/reconciliation",revision);
  const [busy,setBusy]=useState(false),[result,setResult]=useState("");
  async function apply(activate) {
    if(busy)return;
    if(!window.confirm(activate?"Activate only verified pending bookings (up to 100 links/records). Historical delivery and financial rows stay on hold. Continue?":"Link exact matching source and live records?"))return;
    setBusy(true);setResult("");
    try{
      const r=await api("workbook/reconciliation",{confirm:true,activate});
      setResult(`Linked ${r.linkedNow} existing records; activated ${r.activatedNow} pending bookings. ${r.onHold} remain held for review.`);
    }catch(e){setResult(e.message);}
    finally{setBusy(false);}
  }
  if(!data)return <p role={error?"alert":"status"}>{error||"Checking database mappings…"}</p>;
  return <section className="panel">
    <h2>Database reconciliation</h2>
    <p className="muted">Source archive stays unchanged. Only exact existing matches or unambiguous pending records can be linked. No delivery, payroll, GST or cash evidence is fabricated.</p>
    {loading&&<p role="status">Refreshing mapping counts…</p>}
    {error&&<p role="alert">{error}</p>}
    <div className="metrics">{[["Source bookings",data.sourceBookings],["Linked",data.linked],["Exact matches",data.exactMatches],["Ready pending",data.readyPending],["Held",data.onHold]].map(([label,n])=><article className="metric" key={label}><div className="metric-top">{label}</div><strong>{fmtNum(n)}</strong></article>)}</div>
    <div className="record-actions"><button className="secondary" disabled={busy||!data.exactMatches} onClick={()=>apply(false)}>Link exact matches</button><button className="primary" disabled={busy||!data.readyPending} onClick={()=>apply(true)}>Activate verified pending bookings</button></div>
    {result&&<p className="notice" role="status">{result}</p>}
    <h3>Review reasons (a booking can have multiple)</h3>
    <div className="table-wrap"><table><thead><tr><th>Reason</th><th>Rows</th></tr></thead><tbody>{Object.entries(data.reasons).map(([reason,n])=><tr key={reason}><td>{reason}</td><td>{fmtNum(n)}</td></tr>)}</tbody></table></div>
    <h3>Screen / database coverage</h3>
    <div className="table-wrap"><table><thead><tr><th>Screen</th><th>Archive table / rows</th><th>Live table / rows</th><th>Mapping rule</th></tr></thead><tbody>{data.domains.map(d=><tr key={d.screen}><td>{d.screen}</td><td>{d.archive} · {fmtNum(d.archiveRows)}</td><td>{d.live} · {fmtNum(d.liveRows)}</td><td>{d.note}</td></tr>)}</tbody></table></div>
  </section>;
}

export default function WorkbookHub({ employee, revision, go }) {
  const isOwner = employee?.role === "owner";
  const canSeed = ["owner", "admin"].includes(employee?.role);
  const canSyncParties = isOwner;
  const [tab, setTab] = useState("overview");
  const [status, setStatus] = useState(null);
  const [overview, setOverview] = useState(null);
  const [err, setErr] = useState("");
  const [syncMsg, setSyncMsg] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [localRev, setLocalRev] = useState(0);
  const effectiveRevision = (revision || 0) + localRev;

  useEffect(()=>{
    let active=true;setErr("");
    Promise.all([api("workbook/status"),api("workbook/overview")]).then(([s,o])=>{if(active){setStatus(s);setOverview(o);}},e=>{if(active)setErr(e.message);});
    return ()=>{active=false;};
  },[effectiveRevision]);

  async function syncParties() {
    setSyncing(true);
    setErr("");
    setSyncMsg("");
    try {
      const res = await api("workbook/sync-parties", {});
      setSyncMsg(
        `Synced parties: ${res.inserted} added, ${res.enriched} enriched, ${res.cityUpdated} cities fixed, ${res.reassigned} branch assignments updated (${fmtNum(res.totalParties)} total).`,
      );
      setLocalRev((r) => r + 1);
    } catch (e) {
      setErr(e.message || "Party sync failed.");
    } finally {
      setSyncing(false);
    }
  }

  async function syncAll() {
    setSyncing(true);
    setErr("");
    setSyncMsg("");
    try {
      const res = await api("workbook/sync-all", {});
      setSyncMsg(
        `Full Workbook → DB Sync complete: ` +
          `Employees +${res.employees?.inserted || 0} (${fmtNum(res.employees?.total)} total), ` +
          `Attendance +${res.attendance?.inserted || 0} (${fmtNum(res.attendance?.totalAttendance)} total), ` +
          `Salary +${res.payroll?.salaryInserted || 0}, ` +
          `Payroll +${res.payroll?.payrollInserted || 0}, ` +
          `Deposits +${res.deposits?.inserted || 0}, ` +
          `Credit Rates +${res.creditRates?.inserted || 0}, ` +
          `Fleet GPS +${res.vehicles?.gpsInserted || 0}, ` +
          `Vendors +${res.vendors?.inserted || 0}, ` +
          `Parties +${res.parties?.inserted || 0}.`,
      );
      setLocalRev((r) => r + 1);
    } catch (e) {
      setErr(e.message || "Full workbook sync failed.");
    } finally {
      setSyncing(false);
    }
  }

  const tabs = [
    ["overview", "Overview"],
    ["bookings", "To-Pay Bookings"],
    ...(isOwner ? [["routes", "Routes & GPS"],["attendance", "Attendance"]] : []),
    ...(isOwner ? [["finance", "Rates & Deposits"]] : []),
    ...(isOwner ? [["reconciliation","DB Reconciliation"],["sheets", "All Sheets Archive"]] : []),
  ];

  return (
    <section id="workbook-hub">
      <div className="heading">
        <div>
          <p className="eyebrow">PRESET WORKBOOK DATA</p>
          <h1>Workbook Data Hub</h1>
          <p className="muted">
            One-time preset import from TimeX To-Pay Booking workbook. Never duplicated on restart.
          </p>
        </div>
        {status?.preset ? (
          <div className="record-actions">
            <span className="record-status is-active wb-lock-badge">
              Preset Locked · {fmtNum(isOwner?status.counts?.archivedRows:status.counts?.bookings)} rows
            </span>
            {canSyncParties && (
              <>
                <button
                  type="button"
                  className="primary"
                  disabled={syncing}
                  onClick={syncAll}
                >
                  {syncing ? "Syncing…" : "Sync All Data → Live DB"}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={syncing}
                  onClick={syncParties}
                >
                  {syncing
                    ? "Syncing…"
                    : status.counts?.missingBookingParties > 0
                      ? `Sync Parties (${fmtNum(status.counts.missingBookingParties)} missing)`
                      : "Sync & Enrich Parties"}
                </button>
              </>
            )}
          </div>
        ) : (
          canSeed && go && (
            <button type="button" className="primary" onClick={() => go("Deploy & Migrations")}>
              Seed Database
            </button>
          )
        )}
      </div>

      {err && <p className="notice" role="alert">{err}</p>}
      {syncMsg && <p className="notice" role="status">{syncMsg}</p>}

      {status && !status.preset && (
        <div className="notice" role="status">
          No workbook preset has been applied yet.{" "}
          {canSeed && go ? (
            <button type="button" className="secondary small-button" onClick={() => go("Deploy & Migrations")}>
              Open One-Time Seed Operation
            </button>
          ) : (
            <span>Ask an Owner to run the one-time seed operation.</span>
          )}
        </div>
      )}

      {status?.preset && (
        <div className="wb-status-strip">
          <span><strong>Source:</strong> {status.sourceFile}</span>
          <span><strong>Sheets:</strong> {status.counts?.sheets}</span>
          <span><strong>Bookings:</strong> {fmtNum(status.counts?.bookings)}</span>
          <span><strong>Parties:</strong> {fmtNum(status.counts?.coreParties)}</span>
          <span><strong>Branches:</strong> {fmtNum(status.counts?.coreBranches)}</span>
          {isOwner && (
            <>
              <span><strong>Live Staff:</strong> {fmtNum(status.counts?.coreEmployees)}</span>
              <span><strong>Live Attendance:</strong> {fmtNum(status.counts?.coreAttendance)}</span>
              <span><strong>Live Payroll:</strong> {fmtNum(status.counts?.corePayroll)}</span>
              <span><strong>Live Deposits:</strong> {fmtNum(status.counts?.coreDeposits)}</span>
              <span><strong>Live Rates:</strong> {fmtNum(status.counts?.coreCreditRates)}</span>
              <span><strong>Live Fleet:</strong> {fmtNum(status.counts?.coreWheelseyeVehicles)}</span>
              <span><strong>Live Vendors:</strong> {fmtNum(status.counts?.coreVendors)}</span>
            </>
          )}
          <span><strong>Applied:</strong> {status.appliedAt?.slice(0, 10)}</span>
        </div>
      )}

      <div className="wb-tabs" role="tablist" aria-label="Workbook views">
        {tabs.map(([id, label]) => (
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

      {tab === "overview" && <OverviewTab overview={overview} isOwner={isOwner} />}
      {tab === "bookings" && <BookingsTab isOwner={isOwner} revision={effectiveRevision}/> }
      {tab === "routes" && isOwner && <RoutesTab revision={effectiveRevision}/>}
      {tab === "attendance" && isOwner && <AttendanceTab revision={effectiveRevision}/>}
      {tab === "finance" && isOwner && <FinanceTab revision={effectiveRevision}/>}
      {tab === "sheets" && isOwner && <SheetsTab revision={effectiveRevision}/>}
      {tab === "reconciliation" && isOwner && <ReconciliationTab revision={effectiveRevision}/>}
    </section>
  );
}
