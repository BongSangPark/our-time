import { CHAPTERS } from './film.js?v=1.5';

const STORAGE_KEY = 'memoryfilm.studio.chapters.v1';
const MAX_CHAPTERS = 60;
const normalizeName = name => name.normalize('NFC').trim().slice(0, 30);
const numbered = (name, index) => `${index + 1}장 · ${name}`;

export function chapterNamesFromStorage(value) {
  if (!Array.isArray(value)) return [...CHAPTERS];
  const names = [...new Set(value.filter(name => typeof name === 'string')
    .map(normalizeName).filter(Boolean))].slice(0, MAX_CHAPTERS);
  return names.length ? names : [...CHAPTERS];
}

export function editChapterList(names, { action, index, name = '', destination }) {
  const rows = names.map((label, oldIndex) => ({ label, oldIndex }));
  const selected = rows[index];
  if (action !== 'add' && !selected) throw Error('관리할 장을 선택해 주세요.');

  let focus = index;
  if (action === 'add' || action === 'rename') {
    const label = normalizeName(name);
    if (!label) throw Error('장 이름을 입력해 주세요.');
    if (rows.some(row => row !== selected && row.label.toLowerCase() === label.toLowerCase())) {
      throw Error('같은 이름의 장이 이미 있어요.');
    }
    if (action === 'add') {
      if (rows.length >= MAX_CHAPTERS) throw Error(`이야기의 장은 최대 ${MAX_CHAPTERS}개까지 추가할 수 있어요.`);
      focus = rows.length;
      rows.push({ label });
    } else {
      selected.label = label;
    }
  } else if (action === 'delete') {
    if (rows.length === 1) throw Error('이야기의 장을 한 개 이상 남겨 주세요.');
    const target = rows[destination];
    if (!target || target === selected) throw Error('사진을 옮길 장을 선택해 주세요.');
    rows.splice(index, 1);
    focus = rows.indexOf(target);
  } else if (action === 'up' || action === 'down') {
    focus = index + (action === 'up' ? -1 : 1);
    if (!rows[focus]) throw Error('더 이동할 수 없어요.');
    [rows[index], rows[focus]] = [rows[focus], selected];
  } else {
    throw Error('장 관리 작업을 확인해 주세요.');
  }

  const oldToNew = [];
  rows.forEach((row, newIndex) => {
    if (row.oldIndex !== undefined) oldToNew[row.oldIndex] = newIndex;
  });
  if (action === 'delete') oldToNew[index] = focus;
  return { names:rows.map(row => row.label), oldToNew, focus };
}

export function initChapters({ countPhotos, onChange, canEdit }) {
  const $ = id => document.getElementById(id);
  let names;
  try {
    names = chapterNamesFromStorage(JSON.parse(localStorage.getItem(STORAGE_KEY)));
  } catch {
    names = [...CHAPTERS];
  }
  const dialog = $('chapterDialog');
  const select = $('chapterSelect');
  const name = $('chapterName');
  const newName = $('newChapterName');
  const destination = $('chapterDestination');
  const deletePanel = $('chapterDeletePanel');
  const message = $('chapterMessage');

  function fill(target, chosen) {
    target.replaceChildren(...names.map((label, index) => new Option(numbered(label, index), index)));
    target.value = String(chosen);
  }

  function syncEditor() {
    const index = Number(select.value);
    name.value = names[index];
    $('chapterUp').disabled = index === 0;
    $('chapterDown').disabled = index === names.length - 1;
    $('chapterDelete').disabled = names.length < 2;
    deletePanel.hidden = true;
  }

  function apply(action, value, target) {
    if (!canEdit()) {
      message.textContent = '현재 작업이 끝난 뒤 장을 관리해 주세요.';
      return;
    }
    const index = Number(select.value);
    try {
      const result = editChapterList(names, {
        action, index:action === 'add' ? undefined : index, name:value, destination:target
      });
      names = result.names;
      onChange(result.oldToNew, action === 'delete' ? index : null);
      fill(select, result.focus);
      syncEditor();
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(names));
        message.textContent = '장 목록을 저장했어요.';
      } catch {
        message.textContent = '장 목록을 이 화면에 반영했어요. 브라우저에 목록을 저장할 수 없어요.';
      }
      return true;
    } catch (error) {
      message.textContent = error.message;
    }
  }

  select.onchange = syncEditor;
  $('chapterRenameForm').onsubmit = event => {
    event.preventDefault();
    apply('rename', name.value);
  };
  $('chapterAddForm').onsubmit = event => {
    event.preventDefault();
    if (apply('add', newName.value)) newName.value = '';
  };
  $('chapterUp').onclick = () => apply('up');
  $('chapterDown').onclick = () => apply('down');
  $('chapterDelete').onclick = () => {
    const index = Number(select.value);
    const count = countPhotos(index);
    $('chapterDeleteNote').textContent = count
      ? `‘${names[index]}’에 배정된 사진 ${count}장을 옮길 장을 선택해 주세요.`
      : `‘${names[index]}’을 삭제할까요?`;
    fill(destination, index === 0 ? 1 : index - 1);
    destination.querySelector(`option[value="${index}"]`).remove();
    if (count) {
      destination.prepend(new Option('옮길 장 선택', ''));
      destination.value = '';
    }
    $('chapterDestinationLabel').hidden = count === 0;
    $('confirmChapterDelete').disabled = count > 0;
    deletePanel.hidden = false;
    if (count) destination.focus();
    else $('cancelChapterDelete').focus();
  };
  destination.onchange = () => {
    $('confirmChapterDelete').disabled = destination.value === '';
  };
  $('cancelChapterDelete').onclick = () => {
    deletePanel.hidden = true;
    $('chapterDelete').focus();
  };
  $('confirmChapterDelete').onclick = () => {
    if (destination.value && apply('delete', undefined, Number(destination.value))) select.focus();
  };
  $('chapterClose').onclick = () => dialog.close();

  return {
    get names() { return names; },
    openProject(projectNames) { names = chapterNamesFromStorage(projectNames); },
    fill,
    open(index = 0) {
      if (!canEdit() || dialog.open) return;
      fill(select, index);
      syncEditor();
      newName.value = '';
      message.textContent = '';
      dialog.showModal();
    }
  };
}
