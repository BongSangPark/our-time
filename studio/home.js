import { photoQuestions } from './photo-quizzes.js';

// The preview's "dirty" flag is cleared by building a film. A preview is not a save.
export function editorSnapshot(fields, photos) {
  return JSON.stringify([
    fields,
    photos.map(photo => [photo.src, photo.date, photo.caption, photo.chapter, photoQuestions(photo),
      photo.motion?.source === 'pixverse' || photo.motion?.source === 'wan' ? photo.motion.url : null])
  ]);
}

export function guardHome({ link, dialog, read, pending, save }) {
  let saved = read();
  let nextAction;
  const message = dialog.querySelector('#leaveMessage');
  const warning = message.textContent;
  const saveButton = save && dialog.querySelector('#leaveSave');
  function confirmLeave(action) {
    const progress = pending();
    if (!progress && saved === read()) return false;
    nextAction = action;
    message.textContent = progress || warning;
    if (saveButton) saveButton.hidden = Boolean(progress);
    if (!dialog.open) dialog.showModal();
    return true;
  }
  link.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
        event.shiftKey || event.altKey) return;
    if (confirmLeave(() => location.assign(link.href))) event.preventDefault();
  });
  function move() {
    dialog.close();
    nextAction();
  }
  dialog.querySelector('#leaveHome').addEventListener('click', move);
  saveButton?.addEventListener('click', () => {
    try {
      save();
      move();
    } catch {
      message.textContent = '시나리오 저장에 실패했어요. 계속 편집한 뒤 다시 시도해 주세요.';
    }
  });
  return {
    leave(action) { if (!confirmLeave(action)) action(); },
    hasChanges() { return saved !== read(); },
    markSaved(snapshot = read()) { saved = snapshot; }
  };
}
