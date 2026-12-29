import {publicOrigin} from '../../../../packages/db/src/cloud/environment.js';
import {createHmac} from 'node:crypto';
import {settings} from '../../../../packages/db/src/cloud/settings.js';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const script=fileURLToPath(new URL('../../../../packages/pdf/print_pdf.py',import.meta.url));
let running=0;
export async function renderPdf(kind,format,data){
 if(process.env.VERCEL==='1'){
   const key=process.env.TIMEX_PDF_SECRET;
   if(settings().pdf==='disabled'||!key||key.length<32)throw Object.assign(Error('PDF service is disabled.'),{status:503});
   const stamp=String(Math.floor(Date.now()/1000)),body=JSON.stringify({kind,format,data});
   const signature=createHmac('sha256',key).update(stamp+'.'+body).digest('hex');
   const response=await fetch(new URL('/api/render',publicOrigin()),{
     method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),body,
     headers:{'Content-Type':'application/json','X-TimeX-Signature':signature,'X-TimeX-Timestamp':stamp}
   });
   if(!response.ok)throw Object.assign(Error('PDF rendering failed.'),{status:response.status===422?422:503});
   const bytes=Buffer.from(await response.arrayBuffer());
   if(bytes.subarray(0,5).toString()!=='%PDF-')throw Error('Invalid PDF');
   return bytes;
 }
 if(running>=4)throw Object.assign(Error('Print service busy. Try again.'),{status:503});
 running++;
 try{return await new Promise((resolve,reject)=>{
   const child=spawn(process.env.TIMEX_PYTHON||'python3',[script],{stdio:['pipe','pipe','pipe']});
   let chunks=[],length=0,stderr='',settled=false;
   const fail=(message,status=503)=>{if(settled)return;settled=true;clearTimeout(timer);child.kill();reject(Object.assign(Error(message),{status}));};
   const timer=setTimeout(()=>fail('PDF generation timed out.'),15000);
   child.on('error',()=>fail('PDF generator unavailable. Install the configured Python print dependencies.'));
   child.stdin.on('error',()=>{});child.stdout.on('data',chunk=>{length+=chunk.length;if(length>16*1024*1024){fail('PDF is too large.');return;}chunks.push(chunk);});
   child.stderr.on('data',chunk=>{if(stderr.length<1000)stderr+=chunk.toString();});
   child.on('close',code=>{if(settled)return;if(code!==0){fail(stderr.startsWith('PRINT_VALIDATION: ')?stderr.slice(18,500):'PDF unavailable. Check Python print dependencies and supported fonts.',code===2?422:503);return;}const bytes=Buffer.concat(chunks);if(bytes.subarray(0,5).toString()!=='%PDF-'){fail('Invalid PDF output.');return;}settled=true;clearTimeout(timer);resolve(bytes);});
   child.stdin.end(JSON.stringify({kind,format,data}));
 });}finally{running--;}
}
