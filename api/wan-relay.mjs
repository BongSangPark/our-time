import {createHash, randomUUID, timingSafeEqual} from 'node:crypto';
import {mkdir, readdir, readFile, unlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {motionError} from './motion-jobs.mjs';

export const WAN_RELAY_VIDEO_LIMIT = 16 * 1024 * 1024;
const MAX_RESULT_BYTES = 128 * 1024 * 1024;
const RESULT_TTL = 15 * 60_000;
const WORKER_TIMEOUT = 45_000;
const CLAIM_TIMEOUT = 60_000;
const RENDER_TIMEOUT = 16 * 60_000;
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{32,128}$/;
const OUTPUT_NAME = /^wan-relay-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.mp4$/;
const DISCONNECTED = 'Wan을 실행하는 PC와 연결이 끊겼어요. 연결을 확인한 뒤 다시 시도해 주세요.';
const FAILED = '연결된 PC에서 Wan 영상을 만들지 못했어요. 다시 시도해 주세요.';
const TIMED_OUT = 'Wan 영상 생성 시간이 길어져 작업을 종료했어요.';

function hash(text) {
  return createHash('sha256').update(text).digest();
}

async function clearPreviousResults(dir) {
  await mkdir(dir, {recursive:true, mode:0o700});
  const entries = await readdir(dir, {withFileTypes:true});
  // Jobs are scoped to this server process, so old clips have no authorized readers.
  await Promise.all(entries.filter(entry => entry.isFile() && OUTPUT_NAME.test(entry.name))
    .map(entry => unlink(path.join(dir, entry.name))));
}

export function createWanRelay({token, resultDir}) {
  if (!TOKEN_FORMAT.test(token ?? '')) throw new Error('WAN_RELAY_TOKEN must be a strong URL-safe token');
  const tokenHash = hash(token);
  const results = new Map();
  let resultBytes = 0;
  let workerReadyUntil = 0;
  let pending;
  let storage;

  function prepareStorage() {
    storage ??= clearPreviousResults(resultDir).catch(error => {
      storage = undefined;
      throw error;
    });
    return storage;
  }
  void prepareStorage().catch(() => {});

  function authorize(authorization) {
    const supplied = typeof authorization === 'string' && authorization.startsWith('Bearer ')
      ? authorization.slice(7) : '';
    return TOKEN_FORMAT.test(supplied) && timingSafeEqual(hash(supplied), tokenHash);
  }

  function finish(job, error, result) {
    if (job !== pending) return;
    pending = undefined;
    clearTimeout(job.timer);
    if (error) job.reject(error);
    else job.resolve(result);
  }

  function expire(job) {
    const timedOut = job.deadline && Date.now() >= job.deadline;
    finish(job, motionError(timedOut ? 504 : 503, timedOut ? TIMED_OUT : DISCONNECTED));
  }

  function expiryTimer(job, expires) {
    clearTimeout(job.timer);
    job.expires = expires;
    job.timer = setTimeout(() => expire(job), Math.max(0, expires - Date.now()));
    job.timer.unref();
  }

  function available() {
    return workerReadyUntil > Date.now();
  }

  function render({type, bytes, width, height}) {
    if (!available()) throw motionError(503, DISCONNECTED);
    if (pending) throw motionError(429, '진행 중인 Wan 영상 작업이 끝난 뒤 다시 시도해 주세요.');
    return new Promise((resolve, reject) => {
      const job = {id:randomUUID(), type, bytes, width, height, resolve, reject};
      pending = job;
      expiryTimer(job, Date.now() + CLAIM_TIMEOUT);
    });
  }

  function claim(input) {
    const ready = input?.ready;
    if (typeof ready !== 'boolean') throw motionError(400, 'Wan 작업을 받을 수 있는지 확인해 주세요.');
    const now = Date.now();
    workerReadyUntil = ready ? now + WORKER_TIMEOUT : 0;
    const job = pending;
    if (!job || !ready || job.lease) return null;
    if (job.expires <= now) {
      expire(job);
      return null;
    }
    job.lease = randomUUID();
    job.deadline = now + RENDER_TIMEOUT;
    expiryTimer(job, now + WORKER_TIMEOUT);
    const imageBase64 = job.bytes.toString('base64');
    delete job.bytes;
    return {jobId:job.id, lease:job.lease, type:job.type, width:job.width, height:job.height, imageBase64};
  }

  function leasedJob(id, lease) {
    const job = pending;
    if (job && job.expires <= Date.now()) expire(job);
    if (job !== pending || !job?.lease || job.id !== id || job.lease !== lease) {
      throw motionError(409, 'Wan 작업 연결이 만료되었어요.');
    }
    return job;
  }

  function assertLease(id, lease) {
    if (lease && results.get(id)?.lease === lease) return;
    leasedJob(id, lease);
  }

  function heartbeat(id, lease) {
    const job = leasedJob(id, lease);
    workerReadyUntil = Date.now() + WORKER_TIMEOUT;
    expiryTimer(job, Math.min(workerReadyUntil, job.deadline));
  }

  function fail(id, lease) {
    finish(leasedJob(id, lease), motionError(502, FAILED));
  }

  async function removeResult(id, result) {
    results.delete(id);
    try {
      await unlink(result.file);
      resultBytes -= result.bytes;
    } catch (error) {
      if (error.code === 'ENOENT') resultBytes -= result.bytes;
    }
  }

  async function complete(id, lease, bytes) {
    if (lease && results.get(id)?.lease === lease) return;
    const job = leasedJob(id, lease);
    if (job.uploading) throw motionError(409, 'Wan 영상을 저장하고 있어요.');
    if (!Buffer.isBuffer(bytes) || bytes.length <= 12 || bytes.length > WAN_RELAY_VIDEO_LIMIT ||
        bytes.toString('ascii', 4, 8) !== 'ftyp') {
      throw motionError(415, 'Wan에서 받은 MP4 영상 형식을 확인해 주세요.');
    }
    if (resultBytes + bytes.length > MAX_RESULT_BYTES) {
      const error = motionError(503, 'Wan 임시 영상 저장 공간이 가득 찼어요. 잠시 후 다시 시도해 주세요.');
      finish(job, error);
      throw error;
    }

    job.uploading = true;
    const file = path.join(resultDir, `wan-relay-${id}.mp4`);
    try {
      await prepareStorage();
      await writeFile(file, bytes, {mode:0o600, flag:'wx'});
    } catch {
      await unlink(file).catch(() => {});
      const error = motionError(502, 'Wan 영상을 서버에 임시 저장하지 못했어요.');
      finish(job, error);
      throw error;
    }
    if (job !== pending || job.expires <= Date.now()) {
      expire(job);
      await unlink(file).catch(() => {});
      throw motionError(409, 'Wan 작업 연결이 만료되었어요.');
    }

    resultBytes += bytes.length;
    const result = {file, lease, bytes:bytes.length};
    results.set(id, result);
    setTimeout(() => void removeResult(id, result), RESULT_TTL).unref();
    finish(job, null, id);
  }

  async function download(id) {
    const result = results.get(id);
    if (!result) throw motionError(404, '저장된 Wan 영상이 만료되었어요.');
    try {
      return await readFile(result.file);
    } catch {
      throw motionError(404, '저장된 Wan 영상을 찾을 수 없어요.');
    }
  }

  return {authorize, available, render, claim, assertLease, heartbeat, fail, complete, download};
}
