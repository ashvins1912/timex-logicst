// Both dialects implement atomic UPSERT RETURNING. Saturate at limit + 1.
const statement = `
  INSERT INTO rate_limits(key,count,expires) VALUES(?,1,?)
  ON CONFLICT(key) DO UPDATE SET
    count=CASE WHEN rate_limits.expires<=? THEN 1
               WHEN rate_limits.count>=? THEN ? ELSE rate_limits.count+1 END,
    expires=CASE WHEN rate_limits.expires<=? THEN excluded.expires ELSE rate_limits.expires END
  RETURNING count,expires`;

export function createLimiter(db, clock = Date.now, sample = Math.random) {
  const take = db.prepare(statement);
  return (key, max, seconds) => {
    const now = clock();
    let row;
    try {
      row = take.get(key, now + seconds * 1000, now, max, max + 1, now);
      if (!Number.isSafeInteger(row?.count) || !Number.isSafeInteger(row.expires)) throw Error();
      // Recheck expiry after concurrent renewals. Limit maintenance work per call.
      if (sample() < 1 / 128) db.prepare(
        'DELETE FROM rate_limits WHERE expires<=? AND key IN (SELECT key FROM rate_limits WHERE expires<=? LIMIT 256)'
      ).run(now, now);
    } catch {
      throw Object.assign(Error('Request checks temporarily unavailable.'), {status:503});
    }
    if (row.count > max) throw Object.assign(Error('Too many attempts. Try again later.'), {
      status:429, retryAfter:Math.max(1, Math.ceil((row.expires - now) / 1000))
    });
  };
}

// SQLite total_changes() is the UI revision. Keep generic reads out of that
// database so polling never invalidates its own ETag. Single-process only.
export function localReadLimiter(clock = Date.now, capacity = 8192) {
  const windows = new Map();
  return (key, max, seconds) => {
    const now = clock();
    let row = windows.get(key);
    if (!row || row.expires <= now) {
      if (windows.size >= capacity) {
        for (const [id, value] of windows) {
          if (value.expires > now) break; // insertion order, equal window length
          windows.delete(id);
        }
        if (windows.size >= capacity) throw Object.assign(Error('Service busy.'), {status:503});
      }
      windows.delete(key);
      row = {count:0, expires:now + seconds * 1000};
      windows.set(key, row);
    }
    if (row.count >= max) throw Object.assign(Error('Too many requests.'), {
      status:429, retryAfter:Math.ceil((row.expires-now)/1000)
    });
    row.count++;
  };
}
