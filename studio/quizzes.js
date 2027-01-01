import { photoQuestions } from './photo-quizzes.js';

export function customQuizzes(photo, offset = 0) {
  return photoQuestions(photo)
    .filter(entry => entry.question.trim() && entry.answer.trim())
    .map(({ question, answer, wrong }, index) => {
      const options = [...new Set([answer, ...(wrong ?? [])].filter(Boolean))];
      for (const fallback of ['다른 답', '잘 모르겠어요', '기억이 나지 않아요']) {
        if (options.length >= 3) break;
        if (!options.includes(fallback)) options.push(fallback);
      }
      const choices = options.slice(0, 3);
      choices.push(...choices.splice((offset + index) % choices.length, 1));
      return { question, answer, options:choices, chapter:photo.chapter };
    });
}

export function yearQuiz(photo) {
  const match = (photo.date ?? '').match(/^(19|20)\d{2}/);
  if (!match) return null;
  const year = Number(match[0]);
  return {
    question:'이 사진에 기록한 연도는 언제일까요?',
    answer:`${year}년`,
    options:[`${year - 3}년`, `${year}년`, `${year + 3}년`],
    chapter:photo.chapter
  };
}

export function chapterQuizzes(photos) {
  const custom = photos.flatMap((photo, index) => customQuizzes(photo, photo.chapter + index));
  if (custom.length) return custom;
  const fallback = photos.map(yearQuiz).find(Boolean);
  return fallback ? [fallback] : [];
}
