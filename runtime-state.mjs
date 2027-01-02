import {database, query, withDatabaseLock} from './postgres.mjs';

const sessions = new Map();
const counters = new Map();
let schema;

export function prepareRuntimeState() {
  if (!database) return;
  schema ??= withDatabaseLock(161041851, () => query(`
    CREATE TABLE IF NOT EXISTS mf_sessions (
      token text PRIMARY KEY, username text NOT NULL, order_id text,
      expires bigint NOT NULL, profile jsonb NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mf_sessions_username ON mf_sessions (username);
    CREATE INDEX IF NOT EXISTS mf_sessions_order ON mf_sessions (order_id);
    CREATE TABLE IF NOT EXISTS mf_counters (
      key text PRIMARY KEY, expires bigint NOT NULL, count integer NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mf_orders (
      id text PRIMARY KEY, record jsonb NOT NULL
    )
  `)).catch(error => {
    schema = undefined;
    throw error;
  });
  return schema;
}

export async function getSession(token) {
  if (!token) return null;
  if (database) {
    const {rows} = await query(
      'SELECT profile, order_id, expires FROM mf_sessions WHERE token = $1 AND expires > $2',
      [token, Date.now()]
    );
    const row = rows[0];
    return row ? {...row.profile, id:row.order_id ?? undefined, expires:Number(row.expires)} : null;
  }
  const session = sessions.get(token);
  if (session && session.expires > Date.now()) return session;
  sessions.delete(token);
  return null;
}

export async function saveSession(token, profile, id, expires) {
  if (database) {
    await query('INSERT INTO mf_sessions (token, username, order_id, expires, profile) VALUES ($1,$2,$3,$4,$5)',
      [token, profile.username, id ?? null, expires, profile]);
  } else {
    sessions.set(token, {...profile, id, expires});
  }
}

export async function deleteSession(token) {
  if (!token) return;
  if (database) await query('DELETE FROM mf_sessions WHERE token = $1', [token]);
  else sessions.delete(token);
}

export async function revokeSessions(field, value) {
  if (database) {
    const column = field === 'username' ? 'username' : 'order_id';
    await query(`DELETE FROM mf_sessions WHERE ${column} = $1`, [value]);
  } else {
    for (const [key, session] of sessions) if (session[field] === value) sessions.delete(key);
  }
}

export async function selectSessionOrder(token, previous, next) {
  if (database) {
    await query('UPDATE mf_sessions SET order_id = $2 WHERE token = $1 AND expires > $3', [token, next, Date.now()]);
  } else if (sessions.get(token) === previous) {
    sessions.set(token, {...previous, id:next});
  }
}

export async function countRequest(key, expires) {
  const now = Date.now();
  if (database) {
    // A rejected request still consumes a rate-limit attempt.
    const {rows} = await database.query(`
      INSERT INTO mf_counters (key, expires, count) VALUES ($1,$2,1)
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN mf_counters.expires <= $3 THEN 1 ELSE mf_counters.count + 1 END,
        expires = CASE WHEN mf_counters.expires <= $3 THEN EXCLUDED.expires ELSE mf_counters.expires END
      RETURNING count
    `, [key, expires, now]);
    return rows[0].count;
  }
  let entry = counters.get(key);
  if (!entry || entry.expires <= now) {
    entry = {count:0, expires};
    counters.set(key, entry);
  }
  return ++entry.count;
}

export async function clearRequestCount(key) {
  if (database) await query('DELETE FROM mf_counters WHERE key = $1', [key]);
  else counters.delete(key);
}

export async function purgeRuntimeState() {
  const now = Date.now();
  if (database) {
    await database.query('DELETE FROM mf_sessions WHERE expires < $1', [now]);
    await database.query('DELETE FROM mf_counters WHERE expires < $1', [now]);
  } else {
    for (const [key, entry] of sessions) if (entry.expires <= now) sessions.delete(key);
    for (const [key, entry] of counters) if (entry.expires <= now) counters.delete(key);
  }
}
