import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {openDb,hashPassword} from '../packages/db/src/db.js';
import {makeServer} from '../apps/api/src/server.js';
import {postgres} from '../packages/db/src/cloud/postgres.js';

test('selected location permissions isolate bookings, inbound deliveries, prints and direct endpoints; owner changes revoke sessions',async t=>{
 const pg=process.env.TIMEX_TEST_POSTGRES==='1';
 if(pg&&(
  process.env.TIMEX_DISPOSABLE_DB!=='yes'||process.env.VERCEL||
  !['localhost','127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname)
 ))throw Error('Location regression requires disposable localhost PostgreSQL');
 const db=pg?postgres():openDb(':memory:'),password='TestStrongPassword123';
 if(pg){
  assert.equal(db.prepare('SELECT version FROM timex_meta').get().version,33);
  // Reject an already-seeded database before writing any fixture data.
  for(const table of ['employees','branches','parties','vehicles','consignments','manifests']){
   assert.equal(Number(db.prepare('SELECT COUNT(*) count FROM '+table).get().count),0,'Expected a fresh migrated database: '+table);
  }
 }else assert.equal(db.prepare('PRAGMA user_version').get().user_version,33);
 const seed=`INSERT INTO branches(id,code,name) VALUES(1,'HUB','Hub'),(2,'OTHER','Other'),(3,'THIRD','Third');
 INSERT INTO parties(id,branch_id,code,name,city) VALUES(1,1,'A','Test A','Hub'),(2,1,'B','Test B','Hub'),(3,2,'A','Test C','Other'),(4,2,'B','Test D','Other');
 INSERT INTO vehicles(id,branch_id,registration,vehicle_type,capacity_grams) VALUES(1,2,'TEST VEHICLE','Truck',1000000),(2,1,'TEST VEHICLE 2','Truck',1000000),(3,1,'TEST VEHICLE 3','Truck',1000000);`;
 if(pg){
  db.exec('BEGIN IMMEDIATE');
  try{
   for(const statement of seed.split(';').map(s=>s.trim()).filter(Boolean))db.prepare(statement).run();
   db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
 }else db.exec(seed);
 const insert=db.prepare('INSERT INTO employees(id,name,password_hash,otp_destination,role,branch_id) VALUES(?,?,?,?,?,?)'),hash=hashPassword(password);
 for(const [id,role,branch] of [['OWNER','owner',null],['MGR','admin',1],['STAFF','staff',1],['PEER','staff',1],['ORIGIN','admin',2],['REMOTE','staff',3]])insert.run(id,id,hash,id.toLowerCase()+'@example.com',role,branch);
 let otp;const server=makeServer({db,deliverOtp:async(_,code)=>{otp=code;}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const base='http://127.0.0.1:'+server.address().port;
 const raw=(path,data,cookie)=>fetch(base+'/api/'+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(data===undefined?{}:{body:JSON.stringify(data)})});
 const req=async(path,data,cookie)=>{const r=await raw(path,data,cookie);return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};};
 async function login(employeeId){const a=await req('login',{employeeId,password});assert.equal(a.status,200);const b=await req('verify',{challenge:a.data.challenge,code:otp});assert.equal(b.status,200);return b.cookie;}
 const owner=await login('OWNER'),manager=await login('MGR'),peer=await login('PEER'),origin=await login('ORIGIN'),remote=await login('REMOTE');let staff=await login('STAFF');
 const draft=(branchId,destination)=>({clientId:randomUUID(),capturedAt:new Date().toISOString(),branchId,consignorId:branchId===1?1:3,consigneeId:branchId===1?2:4,vehicleId:null,destination,goods:'Boxes',nag:1,weightKg:'1',rate:'50',rateMode:'NAG',otherCharges:'0',paymentMode:'TO-PAY'});
 const book=async(b,d,c)=>{const r=await req('bookings',draft(b,d),c);assert.equal(r.status,200,JSON.stringify(r.data));return r.data.booking;};
 const own=await book(1,'Unlisted',staff),visible=await book(1,'  NORTH   ROAD ',peer),hidden=await book(1,'South Road',peer);
 const inbound=await book(2,'North Road',origin),otherInbound=await book(2,'South Road',origin);
 const m=await req('manifests',{originBranchId:2,destinationBranchId:1,vehicleId:1,driverName:'Test',driverPhone:'',remarks:'',consignmentIds:[inbound.id,otherInbound.id]},origin);assert.equal(m.status,200,JSON.stringify(m.data));
 const mid=m.data.manifest.id;
 for(const b of [inbound,otherInbound]){
  for(const action of ['load','outscan'])assert.equal((await req('manifests/'+mid+'/'+action,{biltyNo:b.bilty_no},origin)).status,200);
 }
 assert.equal((await req('manifests/'+mid+'/dispatch',{},origin)).status,200);

 const common={name:'STAFF',role:'staff',branchId:1,active:true,otpDestination:'staff@example.com'};
 const selection={...common,locationMode:'selected',allowedLocations:[' north Road ']};
 assert.equal((await req('employees/STAFF',selection,manager)).status,403);
 assert.equal((await req('employees/STAFF',{...selection,allowedLocations:['North Road','NORTH   ROAD']},owner)).status,400);
 assert.equal((await req('employees/STAFF',selection,owner)).status,200);
 assert.equal((await req('me',undefined,staff)).status,401);
 staff=await login('STAFF');assert.equal((await req('me',undefined,staff)).data.employee.location_restricted,1);
 assert.equal((await req('hr/context',undefined,staff)).data.employees.length,1);
 assert.equal((await req('hr/employees/PEER/attendance?month=2026-12',undefined,staff)).status,403);
 const bookings=await req('bookings',undefined,staff);assert.equal(bookings.status,200);assert.deepEqual(new Set(bookings.data.bookings.map(r=>r.id)),new Set([own.id,visible.id]));assert.equal(bookings.data.summary.count,2);
 assert.equal((await req('bookings?bilty='+hidden.bilty_no,undefined,staff)).data.total,0);
 const dash=await req('dashboard',undefined,staff);assert.equal(dash.status,200);assert.equal(dash.data.locationScoped,true);assert.equal(dash.data.totals.total,3);assert.equal(dash.data.totals.nag,3);
 assert.deepEqual(new Set(dash.data.recent.map(r=>r.bilty_no)),new Set([own.bilty_no,visible.bilty_no,inbound.bilty_no]));
 assert.equal(dash.data.trend.reduce((n,r)=>n+r.count,0),3);
 assert.equal((await req('dashboard?branch=2',undefined,staff)).status,403);
 const reportCtx=await req('reports/context',undefined,staff);assert.equal(reportCtx.status,200);assert.equal(reportCtx.data.branches.length,1);
 assert.ok(!reportCtx.data.types.some(t=>['finance','salary','outstanding','delivery-fuel'].includes(t.id)));
 const rep=async(type,cookie=staff)=>req('reports?type='+type,undefined,cookie);
 const sum=(rows,k)=>rows.reduce((n,r)=>n+(r[k]||0),0);
 for(const type of ['bookings','status','payments','consignors','consignees']){
  const v=await rep(type);assert.equal(v.status,200,type+JSON.stringify(v.data));assert.equal(v.data.locationScoped,true);assert.equal(sum(v.data.rows,'bilties'),2);assert.ok(!v.data.columns.some(c=>c.type==='money'));
 }
 assert.equal((await req('reports?type=finance',undefined,staff)).status,403);
 assert.equal((await raw('reports/csv?type=salary',undefined,staff)).status,403);
 assert.equal((await raw('reports/pdf?type=outstanding',undefined,staff)).status,403);
 assert.equal((await req('reports?type=bookings&branch=2',undefined,staff)).status,403);
 const csv=await raw('reports/csv?type=bookings',undefined,staff);assert.equal(csv.status,200);
 assert.match(await csv.text(),/Visible Bilties/);
 const reportPdf=await raw('reports/pdf?type=bookings',undefined,staff);assert.equal(reportPdf.status,200);
 const rpText=spawnSync('pdftotext',['-','-'],{input:Buffer.from(await reportPdf.arrayBuffer()),encoding:'utf8'});assert.equal(rpText.status,0);assert.match(rpText.stdout,/Selected locations and own outgoing bookings only/);

 assert.equal((await req('bookings/'+hidden.id+'/edits',{...draft(1,'South Road'),expectedRevision:1,reason:'No access'},staff)).status,404);
 const tracking=await req('tracking?mode=all',undefined,staff);assert.equal(tracking.status,200);
 assert.deepEqual(new Set(tracking.data.shipments.map(r=>r.id)),new Set([own.id,visible.id,inbound.id]));
 assert.equal((await req('tracking/'+otherInbound.bilty_no,undefined,staff)).status,404);
 assert.equal((await req('tracking/'+inbound.bilty_no,undefined,staff)).data.shipment.canDeliver,false);
 assert.equal((await raw('bilties/'+otherInbound.bilty_no+'/pdf',undefined,staff)).status,403);
 assert.equal((await raw('bilties/'+hidden.bilty_no+'/pdf',undefined,staff)).status,403);
 assert.equal((await raw('bilties/'+inbound.bilty_no+'/pdf',undefined,staff)).status,200);
 assert.equal((await raw('bilties/'+own.bilty_no+'/pdf',undefined,staff)).status,200);
 for(const path of ['employees','parties','vehicles','accounts','security'])assert.equal((await raw(path,undefined,staff)).status,403,path);
 const context=await req('manifest-context',undefined,staff);
 assert.deepEqual(new Set(context.data.consignments.map(r=>r.id)),new Set([own.id,visible.id]));
 const inboundList=await req('manifests',undefined,staff);assert.equal(inboundList.status,200);
 assert.equal(inboundList.data.manifests.length,1);assert.equal(inboundList.data.manifests[0].bilties,1);assert.equal(inboundList.data.manifests[0].total_nag,1);
 const inboundDetail=await req('manifests/'+mid,undefined,staff);assert.equal(inboundDetail.status,200);assert.deepEqual(inboundDetail.data.items.map(i=>i.consignment_id),[inbound.id]);assert.equal(inboundDetail.data.canManageWhole,false);
 assert.equal(inboundDetail.data.manifest.location_scoped,true);assert.ok(inboundDetail.data.events.every(e=>e.bilty_no===inbound.bilty_no));
 const mpdf=await raw('manifests/'+mid+'/pdf',undefined,staff);assert.equal(mpdf.status,200);
 const text=spawnSync('pdftotext',['-','-'],{input:Buffer.from(await mpdf.arrayBuffer()),encoding:'utf8'});assert.equal(text.status,0,text.stderr);assert.match(text.stdout,/AUTHORIZED LOCATIONS/);assert.match(text.stdout,/North Road/);assert.doesNotMatch(text.stdout,/South Road/);
 assert.equal((await req('manifests/shipment-scan',{action:'inscan',biltyNo:otherInbound.bilty_no,nagReceived:1},staff)).status,404);
 assert.equal((await req('manifests/'+mid+'/inscan',{biltyNo:otherInbound.bilty_no,nagReceived:1},staff)).status,404);
 assert.equal((await req('manifests/shipment-scan',{action:'inscan',biltyNo:inbound.bilty_no,nagReceived:1},staff)).status,200);
 assert.equal((await req('tracking/'+inbound.bilty_no,undefined,staff)).data.shipment.canDeliver,true);
 assert.equal((await req('manifests/'+mid+'/inscan',{biltyNo:otherInbound.bilty_no,nagReceived:1},manager)).status,200);
 const outboundDraft={originBranchId:1,destinationBranchId:2,vehicleId:2,driverName:'Test Driver',driverPhone:'1234567890',remarks:'Sensitive other shipment note',consignmentIds:[own.id,visible.id,hidden.id]};
 assert.equal((await req('manifests',outboundDraft,staff)).status,409);
 const outgoing=await req('manifests',outboundDraft,manager);assert.equal(outgoing.status,200,JSON.stringify(outgoing.data));const om=outgoing.data.manifest.id;
 const omDetail=await req('manifests/'+om,undefined,staff);assert.equal(omDetail.status,200);assert.equal(omDetail.data.items.length,2);assert.equal(omDetail.data.canManageWhole,false);
 assert.equal(omDetail.data.manifest.remarks,'');assert.equal(omDetail.data.manifest.driver_phone,'');
 assert.equal((await req('manifests/'+om+'/cancel',{},staff)).status,403);
 assert.equal((await req('manifests/'+om+'/load',{biltyNo:hidden.bilty_no},staff)).status,404);
 for(const b of [own,visible]){
  assert.equal((await req('manifests/'+om+'/load',{biltyNo:b.bilty_no},staff)).status,200);
  assert.equal((await req('manifests/shipment-scan',{action:'outscan',biltyNo:b.bilty_no},staff)).status,200);
 }
 assert.equal((await req('manifests/'+om+'/load',{biltyNo:hidden.bilty_no},manager)).status,200);
 assert.equal((await req('manifests/shipment-scan',{action:'outscan',biltyNo:hidden.bilty_no},staff)).status,404);
 assert.equal((await req('manifests/'+om+'/outscan',{biltyNo:hidden.bilty_no},manager)).status,200);
 assert.equal((await req('manifests/'+om+'/dispatch',{},staff)).status,403);
 assert.equal((await req('manifests/'+om+'/dispatch',{},manager)).status,200);
 const vehicleReport=await rep('vehicles');assert.equal(vehicleReport.status,200,JSON.stringify(vehicleReport.data));assert.equal(sum(vehicleReport.data.rows,'bilties'),2);assert.equal(sum(vehicleReport.data.rows,'nag'),2);
 const employeeReport=await rep('employees');assert.equal(employeeReport.status,200,JSON.stringify(employeeReport.data));assert.equal(employeeReport.data.rows.length,1);assert.match(employeeReport.data.rows[0].employee,/^STAFF/);assert.equal(sum(employeeReport.data.rows,'outscan'),2);

 const png='iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWP4DwYMEAoAU7oL9W/sIDEAAAAASUVORK5CYII=';
 const delivery={receiver:'Test receiver',deliveredNag:1,note:'',paymentStatus:'CASH',actualReceived:'50.00',podType:'image/png',podBase64:png};
 assert.equal((await req('tracking/'+otherInbound.bilty_no+'/deliver',delivery,staff)).status,404);
 assert.equal((await req('tracking/'+inbound.bilty_no+'/deliver',delivery,staff)).data.shipment.status,'Delivered');
 assert.equal((await req('tracking/'+otherInbound.bilty_no+'/deliver',delivery,manager)).data.shipment.status,'Delivered');
 assert.equal(sum((await rep('deliveries')).data.rows,'bilties'),1);
 assert.equal(sum((await rep('deliveries',manager)).data.rows,'bilties'),2);
 const exceptions=await rep('exceptions');assert.equal(exceptions.status,200);assert.equal(exceptions.data.rows.length,0);

 assert.equal((await raw('tracking/'+inbound.bilty_no+'/pod',undefined,staff)).status,200);
 assert.equal((await req('tracking/'+inbound.bilty_no,undefined,remote)).status,404);
 assert.equal((await req('staff-cash/context',undefined,staff)).data.employees.length,1);
 const newOwn=await book(1,'Another outgoing location',staff);
 assert.equal((await req('bookings?bilty='+newOwn.bilty_no,undefined,staff)).data.total,1);
 const ownManifest=await req('manifests',{...outboundDraft,vehicleId:3,consignmentIds:[newOwn.id]},staff);
 assert.equal(ownManifest.status,200,JSON.stringify(ownManifest.data));assert.equal(ownManifest.data.canManageWhole,true);
 const ownMid=ownManifest.data.manifest.id;
 assert.equal((await req('manifests/'+ownMid+'/load',{biltyNo:newOwn.bilty_no},staff)).status,200);
 assert.equal((await req('manifests/'+ownMid+'/outscan',{biltyNo:newOwn.bilty_no},staff)).status,200);
 assert.equal((await req('manifests/'+ownMid+'/dispatch',{},staff)).status,200);

 assert.equal((await req('employees/STAFF',{...common,locationMode:'selected',allowedLocations:[]},owner)).status,200);
 assert.equal((await req('me',undefined,staff)).status,401);
 staff=await login('STAFF');assert.equal((await req('tracking/'+inbound.bilty_no,undefined,staff)).status,404);
 assert.equal((await req('bookings?bilty='+visible.bilty_no,undefined,staff)).data.total,0);
 const emptyDash=await req('dashboard',undefined,staff);assert.equal(emptyDash.status,200);assert.equal(emptyDash.data.totals.total,2);assert.equal(sum((await rep('deliveries')).data.rows,'bilties'),0);

 assert.equal((await req('manifests/'+mid,undefined,staff)).status,404);
 assert.equal((await req('manifests/'+om,undefined,staff)).data.items.length,1);
 assert.equal((await req('bookings?bilty='+own.bilty_no,undefined,staff)).data.total,1);
 assert.equal((await req('employees/STAFF',{...common,branchId:2},owner)).status,409);
 assert.equal((await req('employees/STAFF',{...common,locationMode:'branch',allowedLocations:[]},owner)).status,200);
 assert.equal((await req('me',undefined,staff)).status,401);staff=await login('STAFF');
 assert.equal((await req('dashboard',undefined,staff)).status,200);
 assert.equal((await req('tracking/'+otherInbound.bilty_no,undefined,staff)).status,200);
 const managerSelection={name:'MGR',role:'admin',branchId:1,active:true,otpDestination:'mgr@example.com',locationMode:'selected',allowedLocations:['South Road']};
 assert.equal((await req('employees/MGR',managerSelection,owner)).status,200);
 assert.equal((await req('me',undefined,manager)).status,401);
 const limitedManager=await login('MGR');
 assert.equal((await raw('employees',undefined,limitedManager)).status,403);
 assert.equal((await raw('staff-cash/context',undefined,limitedManager)).status,403);
 assert.equal((await req('tracking/'+inbound.bilty_no,undefined,limitedManager)).status,404);
 assert.equal((await req('tracking/'+otherInbound.bilty_no,undefined,limitedManager)).data.shipment.status,'Delivered');
 assert.equal(sum((await rep('deliveries',limitedManager)).data.rows,'bilties'),1);
 const mgrActivity=await rep('employees',limitedManager);assert.equal(mgrActivity.status,200);assert.ok(mgrActivity.data.rows.every(r=>r.employee.startsWith('MGR')));
 if(pg){
  assert.equal(db.prepare("SELECT conname FROM pg_constraint WHERE contype='f' AND NOT convalidated").all().length,0);
  // Trusted local PostgreSQL operator may update the existing owner's contact
  // only with the current password; failure leaves sessions and contact intact.
  const cli=(pw)=>spawnSync(process.execPath,['apps/api/src/cli/configure-owner-otp.js','--postgres'],{
   cwd:new URL('..',import.meta.url),
   env:{...process.env,TIMEX_OWNER_ID:'OWNER',TIMEX_OWNER_PASSWORD:pw,TIMEX_OWNER_OTP_DESTINATION:'updated@example.invalid',TIMEX_OWNER_OTP_SECONDARY:''},
   encoding:'utf8',timeout:30000
  });
  assert.equal(cli('incorrect-password').status,1);
  assert.equal(db.prepare("SELECT otp_destination FROM employees WHERE id='OWNER'").get().otp_destination,'owner@example.com');
  assert.equal((await req('me',undefined,owner)).status,200);
  const updated=cli(password);assert.equal(updated.status,0,updated.stderr||updated.stdout);
  assert.equal(db.prepare("SELECT otp_destination FROM employees WHERE id='OWNER'").get().otp_destination,'updated@example.invalid');
  assert.equal((await req('me',undefined,owner)).status,401);
  assert.ok(db.prepare("SELECT id FROM security_audit WHERE action='owner_otp_contacts_updated'").get());
 }
 else assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
});
