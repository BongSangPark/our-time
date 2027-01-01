import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createMotionJobs, motionError as error } from './motion-jobs.mjs';

const API = 'https://app-api.pixverse.ai/openapi/v2';
const MEDIA_HOSTS = new Set(['media.pixverse.ai', 'cdn.pixverse.ai', 'media.pixverseai.cn']);
const POLL_INTERVAL = 4000;
const JOB_TIMEOUT = 6 * 60_000;
const MAX_VIDEO_BYTES = 16 * 1024 * 1024;
const MAX_API_BYTES = 128 * 1024;
const IMAGE_EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp'
};
const PROMPT = 'Animate this photograph as one steady, realistic shot. Use its original framing and colors. Preserve the people, faces, hands, and bodies fully in frame. Use subtle, natural movement with continuous motion, stable outlines, and no cuts.';
const SETUP_ERROR = '서버에 PixVerse API 설정이 필요해요.';
const GENERATION_ERROR = 'PixVerse에서 영상을 만들지 못했어요.';
const DOWNLOAD_ERROR = 'PixVerse 영상을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.';
const MODERATION_ERROR = 'PixVerse에서 이 사진의 영상 생성을 승인하지 않았어요.';

function providerError(status, code) {
  if ([401, 403].includes(status) || [10001, 10002, 10003, 10004, 10005, 500020].includes(code)) {
    return error(503, SETUP_ERROR);
  }
  if (status === 402 || code === 500090) return error(402, 'PixVerse API 크레딧이 부족해요. 관리자에게 문의해 주세요.');
  if ([500052, 500054, 500063].includes(code)) return error(422, MODERATION_ERROR);
  if ([500030, 500031, 500032, 500033, 500047].includes(code)) {
    return error(415, 'PixVerse에서 이 사진 형식이나 크기를 지원하지 않아요.');
  }
  if (status === 429 || [500044, 500069, 712008].includes(code)) {
    return error(429, 'PixVerse 영상 작업이 많아요. 잠시 후 다시 시도해 주세요.', true);
  }
  return error(502, GENERATION_ERROR, status >= 500 || [500010, 500100].includes(code));
}

async function readResponse(response, maxBytes, failure) {
  const length = Number(response.headers.get('content-length'));
  if (!response.body) throw failure;
  if (length > maxBytes) {
    await response.body.cancel().catch(() => {});
    throw failure;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) throw failure;
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    throw failure;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function providerId(value) {
  // PixVerse IDs are int64. Preserve their exact digits even beyond JS safe integers.
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) {
    throw error(502, GENERATION_ERROR);
  }
  return value;
}

function providerMediaURL(input) {
  let url;
  try { url = new URL(input); } catch {}
  if (!url || url.protocol !== 'https:' || !MEDIA_HOSTS.has(url.hostname) ||
      url.username || url.password || url.port) {
    throw error(502, DOWNLOAD_ERROR);
  }
  return url;
}

async function requestPixverse(fetcher, apiKey, endpoint, options) {
  let response;
  try {
    response = await fetcher(API + endpoint, {
      ...options,
      headers:{...options?.headers, 'API-KEY':apiKey, 'Ai-trace-id':randomUUID()},
      signal:AbortSignal.timeout(20_000),
      redirect:'error'
    });
  } catch {
    throw error(502, GENERATION_ERROR, true);
  }
  let data;
  try {
    const bytes = await readResponse(response, MAX_API_BYTES, providerError(response.status));
    data = JSON.parse(bytes.toString('utf8').replace(/("(?:img_id|video_id)"\s*:\s*)(\d+)(?=\s*[,}])/g, '$1"$2"'));
  } catch {
    throw providerError(response.status);
  }
  if (!response.ok || data?.ErrCode !== 0 || !data.Resp) {
    throw providerError(response.status, data?.ErrCode);
  }
  return data.Resp;
}

async function downloadVideo(fetcher, resultURL) {
  const failure = error(502, DOWNLOAD_ERROR);
  let url = resultURL;
  try {
    const signal = AbortSignal.timeout(30_000);
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetcher(url, {signal, redirect:'manual'});
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!location) throw failure;
        url = providerMediaURL(new URL(location, url));
        continue;
      }
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (!response.ok || (type && type !== 'video/mp4' && type !== 'application/octet-stream')) {
        await response.body?.cancel();
        throw failure;
      }
      const bytes = await readResponse(response, MAX_VIDEO_BYTES, failure);
      if (bytes.length <= 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') throw failure;
      return bytes;
    }
  } catch {}
  throw failure;
}

export function createPixverseService({
  apiKey = process.env.PIXVERSE_API_KEY,
  fetcher = globalThis.fetch,
  wait = delay,
  clock = Date.now,
  accountDailyLimit = process.env.PIXVERSE_ACCOUNT_DAILY_LIMIT,
  dailyLimit = process.env.PIXVERSE_DAILY_LIMIT,
  parallelLimit = process.env.PIXVERSE_MAX_CONCURRENT
} = {}) {
  const key = apiKey?.trim();
  async function execute({type, bytes}) {
    const form = new FormData();
    form.append('image', new Blob([bytes], {type}), 'photo' + IMAGE_EXTENSIONS[type]);
    const image = await requestPixverse(fetcher, key, '/image/upload', {method:'POST', body:form});
    const imageId = providerId(image.img_id);
    const settings = {
      model:'v6', prompt:PROMPT, duration:4, quality:'720p',
      generate_audio_switch:false, generate_multi_clip_switch:false
    };
    const video = await requestPixverse(fetcher, key, '/video/img/generate', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:`{"img_id":${imageId},${JSON.stringify(settings).slice(1)}`
    });
    const videoId = providerId(video.video_id);
    const deadline = clock() + JOB_TIMEOUT;
    while (clock() < deadline) {
      await wait(POLL_INTERVAL);
      let result;
      try {
        result = await requestPixverse(fetcher, key, '/video/result/' + videoId);
      } catch (failure) {
        if (failure.retryable) continue;
        throw failure;
      }
      if (result.status === 5) continue;
      if (result.status === 7) throw error(422, MODERATION_ERROR);
      if (result.status !== 1) throw error(502, GENERATION_ERROR);
      return providerMediaURL(result.url);
    }
    throw error(504, 'PixVerse 영상 생성 시간이 길어지고 있어요. 관리자에게 문의해 주세요.');
  }

  const jobs = createMotionJobs({
    provider:'PixVerse', execute, download:url => downloadVideo(fetcher, url),
    clock, accountDailyLimit, dailyLimit, parallelLimit
  });
  return {
    ...jobs, available:Boolean(key),
    start(...args) {
      if (!key) throw error(503, SETUP_ERROR);
      return jobs.start(...args);
    }
  };
}
