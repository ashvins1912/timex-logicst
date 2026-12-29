import React, { useEffect, useState, useCallback } from "react";
import { api } from "../api/client";

export default function FleetGpsHub({ employee, revision }) {
  const [tab, setTab] = useState("fleet");
  const [status, setStatus] = useState(null);
  const [checkpoints, setCheckpoints] = useState([]);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const [cfgForm, setCfgForm] = useState({
    enabled: false,
    apiBaseUrl: "https://api.wheelseye.com",
    authMode: "query",
    pollIntervalMinutes: 5,
    geofenceHubName: "TimeX SHAHDOL",
    geofenceLat: 23.2974,
    geofenceLng: 81.3623,
    geofenceRadiusM: 100,
    autoCheckpoint: true,
  });

  const [vehForm, setVehForm] = useState({
    vehicleNo: "",
    deviceId: "",
    deviceType: "GPS Pro",
    route: "",
  });

  const [cpForm, setCpForm] = useState({
    vehicleNo: "",
    eventType: "ARRIVED",
    hubName: "TimeX SHAHDOL",
    route: "",
    evidence: "",
  });

  const [jsonInput, setJsonInput] = useState("");

  const load = useCallback(async () => {
    setErr("");
    try {
      const [s, cp] = await Promise.all([
        api("integrations/wheelseye/status"),
        api("integrations/wheelseye/checkpoints"),
      ]);
      setStatus(s);
      setCheckpoints(cp.rows || []);
      if (s.config) {
        setCfgForm({
          enabled: Boolean(s.config.enabled),
          apiBaseUrl: s.config.api_base_url || "https://api.wheelseye.com",
          authMode: s.config.auth_mode || "query",
          pollIntervalMinutes: s.config.poll_interval_minutes || 5,
          geofenceHubName: s.config.geofence_hub_name || "TimeX SHAHDOL",
          geofenceLat: s.config.geofence_lat ?? 23.2974,
          geofenceLng: s.config.geofence_lng ?? 81.3623,
          geofenceRadiusM: s.config.geofence_radius_m || 100,
          autoCheckpoint: Boolean(s.config.auto_checkpoint),
        });
      }
    } catch (e) {
      setErr(e.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, revision]);

  async function saveConfig(e) {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      await api("integrations/wheelseye/config", cfgForm);
      setMsg("WheelsEye integration settings saved.");
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function triggerSync() {
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      const res = await api("integrations/wheelseye/sync", {});
      if (res.ok) {
        setMsg(
          `Live sync complete: ${res.vehiclesUpdated} vehicles updated, ${res.checkpointsAdded} new checkpoints.`,
        );
      } else {
        setMsg(res.message || "Sync unconfigured.");
      }
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function importWorkbookGps() {
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      const res = await api("integrations/wheelseye/import-workbook", {});
      setMsg(
        `Workbook sync complete: ${res.vehiclesUpdated} vehicles, ${res.checkpointsAdded} checkpoints imported.`,
      );
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveVehicle(e) {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      await api("integrations/wheelseye/vehicles", vehForm);
      setMsg(`Vehicle ${vehForm.vehicleNo.toUpperCase()} mapped.`);
      setVehForm({ vehicleNo: "", deviceId: "", deviceType: "GPS Pro", route: "" });
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function addCheckpoint(e) {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      await api("integrations/wheelseye/checkpoints", cpForm);
      setMsg(`Checkpoint recorded for ${cpForm.vehicleNo.toUpperCase()}.`);
      setCpForm({ ...cpForm, vehicleNo: "", evidence: "" });
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function importJsonSnapshot(e) {
    e.preventDefault();
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      const parsed = JSON.parse(jsonInput);
      const res = await api("integrations/wheelseye/import", parsed);
      setMsg(
        `JSON import complete: ${res.vehiclesUpdated} vehicles, ${res.checkpointsAdded} checkpoints.`,
      );
      setJsonInput("");
      await load();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  const cfg = status?.config;
  const vehicles = status?.vehicles || [];
  const logs = status?.logs || [];

  return (
    <section id="fleet-gps-hub">
      <div className="heading">
        <div>
          <p className="eyebrow">OWNER / ADMIN TELEMETRY</p>
          <h1>Fleet &amp; WheelsEye GPS</h1>
          <p className="muted">
            Configure WheelsEye (Wheels On Eyes) integration, geofence hub checkpoints, and vehicle route tracking.
          </p>
        </div>
        <div className="wb-head-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={importWorkbookGps}
          >
            Sync Workbook GPS
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={triggerSync}
          >
            Sync WheelsEye Live
          </button>
        </div>
      </div>

      {msg && <p className="master-message" role="status">{msg}</p>}
      {err && <p className="master-message error-message" role="alert">{err}</p>}

      {cfg && (
        <div className="wb-status-strip">
          <span>
            <strong>Integration:</strong>{" "}
            <span className={"record-status " + (cfg.enabled ? "is-active" : "is-inactive")}>
              {cfg.enabled ? "Enabled" : "Disabled"}
            </span>
          </span>
          <span>
            <strong>API Token:</strong>{" "}
            {cfg.tokenConfigured ? "Configured (env)" : "Missing TIMEX_WHEELSEYE_API_TOKEN"}
          </span>
          <span>
            <strong>Webhook:</strong>{" "}
            {cfg.webhookConfigured ? "Configured" : "Not set"}
          </span>
          <span>
            <strong>Hub Geofence:</strong> {cfg.geofence_hub_name} ({cfg.geofence_radius_m} m)
          </span>
          <span>
            <strong>Last Sync:</strong> {cfg.last_sync_status}
          </span>
        </div>
      )}

      <div className="wb-tabs" role="tablist" aria-label="Fleet GPS sections">
        {[
          ["fleet", `Live Fleet (${vehicles.length})`],
          ["checkpoints", `Checkpoints (${checkpoints.length})`],
          ["settings", "Integration Settings"],
          ["import", "Mapping & Import"],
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

      {tab === "fleet" && (
        <section className="panel">
          <h2>Tracked Fleet Vehicles</h2>
          <p className="muted">
            Coordinates, speeds, hub distance, and status synced from WheelsEye API, webhook, or workbook snapshots.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Vehicle No</th>
                  <th>Device</th>
                  <th>Route</th>
                  <th>Speed</th>
                  <th>Hub Distance</th>
                  <th>Last Known Location</th>
                  <th>Status</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {vehicles.map((v) => (
                  <tr key={v.vehicle_no}>
                    <td>
                      <strong>{v.vehicle_no}</strong>
                      {v.core_branch && <div className="muted">{v.core_branch}</div>}
                    </td>
                    <td>{v.device_type}</td>
                    <td>{v.route || "—"}</td>
                    <td>{v.speed_kmph} km/h</td>
                    <td>{v.hub_distance_m !== null ? `${v.hub_distance_m} m` : "—"}</td>
                    <td className="wb-wrap-cell">{v.last_location || "—"}</td>
                    <td className="wb-wrap-cell">{v.gps_status || "—"}</td>
                    <td><span className="wb-chip">{v.source}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!vehicles.length && (
            <p className="empty">
              No tracked vehicles yet. Click &ldquo;Sync Workbook GPS&rdquo; above or map a vehicle under &ldquo;Mapping &amp; Import&rdquo;.
            </p>
          )}
        </section>
      )}

      {tab === "checkpoints" && (
        <div className="wb-stack">
          <section className="panel">
            <h2>Record Manual Checkpoint</h2>
            <form className="form-grid" onSubmit={addCheckpoint}>
              <label>
                Vehicle No
                <input
                  required
                  placeholder="MP18ZJ5604"
                  value={cpForm.vehicleNo}
                  onChange={(e) => setCpForm({ ...cpForm, vehicleNo: e.target.value })}
                />
              </label>
              <label>
                Event Type
                <select
                  value={cpForm.eventType}
                  onChange={(e) => setCpForm({ ...cpForm, eventType: e.target.value })}
                >
                  <option>ARRIVED</option>
                  <option>ENTRY</option>
                  <option>EXIT</option>
                  <option>STOP</option>
                  <option>MOVING</option>
                </select>
              </label>
              <label>
                Hub Name
                <input
                  value={cpForm.hubName}
                  onChange={(e) => setCpForm({ ...cpForm, hubName: e.target.value })}
                />
              </label>
              <label>
                Route
                <input
                  placeholder="Waidhan Route"
                  value={cpForm.route}
                  onChange={(e) => setCpForm({ ...cpForm, route: e.target.value })}
                />
              </label>
              <label>
                Evidence / Note
                <input
                  placeholder="Geofence report or driver confirmation"
                  value={cpForm.evidence}
                  onChange={(e) => setCpForm({ ...cpForm, evidence: e.target.value })}
                />
              </label>
              <div className="form-actions">
                <button type="submit" className="primary" disabled={busy}>
                  Add Checkpoint
                </button>
              </div>
            </form>
          </section>

          <section className="panel">
            <h2>Geofence Entry / Exit Log</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Time (IST)</th>
                    <th>Vehicle</th>
                    <th>Event</th>
                    <th>Hub</th>
                    <th>Distance</th>
                    <th>Route</th>
                    <th>Evidence</th>
                  </tr>
                </thead>
                <tbody>
                  {checkpoints.map((cp) => (
                    <tr key={cp.id}>
                      <td>{cp.event_time_ist}</td>
                      <td><strong>{cp.vehicle_no}</strong></td>
                      <td><span className="wb-chip">{cp.event_type}</span></td>
                      <td>{cp.hub_name}</td>
                      <td>{cp.distance_m !== null ? `${cp.distance_m} m` : "—"}</td>
                      <td>{cp.route || "—"}</td>
                      <td className="wb-wrap-cell">{cp.evidence}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!checkpoints.length && <p className="empty">No checkpoints recorded yet.</p>}
          </section>
        </div>
      )}

      {tab === "settings" && (
        <div className="wb-stack">
          <section className="panel">
            <h2>WheelsEye API Configuration</h2>
            <p className="muted">
              API secrets are read exclusively from server environment variables (<code>TIMEX_WHEELSEYE_API_TOKEN</code> and <code>TIMEX_WHEELSEYE_WEBHOOK_TOKEN</code>) and never stored in browser state.
            </p>
            <form className="form-grid" onSubmit={saveConfig}>
              <label className="wb-check">
                <input
                  type="checkbox"
                  checked={cfgForm.enabled}
                  onChange={(e) => setCfgForm({ ...cfgForm, enabled: e.target.checked })}
                />
                Enable WheelsEye Integration
              </label>
              <label>
                API Base URL (HTTPS)
                <input
                  required
                  type="url"
                  value={cfgForm.apiBaseUrl}
                  onChange={(e) => setCfgForm({ ...cfgForm, apiBaseUrl: e.target.value })}
                />
              </label>
              <label>
                Auth Mode
                <select
                  value={cfgForm.authMode}
                  onChange={(e) => setCfgForm({ ...cfgForm, authMode: e.target.value })}
                >
                  <option value="query">Query accessToken (WheelsEye standard)</option>
                  <option value="bearer">Authorization: Bearer token</option>
                </select>
              </label>
              <label>
                Poll Interval (minutes)
                <input
                  type="number"
                  min="1"
                  max="1440"
                  value={cfgForm.pollIntervalMinutes}
                  onChange={(e) =>
                    setCfgForm({ ...cfgForm, pollIntervalMinutes: Number(e.target.value) })
                  }
                />
              </label>
              <label>
                Hub Geofence Name
                <input
                  value={cfgForm.geofenceHubName}
                  onChange={(e) =>
                    setCfgForm({ ...cfgForm, geofenceHubName: e.target.value })
                  }
                />
              </label>
              <label>
                Hub Radius (meters)
                <input
                  type="number"
                  min="25"
                  max="50000"
                  value={cfgForm.geofenceRadiusM}
                  onChange={(e) =>
                    setCfgForm({ ...cfgForm, geofenceRadiusM: Number(e.target.value) })
                  }
                />
              </label>
              <label>
                Hub Latitude
                <input
                  type="number"
                  step="any"
                  value={cfgForm.geofenceLat}
                  onChange={(e) =>
                    setCfgForm({ ...cfgForm, geofenceLat: Number(e.target.value) })
                  }
                />
              </label>
              <label>
                Hub Longitude
                <input
                  type="number"
                  step="any"
                  value={cfgForm.geofenceLng}
                  onChange={(e) =>
                    setCfgForm({ ...cfgForm, geofenceLng: Number(e.target.value) })
                  }
                />
              </label>
              <label className="wb-check">
                <input
                  type="checkbox"
                  checked={cfgForm.autoCheckpoint}
                  onChange={(e) =>
                    setCfgForm({ ...cfgForm, autoCheckpoint: e.target.checked })
                  }
                />
                Auto-record hub geofence ENTRY checkpoints
              </label>
              <div className="form-actions">
                <button type="submit" className="primary" disabled={busy}>
                  Save Settings
                </button>
              </div>
            </form>
          </section>

          <section className="panel">
            <h2>Recent Sync Activity</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Trigger</th>
                    <th>Status</th>
                    <th>Vehicles</th>
                    <th>Checkpoints</th>
                    <th>Message</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((l) => (
                    <tr key={l.id}>
                      <td>{l.occurred_at?.slice(0, 19).replace("T", " ")}</td>
                      <td>{l.trigger_type}</td>
                      <td><span className="wb-chip">{l.status}</span></td>
                      <td>{l.vehicles_updated}</td>
                      <td>{l.checkpoints_added}</td>
                      <td className="wb-wrap-cell">{l.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!logs.length && <p className="empty">No sync logs yet.</p>}
          </section>
        </div>
      )}

      {tab === "import" && (
        <div className="wb-stack">
          <section className="panel">
            <h2>Map Vehicle to WheelsEye Device</h2>
            <form className="form-grid" onSubmit={saveVehicle}>
              <label>
                Vehicle No
                <input
                  required
                  placeholder="MP20XF8741"
                  value={vehForm.vehicleNo}
                  onChange={(e) => setVehForm({ ...vehForm, vehicleNo: e.target.value })}
                />
              </label>
              <label>
                WheelsEye Device ID
                <input
                  placeholder="Optional hardware ID"
                  value={vehForm.deviceId}
                  onChange={(e) => setVehForm({ ...vehForm, deviceId: e.target.value })}
                />
              </label>
              <label>
                Device Type
                <select
                  value={vehForm.deviceType}
                  onChange={(e) => setVehForm({ ...vehForm, deviceType: e.target.value })}
                >
                  <option>GPS Pro</option>
                  <option>Dashcam GPS</option>
                  <option>GPS</option>
                </select>
              </label>
              <label>
                Assigned Route
                <input
                  placeholder="Jabalpur Route"
                  value={vehForm.route}
                  onChange={(e) => setVehForm({ ...vehForm, route: e.target.value })}
                />
              </label>
              <div className="form-actions">
                <button type="submit" className="primary" disabled={busy}>
                  Save Mapping
                </button>
              </div>
            </form>
          </section>

          <section className="panel">
            <h2>Import Telemetry JSON Snapshot</h2>
            <p className="muted">
              Paste a JSON object with <code>{`{"vehicles": [...], "checkpoints": [...]}`}</code> to update positions without live API keys.
            </p>
            <form onSubmit={importJsonSnapshot}>
              <textarea
                className="wb-textarea"
                rows="6"
                placeholder='{"vehicles":[{"vehicleNo":"MP20XF8741","lat":23.16,"lng":79.93,"speed":0,"location":"Jabalpur Hub"}]}'
                value={jsonInput}
                onChange={(e) => setJsonInput(e.target.value)}
                required
              />
              <div className="form-actions">
                <button type="submit" className="primary" disabled={busy}>
                  Import Snapshot
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}
