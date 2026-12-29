import {idempotentMutation,mutationKey} from "./services/idempotency.js";
import {SCHEMA_VERSION} from '../../../packages/db/src/schema-version.js';
import {githubConfig,beginGithub,finishGithub,clearGithubState,readGithubChallenge,githubChallengeCookie,clearGithubChallenge,validateGithubId} from './services/github-auth.js';
import {MAX_UPLOAD_JSON,sendAttachment} from './services/upload-policy.js';
import {readJsonBody as body} from './services/request-json.js';
import {loginOtpRequired} from '../../../packages/db/src/cloud/login-policy.js';
import {verifyDocumentScan} from './services/document-scan.js';
import {compressUpload} from './services/image-upload.js';
import {allowedRestrictedRoute,restricted,shipmentPredicate} from '../../../packages/shared/src/location-scope.js';
import { pipeline } from 'node:stream/promises';
import {businessDate} from '../../../packages/shared/src/business-date.js';
import { buildMessaging,webhookConfig,otpConfiguration } from './services/messaging.js';
import {selectOtpContact} from './services/otp-contacts.js';
import { BackupManager, validateBackupSettings } from './services/backup.js';
import { requireOwner, securityRoutes, securityAudit } from './routes/security.js';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { isAbsolute } from 'node:path';
import { randomBytes, randomInt, randomUUID, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openDb, verifyPassword, hashPassword } from '../../../packages/db/src/db.js';
import { accessible, masterRoutes,revoke } from './routes/masters.js';
import { operationsRoutes } from './routes/operations.js';
import { manifestRoutes, biltyForPrint } from './routes/manifest.js';
import { renderPdf } from './services/printing.js';
import {customerAccess,customerTrack} from './routes/customer-tracking.js';
import { trackingRoutes } from './routes/tracking.js';
import { hrRoutes, claimSalaryMessage, finishSalaryMessage, salaryMessageStatus } from './routes/hr.js';
import { reportsContext, report, reportCsv } from './routes/reports.js';
import { accountingRoutes } from './routes/accounting.js';
import {staffCashRoutes} from './routes/staff-cash.js';
import {vendorRoutes} from './routes/vendor-payments.js';
import {workbookRoutes} from './routes/workbook.js';
import {countMissingBookingParties} from '../../../packages/db/src/seed/sync-parties.js';
import {wheelseyeRoutes,wheelseyeWebhookRoute} from './routes/wheelseye.js';
import {migrationsRoutes} from './routes/migrations.js';
import {resolveDeployMode} from '../../../packages/db/src/cloud/deploy-mode.js';
import {getPresetStatus,loadWorkbookBundle,presetWorkbookOnce} from '../../../packages/db/src/seed/preset-once.js';
const sha = value=>createHash('sha256').update(value).digest('hex');
const token=()=>randomBytes(32).toString('hex');
const fail=(status,message)=>Object.assign(new Error(message),{status});
const json=(res,status,data,headers={})=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(data));};
const dummyHash=hashPassword(token());
const cookie=(value,secure,maxAge)=>`timex_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure?'; Secure':''}`;
export function makeServer({db=openDb(),secure=process.env.NODE_ENV==='production',deliverOtp,deliverSalaryWhatsApp,backupSettings={},publicOrigin=process.env.TIMEX_PUBLIC_ORIGIN,trustLoopbackProxy=process.env.TIMEX_TRUST_LOOPBACK_PROXY==='1',otpSecret=process.env.TIMEX_OTP_SECRET||token(),githubAuthConfig,githubFetch=fetch,wheelseyeFetch=fetch}={}){
  const postgres=db.dialect==="postgres";
  const otpRequired=loginOtpRequired();
  const github=githubAuthConfig??githubConfig(publicOrigin);
  const backups=postgres?null:new BackupManager(db,{...backupSettings,onEvent:(a,action,target,outcome)=>securityAudit(db,a,action,target,outcome)});
  const otpHash=(id,code)=>createHmac('sha256',otpSecret).update(id+':'+code).digest('hex');
  const messaging=buildMessaging({secure});
  const delivery=deliverOtp||messaging.deliverOtp;
  const whatsappDelivery=deliverSalaryWhatsApp||messaging.deliverSalaryWhatsApp;
  async function sendSalaryMessage(payrollId){
    if(!whatsappDelivery)return {status:'pending',configured:false};
    const job=claimSalaryMessage(db,payrollId);if(!job)return {...salaryMessageStatus(db,payrollId),configured:true};
    try{
      const bytes=await renderPdf('salary','a4',{slip:job.slip});
      const currentContact=db.prepare('SELECT c.number,c.consent FROM hr_whatsapp_outbox o JOIN hr_whatsapp_contacts c ON c.employee_id=o.employee_id WHERE o.payroll_id=?').get(payrollId);
      if(!currentContact?.consent||currentContact.number!==job.recipient)throw Error('WhatsApp recipient no longer authorized');
      const result=await whatsappDelivery({to:job.recipient,idempotencyKey:'timex-salary-'+payrollId,filename:'TimeX-Salary-'+job.slip.month+'.pdf',mimeType:'application/pdf',documentBase64:bytes.toString('base64'),salaryMonth:job.slip.month});
      if(typeof result?.messageId!=='string'||!result.messageId.trim()||result.messageId.length>250)throw Error('Provider acceptance not confirmed');
      finishSalaryMessage(db,payrollId,job.attempt,true,result.messageId);
    }catch{finishSalaryMessage(db,payrollId,job.attempt,false);}
    return {...salaryMessageStatus(db,payrollId),configured:true};
  }
  function clientIp(req){
    // Only an explicitly enabled loopback reverse proxy can supply the address.
    // Its configuration must overwrite X-Real-IP, never forward client input.
    const peer=req.socket?.remoteAddress || 'unknown';
    const real=req.headers['x-real-ip'];
    if(postgres&&process.env.VERCEL==='1'&&typeof real==='string'&&isIP(real))return real;
    return trustLoopbackProxy&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer)&&typeof real==='string'&&isIP(real)?real:peer;
  }
  function rate(key,max,seconds){const now=Date.now();if(postgres){
      const row=db.prepare('INSERT INTO rate_limits(key,count,expires) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN rate_limits.expires>? THEN rate_limits.count+1 ELSE 1 END,expires=CASE WHEN rate_limits.expires>? THEN rate_limits.expires ELSE excluded.expires END RETURNING count').get(key,now+seconds*1000,now,now);
      if(row.count>max)throw fail(429,'Too many attempts. Try again later.');
      return;
    }
    const row=db.prepare('SELECT * FROM rate_limits WHERE key=?').get(key);if(row&&row.expires>now){if(row.count>=max)throw fail(429,'Too many attempts. Try again later.');db.prepare('UPDATE rate_limits SET count=count+1 WHERE key=?').run(key);}else db.prepare('INSERT OR REPLACE INTO rate_limits VALUES(?,?,?)').run(key,1,now+seconds*1000);}
  function auth(req){const raw=/(?:^|;\s*)timex_session=((?:pwd\.)?[a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1];if(!raw||(otpRequired&&raw.startsWith('pwd.')))throw fail(401,'Sign in required.');
    const employee=db.prepare('SELECT e.id,e.name,e.role,e.branch_id,e.active,e.must_change_password,e.accountant_all_branches,EXISTS(SELECT 1 FROM employee_location_scopes ls WHERE ls.employee_id=e.id) location_restricted,b.active branch_active FROM sessions s JOIN employees e ON e.id=s.employee_id LEFT JOIN branches b ON b.id=e.branch_id WHERE s.token_hash=? AND s.expires>?').get(sha(raw),Date.now());
    if(!accessible(employee))throw fail(401,'Sign in required.');
    // Accountant is deliberately a separate role, not a general staff/admin identity.
    // Enforce its narrow API surface centrally, including PDFs and direct URL calls.
    if(employee.role==='accountant'){
      const path=new URL(req.url,'http://localhost').pathname,method=req.method;
      if(!((method==='GET'&&path==='/api/me')||(method==='POST'&&['/api/logout','/api/account/password'].includes(path))||/^\/api\/accounts(?:\/|$)/.test(path)))throw fail(403,'Accountant access is limited to billing.');
    }
    if(!allowedRestrictedRoute(employee,new URL(req.url,'http://localhost').pathname,req.method))throw fail(403,'This module is not available for selected-location access.');
    return {employee,raw};}
  const files={'/request-client.js':['request-client.js','text/javascript; charset=utf-8'],'/upload.js':['upload.js','text/javascript; charset=utf-8'],'/track':['customer-track.html','text/html; charset=utf-8'],'/customer-track-client.js':['customer-track-client.js','text/javascript; charset=utf-8'],'/':['index.html','text/html; charset=utf-8'],'/app.js':['app.js','text/javascript; charset=utf-8'],'/operations-client.js':['operations-client.js','text/javascript; charset=utf-8'],'/manifest-client.js':['manifest-client.js','text/javascript; charset=utf-8'],'/tracking-client.js':['tracking-client.js','text/javascript; charset=utf-8'],'/accounting-client.js':['accounting-client.js','text/javascript; charset=utf-8'],'/hr-client.js':['hr-client.js','text/javascript; charset=utf-8'],'/reports-client.js':['reports-client.js','text/javascript; charset=utf-8'],'/staff-cash-client.js':['staff-cash-client.js','text/javascript; charset=utf-8'],'/vendor-client.js':['vendor-client.js','text/javascript; charset=utf-8'],'/security-client.js':['security-client.js','text/javascript; charset=utf-8'],'/assets/timex-logo.jpg':['assets/timex-logo.jpg','image/jpeg'],'/style.css':['style.css','text/css; charset=utf-8']};
  const server=createServer(async(req,res)=>{
    const requestId=randomUUID(),started=Date.now();
    res.setHeader('X-Request-Id',requestId);
    const moduleName=(()=>{try{const p=new URL(req.url,'http://localhost').pathname.split('/')[2];return ['login','verify','auth','me','logout','dashboard','branches','employees','bookings','manifests','tracking','hr','accounts','reports','security','staff-cash','vendors','booking-context','manifest-context'].includes(p)?p:'other';}catch{return 'other';}})();
    res.once?.('finish',()=>{const duration=Date.now()-started;if(res.statusCode>=500||duration>=2000)console.warn(JSON.stringify({event:'http_request',requestId,module:moduleName,status:res.statusCode,durationMs:duration}));});
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if(secure)res.setHeader('Strict-Transport-Security','max-age=31536000');
    let authStage;
    try {
      const url=new URL(req.url,'http://localhost');const path=url.pathname;
      const mutate=(actor,payload,handler)=>{
        if(req.method!=='POST')return handler(db);
        const key=mutationKey(req);
        const result=idempotentMutation(db,actor,path+url.search,payload,key,otpSecret,handler);
        // Only acknowledge after the receipt and business transaction have committed.
        // A replay proves the original committed operation; errors never acknowledge.
        if(key&&result!==undefined)res.setHeader('X-TimeX-DB-Commit',key);
        return result;
      };
      if(req.method==='POST'&&(['cross-site','same-site'].includes(req.headers['sec-fetch-site'])||(publicOrigin&&req.headers.origin&&req.headers.origin!==publicOrigin)))throw fail(403,'Cross-site requests blocked.');
      if(req.method==='GET'&&path==='/api/security/messaging'){
        requireOwner(auth(req).employee);
        return json(res,200,{...messaging.status,otp:deliverOtp?'test-adapter':messaging.status.otp,whatsapp:deliverSalaryWhatsApp?'test-adapter':messaging.status.whatsapp});
      }
      if(req.method==='GET'&&path==='/healthz'){
        try{db.prepare('SELECT 1').get();if(postgres){const meta=db.prepare('SELECT version FROM timex_meta').get();if(meta?.version!==SCHEMA_VERSION)return json(res,503,{status:'unavailable'});return json(res,200,{status:'ok',schemaVersion:SCHEMA_VERSION});}return json(res,200,{status:'ok'});}catch{return json(res,503,{status:'unavailable'});}
      }
      if(req.method==='GET'&&files[path]){const [file,type]=files[path];res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-cache'});return res.end(await readFile(new URL('../public/'+file,import.meta.url)));}
      if(req.method==='POST'&&path==='/api/customer-track'){
        rate('customer-track:'+clientIp(req),30,900);
        return json(res,200,customerTrack(db,await body(req,1024)));
      }
      const customerAccessMatch=/^\/api\/bookings\/(\d+)\/customer-access$/.exec(path);
      if(customerAccessMatch&&['GET','POST'].includes(req.method)){
        const payload=req.method==='POST'?await body(req,1024):null;
        const {employee}=auth(req);
        if(req.method==='POST')rate('customer-access:'+employee.id,60,900);
        return json(res,200,customerAccess(db,employee,Number(customerAccessMatch[1]),req.method,payload));
      }
      if(req.method==='GET'&&path==='/api/auth/config')return json(res,200,{otpRequired});
      if(req.method==='GET'&&path==='/api/auth/github/status'){
        const challenge=github?readGithubChallenge(req):null;
        return json(res,200,{enabled:!!github,challenge},{'Set-Cookie':clearGithubChallenge()});
      }
      if(req.method==='GET'&&path==='/api/auth/github/start'){
        rate('github-start:'+clientIp(req),12,900);
        const start=beginGithub(db,github,otpSecret);
        res.writeHead(303,{'Location':start.url,'Cache-Control':'no-store','Set-Cookie':start.cookie});return res.end();
      }
      if(req.method==='GET'&&path==='/api/auth/github/callback'){
        let user=null,challenge=null,code=null,target=null,session=null;
        try{
          rate('github-callback:'+clientIp(req),20,900);
          const identity=await finishGithub(db,github,otpSecret,req,url,{fetcher:githubFetch});
          db.exec('BEGIN IMMEDIATE');try{
            user=db.prepare('SELECT e.*,b.active branch_active FROM github_identities g JOIN employees e ON e.id=g.employee_id LEFT JOIN branches b ON b.id=e.branch_id WHERE g.github_user_id=?').get(identity);
            if(!accessible(user))throw fail(401,'GitHub account is not approved for TimeX.');
            const id=user.id;db.prepare('DELETE FROM challenges WHERE employee_id=? OR expires<?').run(id,Date.now());
            if(otpRequired){
              target=selectOtpContact(user,'auto');if(!target)throw fail(400,'No verified OTP contact is configured.');
              challenge=token();code=String(randomInt(100000,1000000));
              db.prepare('INSERT INTO challenges(id,employee_id,code_hash,expires) VALUES(?,?,?,?)').run(challenge,id,otpHash(challenge,code),Date.now()+300000);
              securityAudit(db,id,'github_otp_challenge','employee');
            }else{
              session='pwd.'+token();db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sha(session),id,Date.now()+3600000);securityAudit(db,id,'github_login_password_only_policy','employee');
            }
            db.exec('COMMIT');
          }catch(e){db.exec('ROLLBACK');throw e;}
          if(challenge){try{await delivery(target.destination,code,target.channel);}catch{db.prepare('DELETE FROM challenges WHERE id=?').run(challenge);throw fail(503,'OTP delivery unavailable.');}}
          res.writeHead(303,{'Location':'/','Cache-Control':'no-store','Set-Cookie':[clearGithubState(),challenge?githubChallengeCookie(challenge):cookie(session,secure,3600)]});return res.end();
        }catch{
          if(user)securityAudit(db,user.id,'github_login_failed','employee','failure');
          res.writeHead(303,{'Location':'/?github=failed','Cache-Control':'no-store','Set-Cookie':[clearGithubState(),clearGithubChallenge()]});return res.end();
        }
      }
      if(req.method==='POST'&&path==='/api/login'){
        authStage='login:body';
        const data=await body(req);const id=String(data.employeeId||'').trim().toUpperCase();const password=data.password,channel=data.otpChannel??'auto';
        if(otpRequired&&!['auto','sms','email'].includes(channel))throw fail(400,'Select SMS or Email.');
        if(!id||id.length>80||typeof password!=='string'||password.length>512)throw fail(400,'Enter employee ID and password.');
        authStage='login:rate';
        rate('login-ip:'+clientIp(req),30,900);rate('login-id:'+id,8,900);
        authStage='login:credentials';
        const user=db.prepare('SELECT e.*,b.active branch_active FROM employees e LEFT JOIN branches b ON b.id=e.branch_id WHERE e.id=?').get(id);
        if(!verifyPassword(password,user?.password_hash||dummyHash)||!accessible(user)){securityAudit(db,user?.id||null,'login_password','employee','failure');throw fail(401,'Invalid employee ID or password.');}
        if(!otpRequired){
          // The temporary mode authenticates only after the same credential and rate-limit checks.
          // Mark its session token so restoring OTP also rejects password-only sessions.
          authStage='login:password-only-session';
          const session='pwd.'+token(),maxAge=3600;
          db.exec('BEGIN IMMEDIATE');try{
            const current=db.prepare('SELECT e.*,b.active branch_active FROM employees e LEFT JOIN branches b ON b.id=e.branch_id WHERE e.id=?').get(id);
            if(!accessible(current)||current.password_hash!==user.password_hash)throw fail(401,'Invalid employee ID or password.');
            db.prepare('DELETE FROM challenges WHERE employee_id=? OR expires<?').run(id,Date.now());
            db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
            db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sha(session),id,Date.now()+maxAge*1000);
            securityAudit(db,id,'login_password_only','employee');
            db.exec('COMMIT');
          }catch(e){db.exec('ROLLBACK');throw e;}
          return json(res,200,{ok:true,otpRequired:false},{'Set-Cookie':cookie(session,secure,maxAge)});
        }
        authStage='login:contact';
        const target=selectOtpContact(user,channel);if(!target)throw fail(400,'Selected OTP method is not registered. Choose your registered default or contact administrator.');
        authStage='login:challenge';
        const challenge=token(),code=String(randomInt(100000,1000000));
        db.prepare('DELETE FROM challenges WHERE employee_id=? OR expires<?').run(id,Date.now());
        db.prepare('INSERT INTO challenges(id,employee_id,code_hash,expires) VALUES(?,?,?,?)').run(challenge,id,otpHash(challenge,code),Date.now()+300000);
        authStage='login:delivery';
        try{await delivery(target.destination,code,target.channel);}catch{db.prepare('DELETE FROM challenges WHERE id=?').run(challenge);securityAudit(db,user.id,'otp_delivery','employee','failure');throw fail(503,'OTP delivery is unavailable. Contact your administrator.');}
        return json(res,200,{challenge,expiresIn:300,otpRequired:true});
      }
      if(req.method==='POST'&&path==='/api/verify'){
        if(!otpRequired)throw fail(409,'Verification is not required. Sign in again.');
        authStage='verify:body';
        const {challenge,code}=await body(req);authStage='verify:rate';rate('otp-ip:'+clientIp(req),40,900);
        if(typeof challenge!=='string'||! /^[a-f0-9]{64}$/.test(challenge)||typeof code!=='string'||! /^\d{6}$/.test(code))throw fail(400,'Enter a valid six-digit code.');
        authStage='verify:challenge';
        const row=db.prepare('SELECT c.*,e.active,e.role,e.branch_id,b.active branch_active FROM challenges c JOIN employees e ON e.id=c.employee_id LEFT JOIN branches b ON b.id=e.branch_id WHERE c.id=?').get(challenge);
        if(!row||row.expires<=Date.now()||row.attempts>=5||!accessible(row)){securityAudit(db,row?.employee_id||null,'otp_verify','employee','failure');throw fail(401,'Code expired. Sign in again.');}
        if(!db.prepare('UPDATE challenges SET attempts=attempts+1 WHERE id=? AND attempts<5 AND expires>?').run(challenge,Date.now()).changes)throw fail(401,'Code expired.');
        if(!timingSafeEqual(Buffer.from(row.code_hash,'hex'),Buffer.from(otpHash(challenge,code),'hex'))){securityAudit(db,row.employee_id,'otp_verify','employee','failure');throw fail(401,'Incorrect verification code.');}
        authStage='verify:session';
        const session=token();db.exec('BEGIN');try{if(!db.prepare('DELETE FROM challenges WHERE id=? AND expires>?').run(challenge,Date.now()).changes)throw fail(401,'Code expired.');db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(sha(session),row.employee_id,Date.now()+8*3600000);securityAudit(db,row.employee_id,'login_success','employee');db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
        return json(res,200,{ok:true},{'Set-Cookie':cookie(session,secure,28800)});
      }
      if(req.method==='POST'&&path==='/api/logout'){const {raw,employee}=auth(req);db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha(raw));securityAudit(db,employee.id,'logout','employee');return json(res,200,{ok:true},{'Set-Cookie':cookie('',secure,0)});}
      if(req.method==='GET'&&path==='/api/me'){
        const {employee}=auth(req);
        const revision=postgres?db.prepare('SELECT revision FROM timex_meta WHERE version=?').get(SCHEMA_VERSION).revision:
          [db.prepare('PRAGMA data_version').get().data_version,db.prepare('SELECT total_changes() n').get().n].join('.');
        const tag='"'+createHmac('sha256',otpSecret).update(JSON.stringify([employee,revision])).digest('hex')+'"';
        res.setHeader('ETag',tag);
        res.setHeader('Cache-Control','private, no-store');
        if(req.headers['if-none-match']===tag){res.writeHead(304);return res.end();}
        return json(res,200,{employee});
      }
      if((req.method==='GET'||req.method==='POST')&&(/^\/api\/(branches|employees)(?:\/|$)/.test(path)||path==='/api/account/password')){
        const payload=req.method==='POST'?await body(req):null;
        const {employee}=auth(req);
        if(path==='/api/account/password')rate('password:'+employee.id,8,900);
        const result=(path==='/api/account/password'?masterRoutes(db,employee,path,req.method,payload):mutate(employee,payload,store=>masterRoutes(store,employee,path,req.method,payload)));return json(res,200,result,path==='/api/account/password'?{'Set-Cookie':cookie('',secure,0)}:{});
      }
      if((req.method==='GET'||req.method==='POST')&&/^\/api\/(parties|vehicles|credit-rates|courier-lanes|bookings|booking-context|booking-edits)(?:\/|$)/.test(path)){
        const payload=req.method==='POST'?await body(req):null;const {employee}=auth(req);
        return json(res,200,mutate(employee,payload,store=>operationsRoutes(store,employee,path,req.method,payload,url)));
      }
      const print=/^\/api\/(bilties|manifests)\/([A-Za-z0-9.]{1,32})\/pdf$/.exec(path);
      if(req.method==='GET'&&print){
        const {employee}=auth(req);if(employee.must_change_password)throw fail(403,'Change your temporary password first.');
        const key=print[1]==='bilties'?print[2]:Number(print[2]);if(print[1]==='manifests'&&(!Number.isSafeInteger(key)||key<1||!/^\d+$/.test(print[2])))throw fail(400,'Invalid print ID.');
        const kind=print[1]==='bilties'?'bilty':'manifest',format=kind==='manifest'?'a4':(url.searchParams.get('format')||'a4');
        if(!['a4','a5','thermal','thermal58','thermal80'].includes(format))throw fail(400,'Invalid PDF format.');
        rate('print:'+employee.id,60,60);
        const document=kind==='bilty'?biltyForPrint(db,employee,key):manifestRoutes(db,employee,'/api/manifests/'+key,'GET',null);
        const bytes=await renderPdf(kind,format,document);
        const current=auth(req).employee;if(current.role!==employee.role||current.branch_id!==employee.branch_id||current.must_change_password)throw fail(403,'Print access changed. Refresh.'); // recheck role and session before sending
        if(kind==='bilty')biltyForPrint(db,current,key);else manifestRoutes(db,current,'/api/manifests/'+key,'GET',null);
        res.writeHead(200,{'Content-Type':'application/pdf','Content-Length':bytes.length,'Cache-Control':'no-store','Content-Disposition':'inline; filename="timex-'+kind+'-'+(kind==='manifest'?document.manifest.manifest_no:document.bilty_no)+'-'+format+'.pdf"'});return res.end(bytes);
      }
      if((req.method==='GET'||req.method==='POST')&&/^\/api\/(manifests|manifest-context)(?:\/|$)/.test(path)){
        const payload=req.method==='POST'?await body(req):null;const {employee}=auth(req);
        return json(res,200,mutate(employee,payload,store=>manifestRoutes(store,employee,path,req.method,payload)));
      }
      if((req.method==='GET'||req.method==='POST')&&/^\/api\/tracking(?:\/|$)/.test(path)){
        const {employee}=auth(req);
        const isDelivery=req.method==='POST'&&/^\/api\/tracking\/[A-Za-z0-9.]{1,32}\/deliver$/.test(path);
        if(isDelivery)rate('pod:'+employee.id,20,60);
        const payload=req.method==='POST'?await body(req,isDelivery?MAX_UPLOAD_JSON:8192):null;
        if(isDelivery){await compressUpload(payload,true);await verifyDocumentScan(payload,true);}
        // Recheck the session after the potentially large upload.
        const actor=auth(req).employee;
        const result=mutate(actor,payload,store=>trackingRoutes(store,actor,path,req.method,payload,url));
        if(req.method==='GET'&&path.endsWith('/pod')){
          const extension={'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png'}[result.pod_type];
          return sendAttachment(req,res,result.pod_bytes,'timex-pod-'+path.split('/')[3]+'.'+extension);
        }
        return json(res,200,result);
      }
      const invoicePrint=/^\/api\/accounts\/invoices\/(\d+)\/pdf$/.exec(path);
      if(req.method==='GET'&&invoicePrint){
        const {employee}=auth(req);rate('print:'+employee.id,60,60);
        const document=accountingRoutes(db,employee,'/api/accounts/invoices/'+invoicePrint[1],'GET',null,url);
        const bytes=await renderPdf('invoice','a4',document);
        accountingRoutes(db,auth(req).employee,'/api/accounts/invoices/'+invoicePrint[1],'GET',null,url);
        res.writeHead(200,{'Content-Type':'application/pdf','Content-Length':bytes.length,'Cache-Control':'no-store','Content-Disposition':'inline; filename="timex-invoice-'+document.invoice.invoice_no+'.pdf"'});
        return res.end(bytes);
      }
      if((req.method==='GET'||req.method==='POST')&&/^\/api\/accounts(?:\/|$)/.test(path)){
        const {employee}=auth(req);if(employee.must_change_password||!['owner','accountant'].includes(employee.role))throw fail(403,'Accounting permission denied.');
        const payload=req.method==='POST'?await body(req,32768):null;
        return json(res,200,mutate(auth(req).employee,payload,store=>accountingRoutes(store,auth(req).employee,path,req.method,payload,url)));
      }
      if((req.method==='GET'||req.method==='POST')&&/^\/api\/hr(?:\/|$)/.test(path)){
        const {employee}=auth(req);if(employee.must_change_password)throw fail(403,'Change your temporary password first.');
        if(req.method==='POST'&&path.endsWith('/whatsapp'))rate('whatsapp:'+employee.id,20,60);
        const upload=req.method==='POST'&&/\/documents(?:\/\d+)?$/.test(path);if(upload)rate('hr-upload:'+employee.id,20,60);
        const payload=req.method==='POST'?await body(req,upload?MAX_UPLOAD_JSON:16384):null;
        if(upload){await compressUpload(payload);await verifyDocumentScan(payload);}
        const result=mutate(auth(req).employee,payload,store=>hrRoutes(store,auth(req).employee,path,req.method,payload,url));
        if(result.attachment)return sendAttachment(req,res,result.attachment,'timex-hr-'+result.id+'.'+({'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png'}[result.mime]));
        if(req.method==='GET'&&path.endsWith('/pdf')){rate('print:'+employee.id,60,60);const bytes=await renderPdf('salary','a4',result);hrRoutes(db,auth(req).employee,path,req.method,null,url);res.writeHead(200,{'Content-Type':'application/pdf','Content-Length':bytes.length,'Cache-Control':'no-store','Content-Disposition':'inline; filename="timex-salary-'+result.slip.id+'.pdf"'});return res.end(bytes);}
        if(req.method==='POST'&&result.whatsappQueueId){result.whatsapp=await sendSalaryMessage(result.whatsappQueueId);delete result.whatsappQueueId;}
        return json(res,200,result);
      }
      if((req.method==='GET'||req.method==='POST')&&/^\/api\/vendors(?:\/|$)/.test(path)){
        const {employee}=auth(req);if(employee.role!=='owner'||employee.must_change_password)throw fail(403,'Vendor payment is Owner only.');
        const payload=req.method==='POST'?await body(req,32768):null;
        return json(res,200,mutate(auth(req).employee,payload,store=>vendorRoutes(store,auth(req).employee,path,req.method,payload,url)));
      }
      if((req.method==='GET'||req.method==='POST')&&/^\/api\/staff-cash(?:\/|$)/.test(path)){
        auth(req);
        const payload=req.method==='POST'?await body(req,8192):null;
        return json(res,200,(()=>{const actor=auth(req).employee;return mutate(actor,payload,store=>staffCashRoutes(store,actor,path,req.method,payload,url));})());
      }
      if(req.method==='GET'&&['/api/reports/context','/api/reports','/api/reports/csv','/api/reports/pdf'].includes(path)){
        const {employee}=auth(req);if(path.endsWith('/context'))return json(res,200,reportsContext(db,employee));
        const result=report(db,employee,url);
        if(path.endsWith('/csv')){const bytes=Buffer.from(reportCsv(result));res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="timex-'+result.type+'-'+result.from+'.csv"','Cache-Control':'no-store','Content-Length':bytes.length});return res.end(bytes);}
        if(path.endsWith('/pdf')){if(result.rows.length>500)throw fail(422,'PDF supports up to 500 report rows. Narrow the date range or use CSV.');rate('print:'+employee.id,60,60);const bytes=await renderPdf('report','a4',result);const current=auth(req).employee;if(current.role!==employee.role||current.branch_id!==employee.branch_id||current.must_change_password)throw fail(403,'Report access changed. Refresh.');report(db,current,url);res.writeHead(200,{'Content-Type':'application/pdf','Content-Disposition':'inline; filename="timex-'+result.type+'-'+result.from+'.pdf"','Cache-Control':'no-store','Content-Length':bytes.length});return res.end(bytes);}
        return json(res,200,result);
      }
      if((req.method==='GET'||req.method==='POST')&&/^\/api\/security(?:\/|$)/.test(path)){
        const {employee}=auth(req);requireOwner(employee);
        if(path==='/api/security/github-identities'){
          if(req.method==='GET')return json(res,200,{configured:!!github,employees:db.prepare('SELECT e.id,e.name,e.active,g.github_user_id,g.linked_at FROM employees e LEFT JOIN github_identities g ON g.employee_id=e.id ORDER BY e.name').all()});
          rate('github-link:'+employee.id,8,900);const data=await body(req);const id=String(data.employeeId||'').trim().toUpperCase();
          if(data.confirm!==true||typeof data.password!=='string'||data.password.length>512)throw fail(400,'Confirm verified GitHub identity using the current owner password.');
          db.exec('BEGIN IMMEDIATE');try{
            const owner=db.prepare("SELECT password_hash FROM employees WHERE id=? AND role='owner' AND active=1").get(employee.id);
            if(!owner||!verifyPassword(data.password,owner.password_hash))throw fail(403,'Current owner password is incorrect.');
            const target=db.prepare('SELECT id,active FROM employees WHERE id=?').get(id);if(!target||!target.active)throw fail(404,'Active employee not found.');
            if(data.unlink===true)db.prepare('DELETE FROM github_identities WHERE employee_id=?').run(id);
            else{
              const githubId=validateGithubId(data.githubUserId);
              if(db.prepare('SELECT 1 FROM github_identities WHERE github_user_id=? AND employee_id<>?').get(githubId,id))throw fail(409,'GitHub identity is already linked to another employee.');
              db.prepare('INSERT INTO github_identities(employee_id,github_user_id,linked_by,linked_at) VALUES(?,?,?,?) ON CONFLICT(employee_id) DO UPDATE SET github_user_id=excluded.github_user_id,linked_by=excluded.linked_by,linked_at=excluded.linked_at').run(id,githubId,employee.id,new Date().toISOString());
            }
            revoke(db,id);securityAudit(db,employee.id,data.unlink===true?'github_identity_unlinked':'github_identity_linked',id);db.exec('COMMIT');
          }catch(e){db.exec('ROLLBACK');throw e;}
          return json(res,200,{ok:true});
        }
        if(postgres&&path.startsWith('/api/security/backups')){
          if(req.method==='GET'&&path==='/api/security/backups')return json(res,200,{managed:true,configured:false,backups:[]});
          throw fail(409,'Use the PostgreSQL export command.');
        }
        if(path==='/api/security/backups'&&req.method==='GET')return json(res,200,await backups.status());
        if(path==='/api/security/backups'&&req.method==='POST'){
          const data=await body(req);requireOwner(auth(req).employee);if(data.confirm!==true)throw fail(400,'Confirm encrypted backup creation.');
          rate('backup:'+employee.id,4,3600);const result=await backups.create(employee.id);requireOwner(auth(req).employee);return json(res,200,{backup:result});
        }
        const match=/^\/api\/security\/backups\/([^/]+)$/.exec(path);
        if(match&&req.method==='GET'){
          rate('backup-download:'+employee.id,8,3600);const {file,size}=await backups.getFile(match[1]);try{const actor=auth(req).employee;requireOwner(actor);securityAudit(db,actor.id,'backup_downloaded',match[1]);res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+match[1]+'"','Cache-Control':'no-store','Content-Length':size});await pipeline(file.createReadStream({autoClose:false}),res);}finally{await file.close().catch(()=>{});}return;
        }
        const payload=req.method==='POST'?await body(req):null;
        return json(res,200,mutate(auth(req).employee,payload,store=>securityRoutes(store,auth(req).employee,path,req.method,payload,url)));
      }
      if(req.method==='GET'&&path==='/api/dashboard'){
        const {employee}=auth(req);
        if(employee.must_change_password)throw fail(403,'Change your temporary password first.');
        const isLocScoped=restricted(employee);
        const branches=employee.role==='owner'?db.prepare('SELECT id,name,code,active FROM branches ORDER BY name').all():db.prepare('SELECT id,name,code,active FROM branches WHERE id=?').all(employee.branch_id);
        const branch=url.searchParams.get('branch'); if(branch&&!branches.some(b=>String(b.id)===branch))throw fail(403,'Branch not available.');
        const scope=branch?Number(branch):employee.branch_id;
        const selectedBranch=(employee.role==='owner'&&!branch)?null:branches.find(b=>Number(b.id)===scope)||null;
        const where=employee.role==='owner'&&!branch?'1=1':'c.branch_id=?';const filter=isLocScoped?shipmentPredicate(employee):{sql:where,args:where==='1=1'?[]:[scope]};const args=filter.args;
        const date=businessDate();
        const phase=`CASE WHEN c.status='Delivered' THEN 'Delivered'
          WHEN r.resolved_at IS NOT NULL AND r.resolved_received=0 THEN 'Exception closed'
          WHEN r.item_id IS NOT NULL AND (r.received_nag<c.nag OR r.damaged_nag>0) AND r.resolved_at IS NULL THEN 'Exception open'
          WHEN i.inscan_at IS NOT NULL THEN 'Pending delivery' ELSE c.status END`;
        const scoped=`SELECT c.*, ${phase} phase, d.consignor_id, d.payment_mode FROM consignments c LEFT JOIN booking_details d ON d.consignment_id=c.id LEFT JOIN manifest_items i ON i.consignment_id=c.id AND i.released=0 LEFT JOIN manifests m ON m.id=i.manifest_id LEFT JOIN shipment_receipts r ON r.item_id=i.id WHERE ${filter.sql}`;
        const rawTotals=db.prepare(`WITH scoped AS (${scoped}) SELECT COUNT(*) total,COALESCE(SUM(nag),0) nag,COALESCE(SUM(phase='In transit'),0) transit,COALESCE(SUM(phase='Pending delivery' OR phase='Exception open'),0) arrived,COALESCE(SUM(phase='Pending delivery'),0) pending,COALESCE(SUM(phase='Exception open'),0) exceptions,COALESCE(SUM(phase='Exception closed'),0) closed,COALESCE(SUM(phase='Delivered'),0) delivered FROM scoped`).get(...args);
        const liveTotals={
          total:Number(rawTotals?.total||0),nag:Number(rawTotals?.nag||0),transit:Number(rawTotals?.transit||0),
          arrived:Number(rawTotals?.arrived||0),pending:Number(rawTotals?.pending||0),exceptions:Number(rawTotals?.exceptions||0),
          closed:Number(rawTotals?.closed||0),delivered:Number(rawTotals?.delivered||0),
        };
        const liveTrendRows=db.prepare(`WITH scoped AS (${scoped}) SELECT booked_on day,COUNT(*) count FROM scoped WHERE booked_on BETWEEN date(?,'-6 days') AND ? GROUP BY booked_on ORDER BY booked_on`).all(...args,date,date);
        const liveRecentRows=db.prepare(`WITH scoped AS (${scoped}) SELECT s.bilty_no,s.destination,s.nag,s.phase status,s.booked_on,s.payment_mode payment_type,COALESCE(p.name,'') consignor FROM scoped s LEFT JOIN parties p ON p.id=s.consignor_id ORDER BY s.id DESC LIMIT 8`).all(...args);
        const liveConsignors=db.prepare(`WITH scoped AS (${scoped}) SELECT COALESCE(NULLIF(TRIM(p.name),''),'Unspecified') name,COUNT(*) bookings,COALESCE(SUM(s.nag),0) nag,SUM(CASE WHEN s.phase='Delivered' THEN 1 ELSE 0 END) delivered FROM scoped s LEFT JOIN parties p ON p.id=s.consignor_id GROUP BY COALESCE(NULLIF(TRIM(p.name),''),'Unspecified') ORDER BY bookings DESC LIMIT 20`).all(...args);
        const livePayments=db.prepare(`WITH scoped AS (${scoped}) SELECT COALESCE(NULLIF(TRIM(payment_mode),''),'Legacy') label,COUNT(*) count,COALESCE(SUM(nag),0) nag FROM scoped GROUP BY COALESCE(NULLIF(TRIM(payment_mode),''),'Legacy')`).all(...args);
        const liveDests=db.prepare(`WITH scoped AS (${scoped}) SELECT COALESCE(NULLIF(TRIM(destination),''),'Unspecified') label,COUNT(*) count,COALESCE(SUM(nag),0) nag FROM scoped GROUP BY COALESCE(NULLIF(TRIM(destination),''),'Unspecified') ORDER BY count DESC LIMIT 20`).all(...args);

        // Merge seeded workbook_bookings for non-location-restricted users so Dashboard populates immediately after preset seed.
        let wbTotals={total:0,nag:0,pending:0,delivered:0};
        let wbTrendRows=[],wbRecentRows=[],wbConsignors=[],wbPayments=[],wbDests=[],trendDate=date,trendFallback=false;
        let workbookPreset=false;
        try{workbookPreset=Boolean(getPresetStatus(db).preset);}catch{}
        if(!isLocScoped){
          let wbWhere='1=1',wbArgs=[];
          if(selectedBranch){
            const bName=String(selectedBranch.name||'').trim().toUpperCase();
            wbWhere='UPPER(TRIM(source_station))=?';wbArgs=[bName];
          }
          wbWhere+=' AND NOT EXISTS (SELECT 1 FROM migration_booking_ids l WHERE l.source_booking_id=workbook_bookings.booking_id)';
          try{
            const wt=db.prepare(`SELECT COUNT(*) total,COALESCE(SUM(nag),0) nag,SUM(CASE WHEN delivery_status='Delivered' THEN 1 ELSE 0 END) delivered,SUM(CASE WHEN delivery_status<>'Delivered' THEN 1 ELSE 0 END) pending,MAX(NULLIF(booking_date,'')) max_date FROM workbook_bookings WHERE ${wbWhere}`).get(...wbArgs);
            wbTotals={total:Number(wt?.total||0),nag:Number(wt?.nag||0),delivered:Number(wt?.delivered||0),pending:Number(wt?.pending||0)};
            if(wbTotals.total>0){
              wbTrendRows=db.prepare(`SELECT booking_date day,COUNT(*) count FROM workbook_bookings WHERE ${wbWhere} AND booking_date BETWEEN date(?,'-6 days') AND ? GROUP BY booking_date ORDER BY booking_date`).all(...wbArgs,date,date);
              const hasRecent=liveTrendRows.some(r=>Number(r.count)>0)||wbTrendRows.some(r=>Number(r.count)>0);
              if(!hasRecent&&wt?.max_date){
                trendDate=String(wt.max_date);trendFallback=true;
                wbTrendRows=db.prepare(`SELECT booking_date day,COUNT(*) count FROM workbook_bookings WHERE ${wbWhere} AND booking_date BETWEEN date(?,'-6 days') AND ? GROUP BY booking_date ORDER BY booking_date`).all(...wbArgs,trendDate,trendDate);
              }
              wbRecentRows=db.prepare(`SELECT bilty_no,destination,nag,delivery_status status,booking_date booked_on,payment_type,from_party consignor FROM workbook_bookings WHERE ${wbWhere} ORDER BY booking_date DESC, bilty_no DESC LIMIT 8`).all(...wbArgs);
              wbConsignors=db.prepare(`SELECT UPPER(TRIM(from_party)) name,COUNT(*) bookings,COALESCE(SUM(nag),0) nag,SUM(CASE WHEN delivery_status='Delivered' THEN 1 ELSE 0 END) delivered FROM workbook_bookings WHERE ${wbWhere} AND TRIM(from_party)<>'' GROUP BY UPPER(TRIM(from_party)) ORDER BY bookings DESC LIMIT 20`).all(...wbArgs);
              wbPayments=db.prepare(`SELECT COALESCE(NULLIF(UPPER(TRIM(payment_type)),''),'Unspecified') label,COUNT(*) count,COALESCE(SUM(nag),0) nag FROM workbook_bookings WHERE ${wbWhere} GROUP BY COALESCE(NULLIF(UPPER(TRIM(payment_type)),''),'Unspecified')`).all(...wbArgs);
              wbDests=db.prepare(`SELECT COALESCE(NULLIF(UPPER(TRIM(destination)),''),'Unspecified') label,COUNT(*) count,COALESCE(SUM(nag),0) nag FROM workbook_bookings WHERE ${wbWhere} GROUP BY COALESCE(NULLIF(UPPER(TRIM(destination)),''),'Unspecified') ORDER BY count DESC LIMIT 20`).all(...wbArgs);
            }
          }catch{}
        }

        const totals={
          total:liveTotals.total+wbTotals.total,
          nag:liveTotals.nag+wbTotals.nag,
          transit:liveTotals.transit,
          arrived:liveTotals.arrived+wbTotals.pending,
          pending:liveTotals.pending+wbTotals.pending,
          exceptions:liveTotals.exceptions,
          closed:liveTotals.closed,
          delivered:liveTotals.delivered+wbTotals.delivered,
          liveTotal:liveTotals.total,
          workbookTotal:wbTotals.total,
        };
        const trendMap=new Map();
        for(const r of [...liveTrendRows,...wbTrendRows]){if(!r.day)continue;trendMap.set(r.day,(trendMap.get(r.day)||0)+Number(r.count||0));}
        const trend=[...trendMap.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([day,count])=>({day,count}));

        const recent=[
          ...liveRecentRows.map(r=>({bilty_no:r.bilty_no,destination:r.destination,nag:Number(r.nag||0),status:r.status,booked_on:r.booked_on,payment_type:r.payment_type||'',consignor:r.consignor||'',source:'live'})),
          ...wbRecentRows.map(r=>({bilty_no:String(r.bilty_no),destination:r.destination,nag:Number(r.nag||0),status:r.status,booked_on:r.booked_on,payment_type:r.payment_type||'',consignor:r.consignor||'',source:'workbook'})),
        ].sort((a,b)=>String(b.booked_on||'').localeCompare(String(a.booked_on||''))||(a.source==='live'?-1:1)).slice(0,8);

        const cMap=new Map();
        for(const r of [...liveConsignors,...wbConsignors]){
          const key=String(r.name||'Unspecified').trim().toUpperCase();if(!key)continue;
          const prev=cMap.get(key)||{name:key,bookings:0,nag:0,delivered:0};
          prev.bookings+=Number(r.bookings||0);prev.nag+=Number(r.nag||0);prev.delivered+=Number(r.delivered||0);
          cMap.set(key,prev);
        }
        const topConsignors=[...cMap.values()].sort((a,b)=>b.bookings-a.bookings||a.name.localeCompare(b.name)).slice(0,10).map(r=>({...r,pending:Math.max(0,r.bookings-r.delivered)}));

        const pMap=new Map();
        for(const r of [...livePayments,...wbPayments]){
          const key=String(r.label||'Unspecified').trim().toUpperCase();
          const prev=pMap.get(key)||{label:key,count:0,nag:0};
          prev.count+=Number(r.count||0);prev.nag+=Number(r.nag||0);
          pMap.set(key,prev);
        }
        const paymentSummary=[...pMap.values()].sort((a,b)=>b.count-a.count);

        const dMap=new Map();
        for(const r of [...liveDests,...wbDests]){
          const key=String(r.label||'Unspecified').trim().toUpperCase();
          const prev=dMap.get(key)||{label:key,count:0,nag:0};
          prev.count+=Number(r.count||0);prev.nag+=Number(r.nag||0);
          dMap.set(key,prev);
        }
        const topDestinations=[...dMap.values()].sort((a,b)=>b.count-a.count).slice(0,8);

        const totalParties=Number((employee.role==='owner'?db.prepare('SELECT COUNT(*) AS n FROM parties').get():db.prepare('SELECT COUNT(*) AS n FROM parties WHERE branch_id=?').get(employee.branch_id))?.n||0);
        const branchParties=selectedBranch?Number(db.prepare('SELECT COUNT(*) AS n FROM parties WHERE branch_id=? AND active=1').get(selectedBranch.id)?.n||0):totalParties;
        const missingFromBookings=(!isLocScoped&&employee.role==='owner'&&wbTotals.total>0)?countMissingBookingParties(db):0;
        const partySummary={totalParties,branchParties,missingFromBookings};

        return json(res,200,{employee,branches,totals,trend,trendDate,trendFallback,recent,topConsignors,paymentSummary,topDestinations,partySummary,workbookPreset,date,locationScoped:isLocScoped});
      }
      if(req.method==='GET'&&path==='/api/meta'){
        const {employee}=auth(req);
        const preset=getPresetStatus(db);
        const deploy=resolveDeployMode();
        const gps=db.prepare('SELECT enabled FROM wheelseye_config WHERE id=1').get();
        return json(res,200,{name:'TimeX Logistics',version:'1.1.0',schemaVersion:SCHEMA_VERSION,dialect:postgres?'postgres':'sqlite',role:employee.role,workbookPreset:preset.preset,presetAppliedAt:preset.appliedAt||null,deployMode:deploy.mode,wheelseyeEnabled:Boolean(gps?.enabled)});
      }
      if(path.startsWith('/api/workbook')){
        const {employee}=auth(req);
        if(employee.must_change_password)throw fail(403,'Change your temporary password first.');
        const payload=req.method==='POST'?await body(req,20*1024*1024):null;
        const result=mutate(employee,payload,store=>workbookRoutes(store,employee,req.method,path,url,payload));
        if(result!==undefined)return json(res,200,result);
      }
      if(req.method==='POST'&&path==='/api/integrations/wheelseye/webhook'){
        rate('wheelseye-webhook:'+clientIp(req),120,60);
        const payload=await body(req,512*1024);
        return json(res,200,await wheelseyeWebhookRoute(db,req,payload,{secretKey:otpSecret}));
      }
      if(path.startsWith('/api/integrations/wheelseye')){
        const {employee}=auth(req);
        if(employee.must_change_password)throw fail(403,'Change your temporary password first.');
        const payload=req.method==='POST'?await body(req,2*1024*1024):null;
        const execute=store=>wheelseyeRoutes(store,employee,req.method,path,url,payload,wheelseyeFetch,{secretKey:otpSecret,publicOrigin});
        const result=await (req.method==='POST'&&!['/api/integrations/wheelseye/sync','/api/integrations/wheelseye/credentials'].includes(path)?mutate(employee,payload,execute):execute(db));
        if(result!==undefined)return json(res,200,result);
      }
      if(path.startsWith('/api/migrations')){
        const {employee}=auth(req);
        if(employee.must_change_password)throw fail(403,'Change your temporary password first.');
        const payload=req.method==='POST'?await body(req,8*1024*1024):null;
        const result=await migrationsRoutes(db,employee,req.method,path,url,payload);
        if(result&&result._rawSql){
          const snap=result._rawSql;
          res.writeHead(200,{
            'Content-Type':'application/sql; charset=utf-8',
            'Content-Disposition':`attachment; filename="${snap.filename}"`,
            'X-Content-SHA256':snap.checksum,
            'Cache-Control':'private, no-store',
          });
          return res.end(snap.sql);
        }
        if(result!==undefined)return json(res,200,result);
      }
      json(res,404,{error:'Not found'});
    }catch(e){const status=e.status||500;if(!res.headersSent){res.removeHeader?.('X-TimeX-DB-Commit');json(res,status,{error:e.status?e.message:'Something went wrong.',...(status>=500?{requestId}:{})},status===503?{'Retry-After':'5'}:{});}else res.end();if(status>=500)console.error(JSON.stringify({event:'request_failure',requestId,module:moduleName,stage:authStage||'request',status,code:typeof e.code==='string'&&/^[A-Z0-9_]{1,32}$/.test(e.code)?e.code:'UNEXPECTED'}));}
  });
  if(postgres)return server;
  server.on('listening',()=>backups.start());server.on('close',()=>{backups.stop().finally(()=>db.close());});return server;
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  const production=process.env.NODE_ENV==='production';
  if(production){
    try{
      const origin=new URL(process.env.TIMEX_PUBLIC_ORIGIN);
      const otpConfig=otpConfiguration(process.env);
      const waRequested=process.env.TIMEX_WHATSAPP_WEBHOOK||process.env.TIMEX_WHATSAPP_WEBHOOK_TOKEN;
      if(!process.env.TIMEX_DB||!isAbsolute(process.env.TIMEX_DB)||origin.protocol!=='https:'||origin.origin!==process.env.TIMEX_PUBLIC_ORIGIN||(loginOtpRequired()&&!otpConfig)||(waRequested&&!webhookConfig(process.env.TIMEX_WHATSAPP_WEBHOOK,process.env.TIMEX_WHATSAPP_WEBHOOK_TOKEN))||!process.env.TIMEX_OTP_SECRET||process.env.TIMEX_OTP_SECRET.length<32||process.env.TIMEX_DEV_OTP==='1')throw Error();
      await validateBackupSettings({dir:process.env.TIMEX_BACKUP_DIR,key:process.env.TIMEX_BACKUP_KEY,hour:process.env.TIMEX_BACKUP_HOUR});
    }catch{console.error('Production requires an absolute persistent database path, exact HTTPS public origin, private encrypted backup directory/key, valid backup hour, approved OTP gateway or direct provider configuration when OTP is enabled, and 32+ character OTP secret; development OTP must be disabled.');process.exit(1);}
  }
  const port=Number(process.env.PORT||3000);
  if(!Number.isInteger(port)||port<0||port>65535){console.error('Invalid PORT.');process.exit(1);}
  const db=openDb();
  if(process.env.TIMEX_AUTO_PRESET_FILE&&!getPresetStatus(db).preset){
    try{
      const result=presetWorkbookOnce(db,loadWorkbookBundle(process.env.TIMEX_AUTO_PRESET_FILE),{appliedBy:'auto-boot'});
      console.log(JSON.stringify({event:'workbook_preset',skipped:result.skipped,sheets:result.sheetCount,rows:result.rowCount}));
    }catch(err){
      console.error(JSON.stringify({event:'workbook_preset_failed',message:err.message}));
    }
  }
  const server=makeServer({db});
  server.listen(port,'127.0.0.1',()=>console.log('TimeX Logistics: http://127.0.0.1:'+server.address().port));
  let stopping=false;
  const shutdown=()=>{if(stopping)return;stopping=true;server.close();};
  process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
}

