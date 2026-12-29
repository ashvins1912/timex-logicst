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
    const map = read ? reads : writes, session = scope, startedGeneration = generation;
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
          throw Object.assign(Error(read ? "Connection interrupted. Refresh to load current database records." : "Connection interrupted. Database save not confirmed. Retry this same action."),{cause:error,unconfirmed:!read});
        }
        const payload = await r.json().catch(() => null);
        if(session!==scope)throw Object.assign(Error("Session changed. Refresh the workspace."),{unconfirmed:!read});
        // A GET started before an acknowledged mutation must not replace the post-write view.
        if(read && startedGeneration!==generation && r.ok)return request(path);
        if (r.status === 401 && session === scope && !["login","verify","customer-track"].includes(path)) onUnauthorized();
        if (!r.ok || !payload) {
          if (protectedWrite && session === scope) {
            if (r.status >= 500 || r.status===408 || (r.ok && !payload)) uncertain.set(key,requestId);
            else if(!uncertain.has(key)) uncertain.delete(key);
          }
          throw Object.assign(Error(payload?.error || "Service unavailable. Please retry."),{status:r.status,unconfirmed:!read&&(r.status>=500||r.status===408||r.ok||uncertain.has(key))});
        }
        if(protectedWrite && r.headers?.get("X-TimeX-DB-Commit")!==requestId){
          uncertain.set(key,requestId);
          throw Object.assign(Error("Database save not confirmed. Retry the same action; do not create a duplicate."),{unconfirmed:true});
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

// New bookings are submitted directly to the authenticated API. This attempt lives
// only in memory; the same domain ID and capture time survive ambiguous retries.
export function createBookingWriter({request, idFactory=uuid, clock=()=>new Date().toISOString()}) {
  let attempt=null, inFlight=null;
  const pending=owner=>Boolean(attempt&&attempt.owner===owner);
  const run=()=>{
    if(inFlight)return inFlight;
    const current=attempt;
    const flight=Promise.resolve().then(async()=>{
      try{
        const result=await request("bookings",current.payload);
        if(!result?.booking?.id||!result.booking.bilty_no)throw Object.assign(Error("Database booking confirmation was incomplete. Retry the pending booking."),{unconfirmed:true});
        if(attempt===current)attempt=null;
        return result;
      }catch(error){
        if(attempt===current){
          if(error.unconfirmed||!error.status||error.status>=500||current.uncertain)current.uncertain=true;
          else attempt=null;
        }
        throw error;
      }finally{if(inFlight===flight)inFlight=null;}
    });
    inFlight=flight;
    return flight;
  };
  return {
    pending,
    save(owner,data){
      const signature=JSON.stringify(data);
      if(attempt && (attempt.owner!==owner||attempt.signature!==signature))return Promise.reject(Error("A prior booking is not confirmed. Retry that booking before creating another."));
      if(!attempt)attempt={owner,signature,payload:{...data,clientId:idFactory(),capturedAt:clock()},uncertain:false};
      return run();
    },
    retry(owner){if(!pending(owner))return Promise.reject(Error("No unconfirmed booking for this employee."));return run();},
    reset(){attempt=null;inFlight=null;}
  };
}
