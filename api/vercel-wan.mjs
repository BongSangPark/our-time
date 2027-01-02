import {createHash, randomUUID, timingSafeEqual} from 'node:crypto';
import {motionError} from './motion-jobs.mjs';
import {WAN_RELAY_VIDEO_LIMIT} from './wan-relay.mjs';

export const WAN_VERCEL_CHUNK_BYTES = 3 * 1024 * 1024;
const DAILY_LIMIT = 60;
const MAX_RESULT_BYTES = 128 * 1024 * 1024;
const RESULT_TTL = 15 * 60_000;
const WORKER_TIMEOUT = 45_000;
const CLAIM_TIMEOUT = 60_000;
const RENDER_TIMEOUT = 16 * 60_000;
const READY_TTL_S = 60;
const READY_REFRESH_MS = 25_000;
const PENDING_TTL_S = 75;
const CLEANUP_HINT_TTL_S = 7 * 24 * 60 * 60;
const READY_HINT = 'wan-worker-ready';
const PENDING_HINT = 'wan-job-pending';
const CLEANUP_HINT = 'wan-job-cleanup';
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{32,128}$/;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const DISCONNECTED = 'Wan을 실행하는 PC와 연결이 끊겼어요. 연결을 확인한 뒤 다시 시도해 주세요.';
const FAILED = '연결된 PC에서 Wan 영상을 만들지 못했어요. 다시 시도해 주세요.';
const TIMED_OUT = 'Wan 영상 생성 시간이 길어져 작업을 종료했어요.';
const BAD_LEASE = 'Wan 작업 연결이 만료되었어요.';
const BAD_VIDEO = 'Wan에서 받은 MP4 영상 형식을 확인해 주세요.';

const schema = `
  CREATE TABLE IF NOT EXISTS mf_wan_worker (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    ready_until bigint NOT NULL DEFAULT 0
  );
  INSERT INTO mf_wan_worker (singleton) VALUES (true) ON CONFLICT DO NOTHING;

  CREATE TABLE IF NOT EXISTS mf_wan_daily (
    day date NOT NULL,
    owner text NOT NULL,
    used integer NOT NULL,
    PRIMARY KEY (day, owner)
  );

  CREATE TABLE IF NOT EXISTS mf_wan_job (
    owner text NOT NULL,
    id uuid NOT NULL,
    worker_id uuid NOT NULL UNIQUE,
    digest text NOT NULL,
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'ready', 'failed')),
    expires_at bigint NOT NULL,
    deadline bigint,
    lease uuid,
    status_code integer,
    message text,
    width integer NOT NULL,
    height integer NOT NULL,
    image bytea,
    result_length integer,
    received integer NOT NULL DEFAULT 0,
    PRIMARY KEY (owner, id)
  );

  CREATE UNIQUE INDEX IF NOT EXISTS mf_wan_one_pending
    ON mf_wan_job (state) WHERE state = 'pending';

  CREATE TABLE IF NOT EXISTS mf_wan_chunk (
    worker_id uuid NOT NULL REFERENCES mf_wan_job (worker_id) ON DELETE CASCADE,
    offset_bytes integer NOT NULL,
    bytes bytea NOT NULL,
    PRIMARY KEY (worker_id, offset_bytes)
  );
`;

function describe(job) {
  return {
    jobId:job.id, status:job.state,
    ...(job.state === 'failed' ? {statusCode:job.status_code, message:job.message} : {})
  };
}

async function transaction(pool, action) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const value = await action(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function expire(client, now) {
  await client.query(`DELETE FROM mf_wan_job WHERE state <> 'pending' AND expires_at <= $1`, [now]);
  await client.query(`
    WITH expired AS (
      UPDATE mf_wan_job SET state = 'failed', image = NULL, lease = NULL,
        result_length = NULL, received = 0, expires_at = $2,
        status_code = CASE WHEN deadline <= $1 THEN 504 ELSE 503 END,
        message = CASE WHEN deadline <= $1 THEN $3 ELSE $4 END
      WHERE state = 'pending' AND expires_at <= $1 RETURNING worker_id
    )
    DELETE FROM mf_wan_chunk WHERE worker_id IN (SELECT worker_id FROM expired)
  `, [now, now + RESULT_TTL, TIMED_OUT, DISCONNECTED]);
}

export function createVercelWan({pool, token, cache, clock = Date.now}) {
  if (!TOKEN_FORMAT.test(token ?? '')) throw new Error('WAN_RELAY_TOKEN must be a strong URL-safe token');
  const tokenHash = createHash('sha256').update(token).digest();
  let schemaReady;

  function initialize() {
    schemaReady ??= transaction(pool, async client => {
      await client.query('SELECT pg_advisory_xact_lock(7564238992518310)');
      await client.query(schema);
    }).catch(error => {
      schemaReady = undefined;
      throw error;
    });
    return schemaReady;
  }

  async function locked(action) {
    await initialize();
    return transaction(pool, async client => {
      // The relay exposes one PC slot. Serialize claims, lease changes and quota reservations across instances.
      const {rows:[worker]} = await client.query('SELECT ready_until FROM mf_wan_worker WHERE singleton FOR UPDATE');
      const now = clock();
      await expire(client, now);
      return action(client, now, Number(worker.ready_until));
    });
  }

  function authorize(authorization) {
    const supplied = typeof authorization === 'string' && authorization.startsWith('Bearer ')
      ? authorization.slice(7) : '';
    return TOKEN_FORMAT.test(supplied) && timingSafeEqual(createHash('sha256').update(supplied).digest(), tokenHash);
  }

  async function available() {
    if (cache) {
      try { return Number(await cache.get(READY_HINT)) > clock(); }
      catch { /* Use the last database heartbeat if the cache is unavailable. */ }
    }
    return locked((client, now, readyUntil) => readyUntil > now);
  }

  async function rememberReady(ready) {
    const readyUntil = Number(await cache.get(READY_HINT)) || 0;
    const now = clock();
    if (ready && readyUntil <= now + READY_REFRESH_MS) {
      await cache.set(READY_HINT, now + READY_TTL_S * 1000, {ttl:READY_TTL_S});
    } else if (!ready && readyUntil > now) {
      await cache.set(READY_HINT, 0, {ttl:READY_TTL_S});
    }
  }

  async function scheduleCleanup(client) {
    const {rows:[next]} = await client.query('SELECT min(expires_at) AS due FROM mf_wan_job');
    await cache.set(CLEANUP_HINT, Number(next.due), {ttl:CLEANUP_HINT_TTL_S}).catch(() => {});
  }

  function start(owner, id, type, bytes, {width, height} = {}) {
    if (type !== 'image/jpeg' || !Buffer.isBuffer(bytes) || bytes.length === 0 ||
        ![width, height].every(size => Number.isInteger(size) && size >= 1 && size <= 1920)) {
      throw motionError(415, 'Wan에 보낼 JPEG 사진의 크기나 형식을 확인해 주세요.');
    }
    if (bytes.length > WAN_VERCEL_CHUNK_BYTES) throw motionError(413, '사진이 너무 큽니다.');
    const digest = createHash('sha256').update(JSON.stringify([type, width, height])).update(bytes).digest('hex');
    return locked(async (client, now, readyUntil) => {
      const {rows:[previous]} = await client.query(`
        SELECT id, digest, state, status_code, message FROM mf_wan_job WHERE owner = $1 AND id = $2
      `, [owner, id]);
      if (previous) {
        if (digest !== previous.digest) throw motionError(409, '같은 영상 요청 번호에 다른 사진을 사용할 수 없어요.');
        return describe(previous);
      }
      const day = new Date(now).toISOString().slice(0, 10);
      await client.query('DELETE FROM mf_wan_daily WHERE day < $1', [day]);
      const {rows:usage} = await client.query(`
        SELECT used FROM mf_wan_daily WHERE day = $1 AND owner IN ('', $2)
      `, [day, owner]);
      if (usage.some(row => row.used >= DAILY_LIMIT)) throw motionError(429, '오늘 Wan 2.2 영상 생성 한도에 도달했어요.');
      if ((await client.query("SELECT 1 FROM mf_wan_job WHERE state = 'pending'")).rowCount) {
        throw motionError(429, '진행 중인 Wan 영상 작업이 끝난 뒤 다시 시도해 주세요.');
      }
      if (cache) {
        try { readyUntil = Number(await cache.get(READY_HINT)) || 0; }
        catch { /* Use the last database heartbeat if the cache is unavailable. */ }
      }
      if (readyUntil <= now) throw motionError(503, DISCONNECTED);
      await client.query(`
        INSERT INTO mf_wan_daily (day, owner, used) VALUES ($1, '', 1), ($1, $2, 1)
        ON CONFLICT (day, owner) DO UPDATE SET used = mf_wan_daily.used + 1
      `, [day, owner]);
      const {rows:[job]} = await client.query(`
        INSERT INTO mf_wan_job (owner, id, worker_id, digest, expires_at, width, height, image)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, state
      `, [owner, id, randomUUID(), digest, now + CLAIM_TIMEOUT, width, height, bytes]);
      if (cache) {
        // Publish after the insert and before the commit. A failed cache write rolls back the job and quota.
        await cache.set(PENDING_HINT, true, {ttl:PENDING_TTL_S}).catch(() => {
          throw motionError(503, 'Wan 작업을 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
        });
        await scheduleCleanup(client);
      }
      return describe(job);
    });
  }

  async function claim(input) {
    if (typeof input?.ready !== 'boolean') throw motionError(400, 'Wan 작업을 받을 수 있는지 확인해 주세요.');
    let cleanupDue = false;
    if (cache) {
      try {
        await rememberReady(input.ready);
        const [pending, due] = await Promise.all([input.ready && cache.get(PENDING_HINT), cache.get(CLEANUP_HINT)]);
        cleanupDue = due > 0 && due <= clock();
        if (!pending) {
          if (!cleanupDue) return null;
          return locked(async client => {
            await scheduleCleanup(client);
            return null;
          });
        }
      } catch { /* Check the database when the cache is unavailable. */ }
    }
    return locked(async (client, now) => {
      await client.query('UPDATE mf_wan_worker SET ready_until = $1 WHERE singleton', [input.ready ? now + WORKER_TIMEOUT : 0]);
      if (!input.ready) return null;
      const {rows:[job]} = await client.query(`
        SELECT worker_id, image, width, height FROM mf_wan_job WHERE state = 'pending' AND lease IS NULL
      `);
      if (!job) {
        if (cleanupDue) await scheduleCleanup(client);
        return null;
      }
      const lease = randomUUID();
      await client.query(`
        UPDATE mf_wan_job SET lease = $2, image = NULL, deadline = $3, expires_at = $4 WHERE worker_id = $1
      `, [job.worker_id, lease, now + RENDER_TIMEOUT, now + WORKER_TIMEOUT]);
      if (cleanupDue) await scheduleCleanup(client);
      return {
        jobId:job.worker_id, lease, type:'image/jpeg', width:job.width, height:job.height,
        imageBase64:Buffer.from(job.image).toString('base64'), videoChunkBytes:WAN_VERCEL_CHUNK_BYTES
      };
    });
  }

  async function leasedJob(client, id, lease, allowReady = false) {
    if (!UUID.test(id ?? '') || !UUID.test(lease ?? '')) throw motionError(409, BAD_LEASE);
    const {rows:[job]} = await client.query(`
      SELECT state, deadline, result_length, received FROM mf_wan_job WHERE worker_id = $1 AND lease = $2
    `, [id, lease]);
    if (job?.state !== 'pending' && !(allowReady && job?.state === 'ready')) throw motionError(409, BAD_LEASE);
    return job;
  }

  function assertLease(id, lease) {
    return locked(client => leasedJob(client, id, lease, true));
  }

  async function heartbeat(id, lease) {
    const active = await locked(async (client, now) => {
      const job = await leasedJob(client, id, lease, true);
      if (job.state === 'ready') return false;
      const until = now + WORKER_TIMEOUT;
      await client.query('UPDATE mf_wan_worker SET ready_until = $1 WHERE singleton', [until]);
      await client.query('UPDATE mf_wan_job SET expires_at = $2 WHERE worker_id = $1', [id, Math.min(until, Number(job.deadline))]);
      return true;
    });
    if (cache && active) await rememberReady(true).catch(() => {});
  }

  function fail(id, lease) {
    return locked(async (client, now) => {
      await leasedJob(client, id, lease);
      await client.query('DELETE FROM mf_wan_chunk WHERE worker_id = $1', [id]);
      await client.query(`
        UPDATE mf_wan_job SET state = 'failed', lease = NULL, status_code = 502, message = $2,
          result_length = NULL, received = 0, expires_at = $3 WHERE worker_id = $1
      `, [id, FAILED, now + RESULT_TTL]);
      if (cache) await scheduleCleanup(client);
    });
  }

  function complete(id, lease, bytes, part) {
    const {offset, total} = part ?? {offset:0, total:bytes?.length};
    if (!Buffer.isBuffer(bytes) || bytes.length === 0 || (part && bytes.length > WAN_VERCEL_CHUNK_BYTES) ||
        !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(total) ||
        total <= 12 || total > WAN_RELAY_VIDEO_LIMIT || offset + bytes.length > total ||
        (offset === 0 && (bytes.length <= 12 || bytes.toString('ascii', 4, 8) !== 'ftyp'))) {
      throw motionError(415, BAD_VIDEO);
    }
    return locked(async (client, now) => {
      const job = await leasedJob(client, id, lease, true);
      if (job.result_length != null && job.result_length !== total) throw motionError(409, BAD_VIDEO);
      if (offset < job.received) {
        const {rows:[previous]} = await client.query(`
          SELECT bytes FROM mf_wan_chunk WHERE worker_id = $1 AND offset_bytes = $2
        `, [id, offset]);
        if (!previous || Buffer.compare(previous.bytes, bytes) !== 0) throw motionError(409, BAD_VIDEO);
        return;
      }
      if (offset !== job.received || job.state !== 'pending') throw motionError(409, BAD_VIDEO);
      if (job.result_length == null) {
        const {rows:[storage]} = await client.query('SELECT sum(result_length) AS allocated FROM mf_wan_job');
        if (Number(storage.allocated) + total > MAX_RESULT_BYTES) {
          throw motionError(503, 'Wan 임시 영상 저장 공간이 가득 찼어요. 잠시 후 다시 시도해 주세요.');
        }
      }
      await client.query('INSERT INTO mf_wan_chunk (worker_id, offset_bytes, bytes) VALUES ($1, $2, $3)', [id, offset, bytes]);
      const received = offset + bytes.length;
      await client.query(`
        UPDATE mf_wan_job SET result_length = $2, received = $3,
          state = CASE WHEN $4 THEN 'ready' ELSE state END,
          expires_at = CASE WHEN $4 THEN $5::bigint ELSE expires_at END
        WHERE worker_id = $1
      `, [id, total, received, received === total, now + RESULT_TTL]);
      if (cache && received === total) await scheduleCleanup(client);
    });
  }

  async function findJob(client, owner, id) {
    const {rows:[job]} = await client.query(`
      SELECT id, state, status_code, message, worker_id, result_length, lease FROM mf_wan_job WHERE owner = $1 AND id = $2
    `, [owner, id]);
    if (!job) throw motionError(404, 'Wan 2.2 영상 작업을 찾을 수 없어요.');
    return job;
  }

  function status(owner, id) {
    return locked(async client => {
      const job = await findJob(client, owner, id);
      if (cache && job.state === 'pending' && !job.lease) {
        // A runtime cache eviction cannot remove the durable job. Its normal status poll can restore the hint.
        try {
          if (!await cache.get(PENDING_HINT)) await cache.set(PENDING_HINT, true, {ttl:PENDING_TTL_S});
        } catch { /* Continue reporting the durable state. */ }
      }
      return describe(job);
    });
  }

  function video(owner, id) {
    return locked(async client => {
      const job = await findJob(client, owner, id);
      if (job.state !== 'ready') throw motionError(409, 'Wan 2.2 영상이 아직 준비되지 않았어요.');
      const {rows} = await client.query(`
        SELECT bytes FROM mf_wan_chunk WHERE worker_id = $1 ORDER BY offset_bytes
      `, [job.worker_id]);
      return Buffer.concat(rows.map(chunk => chunk.bytes), job.result_length);
    });
  }

  return {authorize, available, start, status, video, claim, assertLease, heartbeat, fail, complete};
}
