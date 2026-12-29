// One policy for runtime, deployment and operator tools. Do not log URLs.
export function databaseUrl(raw, env = process.env) {
  let url;
  try { url = new URL(raw); } catch { throw Error('Invalid PostgreSQL configuration'); }
  const invalid = () => { throw Error('PostgreSQL requires a trusted host and verified TLS'); };
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.hash) invalid();
  const local = !env.VERCEL && env.NODE_ENV !== 'production' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const seen = new Set();
  for (const [key, value] of url.searchParams) {
    if (seen.has(key) || !['sslmode','application_name','channel_binding','connect_timeout'].includes(key)) invalid();
    seen.add(key);
    if (key === 'sslmode' && !['require','verify-full','verify-ca'].includes(value)
        && !(local && value === 'disable')) invalid();
  }
  if (!local || (seen.has('sslmode') && url.searchParams.get('sslmode') !== 'disable')) {
    if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') invalid();
    url.searchParams.set('sslmode', 'verify-full');
  }
  return url.href;
}
