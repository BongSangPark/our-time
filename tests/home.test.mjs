import test from 'node:test';
import assert from 'node:assert/strict';
import { editorSnapshot, guardHome } from '../studio/home.js';

function editor() {
  const link = new EventTarget();
  const move = new EventTarget();
  const message = {textContent:'저장하지 않은 내용'};
  const dialog = {
    open:false,
    querySelector(id) { return id === '#leaveMessage' ? message : move; },
    showModal() { this.open = true; },
    close() { this.open = false; }
  };
  const fields = ['우리의 시간','기념일','female','emotion','8',true,true,false];
  const photos = [{src:'a',date:'2026',chapter:0,caption:'처음',question:'어디?',answer:'서울',wrong:['제주','부산']},{src:'b'}];
  const read = () => editorSnapshot(fields,photos);
  let progress = '';
  const home = guardHome({link,dialog,read,pending:()=>progress});
  const click = (options={}) => link.dispatchEvent(Object.assign(new Event('click',{cancelable:true}),{button:0,...options}));
  return {home,read,dialog,fields,photos,click,message,setProgress(text){progress=text;}};
}

test('변경 전과 되돌린 상태는 바로 이동하고 취소하면 편집을 유지한다', () => {
  const {fields,dialog,click} = editor();
  assert.equal(click(),true);
  fields[0] = '제목 수정';
  assert.equal(click({ctrlKey:true}),true);
  assert.equal(click({metaKey:true}),true);
  assert.equal(click(),false);
  assert.equal(dialog.open,true);
  dialog.close();
  assert.equal(fields[0],'제목 수정');
  assert.equal(click(),false);
  dialog.close();
  fields[0] = '우리의 시간';
  assert.equal(click(),true);
});

test('사진 추가·삭제·순서와 자막, 퀴즈, 제작 설정을 비교하고 재생 상태는 무시한다', () => {
  const {photos,fields,click,dialog,home} = editor();
  photos[0].img = {};
  photos[0].generated = '미리보기 자막';
  assert.equal(click(),true);
  for (const change of [
    () => photos.reverse(), () => photos.push({src:'c'}), () => photos.pop(),
    () => photos[1].caption = '다시 만난 날', () => photos[1].wrong[0] = '강릉',
    () => fields[4] = '12', () => fields[6] = false
  ]) {
    change();
    assert.equal(click(),false);
    dialog.close();
    home.markSaved();
    assert.equal(click(),true);
  }
});

test('저장 중 편집한 내용은 완료된 내보내기와 구분한다', () => {
  const {home,read,fields,click,dialog,setProgress,message} = editor();
  setProgress('저장 중');
  const exporting = read();
  assert.equal(click(),false);
  assert.equal(message.textContent,'저장 중');
  dialog.close();
  fields[1] = '다른 기념일';
  home.markSaved(exporting);
  setProgress('');
  assert.equal(click(),false);
  assert.equal(message.textContent,'저장하지 않은 내용');
  dialog.close();
  home.markSaved();
  assert.equal(click(),true);
});

test('같은 사진에 PixVerse 영상이 추가되면 저장 확인이 필요하다', () => {
  const {photos,click,dialog,home} = editor();
  photos[0].motion = {source:'pixverse', url:'blob:generated-clip'};
  assert.equal(click(),false);
  assert.equal(dialog.open,true);
  dialog.close();
  home.markSaved();
  assert.equal(click(),true);
});
