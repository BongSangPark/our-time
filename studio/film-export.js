// Mediabunny 1.66.8, MPL-2.0. Upstream: https://github.com/Vanilagy/mediabunny
import {
  AudioBufferSource, BlobSource, BufferTarget, CanvasSink, CanvasSource,
  Input, MP4, Mp4OutputFormat, Output, Quality, WebMOutputFormat,
  canEncodeAudio, canEncodeVideo
} from "./vendor/mediabunny-1.66.8.js";

const SAMPLE_RATE = 48_000;
const AUDIO_BITRATE = 192_000;
const MUSIC_LEVEL = 0.52;
const VOICE_MUSIC_LEVEL = 0.16;

function segmentTimes(segments) {
  let time = 0;
  return segments.map(seg => {
    const start = time;
    time += seg.seconds;
    return {seg, start, end:time};
  });
}

function musicSpans(timeline) {
  const spans = [];
  for (const {seg, start, end} of timeline) {
    const track = Math.max(0, Math.min(4, seg.chapter ?? 0)) + 1;
    const previous = spans.at(-1);
    if (previous?.track === track) previous.end = end;
    else spans.push({track, start, end});
  }
  return spans;
}

async function readMusic(spans, context) {
  const ids = [...new Set(spans.map(span => span.track))];
  const entries = await Promise.all(ids.map(async track => {
    const response = await fetch(new URL(`./demo/music-${track}.wav`, import.meta.url));
    if (!response.ok) throw Error("배경음악을 불러오지 못했어요.");
    return [track, await context.decodeAudioData(await response.arrayBuffer())];
  }));
  return new Map(entries);
}

async function addSound(source, timeline, totalFrames, fps, musicEnabled, customMusic) {
  const music = musicEnabled ? customMusic : null;
  const originalSpans = musicEnabled && !music ? musicSpans(timeline) : [];
  const tracks = originalSpans.length
    ? await readMusic(originalSpans, new OfflineAudioContext(2, 1, SAMPLE_RATE)) : new Map();
  const voices = timeline.filter(({seg}) => !!seg.voice);
  const chunkSize = SAMPLE_RATE * 20;
  const sampleCount = Math.ceil(totalFrames / fps * SAMPLE_RATE);
  const spans = music
    ? [{buffer:music, start:0, end:sampleCount / SAMPLE_RATE}]
    : originalSpans.map(({track, start, end}) => ({buffer:tracks.get(track), start, end}));
  for (let sample = 0; sample < sampleCount; sample += chunkSize) {
    const size = Math.min(chunkSize, sampleCount - sample);
    const start = sample / SAMPLE_RATE, end = (sample + size) / SAMPLE_RATE;
    const mixer = new OfflineAudioContext(2, size, SAMPLE_RATE);
    const musicGain = mixer.createGain();
    musicGain.gain.value = MUSIC_LEVEL;
    musicGain.connect(mixer.destination);
    for (const {buffer, start:spanStart, end:spanEnd} of spans) {
      if (spanEnd <= start || spanStart >= end) continue;
      const entry = mixer.createBufferSource();
      entry.buffer = buffer;
      entry.loop = true;
      entry.connect(musicGain);
      entry.start(Math.max(0, spanStart - start), Math.max(0, start - spanStart) % buffer.duration);
      entry.stop(Math.min(end, spanEnd) - start);
    }
    for (const {seg, start:voiceStart, end:sceneEnd} of voices) {
      const voiceEnd = Math.min(sceneEnd, voiceStart + seg.voice.duration);
      if (voiceEnd <= start || voiceStart >= end) continue;
      const when = Math.max(0, voiceStart - start);
      const voice = mixer.createBufferSource();
      voice.buffer = seg.voice;
      voice.connect(mixer.destination);
      voice.start(when, Math.max(0, start - voiceStart));
      voice.stop(Math.min(end, voiceEnd) - start);
      musicGain.gain.setTargetAtTime(VOICE_MUSIC_LEVEL, when, 0.04);
      if (voiceEnd < end) musicGain.gain.setTargetAtTime(MUSIC_LEVEL, voiceEnd - start, 0.09);
    }
    await source.add(await mixer.startRendering());
  }
}

async function* clipFrames(motion, offsets) {
  const input = new Input({source:new BlobSource(motion.blob), formats:[MP4]});
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !await track.canDecode()) throw Error("원본 영상 프레임을 읽을 수 없어요.");
    const first = Math.max(0, await track.getFirstTimestamp());
    const samples = new CanvasSink(track, {poolSize:2});
    for await (const sample of samples.canvasesAtTimestamps(offsets.map(offset => offset + first))) {
      yield sample?.canvas ?? null;
    }
  } finally {
    input.dispose();
  }
}

export async function writeFixedFilm(canvas, segments, draw, onProgress, {musicEnabled, customMusic = null, fps, bitrate, motionClock, motionStillTime}) {
  const hasSound = musicEnabled || segments.some(seg => seg.voice);
  const dimensions = {width:canvas.width, height:canvas.height, bitrate};
  const channels = {numberOfChannels:2, sampleRate:SAMPLE_RATE, bitrate:AUDIO_BITRATE};
  const h264 = await canEncodeVideo("avc", dimensions) && (!hasSound || await canEncodeAudio("aac", channels));
  const webm = !h264 && await canEncodeVideo("vp9", dimensions) &&
    (!hasSound || await canEncodeAudio("opus", channels));
  if (!h264 && !webm) return null;
  const timeline = segmentTimes(segments);
  const frameCount = Math.ceil(timeline.at(-1).end * fps);
  const target = new BufferTarget();
  const output = new Output({format:h264 ? new Mp4OutputFormat({fastStart:"in-memory"}) : new WebMOutputFormat(), target});
  const frames = new CanvasSource(canvas, {codec:h264 ? "avc" : "vp9", quality:new Quality({bitrate})});
  const audio = hasSound
    ? new AudioBufferSource({codec:h264 ? "aac" : "opus", quality:new Quality({bitrate:AUDIO_BITRATE})}) : null;
  output.addVideoTrack(frames, {frameRate:fps});
  if (audio) output.addAudioTrack(audio);
  const ctx = canvas.getContext("2d");
  let index = 0;
  async function video() {
    for (const {seg, start, end} of timeline) {
      const count = Math.ceil(end * fps);
      const begin = index;
      let motion;
      let motionEnd = begin;
      if (seg.motion) {
        const {rate, lastFrame} = motionClock(seg, fps);
        const stillAt = motionStillTime(seg);
        const offsets = [];
        for (; motionEnd < count; motionEnd++) {
          const sceneTime = Math.max(0, motionEnd / fps - start);
          if (sceneTime >= stillAt) break;
          offsets.push(Math.min(lastFrame, sceneTime * rate));
        }
        if (offsets.length) motion = clipFrames(seg.motion, offsets);
      }
      try {
        for (; index < count; index++) {
          let picture = null;
          if (index < motionEnd) {
            picture = (await motion.next()).value;
            if (!picture) throw Error("원본 영상에서 필요한 프레임을 읽지 못했어요.");
          }
          draw(ctx, seg, index / fps - start, picture);
          await frames.add(index / fps, 1 / fps, {keyFrame:index === begin});
          if (index % 6 === 0) onProgress((index + 1) / frameCount);
        }
      } finally {
        await motion?.return();
      }
    }
    frames.close();
  }
  try {
    await output.start();
    await Promise.all([video(), audio && addSound(audio, timeline, frameCount, fps, musicEnabled, customMusic).then(() => audio.close())]);
    await output.finalize();
  } catch (error) {
    await output.cancel();
    throw error;
  }
  onProgress(1);
  return {blob:new Blob([target.buffer], {type:h264 ? "video/mp4" : "video/webm"}), extension:h264 ? "mp4" : "webm"};
}
