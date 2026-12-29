// Optional GitHub App user authorization. No automatic account provisioning,
// email matching, GitHub token persistence, or bypass of the TimeX OTP policy.
import {randomBytes,createHash,createHmac,timingSafeEqual} from 'node:crypto';
const fail=(status,message)=>Object.assign(Error(message),{status});
const sha=v=>createHash('sha256').update(v).digest('hex');
const validId=v=>typeof v==='string'&&/^[1-9]\d{0,19}$/.test(v);
const cookieValue=(req,name)=>new RegExp('(?:^|;\\s*)'+name+'=([^;]*)(?:;|$)').exec(req.headers.cookie||'')?.[1];
const stateCookie=(value,maxAge)=>'timex_gh_state='+value+'; Path=/api/auth/github; HttpOnly; Secure; SameSite=Lax; Max-Age='+maxAge;
const challengeCookie=(value,maxAge)=>'timex_gh_challenge='+value+'; Path=/api/auth/github; HttpOnly; Secure; SameSite=Strict; Max-Age='+maxAge;
const sign=(secret,v)=>createHmac('sha256',secret).update('github-oauth:'+v).digest('hex');
export const clearGithubState=()=>stateCookie('',0);
export const githubChallengeCookie=challenge=>challengeCookie(challenge,300);
export const clearGithubChallenge=()=>challengeCookie('',0);
export function readGithubChallenge(req){const v=cookieValue(req,'timex_gh_challenge');return /^[a-f0-9]{64}$/.test(v??'')?v:null;}
export function githubConfig(origin,env=process.env){
 if(env.TIMEX_GITHUB_LOGIN!=='true'||!env.TIMEX_GITHUB_CLIENT_ID||!env.TIMEX_GITHUB_CLIENT_SECRET||!origin)return null;
 try{const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||u.username||u.password)return null;}
 catch{return null;}
 return {clientId:env.TIMEX_GITHUB_CLIENT_ID,clientSecret:env.TIMEX_GITHUB_CLIENT_SECRET,callback:origin+'/api/auth/github/callback'};
}
export function beginGithub(db,cfg,secret,now=Date.now()){
 if(!cfg)throw fail(503,'GitHub sign-in is not configured.');
 const state=randomBytes(32).toString('hex'),verifier=randomBytes(48).toString('base64url'),payload=state+'.'+verifier;
 db.prepare("DELETE FROM rate_limits WHERE key LIKE 'github-oauth:%' AND expires<=?").run(now);
 db.prepare('INSERT INTO rate_limits(key,count,expires) VALUES(?,0,?)').run('github-oauth:'+sha(state),now+300000);
 const url=new URL('https://github.com/login/oauth/authorize');
 url.search=new URLSearchParams({client_id:cfg.clientId,redirect_uri:cfg.callback,state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}).toString();
 return {url:url.href,cookie:stateCookie(payload+'.'+sign(secret,payload),300)};
}
async function safeJson(response){
 if(!response.ok)throw fail(503,'GitHub sign-in is unavailable.');
 const raw=await response.text();if(Buffer.byteLength(raw)>65536)throw fail(503,'GitHub sign-in is unavailable.');
 try{return JSON.parse(raw);}catch{throw fail(503,'GitHub sign-in is unavailable.');}
}
export async function finishGithub(db,cfg,secret,req,url,{fetcher=fetch,now=Date.now()}={}){
 if(!cfg)throw fail(503,'GitHub sign-in is not configured.');
 const code=url.searchParams.get('code'),state=url.searchParams.get('state');
 const v=cookieValue(req,'timex_gh_state')?.split('.');
 if(!v||v.length!==3||!code||code.length>512||!/^[a-f0-9]{64}$/.test(state??'')||v[0]!==state||!/^[A-Za-z0-9_-]{64}$/.test(v[1])||!/^[a-f0-9]{64}$/.test(v[2])||!timingSafeEqual(Buffer.from(v[2],'hex'),Buffer.from(sign(secret,v[0]+'.'+v[1]),'hex')))throw fail(403,'Invalid or expired GitHub sign-in. Start again.');
 const consumed=db.prepare('DELETE FROM rate_limits WHERE key=? AND expires>?').run('github-oauth:'+sha(state),now);
 if(consumed.changes!==1)throw fail(403,'Invalid or expired GitHub sign-in. Start again.');
 const tokenResponse=await fetcher('https://github.com/login/oauth/access_token',{method:'POST',headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:cfg.clientId,client_secret:cfg.clientSecret,code,redirect_uri:cfg.callback,code_verifier:v[1]}),redirect:'error',signal:AbortSignal.timeout(10000)});
 const token=await safeJson(tokenResponse);
 if(typeof token?.access_token!=='string'||!token.access_token||token.access_token.length>4096||/[\r\n]/.test(token.access_token))throw fail(401,'GitHub sign-in was not authorized.');
 const profile=await safeJson(await fetcher('https://api.github.com/user',{headers:{Authorization:'Bearer '+token.access_token,Accept:'application/vnd.github+json','User-Agent':'TimeX-Logistics'},redirect:'error',signal:AbortSignal.timeout(10000)}));
 const id=Number.isSafeInteger(profile?.id)?String(profile.id):profile?.id;
 if(!validId(id))throw fail(401,'GitHub identity could not be verified.');
 return id;
}
export function validateGithubId(id){if(!validId(id))throw fail(400,'Enter the verified numeric GitHub user ID.');return id;}
