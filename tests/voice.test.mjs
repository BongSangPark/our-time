import assert from 'node:assert/strict';
import test from 'node:test';
import {narrationMatches} from '../api/voice.mjs';

test('narration accepts the spoken Korean values of written digits', () => {
  assert.equal(narrationMatches('별빛 기록 2', '별빛 기록 이.'), true);
  assert.equal(narrationMatches('별빛 기록 ２', '별빛 기록 둘.'), true);
  assert.equal(narrationMatches('사진 3장', '사진 세 장'), true);
  assert.equal(narrationMatches('2026년의 이야기', '이천이십육 년의 이야기'), true);
  assert.equal(narrationMatches('기록 02', '기록 공이.'), true);
  assert.equal(narrationMatches('우리의 시간, 시작합니다.', '우리의 시간 시작합니다.'), true);
});

test('narration rejects changed numbers, skipped text, and additional words', () => {
  assert.equal(narrationMatches('별빛 기록 2', '별빛 기록 삼.'), false);
  assert.equal(narrationMatches('별빛 기록 2', '별빛 기록.'), false);
  assert.equal(narrationMatches('별빛 기록 2', '별빛 기록 이의 추억.'), false);
  assert.equal(narrationMatches('별빛 기록 2', '이'), false);
  assert.equal(narrationMatches('기록 2.1', '기록 이십일.'), false);
  assert.equal(narrationMatches('기록 02', '기록 이.'), false);
  assert.equal(narrationMatches('별빛 기록 2', ''), false);
});
