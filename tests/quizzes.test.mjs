import test from 'node:test';
import assert from 'node:assert/strict';
import { chapterQuizzes } from '../studio/quizzes.js';
import { editorSnapshot } from '../studio/home.js';
import { draw } from '../studio/film.js';

test('같은 사진과 같은 장에 있는 질문을 모두 영화에 넣고 옛 질문도 읽는다', () => {
  const questions = [
    { question:'첫 질문', answer:'서울', wrong:['인천','부산'] },
    { question:'둘째 질문', answer:'봄', wrong:['여름'] }
  ];
  const photos = [
    { chapter:0, date:'2001' },
    { chapter:0, quizzes:questions },
    { chapter:0, question:'기존 질문', answer:'집', wrong:['학교'] }
  ];
  const movie = chapterQuizzes(photos);
  assert.deepEqual(movie.map(quiz => quiz.question), ['첫 질문','둘째 질문','기존 질문']);
  assert.ok(movie.every(quiz => quiz.options.length === 3 && quiz.options.includes(quiz.answer)));
  const before = editorSnapshot([], photos);
  questions[1].answer = '가을';
  assert.notEqual(editorSnapshot([], photos), before);
  assert.deepEqual(chapterQuizzes(photos.slice(0, 1)).map(quiz => quiz.answer), ['2001년']);
});

test('가로·세로 퀴즈의 질문은 한 줄이고 보기와 정답은 작게 표시한다', () => {
  const ordinary = {
    type:'quiz', chapter:2, seconds:7, question:'이 사진에 기록한 연도는 언제일까요?',
    options:['2023년', '2026년', '2029년'], answer:'2026년'
  };
  const question = '그날의추억'.repeat(18);
  const answer = '오래남은기억'.repeat(7);
  const wrong = '아직도기억나는순간'.repeat(10);
  const revealed = { ...ordinary, type:'answer' };
  const long = { ...ordinary, type:'answer', question, answer, options:[answer, wrong, '다른 답'] };
  for (const [width, height] of [[720, 1280], [1280, 720]]) {
    for (const quiz of [ordinary, revealed, long]) {
      const texts = [];
      const noop = () => {};
      const ctx = {
        canvas:{width,height}, save:noop, restore:noop, scale:noop, clearRect:noop, fillRect:noop,
        createLinearGradient:() => ({addColorStop:noop}),
        strokeRect:noop, beginPath:noop, roundRect:noop, fill:noop,
        measureText(text) {
          const size = Number(this.font.match(/(\d+)px/)[1]);
          return {width:[...text].reduce((sum, char) => sum + size * (/^[\x00-\x7f]$/.test(char) ? .55 : 1), 0)};
        },
        fillText(text, x, y, maxWidth) {
          const size = Number(this.font.match(/(\d+)px/)[1]);
          assert.ok(x >= 0 && x + this.measureText(text).width <= width, text);
          if (maxWidth != null) assert.ok(this.measureText(text).width <= maxWidth, text);
          assert.ok(y >= 0 && y + size <= height, text);
          texts.push({text, size});
        }
      };
      draw(ctx, quiz, 0);
      const rendered = texts.map(({text}) => text.replace(/\s/g, '')).join('');
      assert.equal(texts[1].text, quiz.question);
      for (const option of quiz.options) assert.ok(rendered.includes(option.replace(/\s/g, '')));
      if (quiz !== long) {
        assert.equal(texts.find(({text}) => text === '2026년').size, height > width ? 38 : 34);
      }
      if (quiz === revealed) assert.equal(texts.at(-1).size, height > width ? 30 : 27);
      if (quiz.type === 'answer') assert.ok(rendered.endsWith(('정답: ' + quiz.answer).replace(/\s/g, '')));
    }
  }
});

test('가로·세로 제목 카드는 긴 제목을 한 줄로 표시하고 장 날짜를 작게 표시한다', () => {
  const opening = {
    type:'title', chapter:0, kicker:'PART 1 · OUR MEMORY FILM',
    title:'우리 가족 졸업식', subtitle:'졸업 · 우리의 시간'
  };
  const longOpening = {
    ...opening, title:'함께한가족의졸업식'.repeat(5), subtitle:'오래기억하고싶은졸업식'.repeat(3) + ' · 우리의 시간'
  };
  const chapter = {
    type:'title', chapter:2, kicker:'CHAPTER 03',
    title:'졸업식 포토존(우리가족)', subtitle:'2026-12-30'
  };
  for (const [width, height, previewWidth] of [[720, 1280, 311], [1280, 720, 375]]) {
    let openingSubtitleSize;
    for (const card of [opening, longOpening, chapter]) {
      const text = [];
      const panels = [];
      const noop = () => {};
      const ctx = {
        canvas:{width,height}, save:noop, restore:noop, scale:noop, translate:noop,
        clearRect:noop, fillRect:noop, strokeRect:noop, beginPath:noop, fill:noop,
        createLinearGradient:() => ({addColorStop:noop}),
        roundRect(x, y, w, h) { panels.push({x,y,w,h,color:this.fillStyle}); },
        measureText(line) {
          const size = Number(this.font.match(/(\d+)px/)[1]);
          return {width:[...line].reduce((sum, char) => sum + size * (/^[\x00-\x7f]$/.test(char) ? .55 : 1), 0)};
        },
        fillText(line, x, y, maxWidth) {
          assert.equal(x, width / 2);
          const size = Number(this.font.match(/(\d+)px/)[1]);
          assert.ok(this.measureText(line).width <= maxWidth && y >= 0 && y + size <= height, line);
          text.push({line,size,y,color:this.fillStyle});
        }
      };
      draw(ctx, card);
      assert.equal(text.map(part => part.line).join('').replace(/\s/g,''),
        [card.kicker, card.title, card.subtitle].join('').replace(/\s/g,''));
      assert.equal(text[1].line, card.title);
      const [panel] = panels;
      const subtitle = text.at(-1);
      assert.equal(panel.color, '#fff6e6');
      assert.equal(subtitle.color, '#3c2921');
      assert.ok(panel.y <= subtitle.y && subtitle.y + subtitle.size <= panel.y + panel.h);
      assert.ok(text.every((line, i) => i === 0 || line.y >= text[i - 1].y + text[i - 1].size));
      if (card === opening) {
        openingSubtitleSize = subtitle.size;
        assert.ok(subtitle.size * previewWidth / width >= (height > width ? 22 : 17));
      }
      if (card === chapter) assert.ok(subtitle.size < openingSubtitleSize);
    }
  }
});

test('퀴즈 시작 장면의 제목과 안내 문구를 가로·세로 미리보기에서 읽을 수 있게 확대한다', () => {
  const card = {
    type:'title', chapter:2, kicker:'PART 2 · MEMORY QUIZ',
    title:'우리 가족 추억 퀴즈', subtitle:'이야기를 얼마나 기억하고 있나요?'
  };
  for (const [width, height, previewWidth] of [[720, 1280, 311], [1280, 720, 375]]) {
    const text = [];
    const noop = () => {};
    const ctx = {
      canvas:{width,height}, save:noop, restore:noop, scale:noop, clearRect:noop, fillRect:noop,
      createLinearGradient:() => ({addColorStop:noop}), strokeRect:noop,
      measureText(line) {
        const size = Number(this.font.match(/(\d+)px/)[1]);
        return {width:[...line].reduce((sum, char) => sum + size * (/^[\x00-\x7f]$/.test(char) ? .55 : 1), 0)};
      },
      fillText(line, x, y) {
        const size = Number(this.font.match(/(\d+)px/)[1]);
        assert.equal(x, width / 2);
        assert.ok(this.measureText(line).width <= width && y >= 0 && y + size <= height, line);
        text.push({line, size, y});
      }
    };
    draw(ctx, card);
    assert.equal(text.map(part => part.line).join(' '), [card.kicker, card.title, card.subtitle].join(' '));
    const scaledSize = size => size * previewWidth / width;
    assert.ok(scaledSize(text[0].size) >= 14);
    assert.ok(scaledSize(text[1].size) >= 30);
    assert.ok(scaledSize(text.at(-1).size) >= 15);
    assert.ok(text.every((part, index) => index === 0 || part.y >= text[index - 1].y + text[index - 1].size));
  }
});
