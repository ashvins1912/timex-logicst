(()=>{
const el=id=>document.getElementById(id),form=el('reports-form');
const node=(tag,value,cls)=>{const n=document.createElement(tag);if(value!==undefined)n.textContent=value;if(cls)n.className=cls;return n;};
let ticket=0,generation=0,defaultDates={},currentType='';
const alive=g=>profile&&current==='Reports'&&viewVersion===ticket&&generation===g;
const fmt=(value,type)=>value==null?'—':type==='money'?new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'}).format(value/100):type==='kg'?(value/1000).toLocaleString('en-IN',{maximumFractionDigits:3}):type==='number'?Number(value).toLocaleString('en-IN'):String(value);
function notice(text='',bad=false){const e=el('reports-notice');e.textContent=text;e.hidden=!text;e.classList.toggle('error-message',bad);}
function clearResults(){for(const id of ['reports-summary','reports-chart','reports-head','reports-body'])el(id).replaceChildren();el('reports-result').hidden=true;el('reports-chart-panel').hidden=true;el('reports-csv').removeAttribute('href');el('reports-pdf').removeAttribute('href');}
function clear(){generation++;defaultDates={};currentType='';clearResults();notice();form.elements.type.replaceChildren();form.elements.branch.replaceChildren();form.reset();}
async function open(v){clear();ticket=v;const g=generation;try{const r=await api('reports/context');if(!alive(g))return;for(const t of r.types)form.elements.type.append(new Option(t.label,t.id));if(profile.role==='owner')form.elements.branch.append(new Option('All branches',''));for(const b of r.branches)form.elements.branch.append(new Option(b.code+' · '+b.name,b.id));defaultDates=r.defaultDates||{};currentType=form.elements.type.value;const range=defaultDates[currentType]||{from:r.today.slice(0,7)+'-01',to:r.today};form.elements.from.value=range.from;form.elements.to.value=range.to;await run();}catch(e){if(alive(g))notice(e.message,true);}}
function metrics(d){
 const out=el('reports-summary');const numeric=d.columns.filter(c=>['number','kg','money'].includes(c.type)&&!(d.type==='salary'&&c.key==='advance')).slice(0,5);
 for(const c of numeric){const card=node('div',undefined,'panel');card.append(node('p',c.label,'muted'),node('h2',fmt(d.rows.reduce((total,r)=>total+(r[c.key]||0),0),c.type)));out.append(card);}
}
function chart(d){
 const col=d.columns.find(x=>x.key===d.chartValue);if(!col||!d.rows.length)return;
 const groups=new Map();for(const r of d.rows){const k=String(r[d.chartLabel]??'Unknown');groups.set(k,(groups.get(k)||0)+(r[d.chartValue]||0));}
 let data=[...groups],limited=data.length>12;if(d.chartLabel==='day'||d.chartLabel==='month')data=data.sort((a,b)=>a[0].localeCompare(b[0])).slice(-12);else data=data.sort((a,b)=>Math.abs(b[1])-Math.abs(a[1])).slice(0,12);
 const max=Math.max(1,...data.map(x=>Math.abs(x[1])));el('reports-chart-title').textContent=col.label+(limited?' · '+(['day','month'].includes(d.chartLabel)?'Latest 12':'Top 12'):'');
 for(const [label,value] of data){const line=node('div',undefined,'report-chart-line');const p=node('progress');p.max=max;p.value=Math.abs(value);p.setAttribute('aria-label',label+' '+fmt(value,col.type));line.append(node('span',label,'report-chart-label'),p,node('strong',fmt(value,col.type)));el('reports-chart').append(line);}
 el('reports-chart-panel').hidden=false;
}
function render(d,query){
 metrics(d);chart(d);el('reports-title').textContent=d.title;el('reports-note').textContent=d.branch+' · '+d.from+' to '+d.to+' · '+d.note;
 const head=node('tr');for(const c of d.columns)head.append(node('th',c.label));el('reports-head').append(head);
 // Paginate display locally, exports use the full server result (up to 10,000 rows).
 let page=0;const size=100;
 const update=()=>{el('reports-body').replaceChildren();for(const r of d.rows.slice(page*size,(page+1)*size)){const row=node('tr');for(const c of d.columns)row.append(node('td',fmt(r[c.key],c.type)));el('reports-body').append(row);}const count=el('reports-count');count.replaceChildren(node('span',d.rows.length?((page*size+1)+'–'+Math.min((page+1)*size,d.rows.length)+' of '+d.rows.length+' rows'):'No matching rows.'));if(d.rows.length>size){for(const [label,offset] of [['Previous',-1],['Next',1]]){const b=node('button',label,'secondary small-button');b.type='button';b.disabled=offset<0?page===0:(page+1)*size>=d.rows.length;b.onclick=()=>{page+=offset;update();};count.append(b);}}};update();
 el('reports-csv').href='/api/reports/csv?'+query;el('reports-pdf').hidden=d.rows.length>500;if(d.rows.length<=500)el('reports-pdf').href='/api/reports/pdf?'+query;el('reports-result').hidden=false;
}
async function run(){
 const g=++generation;clearResults();notice('Loading report…');
 const q=new URLSearchParams(new FormData(form)).toString();
 try{const d=await api('reports?'+q);if(!alive(g))return;notice();render(d,q);}catch(e){if(alive(g))notice(e.message,true);}
}
form.onsubmit=e=>{e.preventDefault();run();};form.elements.type.onchange=()=>{generation++;notice();const prev=defaultDates[currentType],next=defaultDates[form.elements.type.value];if(prev&&next&&form.elements.from.value===prev.from&&form.elements.to.value===prev.to){form.elements.from.value=next.from;form.elements.to.value=next.to;}currentType=form.elements.type.value;if(form.elements.type.value==='salary'&&profile.role==='owner')form.elements.branch.value='';clearResults();};for(const k of ['branch','from','to'])form.elements[k].onchange=()=>{generation++;clearResults();notice();};
window.TimexReports={open,clear};
})();
