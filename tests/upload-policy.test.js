import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeUpload,sendAttachment,MAX_UPLOAD_BYTES,MAX_UPLOAD_JSON,DOWNLOAD_CHUNK_BYTES} from '../apps/api/src/services/upload-policy.js';
test('maximum upload leaves Vercel envelope room; oversized and malformed Base64 rejected',()=>{
 const bytes=Buffer.alloc(MAX_UPLOAD_BYTES,5),raw=bytes.toString('base64');
 assert.equal(decodeUpload(raw).length,MAX_UPLOAD_BYTES);
 assert.ok(Buffer.byteLength(JSON.stringify({name:'a.pdf',base64:raw}))<MAX_UPLOAD_JSON);
 for(const bad of [Buffer.alloc(MAX_UPLOAD_BYTES+1).toString('base64'),'bad!','',raw+'='])assert.throws(()=>decodeUpload(bad),{status:400});
});
test('existing large documents can be reconstructed in bounded authenticated version-checked chunks',()=>{
 const bytes=Buffer.alloc(5*1024*1024,42);
 const request=(headers)=>{const out={};sendAttachment({headers},{writeHead(status,h){out.status=status;out.headers=h;},end(data){out.data=data;}},bytes,'document.pdf');return out;};
 assert.throws(()=>request({}),{status:413});
 const parts=[];let etag;
 for(let start=0;start<bytes.length;start+=DOWNLOAD_CHUNK_BYTES){
  const response=request({range:'bytes='+start+'-'+(start+DOWNLOAD_CHUNK_BYTES-1),...(etag?{'if-match':etag}:{})});
  assert.equal(response.status,206);etag=response.headers.ETag;assert.ok(response.data.length<=DOWNLOAD_CHUNK_BYTES);parts.push(response.data);
 }
 assert.deepEqual(Buffer.concat(parts),bytes);
 assert.equal(request({range:'bytes=0-9999999'}).status,416);
 assert.equal(request({range:'bytes=0-10','if-match':'"changed"'}).status,412);
 assert.equal(request({range:'bytes=0-10,20-30'}).status,416);
});
