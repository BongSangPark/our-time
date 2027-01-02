import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { BlobNotFoundError, del, get, head, issueSignedToken, presignUrl, put } from '@vercel/blob';

const PRIVATE = {access:'private'};
const IMAGE_EXTENSIONS = new Map([['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp']]);
const MAX_PHOTO = 10 * 1024 * 1024;
const MAX_VIDEO = 100 * 1024 * 1024;
const UPLOAD_TIME = 15 * 60_000;
const ORDER_ID = /^[a-f0-9]{24}$/;
const UPLOAD_ID = /^[a-f0-9]{20}$/;
const SESSION_SCOPE = /^[a-f0-9]{64}$/;
const STORED_FILE = /^(?:[a-f0-9]{20}\.(?:jpg|png|webp)|(?:preview|final)-[a-f0-9]{16,20}\.mp4)$/;

function fail(status, message) {
  throw Object.assign(new Error(message), {status});
}

function orderPrefix(orderId) {
  if (typeof orderId !== 'string' || !ORDER_ID.test(orderId)) fail(404, '주문을 찾을 수 없습니다.');
  return `memoryfilm/orders/${orderId}`;
}

function filePath(orderId, file) {
  if (typeof file !== 'string' || !STORED_FILE.test(file)) fail(404, '파일을 찾을 수 없습니다.');
  return `${orderPrefix(orderId)}/${file}`;
}

function stagedPath({orderId, scope, kind, uploadId}) {
  if (typeof scope !== 'string' || !SESSION_SCOPE.test(scope) ||
      typeof uploadId !== 'string' || !UPLOAD_ID.test(uploadId) ||
      !['photo', 'preview', 'final'].includes(kind)) {
    fail(400, '업로드 요청을 확인해 주세요.');
  }
  return `${orderPrefix(orderId)}/pending/${kind}/${scope}/${uploadId}`;
}

function mediaLimit(kind, type, size) {
  if (kind === 'photo' ? !IMAGE_EXTENSIONS.has(type) : type !== 'video/mp4') {
    fail(415, kind === 'photo' ? 'JPG, PNG, WebP 사진만 가능합니다.' : 'MP4 영상만 가능합니다.');
  }
  const limit = kind === 'photo' ? MAX_PHOTO : MAX_VIDEO;
  if (!Number.isSafeInteger(size) || size < 1 || size > limit) {
    fail(413, '파일 크기를 확인해 주세요.');
  }
  return limit;
}

async function metadata(pathname) {
  try {
    return await head(pathname);
  } catch (error) {
    if (error instanceof BlobNotFoundError) fail(404, '파일을 찾을 수 없습니다.');
    throw error;
  }
}

export async function beginOrderMedia({orderId, scope, kind, type, size}) {
  const uploadId = randomBytes(10).toString('hex');
  const pathname = stagedPath({orderId, scope, kind, uploadId});
  mediaLimit(kind, type, size);
  const validUntil = Date.now() + UPLOAD_TIME;
  const allowedContentTypes = [type];
  const maximumSizeInBytes = size;
  const token = await issueSignedToken({
    pathname, operations:['put'], validUntil, allowedContentTypes, maximumSizeInBytes
  });
  const {presignedUrl} = await presignUrl(token, {
    pathname, operation:'put', allowedContentTypes, maximumSizeInBytes,
    ttlDays:1, allowOverwrite:false, addRandomSuffix:false, cacheControlMaxAge:60
  });
  return {uploadId, url:presignedUrl, type};
}

export async function inspectOrderMedia(upload) {
  const pathname = stagedPath(upload);
  const meta = await metadata(pathname);
  const type = meta.contentType;
  const limit = mediaLimit(upload.kind, type, meta.size);
  const result = await get(pathname, {...PRIVATE, useCache:false});
  if (!result?.stream) fail(404, '업로드한 파일을 찾을 수 없습니다.');
  const etag = result.blob.etag;
  if (!etag || etag !== meta.etag) {
    await result.stream.cancel();
    fail(409, '업로드한 파일이 변경되었습니다. 다시 올려 주세요.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of result.stream) {
    size += chunk.byteLength;
    if (size > limit) fail(413, '파일 크기를 확인해 주세요.');
    chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  }
  if (size !== meta.size) fail(409, '파일 업로드가 끝나지 않았습니다. 다시 올려 주세요.');
  return {bytes:Buffer.concat(chunks, size), type};
}

export async function commitOrderMedia(upload) {
  stagedPath(upload);
  const expectedFile = upload.kind === 'photo'
    ? `${upload.uploadId}.${IMAGE_EXTENSIONS.get(upload.type)}`
    : `${upload.kind}-${upload.uploadId}.mp4`;
  if (upload.file !== expectedFile || !Buffer.isBuffer(upload.bytes)) fail(409, '업로드한 파일을 확인해 주세요.');
  return importOrderMedia(upload.orderId,upload.file,upload.type,upload.bytes);
}

export async function removeOrderMedia(orderId, file) {
  return del(filePath(orderId, file));
}

export async function importOrderMedia(orderId, file, type, bytes) {
  const pathname = filePath(orderId, file);
  const previous = await head(pathname).catch(error => {
    if (error instanceof BlobNotFoundError) return null;
    throw error;
  });
  if (previous) {
    if (previous.size !== bytes.length || previous.contentType !== type) fail(409, '저장된 파일이 이 자료와 다릅니다.');
    const saved = await get(pathname, {...PRIVATE,useCache:false});
    if (!saved?.stream) fail(404,'저장된 파일을 확인하지 못했습니다.');
    const digest = createHash('sha256');
    for await (const chunk of saved.stream) digest.update(chunk);
    if (digest.digest('hex') !== createHash('sha256').update(bytes).digest('hex')) {
      fail(409,'저장된 파일이 이 자료와 다릅니다.');
    }
    return;
  }
  await put(pathname, bytes, {...PRIVATE, contentType:type, allowOverwrite:false, cacheControlMaxAge:60});
}

function mediaRange(header, size) {
  if (header === undefined) return null;
  const range = typeof header === 'string' && header.match(/^bytes=(\d*)-(\d*)$/);
  if (!range || (!range[1] && !range[2])) return false;
  const first = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const last = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first > last || first >= size) return false;
  return {first, last};
}

export async function serveOrderMedia(req, res, {orderId, file, type}) {
  const pathname = filePath(orderId, file);
  const {size} = await metadata(pathname);
  const range = mediaRange(req.headers.range, size);
  res.setHeader('Content-Type', type);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (range === false) {
    res.writeHead(416, {'Content-Range':`bytes */${size}`});
    return res.end();
  }
  const contentRange = range ? `bytes ${range.first}-${range.last}/${size}` : null;
  const length = range ? range.last - range.first + 1 : size;
  const responseHeaders = {'Content-Length':length};
  if (contentRange) responseHeaders['Content-Range'] = contentRange;
  if (req.method === 'HEAD') {
    res.writeHead(range ? 206 : 200, responseHeaders);
    return res.end();
  }
  const options = range ? {...PRIVATE, headers:{Range:`bytes=${range.first}-${range.last}`}} : PRIVATE;
  const result = await get(pathname, options);
  if (!result?.stream) fail(404, '파일을 찾을 수 없습니다.');
  if (range && result.headers.get('content-range') !== contentRange) {
    await result.stream.cancel();
    fail(502, '영상의 재생 위치를 불러오지 못했습니다.');
  }
  res.writeHead(range ? 206 : 200, responseHeaders);
  res.flushHeaders();
  await pipeline(Readable.fromWeb(result.stream), res);
}
