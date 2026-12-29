import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { hashPassword } from "../db.js";
import { contactChannel } from "../otp-contacts.js";
import { buildMessaging } from "../messaging.js";

const prefix = "owner-setup:v1:";
const ttl = 300000;
const fail = (status, message) => Object.assign(new Error(message), { status });
const equal = (a, b) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
const proof = (cfg, nonce, code) => createHmac("sha256", cfg.token).update(JSON.stringify([cfg.id, cfg.email, nonce, code])).digest("hex");
export function setupConfig(env = process.env, now = Date.now()) {
  const { TIMEX_OWNER_SETUP_TOKEN: token, TIMEX_OWNER_SETUP_ID: id,
    TIMEX_OWNER_SETUP_NAME: name, TIMEX_OWNER_SETUP_EMAIL: email,
    TIMEX_OWNER_SETUP_EXPIRES: expires, VERCEL_ENV } = env;
  const deadline = Date.parse(expires);
  if (VERCEL_ENV !== "production" || !/^[a-f0-9]{64}$/.test(token ?? "") ||
      !/^[A-Z0-9-]{1,80}$/.test(id ?? "") || typeof name !== "string" || !name.trim() || name.length > 120 ||
      contactChannel(email) !== "email" || !Number.isFinite(deadline) || deadline <= now) return null;
  return { token, id, name: name.trim(), email, deadline };
}
function transaction(db, f) {
  db.exec("BEGIN IMMEDIATE");
  try { const result = f(); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
}
function available(db) {
  // New-installation only: do not modify an existing organization.
  return !db.prepare("SELECT id FROM employees LIMIT 1").get();
}
function rate(db, key, limit, duration, now) {
  const row = db.prepare("INSERT INTO rate_limits(key,count,expires) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN rate_limits.expires>? THEN rate_limits.count+1 ELSE 1 END,expires=CASE WHEN rate_limits.expires>? THEN rate_limits.expires ELSE excluded.expires END RETURNING count").get(prefix+key, now+duration, now, now);
  if (row.count > limit) throw fail(429, "Too many attempts. Try again later.");
}
function authenticate(cfg, input) {
  if (typeof input !== "string" || input.length !== 64 || !equal(input, cfg.token))
    throw fail(403, "Invalid setup token.");
}
export async function startSetup(db, cfg, data, deliver, now = Date.now()) {
  authenticate(cfg, data.token);
  if (cfg.deadline <= now) throw fail(410, "Setup expired.");
  const nonce = randomBytes(32).toString("hex"), code = String(randomInt(100000,1000000));
  const key = prefix+"challenge:"+nonce+":"+proof(cfg,nonce,code);
  transaction(db, () => {
    if (!available(db)) throw fail(410, "Owner setup is closed.");
    rate(db,"send:15m",3,900000,now);
    rate(db,"send:day",10,86400000,now);
    // One current challenge. Expired/replaced challenges cannot be reused.
    db.prepare("DELETE FROM rate_limits WHERE key LIKE ?").run(prefix+"challenge:%");
    db.prepare("INSERT INTO rate_limits(key,count,expires) VALUES(?,0,?)").run(key,Math.min(now+ttl,cfg.deadline));
  });
  try { await deliver(cfg.email,code,"email"); }
  catch {
    db.prepare("DELETE FROM rate_limits WHERE key=?").run(key);
    throw fail(503,"OTP delivery is unavailable. Try again later.");
  }
  return { challenge: nonce, expiresIn: 300 };
}
export function finishSetup(db, cfg, data, now = Date.now()) {
  authenticate(cfg, data.token);
  if (cfg.deadline <= now) throw fail(410, "Setup expired.");
  if (typeof data.challenge !== "string" || !/^[a-f0-9]{64}$/.test(data.challenge) ||
      typeof data.code !== "string" || !/^\d{6}$/.test(data.code) ||
      typeof data.password !== "string" || data.password.length < 12 || data.password.length > 512)
    throw fail(400,"Enter the six-digit code and a password of 12–512 characters.");
  const pattern = prefix+"challenge:"+data.challenge+":%";
  const expected = prefix+"challenge:"+data.challenge+":"+proof(cfg,data.challenge,data.code);
  // A wrong attempt commits the increment rather than rolling it back.
  const result = transaction(db, () => {
    if (!available(db)) return "closed";
    const row = db.prepare("SELECT key,count,expires FROM rate_limits WHERE key LIKE ?").get(pattern);
    if (!row || row.expires <= now || row.count >= 5) return "expired";
    db.prepare("UPDATE rate_limits SET count=count+1 WHERE key=?").run(row.key);
    if (!equal(row.key,expected)) return "wrong";
    // Same columns and hashing function as the original db:owner command.
    db.prepare("INSERT INTO employees(id,name,password_hash,otp_destination,otp_secondary,role) VALUES(?,?,?,?,?,'owner')").run(cfg.id,cfg.name,hashPassword(data.password),cfg.email,"");
    db.prepare("DELETE FROM rate_limits WHERE key LIKE ?").run(prefix+"%");
    return "created";
  });
  if (result === "closed") throw fail(410,"Owner setup is closed.");
  if (result === "expired") throw fail(401,"Code expired or attempts exhausted. Request a new code.");
  if (result === "wrong") throw fail(401,"Incorrect verification code.");
  return { ok:true, employeeId:cfg.id };
}
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TimeX | First owner setup</title><link rel="stylesheet" href="/style.css"><script defer src="/owner-setup.js"></script></head><body><main class="login-panel"><section class="login-card panel"><p class="eyebrow">TIMEX LOGISTICS</p><h2>First owner setup</h2><p class="muted">One-time registration for the authorized owner. Open the Vercel project settings to retrieve your temporary setup token. No password is stored in Vercel.</p><form id="setup" method="post" action="/api/owner-setup/finish"><p><label>Setup token <input name="token" type="password" required minlength="64" maxlength="64" autocomplete="off"></label></p><button type="button" id="send" class="secondary">Send email verification code</button><p><label>Email verification code <input name="code" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" autocomplete="one-time-code" required></label></p><p><label>New password (12+ characters) <input name="password" type="password" required minlength="12" maxlength="512" autocomplete="new-password"></label></p><p><label>Confirm password <input name="confirm" type="password" required minlength="12" maxlength="512" autocomplete="new-password"></label></p><button type="submit" id="create" class="primary" disabled>Create owner account</button><p id="status" role="status" aria-live="polite"></p></form><p class="help"><a href="/">Return to sign-in</a></p><p id="complete" role="status"></p></section></main></body></html>`;
const script = `const form=document.querySelector('#setup'),send=document.querySelector('#send'),create=document.querySelector('#create'),status=document.querySelector('#status');let challenge=null,busy=false;const value=name=>form.elements.namedItem(name).value;async function post(action,body){const response=await fetch('/api/owner-setup/'+action,{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',body:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw Error(data.error||'Setup unavailable.');return data;}function lock(on){busy=on;send.disabled=on;create.disabled=on||!challenge;}send.addEventListener('click',async()=>{if(busy||!form.elements.token.reportValidity())return;lock(true);challenge=null;status.textContent='Sending verification code…';try{challenge=(await post('start',{token:value('token')})).challenge;status.textContent='Check your authorized email for the six-digit code.';}catch(e){status.textContent=e.message;}finally{lock(false);}});form.addEventListener('submit',async e=>{e.preventDefault();if(busy||!challenge)return;if(value('password')!==value('confirm')){status.textContent='Passwords do not match.';return;}lock(true);try{const result=await post('finish',{token:value('token'),challenge,code:value('code'),password:value('password')});challenge=null;form.reset();form.hidden=true;document.querySelector('#complete').textContent='Owner '+result.employeeId+' created. Return to sign-in.';}catch(e){status.textContent=e.message;}finally{lock(false);}});`;
function reply(res,status,body,type="application/json; charset=utf-8") {
  res.writeHead(status,{"Content-Type":type,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"});
  res.end(type.startsWith("application/json")?JSON.stringify(body):body);
}
async function parse(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"]??"")) throw fail(415,"Expected JSON.");
  let data=req.body;
  if (data===undefined) {
    const chunks=[];let length=0;
    for await(const chunk of req){length+=Buffer.byteLength(chunk);if(length>8192)throw fail(413,"Request too large.");chunks.push(Buffer.from(chunk));}
    data=Buffer.concat(chunks).toString("utf8");
  }
  if(typeof data==="string"||Buffer.isBuffer(data)){if(Buffer.byteLength(data)>8192)throw fail(413,"Request too large.");try{data=JSON.parse(data.toString());}catch{throw fail(400,"Invalid request.");}}
  if(!data||typeof data!=="object"||Array.isArray(data)||Buffer.byteLength(JSON.stringify(data))>8192)throw fail(400,"Invalid request.");
  return data;
}
export const isSetupRoute = path => ["/api/owner-setup-page","/api/owner-setup-script","/api/owner-setup/start","/api/owner-setup/finish"].includes(path);
export async function handleOwnerSetup(req,res,db,origin,path,env=process.env,deliver=buildMessaging({env,secure:true}).deliverOtp) {
  const cfg=setupConfig(env);
  try {
    if(!cfg||!available(db))return reply(res,404,{error:"Owner setup is closed."});
    if(req.method==="GET"&&path==="/api/owner-setup-page")return reply(res,200,page,"text/html; charset=utf-8");
    if(req.method==="GET"&&path==="/api/owner-setup-script")return reply(res,200,script,"text/javascript; charset=utf-8");
    if(req.method!=="POST")return reply(res,405,{error:"Method not allowed."});
    if(req.headers.origin!==origin||["cross-site","same-site"].includes(req.headers["sec-fetch-site"]))throw fail(403,"Cross-site requests blocked.");
    const data=await parse(req);
    if(path==="/api/owner-setup/start")return reply(res,200,await startSetup(db,cfg,data,deliver));
    if(path==="/api/owner-setup/finish")return reply(res,201,finishSetup(db,cfg,data));
    return reply(res,404,{error:"Not found."});
  } catch(error) {
    return reply(res,error.status||503,{error:error.status?error.message:"Owner setup unavailable. Contact the administrator."});
  }
}
