// Shared request middleware for React and the local legacy workspace.
export function uuid() {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const hex = Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}
const safeMutation = path => (/^(branches|employees|parties|vehicles|credit-rates|courier-lanes|bookings|booking-edits|manifests|tracking|accounts|hr|vendors|staff-cash|workbook)(?:\/|$|\?)/.test(path) || /^integrations\/wheelseye\/(toggle|config|vehicles|import|import-workbook|checkpoints)$/.test(path) || path==="security/sessions/revoke")
  && !path.endsWith("/customer-access") && !path.endsWith("/whatsapp");
export function createRequestClient({fetcher = globalThis.fetch.bind(globalThis), onBusy = () => {}, onUnauthorized = () => {}, onMutation = () => {}} = {}) {
  const reads = new Map(), writes = new Map(), uncertain = new Map();
  let generation = 0, active = 0, scope = 0;
  const invalidate = () => { generation++; reads.clear(); };
  const reset = () => { invalidate(); scope++; writes.clear(); uncertain.clear(); };
  async function request(path, data) {
    const read = data === undefined, serialized = read ? "" : JSON.stringify(data);
    const customer = path === "customer-track";
    const protectedWrite = !read && safeMutation(path);
    const key = read ? generation + ":" + path : path + "\n" + serialized;
    const map = read ? reads : writes, session = scope;
    if ((read || protectedWrite) && map.has(key)) return map.get(key);
    // Retain the same request ID after ambiguous failures until a definitive response.
    // Payloads stay in memory, never localStorage/sessionStorage.
    const requestId = protectedWrite ? (uncertain.get(key) || uuid()) : (!read ? uuid() : null);
    const run = (async () => {
      onBusy(++active);
      try {
        let r;
        try {
          const signal=AbortSignal.timeout(read ? 30000 : 90000);
          r = await fetcher("/api/" + path, {
            signal,
            cache: "no-store", credentials: customer ? "omit" : "same-origin",
            ...(read ? {} : { method:"POST", headers: {"Content-Type":"application/json","Idempotency-Key":requestId}, body:serialized })
          });
        } catch (error) {
          if (protectedWrite && session === scope) uncertain.set(key,requestId);
          throw Object.assign(Error("Connection interrupted. Retry this same action to check whether it was saved."),{cause:error});
        }
        const payload = await r.json().catch(() => null);
        if (r.status === 401 && session === scope && !["login","verify","customer-track"].includes(path)) onUnauthorized();
        if (!r.ok || !payload) {
          if (protectedWrite && session === scope) {
            if (r.status >= 500 || (r.ok && !payload)) uncertain.set(key,requestId);
            else uncertain.delete(key);
          }
          throw Object.assign(Error(payload?.error || "Service unavailable. Please retry."),{status:r.status});
        }
        if (!read && !customer && session === scope) {
          uncertain.delete(key); invalidate(); onMutation(path);
        }
        return payload;
      } finally { onBusy(--active); }
    })();
    if (read || protectedWrite) map.set(key,run);
    try { return await run; }
    finally { if (map.get(key) === run) map.delete(key); }
  }
  return {request,invalidate,reset};
}
