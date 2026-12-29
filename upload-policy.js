// Decimal byte cap leaves room for Base64 and UTF-8 JSON in the Vercel 4.5 MB envelope.
import {createHash} from 'node:crypto';
export const MAX_UPLOAD_BYTES=3_000_000;
export const MAX_UPLOAD_BASE64=4*Math.ceil(MAX_UPLOAD_BYTES/3);
export const MAX_UPLOAD_JSON=4_100_000;
export const DOWNLOAD_CHUNK_BYTES=2_500_000;
const error=(status,message)=>Object.assign(Error(message),{status});
export function decodeUpload(raw){
 if(typeof raw!=='string'||!raw.length||raw.length>MAX_UPLOAD_BASE64||! /^[A-Za-z0-9+/]+={0,2}$/.test(raw))throw error(400,'Select a valid document up to 3 MB after image compression.');
 const bytes=Buffer.from(raw,'base64');
 if(!bytes.length||bytes.length>MAX_UPLOAD_BYTES||bytes.toString('base64')!==raw)throw error(400,'Invalid document or document exceeds 3 MB.');
 return bytes;
}
// Authorization and record lookup must happen before calling this helper.
// Existing large records remain downloadable via bounded, version-checked ranges.
export function sendAttachment(req,res,input,filename){
 const bytes=Buffer.from(input),total=bytes.length,etag='"'+createHash('sha256').update(bytes).digest('hex')+'"';
 const base={'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+filename+'"','Cache-Control':'no-store','Accept-Ranges':'bytes','ETag':etag};
 if(req.headers['if-match']&&req.headers['if-match']!==etag){res.writeHead(412,{'Cache-Control':'no-store'});return res.end();}
 const range=req.headers.range;
 if(range===undefined){
  if(total>MAX_UPLOAD_BYTES)throw error(413,'Use the application Download button for this larger existing document.');
  res.writeHead(200,{...base,'Content-Length':total});return res.end(bytes);
 }
 const match=typeof range==='string'&&/^bytes=(\d+)-(\d+)$/.exec(range);
 const start=match?Number(match[1]):-1,end=match?Math.min(Number(match[2]),total-1):-1;
 if(!match||!Number.isSafeInteger(start)||!Number.isSafeInteger(Number(match[2]))||start<0||start>=total||end<start||end-start+1>DOWNLOAD_CHUNK_BYTES){
  res.writeHead(416,{'Cache-Control':'no-store','Content-Range':'bytes */'+total});return res.end();
 }
 const part=bytes.subarray(start,end+1);
 res.writeHead(206,{...base,'Content-Range':'bytes '+start+'-'+end+'/'+total,'Content-Length':part.length});return res.end(part);
}
