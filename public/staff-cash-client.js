(()=>{
const el=id=>document.getElementById(id),filter=el('staff-cash-filter'),deposit=el('staff-cash-deposit-form'),receipt=el('staff-cash-receipt-form'),correction=el('staff-cash-correction-form'),paidForm=el('staff-cash-paid-form');
let ticket=0,generation=0,editorGeneration=0,ctx=null,result=null,selected=null,depositState=null,receiptState=null,correctionState=null,paidState=null,busy=false;
const labels=new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'});
const fmt=n=>n===null||n===undefined?'—':labels.format(n/100);
const node=(tag,txt,cls)=>{const e=document.createElement(tag);if(txt!==undefined)e.textContent=txt;if(cls)e.className=cls;return e;};
const button=(txt,fn)=>{const e=node('button',txt,'secondary small-button');e.type='button';e.onclick=fn;return e;};
const tr=values=>{const e=node('tr');for(const v of values)e.append(node('td',String(v??'—')));return e;};
const alive=(g=generation)=>profile&&current==='Staff Cash'&&viewVersion===ticket&&generation===g;
const branchName=id=>ctx?.branches.find(b=>b.id===id)?.name??String(id);
const employeeName=id=>{const e=ctx?.employees.find(e=>e.id===id);return e?e.name+' · '+e.id:id;};
const matches=(r,b)=>r.branch_id===b.branch_id&&r.employee_id===b.employee_id&&r.collection_day===b.collection_day;
function notice(s='',bad=false){const e=el('staff-cash-notice');e.textContent=s;e.hidden=!s;e.classList.toggle('error-message',bad);}
function hideEditors(){editorGeneration++;el('staff-cash-deposit-editor').hidden=true;el('staff-cash-receipt-editor').hidden=true;deposit.reset();receipt.reset();correction.reset();el('staff-cash-correction-editor').hidden=true;el('staff-cash-correction-history').replaceChildren();depositState=null;receiptState=null;correctionState=null;paidState=null;paidForm.reset();el('staff-cash-paid-editor').hidden=true;el('staff-cash-paid-history').replaceChildren();el('staff-cash-paid-preview').textContent='';}
function hideDetail(){selected=null;el('staff-cash-detail').hidden=true;el('staff-cash-bilty-body').replaceChildren();el('staff-cash-deposit-body').replaceChildren();hideEditors();}
function clear(){generation++;ctx=null;result=null;busy=false;hideDetail();for(const n of ['staff-cash-metrics','staff-cash-summary-body','staff-cash-page-count'])el(n).replaceChildren();el('staff-cash-summary-panel').hidden=true;notice();filter.reset();filter.elements.branch.replaceChildren();filter.elements.employee.replaceChildren();}
function employeeOptions(){
 const branch=filter.elements.branch.value,currentEmployee=filter.elements.employee.value;filter.elements.employee.replaceChildren();
 if(profile.role!=='staff')filter.elements.employee.append(new Option('All employees',''));
 // Keep historical employees selectable; all results are also checked by server-side branch scope.
 for(const e of ctx.employees)if(profile.role==='staff'||!branch||e.branch_id===Number(branch)||profile.role==='admin'||profile.role==='owner')filter.elements.employee.append(new Option(e.name+' · '+e.id,e.id));
 if([...filter.elements.employee.options].some(o=>o.value===currentEmployee))filter.elements.employee.value=currentEmployee;
 else if(profile.role==='staff')filter.elements.employee.value=profile.id;
}
async function open(v){
 clear();ticket=v;const g=generation;
 try{const c=await api('staff-cash/context');if(!alive(g))return;ctx=c;
 if(profile.role==='owner')filter.elements.branch.append(new Option('All branches',''));
 for(const b of c.branches)filter.elements.branch.append(new Option(b.code+' · '+b.name,b.id));
 el('staff-cash-branch-label').hidden=profile.role==='staff';el('staff-cash-employee-label').hidden=profile.role==='staff';
 if(profile.role!=='owner'&&c.branches[0])filter.elements.branch.value=String(c.branches[0].id);
 employeeOptions();filter.elements.from.value=c.businessDay;filter.elements.to.value=c.calendarDay<c.businessDay?c.businessDay:c.calendarDay;
 filter.elements.view.value=profile.role==='staff'?'all':'pending';await run();
 }catch(e){if(alive(g))notice(e.message,true);}
}
function render(){
 if(!result)return;const rows=result.rows,container=el('staff-cash-metrics');container.replaceChildren();
 for(const [label,key] of [['Cash collected','cash_collection'],['UPI collected','upi_collection'],['Total deposited','deposited'],['Pending amount','pending'],['Extra deposit','extra']]){
  const n=rows.reduce((sum,r)=>sum+r[key],0),card=node('article',undefined,'metric');card.append(node('span',label,'muted'),node('strong',fmt(n)));container.append(card);
 }
 const pending=rows.filter(r=>r.needs_review).reduce((sum,r)=>sum+r.unrecorded,0);
 el('staff-cash-scope-note').textContent=result.from+' to '+result.to+' · '+pending+' unrecorded collection(s), not included in totals. Legacy unsplit deposits not assigned to Cash or UPI.';
 const view=filter.elements.view.value,shown=rows.filter(r=>view==='all'||(view==='pending'&&r.pending>0)||(view==='extra'&&r.extra>0)||(view==='review'&&r.needs_review));
 let index=0;const redraw=()=>{const body=el('staff-cash-summary-body');body.replaceChildren();for(const b of shown.slice(index,index+100)){
  const status=b.pending>0?'Pending '+fmt(b.pending):b.extra>0?'Extra '+fmt(b.extra):'Settled';
  const row=tr([b.collection_day,branchName(b.branch_id),employeeName(b.employee_id),fmt(b.cash_collection),fmt(b.upi_collection),fmt(b.collection),fmt(b.cash_deposited),fmt(b.upi_deposited),fmt(b.unsplit_deposit),fmt(b.deposited),status,b.unrecorded||'—']);
  const action=node('td');action.append(button('Details',()=>showDetail(b)));row.append(action);body.append(row);
 }
 const count=el('staff-cash-page-count');count.replaceChildren(node('span',shown.length?String(index+1)+'–'+Math.min(index+100,shown.length)+' of '+shown.length+' rows':'No matching rows.'));
 if(index>0)count.append(button('Previous',()=>{index-=100;redraw();}));if(index+100<shown.length)count.append(button('Next',()=>{index+=100;redraw();}));};
 redraw();el('staff-cash-summary-panel').hidden=false;
}
async function run(reopen=null){
 if(busy||!ctx)return;const g=++generation;hideDetail();result=null;el('staff-cash-summary-panel').hidden=true;el('staff-cash-metrics').replaceChildren();notice('Loading staff cash…');
 const q=new URLSearchParams(new FormData(filter));q.delete('view');
 try{const res=await api('staff-cash?'+q.toString());if(!alive(g))return;result=res;notice();render();
 if(reopen){const row=res.rows.find(b=>matches(b,reopen));if(row)showDetail(row);}
 }catch(e){if(alive(g)){if(e.status===401)loginView();else notice(e.message,true);}}
}
function showDetail(b){
 if(busy||!result)return;hideEditors();selected=b;el('staff-cash-detail-title').textContent=employeeName(b.employee_id)+' · '+branchName(b.branch_id)+' · '+b.collection_day;
 const body=el('staff-cash-bilty-body');body.replaceChildren();
 for(const r of result.collections.filter(r=>matches(r,b))){
  const row=tr([r.bilty_no,r.phase,fmt(r.booked_amount),fmt(r.amount_paise),r.mode??'Unrecorded',r.included?'Yes':r.status==='EXCLUDED'?'Excluded':'Review']);
  const action=node('td');if(r.status==='UNRECORDED')action.append(button('Record',()=>showReceipt(r)));else if(ctx.canCorrect){action.append(button('Correct receipt',()=>showCorrection('COLLECTION',r)));if(r.phase==='BOOKING')action.append(button('Correct PAID freight',()=>showPaidCorrection(r)));}
  if(r.correction_revision>0)action.append(node('span',' · Corrected '+r.correction_revision,'cash-corrected'));row.append(action);body.append(row);
 }
 const ds=el('staff-cash-deposit-body');ds.replaceChildren();for(const r of result.deposits.filter(r=>matches(r,b))){
 const row=tr([r.deposit_day,fmt(r.cash_paise),fmt(r.upi_paise),fmt(r.legacy_unsplit_paise),r.note,r.recorded_by]),action=node('td');if(ctx.canCorrect)action.append(button('Correct',()=>showCorrection('DEPOSIT',r)));if(r.correction_revision>0)action.append(node('span',' · Corrected '+r.correction_revision,'cash-corrected'));row.append(action);ds.append(row);
 }
 el('staff-cash-add-deposit').hidden=!ctx.canDeposit;
 el('staff-cash-detail').hidden=false;el('staff-cash-detail').scrollIntoView({block:'nearest'});
}
el('staff-cash-add-deposit').onclick=()=>{
 if(busy||!selected||!ctx.canDeposit)return;hideEditors();depositState={row:{...selected},clientId:crypto.randomUUID(),payload:null};
 el('staff-cash-deposit-target').textContent=employeeName(selected.employee_id)+' · collection date '+selected.collection_day;
 deposit.elements.depositDay.value=ctx.calendarDay;deposit.elements.depositDay.min=selected.collection_day;deposit.elements.depositDay.max=ctx.calendarDay;el('staff-cash-deposit-editor').hidden=false;
 el('staff-cash-deposit-editor').scrollIntoView({block:'nearest'});
};
function showReceipt(r){
 if(busy||!selected||r.status!=='UNRECORDED')return;hideEditors();receiptState={row:{...r},group:{...selected},payload:null};
 el('staff-cash-receipt-target').textContent='Bilty '+r.bilty_no+' · '+r.phase+' · '+employeeName(r.employee_id)+' · booking amount '+fmt(r.booked_amount);
 const options=r.phase==='BOOKING'?['CASH','UPI']:['CASH','UPI','N/A','SHOP CREDIT','NEELESH HOLD','STAFF HOLD','SHOP HOLD'];
 receipt.elements.mode.replaceChildren(new Option('Select actual payment mode',''));for(const mode of options)receipt.elements.mode.append(new Option(mode,mode));
 const delivery=r.phase==='DELIVERY';receipt.elements.actualAmount.disabled=!delivery;receipt.elements.actualAmount.required=delivery;el('staff-cash-actual-label').hidden=!delivery;
 el('staff-cash-receipt-editor').hidden=false;el('staff-cash-receipt-editor').scrollIntoView({block:'nearest'});
}
async function showCorrection(kind,r){
 if(busy||!ctx.canCorrect||!selected)return;
 hideEditors();const g=generation,eg=editorGeneration,group={...selected};const c={kind,...(kind==='COLLECTION'?{biltyNo:String(r.bilty_no),phase:r.phase}:{depositId:r.id})};
 try{
  const info=await api('staff-cash/corrections?'+new URLSearchParams(c));if(!alive(g)||editorGeneration!==eg||!selected||!matches(selected,group))return;
  const prev=info.current;correctionState={base:c,revision:prev.correction_revision,group,requestId:crypto.randomUUID(),payload:null};
  const col=kind==='COLLECTION';
  el('staff-cash-correction-target').textContent=(col?'Bilty '+r.bilty_no+' · '+r.phase:'Deposit '+r.id)+' · '+employeeName(group.employee_id)+' · '+group.collection_day+' · Current version '+prev.correction_revision;
  for(const [key,label,show] of [['mode','mode',col],['actualAmount','amount',col],['cash','cash',!col],['upi','upi',!col]]){
   el('staff-cash-correct-'+label+'-label').hidden=!show;correction.elements[key].disabled=!show;correction.elements[key].required=show;
  }
  if(col){const modes=r.phase==='BOOKING'?['CASH','UPI']:['CASH','UPI','N/A','SHOP CREDIT','NEELESH HOLD','STAFF HOLD','SHOP HOLD'];
   correction.elements.mode.replaceChildren(...modes.map(m=>new Option(m,m)));correction.elements.mode.value=prev.mode;
   correction.elements.actualAmount.value=(prev.amount_paise/100).toFixed(2);correction.elements.actualAmount.readOnly=r.phase==='BOOKING';
  }else{correction.elements.cash.value=(prev.cash_paise/100).toFixed(2);correction.elements.upi.value=(prev.upi_paise/100).toFixed(2);}
  const show=v=>col?v.mode+' '+fmt(v.amount_paise):'Cash '+fmt(v.cash_paise)+' / UPI '+fmt(v.upi_paise)+' / legacy '+fmt(v.legacy_unsplit_paise);
  const history=el('staff-cash-correction-history');history.replaceChildren();for(const h of info.history)history.append(tr([h.revision,show(h.before),show(h.after),h.reason,h.actor_id,h.created_at]));
  el('staff-cash-correction-editor').hidden=false;el('staff-cash-correction-editor').scrollIntoView({block:'nearest'});
 }catch(e){if(alive(g))notice(e.message,true);}
}
function paidPreview(){if(!paidState)return;const f=paidForm.elements,rate=Number(f.rate.value),other=Number(f.otherCharges.value),freight=f.rateMode.value==='NAG'?paidState.info.nag*rate:f.rateMode.value==='WEIGHT'?paidState.info.weightGrams*rate/1000:rate;el('staff-cash-paid-preview').textContent='Corrected total estimate: '+fmt(Math.round((freight+other)*100))+' · Server verifies exact paise.';}
async function showPaidCorrection(r){
 if(busy||!ctx.canCorrect||!selected||r.phase!=='BOOKING')return;
 hideEditors();const g=generation,eg=editorGeneration,group={...selected};
 try{const info=await api('staff-cash/paid-corrections?'+new URLSearchParams({biltyNo:String(r.bilty_no)}));if(!alive(g)||editorGeneration!==eg)return;
  paidState={info,group,requestId:crypto.randomUUID(),payload:null};const c=info.current;
  el('staff-cash-paid-target').textContent='Bilty '+info.biltyNo+' · NAG '+info.nag+' · Current '+fmt(c.amount_paise)+' · Booking revision '+info.bookingRevision;
  paidForm.elements.rateMode.value=c.rate_mode;paidForm.elements.rate.value=(c.rate_paise/100).toFixed(2);paidForm.elements.otherCharges.value=(c.other_paise/100).toFixed(2);paidForm.elements.mode.value=c.mode;
  const show=v=>v.rate_mode+' '+fmt(v.rate_paise)+' + '+fmt(v.other_paise)+' = '+fmt(v.amount_paise)+' ('+v.mode+')';
  el('staff-cash-paid-history').replaceChildren(...info.history.map(h=>tr([h.booking_revision_after,show(h.before),show(h.after),h.reason,h.actor_id])));
  paidForm.querySelector('button[type=submit]').disabled=info.blocked;if(info.blocked){notice('Booking is locked by invoice, manifest, operational edit, or unmatched receipt. Review separately.',true);}
  paidPreview();el('staff-cash-paid-editor').hidden=false;el('staff-cash-paid-editor').scrollIntoView({block:'nearest'});
 }catch(e){if(alive(g))notice(e.message,true);}
}
paidForm.oninput=paidPreview;
paidForm.onsubmit=e=>{e.preventDefault();const s=paidState;if(!s||busy||s.info.blocked)return;try{
 const f=paidForm.elements,payload={biltyNo:s.info.biltyNo,requestId:s.requestId,expectedBookingRevision:s.info.bookingRevision,expectedReceiptRevision:s.info.receiptRevision,rateMode:f.rateMode.value,rate:canonical(f.rate.value),otherCharges:canonical(f.otherCharges.value),mode:f.mode.value,reason:f.reason.value.trim(),confirm:true,unpostedConfirmed:f.unpostedConfirmed.checked};
 if(!confirm('Approve this PAID booking and receipt correction? Original values remain in audit history.'))return;
 submit(paidForm,s,'staff-cash/paid-corrections',payload,s.group);
 }catch(e){notice(e.message,true);}};
el('staff-cash-paid-close').onclick=()=>{if(!busy){hideEditors();run(selected);}};
const canonical=v=>{const n=Number(v);if(!Number.isFinite(n)||n<0)throw Error('Invalid amount.');return n.toFixed(2);};
async function submit(form,state,path,payload,reopen){
 if(busy||!state)return;const g=generation;
 if(state.payload&&JSON.stringify(state.payload)!==JSON.stringify(payload)){notice('Previous attempt is unresolved. Retry exactly the same details before changing the amount.',true);return;}
 state.payload=payload;const btn=form.querySelector('button[type=submit]');busy=true;btn.disabled=true;
 try{await api(path,payload);if(!alive(g))return;notice('Saved.');hideEditors();busy=false;await run(reopen);}
 catch(e){if(alive(g)){if(e.status===401)loginView();else{notice(e.message,true);if(e.status===400||e.status===403||e.status===404)state.payload=null;}}}
 finally{btn.disabled=false;busy=false;}
}
deposit.onsubmit=e=>{e.preventDefault();if(!depositState||busy)return;try{const r=depositState.row,d=Object.fromEntries(new FormData(deposit));const payload={clientId:depositState.clientId,branchId:r.branch_id,employeeId:r.employee_id,collectionDay:r.collection_day,depositDay:d.depositDay,cash:canonical(d.cash),upi:canonical(d.upi),note:d.note.trim()};if(Number(payload.cash)+Number(payload.upi)<=0)throw Error('Enter a positive Cash or UPI deposit.');if(!confirm('Record this deposit for '+employeeName(r.employee_id)+'?'))return;submit(deposit,depositState,'staff-cash/deposits',payload,r);}catch(e){notice(e.message,true);}};
receipt.onsubmit=e=>{e.preventDefault();if(!receiptState||busy)return;try{const s=receiptState,r=s.row,payload={biltyNo:String(r.bilty_no),phase:r.phase,mode:receipt.elements.mode.value};if(r.phase==='DELIVERY')payload.actualAmount=canonical(receipt.elements.actualAmount.value);if(!confirm('Confirm actual collection for bilty '+r.bilty_no+'?'))return;submit(receipt,s,'staff-cash/collections',payload,s.group);}catch(e){notice(e.message,true);}};
correction.onsubmit=e=>{e.preventDefault();const s=correctionState;if(!s||busy)return;try{
 const data=Object.fromEntries(new FormData(correction));const payload={...s.base,requestId:s.requestId,expectedRevision:s.revision,reason:data.reason.trim()};
 if(s.base.kind==='COLLECTION'){payload.mode=data.mode;payload.actualAmount=canonical(data.actualAmount);}else{payload.cash=canonical(data.cash);payload.upi=canonical(data.upi);}
 if(!confirm('Approve this correction? The original entry will remain in the history.'))return;submit(correction,s,'staff-cash/corrections',payload,s.group);
 }catch(e){notice(e.message,true);}};
el('staff-cash-close-correction').onclick=()=>{if(!busy){hideEditors();run(selected);}};
filter.onsubmit=e=>{e.preventDefault();run();};filter.elements.branch.onchange=()=>{if(!busy){employeeOptions();run();}};filter.elements.view.onchange=()=>{if(!busy){hideDetail();render();}};
for(const key of ['employee','from','to'])filter.elements[key].onchange=()=>{if(!busy){hideDetail();el('staff-cash-summary-panel').hidden=true;el('staff-cash-metrics').replaceChildren();}};
el('staff-cash-close-detail').onclick=()=>{if(!busy)hideDetail();};
el('staff-cash-cancel-deposit').onclick=()=>{if(!busy){if(depositState?.payload&&!confirm('An attempt may have saved. Refresh the report before making another deposit. Close?'))return;hideEditors();run(selected);}};
el('staff-cash-cancel-receipt').onclick=()=>{if(!busy){hideEditors();run(selected);}};
window.TimexStaffCash={open,clear};
})();
