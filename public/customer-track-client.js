(()=>{const form=document.getElementById('customer-track-form'),message=document.getElementById('customer-track-message'),result=document.getElementById('customer-track-result'),button=form.querySelector('button');
 form.addEventListener('submit',async e=>{
  e.preventDefault();button.disabled=true;result.hidden=true;result.replaceChildren();message.textContent='';
  const data={bilty:form.elements.bilty.value.trim(),code:form.elements.code.value.trim()};
  try{
   const response=await fetch('/api/customer-track',{method:'POST',credentials:'omit',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
   const payload=await response.json();if(!response.ok)throw Error(payload.error||'Tracking unavailable.');
   const line=(tag,value)=>{const el=document.createElement(tag);el.textContent=value;result.append(el);};
   line('h2',payload.status);
   line('p','Bilty: '+payload.bilty);line('p','Destination: '+payload.destination);
   if(payload.updatedAt)line('p','Updated: '+new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}).format(new Date(payload.updatedAt))+' IST');
   result.hidden=false;form.elements.code.value='';
  }catch(e){message.textContent=e.message||'Unable to check shipment.';}finally{button.disabled=false;}
 });
})()
