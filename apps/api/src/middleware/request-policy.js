import { isIP } from 'node:net';

export function clientAddress(req, vercel, trustLoopback) {
  const peer = req.socket?.remoteAddress || 'unknown';
  const real = req.headers['x-real-ip'];
  const proxy = vercel || (trustLoopback && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer));
  return proxy && typeof real === 'string' && isIP(real) ? real : peer;
}

function reject(status, message) { throw Object.assign(Error(message), {status}); }

export function checkRequest(req, path, origin, ip, rate) {
  if (!['GET','POST','HEAD'].includes(req.method)) reject(405, 'Method not allowed.');
  if (req.url.length > 8192) reject(414, 'Request URL too long.');
  if (req.method === 'POST') {
    const headers = req.headers;
    if (['cross-site','same-site'].includes(headers['sec-fetch-site']) ||
        (origin && headers.origin !== undefined && headers.origin !== origin))
      reject(403, 'Cross-site requests blocked.');
    if (headers['content-encoding'] && headers['content-encoding'] !== 'identity')
      reject(415, 'Unsupported content encoding.');
  }
  if (path.startsWith('/api/')) {
    if (req.method === 'HEAD') reject(405, 'Method not allowed.');
    rate((req.method === 'POST' ? 'write-ip:' : 'read-ip:') + ip,
      req.method === 'POST' ? 180 : 600, 60);
  }
}
