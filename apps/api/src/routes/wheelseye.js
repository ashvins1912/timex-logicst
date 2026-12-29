import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { securityAudit } from "./security.js";

const fail = (status, message) => Object.assign(new Error(message), { status });

const ENC_PREFIX = "enc:v1:";

function deriveKey(secretInput) {
  const material =
    secretInput ||
    process.env.TIMEX_WHEELSEYE_KEY ||
    process.env.TIMEX_OTP_SECRET ||
    process.env.TIMEX_BACKUP_KEY ||
    "timex-dev-only-wheelseye-key";
  return createHash("sha256").update("timex-wheelseye-v1:" + material).digest();
}

export function encryptSecret(plaintext, secretInput) {
  const value = String(plaintext ?? "").trim();
  if (!value) return "";
  const key = deriveKey(secretInput);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${ct.toString("base64")}`;
}

export function decryptSecret(stored, secretInput) {
  if (typeof stored !== "string" || !stored.startsWith(ENC_PREFIX)) return "";
  try {
    const parts = stored.slice(ENC_PREFIX.length).split(":");
    if (parts.length !== 3) return "";
    const [ivB64, tagB64, ctB64] = parts;
    const key = deriveKey(secretInput);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(ivB64, "base64"),
    );
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const pt = Buffer.concat([
      decipher.update(Buffer.from(ctB64, "base64")),
      decipher.final(),
    ]);
    return pt.toString("utf8");
  } catch {
    return "";
  }
}

function maskSecret(val) {
  const s = String(val ?? "").trim();
  if (!s) return "";
  if (s.length <= 4) return "••••";
  return "••••" + s.slice(-4);
}

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function parseCoords(pos) {
  if (typeof pos !== "string") return { lat: null, lng: null };
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(pos);
  if (!m) return { lat: null, lng: null };
  const lat = Number(m[1]),
    lng = Number(m[2]);
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180)
    return { lat: null, lng: null };
  return { lat, lng };
}

function normalizeVehicleNo(raw) {
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .slice(0, 40);
}

function isPrivateOrLocalHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "metadata.google.internal" ||
    h === "::" ||
    h === "::1"
  ) {
    return true;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [, a, b] = v4.map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (h.includes(":")) {
    const clean = h.split("%")[0];
    if (clean.startsWith("fe80:") || clean.startsWith("fc") || clean.startsWith("fd")) {
      return true;
    }
    if (clean.startsWith("::ffff:")) {
      const rest = clean.slice(7);
      const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
      if (hexPair) {
        const hi = parseInt(hexPair[1], 16);
        const lo = parseInt(hexPair[2], 16);
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateOrLocalHost(ipv4);
      }
      return isPrivateOrLocalHost(rest);
    }
  }
  return false;
}

function safeHttpsBase(raw) {
  const s = String(raw ?? "").trim().replace(/\/+$/, "");
  let u;
  try {
    u = new URL(s);
  } catch {
    throw fail(400, "Invalid WheelsEye API base URL.");
  }
  if (u.protocol !== "https:" || u.username || u.password || u.hash) {
    throw fail(400, "WheelsEye API base URL must use HTTPS without credentials.");
  }
  if (isPrivateOrLocalHost(u.hostname)) {
    throw fail(400, "WheelsEye API base URL cannot point to loopback or private network hosts.");
  }
  return u.origin + (u.pathname === "/" ? "" : u.pathname);
}

function getConfig(db) {
  return (
    db.prepare("SELECT * FROM wheelseye_config WHERE id=1").get() || {
      id: 1,
      enabled: 0,
      provider_name: "WheelsEye",
      api_base_url: "https://api.wheelseye.com",
      auth_mode: "query",
      poll_interval_minutes: 5,
      geofence_hub_name: "TimeX SHAHDOL",
      geofence_lat: 23.2974,
      geofence_lng: 81.3623,
      geofence_radius_m: 100,
      auto_checkpoint: 1,
      last_sync_at: "",
      last_sync_status: "never",
      last_sync_message: "",
      api_token_enc: "",
      webhook_token_enc: "",
    }
  );
}

function sanitizeConfigForClient(cfg, secretKey, publicOrigin) {
  const envApi = process.env.TIMEX_WHEELSEYE_API_TOKEN?.trim() || "";
  const uiApi = envApi ? "" : decryptSecret(cfg.api_token_enc, secretKey);
  const envHook = process.env.TIMEX_WHEELSEYE_WEBHOOK_TOKEN?.trim() || "";
  const uiHook = envHook ? "" : decryptSecret(cfg.webhook_token_enc, secretKey);

  const apiVal = envApi || uiApi;
  const hookVal = envHook || uiHook;
  const origin =
    publicOrigin || process.env.TIMEX_PUBLIC_ORIGIN || "";

  const out = { ...cfg };
  delete out.api_token_enc;
  delete out.webhook_token_enc;

  return {
    ...out,
    enabled: Boolean(cfg.enabled),
    auto_checkpoint: Boolean(cfg.auto_checkpoint),
    tokenConfigured: Boolean(apiVal),
    tokenSource: envApi ? "env" : uiApi ? "ui" : "none",
    tokenMasked: apiVal ? maskSecret(apiVal) : "",
    webhookConfigured: Boolean(hookVal && hookVal.length >= 16),
    webhookSource: envHook ? "env" : uiHook ? "ui" : "none",
    webhookMasked: hookVal ? maskSecret(hookVal) : "",
    webhookUrl: origin
      ? origin.replace(/\/+$/, "") + "/api/integrations/wheelseye/webhook"
      : "/api/integrations/wheelseye/webhook",
  };
}

function resolveApiToken(cfg, secretKey) {
  const envApi = process.env.TIMEX_WHEELSEYE_API_TOKEN?.trim();
  if (envApi) return envApi;
  return decryptSecret(cfg.api_token_enc, secretKey);
}

function resolveWebhookToken(cfg, secretKey) {
  const envHook = process.env.TIMEX_WHEELSEYE_WEBHOOK_TOKEN?.trim();
  if (envHook && envHook.length >= 16) return envHook;
  const uiHook = decryptSecret(cfg.webhook_token_enc, secretKey);
  return uiHook && uiHook.length >= 16 ? uiHook : "";
}

function requireAdminOrOwner(employee) {
  if (!["owner", "admin"].includes(employee.role) || employee.must_change_password) {
    throw fail(403, "Owner or Admin access required for WheelsEye integration.");
  }
}

function verifyWebhookAuth(req, cfg, secretKey) {
  const expected = resolveWebhookToken(cfg, secretKey);
  if (!expected) {
    throw fail(503, "WheelsEye webhook token is not configured.");
  }
  const auth = req.headers.authorization || "";
  const supplied = auth.startsWith("Bearer ")
    ? auth.slice(7).trim()
    : String(req.headers["x-wheelseye-token"] || "").trim();
  if (!supplied) throw fail(401, "Missing webhook token.");
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw fail(401, "Invalid webhook token.");
  }
}

function logSync(db, triggerType, actorId, status, vehiclesUpdated, checkpointsAdded, message) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO wheelseye_sync_log(trigger_type, actor_id, status, vehicles_updated, checkpoints_added, message, occurred_at)
     VALUES(?,?,?,?,?,?,?)`,
  ).run(
    triggerType,
    actorId || null,
    status,
    vehiclesUpdated,
    checkpointsAdded,
    String(message || "").slice(0, 500),
    now,
  );
  db.prepare(
    `UPDATE wheelseye_config SET last_sync_at=?, last_sync_status=?, last_sync_message=? WHERE id=1`,
  ).run(now, status, String(message || "").slice(0, 500));
}

function upsertTelemetry(db, cfg, item, source, actorId = null) {
  const vehicleNo = normalizeVehicleNo(
    item.vehicleNo || item.vehicleNumber || item.vehicle_no || item.registration,
  );
  if (!vehicleNo) return { updated: false, checkpointAdded: false };

  const latRaw = item.lat ?? item.latitude ?? null;
  const lngRaw = item.lng ?? item.longitude ?? null;
  const parsedCoords =
    latRaw !== null && lngRaw !== null
      ? { lat: Number(latRaw), lng: Number(lngRaw) }
      : parseCoords(item.mapPosition || item.map_position || "");
  const lat = Number.isFinite(parsedCoords.lat) ? parsedCoords.lat : null;
  const lng = Number.isFinite(parsedCoords.lng) ? parsedCoords.lng : null;

  const speed = Number.isFinite(Number(item.speed ?? item.speed_kmph))
    ? Number(item.speed ?? item.speed_kmph)
    : 0;
  const location = String(
    item.location || item.lastLocation || item.last_location || item.address || "",
  )
    .trim()
    .slice(0, 400);
  const status = String(
    item.status || item.gpsStatus || item.gps_status || (speed > 0 ? "Moving" : "Stopped"),
  )
    .trim()
    .slice(0, 200);
  const ignition = String(item.ignition ?? "").trim().slice(0, 32);
  const route = String(item.route || "").trim().slice(0, 120);
  const deviceId = String(item.deviceId || item.device_id || "").trim().slice(0, 80);
  const deviceType = String(item.deviceType || item.device_type || "GPS").trim().slice(0, 40);
  const updatedAt = String(
    item.updatedAt || item.gpsUpdatedIst || item.gps_updated_at || new Date().toISOString(),
  )
    .trim()
    .slice(0, 80);
  const now = new Date().toISOString();

  const linkedVehicle = db
    .prepare("SELECT id FROM vehicles WHERE REPLACE(UPPER(registration),' ','')=?")
    .get(vehicleNo.replace(/-/g, ""));

  db.prepare(
    `INSERT INTO wheelseye_vehicles(
       vehicle_no, device_id, device_type, route, vehicle_id, active,
       last_lat, last_lng, last_location, speed_kmph, ignition, gps_status,
       gps_updated_at, synced_at, source
     ) VALUES(?,?,?,?,?,1,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(vehicle_no) DO UPDATE SET
       device_id=CASE WHEN excluded.device_id<>'' THEN excluded.device_id ELSE wheelseye_vehicles.device_id END,
       device_type=CASE WHEN excluded.device_type<>'' THEN excluded.device_type ELSE wheelseye_vehicles.device_type END,
       route=CASE WHEN excluded.route<>'' THEN excluded.route ELSE wheelseye_vehicles.route END,
       vehicle_id=COALESCE(excluded.vehicle_id, wheelseye_vehicles.vehicle_id),
       last_lat=COALESCE(excluded.last_lat, wheelseye_vehicles.last_lat),
       last_lng=COALESCE(excluded.last_lng, wheelseye_vehicles.last_lng),
       last_location=CASE WHEN excluded.last_location<>'' THEN excluded.last_location ELSE wheelseye_vehicles.last_location END,
       speed_kmph=excluded.speed_kmph,
       ignition=CASE WHEN excluded.ignition<>'' THEN excluded.ignition ELSE wheelseye_vehicles.ignition END,
       gps_status=excluded.gps_status,
       gps_updated_at=excluded.gps_updated_at,
       synced_at=excluded.synced_at,
       source=excluded.source`,
  ).run(
    vehicleNo,
    deviceId,
    deviceType,
    route,
    linkedVehicle?.id ?? null,
    lat,
    lng,
    location,
    speed,
    ignition,
    status,
    updatedAt,
    now,
    source,
  );

  let checkpointAdded = false;
  if (cfg.auto_checkpoint && lat !== null && lng !== null) {
    const distance = haversineMeters(lat, lng, cfg.geofence_lat, cfg.geofence_lng);
    if (distance <= Number(cfg.geofence_radius_m || 100)) {
      db.prepare(
        `INSERT INTO wheelseye_checkpoints(
           vehicle_no, hub_name, event_type, event_time_ist, lat, lng,
           distance_m, route, evidence, booking_date, recorded_by, created_at
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        vehicleNo,
        cfg.geofence_hub_name,
        "ENTRY",
        updatedAt,
        lat,
        lng,
        distance,
        route,
        `Auto geofence (${distance} m within ${cfg.geofence_radius_m} m radius via ${source})`,
        now.slice(0, 10),
        actorId,
        now,
      );
      checkpointAdded = true;
    }
  }
  return { updated: true, checkpointAdded };
}

export async function wheelseyeWebhookRoute(db, req, payload, { secretKey } = {}) {
  const cfg = getConfig(db);
  verifyWebhookAuth(req, cfg, secretKey);
  const items = Array.isArray(payload?.vehicles)
    ? payload.vehicles
    : Array.isArray(payload?.data?.list)
      ? payload.data.list
      : payload?.vehicleNo || payload?.vehicleNumber
        ? [payload]
        : [];
  if (!items.length) throw fail(400, "No telemetry vehicle records supplied.");
  if (items.length > 200) throw fail(413, "Maximum 200 telemetry items per webhook call.");

  let updated = 0;
  let checkpoints = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const item of items) {
      const res = upsertTelemetry(db, cfg, item, "webhook", null);
      if (res.updated) updated++;
      if (res.checkpointAdded) checkpoints++;
    }
    logSync(db, "webhook", null, "success", updated, checkpoints, `Webhook synced ${updated} vehicles.`);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { ok: true, vehiclesUpdated: updated, checkpointsAdded: checkpoints };
}

export function wheelseyeRoutes(
  db,
  employee,
  method,
  path,
  url,
  payload,
  fetchFn = fetch,
  { secretKey, publicOrigin } = {},
) {
  if (!path.startsWith("/api/integrations/wheelseye")) return undefined;
  requireAdminOrOwner(employee);

  const cfg = getConfig(db);

  // Status & live fleet snapshot (secrets never returned)
  if (method === "GET" && path === "/api/integrations/wheelseye/status") {
    const vehicles = db
      .prepare(
        `SELECT w.*, v.registration AS core_registration, b.name AS core_branch
         FROM wheelseye_vehicles w
         LEFT JOIN vehicles v ON v.id=w.vehicle_id
         LEFT JOIN branches b ON b.id=v.branch_id
         ORDER BY w.vehicle_no`,
      )
      .all()
      .map((v) => ({
        ...v,
        hub_distance_m:
          v.last_lat !== null && v.last_lng !== null
            ? haversineMeters(v.last_lat, v.last_lng, cfg.geofence_lat, cfg.geofence_lng)
            : null,
      }));
    const checkpointsCount = Number(
      db.prepare("SELECT COUNT(*) AS n FROM wheelseye_checkpoints").get()?.n || 0,
    );
    const logs = db
      .prepare("SELECT * FROM wheelseye_sync_log ORDER BY id DESC LIMIT 15")
      .all();
    return {
      config: sanitizeConfigForClient(cfg, secretKey, publicOrigin),
      vehicles,
      checkpointsCount,
      logs,
    };
  }

  // Instant enable / disable toggle
  if (method === "POST" && path === "/api/integrations/wheelseye/toggle") {
    const enabled = payload?.enabled ? 1 : 0;
    const now = new Date().toISOString();
    db.prepare("UPDATE wheelseye_config SET enabled=?, updated_by=?, updated_at=? WHERE id=1").run(
      enabled,
      employee.id,
      now,
    );
    securityAudit(db, employee.id, enabled ? "wheelseye_enabled" : "wheelseye_disabled", "wheelseye");
    return {
      ok: true,
      enabled: Boolean(enabled),
      config: sanitizeConfigForClient(getConfig(db), secretKey, publicOrigin),
    };
  }

  // Dedicated write-only encrypted credentials management from UI
  if (method === "POST" && path === "/api/integrations/wheelseye/credentials") {
    const now = new Date().toISOString();
    let generatedWebhookToken = null;
    const actions = [];

    if (payload?.clearApiToken === true) {
      db.prepare("UPDATE wheelseye_config SET api_token_enc='', updated_by=?, updated_at=? WHERE id=1").run(
        employee.id,
        now,
      );
      actions.push("api_token_cleared");
    } else if (typeof payload?.apiToken === "string" && payload.apiToken.trim()) {
      const token = payload.apiToken.trim();
      if (token.length < 6 || token.length > 1024) {
        throw fail(400, "API token must be between 6 and 1024 characters.");
      }
      db.prepare("UPDATE wheelseye_config SET api_token_enc=?, updated_by=?, updated_at=? WHERE id=1").run(
        encryptSecret(token, secretKey),
        employee.id,
        now,
      );
      actions.push("api_token_saved");
    }

    if (payload?.clearWebhookToken === true) {
      db.prepare("UPDATE wheelseye_config SET webhook_token_enc='', updated_by=?, updated_at=? WHERE id=1").run(
        employee.id,
        now,
      );
      actions.push("webhook_token_cleared");
    } else if (payload?.generateWebhookToken === true) {
      generatedWebhookToken = randomBytes(24).toString("hex");
      db.prepare("UPDATE wheelseye_config SET webhook_token_enc=?, updated_by=?, updated_at=? WHERE id=1").run(
        encryptSecret(generatedWebhookToken, secretKey),
        employee.id,
        now,
      );
      actions.push("webhook_token_generated");
    } else if (typeof payload?.webhookToken === "string" && payload.webhookToken.trim()) {
      const wh = payload.webhookToken.trim();
      if (wh.length < 16 || wh.length > 512) {
        throw fail(400, "Webhook secret token must be at least 16 characters.");
      }
      db.prepare("UPDATE wheelseye_config SET webhook_token_enc=?, updated_by=?, updated_at=? WHERE id=1").run(
        encryptSecret(wh, secretKey),
        employee.id,
        now,
      );
      actions.push("webhook_token_saved");
    }

    if (!actions.length) {
      throw fail(400, "Enter an API token, webhook token, generate, or clear action.");
    }
    securityAudit(db, employee.id, "wheelseye_credentials", actions.join(","));
    return {
      ok: true,
      actions,
      ...(generatedWebhookToken ? { generatedWebhookToken } : {}),
      config: sanitizeConfigForClient(getConfig(db), secretKey, publicOrigin),
    };
  }

  // Save config (Owner/Admin) — also supports updating geofence, URL, auth mode & optional tokens
  if (method === "POST" && path === "/api/integrations/wheelseye/config") {
    const enabled = payload.enabled ? 1 : 0;
    const baseUrl = safeHttpsBase(payload.apiBaseUrl || cfg.api_base_url);
    const authMode = payload.authMode === "bearer" ? "bearer" : "query";
    const pollMinutes = Math.max(
      1,
      Math.min(1440, Math.trunc(Number(payload.pollIntervalMinutes) || 5)),
    );
    const hubName = String(payload.geofenceHubName || cfg.geofence_hub_name)
      .trim()
      .slice(0, 120);
    const lat = Number(payload.geofenceLat ?? cfg.geofence_lat);
    const lng = Number(payload.geofenceLng ?? cfg.geofence_lng);
    if (
      !Number.isFinite(lat) ||
      lat < -90 ||
      lat > 90 ||
      !Number.isFinite(lng) ||
      lng < -180 ||
      lng > 180
    ) {
      throw fail(400, "Valid geofence latitude and longitude are required.");
    }
    const radius = Math.max(
      25,
      Math.min(50000, Math.trunc(Number(payload.geofenceRadiusM) || 100)),
    );
    const autoCp = payload.autoCheckpoint === false ? 0 : 1;
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE wheelseye_config SET
         enabled=?, api_base_url=?, auth_mode=?, poll_interval_minutes=?,
         geofence_hub_name=?, geofence_lat=?, geofence_lng=?, geofence_radius_m=?,
         auto_checkpoint=?, updated_by=?, updated_at=?
       WHERE id=1`,
    ).run(enabled, baseUrl, authMode, pollMinutes, hubName, lat, lng, radius, autoCp, employee.id, now);

    if (typeof payload.apiToken === "string" && payload.apiToken.trim()) {
      const token = payload.apiToken.trim();
      if (token.length < 6 || token.length > 1024) {
        throw fail(400, "API token must be between 6 and 1024 characters.");
      }
      db.prepare("UPDATE wheelseye_config SET api_token_enc=? WHERE id=1").run(
        encryptSecret(token, secretKey),
      );
    }
    if (typeof payload.webhookToken === "string" && payload.webhookToken.trim()) {
      const wh = payload.webhookToken.trim();
      if (wh.length < 16 || wh.length > 512) {
        throw fail(400, "Webhook secret token must be at least 16 characters.");
      }
      db.prepare("UPDATE wheelseye_config SET webhook_token_enc=? WHERE id=1").run(
        encryptSecret(wh, secretKey),
      );
    }

    securityAudit(db, employee.id, "wheelseye_config_updated", hubName);
    return {
      ok: true,
      config: sanitizeConfigForClient(getConfig(db), secretKey, publicOrigin),
    };
  }

  // Register or update a tracked vehicle mapping
  if (method === "POST" && path === "/api/integrations/wheelseye/vehicles") {
    const vehicleNo = normalizeVehicleNo(payload.vehicleNo);
    if (!vehicleNo) throw fail(400, "Vehicle registration number is required.");
    const deviceId = String(payload.deviceId || "").trim().slice(0, 80);
    const deviceType = String(payload.deviceType || "GPS").trim().slice(0, 40);
    const route = String(payload.route || "").trim().slice(0, 120);
    const active = payload.active === false ? 0 : 1;
    const linked = db
      .prepare("SELECT id FROM vehicles WHERE REPLACE(UPPER(registration),' ','')=?")
      .get(vehicleNo.replace(/-/g, ""));
    db.prepare(
      `INSERT INTO wheelseye_vehicles(vehicle_no, device_id, device_type, route, vehicle_id, active, source, synced_at)
       VALUES(?,?,?,?,?,?,'manual',?)
       ON CONFLICT(vehicle_no) DO UPDATE SET
         device_id=excluded.device_id, device_type=excluded.device_type,
         route=excluded.route, vehicle_id=COALESCE(excluded.vehicle_id, wheelseye_vehicles.vehicle_id),
         active=excluded.active`,
    ).run(
      vehicleNo,
      deviceId,
      deviceType,
      route,
      linked?.id ?? null,
      active,
      new Date().toISOString(),
    );
    securityAudit(db, employee.id, "wheelseye_vehicle_saved", vehicleNo);
    return { ok: true, vehicleNo };
  }

  // Live API Sync from WheelsEye (supports both env and UI-encrypted token)
  if (method === "POST" && path === "/api/integrations/wheelseye/sync") {
    return (async()=>{
    const token = resolveApiToken(cfg, secretKey);
    if (!token) {
      const msg =
        "No WheelsEye API token configured yet. Open Integration Settings → Credentials to add your API token securely.";
      logSync(db, "manual", employee.id, "unconfigured", 0, 0, msg);
      return {
        ok: false,
        status: "unconfigured",
        message: msg,
        vehiclesUpdated: 0,
        checkpointsAdded: 0,
      };
    }

    const targetUrl = new URL(cfg.api_base_url + "/currentLoc");
    const headers = { Accept: "application/json" };
    if (cfg.auth_mode === "bearer") {
      headers.Authorization = `Bearer ${token}`;
    } else {
      targetUrl.searchParams.set("accessToken", token);
    }

    let response;
    try {
      response = await fetchFn(targetUrl.href, {
        method: "GET",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      });
    } catch (err) {
      const msg = `WheelsEye network error: ${err.message}`;
      logSync(db, "manual", employee.id, "failed", 0, 0, msg);
      throw fail(502, msg);
    }
    if (!response.ok) {
      const msg = `WheelsEye API returned HTTP ${response.status}.`;
      logSync(db, "manual", employee.id, "failed", 0, 0, msg);
      throw fail(502, msg);
    }
    const body = await response.json().catch(() => null);
    const list = Array.isArray(body?.data?.list)
      ? body.data.list
      : Array.isArray(body?.list)
        ? body.list
        : Array.isArray(body)
          ? body
          : [];

    let updated = 0;
    let checkpoints = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const item of list) {
        const res = upsertTelemetry(db, cfg, item, "wheelseye-api", employee.id);
        if (res.updated) updated++;
        if (res.checkpointAdded) checkpoints++;
      }
      logSync(
        db,
        "manual",
        employee.id,
        "success",
        updated,
        checkpoints,
        `Synced ${updated} vehicles (${checkpoints} new geofence checkpoints).`,
      );
      securityAudit(db, employee.id, "wheelseye_synced", `${updated} vehicles`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return {
      ok: true,
      status: "success",
      vehiclesUpdated: updated,
      checkpointsAdded: checkpoints,
    };
    })();
  }

  // Import telemetry JSON snapshot manually
  if (method === "POST" && path === "/api/integrations/wheelseye/import") {
    const items = Array.isArray(payload?.vehicles) ? payload.vehicles : [];
    const cps = Array.isArray(payload?.checkpoints) ? payload.checkpoints : [];
    if (!items.length && !cps.length) {
      throw fail(400, "Provide vehicles or checkpoints array to import.");
    }
    if (items.length + cps.length > 500) {
      throw fail(413, "Maximum 500 records per manual import.");
    }
    let updated = 0;
    let checkpoints = 0;
    const now = new Date().toISOString();
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const item of items) {
        const res = upsertTelemetry(db, cfg, item, "import", employee.id);
        if (res.updated) updated++;
        if (res.checkpointAdded) checkpoints++;
      }
      for (const cp of cps) {
        const vno = normalizeVehicleNo(cp.vehicleNo || cp.vehicle_no);
        if (!vno) continue;
        const type = ["ENTRY", "EXIT", "STOP", "MOVING", "ARRIVED"].includes(
          String(cp.eventType || cp.event_type || "").toUpperCase(),
        )
          ? String(cp.eventType || cp.event_type).toUpperCase()
          : "ARRIVED";
        db.prepare(
          `INSERT INTO wheelseye_checkpoints(vehicle_no, hub_name, event_type, event_time_ist, route, evidence, booking_date, recorded_by, created_at)
           VALUES(?,?,?,?,?,?,?,?,?)`,
        ).run(
          vno,
          String(cp.hubName || cfg.geofence_hub_name).slice(0, 120),
          type,
          String(cp.eventTimeIst || cp.event_time_ist || now).slice(0, 80),
          String(cp.route || "").slice(0, 120),
          String(cp.evidence || "Manual import").slice(0, 400),
          String(cp.bookingDate || cp.booking_date || now.slice(0, 10)).slice(0, 32),
          employee.id,
          now,
        );
        checkpoints++;
      }
      logSync(
        db,
        "import",
        employee.id,
        "success",
        updated,
        checkpoints,
        `Imported ${updated} vehicles and ${checkpoints} checkpoints.`,
      );
      securityAudit(db, employee.id, "wheelseye_import", `${updated}v/${checkpoints}c`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return { ok: true, vehiclesUpdated: updated, checkpointsAdded: checkpoints };
  }

  // One-click import from already-seeded workbook Vehicle GPS + WDN Shahdol Checkpoints
  if (method === "POST" && path === "/api/integrations/wheelseye/import-workbook") {
    const gpsRows = db
      .prepare(
        "SELECT * FROM workbook_vehicle_gps WHERE UPPER(vehicle_no) NOT LIKE 'ARRIVED|%' AND UPPER(vehicle_no) NOT IN ('NOT APPLICABLE','DELIVERED')",
      )
      .all();
    const wbCpRows = db
      .prepare(
        "SELECT data_json FROM workbook_rows WHERE sheet_name='WDN Shahdol Checkpoints' ORDER BY row_index",
      )
      .all();

    let updated = 0;
    let checkpoints = 0;
    const now = new Date().toISOString();
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const g of gpsRows) {
        const res = upsertTelemetry(
          db,
          cfg,
          {
            vehicleNo: g.vehicle_no,
            route: g.route,
            location: g.last_location,
            gpsUpdatedIst: g.gps_updated_ist,
            speed_kmph: g.speed_kmph,
            gpsStatus: g.gps_status,
            mapPosition: g.map_position,
            deviceType: /dashcam/i.test(g.gps_status) ? "Dashcam GPS" : "GPS Pro",
          },
          "workbook-gps",
          employee.id,
        );
        if (res.updated) updated++;
        if (res.checkpointAdded) checkpoints++;
      }
      for (const row of wbCpRows) {
        const d = JSON.parse(row.data_json || "{}");
        const bDate = String(d["Booking Date"] || "").slice(0, 32);
        const evidence = String(d["Evidence"] || "WheelsEye Entry/Exit report").slice(0, 400);
        for (const [col, vno] of [
          ["MP20 Arrival IST", "MP20XF8741"],
          ["5604 Arrival IST", "MP18ZJ5604"],
        ]) {
          const ts = String(d[col] || "").trim();
          if (!ts) continue;
          const dup = db
            .prepare(
              "SELECT 1 FROM wheelseye_checkpoints WHERE vehicle_no=? AND event_time_ist=? AND hub_name=?",
            )
            .get(vno, ts, cfg.geofence_hub_name);
          if (!dup) {
            db.prepare(
              `INSERT INTO wheelseye_checkpoints(vehicle_no, hub_name, event_type, event_time_ist, route, evidence, booking_date, recorded_by, created_at)
               VALUES(?,?,'ARRIVED',?,?,?,?,?,?)`,
            ).run(
              vno,
              cfg.geofence_hub_name,
              ts,
              vno.startsWith("MP20") ? "Jabalpur Route" : "Waidhan Route",
              evidence,
              bDate,
              employee.id,
              now,
            );
            checkpoints++;
          }
        }
      }
      logSync(
        db,
        "import",
        employee.id,
        "success",
        updated,
        checkpoints,
        `Synced ${updated} vehicles & ${checkpoints} checkpoints from workbook.`,
      );
      securityAudit(db, employee.id, "wheelseye_workbook_sync", `${updated}v/${checkpoints}c`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return { ok: true, vehiclesUpdated: updated, checkpointsAdded: checkpoints };
  }

  // Record manual checkpoint
  if (method === "POST" && path === "/api/integrations/wheelseye/checkpoints") {
    const vehicleNo = normalizeVehicleNo(payload.vehicleNo);
    if (!vehicleNo) throw fail(400, "Vehicle number is required.");
    const eventType = ["ENTRY", "EXIT", "STOP", "MOVING", "ARRIVED"].includes(
      String(payload.eventType || "").toUpperCase(),
    )
      ? String(payload.eventType).toUpperCase()
      : "ARRIVED";
    const now = new Date().toISOString();
    const lat = payload.lat !== undefined && payload.lat !== "" ? Number(payload.lat) : null;
    const lng = payload.lng !== undefined && payload.lng !== "" ? Number(payload.lng) : null;
    const distance =
      Number.isFinite(lat) && Number.isFinite(lng)
        ? haversineMeters(lat, lng, cfg.geofence_lat, cfg.geofence_lng)
        : null;
    db.prepare(
      `INSERT INTO wheelseye_checkpoints(vehicle_no, hub_name, event_type, event_time_ist, lat, lng, distance_m, route, evidence, booking_date, recorded_by, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      vehicleNo,
      String(payload.hubName || cfg.geofence_hub_name).slice(0, 120),
      eventType,
      String(payload.eventTimeIst || now).slice(0, 80),
      Number.isFinite(lat) ? lat : null,
      Number.isFinite(lng) ? lng : null,
      distance,
      String(payload.route || "").slice(0, 120),
      String(payload.evidence || "Manual checkpoint").slice(0, 400),
      String(payload.bookingDate || now.slice(0, 10)).slice(0, 32),
      employee.id,
      now,
    );
    securityAudit(db, employee.id, "wheelseye_checkpoint", `${vehicleNo}:${eventType}`);
    return { ok: true, distanceM: distance };
  }

  // List checkpoints
  if (method === "GET" && path === "/api/integrations/wheelseye/checkpoints") {
    const vehicle = normalizeVehicleNo(url.searchParams.get("vehicle") || "");
    const eventType = String(url.searchParams.get("eventType") || "").trim().toUpperCase();
    const where = [];
    const params = [];
    if (vehicle) {
      where.push("vehicle_no=?");
      params.push(vehicle);
    }
    if (eventType) {
      where.push("event_type=?");
      params.push(eventType);
    }
    const sqlWhere = where.length ? " WHERE " + where.join(" AND ") : "";
    const rows = db
      .prepare(`SELECT * FROM wheelseye_checkpoints${sqlWhere} ORDER BY id DESC LIMIT 200`)
      .all(...params);
    return { total: rows.length, rows };
  }

  // Logs
  if (method === "GET" && path === "/api/integrations/wheelseye/logs") {
    const logs = db
      .prepare("SELECT * FROM wheelseye_sync_log ORDER BY id DESC LIMIT 100")
      .all();
    return { logs };
  }

  return undefined;
}
