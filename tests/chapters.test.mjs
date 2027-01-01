import test from 'node:test';
import assert from 'node:assert/strict';
import { chapterNamesFromStorage, editChapterList } from '../studio/chapters.js';
import { CHAPTERS, draw } from '../studio/film.js';

test('장 이름과 순서를 저장하고 사진 배정을 올바르게 옮긴다', () => {
  assert.deepEqual(chapterNamesFromStorage(null), CHAPTERS);
  const added = editChapterList(CHAPTERS, { action:'add', name:' 첫 여행 ' });
  assert.equal(added.focus, 5);
  assert.deepEqual(added.oldToNew, [0, 1, 2, 3, 4]);
  assert.throws(() => editChapterList(added.names, { action:'add', name:'첫 여행' }), /같은 이름/);
  const renamed = editChapterList(added.names, { action:'rename', index:5, name:'우리의 첫 여행' });
  const moved = editChapterList(renamed.names, { action:'up', index:5 });
  assert.deepEqual(moved.oldToNew, [0, 1, 2, 3, 5, 4]);
  assert.deepEqual(chapterNamesFromStorage(JSON.parse(JSON.stringify(moved.names))), moved.names);
  assert.equal(moved.names[4], '우리의 첫 여행');
  assert.throws(() => editChapterList(moved.names, { action:'delete', index:4 }), /옮길 장/);
  const deleted = editChapterList(moved.names, { action:'delete', index:4, destination:5 });
  assert.equal(deleted.names[deleted.oldToNew[4]], '오늘 그리고 내일');
  assert.equal(deleted.oldToNew[4], deleted.oldToNew[5]);
  assert.throws(() => editChapterList(['마지막 장'], { action:'delete', index:0 }), /한 개 이상/);
});

test('여섯 번째 장 사진에도 장 이름과 배경을 렌더링한다', () => {
  const texts = [];
  const gradient = [];
  const noop = () => {};
  const ctx = {
    canvas:{width:1920,height:1080},
    clearRect:noop, fillRect:noop, save:noop, restore:noop, scale:noop,
    createLinearGradient:() => ({ addColorStop:(_offset, color) => gradient.push(color) }),
    measureText:text => ({ width:text.length * 24 }),
    fillText:text => texts.push(text)
  };
  draw(ctx, { type:'photo', chapter:5, chapterName:'우리의 첫 여행', caption:'함께 떠난 날' });
  assert.ok(texts.includes('CHAPTER 06  ·  우리의 첫 여행'));
  assert.deepEqual(gradient.slice(0, 2), ['#302a23', '#252820']);
});
