import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {Music} from '../studio/film.js';

function installAudioMock(t, fetchTrack) {
  const started = [];
  class AudioContextMock {
    state = 'suspended';
    currentTime = 0;
    destination = {};

    async resume() { this.state = 'running'; }
    createMediaStreamDestination() { return {stream:{}}; }
    createGain() { return {gain:{value:0, setTargetAtTime() {}}, connect() {}, disconnect() {}}; }
    async decodeAudioData(bytes) {
      const header = new DataView(bytes);
      assert.equal(header.getUint32(0), 0x52494646); // RIFF
      assert.equal(header.getUint32(8), 0x57415645); // WAVE
      return {duration:header.getUint32(40, true) / header.getUint32(28, true)};
    }
    createBufferSource() {
      return {
        connect() {},
        disconnect() { this.disconnected = true; },
        start(time, offset) {
          this.startedAt = time;
          this.offset = offset;
          started.push(this);
        },
        stop(time) {
          this.stopped = true;
          this.stoppedAt = time;
        }
      };
    }
  }
  function forbiddenMediaElement() {
    assert.fail('Background sound should not use an HTMLAudioElement.');
  }
  for (const [name, value] of [['AudioContext', AudioContextMock], ['Audio', forbiddenMediaElement]]) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable:true, writable:true});
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    });
  }
  t.mock.method(globalThis, 'fetch', fetchTrack);
  return started;
}

async function bundledWav(url) {
  return new Response(await readFile(url));
}

test('업로드 음악은 장이 바뀌어도 이어지고 다시 재생할 때 영화 위치를 따른다', async t => {
  const started = installAudioMock(t, () => assert.fail('Custom music must not load a bundled track.'));
  const customMusic = {duration:5};
  const music = new Music();
  await music.start();
  assert.equal(await music.prepare(0, customMusic), customMusic);
  await music.set(0, true, {customMusic, elapsed:6});
  assert.equal(started[0].buffer, customMusic);
  assert.equal(started[0].loop, true);
  assert.equal(started[0].offset, 1);

  await music.set(1, true, {customMusic, elapsed:10});
  assert.equal(started.length, 1);
  await music.set(1, false, {customMusic, elapsed:10});
  assert.equal(started[0].stopped, true);
  await music.set(0, true, {customMusic, elapsed:17});
  assert.equal(started[1].offset, 2);
});

test('번들 배경음악을 Web Audio에서 반복 재생하고 멈춘 위치에서 이어 재생한다', async t => {
  let fetches = 0;
  const started = installAudioMock(t, async url => {
    fetches++;
    return bundledWav(url);
  });
  const music = new Music();
  await music.start();
  await music.set(0);
  assert.equal(started.length, 1);
  assert.equal(started[0].loop, true);
  assert.equal(started[0].offset, 0);

  music.ctx.currentTime = 2;
  music.stop();
  assert.equal(started[0].stopped, true);
  await music.set(0);
  assert.equal(started.length, 2);
  assert.equal(started[1].offset, 2);
  assert.equal(fetches, 1);
});

test('장을 전환하거나 재생을 멈춘 뒤에는 이전 배경음악 로드가 소리를 시작하지 않는다', async t => {
  const releases = new Map();
  const started = installAudioMock(t, async url => {
    const track = url.pathname.split('/').at(-1);
    if (track !== 'music-2.wav') await new Promise(resolve => releases.set(track, resolve));
    return bundledWav(url);
  });
  const music = new Music();
  await music.start();
  const oldChapter = music.set(0);
  await music.set(1);
  releases.get('music-1.wav')();
  await oldChapter;
  assert.equal(started.length, 1);
  assert.equal(started[0].stopped, undefined);

  const pausedChapter = music.set(2);
  music.stop();
  releases.get('music-3.wav')();
  await pausedChapter;
  assert.equal(started.length, 1);
  assert.equal(started[0].stopped, true);
});

test('다음 장의 음악이 느리게 준비돼도 배경음악을 끊지 않는다', async t => {
  let releaseNext;
  const started = installAudioMock(t, async url => {
    if (url.pathname.endsWith('/music-2.wav')) await new Promise(resolve => { releaseNext = resolve; });
    return bundledWav(url);
  });
  const music = new Music();
  await music.start();
  await music.set(0);
  music.ctx.currentTime = 3;
  const change = music.set(1);
  assert.equal(started.length, 1);
  assert.equal(started[0].stopped, undefined);

  music.ctx.currentTime = 4;
  releaseNext();
  await change;
  assert.equal(started.length, 2);
  assert.equal(started[1].startedAt, 4);
  assert.equal(started[1].offset, 0);
  assert.ok(started[0].stoppedAt > started[1].startedAt);
  assert.equal(started[0].disconnected, undefined);

  music.ctx.currentTime = 4.05;
  music.pauseMusic();
  assert.equal(started[0].disconnected, true);
  assert.equal(started[1].disconnected, true);
  await music.set(1);
  assert.ok(Math.abs(started[2].offset - .05) < 1e-8);
});

test('현재 장으로 돌아올 때 준비 중인 다른 장 음악을 재생하지 않는다', async t => {
  let releaseNext;
  const started = installAudioMock(t, async url => {
    if (url.pathname.endsWith('/music-2.wav')) await new Promise(resolve => { releaseNext = resolve; });
    return bundledWav(url);
  });
  const music = new Music();
  await music.start();
  await music.set(0);
  const change = music.set(1);
  await music.set(0);
  releaseNext();
  await change;
  assert.equal(started.length, 1);
  assert.equal(started[0].stopped, undefined);
});
