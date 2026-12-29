import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';
test('GitHub approval, PKCE, one-time state, OTP and disabled-by-default provider',async t=>{
 const db=openDb(':memory:'),password='local-owner-password';
 const seed=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role) VALUES(?,?,?,?,?)');
 seed.run('TX-OWNER','Test owner',hashPassword(password),'test@example.invalid','owner');
 seed.run('TX-OTHER','Test other',hashPassword(password),'other@example.invalid','accountant');
 const before=process.env.TIMEX_DISABLE_LOGIN_OTP;delete process.env.TIMEX_DISABLE_LOGIN_OTP;
 t.after(()=>{if(before===undefined)delete process.env.TIMEX_DISABLE_LOGIN_OTP;else process.env.TIMEX_DISABLE_LOGIN_OTP=before;});
 let otp,challengeHash,identity=123,exchanges=0;
 const config={clientId:'mock-client',clientSecret:'mock-secret',callback:'https://test.invalid/api/auth/github/callback'};
 const options={db,secure:false,otpSecret:'x'.repeat(32),deliverOtp:async(_,code)=>{otp=code;},githubAuthConfig:config,
  githubFetch:async(url,opts)=>{
   if(url.includes('access_token')){exchanges++;assert.equal(opts.body.get('redirect_uri'),config.callback);assert.equal(createHash('sha256').update(opts.body.get('code_verifier')).digest('base64url'),challengeHash);return Response.json({access_token:'mock-access-token'});}
   assert.equal(url,'https://api.github.com/user');assert.equal(opts.headers.Authorization,'Bearer mock-access-token');return Response.json({id:identity});
  }};
 const server=makeServer(options);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const root='http://127.0.0.1:'+server.address().port+'/api/';
 const call=async(path,body,cookie='')=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{cookie,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'});
 const cookie=(r,name)=>r.headers.getSetCookie().find(x=>x.startsWith(name+'='))?.split(';')[0];
 const start=async()=>{const r=await call('auth/github/start');assert.equal(r.status,303);const u=new URL(r.headers.get('location'));assert.equal(u.hostname,'github.com');assert.equal(u.searchParams.get('code_challenge_method'),'S256');challengeHash=u.searchParams.get('code_challenge');return {s:u.searchParams.get('state'),c:cookie(r,'timex_gh_state')};};
 const finish=(s,c)=>call('auth/github/callback?code=mock-code&state='+s,undefined,c);
 assert.equal((await (await call('auth/github/status')).json()).enabled,true);
 let a=await start();assert.equal((await finish('0'.repeat(64),a.c)).headers.get('location'),'/?github=failed');assert.equal(exchanges,0);
 assert.equal((await finish(a.s,a.c)).headers.get('location'),'/?github=failed');assert.equal(exchanges,1);
 assert.equal((await finish(a.s,a.c)).headers.get('location'),'/?github=failed');assert.equal(exchanges,1);
 const login=await (await call('login',{employeeId:'TX-OWNER',password})).json();
 let res=await call('verify',{challenge:login.challenge,code:otp});let owner=cookie(res,'timex_session');assert.ok(owner);
 const link={employeeId:'TX-OWNER',githubUserId:'123',confirm:true,password};
 assert.equal((await call('security/github-identities',link)).status,401);
 assert.equal((await call('security/github-identities',{...link,password:'wrong'},owner)).status,403);
 assert.equal((await call('security/github-identities',link,owner)).status,200);
 assert.equal((await call('me',undefined,owner)).status,401);
 a=await start();res=await finish(a.s,a.c);assert.equal(res.headers.get('location'),'/');assert.equal(cookie(res,'timex_session'),undefined);
 const challengeCookie=cookie(res,'timex_gh_challenge');assert.ok(challengeCookie);
 const status=await (await call('auth/github/status',undefined,challengeCookie)).json();assert.ok(status.challenge);
 assert.equal((await call('me')).status,401);
 assert.equal((await call('verify',{challenge:status.challenge,code:'000000'})).status,401);
 res=await call('verify',{challenge:status.challenge,code:otp});owner=cookie(res,'timex_session');assert.ok(owner);
 assert.equal((await (await call('me',undefined,owner)).json()).employee.id,'TX-OWNER');
 assert.equal((await call('security/github-identities',{...link,employeeId:'TX-OTHER'},owner)).status,409);
 assert.equal(db.prepare('SELECT count(*) n FROM github_identities').get().n,1);
 identity=456;a=await start();assert.equal((await finish(a.s,a.c)).headers.get('location'),'/?github=failed');
 // Disabled flags do not accidentally grant GitHub access.
 const disabled=makeServer({...options,db:openDb(':memory:'),githubAuthConfig:null});await new Promise(r=>disabled.listen(0,'127.0.0.1',r));t.after(()=>disabled.close());
 assert.equal((await (await fetch('http://127.0.0.1:'+disabled.address().port+'/api/auth/github/status')).json()).enabled,false);
});
