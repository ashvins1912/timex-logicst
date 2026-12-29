(()=>{
const el=id=>document.getElementById(id),form=el('manifest-form'),scan=el('manifest-scan'),quick=el('shipment-scan');
let version=0,ctx=null,rows=[],selected=new Set(),currentDetail=null,serial=0,busy=false;
const valid=(v=version)=>profile&&current==='Manifest'&&viewVersion===v&&!el('manifest-page').hidden;
const make=(tag,value,cls)=>{const n=document.createElement(tag);if(value!==undefined)n.textContent=value;if(cls)n.className=cls;return n;};
const mNo=n=>'M-'+String(n).padStart(6,'0'),kg=n=>(n/1000).toFixed(3);
const notice=(message='',error=false)=>{el('manifest-message').textContent=message;el('manifest-message').hidden=!message;el('manifest-message').classList.toggle('error-message',error);};
function clear(){ctx=null;rows=[];selected.clear();currentDetail=null;serial++;el('manifest-list').replaceChildren();el('manifest-pick').replaceChildren();el('manifest-items').replaceChildren();el('manifest-events').replaceChildren();form.reset();scan.reset();quick.reset();quickToggle();el('shipment-scan-result').hidden=true;el('manifest-editor').hidden=true;el('manifest-detail').hidden=true;}
function open(v){clear();version=v;notice();el('manifest-search').value='';el('manifest-new').disabled=true;load();}
function button(label,fn){const b=make('button',label,'secondary small-button');b.type='button';b.onclick=fn;return b;}
function printLink(url,label){const a=make('a',label,'secondary small-button pdf-link');a.href=url;a.target='_blank';a.rel='noopener';return a;}
async function load(){const v=version,ticket=++serial;try{const [list,context]=await Promise.all([api('manifests'),api('manifest-context')]);if(!valid(v)||ticket!==serial)return;rows=list.manifests;ctx=context;el('manifest-new').disabled=false;render();}catch(e){if(valid(v)){if(e.status===401)loginView();else notice(e.message,true);}}}
function render(){const q=el('manifest-search').value.toLowerCase().trim();const list=rows.filter(r=>[mNo(r.manifest_no),r.manifest_date,r.origin_name,r.destination_name,r.vehicle_registration,r.status].some(s=>s.toLowerCase().includes(q)));el('manifest-list').replaceChildren();for(const r of list){
 const tr=document.createElement('tr');for(const v of [mNo(r.manifest_no),r.manifest_date,r.origin_name+' → '+r.destination_name,r.vehicle_registration,r.bilties+' / '+r.total_nag,kg(r.total_grams),r.status+(r.location_scoped?' · Location view':'')])tr.append(make('td',v));const td=make('td',undefined,'record-actions');td.append(button('Open',()=>detail(r.id)),printLink('/api/manifests/'+r.id+'/pdf','PDF'));tr.append(td);el('manifest-list').append(tr);
}el('manifest-empty').hidden=list.length>0;}
async function newManifest(){if(!ctx)return;el('manifest-detail').hidden=true;currentDetail=null;form.reset();selected.clear();el('manifest-error').textContent='';const origin=form.elements.originBranchId;
 origin.replaceChildren(new Option('Select origin',''));for(const b of ctx.branches.filter(b=>profile.role==='owner'||b.id===profile.branch_id))origin.append(new Option(b.code+' · '+b.name,String(b.id)));
 if(profile.role!=='owner')origin.value=String(profile.branch_id);
 updateOrigin();el('manifest-editor').hidden=false;el('manifest-editor').scrollIntoView({block:'nearest'});
}
function updateOrigin(){const origin=Number(form.elements.originBranchId.value);selected.clear();const dest=form.elements.destinationBranchId,vehicle=form.elements.vehicleId;dest.replaceChildren(new Option('Select destination',''));vehicle.replaceChildren(new Option('Select vehicle',''));for(const b of ctx.branches.filter(b=>b.id!==origin))dest.append(new Option(b.code+' · '+b.name,String(b.id)));for(const v of ctx.vehicles.filter(v=>v.current_branch_id===origin))vehicle.append(new Option(v.registration+' · '+kg(v.capacity_grams)+' kg capacity',String(v.id)));renderPick();}
function renderPick(){const origin=Number(form.elements.originBranchId.value),eligible=ctx.consignments.filter(c=>c.branch_id===origin);el('manifest-pick').replaceChildren();for(const c of eligible){const tr=document.createElement('tr'),td=document.createElement('td'),check=document.createElement('input');check.type='checkbox';check.checked=selected.has(c.id);check.setAttribute('aria-label','Select bilty '+c.bilty_no);check.onchange=()=>{if(check.checked)selected.add(c.id);else selected.delete(c.id);totals();};td.append(check);tr.append(td);for(const v of [c.bilty_no,c.consignor_name,c.consignee_name,c.destination+' / '+c.goods,c.nag,kg(c.weight_grams)])tr.append(make('td',v));el('manifest-pick').append(tr);}el('manifest-pick-empty').hidden=eligible.length>0;totals();}
function totals(){const chosen=ctx.consignments.filter(c=>selected.has(c.id)),grams=chosen.reduce((a,c)=>a+c.weight_grams,0),nag=chosen.reduce((a,c)=>a+c.nag,0),vehicle=ctx.vehicles.find(v=>v.id===Number(form.elements.vehicleId.value));const excess=vehicle&&grams>vehicle.capacity_grams;el('manifest-totals').textContent=chosen.length+' bilties · '+nag+' NAG · '+kg(grams)+' kg'+(vehicle?' / '+kg(vehicle.capacity_grams)+' kg capacity':'')+(excess?' · Capacity exceeded':'');el('manifest-save').disabled=busy||!chosen.length||!vehicle||!!excess;}
form.elements.originBranchId.onchange=updateOrigin;form.elements.vehicleId.onchange=totals;
form.onsubmit=async e=>{e.preventDefault();if(busy)return;busy=true;totals();const v=version;const d=Object.fromEntries(new FormData(form));for(const k of ['originBranchId','destinationBranchId','vehicleId'])d[k]=Number(d[k]);d.consignmentIds=[...selected];try{const result=await api('manifests',d);if(valid(v)){el('manifest-editor').hidden=true;notice('Manifest '+mNo(result.manifest.manifest_no)+' created.');showDetail(result);await load();}}catch(error){if(valid(v)){if(error.status===401)loginView();else el('manifest-error').textContent=error.message;}}finally{busy=false;if(valid(v)&&ctx)totals();}};
async function detail(id){const v=version;try{const result=await api('manifests/'+id);if(valid(v)){el('manifest-editor').hidden=true;notice();showDetail(result);}}catch(e){if(valid(v)){if(e.status===401)loginView();else notice(e.message,true);}}}
const ist=value=>value?new Date(value).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}):'—';
function showDetail(result){
 currentDetail=result;const m=result.manifest,items=result.items,origin=profile.role==='owner'||profile.branch_id===m.origin_branch_id,dest=profile.role==='owner'||profile.branch_id===m.destination_branch_id;
 el('manifest-detail').hidden=false;el('manifest-detail-title').textContent=mNo(m.manifest_no)+' · '+m.vehicle_registration;el('manifest-detail-route').textContent=m.manifest_date+' · '+m.origin_name+' → '+m.destination_name+' · Driver '+m.driver_name;el('manifest-print').href='/api/manifests/'+m.id+'/pdf';el('manifest-print').textContent=m.location_scoped?'Location PDF':'Manifest PDF';
 const loaded=items.filter(i=>i.loaded_at).length,out=items.filter(i=>i.outscan_at).length,ins=items.filter(i=>i.inscan_at).length;
 el('manifest-detail-status').textContent=m.status+(m.location_scoped?' · Authorized locations / own bookings only':'')+' · '+items.length+' bilties · '+loaded+' loaded · '+out+' outscanned · '+ins+' inscanned';
 const actions=[];if(origin&&['Draft','Loading'].includes(m.status))actions.push(['load','Loading'],['outscan','Outscan']);if(dest&&m.status==='Dispatched')actions.push(['inscan','Destination inscan']);
 const previousAction=scan.elements.action.value;scan.elements.action.replaceChildren(...actions.map(([v,n])=>new Option(n,v)));if(actions.some(([v])=>v===previousAction))scan.elements.action.value=previousAction;scan.hidden=!actions.length;toggleNag();el('manifest-dispatch').hidden=!(origin&&result.canManageWhole&&m.status==='Loading'&&out===items.length);el('manifest-cancel').hidden=!(origin&&result.canManageWhole&&m.status==='Draft');
 el('manifest-items').replaceChildren();for(const i of items){const tr=document.createElement('tr');for(const value of [i.bilty_no,i.consignor_name+' / '+i.consignee_name,i.destination,i.nag,kg(i.weight_grams),ist(i.loaded_at),ist(i.outscan_at),ist(i.inscan_at),i.received_nag===null||i.received_nag===undefined?"—":(i.resolved_received??i.received_nag)+" / "+(i.resolved_damaged??i.damaged_nag)])tr.append(make('td',value));const td=document.createElement('td');td.append(printLink('/api/bilties/'+encodeURIComponent(i.bilty_no)+'/pdf?format=a5','A5 PDF'));tr.append(td);el('manifest-items').append(tr);}
 el('manifest-events').replaceChildren();for(const e of result.events)el('manifest-events').append(make('p',ist(e.occurred_at)+' · '+e.event+(e.bilty_no?' · Bilty '+e.bilty_no:'')+' · '+e.branch_code+' · '+e.actor_id,'muted'));
 el('manifest-detail').scrollIntoView({block:'nearest'});
}
function receiptFields(form,prefix,isIn){for(const key of ['nag','damage','exception'])el(prefix+'-'+key+'-label').hidden=!isIn;for(const name of ['nagReceived','damageNag','exceptionNote'])form.elements[name].disabled=!isIn;form.elements.nagReceived.required=isIn;}
function toggleNag(){receiptFields(scan,'manifest',scan.elements.action.value==='inscan');}
scan.elements.action.onchange=toggleNag;
async function act(action,data){if(!currentDetail||busy)return;busy=true;const v=version,id=currentDetail.manifest.id;const btn=scan.querySelector('button');btn.disabled=true;
 try{const r=await api('manifests/'+id+'/'+action,data);if(valid(v)){showDetail(r);notice(r.replayed?'Already recorded. No duplicate event.':action+' recorded successfully.');scan.elements.biltyNo.value='';scan.elements.nagReceived.value='';scan.elements.damageNag.value='0';scan.elements.exceptionNote.value='';await load();if(!scan.hidden)scan.elements.biltyNo.focus();}}
 catch(e){if(valid(v)){if(e.status===401)loginView();else notice(e.message,true);}}
 finally{busy=false;btn.disabled=false;}
}
scan.onsubmit=e=>{e.preventDefault();const action=scan.elements.action.value,d={biltyNo:scan.elements.biltyNo.value.trim()};if(action==='inscan'){d.nagReceived=Number(scan.elements.nagReceived.value);d.damageNag=Number(scan.elements.damageNag.value);d.exceptionNote=scan.elements.exceptionNote.value;}act(action,d);};
el('manifest-dispatch').onclick=()=>{if(confirm('Dispatch this vehicle with all outscanned bilties?'))act('dispatch',{});};
el('manifest-cancel').onclick=()=>{if(confirm('Cancel this unloaded draft and release the bilties?'))act('cancel',{});};
el('manifest-new').onclick=newManifest;el('manifest-close').onclick=()=>{el('manifest-editor').hidden=true;};el('manifest-detail-close').onclick=()=>{el('manifest-detail').hidden=true;currentDetail=null;};el('manifest-refresh').onclick=load;el('manifest-search').oninput=render;
function quickToggle(){receiptFields(quick,'shipment',quick.elements.action.value==='inscan');}
quick.elements.action.onchange=()=>{quickToggle();quick.elements.biltyNo.focus();};
quick.onsubmit=async e=>{
 e.preventDefault();if(busy)return;
 const v=version,action=quick.elements.action.value,biltyNo=quick.elements.biltyNo.value.trim(),data={action,biltyNo},btn=quick.querySelector('button'),result=el('shipment-scan-result');
 if(action==='inscan'){data.nagReceived=Number(quick.elements.nagReceived.value);data.damageNag=Number(quick.elements.damageNag.value);data.exceptionNote=quick.elements.exceptionNote.value;}
 busy=true;btn.disabled=true;result.hidden=false;result.textContent='Recording scan…';result.classList.remove('error-message');
 try{const r=await api('manifests/shipment-scan',data);if(valid(v)){
   result.textContent=(r.replayed?'Already recorded: ':'Scan successful: ')+'Bilty '+r.biltyNo+' · '+mNo(r.manifestNo)+' · '+r.action+' · '+ist(r.recordedAt);
   quick.elements.biltyNo.value='';quick.elements.nagReceived.value='';quick.elements.damageNag.value='0';quick.elements.exceptionNote.value='';
   el('manifest-detail').hidden=true;currentDetail=null;await load();if(valid(v))quick.elements.biltyNo.focus();
 }}catch(error){if(valid(v)){if(error.status===401)loginView();else{result.textContent=error.message;result.classList.add('error-message');}}}
 finally{busy=false;btn.disabled=false;}
};
quickToggle();
window.TimexManifest={open,clear};
})();
