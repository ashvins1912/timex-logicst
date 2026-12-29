// Vercel can supply a parsed object, a string or a Buffer before the native
// request stream is marked ended. On a plain Node server read the stream.
const fail = (status, message) => Object.assign(new Error(message), { status });
export async function readJsonBody(req, limit = 8192) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''))
    throw fail(415, 'Expected JSON.');
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw fail(413, 'Request too large.');
  let data;
  try { data = req.body; }
  catch { throw fail(400, 'Invalid request.'); }
  if (data === undefined) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array)) throw fail(400, 'Invalid request.');
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > limit) throw fail(413, 'Request too large.');
      chunks.push(bytes);
    }
    data = Buffer.concat(chunks);
  }
  if (typeof data === 'string' || data instanceof Uint8Array) {
    const bytes = Buffer.from(data);
    if (bytes.length > limit) throw fail(413, 'Request too large.');
    try { data = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes)); }
    catch { throw fail(400, 'Invalid request.'); }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail(400, 'Invalid request.');
  let encoded;
  try { encoded = JSON.stringify(data); }
  catch { throw fail(400, 'Invalid request.'); }
  if (typeof encoded !== 'string') throw fail(400, 'Invalid request.');
  if (Buffer.byteLength(encoded) > limit) throw fail(413, 'Request too large.');
  validateObject(data, 0);
  return data;
}

function validateObject(value, depth) {
  if (depth > 32) throw fail(400, 'Request nesting limit exceeded.');
  if (typeof value === 'number' && !Number.isFinite(value)) throw fail(400, 'Invalid number.');
  if (typeof value === 'string' && value.includes('\0')) throw fail(400, 'Invalid text.');
  if (!value || typeof value !== 'object') return;
  for (const key of Object.keys(value)) {
    if (['__proto__','constructor','prototype'].includes(key) || key.includes('\0'))
      throw fail(400, 'Invalid field name.');
    validateObject(value[key], depth + 1);
  }
}
