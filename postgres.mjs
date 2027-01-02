import pg from 'pg';
import {AsyncLocalStorage} from 'node:async_hooks';
import {setTimeout as sleep} from 'node:timers/promises';
import './config.mjs';

const connectionString = process.env.MF_DATABASE_URL || process.env.DATABASE_URL;

export const database = connectionString
  ? new pg.Pool({connectionString, max:8, connectionTimeoutMillis:8_000, idleTimeoutMillis:10_000})
  : null;

if (database) {
  database.on('error', () => console.error('The database connection was closed.'));
}

const transaction = new AsyncLocalStorage();

export function query(text, values) {
  return (transaction.getStore()?.connection || database).query(text, values);
}

export function afterCommit(callback) {
  const state = transaction.getStore();
  if (!state) return callback();
  state.callbacks.push(callback);
}

async function tryDatabaseLock(key, callback) {
  const connection = await database.connect();
  let releaseError;
  try {
    await connection.query('BEGIN');
    const result = await connection.query('SELECT pg_try_advisory_xact_lock($1) AS acquired', [key]);
    if (!result.rows[0].acquired) {
      await connection.query('ROLLBACK');
      return {locked:false};
    }
    const callbacks = [];
    const value = await transaction.run({connection, callbacks}, callback);
    await connection.query('COMMIT');
    for (const finish of callbacks) finish();
    return {locked:true, value};
  } catch (error) {
    await connection.query('ROLLBACK').catch(failure => { releaseError = failure; });
    throw error;
  } finally {
    connection.release(releaseError);
  }
}

export async function withDatabaseLock(key, callback, {tryOnly = false} = {}) {
  const deadline = Date.now() + 25_000;
  do {
    const result = await tryDatabaseLock(key, callback);
    if (result.locked) return result.value;
    if (tryOnly) return undefined;
    await sleep(50);
  } while (Date.now() < deadline);
  throw Object.assign(new Error('요청이 많아요. 잠시 후 다시 시도해 주세요.'), {status:429});
}
