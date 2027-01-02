import assert from 'node:assert/strict';
import test from 'node:test';
import { draw, drawPhotoPreview, faceSafeAspectRange, FILM_FPS, photoCoverBounds } from '../studio/film.js';

function assertFaceVisible(frame, face, width, height) {
  const tolerance = 1e-6;
  assert.ok(frame.x + face.x * frame.width >= -tolerance);
  assert.ok(frame.y + face.y * frame.height >= -tolerance);
  assert.ok(frame.x + (face.x + face.width) * frame.width <= width + tolerance);
  assert.ok(frame.y + (face.y + face.height) * frame.height <= height + tolerance);
}

test('감지된 얼굴이 없으면 가운데를 기준으로 사진을 채운다', () => {
  assert.deepEqual(photoCoverBounds(1000, 500, 500, 500, [{x:0, y:0, width:0, height:0}]), {
    x:-250, y:0, width:1000, height:500, fitsFaces:true
  });
});

test('세로 사진을 가로 화면에 채울 때 위쪽에 있는 얼굴을 보존한다', () => {
  const face = {x:.4, y:.1, width:.12, height:.1};
  const crop = photoCoverBounds(600, 800, 1000, 500, [face]);
  assert.equal(crop.fitsFaces, true);
  assert.ok(Math.abs(crop.width / crop.height - 600 / 800) < 1e-6);
  assert.ok(crop.y > (500 - crop.height) / 2);
  assert.ok(crop.y + face.y * crop.height > 0);
  assertFaceVisible(crop, face, 1000, 500);
});

test('단체 사진에서 모든 얼굴이 들어가는 화면 비율을 계산한다', () => {
  const faces = [
    {x:.08, y:.35, width:.12, height:.24},
    {x:.71, y:.22, width:.15, height:.26}
  ];
  const limits = faceSafeAspectRange(1000, 500, faces);
  assert.ok(limits.min > 1 && limits.min < 2);
  assert.ok(limits.max > 2);

  const width = Math.ceil(limits.min * 500);
  const adjusted = photoCoverBounds(1000, 500, width, 500, faces);
  assert.equal(adjusted.fitsFaces, true);
  for (const face of faces) assertFaceVisible(adjusted, face, width, 500);

  const narrow = photoCoverBounds(1000, 500, 500, 500, faces);
  assert.equal(narrow.fitsFaces, false);
  assert.ok(narrow.x <= 0 && narrow.x + narrow.width >= 500);
  assert.equal(narrow.x + (.08 + .86) / 2 * narrow.width, 250);
});

function canvas(width, height) {
  let scaleX = 1, scaleY = 1;
  const frames = [];
  const savedOpacity = [];
  const ctx = {
    canvas:{width, height}, frames, fills:[], clips:[], globalAlpha:1,
    save() { savedOpacity.push(this.globalAlpha); },
    restore() { this.globalAlpha = savedOpacity.pop(); },
    clearRect() {}, beginPath() {}, clip() {},
    rect(x, y, width, height) {
      this.clips.push({x:x * scaleX, y:y * scaleY, width:width * scaleX, height:height * scaleY});
    },
    fillRect() { this.fills.push(this.fillStyle); },
    scale(x, y) { scaleX *= x; scaleY *= y; },
    createLinearGradient() { return {addColorStop() {}}; },
    drawImage(image, x, y, width, height) {
      frames.push({image, x:x * scaleX, y:y * scaleY, width:width * scaleX, height:height * scaleY, opacity:this.globalAlpha});
    }
  };
  return ctx;
}

test('미리보기와 내보내기가 같은 비율과 얼굴 위치를 사용한다', () => {
  const image = {naturalWidth:600, naturalHeight:800};
  const video = {videoWidth:600, videoHeight:800, readyState:2};
  const face = {x:.35, y:.12, width:.2, height:.12};
  const motionFace = {x:.35, y:.76, width:.2, height:.12};
  const segment = {type:'photo', image, faces:[face], motionFaces:[motionFace]};
  const preview = canvas(1000, 500);
  const exported = canvas(1000, 500);

  drawPhotoPreview(preview, segment, 0, video);
  draw(exported, segment, 0, video);
  assert.deepEqual(preview.frames, exported.frames);
  const frame = exported.frames[0];
  assert.equal(frame.image, video);
  assert.ok(Math.abs(frame.width / frame.height - .75) < 1e-6);
  assertFaceVisible(frame, motionFace, 1000, 500);

  video.readyState = 1;
  const fallback = canvas(1000, 500);
  draw(fallback, segment, 0, video);
  assert.equal(fallback.frames[0].image, image);
  assertFaceVisible(fallback.frames[0], face, 1000, 500);
});

test('모션 포토에서 원본 사진으로 전환할 때 한 프레임에 한 소스만 그린다', () => {
  const image = {naturalWidth:600, naturalHeight:800};
  const video = {videoWidth:600, videoHeight:800, readyState:2};
  const segment = {type:'photo', image, motion:{length:2.7}, motionRate:.92, seconds:8, caption:'우리의 시간'};
  const handoff = (segment.motion.length - 1 / FILM_FPS) / segment.motionRate;
  function testCanvas() {
    const ctx = canvas(720, 1280);
    ctx.measureText = text => ({width:text.length * 16});
    ctx.fillText = () => assert.equal(ctx.globalAlpha, 1);
    return ctx;
  }
  const frames = [
    {scene:segment, offset:handoff - .01, clip:video, expected:video},
    {scene:segment, offset:handoff, clip:video, expected:image},
    {scene:segment, offset:handoff + .01, clip:video, expected:image},
    {scene:segment, offset:handoff + .01, clip:null, expected:image},
    {scene:{...segment, caption:'', voice:{}}, offset:handoff, clip:video, expected:image},
    {scene:{...segment, caption:''}, offset:handoff + .5, clip:video, expected:video},
    {scene:{...segment, seconds:3.1}, offset:handoff + .01, clip:video, expected:video}
  ];
  for (const {scene, offset, clip, expected} of frames) {
    const preview = testCanvas();
    const exported = testCanvas();
    drawPhotoPreview(preview, scene, offset, clip);
    draw(exported, scene, offset, clip);
    assert.deepEqual(preview.frames, exported.frames);
    assert.equal(preview.frames.length, 1);
    assert.equal(preview.frames[0].image, expected);
    assert.equal(preview.frames[0].opacity, 1);
  }
});

test('고정된 영상 화면에 얼굴이 다 들어가지 않으면 얼굴을 보존하는 영역을 중앙에 표시한다', () => {
  const image = {naturalWidth:600, naturalHeight:800};
  const faces = [
    {x:.35, y:.10, width:.14, height:.15},
    {x:.37, y:.70, width:.15, height:.15}
  ];
  const exported = canvas(1280, 720);
  draw(exported, {type:'photo', image, faces});

  const clip = exported.clips[0];
  const frame = exported.frames[0];
  assert.equal(exported.fills.at(-1), '#252820');
  assert.equal(clip.height, 720);
  assert.ok(clip.width < 1280);
  assert.equal(clip.x + clip.width / 2, 640);
  const withinClip = {...frame, x:frame.x - clip.x, y:frame.y - clip.y};
  for (const face of faces) assertFaceVisible(withinClip, face, clip.width, clip.height);
});

test('가로와 세로 오프닝에서 영화 아이콘을 제목 위에 표시한다', () => {
  const icon = {naturalWidth:1024, naturalHeight:1024};
  const opening = {type:'title', kicker:'OUR MEMORY FILM', title:'우리의 영화', subtitle:'함께한 시간'};

  function drawOpening(width, height, segment) {
    const ctx = canvas(width,height);
    const texts = [];
    ctx.strokeRect = () => {};
    ctx.roundRect = () => {};
    ctx.fill = () => {};
    ctx.measureText = text => ({width:text.length * 24});
    ctx.fillText = (_, x, y) => texts.push({x,y});
    draw(ctx, segment);
    return {frames:ctx.frames, texts};
  }

  for (const [width,height] of [[1280,720], [720,1280]]) {
    const original = drawOpening(width, height, opening);
    const illustrated = drawOpening(width, height, {...opening,icon});
    assert.equal(original.frames.length,0);
    assert.deepEqual(illustrated.texts,original.texts);
    assert.equal(illustrated.frames.length,1);
    const badge = illustrated.frames[0];
    assert.equal(badge.image,icon);
    assert.equal(badge.width,badge.height);
    assert.equal(badge.x + badge.width / 2,width / 2);
    assert.ok(badge.y >= 0 && badge.y + badge.height < illustrated.texts[0].y);
  }
});

test('긴 사진 자막을 가로·세로 화면에 끝까지 표시한다', () => {
  const caption = '오늘따뜻한기억'.repeat(20);
  const year = '2026-12-31';
  const narration = 'AI 생성 내레이션';
  for (const [width, height] of [[720, 1280], [1280, 720], [735, 720]]) {
    const ctx = canvas(width, height);
    const texts = [];
    const gradients = [];
    const fontSize = () => Number(ctx.font.match(/(\d+)px/)[1]);
    ctx.measureText = text => ({width:[...text].length * fontSize()});
    ctx.fillText = (text, x, y) => {
      texts.push({text, x, y, size:fontSize(), width:ctx.measureText(text).width});
    };
    ctx.createLinearGradient = (_x, top, _x2, bottom) => {
      gradients.push({top, bottom});
      return {addColorStop() {}};
    };

    draw(ctx, {type:'photo', caption, year, aiNarration:true});

    const lines = texts.filter(text => text.text !== year && text.text !== narration);
    assert.equal(lines.map(line => line.text).join(''), caption);
    assert.ok(lines.every(line => line.x + line.width <= width && line.y >= line.size));
    const [date, voice] = texts.slice(-2);
    assert.equal(date.text, year);
    assert.equal(voice.text, narration);
    assert.ok(gradients.at(-1).top < date.y - date.size);
    assert.equal(gradients.at(-1).bottom, height);
  }
});
