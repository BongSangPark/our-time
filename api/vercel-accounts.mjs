import { database, query as databaseQuery } from '../postgres.mjs';

const accountFields = 'username, email, role, salt, password_hash AS "passwordHash"';
let tables;

async function createTables() {
  const client = await database.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('memoryfilm account schema'))");
    await client.query(`
      CREATE TABLE IF NOT EXISTS mf_accounts (
        username text PRIMARY KEY,
        email text UNIQUE,
        role text NOT NULL CHECK (role IN ('admin', 'customer')),
        salt text NOT NULL,
        password_hash text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mf_reset_tokens (
        username text PRIMARY KEY REFERENCES mf_accounts(username) ON DELETE CASCADE,
        token_hash text UNIQUE NOT NULL,
        expires_at timestamptz NOT NULL
      );
    `);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export function prepareAccountTables() {
  if (!database) return;
  tables ??= createTables().catch(error => {
    tables = undefined;
    throw error;
  });
  return tables;
}

async function query(sql, values) {
  await prepareAccountTables();
  return databaseQuery(sql, values);
}

async function read(username) {
  const { rows } = await query(`SELECT ${accountFields} FROM mf_accounts WHERE username = $1`, [username]);
  return rows[0] ?? null;
}

async function hasConflict({username = null, email = null}, exceptUsername = null) {
  const { rowCount } = await query(`
    SELECT 1 FROM mf_accounts
    WHERE (username = $1 OR email = $2) AND username IS DISTINCT FROM $3
    LIMIT 1
  `, [username, email, exceptUsername]);
  return Boolean(rowCount);
}

async function create({username, email, role, salt, passwordHash}) {
  const { rowCount } = await query(`
    INSERT INTO mf_accounts (username, email, role, salt, password_hash)
    VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING
  `, [username, email, role, salt, passwordHash]);
  return Boolean(rowCount);
}

async function replace(previous, { username, email, salt, passwordHash }) {
  const { rowCount } = await query(`
    WITH updated AS (
      UPDATE mf_accounts SET email = $2, salt = $3, password_hash = $4
      WHERE username = $1 AND password_hash = $5 AND email IS NOT DISTINCT FROM $6
      RETURNING username
    ), invalidated AS (
      DELETE FROM mf_reset_tokens WHERE username IN (SELECT username FROM updated)
    )
    SELECT username FROM updated
  `, [username, email, salt, passwordHash, previous.passwordHash, previous.email]);
  return Boolean(rowCount);
}

async function issueReset({username, email, passwordHash}, {hash, expires}) {
  const { rowCount } = await query(`
    INSERT INTO mf_reset_tokens (username, token_hash, expires_at)
    SELECT username, $4, $5 FROM mf_accounts
    WHERE username = $1 AND email = $2 AND password_hash = $3
    FOR UPDATE
    ON CONFLICT (username) DO UPDATE
    SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at
  `, [username, email, passwordHash, hash, new Date(expires)]);
  return Boolean(rowCount);
}

async function discardReset(username, hash) {
  await query('DELETE FROM mf_reset_tokens WHERE username = $1 AND token_hash = $2', [username, hash]);
}

async function findReset(hash) {
  const { rows } = await query(`
    SELECT username FROM mf_reset_tokens WHERE token_hash = $1 AND expires_at > CURRENT_TIMESTAMP
  `, [hash]);
  return rows[0]?.username ?? null;
}

async function consumeReset(username, hash, { salt, passwordHash }) {
  const { rowCount } = await query(`
    WITH account AS (
      SELECT username FROM mf_accounts WHERE username = $1 FOR UPDATE
    ), consumed AS (
      DELETE FROM mf_reset_tokens
      WHERE username IN (SELECT username FROM account)
        AND token_hash = $2 AND expires_at > CURRENT_TIMESTAMP
      RETURNING username
    )
    UPDATE mf_accounts SET salt = $3, password_hash = $4
    WHERE username IN (SELECT username FROM consumed)
  `, [username, hash, salt, passwordHash]);
  return Boolean(rowCount);
}

export const databaseAccounts = database && {
  read, hasConflict, create, replace, issueReset, discardReset, findReset, consumeReset
};
