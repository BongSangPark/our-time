const POLL_INTERVAL_MS = 4000;
const IMAGE_LONG_EDGE = 1920;
const unavailable = "사진 영상 서비스에 연결하지 못했어요. 다시 시도해 주세요.";

class MotionError extends Error {
  constructor(message, {status = 0, terminal = false} = {}) {
    super(message);
    this.status = status;
    this.terminal = terminal;
  }
}

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {cache:"no-store", ...options});
  } catch {
    options.signal?.throwIfAborted();
    throw new MotionError(unavailable);
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new MotionError(data.error || unavailable, {status:response.status});
  }
  return response;
}

export async function motionAvailability() {
  const response = await request("./api/motion");
  return response.json();
}

async function stillImage(image) {
  const scale = Math.min(1, IMAGE_LONG_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext("2d", {alpha:false});
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  // Encode only the visible image, stripping location metadata and any attached recording.
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .94));
  if (!blob) throw new MotionError("영상으로 만들 사진을 준비하지 못했어요.", {status:422, terminal:true});
  return {blob, width:canvas.width, height:canvas.height};
}

function waitToPoll(signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, POLL_INTERVAL_MS);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, {once:true});
  });
}

export async function createPhotoMotion(image, job, signal) {
  const local = job.provider === "wan";
  const endpoint = local ? "./api/wan" : "./api/pixverse";
  let status = "pending";
  if (!job.id) {
    const {blob, width, height} = await stillImage(image);
    signal.throwIfAborted();
    const headers = {"Content-Type":blob.type, "X-MF-Request":"1", "X-MF-Job":job.key};
    if (local) {
      headers["X-MF-Image-Width"] = String(width);
      headers["X-MF-Image-Height"] = String(height);
    }
    if (!local || job.remote) headers["X-MF-Consent"] = "1";
    const response = await request(endpoint, {
      method:"POST", signal, body:blob, headers
    });
    const created = await response.json();
    if (typeof created.jobId !== "string" || !created.jobId) throw new MotionError(unavailable);
    job.id = created.jobId;
    status = created.status;
  }

  const path = endpoint + "/" + encodeURIComponent(job.id);
  const deadline = performance.now() + (local ? 20 : 10) * 60_000;
  while (true) {
    if (status === "ready") return (await request(path + "/video", {signal})).blob();
    if (performance.now() >= deadline) {
      throw new MotionError("영상 생성 시간이 길어지고 있어요. 다시 누르면 진행 중인 영상을 이어서 확인해요.");
    }
    if (status !== "failed") await waitToPoll(signal);
    const response = await request(path, {signal});
    const result = await response.json();
    if (result.status === "failed") {
      throw new MotionError(result.message || "이 사진을 영상으로 만들지 못했어요.",
        {status:result.statusCode || 502, terminal:true});
    }
    status = result.status;
  }
}
