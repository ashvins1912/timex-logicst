(()=>{
const el=id=>document.getElementById(id),content=el('security-content'),tab=el('security-tab');
let ticket=0,generation=0,filters=null;
const alive=g=>profile?.role==='owner'&&current==='Security & backup'&&viewVersion===ticket&&generation===g;
const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
const time=v=>v?new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'}).format(new Date(v)):'—';
function message(s='',bad=false){const n=el('security-message');n.textContent=s;n.hidden=!s;n.classList.toggle('error-message',bad);}
function clear(){generation++;filters=null;content.replaceChildren();message();}
function button(label,fn){const b=node('button',label,'secondary');b.type='button';b.onclick=fn;return b;}
function table(headers,rows){const wrap=node('div',undefined,'table-wrap'),t=node('table'),head=node('thead'),tr=node('tr');for(const h of headers)tr.append(node('th',h));head.append(tr);t.append(head);const body=node('tbody');for(const r of rows){const line=node('tr');for(const v of r){const td=node('td');if(v instanceof Node)td.append(v);else td.textContent=v??'—';line.append(td);}body.append(line);}t.append(body);wrap.append(t);content.append(wrap);if(!rows.length)content.append(node('p','No matching records.','muted'));}
function heading(s){content.append(node('h2',s));}
async function open(v){clear();ticket=v;tab.value='backups';await load();}
tab.onchange=()=>{filters=null;load();};
async function load(){
 const g=++generation,area=tab.value;content.replaceChildren();message('Loading…');
 try{
 if(area==='backups'){
  const r=await api('security/backups');if(!alive(g))return;message();heading('Encrypted database backups');
  if(r.managed){content.append(node('p','PostgreSQL storage. Ask the database administrator to check recovery retention and run a private export before migration.'));return;}
  content.append(node('p',r.configured?'AES-256 encrypted storage ready.':'Backup storage/key not configured. Ask your deployment administrator to configure the private backup directory and key.','muted'));
  if(r.scheduled)content.append(node('p','Automatic daily backup after '+String(r.hour).padStart(2,'0')+':00 IST, while server is running.','muted'));
  if(r.lastError)message('A recent backup failed. Check storage and configuration.',true);
  const make=button('Create encrypted backup',async()=>{if(!alive(g)||!confirm('Create a complete encrypted database backup?'))return;make.disabled=true;try{await api('security/backups',{confirm:true});if(alive(g)){await load();message('Encrypted backup created.');}}catch(e){if(alive(g))message(e.message,true);}finally{make.disabled=false;}});make.disabled=!r.configured||r.busy;content.append(make);
  table(['Created (IST)','File','Size','Download'],r.backups.map(b=>{const a=node('a','Encrypted file');a.href='/api/security/backups/'+encodeURIComponent(b.name);a.download=b.name;return [time(b.createdAt),b.name,(b.size/1024).toFixed(1)+' KB',a];}));
  heading('Restore safely');content.append(node('p','Restore is an offline server operation into a new database file. The original database is not overwritten. An encrypted backup and its original key are both required. Ask the server administrator to restore into an isolated database and verify it before replacing live data.','muted'));
 }
 if(area==='sessions'){
  const r=await api('security/sessions');if(!alive(g))return;message();heading('Employee active sessions');content.append(node('p','Revoke sessions to force the employee to sign in again. Passwords and session tokens are never shown.','muted'));
  table(['Employee','Branch','Role','Sessions','Latest expiry','Action'],r.employees.map(e=>{const b=button('Revoke',async()=>{if(!alive(g)||!confirm('Sign out all sessions for '+e.id+'?'))return;b.disabled=true;try{await api('security/sessions/revoke',{employeeId:e.id,confirm:true});if(alive(g)){await load();message('Employee sessions revoked.');}}catch(err){if(alive(g))message(err.message,true);}finally{b.disabled=false;}});b.disabled=e.id===profile.id||!e.active_sessions;return [e.id+' · '+e.name,e.branch||'Company-wide',e.role,e.active_sessions,time(e.latest_expiry),b];}));
 }
 if(area==='messaging'){
  const r=await api('security/messaging');if(!alive(g))return;message();heading('Messaging setup');
  table(['Service','Configuration'],[['SMS / Email OTP',r.otp],['WhatsApp Business salary PDFs',r.whatsapp]]);
  content.append(node('p','Configured means connection settings exist, not that delivery is verified. Provider credentials remain on the server. Ask the administrator to complete the official provider onboarding and live tests.','muted'));
 }
 if(area==='identities'){
  const r=await api('security/github-identities');if(!alive(g))return;message();heading('GitHub identity approval');
  content.append(node('p',r.configured?'GitHub sign-in is configured. Only explicitly linked active employees may use it.':'GitHub sign-in is disabled. You may prepare verified identity mappings before activation.','muted'));
  table(['Employee','GitHub numeric ID','Linked at'],r.employees.map(e=>[e.id+' · '+e.name,e.github_user_id,time(e.linked_at)]));
  const form=node('form'),grid=node('div',undefined,'form-grid');
  const select=node('select'), employeeLabel=node('label','Employee');select.name='employeeId';for(const e of r.employees.filter(e=>e.active))select.append(new Option(e.id+' · '+e.name,e.id));employeeLabel.append(select);grid.append(employeeLabel);
  const addField=(name,label,type)=>{const l=node('label',label),i=node('input');i.name=name;i.type=type;l.append(i);grid.append(l);return i;};
  const id=addField('githubUserId','Verified numeric GitHub user ID','text');id.inputMode='numeric';id.maxLength=20;
  const pwd=addField('password','Current owner password','password');pwd.required=true;pwd.autocomplete='current-password';
  const unlink=addField('unlink','Remove existing identity','checkbox'),confirmed=addField('confirm','I verified this identity and approve this change','checkbox');confirmed.required=true;
  form.append(grid);const submit=node('button','Save identity','primary');submit.type='submit';form.append(submit);content.append(form);
  form.onsubmit=async e=>{e.preventDefault();if(!alive(g)||!confirmed.checked)return;const payload={employeeId:select.value,githubUserId:id.value.trim(),password:pwd.value,unlink:unlink.checked,confirm:true};pwd.value='';submit.disabled=true;try{await api('security/github-identities',payload);if(alive(g)){if(payload.employeeId===profile.id){location.reload();return;}await load();message('Identity saved. Previous employee sessions revoked.');}}catch(err){if(alive(g))message(err.message,true);}finally{submit.disabled=false;}};
 }
 if(area==='audit'){
  const q=filters?new URLSearchParams(filters).toString():'';
  const r=await api('security/audit?'+q);if(!alive(g))return;message();heading('Activity and audit history');
  const form=node('form'),grid=node('div',undefined,'form-grid');
  for(const [name,label,value] of [['from','From date',r.from],['to','To date',r.to]]){const l=node('label',label),i=node('input');i.type='date';i.name=name;i.value=value;i.required=true;l.append(i);grid.append(l);}
  const label=node('label','Source'),select=node('select');select.name='source';for(const [v,t] of [['','All activity'],['security','Login and security'],['master','Masters, booking and HR'],['manifest','Manifest and scans'],['delivery','Delivered consignments'],['account','Accounting vouchers']])select.append(new Option(t,v));select.value=filters?.source||'';label.append(select);grid.append(label);form.append(grid);const submit=node('button','Run audit','primary');submit.type='submit';form.append(submit);form.onsubmit=e=>{e.preventDefault();filters={...Object.fromEntries(new FormData(form)),page:'1'};load();};content.append(form);
  table(['Time (IST)','Source','Actor ID','Action','Target','Outcome'],r.events.map(x=>[time(x.occurred_at),x.source,x.actor||'System / unknown',x.action,x.target,x.outcome]));
  const p=node('div',undefined,'record-actions');for(const [label,offset] of [['Previous',-1],['Next',1]]){const b=button(label,()=>{filters={from:r.from,to:r.to,source:select.value,page:String(r.page+offset)};load();});b.disabled=offset===-1?r.page===1:!r.hasMore||r.page>=101;p.append(b);}content.append(p);
 }
 }catch(e){if(alive(g))message(e.message,true);}
}
window.TimexSecurity={open,clear};
})();
