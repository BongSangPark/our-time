import { MAX_PHOTO_QUESTIONS } from './photo-quizzes.js';

export function readQuizEditor(editor) {
  return Array.from(editor.querySelectorAll('fieldset'), row => ({
    question: row.querySelector('[data-entry=question]').value.trim(),
    answer: row.querySelector('[data-entry=answer]').value.trim(),
    wrong: row.querySelector('[data-entry=wrong]').value.split(',')
      .map(text => text.trim()).filter(Boolean).slice(0, 2)
  })).filter(entry => entry.question || entry.answer || entry.wrong.length);
}

export function mountQuizEditor(editor, questions, onChange = () => {}) {
  const rows = document.createElement('div');
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'quiz-add';
  add.textContent = '+ 질문 추가';
  editor.replaceChildren(rows, add);

  function renumber() {
    Array.from(rows.children).forEach((row, index) => {
      row.querySelector('legend').textContent = `질문 ${index + 1}`;
    });
    add.disabled = rows.children.length >= MAX_PHOTO_QUESTIONS;
    add.title = `사진 한 장에 최대 ${MAX_PHOTO_QUESTIONS}개`;
  }

  function insert(entry = {}) {
    const row = document.createElement('fieldset');
    row.className = 'quiz-entry';
    row.innerHTML = `
      <legend></legend>
      <label>질문<input data-entry="question" maxlength="90"></label>
      <label>정답<input data-entry="answer" maxlength="45"></label>
      <label>오답 2개 (쉼표 구분)<input data-entry="wrong" maxlength="92"></label>
      <button class="quiz-remove" type="button">질문 삭제</button>`;
    const questionInput = row.querySelector('[data-entry=question]');
    questionInput.defaultValue = entry.question ?? '';
    row.querySelector('[data-entry=answer]').defaultValue = entry.answer ?? '';
    row.querySelector('[data-entry=wrong]').defaultValue = (entry.wrong ?? []).join(', ');
    row.querySelector('.quiz-remove').addEventListener('click', () => {
      const nextQuestion = (row.nextElementSibling ?? row.previousElementSibling)
        ?.querySelector('[data-entry=question]');
      row.remove();
      renumber();
      changed();
      (nextQuestion ?? add).focus();
    });
    rows.append(row);
    return questionInput;
  }

  for (const entry of questions) insert(entry);
  if (!rows.children.length) insert();
  renumber();
  const original = JSON.stringify(readQuizEditor(editor));

  function changed() {
    const current = readQuizEditor(editor);
    editor.toggleAttribute('data-quiz-edited', JSON.stringify(current) !== original);
    onChange(current);
  }

  rows.addEventListener('input', changed);
  add.addEventListener('click', () => {
    if (add.disabled) return;
    const question = insert();
    renumber();
    question.focus();
  });
}
