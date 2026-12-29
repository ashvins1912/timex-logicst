import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildMessaging,webhookConfig,otpConfiguration} from '../apps/api/src/services/messaging.js';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';
import {validPair} from '../apps/api/src/services/otp-contacts.js';

test('SMS/email and official WhatsApp gateway contract checks acknowledgements and preserves idempotency',async()=>{
 const env={TIMEX_OTP_WEBHOOK:'https://otp.example.invalid/send',TIMEX_OTP_WEBHOOK_TOKEN:'test-token',TIMEX_WHATSAPP_WEBHOOK:'https://wa.example.invalid/send',TIMEX_WHATSAPP_WEBHOOK_TOKEN:'test-wa-token'};
 const calls=[];let response={accepted:true};
 const m=buildMessaging({env,secure:true,fetchImpl:async(url,init)=>{calls.push({url:String(url),...init,body:JSON.parse(init.body)});return new Response(JSON.stringify(response),{status:200});}});
 assert.deepEqual(m.status,{otp:'configured',whatsapp:'configured'});
 await m.deliverOtp('+919999999999','123456','sms');await m.deliverOtp('test@example.invalid','654321','email');
 assert.deepEqual(calls[0].body,{destination:'+919999999999',channel:'sms',code:'123456',expiresInSeconds:300});assert.equal(calls[1].body.channel,'email');
 assert.equal(calls[0].headers.Authorization,'Bearer test-token');assert.equal(calls[0].redirect,'error');
 await assert.rejects(m.deliverOtp('test@example.invalid','123456','sms'),/Invalid/);
 response={accepted:false};await assert.rejects(m.deliverOtp('test@example.invalid','123456','email'),/not confirmed/);
 const payload={to:'+919999999999',idempotencyKey:'timex-salary-1',filename:'TimeX-Salary-2026-01.pdf',mimeType:'application/pdf',documentBase64:Buffer.from('%PDF-synthetic').toString('base64'),salaryMonth:'2026-01'};
 response={messageId:'synthetic-id'};assert.deepEqual(await m.deliverSalaryWhatsApp(payload),{messageId:'synthetic-id'});assert.equal(calls.at(-1).headers['Idempotency-Key'],payload.idempotencyKey);assert.deepEqual(calls.at(-1).body,payload);
 response={};await assert.rejects(m.deliverSalaryWhatsApp(payload),/not confirmed/);
 response={accepted:true,extra:'x'.repeat(17000)};await assert.rejects(m.deliverOtp('test@example.invalid','123456','email'),/too large/);
 assert.equal(webhookConfig('http://otp.example.invalid','token'),null);assert.equal(webhookConfig('https://u:p@otp.example.invalid','token'),null);assert.equal(webhookConfig('https://otp.example.invalid','REPLACE_ME'),null);
 assert.equal(buildMessaging({env:{},secure:true}).status.otp,'not-configured');
});

test('employee chooses only registered SMS/email; alternate contact edit revokes sessions and OTP',async t=>{
 const db=openDb(':memory:');db.exec("INSERT INTO branches(id,code,name) VALUES(1,'A','Branch A')");
 const pw='StrongPassword123';const insert=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,otp_secondary,role,branch_id) VALUES(?,?,?,?,?,?,?)');
 insert.run('OWNER','Owner',hashPassword(pw),'owner@example.invalid','+919888888888','owner',null);
 insert.run('STAFF','Staff',hashPassword(pw),'staff@example.invalid','+919999999999','staff',1);
 const codes=[];const server=makeServer({db,deliverOtp:async(destination,code,channel)=>codes.push({destination,code,channel})});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 async function req(path,data,cookie){const r=await fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(id,channel){const l=await req('login',{employeeId:id,password:pw,otpChannel:channel,destination:'attacker@example.invalid'});assert.equal(l.status,200);const c=codes.at(-1);assert.equal(c.channel,channel);assert.notEqual(c.destination,'attacker@example.invalid');const v=await req('verify',{challenge:l.data.challenge,code:c.code});assert.equal(v.status,200);return v.cookie;}
 const owner=await login('OWNER','email'),staff=await login('STAFF','sms');assert.equal(codes.at(-1).destination,'+919999999999');
 assert.equal((await req('security/messaging',undefined,staff)).status,403);
 assert.deepEqual((await req('security/messaging',undefined,owner)).data,{otp:'test-adapter',whatsapp:'not-configured'});
 const l=await req('login',{employeeId:'STAFF',password:pw,otpChannel:'email'});assert.equal(l.status,200);const emailOtp=codes.at(-1);assert.equal(emailOtp.destination,'staff@example.invalid');
 const data={name:'Staff',otpDestination:'staff@example.invalid',otpSecondary:'+919777777777',role:'staff',branchId:1,active:true};
 assert.equal((await req('employees/STAFF',{...data,otpSecondary:'another@example.invalid'},owner)).status,400);
 assert.equal((await req('employees/STAFF',data,owner)).status,200);
 assert.equal((await req('me',undefined,staff)).status,401);assert.equal((await req('verify',{challenge:l.data.challenge,code:emailOtp.code})).status,401);
 await login('STAFF','sms');assert.equal(codes.at(-1).destination,data.otpSecondary);
 assert.equal((await req('login',{employeeId:'STAFF',password:pw,otpChannel:'attacker'})).status,400);
 assert.equal(validPair('x@example.invalid','y@example.invalid'),false);
 assert.match(await (await fetch(base+'/')).text(),/name="otpChannel"/);
});


test('direct Resend and MSG91 OTP adapters use fixed HTTPS endpoints, explicit pilot and fail-closed config',async()=>{
 const env={TIMEX_RESEND_API_KEY:'synthetic-email-token',TIMEX_RESEND_FROM:'otp@example.invalid',TIMEX_MSG91_AUTHKEY:'synthetic-sms-token',TIMEX_MSG91_TEMPLATE_ID:'synthetic_template',TIMEX_MSG91_OTP_VARIABLE:'OTP',TIMEX_OTP_CHANNELS:'email,sms'};
 const calls=[];let response={id:'test-email-id'},status=200;
 const fetchImpl=async(url,init)=>{calls.push({url:String(url),headers:init.headers,body:JSON.parse(init.body),redirect:init.redirect});return new Response(JSON.stringify(response),{status});};
 const m=buildMessaging({env,secure:true,fetchImpl});assert.equal(m.status.otp,'configured');
 await m.deliverOtp('synthetic@example.invalid','123456','email');
 assert.equal(calls[0].url,'https://api.resend.com/emails');assert.equal(calls[0].headers.Authorization,'Bearer synthetic-email-token');assert.deepEqual(calls[0].body.to,['synthetic@example.invalid']);assert.match(calls[0].body.text,/123456/);assert.equal(calls[0].redirect,'error');
 response={type:'success',message:'test-msg-id'};await m.deliverOtp('+919999999999','654321','sms');
 assert.equal(calls[1].url,'https://control.msg91.com/api/v5/flow');assert.equal(calls[1].headers.authkey,'synthetic-sms-token');assert.equal(calls[1].headers.Authorization,undefined);assert.deepEqual(calls[1].body,{template_id:'synthetic_template',short_url:'0',recipients:[{mobiles:'919999999999',OTP:'654321'}]});
 const n=calls.length;
 await assert.rejects(m.deliverOtp('other@example.invalid','111111','sms'),/Invalid/);
 await assert.rejects(m.deliverOtp('+15555555555','111111','sms'),/Invalid/);
 await assert.rejects(m.deliverOtp('other@example.invalid','bad','email'),/Invalid/);assert.equal(calls.length,n);
 response={type:'error',message:'do not reveal'};await assert.rejects(m.deliverOtp('+919999999999','654321','sms'),/not confirmed/);
 response={id:'test-id'};status=403;await assert.rejects(m.deliverOtp('synthetic@example.invalid','123456','email'),/rejected/);
 status=200;response={};
 await assert.rejects(m.deliverOtp('synthetic@example.invalid','123456','email'),/not confirmed/);
 for(const bad of [
  {...env,TIMEX_MSG91_AUTHKEY:''},{...env,TIMEX_MSG91_OTP_VARIABLE:'mobiles'},{...env,TIMEX_RESEND_FROM:'bad\n@example.invalid'},
  {...env,TIMEX_OTP_WEBHOOK:'https://example.invalid/send',TIMEX_OTP_WEBHOOK_TOKEN:'gateway-token'},{...env,TIMEX_OTP_CHANNELS:'email'},{...env,TIMEX_OTP_CHANNELS:'sms'}]){
  assert.equal(otpConfiguration(bad),null);assert.equal(buildMessaging({env:bad,secure:true}).status.otp,'not-configured');
 }
 const pilot={TIMEX_RESEND_API_KEY:env.TIMEX_RESEND_API_KEY,TIMEX_RESEND_FROM:env.TIMEX_RESEND_FROM,TIMEX_OTP_CHANNELS:'email'};
 assert.equal(otpConfiguration({...pilot,TIMEX_OTP_CHANNELS:undefined}),null);
 const p=buildMessaging({env:pilot,secure:true,fetchImpl});assert.equal(p.status.otp,'configured-email-only');response={id:'pilot-id'};await p.deliverOtp('synthetic@example.invalid','123456','email');const last=calls.length;
 await assert.rejects(p.deliverOtp('+919999999999','123456','sms'),/unavailable/);assert.equal(calls.length,last);
});
