import test from 'node:test';
import assert from 'node:assert/strict';
import {documentScanConfig,verifyDocumentScan} from '../apps/api/src/services/document-scan.js';
test('document scanning is explicitly opt-in and fails closed with digest binding',async()=>{
 const data={mime:'application/pdf',base64:Buffer.from('%PDF-1.7 test').toString('base64')};
 const config=documentScanConfig({TIMEX_REQUIRE_DOCUMENT_SCAN:'true',TIMEX_DOCUMENT_SCAN_URL:'https://scanner.example.invalid/scan',TIMEX_DOCUMENT_SCAN_TOKEN:'fixture'});
 await verifyDocumentScan(data,false,{config:{enabled:false},fetcher:()=>{throw Error('must not send');}});
 assert.equal(documentScanConfig({TIMEX_REQUIRE_DOCUMENT_SCAN:'true',TIMEX_DOCUMENT_SCAN_URL:'http://example.invalid'}).url,undefined);
 await assert.rejects(verifyDocumentScan(data,false,{config:{enabled:true}}),{status:503});
 let called=0;
 const scan=clean=>async(u,o)=>{called++;assert.equal(o.redirect,'error');assert.equal(o.headers.Authorization,'Bearer fixture');return Response.json({clean,sha256:o.headers['X-Content-SHA256']});};
 await verifyDocumentScan(data,false,{config,fetcher:scan(true)});
 await assert.rejects(verifyDocumentScan(data,false,{config,fetcher:scan(false)}),{status:422});
 await assert.rejects(verifyDocumentScan(data,false,{config,fetcher:async()=>Response.json({clean:true,sha256:'wrong'})}),{status:503});
 await assert.rejects(verifyDocumentScan(data,false,{config,fetcher:async()=>{throw Error('network');}}),{status:503});
 assert.equal(called,2);
});
