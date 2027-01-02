import {setTimeout as delay} from 'node:timers/promises';
import {createLocalWanClient} from './api/local-wan.mjs';

const POLL_MS = 5000;
const MAX_POLL_MS = 30_000;
const PROBE_MS = 20_000;
const HEARTBEAT_MS = 10_000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_JOB_BYTES = 4 * Math.ceil(MAX_IMAGE_BYTES / 3) + 1024;
const MAX_VIDEO_CHUNK_BYTES = 3 * 1024 * 1024;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;

function relayEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const loopbackTest = process.env.WAN_RELAY_INSECURE_LOOPBACK === '1' &&
    url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !loopbackTest) || url.username || url.password || url.search || url.hash) return null;
  return url.origin + url.pathname.replace(/\/+$/, '') + '/studio/api/wan-worker';
}

async function readJob(response) {
  if (Number(response.headers.get('content-length')) > MAX_JOB_BYTES) {
    await response.body?.cancel();
    throw new Error('Oversized relay job');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > MAX_JOB_BYTES) throw new Error('Oversized relay job');
    chunks.push(chunk);
  }
  const job = JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
  if (!job || !UUID.test(job.jobId) || !UUID.test(job.lease)) throw new Error('Invalid relay job');
  if (job.videoChunkBytes !== undefined && (!Number.isSafeInteger(job.videoChunkBytes) ||
      job.videoChunkBytes < 64 * 1024 || job.videoChunkBytes > MAX_VIDEO_CHUNK_BYTES)) {
    throw new Error('Invalid relay video chunk size');
  }
  return job;
}

function jobImage({type, width, height, imageBase64}) {
  if (type !== 'image/jpeg' || !Number.isInteger(width) || !Number.isInteger(height) ||
      width < 1 || height < 1 || width > 1920 || height > 1920 || typeof imageBase64 !== 'string') {
    throw new Error('Invalid relay image');
  }
  const bytes = Buffer.from(imageBase64, 'base64');
  if (bytes.length < 1 || bytes.length > MAX_IMAGE_BYTES) throw new Error('Invalid relay image');
  return {bytes, type, width, height};
}

function isTerminalStatus(status) {
  return [401, 403, 404, 409, 410].includes(status);
}

async function run(endpoint, token) {
  const wan = createLocalWanClient({
    origin:process.env.WAN_LOCAL_URL,
    workDir:process.env.WAN_LOCAL_DIR,
    outputDir:process.env.WAN_LOCAL_OUTPUT_DIR
  });
  const shutdown = new AbortController();
  for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => shutdown.abort());

  async function post(path, {body, type, lease, part, timeout = 15_000} = {}) {
    const headers = {Authorization:`Bearer ${token}`};
    if (type) headers['Content-Type'] = type;
    if (lease) headers['X-MF-Lease'] = lease;
    if (part) {
      headers['X-MF-Video-Offset'] = String(part.offset);
      headers['X-MF-Video-Length'] = String(part.total);
    }
    return fetch(endpoint + path, {
      method:'POST', headers, body, redirect:'error', signal:AbortSignal.timeout(timeout)
    });
  }

  async function postJob(job, action, options) {
    const response = await post(`/${job.jobId}/${action}`, {...options, lease:job.lease});
    await response.body?.cancel();
    return response.status;
  }

  async function heartbeat(job, state, signal) {
    while (!signal.aborted) {
      await delay(HEARTBEAT_MS, undefined, {signal}).catch(() => {});
      if (signal.aborted) return;
      const status = await postJob(job, 'heartbeat', {timeout:7000}).catch(() => 0);
      if (isTerminalStatus(status)) {
        state.active = false;
        return;
      }
    }
  }

  async function report(job, state, action, options) {
    for (let attempt = 0; attempt < 3 && state.active; attempt++) {
      const status = await postJob(job, action, options).catch(() => 0);
      if (status === 204) return true;
      if (isTerminalStatus(status) || (status >= 400 && status < 500 && status !== 408 && status !== 429)) return false;
      if (attempt < 2) await delay(2000 * (attempt + 1));
    }
    return false;
  }

  async function sendResult(job, state, video) {
    if (!video) return report(job, state, 'failure');
    const options = {type:'video/mp4', timeout:120_000};
    if (job.videoChunkBytes === undefined) return report(job, state, 'video', {...options, body:video});

    for (let offset = 0; offset < video.length; offset += job.videoChunkBytes) {
      const sent = await report(job, state, 'video', {
        ...options, body:video.subarray(offset, offset + job.videoChunkBytes),
        part:{offset, total:video.length}
      });
      if (!sent) return false;
    }
    return true;
  }

  async function processJob(job) {
    const lease = {active:true};
    const stopHeartbeat = new AbortController();
    const keepAlive = heartbeat(job, lease, stopHeartbeat.signal);
    try {
      let video;
      try {
        console.log('Wan generation started.');
        video = await wan.render(jobImage(job));
      } catch {
        console.warn('Wan generation failed.');
      }
      if (!await sendResult(job, lease, video)) console.warn('Wan result could not be delivered.');
      else if (video) console.log('Wan video delivered to the app.');
    } finally {
      stopHeartbeat.abort();
      await keepAlive;
    }
  }

  let ready = false, nextProbe = 0, connection;
  while (!shutdown.signal.aborted) {
    let pollMs = POLL_MS;
    if (Date.now() >= nextProbe) {
      ready = await wan.available();
      nextProbe = Date.now() + PROBE_MS;
    }
    try {
      const response = await post('/claim', {body:JSON.stringify({ready}), type:'application/json'});
      if (![200, 204].includes(response.status)) {
        await response.body?.cancel();
        if ([401, 403].includes(response.status)) {
          console.error('Wan relay authentication failed.');
          process.exitCode = 1;
          return;
        }
        throw new Error('Unexpected relay response');
      }
      const status = ready ? 'ComfyUI is ready.' : 'Waiting for local ComfyUI.';
      if (connection !== status) console.log(`Wan relay connected. ${status}`);
      connection = status;
      if (response.status === 200) await processJob(await readJob(response));
      else {
        const retrySeconds = response.headers.get('Retry-After');
        if (/^\d+$/.test(retrySeconds ?? '')) pollMs = Math.max(POLL_MS, Math.min(MAX_POLL_MS, Number(retrySeconds) * 1000));
      }
    } catch {
      if (connection !== 'disconnected') console.warn('Wan relay is unreachable. Retrying.');
      connection = 'disconnected';
    }
    await delay(pollMs, undefined, {signal:shutdown.signal}).catch(() => {});
  }
}

const endpoint = relayEndpoint(process.env.WAN_RELAY_URL);
const token = process.env.WAN_RELAY_TOKEN;
if (!endpoint || !/^[A-Za-z0-9_-]{32,128}$/.test(token ?? '')) {
  console.error('Set an HTTPS WAN_RELAY_URL and a valid WAN_RELAY_TOKEN to start the Wan worker.');
  process.exitCode = 1;
} else {
  await run(endpoint, token);
}
