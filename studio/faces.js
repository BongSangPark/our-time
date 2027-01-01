const assets = new URL("./vendor/faces/", import.meta.url);
const maxAnalysisEdge = 768;
const wholeFrame = { left: 0, top: 0, right: 1, bottom: 1 };
const photoRegions = [
  wholeFrame,
  { left: 0, top: 0, right: 0.6, bottom: 0.6 },
  { left: 0.4, top: 0, right: 1, bottom: 0.6 },
  { left: 0, top: 0.4, right: 0.6, bottom: 1 },
  { left: 0.4, top: 0.4, right: 1, bottom: 1 },
];
const tileEdgeMargin = 0.02;
const photoResults = new WeakMap();
const motionResults = new WeakMap();
let detectorPromise;
let analysisCanvas;

async function createDetector() {
  if (typeof WebAssembly !== "object" || typeof document === "undefined") return null;
  const { FaceDetector, FilesetResolver } = await import("./vendor/faces/vision_bundle.mjs");
  const fileset = await FilesetResolver.forVisionTasks(new URL("wasm", assets).href);
  return FaceDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: new URL("blaze_face_short_range.tflite", assets).href, delegate: "CPU" },
    runningMode: "IMAGE",
  });
}

function loadDetector() {
  detectorPromise ??= createDetector().catch(() => null);
  return detectorPromise;
}

function boxesInFrame(detector, source, sourceWidth, sourceHeight, region = wholeFrame) {
  if (!(sourceWidth > 0 && sourceHeight > 0)) return null;
  const regionWidth = region.right - region.left;
  const regionHeight = region.bottom - region.top;
  const cropWidth = sourceWidth * regionWidth;
  const cropHeight = sourceHeight * regionHeight;
  const scale = Math.min(1, maxAnalysisEdge / Math.max(cropWidth, cropHeight));
  const width = Math.max(1, Math.round(cropWidth * scale));
  const height = Math.max(1, Math.round(cropHeight * scale));
  analysisCanvas ??= document.createElement("canvas");
  analysisCanvas.width = width;
  analysisCanvas.height = height;
  const ctx = analysisCanvas.getContext("2d", { alpha: false });
  if (!ctx) return null;
  ctx.drawImage(source, sourceWidth * region.left, sourceHeight * region.top, cropWidth, cropHeight, 0, 0, width, height);
  const boxes = [];
  for (const { boundingBox } of detector.detect(analysisCanvas).detections) {
    if (!boundingBox) continue;
    const left = Math.max(0, boundingBox.originX / width);
    const top = Math.max(0, boundingBox.originY / height);
    const right = Math.min(1, (boundingBox.originX + boundingBox.width) / width);
    const bottom = Math.min(1, (boundingBox.originY + boundingBox.height) / height);
    if (!(right > left && bottom > top)) continue;
    // Ignore fragments at internal crop edges. The overlapping tile covers the seam.
    if ((region.left > 0 && left < tileEdgeMargin) || (region.right < 1 && right > 1 - tileEdgeMargin) ||
        (region.top > 0 && top < tileEdgeMargin) || (region.bottom < 1 && bottom > 1 - tileEdgeMargin)) continue;
    boxes.push({
      x: region.left + left * regionWidth,
      y: region.top + top * regionHeight,
      width: (right - left) * regionWidth,
      height: (bottom - top) * regionHeight,
    });
  }
  return boxes;
}

function mergePhotoBox(boxes, box) {
  const duplicate = boxes.find(other => {
    const overlapWidth = Math.min(other.x + other.width, box.x + box.width) - Math.max(other.x, box.x);
    const overlapHeight = Math.min(other.y + other.height, box.y + box.height) - Math.max(other.y, box.y);
    const smallerArea = Math.min(box.width * box.height, other.width * other.height);
    return overlapWidth > 0 && overlapHeight > 0 && overlapWidth * overlapHeight > smallerArea * 0.5;
  });
  if (!duplicate) {
    boxes.push(box);
    return;
  }
  const x = Math.min(duplicate.x, box.x);
  const y = Math.min(duplicate.y, box.y);
  const right = Math.max(duplicate.x + duplicate.width, box.x + box.width);
  const bottom = Math.max(duplicate.y + duplicate.height, box.y + box.height);
  Object.assign(duplicate, { x, y, width: right - x, height: bottom - y });
}

function regionsForPhoto(width, height) {
  const ratio = Math.max(width, height) / Math.min(width, height);
  if (ratio <= 1.8) return photoRegions;
  const span = Math.max(0.36, 1 / ratio);
  const center = (1 - span) / 2;
  const strips = [0, center, 2 * center].map(offset => width > height
    ? { ...wholeFrame, left:offset, right:offset + span }
    : { ...wholeFrame, top:offset, bottom:offset + span });
  return [wholeFrame, ...strips];
}

function detectOnce(cache, source, detect) {
  if (!source || typeof source !== "object") return Promise.resolve(null);
  if (!cache.has(source)) cache.set(source, detect().catch(() => null));
  return cache.get(source);
}

export function detectPhotoFaces(image) {
  return detectOnce(photoResults, image, async () => {
    const width = image.naturalWidth ?? image.width;
    const height = image.naturalHeight ?? image.height;
    if (!(width > 0 && height > 0)) return null;
    const detector = await loadDetector();
    if (!detector) return null;
    const boxes = [];
    for (const region of regionsForPhoto(width, height)) {
      const regionBoxes = boxesInFrame(detector, image, width, height, region);
      if (!regionBoxes) return null;
      for (const box of regionBoxes) mergePhotoBox(boxes, box);
    }
    return boxes;
  });
}

function waitForFrame(video, event, prepare, ready, timeoutMs) {
  return new Promise(resolve => {
    const finish = success => {
      clearTimeout(timeout);
      video.removeEventListener(event, onReady);
      video.removeEventListener("error", onError);
      resolve(success);
    };
    const onReady = () => { if (ready()) finish(true); };
    const onError = () => finish(false);
    const timeout = setTimeout(onError, timeoutMs);
    video.addEventListener(event, onReady);
    video.addEventListener("error", onError);
    try {
      prepare();
      onReady();
    } catch {
      finish(false);
    }
  });
}

export function detectMotionFaces(motion) {
  return detectOnce(motionResults, motion, async () => {
    if (!motion.url?.startsWith("blob:") || !(motion.length > 0)) return null;
    const detector = await loadDetector();
    if (!detector) return null;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    const hasFrame = () => !video.seeking && video.readyState >= 2;
    try {
      const loaded = await waitForFrame(video, "loadeddata", () => { video.src = motion.url; }, hasFrame, 4000);
      if (!loaded || !Number.isFinite(video.duration)) return null;
      const start = Math.max(0, motion.start ?? 0);
      const duration = Math.min(motion.length, video.duration - start);
      if (!(duration > 0)) return null;
      // Keep a frame on either side of the midpoint and stay inside the playable interval.
      const end = start + duration - Math.min(1 / 30, duration / 4);
      const boxes = [];
      for (const time of [start, (start + end) / 2, end]) {
        if (!hasFrame() || Math.abs(video.currentTime - time) > 0.015) {
          const seeked = await waitForFrame(video, "seeked", () => { video.currentTime = time; }, hasFrame, 1500);
          if (!seeked) return null;
        }
        const frameBoxes = boxesInFrame(detector, video, video.videoWidth, video.videoHeight);
        if (!frameBoxes) return null;
        boxes.push(...frameBoxes);
      }
      return boxes;
    } finally {
      video.removeAttribute("src");
      video.load();
    }
  });
}
