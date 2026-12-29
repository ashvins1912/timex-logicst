(()=>{
const el=id=>document.getElementById(id),search=el('tracking-search'),resolve=el('tracking-resolve'),deliver=el('tracking-deliver');
let version=0,active=null,next=null,nextWb=null,request=0,busy=false;
const valid=(v=version)=>profile&&current==='Tracking'&&viewVersion===v;
const node=(tag,text,cls)=>{const n=document.createElement(tag);n.textContent=text??'—';if(cls)n.className=cls;return n;};
const ist=t=>{if(!t)return '—';const d=new Date(t);return Number.isNaN(d.getTime())?String(t):d.toLocaleString('en-IN',{timeZone:'Asia/Kolkata'});};
function msg(text='',error=false){const m=el('tracking-message');m.hidden=!text;m.textContent=text;m.classList.toggle('error-message',error);}
function clear(){active=null;next=null;nextWb=null;request++;search.reset();resolve.reset();deliver.reset();el('tracking-detail').hidden=true;el('tracking-list').replaceChildren();el('tracking-summary').replaceChildren();el('tracking-events').replaceChildren();el('tracking-pod').removeAttribute('href');el('tracking-exception').textContent='';el('tracking-delivery-record').textContent='';msg();}
function open(v){clear();version=v;el('tracking-mode').value='pending';load();}
function failure(e,v){if(valid(v)){if(e.status===401)loginView();else msg(e.message,true);}}
function tr(values){const r=node('tr','');for(const x of values)r.append(node('td',x));return r;}
async function load(more=false){const v=version,ticket=++request,mode=el('tracking-mode').value;el('tracking-more').disabled=true;
 try{const q=more?(next?'&before='+next:nextWb?'&wbOffset='+nextWb:''):'';
 const result=await api('tracking?mode='+mode+q);if(!valid(v)||ticket!==request)return;
 if(!more)el('tracking-list').replaceChildren();
 for(const s of result.shipments){const row=tr([s.bilty_no,s.booking_branch,s.destination,s.nag,s.effective_received===null?'—':s.effective_received+' / '+s.effective_damaged,s.status]);const b=node('button','View','secondary small-button');b.type='button';b.onclick=()=>lookup(s.bilty_no);const td=node('td','');td.append(b);row.append(td);el('tracking-list').append(row);}
 next=result.next;nextWb=result.nextWb??null;el('tracking-more').hidden=!(next||nextWb);el('tracking-empty').hidden=el('tracking-list').children.length>0;
 }catch(e){failure(e,v);}finally{if(valid(v)&&ticket===request)el('tracking-more').disabled=false;}
}
let detailTicket=0;
async function lookup(no){if(busy)return;const v=version,ticket=++detailTicket;try{const data=await api('tracking/'+encodeURIComponent(no));if(valid(v)&&ticket===detailTicket){msg();show(data);}}catch(e){failure(e,v);}}
function show(data){const s=data.shipment;active=s;resolve.reset();deliver.reset();el('tracking-detail').hidden=false;el('tracking-title').textContent='Bilty '+s.bilty_no+' · '+s.status;
 const pairs=[['Booking date',s.booked_on],['Booking branch',s.booking_branch],['Destination',s.destination],['Consignor',s.consignor],['Consignee',s.consignee],['Goods',s.goods],['Booked NAG',s.nag],['Received / damaged',s.effective_received===null?'—':s.effective_received+' / '+s.effective_damaged],['Manifest',s.manifest_no?'M-'+String(s.manifest_no).padStart(6,'0'):'—'],['Destination branch',s.destination_name]];
 el('tracking-summary').replaceChildren();for(const [k,v] of pairs){const d=node('div','');d.append(node('strong',k),node('p',v));el('tracking-summary').append(d);}
 const ex=el('tracking-exception');ex.hidden=!s.discrepancy;ex.textContent=s.discrepancy?'Original shortage: '+(s.nag-s.received_nag)+' NAG · damaged: '+s.damaged_nag+' NAG · '+s.receipt_note+(s.resolved_at?' | Resolved by '+s.resolved_by+' at '+ist(s.resolved_at)+': '+s.resolution_note:' | Awaiting Manager/Owner review'):'';
 resolve.hidden=!s.canResolve;if(s.canResolve){resolve.elements.receivedNag.value=s.received_nag;resolve.elements.receivedNag.max=s.nag;resolve.elements.damageNag.value=s.damaged_nag;resolve.elements.damageNag.max=s.nag;}
 deliver.hidden=!s.canDeliver;if(s.canDeliver){deliver.elements.deliveredNag.value=s.effective_received;deliver.elements.deliveredNag.max=s.effective_received;}
 const collect=s.canDeliver&&s.payment_mode==='TO-PAY';el('delivery-collection-fields').hidden=!collect;
 for(const key of ['actualReceived','paymentStatus']){deliver.elements[key].disabled=!collect;deliver.elements[key].required=!!collect;}
 deliver.elements.bookingAmount.value=collect?(s.booking_amount_paise/100).toFixed(2):'';

 el('tracking-delivery-record').textContent=s.delivered_at?'Delivered '+s.delivered_nag+' NAG to '+s.receiver+' · '+ist(s.delivered_at)+' · Employee '+s.delivery_actor+(s.delivery_note?' · '+s.delivery_note:'')+(s.delivery_payment_status?' · '+s.delivery_payment_status+' ₹'+(s.actual_received_paise/100).toFixed(2):''):'';
 el('tracking-pod').hidden=!s.pod_type;if(s.pod_type){el('tracking-pod').href='/api/tracking/'+encodeURIComponent(s.bilty_no)+'/pod';wirePrivateDownload(el('tracking-pod'));}else el('tracking-pod').removeAttribute('href');
 el('tracking-events').replaceChildren();for(const e of data.events)el('tracking-events').append(tr([ist(e.occurred_at),e.event,e.branch_name,e.actor_id,e.manifest_no?'M-'+String(e.manifest_no).padStart(6,'0'):'—']));
 el('tracking-detail').scrollIntoView({block:'nearest'});
}
async function update(form,action,makeData){if(!active||busy)return;const v=version,no=active.bilty_no;const button=form.querySelector('button[type=submit]');busy=true;button.disabled=true;try{const data=await makeData();if(!valid(v))return;const result=await api('tracking/'+encodeURIComponent(no)+'/'+action,data);if(valid(v)){msg(action==='deliver'?'Delivery and POD saved.':'Exception resolution saved.');show(result);await load();}}catch(e){failure(e,v);}finally{busy=false;button.disabled=false;}}
resolve.onsubmit=e=>{e.preventDefault();if(!confirm('Confirm actual final counts and resolve this exception?'))return;update(resolve,'resolve',()=>({receivedNag:Number(resolve.elements.receivedNag.value),damageNag:Number(resolve.elements.damageNag.value),note:resolve.elements.note.value}));};
deliver.onsubmit=e=>{e.preventDefault();if(!confirm('Confirm final delivery and save POD?'))return;update(deliver,'deliver',async()=>{const selected=deliver.elements.pod.files[0],receiver=deliver.elements.receiver.value,note=deliver.elements.note.value,deliveredNag=Number(deliver.elements.deliveredNag.value);const file=await prepareImageUpload(selected);const url=await new Promise((ok,bad)=>{const reader=new FileReader();reader.onload=()=>ok(reader.result);reader.onerror=()=>bad(Error('Could not read POD.'));reader.readAsDataURL(file);});const data={receiver,note,deliveredNag,podType:file.type,podBase64:url.split(',')[1]};if(active.payment_mode==='TO-PAY'){data.paymentStatus=deliver.elements.paymentStatus.value;data.actualReceived=deliver.elements.actualReceived.value;if(!data.paymentStatus||data.actualReceived==='')throw Error('Enter actual amount and payment mode.');}return data;});};
search.onsubmit=e=>{e.preventDefault();lookup(search.elements.biltyNo.value.trim());};
el('tracking-mode').onchange=()=>load();el('tracking-refresh').onclick=()=>load();el('tracking-more').onclick=()=>load(true);el('tracking-close').onclick=()=>{if(busy)return;detailTicket++;active=null;el('tracking-detail').hidden=true;deliver.reset();resolve.reset();};
window.TimexTracking={open,clear};
})();
