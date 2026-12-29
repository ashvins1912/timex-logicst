/* Database-only business writes; IndexedDB is retained solely to recover existing legacy drafts. */
(()=>{
const pages=['Party Master','Vehicle Master','Credit Rate Master','Bilty booking','Approvals'];
const get=id=>document.getElementById(id);
let context=null,contextOwner=null,rows=[],page='',version=0,editState=null,syncing=false,lastReceipt='',queueView=[],loadGeneration=0,bookingFilters={},bookingMeta=null,bookingPage=1;
const branchName=id=>context?.branches.find(b=>b.id===id)?.name||String(id);
const text=(tag,value,cls='')=>{const el=document.createElement(tag);el.textContent=value;if(cls)el.className=cls;return el;};
const rupee=paise=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(Number(paise)/100);
const decimal=(n,places)=>String((Number(n)/10**places).toFixed(places));
const apiCall=(path,data)=>api(path,data);
// In both the local and bundled React controller, use the same direct-write helper.
let bookingWriter;
const writer=()=>bookingWriter??=createBookingWriter({request:apiCall});
const pendingBooking=()=>Boolean(profile&&bookingWriter?.pending(profile.id));
function renderPending(){const button=get('ops-retry-pending');button.hidden=!pendingBooking();}

const currentView=(ticket=version)=>profile&&current===page&&viewVersion===ticket&&!get('operations-page').hidden;
function notice(message='',bad=false){const e=get('ops-message');e.textContent=message;e.hidden=!message;e.classList.toggle('error-message',bad);}
function openStore(){return new Promise((resolve,reject)=>{if(!window.indexedDB)return resolve(null);const req=indexedDB.open('timex-booking-outbox-v1',1);req.onupgradeneeded=()=>{const store=req.result.createObjectStore('drafts',{keyPath:'clientId'});store.createIndex('employeeId','employeeId');};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(new Error('Cannot open local booking queue.'));});}
async function storeAction(mode,fn){const db=await openStore();if(!db){if(mode==='readonly')return [];throw Error('Legacy draft storage unavailable.');}return new Promise((resolve,reject)=>{let result;const t=db.transaction('drafts',mode);const request=fn(t.objectStore('drafts'));request.onsuccess=()=>{result=request.result;};t.oncomplete=()=>{db.close();resolve(result);};t.onerror=t.onabort=()=>{db.close();reject(new Error('Could not save or read local booking queue.'));};});}
const getDrafts=id=>storeAction('readonly',s=>s.index('employeeId').getAll(id));
const putDraft=d=>storeAction('readwrite',s=>s.put(d));
const deleteDraft=id=>storeAction('readwrite',s=>s.delete(id));
async function discardDraft(draft){
 if(syncing||!currentView()||profile.id!==draft.employeeId)return;
 if(!confirm('Discard only this local draft? Confirm you have checked that the shipment was not saved on the server. This cannot undo a server booking.'))return;
 try{const pending=await getDrafts(profile.id);if(syncing||!currentView()||profile.id!==draft.employeeId||!pending.some(d=>d.clientId===draft.clientId&&d.error))return;await deleteDraft(draft.clientId);await refreshQueue();notice('Local draft discarded. Server records are unchanged.');}catch(e){notice(e.message,true);}
}

async function refreshQueue(){
 if(!profile||page!=='Bilty booking'||!currentView())return;const id=profile.id,ticket=version;
 try{const pending=await getDrafts(id);if(!currentView(ticket)||profile.id!==id)return;queueView=pending;get('queue-body').replaceChildren();
 for(const draft of pending){const tr=document.createElement('tr');const accessibleBranch=profile.role==='owner'||profile.branch_id===draft.payload.branchId;for(const val of ['TMP-'+draft.clientId,accessibleBranch?draft.payload.destination:'—',accessibleBranch?String(draft.payload.nag):'—',accessibleBranch?((draft.error||'Legacy draft — database confirmation pending')+(Date.now()-Date.parse(draft.payload.capturedAt)>7*86400000?' · Older than 7 days; resolve promptly':'')):'Assigned branch changed; contact the owner'])tr.append(text('td',val));const action=text('td','');if(accessibleBranch&&profile.role==='owner'&&draft.payload.paymentMode==='CREDIT'&&/credit rate/i.test(draft.error||''))action.append(button('Review rate',()=>reviewQueuedRate(draft)));if(accessibleBranch&&draft.payload.paymentMode==='PAID'&&!draft.payload.paymentStatus&&draft.error==='Select CASH or UPI for PAID booking.')for(const mode of ['CASH','UPI'])action.append(button('Record '+mode,()=>reviewQueuedPayment(draft,mode)));if(accessibleBranch&&draft.error)action.append(button('Discard local draft',()=>discardDraft(draft)));tr.append(action);get('queue-body').append(tr);}
 get('queue-empty').hidden=pending.length>0;get('ops-sync').disabled=syncing;
 }catch(e){notice(e.message,true);}
}
async function reviewQueuedPayment(draft,mode){
 if(syncing||!navigator.onLine||!['CASH','UPI'].includes(mode))return notice('Reconnect and wait for sync first.',true);
 const owner=profile.id,ticket=version;
 if(!confirm('Confirm actual '+mode+' collection for this previously unsynced PAID booking?'))return;
 try{const pending=await getDrafts(owner),latest=pending.find(d=>d.clientId===draft.clientId);
  if(syncing||!currentView(ticket)||profile.id!==owner||!latest||latest.payload.paymentStatus||latest.error!=='Select CASH or UPI for PAID booking.')return;
  await putDraft({...latest,error:'',payload:{...latest.payload,paymentStatus:mode}});
  if(currentView(ticket)){await refreshQueue();sync(false);}
 }catch(e){notice(e.message,true);}
}
async function reviewQueuedRate(draft){
 if(syncing||!navigator.onLine)return notice('Wait for sync or reconnect before reviewing rates.',true);
 const owner=profile.id,ticket=version;
 try{const ctx=await apiCall('booking-context');if(!currentView(ticket)||profile.id!==owner)return;
  const p=draft.payload,party=p.creditPartyId??p.consignorId,chosen=chooseRate(p.branchId,party,p.destination,ctx.creditRates||[]).rate;
  if(!chosen)throw Error('No active rate. Configure the rate in Credit Rate Master, then retry.');
  const kg=Number(p.weightKg),base=Math.round(chosen.rate_mode==='WEIGHT'?kg*chosen.rate_paise:chosen.rate_mode==='NAG'?p.nag*chosen.rate_paise:chosen.rate_paise);
  if(!confirm('Use updated rate '+rupee(chosen.rate_paise)+' ('+chosen.rate_mode+'), minimum '+rupee(chosen.minimum_paise)+', new freight '+rupee(Math.max(base,chosen.minimum_paise))+' plus existing other charges?'))return;
  if(syncing||!currentView(ticket)||profile.id!==owner)return;
  await putDraft({...draft,error:'',payload:{...p,creditPartyId:party,rateMode:chosen.rate_mode,rate:decimal(chosen.rate_paise,2),creditRateId:chosen.id,creditRateRevision:chosen.revision}});
  if(currentView(ticket)){await refreshQueue();sync(false);}
 }catch(e){notice(e.message,true);}
}
async function warm(){
 if(!profile||profile.must_change_password)return;const id=profile.id;
 try{const result=await apiCall('booking-context');if(profile?.id===id){context=result;contextOwner=id;}}catch{}
 if(profile?.id===id)sync(false);
}
async function sync(manual=false){
 if(syncing||!profile||profile.must_change_password||!navigator.onLine)return;
 const owner=profile.id,scope=profile.role==='owner'?null:profile.branch_id;syncing=true;if(currentView()&&page==='Bilty booking')get('ops-sync').disabled=true;
 let success=0;
 try{
  const pending=await getDrafts(owner);
  for(const draft of pending){
   if(profile?.id!==owner||profile.must_change_password)break;
   if(scope!==null&&draft.payload.branchId!==scope)continue;
   if(draft.error&&!manual)continue;
   let response;
   try{response=await apiCall('bookings',draft.payload);if(!response?.booking?.id||!response.booking.bilty_no)throw Error('Legacy booking not confirmed by the database.');}
   catch(e){if(e.status===401){if(profile?.id===owner)loginView();break;}if(e.status===403||e.status===400||e.status===409||e.status===404){await putDraft({...draft,error:e.message});continue;}break;}
   // A response may arrive after logout. It is safe to remove *that* confirmed draft, but not to update another user's UI.
   await deleteDraft(draft.clientId);success++;if(profile?.id===owner)lastReceipt='TMP-'+draft.clientId+' → Bilty '+response.booking.bilty_no;
  }
 }catch(e){if(profile?.id===owner&&currentView()&&page==='Bilty booking')notice(e.message,true);}
 finally{syncing=false;if(profile?.id===owner&&currentView()&&page==='Bilty booking'){await refreshQueue();if(success){notice(success+' booking(s) synced. '+lastReceipt);await loadRows(false);}else if(manual)notice('Sync finished. Any unresolved drafts remain in the queue.');}else if(profile?.id===owner&&success&&current==='Dashboard')dashboard().catch(()=>{});}
}
window.addEventListener('online',()=>{warm();if(currentView())loadRows(false);});
window.addEventListener('offline',()=>{if(currentView())notice('Offline. Database writes are unavailable; nothing new is saved on this device.',true);});
setInterval(()=>sync(false),30000);
function clear(){context=null;contextOwner=null;rows=[];page='';queueView=[];editState=null;lastReceipt='';bookingFilters={};bookingMeta=null;bookingPage=1;loadGeneration++;get('ops-fields').replaceChildren();get('ops-body').replaceChildren();get('queue-body').replaceChildren();get('ops-editor').hidden=true;get('ops-message').textContent='';}
async function loadCourierLanes(){
 if(!currentView()||page!=='Bilty booking'||profile.role!=='owner')return;
 const ticket=version,id=profile.id;
 try{const data=await apiCall('courier-lanes');if(!currentView(ticket)||profile.id!==id)return;const select=get('courier-lane-form').elements.employeeId;
  select.replaceChildren(new Option('Select employee',''));for(const e of data.records)select.append(new Option(e.name+' · '+e.employee_id+(e.lane?' · lane '+String(e.lane).padStart(2,'0'):''),e.employee_id));
 }catch(e){if(currentView(ticket))get('courier-lane-message').textContent=e.message;}
}
get('courier-lane-form').onsubmit=async e=>{
 e.preventDefault();if(!currentView()||profile.role!=='owner')return;const ticket=version,id=profile.id,f=e.target.elements,employeeId=f.employeeId.value,lane=Number(f.lane.value);
 if(!confirm('Assign this permanent courier serial lane?'))return;
 try{await apiCall('courier-lanes',{employeeId,lane});if(!currentView(ticket)||profile.id!==id)return;get('courier-lane-message').textContent='Lane assigned.';await loadRows(false);await loadCourierLanes();}
 catch(err){if(currentView(ticket))get('courier-lane-message').textContent=err.message;}
};
function open(name,ticket){
 page=name;version=ticket;editState=null;rows=[];get('ops-editor').hidden=true;get('ops-fields').replaceChildren();get('ops-title').textContent=name;get('ops-search').value='';
 bookingFilters={};bookingMeta=null;bookingPage=1;get('booking-filters').reset();
 const booking=name==='Bilty booking';get('courier-lane-panel').hidden=!(booking&&profile.role==='owner');get('courier-lane-message').textContent='';if(booking&&profile.role==='owner')loadCourierLanes();get('booking-filters').hidden=!booking;get('booking-summary').hidden=true;get('booking-pages').hidden=true;
 get('ops-search').placeholder=booking?'Search this page':'Search records';
 get('ops-subtitle').textContent=name==='Party Master'?'Branch-wise consignor and consignee records.':name==='Vehicle Master'?'Registered vehicle records and load capacity.':name==='Credit Rate Master'?'Party-specific destination, rate basis and minimum freight. Blank location is the default rate.':name==='Bilty booking'?'Create consignments directly in the database. Online connection required.':'Booking edit requests and owner decisions.';
 get('ops-add').textContent=name==='Party Master'?'+ Add party':name==='Vehicle Master'?'+ Add vehicle':name==='Credit Rate Master'?'+ Add rate':'+ New bilty';
 get('ops-add').hidden=name==='Approvals'||(name==='Credit Rate Master'&&profile.role!=='owner')||(['Party Master','Vehicle Master','Credit Rate Master'].includes(name)&&profile.role==='staff');get('ops-add').disabled=!context||contextOwner!==profile.id;
 get('ops-queue').hidden=name!=='Bilty booking';notice();renderRows();loadRows(true);if(name==='Bilty booking'){renderPending();refreshQueue();sync(false);}
}
async function loadRows(resetNotice=true){
 if(!currentView())return;const ticket=version,id=profile.id,generation=++loadGeneration,name=page;
 if(resetNotice)notice();
 try{
   const ctx=await apiCall('booking-context');if(!currentView(ticket)||profile.id!==id||generation!==loadGeneration)return;context=ctx;contextOwner=id;get('ops-add').disabled=false;
   const query=new URLSearchParams({...bookingFilters,page:String(bookingPage),pageSize:'50'});
   const path=name==='Party Master'?'parties':name==='Vehicle Master'?'vehicles':name==='Credit Rate Master'?'credit-rates':name==='Bilty booking'?'bookings?'+query:'booking-edits';
   const data=await apiCall(path);if(!currentView(ticket)||profile.id!==id||generation!==loadGeneration)return;rows=data.records||data.bookings||data.requests;if(name==='Bilty booking'){bookingMeta=data;bookingPage=data.page;}renderRows();
 }catch(e){
   if(!currentView(ticket)||generation!==loadGeneration)return;
   if(e.status===401){loginView();return;}
   notice(!e.status?'Connection unavailable. Reconnect to load the database before making changes.':e.message,true);
   get('ops-add').disabled=true;
 }
}
function snapshot(v){try{return JSON.parse(v||'{}').name||'—';}catch{return '—';}}
function button(label,fn){const b=text('button',label,'secondary small-button');b.type='button';b.onclick=fn;return b;}
async function manageCustomerAccess(r,action){
 const ticket=version,employee=profile.id,key='bookings/'+r.id+'/customer-access';
 const visible=()=>currentView(ticket)&&profile.id===employee&&panel.isConnected;
 const panel=text('div','','customer-code-panel');action.append(panel);
 try{
  const st=await apiCall(key);if(!visible())return;
  panel.append(text('p',st.active?'Active tracking code (cannot be viewed again).':'No active customer tracking code.'));
  const change=async kind=>{
   if(!visible()||!confirm(kind==='issue'?'Generate a new private tracking code for this bilty? Any old code will stop working.':'Revoke customer access to this bilty?'))return;
   panel.replaceChildren(text('p','Updating…'));
   try{
    const out=await apiCall(key,{action:kind,expectedRevision:st.revision,confirm:true});
    if(!visible())return;
    panel.replaceChildren();
    if(out.code){
     panel.append(text('p','Share only with the customer. This code is shown once.'),text('p','Bilty: '+out.bilty),text('code',out.code),text('p','Expires in 90 days · '+location.origin+'/track'));
     panel.append(button('Hide code',()=>panel.remove()));
    }else panel.append(text('p','Customer access revoked.'));
   }catch(e){if(visible())panel.replaceChildren(text('p',e.message));}
  };
  panel.append(button(st.active?'Replace code':'Issue code',()=>change('issue')));
  if(st.active)panel.append(button('Revoke',()=>change('revoke')));
  panel.append(button('Close',()=>panel.remove()));
 }catch(e){if(visible())panel.replaceChildren(text('p',e.message));}
}
function renderRows(){
 if(!currentView())return;const q=get('ops-search').value.trim().toLowerCase();
 const names=page==='Party Master'?['Code','Party','Branch','City','Phone','Status','Action']:page==='Vehicle Master'?['Registration','Type','Branch','Capacity kg','Status','Action']:page==='Credit Rate Master'?['Branch','Party','Location','Rate basis','Rate','Minimum freight','Status','Action']:page==='Bilty booking'?['Bilty no.','Date','Branch','Consignor / Consignee','Destination','NAG / kg','Payment','Total (excl. GST)','Status','Action']:['Request','Bilty','Requested by','Reason','Proposed changes','Status','Action'];
 const header=document.createElement('tr');for(const n of names)header.append(text('th',n));get('ops-head').replaceChildren(header);get('ops-body').replaceChildren();
 const list=rows.filter(row=>!q||Object.values(row).some(v=>String(v??'').toLowerCase().includes(q)));
 for(const r of list){
  const tr=document.createElement('tr');let values;
  if(page==='Party Master')values=[r.code,r.name,r.branch_code,r.city,r.phone,r.active?'Active':'Inactive'];
  else if(page==='Vehicle Master')values=[r.registration,r.vehicle_type,r.branch_code,decimal(r.capacity_grams,3),r.active?'Active':'Inactive'];
  else if(page==='Credit Rate Master')values=[r.branch_code,r.party_name,r.destination||'All destinations (default)',r.rate_mode,rupee(r.rate_paise),rupee(r.minimum_paise),r.active?'Active':'Inactive'];
  else if(page==='Bilty booking')values=[String(r.bilty_no),r.booked_on,r.branch_code,snapshot(r.consignor_snapshot)+' / '+snapshot(r.consignee_snapshot),r.destination,r.nag+' / '+decimal(r.weight_grams,3),(r.courier_family||r.payment_mode||'Legacy'),r.payment_mode==='COURIER'?'Rate pending':r.credit_amount_hidden?'Owner only':r.credit_pricing_pending?'Pending Owner pricing':rupee(r.amount_paise),r.status==='Delivered'?'Delivered':r.receipt_status||r.status];
  else values=[String(r.id),String(r.bilty_no),r.requested_by,r.reason,'',r.status];
  values.forEach((v,i)=>{const td=text('td',v||'—');if(page==='Approvals'&&i===4){td.textContent='';const details=document.createElement('details');details.append(text('summary','Review differences'));try{const old=JSON.parse(r.previous_values),proposed=JSON.parse(r.proposal);const compare=[['Destination',old.destination,proposed.destination],['Goods',old.goods,proposed.goods],['Consignor ID',old.consignor_id,proposed.consignorId],['Consignee ID',old.consignee_id,proposed.consigneeId],['Vehicle ID',old.vehicle_id,proposed.vehicleId],['NAG',old.nag,proposed.nag],['Weight kg',decimal(old.weight_grams,3),decimal(proposed.grams,3)],['Payment',old.payment_mode,proposed.payment],['Rate mode',old.rate_mode,proposed.mode],['Rate',rupee(old.rate_paise),rupee(proposed.rate)],['Minimum freight',old.credit_rate_snapshot?rupee(JSON.parse(old.credit_rate_snapshot).minimumPaise):'—',proposed.creditSnapshot?rupee(proposed.creditSnapshot.minimumPaise):'—'],['Credit billing party',old.credit_party_id,proposed.creditParty],['Other charges',rupee(old.other_paise),rupee(proposed.other)],['Total',rupee(old.amount_paise),rupee(proposed.total)]];for(const [label,before,after] of compare)if(!(profile.role!=='owner'&&(old.payment_mode==='CREDIT'||proposed.payment==='CREDIT')&&['Rate mode','Rate','Minimum freight','Other charges','Total'].includes(label))&&String(before)!==String(after))details.append(text('p',label+': '+(before??'None')+' → '+(after??'None')));if(details.children.length===1)details.append(text('p','No value changes.'));}catch{details.append(text('p','Details unavailable.'));}td.append(details);}tr.append(td);});
  const action=document.createElement('td');action.className='record-actions';
  if(['Party Master','Vehicle Master','Credit Rate Master'].includes(page)&&profile.role!=='staff')action.append(button('Edit',()=>openEditor(r)));
  else if(page==='Bilty booking'&&r.revision){if(profile.role==='owner'&&r.credit_pricing_pending)action.append(button('Fill CREDIT amount',()=>openPricing(r)));if(r.status==='Booked'&&!r.manifest_id)action.append(button('Request edit',()=>openEditor(r)));const select=document.createElement('select');for(const [v,label] of [['a4','A4'],['a5','A5'],['thermal80','80 mm'],['thermal58','58 mm']])select.append(new Option(label,v));select.setAttribute('aria-label','Bilty print size');const link=text('a','Bilty PDF','secondary small-button pdf-link');link.target='_blank';link.rel='noopener';const update=()=>link.href='/api/bilties/'+encodeURIComponent(r.bilty_no)+'/pdf?format='+select.value;select.onchange=update;update();action.append(select,link,button('Customer tracking',()=>{const prior=action.querySelector('.customer-code-panel');if(prior)prior.remove();manageCustomerAccess(r,action);}));}
  else if(page==='Approvals'&&r.status==='pending'&&profile.role==='owner'){action.append(button('Approve',()=>decide(r,'approved')),button('Reject',()=>decide(r,'rejected')));}
  else action.textContent=r.source==='workbook'?'Workbook':'—';tr.append(action);get('ops-body').append(tr);
 }
 get('ops-empty').hidden=list.length>0;get('ops-empty').textContent=rows.length?'No matching records.':'No records yet.';get('ops-count').textContent=list.length+' records displayed'+(page==='Approvals'?' · latest 250':'');
 if(page==='Bilty booking'){
  get('booking-summary').hidden=!bookingMeta;get('booking-pages').hidden=!bookingMeta;
  if(bookingMeta){
   const s=bookingMeta.summary;get('booking-summary').textContent='Matching bookings: '+bookingMeta.total+' | NAG '+s.nag+' | PAID '+rupee(s.paid_paise)+' | TO-PAY '+rupee(s.to_pay_paise)+' (booking amounts)';
   get('booking-page-label').textContent='Page '+bookingMeta.page+' of '+bookingMeta.pages;
   get('booking-prev').disabled=bookingMeta.page<=1;get('booking-next').disabled=bookingMeta.page>=bookingMeta.pages;
  }
 }
}
async function decide(row,decision){
 const ticket=version;if(!confirm((decision==='approved'?'Approve':'Reject')+' edit request '+row.id+' for bilty '+row.bilty_no+'?'))return;
 try{await apiCall('booking-edits/'+row.id+'/decision',{decision});if(currentView(ticket)){await loadRows(false);notice('Edit request '+decision+'.');}}catch(e){if(currentView(ticket)){if(e.status===401)loginView();else notice(e.message,true);}}
}
function field(label,name,{value='',type='text',options,required=true,readonly=false,step,min,max,maxLength}={}){
 const lab=document.createElement('label');lab.append(text('span',label));const el=document.createElement(options?'select':'input');el.name=name;el.required=required;
 if(options){for(const [id,title] of options)el.append(new Option(title,String(id)));el.value=String(value);}
 else{el.type=type;el.value=value;el.readOnly=readonly;if(step)el.step=step;if(min!==undefined)el.min=min;if(max!==undefined)el.max=max;if(maxLength)el.maxLength=maxLength;}
 lab.append(el);get('ops-fields').append(lab);return el;
}
const branchOptions=()=>[['','Select branch'],...(context?.branches||[]).map(b=>[b.id,b.code+' · '+b.name])];
function bookingPartyOptions(form,old=null){
 const id=Number(form.elements.branchId.value),p=context.parties.filter(r=>r.branch_id===id),v=context.vehicles.filter(r=>r.branch_id===id);
 for(const [name,records,oldId,label] of [['consignorId',p,old?.consignor_id,'Select consignor'],['consigneeId',p,old?.consignee_id,'Select consignee'],['vehicleId',v,old?.vehicle_id,'No vehicle assigned']]){
   const el=form.elements[name],previous=oldId??el.value;el.replaceChildren(new Option(label,''));for(const r of records)el.append(new Option(name==='vehicleId'?r.registration:r.code+' · '+r.name,String(r.id)));if(previous&&records.some(r=>r.id===Number(previous)))el.value=String(previous);
 }
}
const locKey=s=>s.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
function chooseRate(branch,party,destination,rates=context?.creditRates||[]){
 const candidates=rates.filter(r=>r.branch_id===branch&&r.party_id===party);
 return {rate:candidates.find(r=>r.active&&r.destination_key===locKey(destination))||candidates.find(r=>r.active&&r.destination_key===''),configured:candidates.length>0};
}
function updateCreditParty(f,preferred){
 const p=f.creditPartyId,old=preferred??p.value,ids=[...new Set([Number(f.consignorId.value),Number(f.consigneeId.value)].filter(Boolean))];
 p.replaceChildren(new Option('Select credit billing party',''));for(const id of ids){const party=context.parties.find(r=>r.id===id);if(party)p.append(new Option(party.code+' · '+party.name,id));}
 p.value=ids.includes(Number(old))?String(old):String(ids[0]||'');
}
function pricePreview(){
 const f=get('ops-form').elements;if(!f.rate||!f.creditPartyId)return;
 const isCredit=f.paymentMode.value==='CREDIT',isCourier=f.paymentMode.value==='COURIER';if(f.paymentStatus){const paid=f.paymentMode.value==='PAID'&&!editState?.row;f.paymentStatus.closest('label').hidden=!paid;f.paymentStatus.disabled=!paid;f.paymentStatus.required=paid;}if(f.courierFamily){if(isCourier&&!editState?.row){const p=context.parties.find(r=>r.id===Number(f.consignorId.value)),named=p?.name?.trim().replace(/\s+/g,' ').toUpperCase();if(['BLUE DART','BLUE DART RTO','DTDC','DTDC RTO'].includes(named))f.courierFamily.value=named;else if(p&&editState?.courierConsignor!==p.id)f.courierFamily.value='OTHER';if(editState)editState.courierConsignor=p?.id;}f.courierFamily.closest('label').hidden=!isCourier;f.courierFamily.disabled=!isCourier;f.courierFamily.required=isCourier;}updateCreditParty(f);f.creditPartyId.closest('label').hidden=!isCredit;f.creditPartyId.disabled=!isCredit;f.creditPartyId.required=isCredit;
 const restricted=isCredit&&profile.role!=='owner';
 for(const name of ['rateMode','rate','otherCharges']){f[name].closest('label').hidden=restricted||isCourier;f[name].disabled=restricted||isCourier;}
 if(isCourier){const other=f.courierFamily.value==='OTHER';get('ops-total').textContent=other?'Company-wide regular bilty number assigned on sync. Courier rate pending.':context.courierLane?'Special courier bilty number assigned automatically on sync. Freight rate pending.':'Owner must configure your special courier serial lane.';return null;}
 if(restricted){get('ops-total').textContent='CREDIT amount is confidential and will be entered by Owner.';return null;}
 let info='',min=0,match=null;
 if(isCredit){const result=chooseRate(Number(f.branchId.value),Number(f.creditPartyId.value),f.destination.value);match=result.rate;
  if(match){f.rateMode.value=match.rate_mode;f.rate.value=decimal(match.rate_paise,2);min=match.minimum_paise;info=' · Contract: '+(match.destination||'All destinations')+' · minimum '+rupee(min);}
  else info=result.configured?' · No active credit rate for this destination. Configure it in Credit Rate Master.':' · Manual credit rate: no rate master for this party.';
 }
 f.rateMode.disabled=!!match;f.rate.readOnly=!!match;
 const nag=Number(f.nag.value||0),kg=Number(f.weightKg.value||0),rate=Number(f.rate.value||0),other=Number(f.otherCharges.value||0),base=Math.round((f.rateMode.value==='NAG'?nag*rate:f.rateMode.value==='WEIGHT'?kg*rate:rate)*100);
 const freight=Math.max(base,min);
 get('ops-total').textContent='Estimated freight '+rupee(freight)+' + other '+rupee(Math.round(other*100))+' = '+rupee(freight+Math.round(other*100))+' (GST not included; server confirms final total)'+info;
 return match;
}
function openEditor(row=null){
 if(!navigator.onLine||!context||contextOwner!==profile.id){notice('Connect to the database and load the booking masters first.',true);return;}
 if(!row&&page==='Bilty booking'&&pendingBooking()){renderPending();notice('A previous booking is not confirmed. Use Retry unconfirmed booking first.',true);return;}
 const booking=page==='Bilty booking',party=page==='Party Master',rateMaster=page==='Credit Rate Master';editState={row,booking,party,rateMaster,ticket:version,page,owner:profile.id};
 get('ops-editor').hidden=true;get('ops-editor-title').textContent=booking?(row?'Request bilty edit · '+row.bilty_no:'New bilty'):(row?'Edit ':'New ')+(party?'party':rateMaster?'credit rate':'vehicle');
 get('ops-fields').replaceChildren();get('ops-error').textContent='';get('ops-total').hidden=!booking;get('ops-save').textContent=booking?(row?'Send for owner approval':'Save booking'):'Save';
 const defaultBranch=row?.branch_id||profile.branch_id||'';
 const branch=field('Branch','branchId',{options:branchOptions(),value:defaultBranch});if(row){if(!context.branches.some(b=>b.id===row.branch_id)){notice('This branch is inactive. Reactivate it before editing records.',true);return;}branch.disabled=true;}
 if(booking){
   field('Consignor','consignorId',{options:[['','Select consignor']]});field('Consignee','consigneeId',{options:[['','Select consignee']]});field('Destination / delivery city','destination',{value:row?.destination||'',maxLength:120});
   field('Goods description','goods',{value:row?.goods||'',maxLength:250});field('Vehicle (optional)','vehicleId',{options:[['','No vehicle assigned']],required:false});field('NAG / packages','nag',{type:'number',value:row?.nag??1,min:1,max:1000000,step:'1'});
   field('Weight (kg)','weightKg',{type:'number',value:row?decimal(row.weight_grams,3):'0',min:0,max:1000000,step:'0.001'});
   field('Rate basis','rateMode',{options:[['NAG','Per NAG / package'],['WEIGHT','Per kg'],['FIXED','Fixed freight']],value:row?.rate_mode||'NAG'});
   field('Rate (₹)','rate',{type:'number',value:row?decimal(row.rate_paise,2):'',step:'0.01',min:0,max:10000000});field('Other charges (₹)','otherCharges',{type:'number',value:row?decimal(row.other_paise,2):'0',min:0,max:10000000,step:'0.01'});
   field('Payment mode','paymentMode',{options:[['PAID','PAID'],['TO-PAY','TO-PAY'],['CREDIT','CREDIT'],['COURIER','COURIER']],value:row?.payment_mode||'PAID'});if(!row)field('Payment Status (PAID)','paymentStatus',{options:[['','Select Cash / UPI'],['CASH','CASH'],['UPI','UPI']],required:false});field('Courier family','courierFamily',{options:[['','Select courier'],['OTHER','Other courier (company serial)'],['BLUE DART','BLUE DART'],['BLUE DART RTO','BLUE DART RTO'],['DTDC','DTDC'],['DTDC RTO','DTDC RTO']],value:row?.payment_mode==='COURIER'?(row.courier_family||'OTHER'):'',required:false});field('Credit billing party','creditPartyId',{options:[['','Select credit billing party']],required:false});if(row)field('Reason for change','reason',{maxLength:300});
   bookingPartyOptions(get('ops-form'),row);updateCreditParty(get('ops-form').elements,row?.credit_party_id);branch.onchange=()=>{bookingPartyOptions(get('ops-form'));pricePreview();};get('ops-form').oninput=pricePreview;get('ops-form').onchange=pricePreview;pricePreview();
 }else if(rateMaster){
   const p=field('Credit party','partyId',{options:[['','Select party']],value:row?.party_id||''});const fill=()=>{p.replaceChildren(new Option('Select party',''));for(const x of context.parties.filter(x=>x.branch_id===Number(branch.value)))p.append(new Option(x.code+' · '+x.name,x.id));if(row)p.value=String(row.party_id);};fill();branch.onchange=fill;p.disabled=!!row;
   field('Destination (blank = default)','destination',{value:row?.destination||'',required:false,readonly:!!row,maxLength:120});
   field('Rate basis','rateMode',{options:[['NAG','Per NAG'],['WEIGHT','Per kg'],['FIXED','Fixed freight']],value:row?.rate_mode||'WEIGHT'});
   field('Rate (₹)','rate',{type:'number',value:row?decimal(row.rate_paise,2):'',min:0.01,step:'0.01'});field('Minimum freight (₹ per bilty)','minimum',{type:'number',value:row?decimal(row.minimum_paise,2):'0',min:0,step:'0.01'});
 }else if(party){
   field('Party code','code',{value:row?.code||'',readonly:!!row,maxLength:20});field('Party name','name',{value:row?.name||'',maxLength:120});field('City','city',{value:row?.city||'',maxLength:100});field('Address','address',{value:row?.address||'',required:false,maxLength:250});field('Phone','phone',{value:row?.phone||'',required:false,maxLength:40});field('GSTIN (optional; format only)','gstin',{value:row?.gstin||'',required:false,maxLength:15});
 }else{
   field('Registration number','registration',{value:row?.registration||'',readonly:!!row,maxLength:20});field('Vehicle type','vehicleType',{value:row?.vehicle_type||'',maxLength:70});field('Capacity (kg)','capacityKg',{value:row?decimal(row.capacity_grams,3):'',type:'number',min:0.001,max:1000000,step:'0.001'});
 }
 if(!booking){get('ops-form').oninput=null;get('ops-form').onchange=null;field('Status','active',{options:[['1','Active'],['0','Inactive']],value:String(row?.active??1)});}
 get('ops-editor').hidden=false;get('ops-editor').scrollIntoView({block:'nearest'});
}
function openPricing(row){
 if(profile.role!=='owner'||!row.credit_pricing_pending)return;
 editState={row,pricing:true,ticket:version,owner:profile.id};
 get('ops-fields').replaceChildren();get('ops-error').textContent='';get('ops-editor-title').textContent='Fill CREDIT amount · Bilty '+row.bilty_no;get('ops-save').textContent='Save CREDIT amount';get('ops-total').hidden=false;
 const chosen=chooseRate(row.branch_id,row.credit_party_id??row.consignor_id,row.destination),match=chosen.rate;
 field('Destination','displayDestination',{value:row.destination,readonly:true});
 field('Booked NAG','displayNag',{value:row.nag,readonly:true});
 field('Weight kg','displayKg',{value:decimal(row.weight_grams,3),readonly:true});
 field('Rate basis','rateMode',{options:[['NAG','Per NAG'],['WEIGHT','Per kg'],['FIXED','Fixed freight']],value:match?.rate_mode||'FIXED'});
 field('Rate (₹)','rate',{type:'number',value:match?decimal(match.rate_paise,2):'',min:0,step:'0.01',readonly:!!match});
 field('Other charges (₹)','otherCharges',{type:'number',value:'0',min:0,step:'0.01'});
 const f=get('ops-form').elements;f.rateMode.disabled=!!match;
 const preview=()=>{const base=Math.round((f.rateMode.value==='NAG'?row.nag:f.rateMode.value==='WEIGHT'?row.weight_grams/1000:1)*Number(f.rate.value)*100);get('ops-total').textContent=chosen.configured&&!match?'No active credit rate for the destination. Configure Rate Master first.':'Freight '+rupee(Math.max(base,match?.minimum_paise||0))+' + other '+rupee(Math.round(Number(f.otherCharges.value)*100))+' (GST excluded)';};
 editState.match=match;editState.configured=chosen.configured;get('ops-form').oninput=preview;get('ops-form').onchange=preview;preview();get('ops-editor').hidden=false;get('ops-editor').scrollIntoView({block:'nearest'});
}
get('ops-form').onsubmit=async e=>{
 e.preventDefault();if(!editState||get('ops-save').disabled)return;const state=editState,form=e.target,btn=get('ops-save');btn.disabled=true;get('ops-error').textContent='';
 const d=Object.fromEntries(new FormData(form));d.branchId=Number(state.row?.branch_id??d.branchId);
 try{
  if(!navigator.onLine)throw Error('Offline. No database save was attempted. Reconnect and retry.');
  if(state.pricing){
   if(state.configured&&!state.match)throw Error('Configure the party/destination credit rate first.');
   const payload={expectedRevision:state.row.revision,rateMode:form.elements.rateMode.value,rate:Number(form.elements.rate.value).toFixed(2),otherCharges:Number(form.elements.otherCharges.value).toFixed(2)};
   if(state.match){payload.creditRateId=state.match.id;payload.creditRateRevision=state.match.revision;}
   await apiCall('bookings/'+state.row.id+'/credit-price',payload);
   if(currentView(state.ticket)){await loadRows(false);notice('CREDIT amount saved.');}
  }else if(state.booking){
   const match=pricePreview();if(!state.row&&d.paymentMode==='PAID'&&!['CASH','UPI'].includes(d.paymentStatus))throw Error('Select CASH or UPI for PAID booking.');if(d.paymentMode!=='PAID'||state.row)delete d.paymentStatus;const restricted=d.paymentMode==='CREDIT'&&profile.role!=='owner',courier=d.paymentMode==='COURIER';if(courier&&d.courierFamily!=='OTHER'&&!state.row&&!context.courierLane)throw Error('Owner must configure your courier serial lane.');
   if(!restricted&&!courier){d.rateMode=form.elements.rateMode.value;d.rate=form.elements.rate.value;}else if(courier){d.rateMode='FIXED';d.rate='0';d.otherCharges='0';}
   if(d.paymentMode==='CREDIT'){d.creditPartyId=Number(form.elements.creditPartyId.value);if(!restricted){const checked=chooseRate(d.branchId,d.creditPartyId,d.destination);if(checked.configured&&!match)throw Error('No active credit rate for this destination.');if(match){d.creditRateId=match.id;d.creditRateRevision=match.revision;}}}else delete d.creditPartyId;
   d.nag=Number(d.nag);d.consignorId=Number(d.consignorId);d.consigneeId=Number(d.consigneeId);d.vehicleId=d.vehicleId?Number(d.vehicleId):null;
   // Normalize numeric form input to canonical decimal strings; no client-side authoritative total.
   for(const [k,n] of [['weightKg',3],['rate',2],['otherCharges',2]])if(k==='weightKg'||!restricted)d[k]=Number(d[k]).toFixed(n);
   if(d.rateMode==='WEIGHT'&&Number(d.weightKg)<=0)throw Error('Weight must be greater than zero for weight-rate bookings.');
   if(state.row){d.expectedRevision=state.row.revision;await apiCall('bookings/'+state.row.id+'/edits',d);if(currentView(state.ticket))notice('Edit request submitted for Owner Approval.');}
   else{
    const result=await writer().save(state.owner,d);
    if(currentView(state.ticket)){await loadRows(false);notice('Database confirmed · Bilty '+result.booking.bilty_no+(result.replayed?' (already recorded)':'')+'.');}
   }
  }else{d.active=d.active==='1';if(state.rateMaster){d.partyId=Number(state.row?.party_id??d.partyId);d.rate=Number(d.rate).toFixed(2);d.minimum=Number(d.minimum).toFixed(2);if(state.row)d.expectedRevision=state.row.revision;}else if(!state.party)d.capacityKg=Number(d.capacityKg).toFixed(3);await apiCall((state.rateMaster?'credit-rates':state.party?'parties':'vehicles')+(state.row?'/'+state.row.id:''),d);if(currentView(state.ticket)){await loadRows(false);notice('Record saved.');}}
  if(currentView(state.ticket)){get('ops-editor').hidden=true;get('ops-fields').replaceChildren();editState=null;}
 }catch(err){if(currentView(state.ticket)){if(err.status===401)loginView();else get('ops-error').textContent=err.message;}}
 finally{btn.disabled=false;if(profile&&currentView())renderPending();}
};
get('ops-retry-pending').onclick=async()=>{
 if(!currentView()||!pendingBooking()||!navigator.onLine)return notice('Reconnect to retry the unconfirmed booking.',true);
 const id=profile.id,ticket=version,btn=get('ops-retry-pending');btn.disabled=true;
 try{const result=await writer().retry(id);if(currentView(ticket)&&profile.id===id){get('ops-editor').hidden=true;get('ops-fields').replaceChildren();editState=null;await loadRows(false);notice('Database confirmed · Bilty '+result.booking.bilty_no+'.');}}
 catch(e){if(currentView(ticket)&&profile.id===id)notice(e.message,true);}
 finally{btn.disabled=false;if(currentView())renderPending();}
};
window.addEventListener('beforeunload',e=>{if(pendingBooking()){e.preventDefault();e.returnValue='';}});
function applyBookingFilter(clear=false){
 if(page!=='Bilty booking'||!currentView())return;
 if(clear)get('booking-filters').reset();
 bookingFilters=Object.fromEntries([...new FormData(get('booking-filters'))].map(([k,v])=>[k,String(v).trim()]).filter(([,v])=>v));
 bookingPage=1;bookingMeta=null;rows=[];get('ops-search').value='';renderRows();loadRows();
}
get('booking-filters').onsubmit=e=>{e.preventDefault();applyBookingFilter();};
get('booking-clear').onclick=()=>applyBookingFilter(true);
function turnBookingPage(delta){if(page!=='Bilty booking'||!currentView()||!bookingMeta)return;const next=bookingMeta.page+delta;if(next<1||next>bookingMeta.pages)return;bookingPage=next;bookingMeta=null;rows=[];get('ops-search').value='';renderRows();loadRows();}
get('booking-prev').onclick=()=>turnBookingPage(-1);get('booking-next').onclick=()=>turnBookingPage(1);
get('ops-add').onclick=()=>openEditor();get('ops-cancel').onclick=()=>{get('ops-editor').hidden=true;get('ops-fields').replaceChildren();editState=null;};get('ops-search').oninput=renderRows;get('ops-refresh').onclick=()=>loadRows();get('ops-sync').onclick=()=>sync(true);
window.TimexOperations={open,warm,clear,reset:()=>bookingWriter?.reset()};
})();
