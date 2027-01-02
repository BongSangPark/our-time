const W=1280,H=720;
export const CHAPTERS=["어린 시절","만남과 사랑","함께한 가족","여행과 추억","오늘 그리고 내일"];
const COLORS=["#c67b4f","#ce7897","#56a28c","#5d95cd","#c9993f"];
const PASTELS=[["#fff8e8","#ffd9bb"],["#fff1f7","#fbd8e8"],["#f0fff6","#d2f3e3"],["#f0f9ff","#d4e9ff"],["#fffae9","#ffe0ae"]];
export const FILM_FPS = 30;
const OUTPUT_SHORT_EDGE = 1080;
const OUTPUT_LONG_EDGE = 1920;
const OUTPUT_BITRATE = 16_000_000;
const WAN_TAIL_GUARD = .35;

export function sizeFilmCanvas(canvas, photos) {
  const portrait = photos.filter(({img, motion}) =>
    (motion?.height ?? img.naturalHeight) > (motion?.width ?? img.naturalWidth)
  ).length > photos.length / 2;
  canvas.width = portrait ? OUTPUT_SHORT_EDGE : OUTPUT_LONG_EDGE;
  canvas.height = portrait ? OUTPUT_LONG_EDGE : OUTPUT_SHORT_EDGE;
}

function mutedVideo() {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  return video;
}

function releaseVideo(video) {
  video.pause();
  video.removeAttribute("src");
  video.load();
}

export async function loadMotionClip({clips, shutter}) {
  for (const clip of clips) {
    const url = URL.createObjectURL(clip);
    const video = mutedVideo();
    const usable = await new Promise(resolve => {
      const done = result => {
        clearTimeout(timer);
        video.onloadeddata = video.onerror = null;
        resolve(result);
      };
      const timer = setTimeout(() => done(false), 5000);
      video.onloadeddata = () => done(
        video.videoWidth > 0 && video.videoHeight > 0 && Number.isFinite(video.duration) && video.duration > 0
      );
      video.onerror = () => done(false);
      video.src = url;
    });
    const { videoWidth:width, videoHeight:height, duration } = video;
    releaseVideo(video);
    if (usable) {
      const length = shutter > 0 && shutter < duration ? Math.min(duration, shutter + 0.7) : duration;
      return {url, blob:clip, width, height, length};
    }
    URL.revokeObjectURL(url);
  }
  return null;
}

function motionClock(segment, fps = FILM_FPS) {
  const speed = segment.motionRate;
  const rate = Number.isFinite(speed) && speed >= .25 && speed <= 4 ? speed : 1;
  const {length, source} = segment.motion;
  // Wan can drift in its final frames. Keep the source clip and hold an earlier frame in the film.
  const playable = source === "wan" ? length - Math.min(WAN_TAIL_GUARD, length * .2) : length;
  const sourceDuration = Math.min(segment.seconds * rate, playable);
  return {rate, lastFrame:Math.max(0, sourceDuration - 1 / fps)};
}

function motionStillTime(seg) {
  if (!seg.motion || !(seg.caption || seg.voice || seg.aiNarration)) return Infinity;
  const {rate, lastFrame} = motionClock(seg);
  if (seg.seconds - seg.motion.length / rate < .6) return Infinity;
  return lastFrame / rate;
}

export class FilmClips {
  constructor(onFrame = () => {}) {
    this.onFrame = onFrame;
    this.slots = new Map();
    this.active = null;
  }

  preload(motion) {
    if (!motion || this.slots.has(motion)) return;
    const video = mutedVideo();
    const slot = {video, playRequest:null, lastSync:0};
    const ready = () => {
      if (this.active === motion) this.onFrame();
    };
    video.onloadeddata = video.onseeked = ready;
    this.slots.set(motion, slot);
    video.src = motion.url;
  }

  pause() {
    const slot = this.slots.get(this.active);
    if (!slot?.playRequest) return;
    slot.playRequest = null;
    slot.video.pause();
  }

  get buffering() {
    const video = this.slots.get(this.active)?.video;
    return Boolean(video && video.readyState < 2);
  }

  clear() {
    for (const {video} of this.slots.values()) releaseVideo(video);
    this.slots.clear();
    this.active = null;
  }

  frame(segments, position, playing) {
    const motion = position.offset < motionStillTime(position.seg) ? position.seg.motion : null;
    const upcoming = segments.slice(position.index + 1).find(({motion}) => motion)?.motion;
    if (this.active !== motion) this.pause();
    for (const [source, {video}] of this.slots) {
      if (source === motion || source === upcoming) continue;
      releaseVideo(video);
      this.slots.delete(source);
    }
    this.active = motion;
    this.preload(motion);
    this.preload(upcoming);
    if (!motion) return null;
    const slot = this.slots.get(motion);
    const {video} = slot;
    if (video.readyState < 1) return null;
    const {rate, lastFrame} = motionClock(position.seg);
    const sourceTime = position.offset * rate;
    const offset = Math.min(sourceTime, lastFrame);
    const play = playing && sourceTime < lastFrame;
    if (video.playbackRate !== rate) video.playbackRate = rate;
    if (!play) this.pause();
    const starting = play && !slot.playRequest;
    const drift = Math.abs(video.currentTime - offset);
    const adjustTime = starting || !play
      ? drift > 0.025
      : video.readyState >= 3 && drift > 0.3 && offset - slot.lastSync >= 0.5;
    if (!video.seeking && adjustTime) {
      video.currentTime = offset;
      slot.lastSync = offset;
    }
    if (starting) {
      // Queue playback during the first seek instead of chasing a moving time before playing.
      slot.lastSync = offset;
      const request = video.play();
      slot.playRequest = request;
      request.catch(() => {
        if (slot.playRequest === request) slot.playRequest = null;
      });
    }
    return video.readyState >= 2 ? video : null;
  }
}
function paletteIndex(chapter = 0) { return Math.max(0, Math.min(COLORS.length - 1, chapter)); }
function pastel(ctx,chapter=0,width=W,height=H){const colors=PASTELS[paletteIndex(chapter)];const g=ctx.createLinearGradient(0,0,width,height);g.addColorStop(0,colors[0]);g.addColorStop(1,colors[1]);ctx.fillStyle=g;ctx.fillRect(0,0,width,height)}
const fmt=s=>Math.floor(s/60)+":"+String(Math.floor(s%60)).padStart(2,"0");
export {fmt};
const toLines=(ctx,t,max)=>{let out=[],line="";for(const word of String(t||"").split(/\s+/)){for(const ch of word){if(ctx.measureText(line+ch).width>max){out.push(line);line=""}line+=ch}if(line)line+=" "}if(line)out.push(line.trim());return out};
function imageCover(ctx,img,x,y,w,h,zoom=1){const iw=img.naturalWidth||img.width,ih=img.naturalHeight||img.height;if(!iw||!ih)return;const r=Math.max(w/iw,h/ih)*zoom;ctx.drawImage(img,x+(w-iw*r)/2,y+(h-ih*r)/2,iw*r,ih*r)}
function bg(ctx,col){ctx.fillStyle=col;ctx.fillRect(0,0,W,H)}
function photoFrame(image, video) {
  if (video && (video.readyState === undefined || video.readyState >= 2)) {
    const width = video.videoWidth ?? video.width;
    const height = video.videoHeight ?? video.height;
    if (width > 0 && height > 0) return {image:video, width, height};
  }
  const width = image?.naturalWidth;
  const height = image?.naturalHeight;
  return width > 0 && height > 0 ? {image, width, height} : null;
}

const FACE_PADDING = .12;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function faceBounds(faces) {
  if (!Array.isArray(faces)) return null;
  let left = 1, top = 1, right = 0, bottom = 0;
  let paddedLeft = 1, paddedTop = 1, paddedRight = 0, paddedBottom = 0;
  for (const face of faces) {
    if (!face) continue;
    const {x, y, width, height} = face;
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    const x1 = clamp(x, 0, 1), y1 = clamp(y, 0, 1);
    const x2 = clamp(x + width, 0, 1), y2 = clamp(y + height, 0, 1);
    if (x2 <= x1 || y2 <= y1) continue;
    const padX = (x2 - x1) * FACE_PADDING, padY = (y2 - y1) * FACE_PADDING;
    left = Math.min(left, x1);
    top = Math.min(top, y1);
    right = Math.max(right, x2);
    bottom = Math.max(bottom, y2);
    paddedLeft = Math.min(paddedLeft, Math.max(0, x1 - padX));
    paddedTop = Math.min(paddedTop, Math.max(0, y1 - padY));
    paddedRight = Math.max(paddedRight, Math.min(1, x2 + padX));
    paddedBottom = Math.max(paddedBottom, Math.min(1, y2 + padY));
  }
  return left < right ? {left, top, right, bottom, paddedLeft, paddedTop, paddedRight, paddedBottom} : null;
}

export function faceSafeAspectRange(sourceWidth, sourceHeight, faces) {
  const bounds = faceBounds(faces);
  if (!bounds || ![sourceWidth, sourceHeight].every(value => Number.isFinite(value) && value > 0)) {
    return {min:0, max:Infinity};
  }
  const aspect = sourceWidth / sourceHeight;
  return {
    min:aspect * (bounds.paddedRight - bounds.paddedLeft),
    max:aspect / (bounds.paddedBottom - bounds.paddedTop)
  };
}

function faceAwareOffset(imageSize, visibleSize, start, end, paddedStart, paddedEnd) {
  const last = Math.max(0, imageSize - visibleSize);
  const center = last / 2;
  const paddedMin = Math.max(0, paddedEnd * imageSize - visibleSize);
  const paddedMax = Math.min(last, paddedStart * imageSize);
  if (paddedMin <= paddedMax) return clamp(center, paddedMin, paddedMax);
  const faceMin = Math.max(0, end * imageSize - visibleSize);
  const faceMax = Math.min(last, start * imageSize);
  const faceCenter = ((start + end) * imageSize - visibleSize) / 2;
  if (faceMin <= faceMax) return clamp(faceCenter, faceMin, faceMax);
  // The target aspect is too narrow or too short for this group; center it in the visible region.
  return clamp(faceCenter, 0, last);
}

export function photoCoverBounds(sourceWidth, sourceHeight, targetWidth, targetHeight, faces) {
  if (![sourceWidth, sourceHeight, targetWidth, targetHeight].every(value => Number.isFinite(value) && value > 0)) {
    return null;
  }
  const scale = Math.max(targetWidth / sourceWidth, targetHeight / sourceHeight);
  const width = sourceWidth * scale, height = sourceHeight * scale;
  const bounds = faceBounds(faces);
  if (!bounds) return {x:(targetWidth - width) / 2, y:(targetHeight - height) / 2, width, height, fitsFaces:true};
  const x = -faceAwareOffset(width, targetWidth, bounds.left, bounds.right, bounds.paddedLeft, bounds.paddedRight);
  const y = -faceAwareOffset(height, targetHeight, bounds.top, bounds.bottom, bounds.paddedTop, bounds.paddedBottom);
  const fitsFaces = (bounds.right - bounds.left) * width <= targetWidth + 1e-6 &&
    (bounds.bottom - bounds.top) * height <= targetHeight + 1e-6;
  return {x, y, width, height, fitsFaces};
}

function drawPhotoFrame(ctx, picture, faces, width, height) {
  const crop = photoCoverBounds(picture.width, picture.height, width, height, faces);
  if (!crop) return;
  if (crop.fitsFaces) {
    ctx.drawImage(picture.image, crop.x, crop.y, crop.width, crop.height);
    return;
  }

  // A fixed movie frame cannot fill every aspect ratio without losing widely spaced faces.
  const {min, max} = faceSafeAspectRange(picture.width, picture.height, faces);
  const aspect = clamp(width / height, min, max);
  const safeWidth = Math.min(width, height * aspect);
  const safeHeight = Math.min(height, width / aspect);
  const left = (width - safeWidth) / 2, top = (height - safeHeight) / 2;
  const safeCrop = photoCoverBounds(picture.width, picture.height, safeWidth, safeHeight, faces);
  ctx.fillStyle = "#252820";
  ctx.fillRect(0, 0, width, top);
  ctx.fillRect(0, top + safeHeight, width, top);
  ctx.fillRect(0, top, left, safeHeight);
  ctx.fillRect(left + safeWidth, top, left, safeHeight);
  ctx.save();
  try {
    ctx.beginPath();
    ctx.rect(left, top, safeWidth, safeHeight);
    ctx.clip();
    ctx.drawImage(picture.image, left + safeCrop.x, top + safeCrop.y, safeCrop.width, safeCrop.height);
  } finally {
    ctx.restore();
  }
}

export function drawPhotoPreview(ctx, segment, offset = 0, video = null) {
  if (segment?.type !== "photo") return false;
  const {width, height} = ctx.canvas;
  if (!width || !height) return false;
  const scale = Math.min(width, height) / H;
  ctx.save();
  try {
    ctx.scale(scale, scale);
    ctx.imageSmoothingQuality = "high";
    photoCard(ctx, segment, offset, video, width / scale, height / scale);
  } finally {
    ctx.restore();
  }
  return true;
}

const photoCaptionLayouts = new WeakMap();
function photoCaptionLayout(ctx, seg, width, height, inset) {
  const cached = photoCaptionLayouts.get(seg);
  if (cached?.width === width && cached.height === height && cached.caption === seg.caption) return cached;

  const regularSize = height > width ? 28 : 34;
  const textWidth = width - inset * 2;
  const idealHeight = height * .26;
  let layout;
  for (const factor of [1, .9, .8, .72]) {
    const size = Math.round(regularSize * factor);
    const font = cardFont(size);
    ctx.font = font;
    const lines = toLines(ctx, seg.caption, textWidth);
    const leading = size + 10;
    layout = {width, height, caption:seg.caption, size, font, lines, leading};
    if (lines.length * leading <= idealHeight) break;
  }
  photoCaptionLayouts.set(seg, layout);
  return layout;
}

function photoCard(ctx, seg, offset, video, width, height) {
  const backdrop = ctx.createLinearGradient(0, 0, width, height);
  backdrop.addColorStop(0, "#302a23");
  backdrop.addColorStop(1, "#252820");
  ctx.fillStyle = backdrop;
  ctx.fillRect(0, 0, width, height);

  const motionFrame = offset < motionStillTime(seg) ? video : null;
  const picture = photoFrame(seg.image, motionFrame);
  if (picture) {
    const faces = picture.image === motionFrame ? seg.motionFaces ?? seg.faces : seg.faces;
    drawPhotoFrame(ctx, picture, faces, width, height);
  }

  const portrait = height > width;
  const inset = portrait ? 34 : 56;
  const chapter = seg.chapterName ?? CHAPTERS[seg.chapter];
  if (chapter) {
    const heading = "CHAPTER " + String((seg.chapter ?? 0) + 1).padStart(2, "0") + "  ·  " + chapter;
    ctx.font = "bold 20px 'Malgun Gothic', sans-serif";
    ctx.fillStyle = "rgba(18,22,17,.78)";
    ctx.fillRect(inset - 10, inset - 8, Math.min(width - inset * 2 + 20, ctx.measureText(heading).width + 20), 36);
    ctx.fillStyle = "#fffaf0";
    ctx.fillText(heading, inset, inset + 17, width - inset * 2);
  }

  if (seg.caption || seg.year || seg.voice || seg.aiNarration) {
    const {size, font, lines, leading} = photoCaptionLayout(ctx, seg, width, height, inset);
    const hasVoice = Boolean(seg.voice || seg.aiNarration);
    const baseline = height - inset - (hasVoice ? 21 : 0);
    const top = baseline - Math.max(0, lines.length - 1) * leading;
    const date = lines.length ? top - leading : top;
    const textTop = seg.year ? date - 20 : lines.length ? top - size : height - inset - 14;
    const fadeTop = Math.max(0, textTop - 44);
    const gradient = ctx.createLinearGradient(0, fadeTop, 0, height);
    gradient.addColorStop(0, "transparent");
    gradient.addColorStop(Math.max(0, textTop - fadeTop) / (height - fadeTop), "rgba(15,19,14,.68)");
    gradient.addColorStop(1, "rgba(15,19,14,.90)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, fadeTop, width, height - fadeTop);
    ctx.font = font;
    ctx.fillStyle = "#fffaf0";
    lines.forEach((line, index) => ctx.fillText(line, inset, top + leading * index));
    if (seg.year) {
      ctx.font = "20px 'Malgun Gothic', sans-serif";
      ctx.fillStyle = "#f1d8ae";
      ctx.fillText(seg.year, inset, date);
    }
    if (hasVoice) {
      ctx.font = "14px 'Malgun Gothic', sans-serif";
      ctx.fillStyle = "#f1d8ae";
      ctx.fillText("AI 생성 내레이션", inset, height - inset);
    }
  }
}
const titleLayouts = new WeakMap();
const quizLayouts = new WeakMap();
const cardFont = size => `bold ${size}px 'Malgun Gothic', 'Apple SD Gothic Neo', sans-serif`;

function fitCardLine(ctx, text, size, maxWidth) {
  ctx.font = cardFont(size);
  const measuredWidth = ctx.measureText(text).width;
  if (measuredWidth <= maxWidth) return size;
  const fittedSize = Math.max(1, Math.floor(size * maxWidth / measuredWidth));
  ctx.font = cardFont(fittedSize);
  return fittedSize;
}

function wrapCardText(ctx, text, maxWidth) {
  const lines = [];
  for (const word of text.trim().split(/\s+/)) {
    const joined = lines.length ? lines.at(-1) + " " + word : word;
    if (lines.length && ctx.measureText(joined).width <= maxWidth) lines[lines.length - 1] = joined;
    else lines.push(...toLines(ctx, word, maxWidth));
  }
  return lines;
}

function filmTitleLayout(ctx, seg, width, height) {
  const {kicker, title, subtitle} = seg;
  const cached = titleLayouts.get(seg);
  if (cached?.width === width && cached.height === height &&
      cached.kicker === kicker && cached.title === title && cached.subtitle === subtitle) return cached;

  const portrait = height > width;
  const inset = portrait ? 56 : 76;
  const hasChapterDate = kicker?.startsWith("CHAPTER ") && /^\d{4}/.test(subtitle ?? "");
  const subtitleSize = hasChapterDate ? (portrait ? 46 : 50) : (portrait ? 55 : 60);
  const blocks = [
    { text:kicker || "OUR MEMORY FILM", size:portrait ? 32 : 40, kicker:true, color:"#74452d" },
    { text:title?.trim().replace(/\s+/g, " "), size:portrait ? 83 : 88, title:true, color:"#38251f" },
    { text:subtitle, size:subtitleSize, subtitle:true, color:"#3c2921" }
  ].filter(({text}) => text?.trim());
  let layout;
  for (const scale of [1, .9, .8, .7, .6]) {
    const gap = Math.round((portrait ? 32 : 28) * scale);
    const padding = Math.round(18 * scale);
    const styled = blocks.map(block => {
      let size = Math.round(block.size * scale);
      const maxWidth = width - inset * 2 - (block.subtitle ? padding * 4 : 0);
      if (block.title) size = fitCardLine(ctx, block.text, size, maxWidth);
      else ctx.font = block.kicker ? `bold ${size}px Arial` : cardFont(size);
      const font = ctx.font;
      const lines = block.title ? [block.text] : wrapCardText(ctx, block.text, maxWidth);
      const leading = Math.ceil(size * 1.22);
      const contentHeight = leading * lines.length;
      const panelWidth = block.subtitle ? Math.max(...lines.map(line => ctx.measureText(line).width)) + padding * 4 : 0;
      return { ...block, font, lines, maxWidth, leading, panelWidth, height:contentHeight + (block.subtitle ? padding * 2 : 0) };
    });
    const total = styled.reduce((sum, block) => sum + block.height, 0) + gap * (styled.length - 1);
    layout = {width, height, kicker, title, subtitle, styled, gap, padding, top:(height - total) / 2};
    if (total <= height - inset * 2) break;
  }
  titleLayouts.set(seg, layout);
  return layout;
}

function titleCard(ctx, seg, time, width, height) {
  pastel(ctx, seg.chapter, width, height);
  if (seg.image) {
    ctx.save();
    ctx.globalAlpha = .12;
    imageCover(ctx, seg.image, 0, 0, width, height, 1 + Math.min(.04, time * .005));
    ctx.restore();
  }
  const border = Math.round(Math.min(width, height) * .058);
  ctx.strokeStyle = "#e5bda5";
  ctx.lineWidth = 2;
  ctx.strokeRect(border, border, width - border * 2, height - border * 2);
  ctx.textAlign = "center";
  ctx.textBaseline = "top";

  const {styled, gap, padding, top} = filmTitleLayout(ctx, seg, width, height);
  const iconSize = Math.min(112, Math.floor(top - border - 40));
  if (seg.icon?.naturalWidth && seg.icon.naturalHeight && iconSize >= 32) {
    const x = (width - iconSize) / 2;
    const y = top - iconSize - 23;
    ctx.save();
    ctx.fillStyle = "#fff6e6";
    ctx.beginPath();
    ctx.roundRect(x - 4, y - 4, iconSize + 8, iconSize + 8, 16);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(x, y, iconSize, iconSize, 12);
    ctx.clip();
    ctx.drawImage(seg.icon, x, y, iconSize, iconSize);
    ctx.restore();
  }
  let y = top;
  for (const block of styled) {
    if (block.subtitle) {
      ctx.fillStyle = "#fff6e6";
      ctx.beginPath();
      ctx.roundRect((width - block.panelWidth) / 2, y, block.panelWidth, block.height, 12);
      ctx.fill();
    }
    ctx.font = block.font;
    ctx.fillStyle = block.color;
    const baseline = y + (block.subtitle ? padding : 0);
    block.lines.forEach((line, index) => ctx.fillText(line, width / 2, baseline + index * block.leading, block.maxWidth));
    y += block.height + gap;
  }
}

function quizTitleCard(ctx, seg, width, height) {
  const portrait = height > width;
  const margin = portrait ? 52 : 76;
  const gap = portrait ? 42 : 28;
  const kickerSize = portrait ? 40 : 49;
  const titleSize = portrait ? 106 : 108;
  const subtitleSize = portrait ? 42 : 53;
  const maxWidth = width - margin * 2;
  const blocks = [
    {text:seg.kicker, font:`bold ${kickerSize}px Arial`, size:kickerSize, color:"#714730"},
    {text:seg.title, font:cardFont(titleSize), size:titleSize, color:"#38251f"},
    {text:seg.subtitle, font:cardFont(subtitleSize), size:subtitleSize, color:"#4c3830"}
  ].filter(block => block.text).map(block => {
    ctx.font = block.font;
    return {...block, lines:wrapCardText(ctx, block.text, maxWidth), leading:Math.ceil(block.size * 1.2)};
  });
  const contentHeight = blocks.reduce((total, block) => total + block.lines.length * block.leading, 0) +
    Math.max(0, blocks.length - 1) * gap;

  pastel(ctx, seg.chapter, width, height);
  const border = margin / 2;
  ctx.strokeStyle = "#e5bda5";
  ctx.lineWidth = 2;
  ctx.strokeRect(border, border, width - border * 2, height - border * 2);
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  let y = (height - contentHeight) / 2;
  for (const block of blocks) {
    ctx.font = block.font;
    ctx.fillStyle = block.color;
    for (const line of block.lines) {
      ctx.fillText(line, width / 2, y);
      y += block.leading;
    }
    y += gap;
  }
}

function getQuizLayout(ctx, seg, width, height) {
  const cached = quizLayouts.get(seg);
  if (cached?.width === width) return cached;

  const portrait = height > width;
  const inset = portrait ? 52 : 76;
  const contentWidth = width - inset * 2;
  const verticalInset = portrait ? 72 : 55;
  const headingSize = portrait ? 31 : 28;
  const headerGap = portrait ? 34 : 22;
  const questionGap = portrait ? 36 : 24;
  const choiceGap = portrait ? 14 : 10;
  const footerGap = portrait ? 36 : 24;
  const choiceInset = portrait ? 21 : 24;
  const choicePadding = portrait ? 13 : 10;
  const minChoiceHeight = portrait ? 78 : 56;
  const questionText = (seg.question ?? "").trim().replace(/\s+/g, " ");
  const revealingAnswer = seg.type === "answer";
  const footerText = revealingAnswer ? "정답: " + seg.answer : "가족과 함께 맞혀 보세요!";
  const footerSize = revealingAnswer ? (portrait ? 30 : 27) : (portrait ? 34 : 30);

  function wrap(text, size, maxWidth) {
    const font = cardFont(size);
    ctx.font = font;
    return {font, lines:toLines(ctx, text, maxWidth), leading:Math.ceil(size * 1.25)};
  }

  let layout;
  for (const scale of [1, .92, .84, .76, .68, .6, .52]) {
    const questionSize = fitCardLine(ctx, questionText, Math.round((portrait ? 54 : 56) * scale), contentWidth);
    const question = {font:ctx.font, text:questionText, leading:Math.ceil(questionSize * 1.25)};
    const choiceSize = Math.round((portrait ? 38 : 34) * scale);
    const labelWidth = Math.ceil(choiceSize * 1.45);
    const choices = seg.options.map(option => {
      const text = wrap(option, choiceSize, contentWidth - labelWidth - choiceInset * 2);
      return { ...text, height:Math.max(minChoiceHeight, text.lines.length * text.leading + choicePadding * 2) };
    });
    const footer = wrap(footerText, Math.round(footerSize * scale), contentWidth);
    const choicesHeight = choices.reduce((total, choice) => total + choice.height, 0) +
      choiceGap * Math.max(0, choices.length - 1);
    const contentHeight = headingSize + headerGap + question.leading + questionGap +
      choicesHeight + footerGap + footer.lines.length * footer.leading;
    layout = {
      width, inset, contentWidth, headingSize, headerGap, questionGap, choiceGap, footerGap, choiceInset,
      labelWidth, question, choices, footer, top:(height - contentHeight) / 2
    };
    if (contentHeight <= height - verticalInset * 2) break;
  }
  quizLayouts.set(seg, layout);
  return layout;
}

function quizCard(ctx, seg, time, width, height) {
  const answer = seg.type === "answer";
  const layout = getQuizLayout(ctx, seg, width, height);
  const {inset, contentWidth} = layout;
  pastel(ctx, seg.chapter, width, height);
  const border = inset / 2;
  ctx.strokeStyle = "#e5bda5";
  ctx.lineWidth = 2;
  ctx.strokeRect(border, border, width - border * 2, height - border * 2);
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  function lines(block, x, y) {
    ctx.font = block.font;
    block.lines.forEach((line, index) => ctx.fillText(line, x, y + index * block.leading));
  }

  let y = layout.top;
  ctx.fillStyle = "#805646";
  ctx.font = `bold ${layout.headingSize}px Arial`;
  ctx.fillText((answer ? "ANSWER" : "MEMORY QUIZ") + "  /  CHAPTER " +
    String((seg.chapter ?? 0) + 1).padStart(2, "0"), inset, y);
  y += layout.headingSize + layout.headerGap;
  ctx.fillStyle = "#263c31";
  ctx.font = layout.question.font;
  ctx.fillText(layout.question.text, inset, y, contentWidth);
  y += layout.question.leading + layout.questionGap;

  layout.choices.forEach((choice, index) => {
    const selected = answer && seg.options[index] === seg.answer;
    ctx.fillStyle = selected ? "#c2dfb9" : "#fffaf0";
    ctx.beginPath();
    ctx.roundRect(inset, y, contentWidth, choice.height, 12);
    ctx.fill();
    const textTop = y + (choice.height - choice.lines.length * choice.leading) / 2;
    const x = inset + layout.choiceInset;
    ctx.font = choice.font;
    ctx.fillStyle = "#2c4034";
    ctx.fillText(String.fromCharCode(65 + index) + ".", x, textTop);
    lines(choice, x + layout.labelWidth, textTop);
    y += choice.height + layout.choiceGap;
  });
  y += layout.footerGap - layout.choiceGap;
  ctx.fillStyle = answer ? "#263c31" : "#805646";
  if (answer) lines(layout.footer, inset, y);
  else {
    ctx.font = layout.footer.font;
    ctx.fillText("가족과 함께 맞혀 보세요! " + Math.max(1, Math.ceil(seg.seconds - time)) + "초", inset, y, contentWidth);
  }
}
export function draw(ctx, seg, offset = 0, video = null) {
  if (drawPhotoPreview(ctx, seg, offset, video)) return;
  const portrait = ctx.canvas.height > ctx.canvas.width;
  const width = portrait ? H : W, height = portrait ? W : H;
  ctx.save();
  try {
    ctx.scale(ctx.canvas.width / width, ctx.canvas.height / height);
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingQuality = "high";
    if (seg?.type === "quiz" || seg?.type === "answer") {
      quizCard(ctx, seg, offset, width, height);
      return;
    }
    if (seg?.type === "title" && seg.kicker === "PART 2 · MEMORY QUIZ") {
      quizTitleCard(ctx, seg, width, height);
      return;
    }
    if (!seg) pastel(ctx, 0, width, height);
    else titleCard(ctx, seg, offset, width, height);
  } finally {
    ctx.restore();
  }
}
export function at(segments,t){let total=0;for(let i=0;i<segments.length;i++){let end=total+segments[i].seconds;if(t<end||(i===segments.length-1&&t<=end))return {seg:segments[i],index:i,offset:Math.min(t-total,segments[i].seconds),start:total};total=end}return {seg:segments[segments.length-1],index:segments.length-1,offset:0,start:total};}
export const lengthOf=s=>s.reduce((a,b)=>a+b.seconds,0);
const MUSIC_GAIN = .52;
const MUSIC_DUCKED_GAIN = .16;
const MUSIC_TRANSITION_SECONDS = .08;
const AUDIO_START_TIMEOUT = 2500;
const musicTrack = chapter => Math.max(0, Math.min(4, chapter || 0)) + 1;

export class Music {
  constructor() {
    this.ctx = null;
    this.dest = null;
    this.musicGain = null;
    this.voiceGain = null;
    this.voiceSource = null;
    this.musicSource = null;
    this.musicInput = null;
    this.fadingMusic = new Map();
    this.musicBuffers = new Map();
    this.musicKey = null;
    this.musicOffset = 0;
    this.musicStartedAt = 0;
    this.pendingMusic = null;
    this.musicToken = 0;
  }

  context() {
    if (!this.ctx) {
      const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AudioContextClass) throw Error("이 브라우저에서 소리 재생을 지원하지 않아요.");
      const context = new AudioContextClass();
      const output = context.createMediaStreamDestination();
      const musicGain = context.createGain(), voiceGain = context.createGain();
      musicGain.gain.value = MUSIC_GAIN;
      voiceGain.gain.value = 1;
      for (const gain of [musicGain, voiceGain]) {
        gain.connect(context.destination);
        gain.connect(output);
      }
      this.ctx = context;
      this.dest = output;
      this.musicGain = musicGain;
      this.voiceGain = voiceGain;
    }
    return this.ctx;
  }

  async decode(bytes) {
    return this.context().decodeAudioData(bytes);
  }

  async start() {
    const context = this.context();
    if (context.state === "running") return this.dest.stream;
    const message = "소리를 시작하지 못했어요. 재생 버튼을 다시 눌러 주세요.";
    let timer;
    try {
      await Promise.race([
        context.resume(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error(message)), AUDIO_START_TIMEOUT); })
      ]);
      if (context.state !== "running") throw Error(message);
      return this.dest.stream;
    } catch (cause) {
      throw Error(message, {cause});
    } finally {
      clearTimeout(timer);
    }
  }

  prepare(chapter, customMusic = null) {
    if (customMusic) return Promise.resolve(customMusic);
    const track = musicTrack(chapter);
    if (!this.musicBuffers.has(track)) {
      const pending = fetch(new URL(`./demo/music-${track}.wav`, import.meta.url))
        .then(async response => {
          if (!response.ok) throw Error("배경음악 파일을 불러오지 못했어요.");
          return this.decode(await response.arrayBuffer());
        })
        .catch(cause => {
          this.musicBuffers.delete(track);
          throw Error("배경음악을 불러오지 못했어요.", {cause});
        });
      this.musicBuffers.set(track, pending);
    }
    return this.musicBuffers.get(track);
  }

  async set(chapter, enabled = true, {customMusic = null, elapsed = 0} = {}) {
    if (!enabled) {
      this.pauseMusic();
      return;
    }
    const key = customMusic || musicTrack(chapter);
    if (this.pendingMusic?.key === key) return this.pendingMusic.promise;
    if (this.musicSource && this.musicKey === key) {
      if (this.pendingMusic) {
        this.musicToken++;
        this.pendingMusic = null;
      }
      return;
    }
    const token = ++this.musicToken;
    const pending = this.prepare(chapter, customMusic).then(buffer => {
      if (token !== this.musicToken) return;
      const context = this.context();
      if (context.state !== "running") throw Error("소리를 시작하지 못했어요. 재생 버튼을 다시 눌러 주세요.");
      const previous = this.musicSource;
      const previousInput = this.musicInput;
      const offset = customMusic
        ? Math.max(0, elapsed) % buffer.duration
        : this.musicKey === key ? this.musicOffset : 0;
      const now = context.currentTime;
      const source = context.createBufferSource();
      const input = context.createGain();
      source.buffer = buffer;
      source.loop = true;
      input.gain.value = previous ? 0 : 1;
      source.connect(input);
      input.connect(this.musicGain);
      try {
        source.start(now, offset);
      } catch (error) {
        source.disconnect();
        input.disconnect();
        throw error;
      }
      this.musicSource = source;
      this.musicInput = input;
      this.musicKey = key;
      this.musicOffset = offset;
      this.musicStartedAt = now;
      if (previous) {
        const ramp = MUSIC_TRANSITION_SECONDS / 5;
        input.gain.setTargetAtTime(1, now, ramp);
        previousInput.gain.setTargetAtTime(0, now, ramp);
        this.fadingMusic.set(previous, previousInput);
        previous.onended = () => {
          if (!this.fadingMusic.delete(previous)) return;
          previous.disconnect();
          previousInput.disconnect();
        };
        previous.stop(now + MUSIC_TRANSITION_SECONDS);
      }
    }).catch(error => {
      if (token === this.musicToken) throw error;
    }).finally(() => {
      if (token === this.musicToken) this.pendingMusic = null;
    });
    this.pendingMusic = {key, promise:pending};
    return pending;
  }

  pauseMusic() {
    this.musicToken++;
    this.pendingMusic = null;
    const source = this.musicSource;
    if (source) {
      if (typeof this.musicKey === "number") {
        const played = Math.max(0, this.ctx.currentTime - this.musicStartedAt);
        this.musicOffset = (this.musicOffset + played) % source.buffer.duration;
      } else {
        this.musicKey = null;
        this.musicOffset = 0;
      }
      source.stop();
      source.disconnect();
      this.musicInput.disconnect();
      this.musicSource = null;
      this.musicInput = null;
    }
    for (const [fading, input] of this.fadingMusic) {
      fading.onended = null;
      fading.stop();
      fading.disconnect();
      input.disconnect();
    }
    this.fadingMusic.clear();
  }

  stopVoice() {
    const source = this.voiceSource;
    this.voiceSource = null;
    if (source) {
      try { source.stop(); } catch {}
      source.disconnect();
    }
    if (this.musicGain) this.musicGain.gain.setTargetAtTime(MUSIC_GAIN, this.ctx.currentTime, .06);
  }

  speak(buffer, offset = 0) {
    this.stopVoice();
    if (!buffer || offset >= buffer.duration) return;
    const context = this.context();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.voiceGain);
    source.onended = () => {
      if (this.voiceSource !== source) return;
      this.voiceSource = null;
      source.disconnect();
      this.musicGain.gain.setTargetAtTime(MUSIC_GAIN, context.currentTime, .12);
    };
    source.start(0, Math.max(0, offset));
    this.voiceSource = source;
    this.musicGain.gain.setTargetAtTime(MUSIC_DUCKED_GAIN, context.currentTime, .04);
  }

  stop() {
    this.pauseMusic();
    this.stopVoice();
  }
}
export async function recordFilm(canvas, segments, music, enabled, onProgress, customMusic = null) {
  if (typeof VideoEncoder === "function") {
    try {
      const {writeFixedFilm} = await import("./film-export.js?v=4");
      const result = await writeFixedFilm(canvas, segments, draw, onProgress, {
        musicEnabled:enabled, customMusic, fps:FILM_FPS, bitrate:OUTPUT_BITRATE, motionClock, motionStillTime
      });
      if (result) return result;
    } catch (error) {
      console.warn("고정 프레임 저장 실패, 브라우저 호환 방식으로 다시 시도합니다.", error);
    }
  }
  onProgress(0, true);
  return {...await recordInRealTime(canvas, segments, music, enabled, onProgress, customMusic), compatibility:true};
}

async function recordInRealTime(canvas, segments, music, enabled, onProgress, customMusic) {
  if (!window.MediaRecorder || !canvas.captureStream) {
    throw Error("이 브라우저에서 영상 저장 기능을 지원하지 않습니다.");
  }
  const audioNeeded = enabled || segments.some(seg => seg.voice);
  const formats = [
    "video/mp4;codecs=avc1.640028" + (audioNeeded ? ",mp4a.40.2" : ""),
    "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"
  ];
  const ctx = canvas.getContext("2d");
  const stream = canvas.captureStream(FILM_FPS);
  const clips = new FilmClips();
  let recorder, animation;
  try {
    if (audioNeeded) {
      const audio = await music.start();
      for (const track of audio.getAudioTracks()) stream.addTrack(track);
    }
    if (enabled && !customMusic) {
      const chapters = new Set(segments.map(segment => segment.chapter ?? 0));
      await Promise.all([...chapters].map(chapter => music.prepare(chapter)));
    }
    for (const mimeType of formats) {
      if (!MediaRecorder.isTypeSupported(mimeType)) continue;
      try {
        recorder = new MediaRecorder(stream, {
          mimeType, videoBitsPerSecond:OUTPUT_BITRATE, audioBitsPerSecond:192_000
        });
        break;
      } catch {
        // Some platforms advertise a format they cannot encode with this track setup.
      }
    }
    if (!recorder) throw Error("지원 가능한 영상 형식이 없습니다.");
    const type = recorder.mimeType.split(";")[0];
    const chunks = [];
    const total = lengthOf(segments);
    let begin, lastIndex = -1, drewMotion = false;
    const blob = await new Promise((resolve, reject) => {
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => resolve(new Blob(chunks, {type}));
      recorder.onerror = event => reject(event.error || Error("영상 저장 실패"));
      draw(ctx, segments[0]);
      clips.preload(segments.find(({motion}) => motion)?.motion);
      recorder.start(1000);
      function tick(now) {
        try {
          begin ??= now;
          const time = Math.min((now - begin) / 1000, total);
          const position = at(segments, time);
          const frame = clips.frame(segments, position, time < total);
          if (frame || position.index !== lastIndex || !drewMotion || !clips.buffering) {
            draw(ctx, position.seg, position.offset, frame);
            drewMotion = Boolean(frame);
          }
          if (position.index !== lastIndex) {
            lastIndex = position.index;
            void music.set(position.seg.chapter ?? 0, enabled, {customMusic, elapsed:time}).catch(reject);
            music.speak(position.seg.voice, position.offset);
          }
          onProgress(time / total);
          if (time < total) animation = requestAnimationFrame(tick);
          else recorder.stop();
        } catch (error) {
          reject(error);
        }
      }
      animation = requestAnimationFrame(tick);
    });
    if (!blob.size) throw Error("저장할 영상 프레임이 없습니다.");
    return {blob, extension:type.includes("mp4") ? "mp4" : "webm"};
  } finally {
    cancelAnimationFrame(animation);
    if (recorder && recorder.state !== "inactive") recorder.stop();
    clips.clear();
    music.stop();
    stream.getVideoTracks().forEach(track => track.stop());
  }
}
