// Optional private, explicitly approved document scanner. Disabled by default.
// Configured but invalid/unreachable providers fail closed; never send credentials or logs.
import {createHash} from 'node:crypto';
import {decodeUpload} from './upload-policy.js';
const fail=(status,message)=>Object.assign(Error(message),{status});
export function documentScanConfig(env=process.env){
 const enabled=env.TIMEX_REQUIRE_DOCUMENT_SCAN==='true';
 if(!enabled)return {enabled:false};
 try{
  const url=new URL(env.TIMEX_DOCUMENT_SCAN_URL);
  if(url.protocol!=='https:'||url.username||url.password||url.hash||url.search||!env.TIMEX_DOCUMENT_SCAN_TOKEN||/[\r\n]/.test(env.TIMEX_DOCUMENT_SCAN_TOKEN))throw Error();
  return {enabled:true,url:url.href,token:env.TIMEX_DOCUMENT_SCAN_TOKEN};
 }catch{return {enabled:true};}
}
export async function verifyDocumentScan(data,pod=false,{config=documentScanConfig(),fetcher=fetch}={}){
 if(!config.enabled)return;
 const mime=pod?data.podType:data.mime,raw=pod?data.podBase64:data.base64;
 if(!raw&&pod)return; // Deliveries without an attachment remain governed by the business route.
 if(!config.url||!config.token)throw fail(503,'Document scanning is required but not configured.');
 const bytes=decodeUpload(raw);
 if(!['application/pdf','image/jpeg','image/png'].includes(mime))throw fail(400,'Invalid document type.');
 const sha256=createHash('sha256').update(bytes).digest('hex');
 let result;
 try{
  const response=await fetcher(config.url,{method:'POST',headers:{Authorization:'Bearer '+config.token,'Content-Type':mime,'X-Content-SHA256':sha256},body:bytes,signal:AbortSignal.timeout(8000),redirect:'error'});
  if(!response.ok)throw Error();
  result=await response.json();
 }catch{throw fail(503,'Document scanning unavailable. Try again later.');}
 if(result?.sha256!==sha256||typeof result.clean!=='boolean')throw fail(503,'Document scanning could not verify this file.');
 if(!result.clean)throw fail(422,'Document did not pass security scanning.');
}
