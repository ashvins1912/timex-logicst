import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {openDb} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';

test('release UI assets are served with expected MIME types and client JavaScript parses',async t=>{
 const html=await readFile('apps/api/public/index.html','utf8');
 assert.ok(html.includes('id="vendor-page"')&&html.includes('id="vendor-payment-form"'));
 assert.ok(html.includes('id="staff-cash-page"')&&html.includes('id="staff-cash-deposit-form"')&&html.includes('id="staff-cash-bilty-body"'));
 const ids=Array.from(html.matchAll(/\bid="([^"]+)"/g),m=>m[1]);assert.equal(new Set(ids).size,ids.length,'duplicate HTML IDs');
 const customer=await readFile('apps/api/public/customer-track.html','utf8');
 const paths=Array.from((html+customer).matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g),m=>m[1]);
 const scripts=(await readdir('apps/api/public')).filter(x=>x.endsWith('.js'));
 for(const name of scripts){assert.ok(paths.some(path=>path.replace(/^\.?\//,'')===name),name+' is referenced');execFileSync(process.execPath,['--check','apps/api/public/'+name]);}
 const app=makeServer({db:openDb(':memory:')});await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>app.close(r)));
 const base='http://127.0.0.1:'+app.address().port;
 for(const path of paths){
  const r=await fetch(new URL(path,base));assert.equal(r.status,200,path);
  assert.match(r.headers.get('content-type'),path.endsWith('.js')?/javascript/:/text\/css/);
  assert.ok((await r.text()).length>0);
 }
 for(const path of ['/api/dashboard','/api/security/messaging','/api/bookings','/api/hr/context','/api/reports/context','/api/staff-cash','/api/staff-cash/context','/api/vendors/context']){
  const r=await fetch(base+path);assert.equal(r.status,401,path);await r.text();
 }
 assert.equal((await fetch(base+'/track')).status,200);
 assert.equal((await fetch(base+'/assets/timex-logo.jpg')).status,200);
 for(const path of ['/db.js','/server.js','/package.json','/.env','/data/timex.sqlite'])assert.equal((await fetch(base+path)).status,404,path);
});
