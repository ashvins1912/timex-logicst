import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readJsonBody } from '../apps/api/src/services/request-json.js';
const headers = {'content-type':'application/json; charset=utf-8'};
const payload = {employeeId:'TEST',password:'test password'};
const raw = JSON.stringify(payload);
function request(body) { return {headers, body, readableEnded:false, async *[Symbol.asyncIterator]() { throw Error('must not consume an already parsed body'); }}; }
test('Vercel parsed body works even before readableEnded', async()=>{
  for(const body of [payload,raw,Buffer.from(raw),new Uint8Array(Buffer.from(raw))]) assert.deepEqual(await readJsonBody(request(body)),payload);
});
test('Node request streams of strings and buffers are both supported', async()=>{
  for(const parts of [[raw.slice(0,5),raw.slice(5)],[Buffer.from(raw.slice(0,5)),Buffer.from(raw.slice(5))]]) {
    const req=Readable.from(parts);req.headers=headers;assert.deepEqual(await readJsonBody(req),payload);
  }
});
test('reject invalid, non-object, unsupported and oversized JSON without 500', async()=>{
  for(const data of ['not json','[]','null','2',null,[],true]) await assert.rejects(readJsonBody(request(data)),{status:400});
  await assert.rejects(readJsonBody(request(raw),5),{status:413});
  await assert.rejects(readJsonBody(request(payload),5),{status:413});
  await assert.rejects(readJsonBody({...request(payload),headers:{'content-type':'text/plain'}}),{status:415});
  await assert.rejects(readJsonBody({...request(payload),headers:{...headers,'content-length':'8193'}}),{status:413});
  const req=Readable.from([Buffer.alloc(10)]);req.headers=headers;await assert.rejects(readJsonBody(req,5),{status:413});
});
