import assert from 'node:assert/strict';
import test from 'node:test';
import { FILM_FPS, FilmClips } from '../studio/film.js';

function replaceVideoDocument(t, video) {
  const document = {
    createElement(tag) { assert.equal(tag, 'video'); return video; }
  };
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {value:document, configurable:true});
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
  });
}

test('모션 포토를 지정한 속도로 재생하고 자막이 남으면 마지막 프레임을 유지한다', t => {
  const video = {
    readyState:2,
    currentTime:0,
    playbackRate:1,
    playCalls:0,
    pauseCalls:0,
    async play() { this.playCalls++; },
    pause() { this.pauseCalls++; }
  };
  replaceVideoDocument(t, video);
  const clips = new FilmClips();
  const segment = {motion:{url:'blob:motion-photo', length:2.5}, motionRate:.92, seconds:4};
  const frame = (segment, offset, playing = true) =>
    clips.frame([segment], {seg:segment, index:0, offset}, playing);

  assert.equal(frame(segment, 1.5), video);
  assert.equal(video.playbackRate, .92);
  assert.equal(video.currentTime, 1.5 * .92);
  assert.equal(video.playCalls, 1);

  frame(segment, 3);
  assert.equal(video.currentTime, 2.5 - 1 / FILM_FPS);
  assert.equal(video.pauseCalls, 1);
  frame(segment, 3.5);
  assert.equal(video.currentTime, 2.5 - 1 / FILM_FPS);
  assert.equal(video.playCalls, 1);

  frame({...segment, motionRate:undefined}, 1.5, false);
  assert.equal(video.playbackRate, 1);
  assert.equal(video.currentTime, 1.5);
});

test('모션 포토를 재생할 때 느린 탐색을 기다리며 같은 시점을 반복해서 읽지 않는다', t => {
  const seeks = [];
  const video = {
    readyState:4,
    playbackRate:1,
    seeking:false,
    playCalls:0,
    seekTime:0,
    get currentTime() { return this.seekTime; },
    set currentTime(time) {
      seeks.push(time);
      this.seekTime = time;
      this.seeking = true;
      this.readyState = 1;
    },
    async play() { this.playCalls++; }
  };
  replaceVideoDocument(t, video);
  const clips = new FilmClips();
  const segment = {motion:{url:'blob:motion-photo', length:2.5}, motionRate:.92, seconds:4};
  const frame = offset => clips.frame([segment], {seg:segment, index:0, offset}, true);

  assert.equal(frame(0.2), null);
  assert.equal(clips.buffering, true);
  assert.equal(video.playCalls, 1);
  assert.deepEqual(seeks, [0.2 * .92]);

  video.seeking = false;
  video.readyState = 4;
  assert.equal(frame(0.24), video);
  assert.equal(clips.buffering, false);
  assert.equal(video.playCalls, 1);
  assert.deepEqual(seeks, [0.2 * .92]);

  assert.equal(frame(0.8), null);
  assert.deepEqual(seeks, [0.2 * .92, 0.8 * .92]);
  video.seeking = false;
  video.readyState = 4;
  assert.equal(frame(1.14), video);
  assert.deepEqual(seeks, [0.2 * .92, 0.8 * .92]);
});

test('Wan 영상의 마지막 부분은 재생하지 않고 그 직전 프레임을 유지한다', t => {
  const video = {readyState:2, currentTime:0, playbackRate:1, async play() {}, pause() {}};
  replaceVideoDocument(t, video);
  const clips = new FilmClips();
  const segment = {motion:{source:'wan', url:'blob:wan', length:73 / 24}, seconds:5};

  assert.equal(clips.frame([segment], {seg:segment, index:0, offset:4}, true), video);
  assert.equal(video.currentTime, segment.motion.length - .35 - 1 / FILM_FPS);
});

test('영상이 버퍼링 중이어도 전환 시점에는 정지 사진으로 넘어간다', t => {
  const video = {
    readyState:2,
    currentTime:0,
    playbackRate:1,
    async play() {},
    pause() {},
    removeAttribute() {},
    load() {}
  };
  replaceVideoDocument(t, video);
  const clips = new FilmClips();
  const segment = {motion:{url:'blob:motion-photo', length:2.5}, motionRate:.92, seconds:8, caption:'우리의 시간'};
  const boundary = (segment.motion.length - 1 / FILM_FPS) / segment.motionRate;
  const frame = offset => clips.frame([segment], {seg:segment, index:0, offset}, true);

  assert.equal(frame(boundary - .1), video);
  video.readyState = 1;
  assert.equal(clips.buffering, true);
  assert.equal(frame(boundary), null);
  assert.equal(clips.buffering, false);
  assert.equal(clips.slots.size, 0);
});
