import { MAX_PHOTO_QUESTIONS, photoQuestions } from './photo-quizzes.js';
import { chapterNamesFromStorage } from './chapters.js';

const MAGIC = 'MFSTORY1';
const HEADER_BYTES = 12;
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const WAV_HEADER_BYTES = 44;
const MAX_AUDIO_TRACK_BYTES = 16 * 1024 * 1024;
const MAX_SCENARIO_AUDIO_BYTES = 256 * 1024 * 1024;
const MAX_FILM_ICON_BYTES = 768 * 1024;
const MAX_FILM_ICON_EDGE = 1024;
const filmIconPrefix = 'data:image/webp;base64,';
const wavType = 'audio/wav';
const mp4Type = 'video/mp4';
const wavTags = [[0,'RIFF'], [8,'WAVE'], [12,'fmt '], [36,'data']];
export const MAX_SCENARIO_PHOTOS = 60;
export const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
export const MAX_SCENARIO_CLIP_BYTES = 20 * 1024 * 1024;
export const MAX_SCENARIO_VIDEO_BYTES = 512 * 1024 * 1024;
export const MAX_BACKGROUND_AUDIO_BYTES = 20 * 1024 * 1024;
const backgroundTypesByExtension = new Map([
  ['mp3','audio/mpeg'], ['wav',wavType], ['m4a','audio/mp4'], ['mp4','audio/mp4'],
  ['aac','audio/aac'], ['ogg','audio/ogg'], ['opus','audio/ogg'], ['flac','audio/flac'],
  ['webm','audio/webm']
]);
const backgroundAudioTypes = new Set(backgroundTypesByExtension.values());
const backgroundAudioAliases = new Map([
  ['audio/mp3','audio/mpeg'], ['audio/x-mpeg','audio/mpeg'], ['audio/x-wav',wavType],
  ['audio/wave',wavType], ['audio/vnd.wave',wavType], ['audio/m4a','audio/mp4'],
  ['audio/x-m4a','audio/mp4'], ['audio/x-aac','audio/aac'], ['audio/aacp','audio/aac'],
  ['application/ogg','audio/ogg'], ['audio/opus','audio/ogg'], ['audio/x-flac','audio/flac']
]);
export const BACKGROUND_AUDIO_ACCEPT = [...backgroundTypesByExtension.keys()].map(extension => `.${extension}`)
  .concat([...backgroundAudioTypes]).join(',');
const MAX_QUIZ_VOICES = MAX_SCENARIO_PHOTOS * MAX_PHOTO_QUESTIONS;
const MAX_QUESTION_LENGTH = 90;
const imageTypes = new Set(['image/jpeg','image/png','image/webp','image/gif','image/svg+xml']);
const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';

function squareWebPIcon(binary) {
  if (binary.length < 25 || binary.length > MAX_FILM_ICON_BYTES ||
      binary.slice(0, 4) !== 'RIFF' || binary.slice(8, 12) !== 'WEBP') return false;
  const bytes = new DataView(Uint8Array.from(binary, character => character.charCodeAt(0)).buffer);
  const chunkSize = bytes.getUint32(16, true);
  if (bytes.getUint32(4, true) !== binary.length - 8 ||
      20 + chunkSize + chunkSize % 2 > binary.length) return false;

  let width, height;
  switch (binary.slice(12, 16)) {
    case 'VP8 ':
      if (chunkSize < 10 || (bytes.getUint8(20) & 1) !== 0 || binary.slice(23, 26) !== '\x9d\x01\x2a') return false;
      width = bytes.getUint16(26, true) & 0x3fff;
      height = bytes.getUint16(28, true) & 0x3fff;
      break;
    case 'VP8L': {
      if (chunkSize < 5 || bytes.getUint8(20) !== 0x2f) return false;
      const dimensions = bytes.getUint32(21, true);
      if (dimensions >>> 29) return false;
      width = 1 + (dimensions & 0x3fff);
      height = 1 + ((dimensions >>> 14) & 0x3fff);
      break;
    }
    case 'VP8X':
      if (chunkSize !== 10 || (bytes.getUint8(20) & 0x02) !== 0) return false;
      // The extended WebP header stores each canvas dimension in three bytes.
      width = 1 + (bytes.getUint32(23, true) >>> 8);
      height = 1 + (bytes.getUint32(26, true) >>> 8);
      break;
    default:
      return false;
  }
  return width > 0 && width === height && width <= MAX_FILM_ICON_EDGE;
}

function readFilmIcon(value, movieTitle) {
  const title = typeof value?.title === 'string' ? value.title.trim() : '';
  const dataUrl = value?.dataUrl;
  if (!title || title !== movieTitle.trim() ||
      typeof dataUrl !== 'string' || !dataUrl.startsWith(filmIconPrefix) ||
      dataUrl.length > filmIconPrefix.length + 4 * Math.ceil(MAX_FILM_ICON_BYTES / 3)) return undefined;
  const encoded = dataUrl.slice(filmIconPrefix.length);
  if (encoded.length % 4 !== 0 || !/^[a-z0-9+/]+={0,2}$/i.test(encoded) ||
      !squareWebPIcon(atob(encoded))) return undefined;
  return {title, dataUrl};
}

function mp4Range(bytes, view, start) {
  let offset = start, media = false, metadata = false;
  while (offset + 8 <= bytes.length) {
    let size = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (!/^[ -~]{4}$/.test(type) || (offset > start && type === 'ftyp')) break;
    if (size === 1) {
      if (offset + 16 > bytes.length || view.getUint32(offset + 8) !== 0) break;
      size = view.getUint32(offset + 12);
      if (size < 16) break;
    }
    if (size < 8 || size > bytes.length - offset) break;
    if (offset === start && (type !== 'ftyp' || size < 16 || size > 4096)) return null;
    media ||= type === 'mdat' && size > 8;
    metadata ||= type === 'moov' && size > 8;
    offset += size;
  }
  return media && metadata ? { start, end:offset } : null;
}

export async function extractMotionPhoto(photo) {
  if (!(photo instanceof Blob) || photo.size < 32 ||
      (photo.type && photo.type !== 'image/jpeg')) return null;
  const signature = new Uint8Array(await photo.slice(0, 2).arrayBuffer());
  if (signature[0] !== 0xff || signature[1] !== 0xd8) return null;
  const bytes = new Uint8Array(await photo.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const metadata = new TextDecoder().decode(bytes.subarray(0, 256 * 1024));
  const timestamp = metadata.match(/(?:MotionPhotoPresentationTimestampUs|MicroVideoPresentationTimestampUs)\s*=\s*["'](\d+)["']/);
  const ranges = [];
  for (let at = bytes.indexOf(0x66, 6); at >= 0 && at + 12 <= bytes.length;) {
    const range = view.getUint32(at) === 0x66747970 && mp4Range(bytes, view, at - 4);
    if (range) ranges.push(range);
    at = bytes.indexOf(0x66, range ? range.end : at + 1);
  }
  if (!ranges.length) return null;
  ranges.sort((a, b) => (b.end - b.start) - (a.end - a.start));
  return {
    clips:ranges.map(({ start, end }) => photo.slice(start, end, 'video/mp4')),
    shutter:timestamp ? Number(timestamp[1]) / 1_000_000 : null
  };
}

export function canUsePhoto(file) {
  return file instanceof Blob && file.size > 0 && file.size <= MAX_PHOTO_BYTES && imageTypes.has(file.type);
}

function validVideoSize(size) {
  return Number.isInteger(size) && size >= 34 && size <= MAX_SCENARIO_CLIP_BYTES;
}

export function canUseScenarioVideo(file) {
  return file instanceof Blob && file.type === mp4Type && validVideoSize(file.size);
}

function validBackgroundAudioSize(size) {
  return Number.isInteger(size) && size > 0 && size <= MAX_BACKGROUND_AUDIO_BYTES;
}

function backgroundAudioType(type, name) {
  const extensionType = backgroundTypesByExtension.get(name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase());
  if (!type || type === 'application/octet-stream') return extensionType ?? '';
  if ((type === 'video/webm' && extensionType === 'audio/webm') ||
      (type === mp4Type && extensionType === 'audio/mp4')) return extensionType;
  if (backgroundAudioTypes.has(type)) return type;
  return backgroundAudioAliases.get(type) ?? '';
}

export function backgroundAudioFileType(file, name = file?.name) {
  if (!(file instanceof Blob) || !validBackgroundAudioSize(file.size)) return '';
  return backgroundAudioType(file.type.split(';', 1)[0].trim(), typeof name === 'string' ? name.trim() : '');
}

function backgroundAudioName(name) {
  return (typeof name === 'string' ? name.split(/[\\/]/).pop() : '')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').normalize('NFC').trim().slice(0, 200) || '배경음악';
}

export function matchPhotoNames(expected, originals) {
  const key = name => String(name ?? '').normalize('NFC').toLowerCase();
  const byName = new Map();
  for (const original of originals) {
    const name = key(original.name);
    byName.set(name, byName.has(name) ? null : original);
  }
  const counts = new Map();
  for (const photo of expected) {
    const name = key(photo.name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return expected.map(photo => {
    const name = key(photo.name);
    return name && counts.get(name) === 1 ? byName.get(name) ?? null : null;
  });
}

function validWavFormat(sampleRate, channels) {
  return Number.isInteger(sampleRate) && sampleRate >= 8000 && sampleRate <= 192000 &&
    (channels === 1 || channels === 2);
}

function validAudioSize(size) {
  return Number.isInteger(size) && size >= WAV_HEADER_BYTES + 2 && size <= MAX_AUDIO_TRACK_BYTES;
}

function quizVoiceQuestion(value) {
  const question = typeof value === 'string' ? value.trim() : '';
  return question.length <= MAX_QUESTION_LENGTH ? question : '';
}

export function encodeNarrationWav(buffer) {
  const { sampleRate, numberOfChannels:channels, length } = buffer;
  const frameBytes = channels * 2;
  const dataBytes = length * frameBytes;
  const size = WAV_HEADER_BYTES + dataBytes;
  if (!validWavFormat(sampleRate, channels) || !Number.isInteger(length) || length < 1 || !validAudioSize(size)) {
    throw Error('저장할 음성의 형식이나 길이를 확인해 주세요.');
  }
  const samples = Array.from({length:channels}, (_, channel) => buffer.getChannelData(channel));
  if (samples.some(channel => !(channel instanceof Float32Array) || channel.length !== length)) {
    throw Error('저장할 음성의 형식이나 길이를 확인해 주세요.');
  }
  const wav = new Uint8Array(size);
  const header = new DataView(wav.buffer);
  const encoder = new TextEncoder();
  for (const [offset, tag] of wavTags) wav.set(encoder.encode(tag), offset);
  header.setUint32(4, size - 8, true);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, channels, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * frameBytes, true);
  header.setUint16(32, frameBytes, true);
  header.setUint16(34, 16, true);
  header.setUint32(40, dataBytes, true);
  let offset = WAV_HEADER_BYTES;
  for (let frame = 0; frame < length; frame++) {
    for (const channel of samples) {
      const sample = Math.min(1, Math.max(-1, channel[frame]));
      header.setInt16(offset, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
      offset += 2;
    }
  }
  return new Blob([wav], {type:wavType});
}

export function packScenario(scenario, images, audio, videos, backgroundAudio) {
  if (scenario.photos.length > MAX_SCENARIO_PHOTOS || scenario.photos.length !== images.length) {
    throw Error('시나리오 사진 목록을 확인해 주세요.');
  }
  const entries = images.map(blob => {
    if (!blob) return null;
    if (!canUsePhoto(blob)) throw Error('지원하지 않는 사진 형식이거나 파일이 너무 커요.');
    return { size:blob.size, type:blob.type };
  });
  const audioFiles = [];
  let audioEntries;
  if (audio) {
    const quizVoices = audio.quizzes === undefined ? [] : audio.quizzes;
    if (!Array.isArray(audio.photos) || audio.photos.length !== images.length) {
      throw Error('시나리오 음성 목록을 확인해 주세요.');
    }
    if (!Array.isArray(quizVoices) || quizVoices.length > MAX_QUIZ_VOICES) {
      throw Error('퀴즈 질문 음성 목록을 확인해 주세요.');
    }
    let total = 0;
    function appendVoice(blob) {
      if (!(blob instanceof Blob) || blob.type !== wavType || !validAudioSize(blob.size)) {
        throw Error('저장할 음성의 형식이나 길이를 확인해 주세요.');
      }
      total += blob.size;
      audioFiles.push(blob);
      return blob.size;
    }
    const [opening, ...photos] = [audio.opening, ...audio.photos].map(blob =>
      blob == null ? null : appendVoice(blob));
    const questions = new Set();
    const quizzes = Array.from(quizVoices, entry => {
      const question = quizVoiceQuestion(entry?.question);
      if (!question || questions.has(question)) {
        throw Error('퀴즈 질문 음성 목록을 확인해 주세요.');
      }
      questions.add(question);
      return {question, size:appendVoice(entry.voice)};
    });
    if (total > MAX_SCENARIO_AUDIO_BYTES) throw Error('시나리오에 저장할 음성 파일이 너무 커요.');
    if (total) audioEntries = quizzes.length ? {opening, photos, quizzes} : {opening, photos};
  }
  const videoFiles = [];
  let videoEntries;
  if (videos !== undefined) {
    if (!Array.isArray(videos) || videos.length !== images.length) {
      throw Error('시나리오 영상 목록을 확인해 주세요.');
    }
    let total = 0;
    const clips = Array.from(videos, blob => {
      if (blob == null) return null;
      if (!canUseScenarioVideo(blob)) throw Error('저장할 영상의 MP4 형식이나 파일 크기를 확인해 주세요.');
      const entry = {offset:total, size:blob.size};
      total += blob.size;
      videoFiles.push(blob);
      return entry;
    });
    if (total > MAX_SCENARIO_VIDEO_BYTES) throw Error('시나리오에 저장할 영상 파일이 너무 커요.');
    if (total) videoEntries = {audioBytes:audioFiles.reduce((sum, clip) => sum + clip.size, 0), clips};
  }
  let backgroundEntry;
  if (backgroundAudio != null) {
    const {name, blob} = backgroundAudio;
    const type = backgroundAudioFileType(blob, name);
    if (!type) throw Error('저장할 배경음악의 파일 형식이나 크기를 확인해 주세요.');
    const offset = [...audioFiles, ...videoFiles].reduce((sum, asset) => sum + asset.size, 0);
    backgroundEntry = {name:backgroundAudioName(name), type, offset, size:blob.size};
  }
  const filmIcon = readFilmIcon(scenario.filmIcon, text(scenario.title,50));
  const manifest = new TextEncoder().encode(JSON.stringify({
    ...scenario, filmIcon, images:entries, audio:audioEntries, videos:videoEntries, backgroundAudio:backgroundEntry
  }));
  if (manifest.length > MAX_MANIFEST_BYTES) throw Error('시나리오 내용이 너무 길어요.');
  const header = new Uint8Array(HEADER_BYTES);
  header.set(new TextEncoder().encode(MAGIC));
  new DataView(header.buffer).setUint32(8, manifest.length, true);
  const assets = [header, manifest, ...images.filter(Boolean), ...audioFiles, ...videoFiles];
  if (backgroundEntry) assets.push(backgroundAudio.blob);
  return new Blob(assets, { type:'application/octet-stream' });
}

function readMetadata(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.photos) || raw.photos.length > MAX_SCENARIO_PHOTOS) {
    throw Error('우리의 시간에서 저장한 시나리오 파일을 선택해 주세요.');
  }
  const chapters = chapterNamesFromStorage(raw.chapters);
  const title = text(raw.title,50);
  const filmIcon = readFilmIcon(raw.filmIcon, title);
  return {
    title,
    ...(filmIcon ? {filmIcon} : {}),
    occasion:text(raw.occasion,30),
    occasionStyle:text(raw.occasionStyle,20),
    mode:raw.mode === 'film' ? 'film' : 'emotion',
    duration:[5,8,12].includes(Number(raw.duration)) ? Number(raw.duration) : 8,
    music:raw.music !== false,
    voiceGender:raw.voiceGender === 'male' ? 'male' : 'female',
    aiCaptions:raw.aiCaptions !== false,
    chapters,
    photos:raw.photos.map((photo, index) => {
      if (!photo || typeof photo !== 'object' || Array.isArray(photo)) {
        throw Error('시나리오에서 사진 정보를 읽을 수 없어요.');
      }
      const generated = text(photo.generated, 140);
      return {
        name:text(photo.name,200) || `사진 ${index + 1}`,
        date:text(photo.date,10),
        caption:text(photo.caption,140),
        ...(generated ? {generated} : {}),
        chapter:Number.isInteger(photo.chapter) && photo.chapter >= 0 && photo.chapter < chapters.length ? photo.chapter : 0,
        manualChapter:photo.manualChapter === true,
        sample:photo.sample === true,
        ...(['wan', 'pixverse'].includes(photo.videoSource) ? {videoSource:photo.videoSource} : {}),
        ...(photo.pixverseRestricted === true ? {pixverseRestricted:true} : {}),
        quizzes:photoQuestions(photo).filter(entry => entry && typeof entry === 'object')
          .slice(0,MAX_PHOTO_QUESTIONS).map(entry => ({
            question:text(entry.question,MAX_QUESTION_LENGTH),
            answer:text(entry.answer,45),
            wrong:Array.isArray(entry.wrong) ? entry.wrong.slice(0,2).map(value => text(value,45)) : []
          }))
      };
    })
  };
}

async function readNarration(wav) {
  if (!wav) return null;
  try {
    const bytes = new Uint8Array(await wav.slice(0, WAV_HEADER_BYTES).arrayBuffer());
    if (bytes.length !== WAV_HEADER_BYTES) return null;
    const decoder = new TextDecoder();
    if (!wavTags.every(([offset, tag]) => decoder.decode(bytes.subarray(offset, offset + 4)) === tag)) return null;
    const header = new DataView(bytes.buffer);
    const channels = header.getUint16(22, true);
    const sampleRate = header.getUint32(24, true);
    const frameBytes = channels * 2;
    const dataBytes = wav.size - WAV_HEADER_BYTES;
    if (!validWavFormat(sampleRate, channels) || header.getUint32(4, true) !== wav.size - 8 ||
        header.getUint32(16, true) !== 16 || header.getUint16(20, true) !== 1 ||
        header.getUint32(28, true) !== sampleRate * frameBytes || header.getUint16(32, true) !== frameBytes ||
        header.getUint16(34, true) !== 16 || header.getUint32(40, true) !== dataBytes ||
        dataBytes === 0 || dataBytes % frameBytes !== 0) return null;
    return wav;
  } catch {
    return null;
  }
}

async function readScenarioAudio(file, position, entries, emptyAudio, expectedEnd) {
  if (!entries || !Array.isArray(entries.photos) || entries.photos.length !== emptyAudio.photos.length) {
    return {audio:emptyAudio, audioUnreadable:true};
  }
  const sizes = [entries.opening, ...entries.photos];
  if (!sizes.every(size => size === null || validAudioSize(size))) {
    return {audio:emptyAudio, audioUnreadable:true};
  }
  let total = sizes.reduce((sum, size) => sum + (size ?? 0), 0);
  if (total > MAX_SCENARIO_AUDIO_BYTES) {
    return {audio:emptyAudio, audioUnreadable:true};
  }
  function sliceTrack(size) {
    if (size === null) return null;
    const start = position;
    position += size;
    return position <= file.size && (expectedEnd === null || position <= expectedEnd)
      ? file.slice(start, position, wavType) : null;
  }

  const tracks = sizes.map(sliceTrack);
  const quizEntries = entries.quizzes === undefined ? [] : entries.quizzes;
  const quizTracks = [];
  let audioUnreadable = !Array.isArray(quizEntries) || quizEntries.length > MAX_QUIZ_VOICES;
  if (!audioUnreadable) {
    for (const entry of quizEntries) {
      const size = entry?.size;
      if (!validAudioSize(size) || total + size > MAX_SCENARIO_AUDIO_BYTES) {
        audioUnreadable = true;
        break;
      }
      total += size;
      quizTracks.push({question:quizVoiceQuestion(entry.question), wav:sliceTrack(size)});
    }
  }

  const valid = await Promise.all(tracks.map(readNarration));
  const [opening, ...photos] = valid;
  audioUnreadable ||= (expectedEnd !== null && position !== expectedEnd) ||
    sizes.some((size, index) => size !== null && !valid[index]);
  const quizVoices = await Promise.all(quizTracks.map(async ({question, wav}) => ({
    question, voice:question ? await readNarration(wav) : null
  })));
  const questions = new Set();
  const quizzes = [];
  for (const entry of quizVoices) {
    if (!entry.voice || questions.has(entry.question)) {
      audioUnreadable = true;
      continue;
    }
    questions.add(entry.question);
    quizzes.push(entry);
  }
  return {audio:{opening, photos, quizzes}, audioUnreadable};
}

async function readScenarioVideo(video) {
  if (!video) return null;
  try {
    let position = 0, media = false, metadata = false;
    for (let box = 0; box < 512 && position < video.size; box++) {
      const bytes = new Uint8Array(await video.slice(position, position + 16).arrayBuffer());
      if (bytes.length < 8) return null;
      const header = new DataView(bytes.buffer);
      const type = String.fromCharCode(...bytes.subarray(4, 8));
      let size = header.getUint32(0), headerBytes = 8;
      if (size === 1) {
        if (bytes.length < 16 || header.getUint32(8) !== 0) return null;
        size = header.getUint32(12);
        headerBytes = 16;
      } else if (size === 0) {
        size = video.size - position;
      }
      if (size < headerBytes || position + size > video.size ||
          (position === 0 && (type !== 'ftyp' || size < headerBytes + 8 || size > 4096))) return null;
      media ||= type === 'mdat' && size > headerBytes;
      metadata ||= type === 'moov' && size > headerBytes;
      position += size;
    }
    return position === video.size && media && metadata ? video : null;
  } catch {
    return null;
  }
}

async function readScenarioVideos(file, start, entries, emptyVideos, expectedEnd) {
  if (start === null || !Array.isArray(entries) || entries.length !== emptyVideos.length) {
    return {videos:emptyVideos, videoUnreadable:true};
  }
  let end = 0, videoUnreadable = false;
  const clips = entries.map(entry => {
    if (entry === null) return null;
    const {offset, size} = entry ?? {};
    if (!Number.isSafeInteger(offset) || offset < end || !validVideoSize(size) ||
        offset + size > MAX_SCENARIO_VIDEO_BYTES) {
      videoUnreadable = true;
      return null;
    }
    videoUnreadable ||= offset !== end;
    end = offset + size;
    return start + end <= expectedEnd && start + end <= file.size
      ? file.slice(start + offset, start + end, mp4Type) : null;
  });
  const videos = await Promise.all(clips.map(readScenarioVideo));
  videoUnreadable ||= start + end !== expectedEnd || entries.some((entry, index) => entry !== null && !videos[index]);
  return {videos, videoUnreadable};
}

function readScenarioBackgroundAudio(file, start, entry) {
  const {name, type, size} = entry ?? {};
  if (start === null || !backgroundAudioTypes.has(type) || !validBackgroundAudioSize(size) ||
      start + size !== file.size) return null;
  return {name:backgroundAudioName(name), blob:file.slice(start, start + size, type)};
}

export async function readScenario(file) {
  const header = await file.slice(0, HEADER_BYTES).arrayBuffer();
  const packed = new TextDecoder().decode(header.slice(0, 8)) === MAGIC;
  if (!packed && file.size > MAX_MANIFEST_BYTES) throw Error('시나리오 파일 형식을 확인해 주세요.');
  let raw;
  let position;
  try {
    if (packed) {
      const size = new DataView(header).getUint32(8, true);
      position = HEADER_BYTES + size;
      if (!size || size > MAX_MANIFEST_BYTES || position > file.size) throw Error();
      raw = JSON.parse(await file.slice(HEADER_BYTES, position).text());
    } else {
      raw = JSON.parse(await file.text());
    }
  } catch {
    throw Error('시나리오 파일을 읽을 수 없어요. 파일이 손상됐거나 지원하지 않는 형식이에요.');
  }
  const scenario = readMetadata(raw);
  const emptyAudio = {opening:null, photos:scenario.photos.map(() => null), quizzes:[]};
  const emptyVideos = {videos:scenario.photos.map(() => null), videoUnreadable:false};
  const emptyBackground = {backgroundAudio:null, backgroundAudioUnreadable:false};
  if (!packed) {
    return {
      ...scenario, images:scenario.photos.map(() => null), audio:emptyAudio, audioUnreadable:false,
      ...emptyVideos, ...emptyBackground
    };
  }
  if (!Array.isArray(raw.images) || raw.images.length !== scenario.photos.length) {
    throw Error('시나리오 파일의 사진 목록이 올바르지 않아요.');
  }
  const images = raw.images.map(entry => {
    if (entry === null) return null;
    if (!entry || !Number.isInteger(entry.size) || entry.size <= 0 || entry.size > MAX_PHOTO_BYTES ||
        !imageTypes.has(entry.type) || position + entry.size > file.size) {
      throw Error('시나리오 파일에서 사진을 읽을 수 없어요.');
    }
    const image = file.slice(position, position + entry.size, entry.type);
    position += entry.size;
    return image;
  });
  const hasVideos = raw.videos !== undefined;
  const hasBackground = raw.backgroundAudio !== undefined;
  if (raw.audio === undefined && !hasVideos && !hasBackground && position !== file.size) {
    throw Error('시나리오 파일의 크기가 사진 정보와 맞지 않아요.');
  }
  const offset = raw.backgroundAudio?.offset;
  const backgroundStart = Number.isSafeInteger(offset) && offset >= 0 &&
    offset <= MAX_SCENARIO_AUDIO_BYTES + MAX_SCENARIO_VIDEO_BYTES &&
    (hasVideos || raw.audio !== undefined || offset === 0) ? position + offset : null;
  const mediaEnd = backgroundStart ?? file.size;
  const audioBytes = raw.videos?.audioBytes;
  const videoStart = Number.isInteger(audioBytes) && audioBytes >= 0 && audioBytes <= MAX_SCENARIO_AUDIO_BYTES &&
    (raw.audio !== undefined || audioBytes === 0) ? position + audioBytes : null;
  const [audio, video] = await Promise.all([
    raw.audio === undefined ? {audio:emptyAudio, audioUnreadable:false} :
      readScenarioAudio(file, position, raw.audio, emptyAudio, hasVideos ? videoStart : mediaEnd),
    hasVideos ? readScenarioVideos(file, videoStart, raw.videos?.clips, emptyVideos.videos, mediaEnd) : emptyVideos
  ]);
  const backgroundAudio = hasBackground ? readScenarioBackgroundAudio(file, backgroundStart, raw.backgroundAudio) : null;
  return { ...scenario, images, ...audio, ...video, backgroundAudio, backgroundAudioUnreadable:hasBackground && !backgroundAudio };
}
