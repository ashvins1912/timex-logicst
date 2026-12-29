export function formatReportValue(v,type){if(v==null)return '';if(type==='money')return (v/100).toFixed(2);if(type==='kg')return (v/1000).toFixed(3);return String(v);}
export function reportCsv(d){
 const quote=(v,type)=>{let x=formatReportValue(v,type);if(type==='text'&&(/^[\s\uFEFF]*[=+\-@]/.test(x)||/^[\t\r\n]/.test(x)))x="'"+x;return '"'+x.replaceAll('"','""')+'"';};
 return '\uFEFF'+[d.columns.map(c=>quote(c.label,'text')).join(','),...d.rows.map(r=>d.columns.map(c=>quote(r[c.key],c.type)).join(','))].join('\r\n')+'\r\n';
}
