import { randomInt, randomUUID } from 'node:crypto';
import { realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const ASSET_FOLDER = 'our-time-wan';
const SAVE_NODE = '13';
const POLL_INTERVAL = 4000;
const RENDER_TIMEOUT = 15 * 60_000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 16 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1920;
const MAX_VIDEO_EDGE = 544;
const MAX_VIDEO_PIXELS = 384 * 544;
const FRAME_MULTIPLE = 32;
const FRAME_COUNT = 73;
const FPS = 24;
const MODELS = {
  unet:'Wan2.2-TI2V-5B-Q4_K_S.gguf',
  clip:'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
  vae:'wan2.2_vae.safetensors'
};
const MOTION = 'Animate the source image as one continuous shot with a steady, locked camera. Keep the original composition, visual style, colors and lighting. Add only small movements that fit the scene, such as a gentle breeze or soft reflections. Where people appear, keep their faces, ages, clothing and positions consistent, with subtle blinking and breathing. Keep all visible heads, hands and feet in frame.';
const NEGATIVE_MOTION = 'colored blocks, corrupted frames, scrambled tiles, face warping, identity changes, invented people, cropped feet, distorted limbs, ghosting, double image, camera shake, cuts, text, collage, flicker';
const UNAVAILABLE = '이 PC의 ComfyUI Wan 서비스에 연결하지 못했어요.';
const FAILED = '이 PC에서 Wan 영상을 만들지 못했어요.';
const TIMED_OUT = 'Wan 영상 생성 시간이 길어져 작업을 종료했어요.';

function fail(status, message) {
  return Object.assign(new Error(message), {status});
}

function localOrigin(input) {
  let url;
  try { url = new URL(input); } catch { return null; }
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  return url.origin;
}

export function wanJpegDimensions(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_IMAGE_BYTES || bytes.length < 11 ||
      bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let offset = 2; offset + 3 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return null;
    // Every SOF frame marker contains the encoded dimensions before the component list.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8) return null;
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      if (!width || !height || Math.max(width, height) > MAX_IMAGE_EDGE) return null;
      return {width, height};
    }
    offset += length;
  }
  return null;
}

function videoSize(inputWidth, inputHeight) {
  const long = Math.max(inputWidth, inputHeight);
  const ratio = Math.min(inputWidth, inputHeight) / long;
  const stepDown = value => Math.floor(value / FRAME_MULTIPLE) * FRAME_MULTIPLE;
  const longEdge = stepDown(Math.min(MAX_VIDEO_EDGE, Math.sqrt(MAX_VIDEO_PIXELS / ratio)));
  const shortEdge = Math.max(FRAME_MULTIPLE, Math.min(
    stepDown(MAX_VIDEO_PIXELS / longEdge), Math.round(longEdge * ratio / FRAME_MULTIPLE) * FRAME_MULTIPLE
  ));
  return inputWidth >= inputHeight
    ? {width:longEdge, height:shortEdge}
    : {width:shortEdge, height:longEdge};
}

function buildWorkflow(imageName, jobId, inputWidth, inputHeight) {
  const node = (class_type, inputs) => ({class_type, inputs});
  const {width, height} = videoSize(inputWidth, inputHeight);
  const scale = Math.min(width / inputWidth, height / inputHeight);
  const scaledWidth = Math.max(1, Math.round(inputWidth * scale));
  const scaledHeight = Math.max(1, Math.round(inputHeight * scale));
  const marginX = width - scaledWidth, marginY = height - scaledHeight;
  const left = Math.floor(marginX / 2), top = Math.floor(marginY / 2);
  const startingImage = marginX || marginY ? '15' : '14';
  return {
    '1':node('UnetLoaderGGUF', {unet_name:MODELS.unet}),
    '2':node('CLIPLoader', {clip_name:MODELS.clip, type:'wan', device:'cpu'}),
    '3':node('VAELoader', {vae_name:MODELS.vae}),
    '4':node('LoadImage', {image:`${ASSET_FOLDER}/${imageName} [temp]`}),
    '5':node('CLIPTextEncode', {clip:['2', 0], text:MOTION}),
    '6':node('CLIPTextEncode', {clip:['2', 0], text:NEGATIVE_MOTION}),
    '8':node('ModelSamplingSD3', {model:['1', 0], shift:5}),
    '9':node('Wan22ImageToVideoLatent', {
      vae:['3', 0], width, height, length:FRAME_COUNT, batch_size:1, start_image:[startingImage, 0]
    }),
    '10':node('KSampler', {
      model:['8', 0], seed:randomInt(1, 2147483647), steps:24, cfg:4.8, sampler_name:'uni_pc',
      scheduler:'simple', positive:['5', 0], negative:['6', 0], latent_image:['9', 0], denoise:1
    }),
    '11':node('VAEDecodeTiled', {
      samples:['10', 0], vae:['3', 0], tile_size:320, overlap:64, temporal_size:36, temporal_overlap:8
    }),
    '12':node('CreateVideo', {images:['11', 0], fps:FPS}),
    [SAVE_NODE]:node('SaveVideo', {
      video:['12', 0], filename_prefix:`${ASSET_FOLDER}/${jobId}`, format:'auto'
    }),
    '14':node('ImageScale', {
      image:['4', 0], upscale_method:'lanczos', width:scaledWidth, height:scaledHeight, crop:'disabled'
    }),
    ...(startingImage === '15' ? {'15':node('ImagePadForOutpaint', {
      image:['14', 0], left, right:marginX - left, top, bottom:marginY - top, feathering:0
    })} : {})
  };
}

async function readBounded(response, limit) {
  if (!response.body) throw fail(502, FAILED);
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel().catch(() => {});
    throw fail(502, FAILED);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.length;
      if (length > limit) throw fail(502, FAILED);
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    throw fail(502, FAILED);
  } finally {
    reader.releaseLock();
  }
}

async function deleteOwnFile(directory, file) {
  if (!directory) return;
  try {
    const root = await realpath(directory);
    const scoped = await realpath(path.join(root, ASSET_FOLDER));
    if (path.relative(root, scoped) === ASSET_FOLDER) await unlink(path.join(scoped, file));
  } catch {
    // An absent or locked scratch file does not affect the result.
  }
}

export function createLocalWanClient({
  origin = 'http://127.0.0.1:8197',
  workDir,
  outputDir,
  fetcher = globalThis.fetch,
  wait = delay,
  clock = Date.now
} = {}) {
  const base = localOrigin(origin);
  const tempDir = workDir && path.isAbsolute(workDir) ? path.join(workDir, 'temp') : null;
  const resultsDir = outputDir && path.isAbsolute(outputDir) ? outputDir :
    tempDir && path.join(path.dirname(workDir), 'rendered');

  async function request(endpoint, options, timeout = 15_000) {
    if (!base) throw fail(503, UNAVAILABLE);
    try {
      return await fetcher(base + '/api' + endpoint, {
        ...options, redirect:'error', signal:AbortSignal.timeout(timeout)
      });
    } catch {
      throw fail(503, UNAVAILABLE);
    }
  }

  async function jsonResponse(response) {
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw fail(response.status >= 500 ? 503 : 502, FAILED);
    }
    try { return JSON.parse(await readBounded(response, 512 * 1024)); }
    catch { throw fail(502, FAILED); }
  }

  async function json(endpoint, options, timeout) {
    return jsonResponse(await request(endpoint, options, timeout));
  }

  async function available() {
    try {
      const requirements = [
        ['UnetLoaderGGUF', 'unet_name', MODELS.unet],
        ['CLIPLoader', 'clip_name', MODELS.clip],
        ['VAELoader', 'vae_name', MODELS.vae],
        ['Wan22ImageToVideoLatent'],
        ['SaveVideo']
      ];
      const checks = await Promise.all(requirements.map(async ([name, input, model]) => {
        const info = (await json('/object_info/' + name, undefined, 3000))?.[name];
        return Boolean(info && (!input || info.input?.required?.[input]?.[0]?.includes?.(model)));
      }));
      return checks.every(Boolean);
    } catch {
      return false;
    }
  }

  async function stopOwnJob(jobId) {
    try {
      const cancel = await json(`/jobs/${jobId}/cancel`, {method:'POST'}, 3000);
      for (let attempt = 0; attempt < 4; attempt++) {
        const response = await request('/jobs/' + jobId, undefined, 3000);
        if (response.status === 404) {
          await response.body?.cancel().catch(() => {});
          return cancel.cancelled === true;
        }
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          return false;
        }
        const entry = JSON.parse(await readBounded(response, 512 * 1024));
        if (['completed', 'failed', 'cancelled'].includes(entry?.status)) return true;
        await wait(1000);
      }
    } catch {}
    return false;
  }

  async function render({bytes, type, width, height}) {
    const image = wanJpegDimensions(bytes);
    if (type !== 'image/jpeg' || !image || width !== image.width || height !== image.height) {
      throw fail(415, 'Wan에 보낼 JPEG 사진의 크기나 형식을 확인해 주세요.');
    }
    const id = randomUUID();
    const filename = id + '.jpg';
    const resultName = id + '_00001_.mp4';
    let requested = false, finished = false;
    try {
      const form = new FormData();
      form.append('image', new Blob([bytes], {type}), filename);
      form.append('type', 'temp');
      form.append('subfolder', ASSET_FOLDER);
      const upload = await json('/upload/image', {method:'POST', body:form});
      if (upload?.name !== filename || upload.subfolder !== ASSET_FOLDER || upload.type !== 'temp') {
        throw fail(502, FAILED);
      }
      const workflow = buildWorkflow(filename, id, width, height);
      requested = true;
      const accepted = await request('/prompt', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({prompt:workflow, prompt_id:id})
      });
      // A complete validation reply confirms that the prompt never entered the queue.
      if (accepted.status === 400) requested = false;
      const submitted = await jsonResponse(accepted);
      if (submitted?.prompt_id !== id) throw fail(502, FAILED);

      const deadline = clock() + RENDER_TIMEOUT;
      while (clock() < deadline) {
        await wait(Math.min(POLL_INTERVAL, deadline - clock()));
        const remaining = deadline - clock();
        if (remaining <= 0) break;
        const history = await json('/history/' + id, undefined, Math.min(15_000, remaining));
        const entry = history?.[id];
        if (!entry) continue;
        finished = true;
        if (entry.status?.status_str !== 'success') throw fail(502, FAILED);
        const file = entry.outputs?.[SAVE_NODE]?.images?.find?.(item =>
          item?.filename === resultName && item.subfolder === ASSET_FOLDER && item.type === 'output'
        );
        if (!file) throw fail(502, FAILED);
        const query = new URLSearchParams({filename:resultName, subfolder:ASSET_FOLDER, type:'output'});
        const response = await request('/view?' + query, undefined, 30_000);
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw fail(502, FAILED);
        }
        const clip = await readBounded(response, MAX_VIDEO_BYTES);
        if (clip.length <= 12 || clip.toString('ascii', 4, 8) !== 'ftyp') throw fail(502, FAILED);
        return clip;
      }
      throw fail(504, TIMED_OUT);
    } finally {
      // A lost submission response can still leave a prompt running. Cancel only our ID
      // and leave scratch files in place if terminal state cannot be confirmed.
      if (!requested || finished || await stopOwnJob(id)) {
        await Promise.all([deleteOwnFile(tempDir, filename), deleteOwnFile(resultsDir, resultName)]);
      }
    }
  }

  return {available, render};
}
