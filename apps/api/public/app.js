const $=id=>document.getElementById(id);
const modules=[
 ['Dashboard','▦','Company operations overview'],['Bilty booking','▤','NAG, weight and fixed-rate bookings; database-confirmed company-wide numbers.'],['Manifest','⇄','Vehicle manifests, dispatch and PDF printing.'],['Tracking','◎','Consignment tracking and delivery updates.'],['Staff Cash','₹','Cash and UPI collected, deposits and pending amount by staff and date.'],['Branches','⌂','Create, view and manage company branches.'],['Party Master','▣','Consignor and consignee records.'],['Credit Rate Master','₹','Party-wise location and minimum freight rates.'],['Vehicle Master','▰','Branch fleet and vehicle capacity.'],['Employee Master','♙','Employee IDs, branch assignment, role and account status.'],['Accounts','₹','Double-entry accounts, ledgers, receipts, payments and reconciliations.'],['GST billing','▧','GST invoices and compliance reports.'],['Vendor Payment','₹','Vendor monthly contracts, trips, deliveries and settlement.'],['HR & salary','♙','Employee records, attendance and salary management.'],['Approvals','✓','Owner-approved changes to bookings and audit trails.'],['Reports','▥','Operational and financial reports with graphs.'],['Security & backup','⚿','Encrypted backups, session control and audit logs.'],['My password','⚿','Manage your login password.']
];
let challenge='',current='Dashboard',selectedBranch='',profile=null,viewVersion=0,masterRows=[],masterBranches=[],editor=null;
let theme=localStorage.getItem('timex-theme')||'light'; document.documentElement.dataset.theme=theme;
function toggle(){theme=theme==='dark'?'light':'dark';document.documentElement.dataset.theme=theme;localStorage.setItem('timex-theme',theme);}
$('theme').onclick=toggle;$('login-theme').onclick=toggle;
function make(tag,cls,txt){const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e;}
let createBookingWriter;
const requestClient=import('/request-client.js').then(({createRequestClient,uuid,createBookingWriter:writer})=>{createBookingWriter=writer;window.timexUuid=uuid;return createRequestClient({onBusy:count=>{document.body.setAttribute('aria-busy',String(count>0));}});});
async function api(path,data){return (await requestClient).request(path,data);}

function loginView(){void requestClient.then(c=>c.reset()); window.TimexOperations?.reset();window.TimexOperations?.clear();window.TimexManifest?.clear();window.TimexTracking?.clear();window.TimexAccounting?.clear();window.TimexHR?.clear();window.TimexReports?.clear();window.TimexStaffCash?.clear();window.TimexVendor?.clear();window.TimexSecurity?.clear();viewVersion++;profile=null;current='Dashboard';selectedBranch='';masterRows=[];masterBranches=[];editor=null;$('master-form').reset();$('master-fields').replaceChildren();$('master-body').replaceChildren();for(const id of ['recent','metrics','chart','status-list','branch','nav','bottom-nav','modules'])$(id).replaceChildren();for(const id of ['greeting','avatar','date','master-message','master-count'])$(id).textContent='';$('password-form').reset();$('workspace').hidden=true;$('login').hidden=false;resetOtp();}
function resetOtp(){ challenge='';$('login-form').hidden=false;$('otp-form').hidden=true;$('login-title').textContent='Welcome back';$('login-sub').textContent='Sign in with your employee credentials.';$('otp-form').reset();$('auth-error').textContent=''; }
$('back').onclick=resetOtp;
api('auth/config').then(config=>{if(config.otpRequired===false){const method=$('login-form').elements.otpChannel;if(method){method.disabled=true;method.closest('label').hidden=true;}$('login-form').querySelector('button[type=submit]').textContent='Sign in';}}).catch(()=>{});
async function submit(form,task){const btn=form.querySelector('button[type=submit]');btn.disabled=true;$('auth-error').textContent='';try{await task();}catch(e){$('auth-error').textContent=e.message;}finally{btn.disabled=false;}}
$('login-form').onsubmit=e=>{e.preventDefault();submit(e.target,async()=>{const data=Object.fromEntries(new FormData(e.target));try{const r=await api('login',data);if(r.ok===true&&r.otpRequired===false){await enterWorkspace();resetOtp();return;}if(typeof r.challenge!=='string'||!r.challenge)throw Error('Sign-in response unavailable. Try again.');challenge=r.challenge;$('login-form').hidden=true;$('otp-form').hidden=false;$('login-title').textContent='Verify your identity';$('login-sub').textContent='Enter the six-digit OTP sent to your registered contact. It expires in 5 minutes.';$('otp-form').elements.code.focus();}finally{e.target.elements.password.value='';}});};
$('otp-form').onsubmit=e=>{e.preventDefault();submit(e.target,async()=>{await api('verify',{challenge,code:e.target.elements.code.value});await enterWorkspace();resetOtp();});};
$('logout').onclick=async()=>{try{await api('logout',{});selectedBranch='';$('login-form').reset();loginView();}catch(e){if(e.status===401)loginView();else $('dashboard-error').textContent=e.message;}};
function available(name){
 if(!profile)return false;
 if(profile.must_change_password)return name==='My password';
 if(profile.role==='accountant')return ['GST billing','My password'].includes(name);
 if(profile.location_restricted===1)return ['Dashboard','Bilty booking','Manifest','Tracking','Approvals','Reports','HR & salary','My password',...(profile.role==='staff'?['Staff Cash']:[])].includes(name);
 if(['Accounts','GST billing','Credit Rate Master','Security & backup','Vendor Payment'].includes(name))return profile.role==='owner';
 return !['Branches','Employee Master'].includes(name)||['owner','admin'].includes(profile.role);
}
function navigate(name){
 if(!available(name))return;
 const previous=current;const version=++viewVersion;current=name;$('breadcrumb').textContent=name;
 const master=['Branches','Employee Master'].includes(name),account=name==='My password',operational=['Party Master','Vehicle Master','Credit Rate Master','Bilty booking','Approvals'].includes(name),manifest=name==='Manifest',tracking=name==='Tracking',accounting=['Accounts','GST billing'].includes(name),hr=name==='HR & salary',reports=name==='Reports',staffCash=name==='Staff Cash',vendor=name==='Vendor Payment',security=name==='Security & backup';
 $('dashboard').hidden=name!=='Dashboard';$('master-page').hidden=!master;$('account-page').hidden=!account;$('module-page').hidden=name==='Dashboard'||master||account||operational||manifest||tracking||accounting||hr||reports||staffCash||vendor||security;$('operations-page').hidden=!operational;$('manifest-page').hidden=!manifest;$('tracking-page').hidden=!tracking;$('accounting-page').hidden=!accounting;$('hr-page').hidden=!hr;$('reports-page').hidden=!reports;$('staff-cash-page').hidden=!staffCash;if(!staffCash)window.TimexStaffCash?.clear();$('vendor-page').hidden=!vendor;if(!vendor)window.TimexVendor?.clear();$('security-page').hidden=!security;if(!security)window.TimexSecurity?.clear();if(!reports)window.TimexReports?.clear();if(!hr)window.TimexHR?.clear();$('branch').hidden=name!=='Dashboard';
 $('dashboard-error').textContent='';$('master-editor').hidden=true;editor=null;$('master-fields').replaceChildren();$('password-form').reset();$('password-error').textContent='';
 if(!master){masterRows=[];masterBranches=[];$('master-body').replaceChildren();}
 if(master){loadMaster(version);}else if(operational){window.TimexOperations?.open(name,version);}else if(manifest){window.TimexManifest?.open(version);}else if(tracking){window.TimexTracking?.open(version);}else if(accounting){window.TimexAccounting?.open(name,version);}else if(hr){window.TimexHR?.open(version);}else if(reports){window.TimexReports?.open(version);}else if(staffCash){window.TimexStaffCash?.open(version);}else if(vendor){window.TimexVendor?.open(version);}else if(security){window.TimexSecurity?.open(version);}else if(account){$('account-description').textContent=profile.must_change_password?'Before accessing TimeX Logistics, replace your temporary password. You will then sign in again.':'Choose a strong, unique password. Changing it signs you out of all sessions.';}
 else if(name!=='Dashboard'){$('module-title').textContent=name;$('module-description').textContent=modules.find(m=>m[0]===name)[2]+' This module is not available in the current development version.';}
 if(name==='Dashboard'&&previous!=='Dashboard'){dashboard().catch(e=>{$('dashboard-error').textContent=e.message;});}
 document.querySelectorAll('.nav-button').forEach(b=>{const active=b.dataset.page===name;b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
}
function nav(container,items){container.replaceChildren();for(const [name,icon] of items){const b=make('button','nav-button');b.dataset.page=name;b.append(make('span','nav-icon',icon),make('span','',name));b.onclick=()=>navigate(name);container.append(b);}}
function renderNav(){
 const visible=modules.filter(m=>available(m[0]));nav($('nav'),visible);
 const mobile=profile.must_change_password?['My password']:profile.role==='accountant'?['GST billing','My password']:profile.role==='staff'?['Dashboard','Bilty booking','Manifest','Tracking','Staff Cash','My password']:['Dashboard','Bilty booking','Manifest','Tracking','Staff Cash','My password'];
 nav($('bottom-nav'),visible.filter(m=>mobile.includes(m[0])));
 $('modules').replaceChildren();for(const [name,icon,description] of visible.filter(m=>!['Dashboard','My password'].includes(m[0]))){const b=make('button');b.append(make('strong','',icon+'  '+name),make('small','',description));b.onclick=()=>navigate(name);$('modules').append(b);}
}
$('return').onclick=()=>navigate('Dashboard');$('dashboard-reports').onclick=()=>navigate('Reports');
function message(text,error=false){const el=$('master-message');el.textContent=text;el.hidden=!text;el.classList.toggle('error-message',error);}
async function loadMaster(version){
 const branches=current==='Branches';masterRows=[];masterBranches=[];message('');$('master-search').value='';$('master-status').value='';$('master-title').textContent=current;
 $('master-subtitle').textContent=branches?(profile.role==='owner'?'Manage company locations and branch status.':'View your assigned branch.'):'Manage employee accounts and branch assignments.';
 $('master-add').textContent=branches?'+ Add branch':'+ Add employee';$('master-add').hidden=branches&&profile.role!=='owner';$('master-add').disabled=true;
 renderMasterRows();$('master-empty').textContent='Loading records…';
 try{
   const data=await api(branches?'branches':'employees');if(version!==viewVersion)return;
   masterRows=branches?data.branches:data.employees;
   if(!branches){const options=await api('branches');if(version!==viewVersion)return;masterBranches=options.branches;}
   $('master-add').disabled=false;renderMasterRows();
 }catch(e){if(version!==viewVersion)return;if(e.status===401)loginView();else{message(e.message,true);$('master-empty').textContent='Could not load records.';}}
}
function renderMasterRows(){
 const branches=current==='Branches',query=$('master-search').value.trim().toLowerCase(),status=$('master-status').value;
 const headers=branches?['Code','Branch','City / State','Phone','Status','Actions']:['Employee ID','Name / designation','Role','Branch','Joining date','Status','Actions'];
 const header=make('tr');for(const v of headers)header.append(make('th','',v));$('master-head').replaceChildren(header);$('master-body').replaceChildren();
 const list=masterRows.filter(row=>(status===''||String(row.active)===status)&&(!query||Object.values(row).some(v=>String(v??'').toLowerCase().includes(query))));
 for(const row of list){
  const tr=make('tr');const values=branches?[row.code,row.name,[row.city,row.state].filter(Boolean).join(', '),row.phone]:[row.id,row.name+(row.designation?' · '+row.designation:''),row.role==='owner'?'Owner':row.role==='admin'?'Admin':row.role==='accountant'?'Accountant':'Staff',row.branch_name?row.branch_code+' · '+row.branch_name:'Company-wide',row.joining_date];
  for(const value of values)tr.append(make('td','',value||'—'));
  const state=make('td');state.append(make('span',row.active?'record-status is-active':'record-status is-inactive',row.active?'Active':'Inactive'));tr.append(state);
  const actions=make('td','record-actions');
  if((branches&&profile.role==='owner')||(!branches&&row.role!=='owner')){const edit=make('button','secondary small-button','Edit');edit.type='button';edit.onclick=()=>openEditor(row);actions.append(edit);if(!branches){const reset=make('button','secondary small-button','Reset password');reset.type='button';reset.onclick=()=>openEditor(row,true);actions.append(reset);}}
  else actions.textContent='—';
  tr.append(actions);$('master-body').append(tr);
 }
 $('master-empty').hidden=list.length>0;$('master-empty').textContent=masterRows.length?'No matching records.':'No records yet.';$('master-count').textContent=list.length+' of '+masterRows.length+' records';
}
$('master-search').oninput=renderMasterRows;$('master-status').onchange=renderMasterRows;
function field(label,name,{type='text',value='',required=false,max=100,options,readonly=false,minlength}={}){
 const wrapper=make('label');wrapper.append(make('span','',label));let control;
 if(options){control=make('select');for(const [v,t] of options)control.append(new Option(t,v));control.value=String(value);}
 else{control=make('input');control.type=type;control.value=value;control.maxLength=max;if(minlength)control.minLength=minlength;if(type==='password')control.autocomplete='new-password';}
 control.name=name;control.required=required;control.readOnly=readonly;wrapper.append(control);$('master-fields').append(wrapper);return control;
}
function openEditor(row=null,reset=false){
 const branches=current==='Branches';if(!branches&&!reset&&!masterBranches.some(b=>b.active)&&!row){message('Create or activate a branch before creating an employee.',true);return;}
 editor={row,reset,branches,version:viewVersion};$('master-fields').replaceChildren();$('editor-error').textContent='';$('editor-title').textContent=reset?'Reset password · '+row.id:(row?'Edit ':'New ')+(branches?'branch':'employee');
 $('editor-submit').textContent=reset?'Reset password':'Save '+(branches?'branch':'employee');
 if(reset)field('New temporary password (12+ characters)','password',{type:'password',required:true,max:512,minlength:12});
 else if(branches){
  field('Branch code','code',{value:row?.code||'',required:true,max:12,readonly:!!row});field('Branch name','name',{value:row?.name||'',required:true});field('City','city',{value:row?.city||'',required:true,max:80});field('State','state',{value:row?.state||'',required:true,max:80});field('Address','address',{value:row?.address||'',max:250});field('Phone','phone',{value:row?.phone||'',max:40});
 }else{
  if(row)field('Employee ID','id',{value:row.id,readonly:true});else field('Employee ID','id',{value:'Automatically generated',readonly:true});
  field('Full name','name',{value:row?.name||'',required:true});field('Designation','designation',{value:row?.designation||''});field('Primary registered OTP email or +91 phone','otpDestination',{value:row?.otp_destination||'',required:true,max:150});field('Alternate OTP email or +91 phone (optional, other channel)','otpSecondary',{value:row?.otp_secondary||'',max:150});field('Joining date','joiningDate',{type:'date',value:row?.joining_date||''});
  const roleOptions=profile.role==='owner'?[['staff','Staff'],['admin','Admin'],['accountant','Accountant (Billing only)']]:[['staff','Staff']];field('Role','role',{options:roleOptions,value:row?.role||'staff',required:true});
  if(profile.role==='owner')field('Accountant billing scope','accountantAllBranches',{options:[['0','Assigned branch only'],['1','All branches (billing only)']],value:String(row?.accountant_all_branches??0),required:true});
  if(profile.role==='owner'){
   field('Location access (selected mode limits operational screens)','locationMode',{options:[['branch','Entire assigned branch'],['selected','Selected locations + own bookings']],value:row?.location_restricted===1?'selected':'branch',required:true});
   field('Allowed delivery locations (comma separated; blank = none)','allowedLocations',{value:JSON.parse(row?.allowed_locations_json||'[]').join(', '),max:24000});
  }
  const opts=masterBranches.filter(b=>b.active||b.id===row?.branch_id).map(b=>[b.id,b.code+' · '+b.name+(b.active?'':' (Inactive)')]);
  field('Assigned branch','branchId',{options:[['','Select branch'],...opts],value:row?.branch_id||((profile.role==='admin'&&opts.length)?opts[0][0]:''),required:true});
  if(!row)field('Temporary password (12+ characters)','password',{type:'password',required:true,minlength:12,max:512});
 }
 if(!reset)field('Status','active',{options:[['1','Active'],['0','Inactive']],value:String(row?.active??1),required:true});
 $('master-editor').hidden=false;$('master-editor').scrollIntoView({block:'nearest'});$('master-fields').querySelector('input:not([readonly]),select')?.focus();
}
$('master-add').onclick=()=>openEditor();$('editor-cancel').onclick=()=>{editor=null;$('master-editor').hidden=true;$('master-fields').replaceChildren();};
$('master-form').onsubmit=async e=>{
 e.preventDefault();if(!editor)return;const state=editor,btn=$('editor-submit');btn.disabled=true;$('editor-error').textContent='';
 const data=Object.fromEntries(new FormData(e.target));let path=state.branches?'branches':'employees';
 if(state.row)path+='/'+encodeURIComponent(state.row.id);if(state.reset)path+='/reset-password';
 if(!state.reset){data.active=data.active==='1';if(!state.branches){data.branchId=Number(data.branchId);if(data.accountantAllBranches!==undefined)data.accountantAllBranches=data.role==='accountant'&&data.accountantAllBranches==='1';if(data.locationMode!==undefined){if(data.role==='accountant')data.locationMode='branch';data.allowedLocations=data.locationMode==='selected'?data.allowedLocations.split(',').map(s=>s.trim()).filter(Boolean):[];}}}
 try{const result=await api(path,data);if(state.version!==viewVersion)return;editor=null;$('master-editor').hidden=true;$('master-fields').replaceChildren();await loadMaster(state.version);if(state.version===viewVersion)message(state.reset?'Password reset. The employee must sign in and choose a new password.':state.branches?'Branch saved successfully.':'Employee saved successfully · '+result.employee.id);}
 catch(error){if(state.version===viewVersion){if(error.status===401)loginView();else $('editor-error').textContent=error.message;}}
 finally{btn.disabled=false;for(const f of $('master-form').querySelectorAll('input[type=password]'))f.value='';}
};
$('password-form').onsubmit=async e=>{
 e.preventDefault();const data=Object.fromEntries(new FormData(e.target));const btn=e.target.querySelector('button');$('password-error').textContent='';
 if(data.newPassword!==data.confirmPassword){$('password-error').textContent='Passwords do not match.';return;}
 btn.disabled=true;try{await api('account/password',{currentPassword:data.currentPassword,newPassword:data.newPassword});loginView();$('auth-error').textContent='Password changed. Sign in again using your new password.';}catch(err){if(err.status===401)loginView();else $('password-error').textContent=err.message;}finally{btn.disabled=false;e.target.reset();}
};
async function enterWorkspace(){
 const version=viewVersion;const {employee}=await api('me');if(version!==viewVersion)return;profile=employee;$('login').hidden=true;$('workspace').hidden=false;renderNav();$('avatar').textContent=employee.name.split(/\s+/).slice(0,2).map(n=>n[0]).join('').toUpperCase();
 if(employee.must_change_password){navigate('My password');return;}
 if(employee.role==='accountant'){$('greeting').textContent='Welcome, '+employee.name+' · Accountant';navigate('GST billing');return;}
 current='Dashboard';await dashboard();window.TimexOperations?.warm();
}
const fmt=n=>new Intl.NumberFormat('en-IN').format(n);
function render(data){
 $('login').hidden=true;$('workspace').hidden=false;$('dashboard-error').textContent='';
 const {employee,branches,totals,trend,recent,date}=data;profile=employee;
 $('greeting').textContent='Welcome, '+employee.name+' · '+(employee.role==='owner'?'Owner':employee.role==='admin'?'Admin':'Staff')+(data.locationScoped?' · Authorized locations + own bookings':'' );
 $('avatar').textContent=employee.name.split(/\s+/).slice(0,2).map(n=>n[0]).join('').toUpperCase();
 $('date').textContent=new Date(date+'T12:00:00').toLocaleDateString('en-IN',{day:'numeric',month:'long',year:'numeric'});
 $('branch').replaceChildren();if(employee.role==='owner')$('branch').append(new Option('All branches',''));for(const b of branches)$('branch').append(new Option(b.name+' · '+b.code+(b.active?'':' (Inactive)'),String(b.id)));if(!branches.length&&employee.role!=='owner')$('branch').append(new Option('No branch',''));$('branch').value=selectedBranch||$('branch').options[0]?.value||'';$('branch-notice').hidden=branches.some(b=>b.active)||employee.role!=='owner';
 const cards=[['Total consignments','▤',totals.total],['Total packages (NAG)','▣',totals.nag],['In transit','⇄',totals.transit],['Pending delivery','◎',totals.pending],['Open exceptions','!',totals.exceptions],['Delivered','✓',totals.delivered]];
 $('metrics').replaceChildren();for(const [label,icon,n] of cards){const el=make('article','metric'),top=make('div','metric-top');top.append(make('span','',label),make('span','metric-icon',icon));el.append(top,make('strong','',fmt(n)),make('small','',data.locationScoped?'Selected locations + own bookings · All time':'Selected branch · All time'));$('metrics').append(el);}
 const values=Array.from({length:7},(_,i)=>{const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-6+i);const day=d.toISOString().slice(0,10);return {day,label:d.toLocaleDateString('en-IN',{weekday:'short',timeZone:'UTC'}),count:trend.find(t=>t.day===day)?.count||0};});const max=Math.max(1,...values.map(v=>v.count));
 $('chart').replaceChildren();$('chart').setAttribute('aria-label',values.map(v=>v.day+': '+v.count).join(', '));for(const v of values){const el=make('div','day');const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 44 150');svg.setAttribute('aria-hidden','true');const rect=document.createElementNS(svg.namespaceURI,'rect');const h=Math.max(2,Math.round(150*v.count/max));rect.setAttribute('x','4');rect.setAttribute('y',150-h);rect.setAttribute('width','36');rect.setAttribute('height',h);rect.setAttribute('rx','4');rect.setAttribute('fill','currentColor');svg.append(rect);el.append(make('strong','',String(v.count)),svg,make('span','',v.label));$('chart').append(el);}
 $('status-list').replaceChildren();for(const [name,n] of [['Booked',totals.total-totals.transit-totals.delivered-totals.arrived-totals.closed],['In transit',totals.transit],['Pending delivery',totals.pending],['Exception open',totals.exceptions],['Exception closed',totals.closed],['Delivered',totals.delivered]]){const row=make('div','status-row'),caption=make('div','status-caption'),bar=make('progress');caption.append(make('span','',name),make('strong','',fmt(n)));bar.max=Math.max(totals.total,1);bar.value=n;bar.setAttribute('aria-label',name);row.append(caption,bar);$('status-list').append(row);}
 $('recent-scope').textContent=data.locationScoped?'Latest authorized incoming and own/authorized outgoing bookings':'Latest bookings in your selected branch';$('recent').replaceChildren();for(const record of recent){const tr=make('tr');for(const v of [record.bilty_no,record.destination,record.nag,record.booked_on,record.status])tr.append(make('td','',String(v)));$('recent').append(tr);}$('empty').hidden=recent.length>0;navigate(current);
}
async function dashboard(){const version=viewVersion;try{const data=await api('dashboard'+(selectedBranch?'?branch='+encodeURIComponent(selectedBranch):''));if(version===viewVersion&&profile)render(data);}catch(e){if(version!==viewVersion)return;if(e.status===401){loginView();return;}throw e;}}
$('branch').onchange=async e=>{selectedBranch=e.target.value;try{await dashboard();}catch(error){$('dashboard-error').textContent=error.message;}};
enterWorkspace().catch(e=>{if(e.status===401)loginView();else{loginView();$('auth-error').textContent=e.message;}});

