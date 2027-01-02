import test from 'node:test';
import assert from 'node:assert/strict';
import {
  backgroundAudioFileType, encodeNarrationWav, extractMotionPhoto, matchPhotoNames, packScenario, readScenario
} from '../studio/scenario.js';

const story = {
  title:'우리의 영화',
  occasion:'졸업식',
  chapters:['처음','졸업식'],
  photos:[
    {
      name:'graduation.png', date:'2026-12-30', caption:'졸업한 날', chapter:1, manualChapter:true,
      quizzes:[{question:'어떤 날인가요?',answer:'졸업식',wrong:['생일','방학']}]
    },
    {name:'missing.jpg',caption:'다시 연결할 사진',chapter:0}
  ]
};

test('편집용 시나리오에서 원본 사진과 자막, 장, 퀴즈를 다시 읽는다', async () => {
  const png = new Blob([Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WzVUAAAAASUVORK5CYII=',
    'base64'
  )], { type:'image/png' });
  const archive = packScenario(story, [png, null]);
  const restored = await readScenario(archive);
  assert.equal(restored.title, story.title);
  assert.equal(restored.occasion, story.occasion);
  assert.deepEqual(restored.chapters, story.chapters);
  assert.deepEqual(restored.photos[0], {...story.photos[0], sample:false});
  assert.equal(restored.images[0].type, png.type);
  assert.deepEqual(await restored.images[0].arrayBuffer(), await png.arrayBuffer());
  assert.equal(restored.images[1], null);
  assert.deepEqual(restored.audio, {opening:null,photos:[null,null],quizzes:[]});
  assert.equal(restored.audioUnreadable, false);
  assert.deepEqual(restored.videos, [null,null]);
  assert.equal(restored.videoUnreadable, false);
  assert.equal(restored.music, true);
  assert.equal(restored.backgroundAudio, null);
  await assert.rejects(readScenario(archive.slice(0,archive.size-1)), /사진을 읽을 수 없어요/);
});

test('기존 JSON 시나리오는 원본 연결이 필요한 상태로 불러온다', async () => {
  const legacy = {...story, photos:[{name:'old.jpg',caption:'이전 자막',question:'어디?',answer:'학교'}]};
  const restored = await readScenario(new Blob([JSON.stringify(legacy)]));
  assert.equal(restored.photos[0].caption,'이전 자막');
  assert.deepEqual(restored.photos[0].quizzes,[{question:'어디?',answer:'학교',wrong:[]}]);
  assert.deepEqual(restored.images,[null]);
  assert.deepEqual(restored.audio, {opening:null,photos:[null],quizzes:[]});
  assert.equal(restored.audioUnreadable, false);
  assert.deepEqual(restored.videos, [null]);
  assert.equal(restored.videoUnreadable, false);
  await assert.rejects(readScenario(new Blob(['not a scenario'])), /읽을 수 없어요/);
});

test('제목에 맞는 영화 아이콘을 시나리오에 저장하고 다시 불러온다', async () => {
  const dataUrl = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAfQ0Uo3rP+BiOh/AAA=';
  const filmIcon = { title:story.title, dataUrl };
  const restored = await readScenario(packScenario({...story, filmIcon}, [null,null]));
  assert.deepEqual(restored.filmIcon, filmIcon);

  const invalidIcons = [
    {...filmIcon, title:'다른 영화'},
    {...filmIcon, dataUrl:'https://example.invalid/movie-icon.webp'},
    {...filmIcon, dataUrl:dataUrl.replace('image/webp', 'image/svg+xml')},
    {...filmIcon, dataUrl:dataUrl.slice(0,-4)}
  ];
  for (const invalid of invalidIcons) {
    const legacy = await readScenario(new Blob([JSON.stringify({...story, filmIcon:invalid})]));
    assert.equal(legacy.filmIcon, undefined);
    assert.equal(legacy.photos.length, story.photos.length);
  }
});

function narration(...channels) {
  const samples = channels.map(channel => Float32Array.from(channel));
  return encodeNarrationWav({
    sampleRate:48000,
    numberOfChannels:samples.length,
    length:samples[0].length,
    getChannelData:index => samples[index]
  });
}

test('오프닝과 사진별 음성을 WAV로 저장하고 순서대로 다시 읽는다', async () => {
  const opening = narration([-1,0,1]);
  const voice = narration([0.5,-1],[0,1]);
  const original = new Blob(['photo'], {type:'image/png'});
  const scenario = {...story, photos:[{...story.photos[0], generated:'AI가 다듬은 자막'}, story.photos[1]]};
  const file = packScenario(scenario, [original,null], {opening, photos:[null,voice]});
  const restored = await readScenario(file);
  assert.equal(restored.audioUnreadable, false);
  assert.deepEqual(restored.audio.quizzes, []);
  assert.equal(await restored.images[0].text(), 'photo');
  assert.equal(restored.photos[0].caption, story.photos[0].caption);
  assert.equal(restored.photos[0].generated, scenario.photos[0].generated);
  assert.equal(restored.audio.opening.type, 'audio/wav');
  assert.deepEqual(await restored.audio.opening.arrayBuffer(), await opening.arrayBuffer());
  assert.equal(restored.audio.photos[0], null);
  const wav = Buffer.from(await restored.audio.photos[1].arrayBuffer());
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.deepEqual([44,46,48,50].map(offset => wav.readInt16LE(offset)), [16384,0,-32768,32767]);
});

test('잘린 음성이 있어도 사진, 자막과 정상 음성은 읽을 수 있다', async () => {
  const opening = narration([0.25,0,-0.25]);
  const lastVoice = narration([-0.5,0.5]);
  const file = packScenario(story, [null,null], {opening, photos:[null,lastVoice]});
  const restored = await readScenario(file.slice(0,file.size - 1));
  assert.equal(restored.audioUnreadable, true);
  assert.equal(restored.photos[1].caption, story.photos[1].caption);
  assert.deepEqual(await restored.audio.opening.arrayBuffer(), await opening.arrayBuffer());
  assert.deepEqual(restored.audio.photos, [null,null]);
  assert.throws(() => packScenario(story, [null,null], {opening, photos:[lastVoice]}), /음성 목록/);
});

test('퀴즈 질문별 음성을 저장하고 손상된 항목을 건너뛴다', async () => {
  const opening = narration([.25,0,-.25]);
  const photoVoice = narration([.5,-.5]);
  const first = narration([.8,0,-.8]);
  const second = narration([.2,0,-.2,0]);
  const quizzes = [
    {question:' 어떤 날인가요? ', voice:first},
    {question:'몇 년도에 찍었나요?', voice:second}
  ];
  const file = packScenario(story, [null,null], {opening,photos:[photoVoice,null],quizzes});
  const restored = await readScenario(file);
  assert.equal(restored.audioUnreadable, false);
  assert.deepEqual(restored.audio.quizzes.map(entry => entry.question), ['어떤 날인가요?', '몇 년도에 찍었나요?']);
  assert.deepEqual(await restored.audio.quizzes[0].voice.arrayBuffer(), await first.arrayBuffer());
  assert.deepEqual(await restored.audio.quizzes[1].voice.arrayBuffer(), await second.arrayBuffer());

  const firstStart = file.size - first.size - second.size;
  const damaged = new Blob([file.slice(0,firstStart), new Uint8Array(first.size), file.slice(firstStart + first.size)]);
  const recovered = await readScenario(damaged);
  assert.equal(recovered.audioUnreadable, true);
  assert.deepEqual(await recovered.audio.opening.arrayBuffer(), await opening.arrayBuffer());
  assert.deepEqual(await recovered.audio.photos[0].arrayBuffer(), await photoVoice.arrayBuffer());
  assert.deepEqual(recovered.audio.quizzes.map(entry => entry.question), ['몇 년도에 찍었나요?']);
  assert.deepEqual(await recovered.audio.quizzes[0].voice.arrayBuffer(), await second.arrayBuffer());

  const duplicate = [...quizzes, {question:'어떤 날인가요?', voice:second}];
  assert.throws(() => packScenario(story, [null,null], {photos:[null,null],quizzes:duplicate}), /퀴즈 질문 음성 목록/);
});

test('원본 사진은 같은 이름의 고유한 항목에만 자동으로 연결한다', () => {
  const first = {name:'FIRST.JPG'};
  const second = {name:'졸업.png'.normalize('NFD')};
  const ambiguous = [{name:'Same.jpg'},{name:'same.jpg'}];
  const originals = [second, first, ...ambiguous];
  const expected = ['first.jpg','졸업.png','same.jpg','absent.jpg'].map(name=>({name}));
  assert.deepEqual(matchPhotoNames(expected,originals),[first,second,null,null]);
  assert.deepEqual(matchPhotoNames([{name:'first.jpg'},{name:'First.JPG'}],[first]),[null,null]);
});

function box(type, payload) {
  const bytes = Buffer.alloc(8 + payload.length);
  bytes.writeUInt32BE(bytes.length);
  bytes.write(type, 4, 4, 'ascii');
  Buffer.from(payload).copy(bytes, 8);
  return bytes;
}

function motionClip(payloadSize) {
  return Buffer.concat([
    box('ftyp', Buffer.from([0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0])),
    box('mdat', Buffer.alloc(payloadSize, 1)),
    box('moov', Buffer.from([2]))
  ]);
}

test('사용자 배경음악을 사진, 음성, 영상과 함께 저장하고 분리해서 불러온다', async () => {
  const image = new Blob(['photo'], {type:'image/png'});
  const voice = narration([0.25,0,-0.25]);
  const video = new Blob([motionClip(26)], {type:'video/mp4'});
  const backgroundAudio = {name:'C:\\fakepath\\추억.wav', blob:narration([0.5,-0.5])};
  const file = packScenario({...story, music:false}, [image,null], {opening:voice,photos:[null,null]}, [video,null], backgroundAudio);
  const restored = await readScenario(file);
  assert.equal(restored.music, false);
  assert.equal(restored.backgroundAudioUnreadable, false);
  assert.equal(restored.backgroundAudio.name, '추억.wav');
  assert.equal(restored.backgroundAudio.blob.type, 'audio/wav');
  assert.deepEqual(await restored.backgroundAudio.blob.arrayBuffer(), await backgroundAudio.blob.arrayBuffer());
  assert.equal(await restored.images[0].text(), 'photo');
  assert.deepEqual(await restored.audio.opening.arrayBuffer(), await voice.arrayBuffer());
  assert.deepEqual(await restored.videos[0].arrayBuffer(), await video.arrayBuffer());

  const truncated = await readScenario(file.slice(0, file.size - 1));
  assert.equal(truncated.backgroundAudio, null);
  assert.equal(truncated.backgroundAudioUnreadable, true);
  assert.equal(truncated.audioUnreadable, false);
  assert.equal(truncated.videoUnreadable, false);
  assert.deepEqual(await truncated.audio.opening.arrayBuffer(), await voice.arrayBuffer());
  assert.deepEqual(await truncated.videos[0].arrayBuffer(), await video.arrayBuffer());
});

test('배경음악에 사용할 브라우저별 파일 형식을 해석한다', () => {
  assert.equal(backgroundAudioFileType(new Blob(['data']), 'TRACK.MP3'), 'audio/mpeg');
  assert.equal(backgroundAudioFileType(new Blob(['data'], {type:'audio/x-m4a'}), 'track.m4a'), 'audio/mp4');
  assert.equal(backgroundAudioFileType(new Blob(['data'], {type:'video/webm'}), 'track.webm'), 'audio/webm');
  assert.equal(backgroundAudioFileType(new Blob(['data'], {type:'application/octet-stream'}), 'track.opus'), 'audio/ogg');
  assert.equal(backgroundAudioFileType(new Blob(['data'], {type:'text/html'}), 'track.mp3'), '');
  assert.equal(backgroundAudioFileType(new Blob([], {type:'audio/wav'}), 'empty.wav'), '');
});

test('생성 영상과 퀴즈 음성을 사진 순서대로 함께 저장한다', async () => {
  const image = new Blob(['photo'], {type:'image/png'});
  const videoBytes = motionClip(26);
  const video = new Blob([videoBytes], {type:'video/mp4'});
  const voice = narration([0.25,0,-0.25]);
  const quizzes = [{question:'어떤 날인가요?',voice}];
  const file = packScenario(story, [image,null], {photos:[null,voice],quizzes}, [video,null]);
  const restored = await readScenario(file);
  assert.equal(await restored.images[0].text(), 'photo');
  assert.equal(restored.audioUnreadable, false);
  assert.deepEqual(await restored.audio.quizzes[0].voice.arrayBuffer(), await voice.arrayBuffer());
  assert.equal(restored.videoUnreadable, false);
  assert.equal(restored.videos[0].type, 'video/mp4');
  assert.deepEqual(Buffer.from(await restored.videos[0].arrayBuffer()), videoBytes);
  assert.equal(restored.videos[1], null);

  const withoutAudio = await readScenario(packScenario(story, [image,null], undefined, [null,video]));
  assert.equal(withoutAudio.audioUnreadable, false);
  assert.equal(withoutAudio.videoUnreadable, false);
  assert.equal(withoutAudio.videos[0], null);
  assert.deepEqual(Buffer.from(await withoutAudio.videos[1].arrayBuffer()), videoBytes);
  assert.throws(() => packScenario(story, [image,null], undefined, [video]), /영상 목록/);
  assert.throws(() => packScenario(story, [image,null], undefined, [null,image]), /MP4/);
});

test('시나리오에서 손상된 영상 또는 음성만 제외하고 나머지 미디어를 읽는다', async () => {
  const voice = narration([0,0.5]);
  const first = new Blob([motionClip(16)], {type:'video/mp4'});
  const last = new Blob([motionClip(28)], {type:'video/mp4'});
  const file = packScenario(story, [null,null], {opening:voice,photos:[null,null]}, [first,last]);
  const firstStart = file.size - first.size - last.size;
  const damaged = new Blob([file.slice(0,firstStart), new Uint8Array(first.size), last]);
  const recovered = await readScenario(damaged);
  assert.equal(recovered.videoUnreadable, true);
  assert.equal(recovered.audioUnreadable, false);
  assert.equal(recovered.videos[0], null);
  assert.deepEqual(await recovered.videos[1].arrayBuffer(), await last.arrayBuffer());

  const truncated = await readScenario(file.slice(0,file.size - 1));
  assert.equal(truncated.videoUnreadable, true);
  assert.equal(truncated.audioUnreadable, false);
  assert.deepEqual(await truncated.videos[0].arrayBuffer(), await first.arrayBuffer());
  assert.equal(truncated.videos[1], null);

  const damagedVoice = new Blob([file.slice(0,firstStart - voice.size), new Uint8Array(voice.size), first, last]);
  const restoredVideos = await readScenario(damagedVoice);
  assert.equal(restoredVideos.audioUnreadable, true);
  assert.equal(restoredVideos.videoUnreadable, false);
  assert.deepEqual(await restoredVideos.videos[0].arrayBuffer(), await first.arrayBuffer());
});

test('모션 포토에서 보조 영상과 촬영 영상을 분리하고 큰 원본 영상을 우선한다', async () => {
  const header = Buffer.concat([
    Buffer.from([0xff, 0xd8]), Buffer.from('GCamera:MotionPhotoPresentationTimestampUs="1589789"'), Buffer.from([0xff, 0xd9])
  ]);
  const preview = motionClip(4);
  const original = motionClip(18);
  const photo = new Blob([header, preview, 'MotionPhoto_Data', original, 'SEFT'], {type:'image/jpeg'});
  const extracted = await extractMotionPhoto(photo);
  assert.equal(extracted.shutter, 1.589789);
  assert.deepEqual(extracted.clips.map(clip => clip.type), ['video/mp4', 'video/mp4']);
  assert.deepEqual(Buffer.from(await extracted.clips[0].arrayBuffer()), original);
  assert.deepEqual(Buffer.from(await extracted.clips[1].arrayBuffer()), preview);
});

test('정지 사진과 잘린 영상 꼬리는 실제 촬영 장면으로 분류하지 않는다', async () => {
  const header = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const invalid = motionClip(36).subarray(0, -1);
  assert.equal(await extractMotionPhoto(new Blob([header, 'ftypmp42', 'padding'], {type:'image/jpeg'})), null);
  assert.equal(await extractMotionPhoto(new Blob([header, invalid], {type:'image/jpeg'})), null);
});
