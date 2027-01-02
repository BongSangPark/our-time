import {CHAPTERS,FILM_FPS,fmt,draw,faceSafeAspectRange,at,lengthOf,Music,recordFilm,FilmClips,loadMotionClip,sizeFilmCanvas} from "./film.js?v=1.22";
import {detectPhotoFaces, detectMotionFaces} from "./faces.js?v=2";
import {initOccasions,descriptions} from "./occasion.js?v=1.13";
import {editorSnapshot, guardHome} from "./home.js?v=1.2";
import {photoQuestions} from "./photo-quizzes.js";
import {mountQuizEditor} from "./quiz-editor.js";
import {chapterQuizzes, customQuizzes, yearQuiz} from "./quizzes.js";
import {initChapters} from "./chapters.js";
import {canUsePhoto, canUseScenarioVideo, packScenario, readScenario, matchPhotoNames, extractMotionPhoto, encodeNarrationWav,
  BACKGROUND_AUDIO_ACCEPT, backgroundAudioFileType, MAX_BACKGROUND_AUDIO_BYTES} from "./scenario.js?v=1.24";
import {motionAvailability, createPhotoMotion} from "./pixverse.js?v=3";
import {initAccountHeader} from "../account-header.js?v=1.9";
const $=id=>document.getElementById(id),el=(tag,cls,text)=>{let e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e};
const canvas=$("canvas"),ctx=canvas.getContext("2d", {alpha:false}),music=new Music();
const player = canvas.parentElement;
const exportCanvas = document.createElement("canvas");
const mfOrderId = new URLSearchParams(location.search).get("order");
const MAX_PROJECT_PHOTOS = 30;
const MAX_FILM_ICON_BYTES = 768 * 1024;
const photoLimitMessage = `사진은 한 편에 ${MAX_PROJECT_PHOTOS}장까지 담을 수 있어요.`;
let photos=[],segments=[],elapsed=0,running=false,raf=0,lastTick=0,lastIndex=-1,quizWait=false,exporting=false,dirty=false,aiReady=false,voiceReady=false,building=false,revision=0;
const narrationCache=new Map();let occasions, chapters, studioRole, openingStory = false, loadingPhotos = false, photoToRelink;
let draftTarget, subtitleRequest, preparedNarration, playAfterBuild = false, previewAudioChosen = false;
let projectVoiceConsent = false;
let startingPlayback = false, voiceServiceError = "";
let projectFraming, previousFraming, paintedPhoto;
let motionService, motionRequest, motionOwner, motionChecking = false, motionFeedback = "";
let filmIcon, filmIconRequest, filmIconReady, filmIconFeedback = "";
let backgroundAudio, loadingBackgroundAudio = false, backgroundAudioRevision = 0;
let orderAllowsFilmIcon = mfOrderId ? undefined : true;
const motionJobs = new WeakMap();
const motionProviderLabel = provider => provider === "wan" ? "Wan 2.2" : "PixVerse";
const selectedMotionProvider = () => motionService?.wanEnabled ? "wan" : "pixverse";
const isRemoteWan = provider => provider === "wan" && motionService?.wanRemote === true;
const isMotionReady = provider => provider === "wan" ? motionService?.wanAvailable === true
  : !motionService?.wanEnabled && motionService?.pixverseAvailable === true;
const isGeneratedMotion = motion => motion?.source === "wan" || motion?.source === "pixverse";
function generatedMotionSummary(rows) {
  return ["wan", "pixverse"].flatMap(provider => {
    const count = rows.filter(photo => photo.motion?.source === provider).length;
    return count ? [`${motionProviderLabel(provider)} 영상 ${count}장`] : [];
  });
}
const previewClips = new FilmClips(() => { if (!running && !exporting) paintPreview(); });
const demoRows=[
["1969","어린 시절, 시골 마을을 뛰어다니며 작은 꿈을 키웠습니다.","어린 시절을 보낸 곳은?","시골 마을",["서울","바닷가"]],
["1989","두 사람이 같은 동네 도서관에서 만나 함께 걷기 시작했습니다.","두 사람이 처음 만난 장소는?","도서관",["기차역","학교"]],
["1995","첫 아이가 태어나면서 작은 집에는 더 많은 웃음이 깃들었습니다.","가족에게 새로운 식구가 생긴 해는?","1995년",["1989년","2008년"]],
["2008","바다로 떠난 여름 여행, 온 가족은 파도 소리를 들으며 추억을 남겼습니다.","가족 여행에서 갔던 곳은?","바다",["산","박물관"]],
["2026","어느새 37년의 시간이 흘렀습니다. 오늘도 서로에게 고마운 마음을 전합니다.","처음 만난 1989년부터 올해까지 몇 년일까요?","37년",["30년","40년"]]];
const defaultStory=["어린 시절의 소중한 순간","서로의 삶이 이어진 시간","함께한 가족의 하루","기억에 남는 특별한 순간","오늘의 감사와 내일의 약속"];
const motionPlaybackRate = 0.92;
const openingNarrationText = "우리의 시간, 이야기를 시작합니다.";
const voiceErrors = {
  401:"로그인 세션이 끝났어요. 시나리오를 저장한 뒤 다시 로그인해 주세요.",
  403:"이 영화에서 AI 음성을 사용할 수 있는지 확인해 주세요.",
  429:"AI 음성 요청이 많아요. 잠시 후 다시 시도해 주세요.",
  503:"AI 음성 서비스 설정을 확인해 주세요."
};
function image(src){return new Promise((res,rej)=>{let img=new Image();img.onload=()=>res(img);img.onerror=()=>rej(Error("사진을 열 수 없습니다."));img.src=src})}
async function photoAsset(blob, src, savedVideo = null, videoSource = "pixverse") {
  const img = await image(src);
  if (!blob) return {img};
  const detection = detectPhotoFaces(img);
  const embedded = await extractMotionPhoto(blob);
  let motion = embedded ? await loadMotionClip(embedded) : null;
  if (!motion && savedVideo) {
    motion = await loadMotionClip({clips:[savedVideo]});
    if (motion) motion.source = videoSource;
  }
  const [faces, motionFaces] = await Promise.all([detection, detectMotionFaces(motion)]);
  return {img, motion, faces, motionFaces, motionUnsupported:!!embedded && !motion, savedVideoUnreadable:!!savedVideo && !motion};
}
function pause(){running=false;cancelAnimationFrame(raf);previewClips.pause();music.stop();window.speechSynthesis?.cancel();$("play").textContent=quizWait?"▶ 퀴즈 진행":"▶ 재생"}
function syncProjectControls() {
  const busy = building || exporting || openingStory || loadingPhotos || loadingBackgroundAudio || !!subtitleRequest || !!motionRequest;
  const hasScenario = photos.length > 0;
  const canPlay = hasScenario && photos.every(photo => photo.img);
  const hasTimeline = canPlay && segments.length > 0 && !dirty;

  $("filmIconControls").hidden = !studioRole;
  const iconButton = $("createFilmIcon");
  iconButton.disabled = busy || Boolean(filmIconRequest) || !canCreateFilmIcon();
  iconButton.textContent = filmIconRequest ? "AI 아이콘 만드는 중…" : currentFilmIcon() ? "AI 아이콘 다시 만들기" : "AI 아이콘 만들기";
  const iconUnavailable = studioRole && filmIconReady === false ? "서버에서 AI 아이콘을 사용할 수 없어요." : "";
  const iconOrderNote = studioRole && orderAllowsFilmIcon === false ? "결제와 AI 사용 동의를 확인한 뒤 아이콘을 만들 수 있어요." : "";
  const iconStatus = filmIconFeedback || iconUnavailable || iconOrderNote;
  if ($("filmIconStatus").textContent !== iconStatus) $("filmIconStatus").textContent = iconStatus;
  const opening = segments[0], nextIcon = currentFilmIcon()?.image;
  if (!building && !exporting && opening && opening.icon !== nextIcon) {
    opening.icon = nextIcon;
    if (!running) paintPreview();
  }

  $("build").disabled = busy || studioRole === undefined || (Boolean(studioRole) && !canPlay);
  $("generateSubtitles").disabled = busy || !studioRole || !hasScenario;
  const motionButton = $("motionGenerate");
  const provider = selectedMotionProvider();
  const ready = isMotionReady(provider);
  const canCheckAgain = motionService === null || provider === "wan";
  const canGenerateMotion = canPlay && photos.some(photo => canAnimate(photo, provider));
  motionButton.disabled = motionRequest ? motionRequest.signal.aborted
    : busy || startingPlayback || motionChecking || !studioRole || !canGenerateMotion || !(ready || canCheckAgain);
  motionButton.textContent = motionRequest ? "영상 만들기 중단"
    : !ready && canCheckAgain ? "영상 연결 다시 확인"
    : provider === "wan" ? "Wan 2.2 영상 만들기" : "사진 영상 만들기";
  let motionNote = motionFeedback;
  if (!motionNote && studioRole && canGenerateMotion && !ready) {
    if (motionChecking) motionNote = "사진 영상 서비스 연결을 확인하고 있어요.";
    else if (isRemoteWan(provider)) motionNote = "영상 생성용 PC에 연결하지 못했어요. PC에서 Wan 2.2와 앱 연결 프로그램이 실행 중인지 확인해 주세요.";
    else if (provider === "wan") motionNote = "Wan 2.2가 아직 준비되지 않았어요. 연결을 다시 확인해 주세요.";
    else if (motionService === null) motionNote = "사진 영상 서비스에 연결하지 못했어요.";
    else if (motionService) motionNote = "PixVerse 영상을 사용하려면 서버에 PixVerse API 키를 설정해 주세요.";
  }
  if ($("motionStatus").textContent !== motionNote) $("motionStatus").textContent = motionNote;
  $("play").disabled = busy || !canPlay || startingPlayback;
  $("downloadVideo").disabled = busy || !canPlay;
  for (const id of ["restart", "seek"]) $(id).disabled = busy || !hasTimeline || startingPlayback;
  for (const id of ["downloadStory", "printQuiz"]) $(id).disabled = busy || !hasScenario;
  for (const id of ["addPhoto", "openStory", "emptyDemo", "restoreStoryPhotos"]) $(id).disabled = busy;
  for (const id of ["music", "chooseBackgroundAudio", "removeBackgroundAudio"]) $(id).disabled = busy || startingPlayback;
  $("removeBackgroundAudio").hidden = !backgroundAudio;
  const excerpt = $("downloadPreview");
  if (excerpt) excerpt.disabled = busy || !canPlay;
}
const canAnimate = (photo, provider) => photo.img && photo.blob && !photo.sample &&
  (provider === "wan" || !photo.pixverseRestricted) &&
  !photo.motion && !photo.motionUnsupported;
function mark() {
  revision++;
  dirty = true;
  if (quizWait) reset();
  $("status").textContent = photos.length
    ? "이야기가 조금 달라졌어요. 스토리 영화 만들기로 반영해 주세요."
    : "사진을 추가하거나 시나리오를 불러와 주세요.";

  $("storySaveResult").textContent = "";
  $("storyLoadResult").textContent = "";
  $("playbackSound").textContent = "";
  $("playbackSound").removeAttribute("data-error");
  $("subtitleResult").textContent = "";
  syncProjectControls();
}
const enteredFilmTitle = () => $("title").value.trim();
const filmTitle = () => enteredFilmTitle() || "우리의 시간";
function currentFilmIcon() {
  if (filmIcon?.title === enteredFilmTitle()) return filmIcon;
}
function canCreateFilmIcon() {
  return Boolean(studioRole && filmIconReady && orderAllowsFilmIcon && enteredFilmTitle());
}
function clearFilmIcon() {
  filmIconRequest?.controller.abort();
  filmIconRequest = undefined;
  filmIcon = undefined;
  filmIconFeedback = "";
  if ($("filmIconDialog").open) $("filmIconDialog").close();
}
function updatePreviewTitle() {
  $("previewTitle").textContent = filmTitle();
  const icon = currentFilmIcon();
  const preview = $("previewFilmIcon");
  preview.hidden = !icon;
  if (!icon) preview.removeAttribute("src");
  else if (preview.getAttribute("src") !== icon.dataUrl) preview.src = icon.dataUrl;
}
async function readFilmIcon({title, dataUrl}) {
  const decoded = await image(dataUrl);
  if (!decoded.naturalWidth || decoded.naturalWidth !== decoded.naturalHeight || decoded.naturalWidth > 1024) {
    throw Error("만들어진 아이콘을 열 수 없어요.");
  }
  return {title, dataUrl, image:decoded};
}
function iconDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
$("createFilmIcon").onclick = () => {
  if ($("createFilmIcon").disabled || !canCreateFilmIcon()) return;
  $("filmIconConsentTitle").textContent = enteredFilmTitle();
  $("filmIconDialog").showModal();
};
$("confirmFilmIcon").onclick = async () => {
  if (!$("filmIconDialog").open) return;
  const title = $("filmIconConsentTitle").textContent;
  $("filmIconDialog").close();
  if ($("createFilmIcon").disabled || !canCreateFilmIcon() || title !== enteredFilmTitle()) return;
  const request = {title, controller:new AbortController()};
  filmIconRequest = request;
  filmIconFeedback = "제목에 어울리는 AI 아이콘을 만드는 중이에요.";
  syncProjectControls();
  try {
    const response = await fetch("./api/icon", {
      method:"POST",
      headers:{"Content-Type":"application/json","X-MF-Request":"1"},
      cache:"no-store",
      signal:request.controller.signal,
      body:JSON.stringify(mfOrderId ? {title,consent:true,orderId:mfOrderId} : {title,consent:true})
    });
    if (!response.ok) {
      const result = await response.json().catch(() => null);
      throw Error(result?.error || "AI 아이콘을 만들지 못했어요. 잠시 후 다시 시도해 주세요.");
    }
    const blob = await response.blob();
    if (blob.type !== "image/webp" || !blob.size || blob.size > MAX_FILM_ICON_BYTES) {
      throw Error("만들어진 아이콘을 열 수 없어요.");
    }
    const icon = await readFilmIcon({title, dataUrl:await iconDataUrl(blob)});
    if (filmIconRequest !== request || !studioRole || title !== enteredFilmTitle()) return;
    filmIcon = icon;
    filmIconFeedback = "AI 아이콘을 만들었어요.";
    updatePreviewTitle();
  } catch (error) {
    if (filmIconRequest === request) filmIconFeedback = error.message || "AI 아이콘을 만들지 못했어요.";
  } finally {
    if (filmIconRequest === request) {
      filmIconRequest = undefined;
      syncProjectControls();
    }
  }
}
function updateProjectBadge() {
  const badge = $("projectBadge");
  badge.hidden = photos.length === 0;
  badge.textContent = photos.every(photo => photo.sample) ? "샘플 영화" : "내 영화 · 전체";
}
$("title").oninput = () => {
  const title = enteredFilmTitle();
  if ((filmIcon && filmIcon.title !== title) || (filmIconRequest && filmIconRequest.title !== title)) clearFilmIcon();
  else if (!filmIcon && !filmIconRequest) filmIconFeedback = "";
  updatePreviewTitle();
  if (building || exporting) {
    mark();
  } else if (segments.length) {
    segments[0].title = filmTitle();
    segments[0].icon = currentFilmIcon()?.image;
    if (!running) paintPreview();
  }
  $("storySaveResult").textContent = "";
  syncProjectControls();
};
$("editFilmTitle").onclick = () => {
  if (!requireStudioLogin()) return;
  $("title").focus();
  $("title").select();
};
function escapeTxt(v){return String(v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
function download(content,name,type){const blob=content instanceof Blob?content:new Blob([content],{type});let a=el("a");a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)}
function sortedChapters(){return photos.slice().sort((a,b)=>(a.chapter??0)-(b.chapter??0)||(a.date||"9999").localeCompare(b.date||"9999")||a.order-b.order)}
function autoChapter() {
  const dated = photos.map((photo, index) => ({ photo, index })).sort((a, b) =>
    (a.photo.date || "9999").localeCompare(b.photo.date || "9999") || a.index - b.index);
  const lastChapter = chapters.names.length - 1;
  dated.forEach(({ photo }, position) => {
    if (!photo.manualChapter) {
      photo.chapter = Math.round(position * lastChapter / Math.max(1, dated.length - 1));
    }
  });
}
function applyChapterChanges(oldToNew, removedIndex) {
  photos.forEach(photo => {
    const previous = photo.chapter ?? 0;
    photo.chapter = oldToNew[previous] ?? 0;
    if (previous === removedIndex) photo.manualChapter = true;
  });
  for (const select of document.querySelectorAll("#photos .chapter-select")) {
    chapters.fill(select, photos[Number(select.dataset.photoIndex)].chapter);
  }
  if (photos.length) mark();
}
function photoChapterField(photo, index) {
  const field = el("div", "chapter-field");
  const head = el("div", "chapter-field-head");
  const label = el("label", null, "이야기의 장");
  const select = el("select", "chapter-select");
  select.id = `photo-chapter-${index}`;
  select.dataset.photoIndex = String(index);
  label.htmlFor = select.id;
  chapters.fill(select, photo.chapter ?? 0);
  select.onchange = () => {
    photo.chapter = Number(select.value);
    photo.manualChapter = true;
    mark();
  };
  const manage = el("button", "small-link", "장 관리");
  manage.type = "button";
  manage.setAttribute("aria-haspopup", "dialog");
  manage.onclick = () => chapters.open(photo.chapter ?? 0);
  head.append(label, manage);
  field.append(head, select);
  return field;
}
function photoCaptionField(photo, index) {
  const field = el("div", "wide");
  const tools = el("div", "caption-tools");
  const label = el("label", null, "그날의 이야기 · 자막");
  const caption = el("textarea");
  caption.id = `photo-caption-${index}`;
  caption.rows = 2;
  caption.maxLength = 140;
  caption.placeholder = "이때 어떤 일이 있었나요? 실제 이야기를 적어 주세요.";
  caption.value = photo.caption || "";
  label.htmlFor = caption.id;
  const feedback = el("p", "fine caption-feedback");
  feedback.setAttribute("role", "status");
  caption.oninput = () => {
    photo.caption = caption.value;
    feedback.textContent = "";
    mark();
  };
  const draft = el("button", "small-link", "장 제목으로 초안 만들기");
  draft.type = "button";
  draft.setAttribute("aria-haspopup", "dialog");
  draft.onclick = () => {
    if (building || exporting || openingStory || loadingPhotos || motionRequest || !requireStudioLogin()) return;
    const chapter = chapters.names[photo.chapter ?? 0];
    const previous = caption.value;
    draftTarget = {photo, chapter, previous, caption, feedback};
    $("draftDescription").textContent = `‘${chapter}’ 장의 자막 초안을 만들까요?` +
      (previous.trim() ? " 초안을 적용하면 이 사진의 기존 자막을 바꿉니다." : "");
    $("draftMessage").textContent = "";
    $("draftConfirm").disabled = false;
    $("draftDialog").showModal();
  };
  tools.append(label, draft);
  field.append(tools, caption, feedback);
  return field;
}
$("draftCancel").onclick = () => $("draftDialog").close();
$("draftDialog").addEventListener("close", () => {
  draftTarget = null;
});
async function requestDraftText(input, signal) {
  const response = await mfFetch("./api/draft", {
    method:"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...input, consent:true}),
    signal
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "자막을 생성하지 못했어요. 다시 시도해 주세요.");
  return result;
}
$("draftConfirm").onclick = async () => {
  const target = draftTarget;
  if (!target || !requireStudioLogin()) return;
  const {photo, chapter, previous, caption, feedback} = target;
  $("draftConfirm").disabled = true;
  $("draftMessage").textContent = "선택한 장 제목을 바탕으로 초안을 만드는 중이에요.";
  try {
    const result = await requestDraftText({chapter});
    if (draftTarget !== target || !$("draftDialog").open) return;
    if (!caption.isConnected || caption.value !== previous || chapters.names[photo.chapter ?? 0] !== chapter) {
      throw Error("사진이나 장 제목이 바뀌었어요. 현재 항목에서 초안을 다시 만들어 주세요.");
    }
    caption.value = result.caption;
    caption.oninput();
    $("draftDialog").close();
    feedback.textContent = "초안을 넣었어요. 내용을 확인하고 필요한 부분을 수정해 주세요.";
    caption.focus();
  } catch (error) {
    if (draftTarget === target && $("draftDialog").open) {
      $("draftMessage").textContent = error.message || "초안을 만들지 못했어요. 다시 시도해 주세요.";
      $("draftConfirm").disabled = false;
    }
  }
};

function narrationForSettings() {
  const prepared = preparedNarration;
  if (!studioRole || !prepared ||
      prepared.style !== occasions.profile().style || prepared.gender !== $("voiceGender").value) return null;
  return prepared;
}
function matchingNarration(prepared, photo) {
  const entry = prepared?.captions.get(photo);
  return entry?.text === (photo.caption ?? "") ? entry : null;
}
function filmChapters(rows) {
  return chapters.names.flatMap((chapterName, index) => {
    const group = rows.filter(photo => photo.chapter === index);
    if (!group.length) return [];
    return [{chapterName, index, group, questions:chapterQuizzes(group).map(quiz => ({...quiz, chapterName}))}];
  });
}
function quizQuestionTexts(groups, mode = $("mode").value) {
  if (mode === "film") return [];
  const selected = groups ?? filmChapters(sortedChapters());
  return [...new Set(selected.flatMap(({questions}) => questions.map(quiz => quiz.question.trim())))];
}
function quizVoiceClips(questions, stored) {
  return questions.map(question => ({type:"quiz", narrationText:question, seconds:0, voice:stored?.get(question)}));
}
function quizVoiceMap(clips) {
  return new Map(clips.map(clip => [clip.narrationText, clip.voice ?? null]));
}
function currentNarration() {
  const prepared = narrationForSettings();
  return prepared && photos.every(photo => !photo.caption?.trim() || matchingNarration(prepared, photo)?.voice) &&
    quizQuestionTexts().every(question => prepared.quizzes?.get(question)) ? prepared : null;
}
const subtitleDialog = $("subtitleDialog");
const motionDialog = $("motionDialog");
$("motionGenerate").onclick = async () => {
  if (motionRequest) {
    motionRequest.abort();
    syncProjectControls();
    return;
  }
  if ($("motionGenerate").disabled || !requireStudioLogin()) return;
  let provider = selectedMotionProvider();
  if (!isMotionReady(provider)) {
    motionFeedback = "";
    await refreshMotionStatus(motionOwner);
    provider = selectedMotionProvider();
    if (!isMotionReady(provider) || $("motionGenerate").disabled) return;
  }
  const count = photos.filter(photo => canAnimate(photo, provider)).length;
  const wan = provider === "wan";
  const remote = isRemoteWan(provider);
  const needsConsent = remote || provider === "pixverse";
  pause();
  motionDialog.dataset.provider = provider;
  motionDialog.dataset.remote = String(remote);
  $("motionHeading").textContent = wan ? "Wan 2.2로 사진 영상 만들기" : "사진 영상 만들기";
  $("motionMessage").textContent = `정지 사진 ${count}장을 한 장씩 ${wan ? "약 3초" : "4초"} 영상으로 만들어요. 생성한 영상은 현재 영화에 들어가요.`;
  let description = "영상 생성에 필요한 정지 사진을 PixVerse에 전송해요. 생성에는 PixVerse API 크레딧이 사용돼요.";
  if (wan) {
    const processing = remote ? "영상 생성용 사진 사본을 서비스 서버를 거쳐 연결된 PC로 보내요."
      : "앱 서버에 설치된 Wan 2.2로 사진을 처리해요.";
    description = `${processing} 사진 한 장에 몇 분 걸릴 수 있어요.`;
  }
  $("motionDescription").textContent = description;
  $("motionConsentText").textContent = remote ? "사진을 서비스 서버를 거쳐 연결된 PC로 보내는 데 동의해요."
    : "사진을 PixVerse에 전송하는 데 동의해요.";
  $("motionConsentRow").hidden = !needsConsent;
  $("motionConsent").checked = false;
  $("motionConfirm").textContent = needsConsent ? "동의하고 영상 만들기" : "영상 만들기";
  $("motionConfirm").disabled = needsConsent;
  motionDialog.showModal();
};
$("motionCancel").onclick = () => motionDialog.close();
$("motionConsent").onchange = () => { $("motionConfirm").disabled = !$("motionConsent").checked; };
$("motionConfirm").onclick = async () => {
  const provider = motionDialog.dataset.provider;
  const remote = isRemoteWan(provider);
  if (!motionDialog.open || provider !== selectedMotionProvider() || !isMotionReady(provider) || motionRequest ||
      motionDialog.dataset.remote !== String(remote) ||
      ((remote || provider === "pixverse") && !$("motionConsent").checked) || !requireStudioLogin()) return;
  const providerLabel = motionProviderLabel(provider);
  const targets = sortedChapters().filter(photo => canAnimate(photo, provider));
  if (!targets.length) return;
  const controller = new AbortController();
  const {signal} = controller;
  motionRequest = controller;
  motionDialog.close();
  let made = 0, failed = 0, problem = "";
  try {
    for (const [index, photo] of targets.entries()) {
      if (signal.aborted) break;
      motionFeedback = `${providerLabel}에서 사진을 영상으로 만드는 중이에요. ${index + 1}/${targets.length}`;
      syncProjectControls();
      const pending = motionJobs.get(photo);
      const job = pending?.provider === provider && pending.remote === remote ? pending : {key:crypto.randomUUID(), provider, remote};
      motionJobs.set(photo, job);
      let motion;
      try {
        const blob = await createPhotoMotion(photo.img, job, signal);
        if (!canUseScenarioVideo(blob)) throw Error("생성한 MP4 영상을 읽지 못했어요.");
        motion = await loadMotionClip({clips:[blob]});
        if (!motion) throw Error("이 브라우저에서 만들어진 MP4를 재생하지 못했어요.");
        const faces = await detectMotionFaces(motion);
        signal.throwIfAborted();
        if (!studioRole || !photos.includes(photo)) break;
        photo.motion = {...motion, source:provider};
        photo.motionFaces = faces;
        made++;
        motionJobs.delete(photo);
        mark();
      } catch (error) {
        if (signal.aborted) break;
        problem = error.message;
        if (error.terminal || error.status === 404) motionJobs.delete(photo);
        if (![400, 413, 415, 422].includes(error.status)) break;
        failed++;
      } finally {
        if (motion && photo.motion?.url !== motion.url) URL.revokeObjectURL(motion.url);
      }
    }
  } finally {
    motionRequest = undefined;
    motionFeedback = [
      made ? `사진 ${made}장의 ${providerLabel} 영상을 영화에 넣었어요.` : "",
      failed ? `${failed}장은 영상 생성에 실패했어요.` : "",
      signal.aborted ? "영상 만들기를 중단했어요. 다시 누르면 진행 중인 영상부터 확인해요." : problem
    ].filter(Boolean).join(" ");
    syncProjectControls();
    if (made) {
      renderPhotos();
      const prepared = narrationForSettings();
      if (studioRole && photos.every(photo => photo.img) && await build(false, !!prepared, prepared)) {
        motionFeedback += " 재생으로 확인한 뒤 고화질 영화 저장을 눌러 주세요.";
        syncProjectControls();
      }
    }
  }
};

$("generateSubtitles").onclick = () => {
  if ($("generateSubtitles").disabled || !requireStudioLogin()) return;
  pause();
  $("subtitleDescription").textContent = `사진 ${photos.length}장 모두 새 자막을 만들고 AI 목소리를 준비해요.` +
    (photos.some(photo => photo.caption?.trim()) ? " 기존 자막도 새로 만든 자막으로 바뀝니다." : "");
  $("subtitleMessage").textContent = "";
  $("subtitleConfirm").disabled = false;
  subtitleDialog.showModal();
};
$("subtitleCancel").onclick = () => subtitleDialog.close();
subtitleDialog.addEventListener("close", () => {
  if (subtitleDialog.open) return;
  subtitleRequest?.abort();
  subtitleRequest = undefined;
  syncProjectControls();
});
$("subtitleConfirm").onclick = async () => {
  if (!subtitleDialog.open || subtitleRequest || !requireStudioLogin()) return;
  const targets = sortedChapters().map(photo => ({photo, chapter:chapters.names[photo.chapter ?? 0]}));
  if (!targets.length) return;
  const request = new AbortController();
  const startedRevision = revision;
  const style = occasions.profile().style;
  const gender = $("voiceGender").value;
  const questionClips = quizVoiceClips(quizQuestionTexts(), narrationForSettings()?.quizzes);
  subtitleRequest = request;
  $("subtitleConfirm").disabled = true;
  $("subtitleMessage").textContent = `사진 ${targets.length}장의 자막을 만드는 중이에요.`;
  syncProjectControls();
  try {
    const result = await requestDraftText({chapters:targets.map(({chapter}) => chapter)}, request.signal);
    if (subtitleRequest !== request || !subtitleDialog.open || !studioRole) return;
    const drafts = result.captions;
    if (!Array.isArray(drafts) || drafts.length !== targets.length ||
        drafts.some(caption => typeof caption !== "string" || !caption.trim() || caption.length > 140)) {
      throw Error("자막을 생성하지 못했어요. 다시 시도해 주세요.");
    }
    const clips = drafts.map(text => ({type:"photo", narrationText:text.trim(), seconds:0}));
    const intro = {type:"title", narrationText:openingNarrationText, seconds:0};
    const tracks = [intro, ...clips, ...questionClips];
    $("subtitleMessage").textContent = `AI 목소리 준비 중 · 0/${tracks.filter(track => !track.voice).length}`;
    const speech = voiceReady
      ? await addNarration(tracks, true, style, gender, {
        signal:request.signal,
        onProgress: (done, total) => {
          $("subtitleMessage").textContent = `AI 목소리 준비 중 · ${done}/${total}`;
        }
      })
      : {problem:voiceServiceError};
    if (subtitleRequest !== request || !subtitleDialog.open || !studioRole) return;
    if (revision !== startedRevision) throw Error("시나리오가 바뀌었어요. 현재 내용으로 다시 시도해 주세요.");

    const captions = new Map(targets.map(({photo}, i) => [photo, {
      text:clips[i].narrationText, voice:clips[i].voice
    }]));
    photos.forEach((photo, index) => {
      photo.caption = captions.get(photo).text;
      $("photo-caption-" + index).value = photo.caption;
    });
    mark();
    const added = clips.filter(clip => clip.voice).length;
    const narration = {added, missed:clips.length - added};
    const quizzes = quizVoiceMap(questionClips);
    const voicedQuestions = questionClips.filter(clip => clip.voice).length;
    preparedNarration = added || voicedQuestions || intro.voice
      ? {captions, narration, style, gender, introVoice:intro.voice, quizzes} : undefined;
    subtitleDialog.close();
    const allPhotosReady = photos.every(photo => photo.img);
    if (allPhotosReady && preparedNarration) await build(false, true, preparedNarration);
    let message = `사진 ${targets.length}장의 자막을 만들었어요.`;
    if (preparedNarration) {
      if (narration.added) message += ` 사진 음성 ${narration.added}장 준비 완료.`;
      if (voicedQuestions) message += ` 퀴즈 질문 음성 ${voicedQuestions}개 준비 완료.`;
      message += allPhotosReady ? " 재생을 눌러 확인해 보세요." : " 원본 사진을 다시 연결한 뒤 재생해 주세요.";
      if (narration.missed || quizQuestionTexts().length > voicedQuestions) message += " 빠진 음성은 다음 재생 때 다시 준비해요.";
    } else {
      message += " " + (speech.problem || "AI 목소리를 준비하지 못했어요. 재생을 누르면 다시 시도해요.");
    }
    $("subtitleResult").textContent = message;
  } catch (error) {
    if (subtitleRequest === request && subtitleDialog.open) {
      $("subtitleMessage").textContent = error.message || "자막을 생성하지 못했어요. 다시 시도해 주세요.";
      $("subtitleConfirm").disabled = false;
    }
  } finally {
    if (subtitleRequest === request) subtitleRequest = undefined;
    syncProjectControls();
  }
};
function demoChapter(index) {
  const existing = chapters.names.indexOf(CHAPTERS[index]);
  if (existing >= 0) return existing;
  return Math.round(index * (chapters.names.length - 1) / (demoRows.length - 1));
}
function renderPhotos(){updatePreviewTitle();updateProjectBadge();const root=$("photos");root.replaceChildren();$("restoreStoryPhotos").hidden = !photos.some(photo => !photo.img);$("photoCount").textContent=photos.length+"장";photos.forEach((p,index)=>{let card=el("div","photo-row");let thumb=el("div");if (p.img) {
  const thumbImage = el("img");
  thumbImage.src = p.src;
  thumbImage.alt = "사진 " + (index + 1);
  thumb.append(thumbImage);
} else {
  thumb.append(el("div", "photo-missing", "원본 사진 필요"));
}let title=el("div","photo-title",String(index+1).padStart(2,"0")+" · "+p.name);let actions=el("div","photo-actions");for(const [label,act] of [["↑",()=>move(index,-1)],["↓",()=>move(index,1)],["삭제",()=>{pause();previewClips.clear();photos.splice(index,1);discardPhotoUrls([p]);autoChapter();renderPhotos();mark()}]]){let b=el("button",label==="삭제"?"danger":"",label);b.type="button";b.onclick=()=>{if(!motionRequest)act()};actions.append(b)}thumb.append(title);
if (p.img) {
  const generatedMotion = isGeneratedMotion(p.motion);
  const kind = p.motion ? `${generatedMotion ? motionProviderLabel(p.motion.source) + " 영상" : "실제 영상"} · ${p.motion.length.toFixed(1)}초` :
    (p.motionUnsupported ? "영상 재생 미지원 · 정지 사진" : "정지 사진");
  const kindClass = generatedMotion ? "generated-motion" : p.motion ? "actual-motion" : "";
  thumb.append(el("div", `photo-kind ${kindClass}`, kind));
}
if (!p.img) {
  const relink = el("button", "small-link photo-relink", "사진 다시 연결");
  relink.type = "button";
  relink.onclick = () => {
    if (openingStory || building || exporting || motionRequest || !requireStudioLogin()) return;
    photoToRelink = p;
    $("scenarioPhoto").click();
  };
  thumb.append(relink);
}
thumb.append(actions);let fields=el("div","photo-fields");
const meta = el("div", "wide photo-meta");
const dateField = el("div", "photo-date-field");
const dateLabel = el("label", null, "그날의 날짜 (직접 확인)");
const date = el("input");
date.id = `photo-date-${index}`;
dateLabel.htmlFor = date.id;
date.placeholder = "예: 1995-04-01";
date.value = p.date || "";
date.maxLength = 10;
date.onchange = () => {
  p.date = date.value.trim();
  autoChapter();
  renderPhotos();
  mark();
};
dateField.append(dateLabel, date);
meta.append(dateField, photoChapterField(p, index));
fields.append(meta);
fields.append(photoCaptionField(p, index));
const quizDetails = el("details", "wide photo-quiz");
quizDetails.append(el("summary", null, "추억 퀴즈 직접 입력 (선택)"));
const quizEditor = el("div", "quiz-editor");
quizDetails.append(quizEditor);
const questions = photoQuestions(p);
quizDetails.open = questions.length > 0;
mountQuizEditor(quizEditor, questions, entries => {
  p.quizzes = entries;
  mark();
});
fields.append(quizDetails);
card.append(thumb, fields);
if (!studioRole) {
  for (const control of card.querySelectorAll("input,select,textarea,button")) control.disabled = true;
}
root.append(card);
});
if (!photos.length) {
  segments = [];
  preparedNarration = undefined;
  motionFeedback = "";
  projectVoiceConsent = false;
  previewAudioChosen = false;
  $("empty").hidden = false;
  $("chapterSummary").replaceChildren();
  $("exportState").textContent = "";
  setFilmSize([]);
  reset();
  root.append(el("div", "chapter-box", "소중한 추억을 담을 사진을 추가해 주세요. 예시 가족으로 먼저 체험할 수도 있어요."));
}
syncProjectControls();
}
function move(i,delta){let n=i+delta;if(n<0||n>=photos.length)return;[photos[i],photos[n]]=[photos[n],photos[i]];photos.forEach((p,i)=>{p.order=i});renderPhotos();mark()}
async function exifDate(file){if(!/jpe?g$/i.test(file.name))return "";try{let b=new Uint8Array(await file.slice(0,262144).arrayBuffer());let txt=new TextDecoder("latin1").decode(b);let m=txt.match(/(19|20)\d{2}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}/);return m?m[0].slice(0,10).replaceAll(":","-"):""}catch{return ""}}
function showPhotoLimit(detail = "새 사진을 추가하려면 기존 사진을 삭제해 주세요.") {
  $("status").textContent = photoLimitMessage;
  $("photoLimitDetail").textContent = detail;
  const dialog = $("photoLimitDialog");
  if (!dialog.open) dialog.showModal();
}
async function addFiles(files) {
  if (exporting || building || openingStory || loadingPhotos || motionRequest) return;
  const chosen = Array.from(files);
  $("fileInput").value = "";
  if (!chosen.length) return;
  if (photos.length >= MAX_PROJECT_PHOTOS) {
    showPhotoLimit();
    return;
  }
  const selected = chosen.filter(canUsePhoto);
  loadingPhotos = true;
  syncProjectControls();
  pause();
  let added = 0;
  let limitExceeded = false;
  try {
    for (const file of selected) {
      if (!studioRole) break;
      if (photos.length >= MAX_PROJECT_PHOTOS) {
        limitExceeded = true;
        break;
      }
      $("status").textContent = `사진에서 실제 영상을 찾는 중이에요. ${added + 1}/${selected.length}`;
      const src = URL.createObjectURL(file);
      let asset;
      try {
        asset = await photoAsset(file, src);
        const fromName = file.name.match(/((?:19|20)\d{2})[-_]?([01]\d)[-_]?([0-3]\d)/);
        const date = await exifDate(file) || fromName?.slice(1).join("-") || "";
        if (!studioRole) { discardPhotoUrls([{src, ...asset}]); break; }
        photos.push({src, ...asset, blob:file, name:file.name, date, caption:"",
          order:photos.length, chapter:0, quizzes:[], sample:false});
        added++;
      } catch {
        discardPhotoUrls([{src, ...asset}]);
      }
    }
  } finally {
    loadingPhotos = false;
    syncProjectControls();
  }
  if (!added) {
    $("status").textContent = "열 수 있는 20MB 이하 사진을 선택해 주세요.";
    return;
  }
  autoChapter();
  motionFeedback = "";
  renderPhotos();
  mark();
  if (studioRole && photos.every(photo => photo.img)) await build(false);
  $("studio").scrollIntoView({behavior:"smooth"});
  if (studioRole && photos.length === MAX_PROJECT_PHOTOS) {
    showPhotoLimit(limitExceeded ? `선택한 사진 중 ${added}장만 추가했어요.` : `이번에 사진 ${added}장을 추가했어요.`);
  }
}
async function loadDemo() {
  if (exporting || building || openingStory || loadingPhotos || motionRequest) return;
  loadingPhotos = true;
  syncProjectControls();
  pause();
  $("status").textContent = "가상 가족 샘플을 준비하는 중...";
  try {
    const samples = await Promise.all(demoRows.map(async ([date, caption, question, answer, wrong], i) => {
      const src = "./demo/0" + (i + 1) + ".svg";
      return {
        name:"가상 가족 · " + date, src, img:await image(src), date, caption,
        order:i, chapter:demoChapter(i), quizzes:[{question,answer,wrong}], sample:true, manualChapter:true
      };
    }));
    previewClips.clear();
    discardPhotoUrls(photos);
    photos = samples;
    clearFilmIcon();
    motionFeedback = "";
    preparedNarration = undefined;
    projectVoiceConsent = false;
    $("storyLoadResult").textContent = "";
    $("subtitleResult").textContent = "";
    $("title").value = "우리의 37년, 함께한 시간";
    if (occasions.has("결혼기념일")) occasions.set("결혼기념일");
    $("mode").value = "emotion";
    $("duration").value = "5";
    renderPhotos();
  } finally {
    loadingPhotos = false;
    syncProjectControls();
  }
  if (await build(false)) home.markSaved();
  $("studio").scrollIntoView({behavior:"smooth"});
}
async function generateCaptions(rows){if(!$("aiCaptions").checked||!$("aiConsent").checked||!aiReady)return false;let response=await mfFetch("./api/story",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:$("title").value,occasion:$("occasion").value,photos:rows.map(p=>({date:p.date,chapter:chapters.names[p.chapter],note:p.caption}))})});if(!response.ok)throw Error("AI 문구 생성 실패");let data=await response.json();if(!Array.isArray(data.captions)||data.captions.length!==rows.length)throw Error("AI 문구 형식이 잘못되었습니다.");data.captions.forEach((c,i)=>{if(typeof c==="string"&&rows[i].caption)rows[i].generated=c.slice(0,140)});return true}
function photoSceneSeconds(motion, caption, duration, rate) {
  const playback = motion ? Math.min(duration, motion.length / rate) : duration;
  const text = caption.trim().replace(/\s+/g, " ");
  if (!text) return playback;
  const reading = Math.max(4, 1.2 + [...text].length / 10);
  return Math.max(playback, reading);
}
function attachNarration(segment, buffer, gender) {
  segment.voice = buffer;
  segment.aiNarration = true;
  segment.voiceGender = gender;
  const padding = segment.type === "quiz" ? 3 : segment.type === "photo" ? .8 : .35;
  segment.seconds = Math.max(segment.seconds, Math.ceil((buffer.duration + padding) * 10) / 10);
}
async function addNarration(seq, allowAI, style, gender, {
  signal,
  onProgress = (done, total) => { $("status").textContent = `AI 내레이션 준비 ${done}/${total}`; }
} = {}) {
  const clips = seq.filter(segment => segment.narrationText?.trim() && !segment.voice);
  let added = 0, missed = 0, next = 0, problem = "";
  async function worker() {
    while (next < clips.length && !signal?.aborted && !problem) {
      const segment = clips[next++];
      const text = segment.narrationText?.trim();
      if (!text) continue;
      const demoIndex = demoRows.findIndex(row => row[0] === segment.year && row[1] === text);
      const baked = demoIndex >= 0 && style === "romantic" && segment.sample;
      if (!baked && (!allowAI || !voiceReady)) continue;
      const key = [baked ? "demo" : "live", style, gender, text].join("|");
      try {
        let buffer = narrationCache.get(key);
        if (!buffer) {
          let response;
          if (baked) {
            const sampleVoice = gender === "male" ? "voice-male-" : "voice-";
            response = await fetch(`./demo/${sampleVoice}${demoIndex + 1}.wav`, {signal});
          } else {
            const requestVoice = () => mfFetch("./api/voice", {
              method:"POST",
              headers:{"Content-Type":"application/json"},
              body:JSON.stringify({consent:true,text,style,gender}),
              signal
            });
            response = await requestVoice();
            if (response.status === 422 && !signal?.aborted) response = await requestVoice();
            if (!response.ok && Object.hasOwn(voiceErrors, response.status)) problem ||= voiceErrors[response.status];
          }
          if (!response.ok) throw Error("Voice generation failed");
          buffer = await music.decode(await response.arrayBuffer());
          if (signal?.aborted) return;
          if (narrationCache.size >= 100) narrationCache.delete(narrationCache.keys().next().value);
          narrationCache.set(key, buffer);
        }
        attachNarration(segment, buffer, gender);
        added++;
      } catch {
        if (signal?.aborted) return;
        missed++;
      }
      onProgress(added + missed, clips.length);
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  if (problem) missed += clips.length - next;
  return {added, missed, problem};
}
function requireStudioLogin() {
  if (studioRole) return true;
  const dialog = $("loginRequired");
  if (!dialog.open) dialog.showModal();
  return false;
}
function updateBuildConsent() {
  const consented = $("aiConsent").checked;
  $("buildConfirm").disabled = !consented;
  $("aiConsentHint").hidden = consented;
  if (consented) $("buildMessage").textContent = "";
}
function hasNarrationText() {
  return photos.some(photo => !photo.sample) &&
    (photos.some(photo => !photo.sample && photo.caption?.trim()) || quizQuestionTexts().length > 0);
}
function canBuildNarration() { return voiceReady && hasNarrationText(); }
function requestBuild(autoplay = false) {
  if (building || exporting || openingStory || loadingPhotos || motionRequest || $("buildDialog").open || !requireStudioLogin()) return;
  if (!photos.length) {
    $("status").textContent = "사진을 먼저 추가해 주세요.";
    $("addPhoto").focus();
    return;
  }
  if (!photosReady()) return;
  if (!canBuildNarration()) {
    void build(false, true, narrationForSettings());
    return;
  }
  playAfterBuild = autoplay;
  const draftsAvailable = !autoplay && aiReady;
  const confirmLabel = autoplay ? "동의하고 재생" : draftsAvailable ? "AI 영화 만들기" : "AI 목소리로 만들기";
  $("buildHeading").textContent = autoplay ? "AI 음성 사용 동의" : "스토리 영화 제작";
  $("buildConfirm").textContent = confirmLabel;
  $("buildOffline").textContent = autoplay ? "이대로 재생" : "기본 영화 만들기";
  $("aiConsentHint").textContent = `위 항목에 체크하면 ‘${confirmLabel}’ 버튼을 사용할 수 있어요.`;
  const profile = occasions.profile();
  $("buildVoiceProfile").textContent = profile.name + " · " +
    ($("voiceGender").value === "male" ? "남성" : "여성") + " 목소리 · " + descriptions[profile.style];
  $("buildMessage").textContent = "";
  $("captionChoice").hidden = !draftsAvailable;
  $("aiCaptions").disabled = !draftsAvailable;
  const hasQuestions = quizQuestionTexts().length > 0;
  const narratedText = "시작 안내 문구와 퀴즈 모드에서의 질문을";
  if (hasQuestions) {
    $("aiStatus").textContent = "사진 자막과 퀴즈 질문을 AI 목소리로 읽어 드려요.";
  } else {
    $("aiStatus").textContent = draftsAvailable ? "AI 자막과 기념일별 음성을 만들 수 있어요." : "작성한 자막을 AI 목소리로 읽어 드려요.";
  }
  $("aiConsentCopy").textContent = draftsAvailable
    ? `AI 자막과 음성을 만들기 위해 이야기, 영화 제목, 기념일, 사진 날짜, ${narratedText} OpenAI에 보내는 데 동의합니다.`
    : `이 시나리오의 AI 음성을 만들기 위해 작성한 자막, ${narratedText} OpenAI에 보내는 데 동의합니다.`;
  $("aiConsent").checked = autoplay && projectVoiceConsent;
  updateBuildConsent();
  $("buildDialog").showModal();
}
async function ensureBuilt() {
  if (!photosReady()) return false;
  if (!dirty && segments.length && (previewAudioChosen || !canBuildNarration())) return true;
  const prepared = currentNarration();
  if (prepared) return !!(await build(false, true, prepared));
  if (canBuildNarration()) {
    requestBuild();
    return false;
  }
  return !!(await build(false));
}
async function build(allowAI = false, chosen = false, prepared = null, {draftCaptions = allowAI} = {}) {
  if (exporting || building || openingStory || loadingPhotos || motionRequest || !photosReady()) return false;
  if (!photos.length) {
    $("status").textContent = "사진을 먼저 추가해 주세요.";
    return false;
  }
  building = true;
  const startedRevision = revision;
  syncProjectControls();
  try {
    quizWait = false;
    pause();
    $("quizBox").hidden = true;
    $("playbackSound").textContent = "";
    $("playbackSound").removeAttribute("data-error");
    const name = filmTitle();
    const seconds = Number($("duration").value) || 8;
    const mode = $("mode").value;
    const rows = sortedChapters();
    const groups = filmChapters(rows);
    const style = occasions.profile().style;
    const gender = $("voiceGender").value;
    const reusable = prepared ?? (allowAI ? narrationForSettings() : null);
    for (const photo of rows) {
      delete photo.generated;
      const generated = matchingNarration(reusable, photo)?.generated;
      if (generated) photo.generated = generated;
    }
    let aiMade = false;
    if (draftCaptions && aiReady && $("aiCaptions").checked && $("aiConsent").checked) {
      $("status").textContent = "AI가 사진 설명에서 시나리오를 작성하는 중...";
      try {
        aiMade = await generateCaptions(rows);
      } catch {
        $("status").textContent = "AI 자막을 만들지 못했어요. 작성한 자막으로 음성을 만들고 있어요.";
      }
    }
    const opening = {
      type:"title", title:name, kicker:"PART 1 · OUR MEMORY FILM",
      subtitle:$("occasion").value + " · 우리의 시간", image:rows[0].img, seconds:4, chapter:0
    };
    const narrateOpening = allowAI && voiceReady;
    if (narrateOpening) opening.narrationText = openingNarrationText;
    if (reusable?.introVoice) attachNarration(opening, reusable.introVoice, gender);
    const seq = [opening], quizzes = [], summary = [], quizScenes = [], photoScenes = new Map();
    const lastChapter = rows.at(-1).chapter;
    for (const {index, chapterName, group, questions} of groups) {
      const defaultCaption = defaultStory[CHAPTERS.indexOf(chapterName)] ?? "우리의 소중한 추억";
      const notes = group.map(photo => photo.generated || photo.caption || defaultCaption);
      summary.push({ chapter:chapterName, notes, quizzes:questions });
      seq.push({
        type:"title", title:chapterName, kicker:"CHAPTER " + String(index + 1).padStart(2, "0"),
        subtitle:group[0].date || "우리의 추억", image:group[0].img, seconds:2.3, chapter:index
      });
      group.forEach((photo, position) => {
        const generatedMotion = isGeneratedMotion(photo.motion);
        const caption = photo.motion && !generatedMotion ? (photo.generated || photo.caption || "") : notes[position];
        const motionRate = generatedMotion ? 1 : motionPlaybackRate;
        const segment = {
          type:"photo", image:photo.img, motion:photo.motion, faces:photo.faces, motionFaces:photo.motionFaces,
          caption, motionRate,
          narrationText:photo.generated || photo.caption || "", year:photo.date,
          seconds:photoSceneSeconds(photo.motion, caption, seconds, motionRate),
          chapter:index, chapterName, sample:!!photo.sample
        };
        const stored = matchingNarration(reusable, photo);
        if (stored?.voice && (stored.generated || stored.text) === segment.narrationText) {
          attachNarration(segment, stored.voice, gender);
        }
        photoScenes.set(photo, segment);
        seq.push(segment);
      });
      quizzes.push(...questions);
    }
    seq.push({
      type:"title", title:"함께한 모든 순간, 고맙습니다.", kicker:"THE STORY CONTINUES",
      subtitle:"우리의 시간은 계속됩니다", image:rows.at(-1).img, seconds:4, chapter:lastChapter
    });
    if (mode !== "film" && quizzes.length) {
      seq.push({
        type:"title", title:"우리 가족 추억 퀴즈", kicker:"PART 2 · MEMORY QUIZ",
        subtitle:"이야기를 얼마나 기억하고 있나요?", seconds:3, chapter:lastChapter
      });
      for (const quiz of quizzes) {
        const scene = {type:"quiz", ...quiz, seconds:7};
        quizScenes.push(scene);
        seq.push(scene, {type:"answer", ...quiz, seconds:3});
      }
    }
    const existingQuestions = quizQuestionTexts(groups, "emotion");
    let quizVoices = new Map(existingQuestions.filter(question => reusable?.quizzes?.has(question))
      .map(question => [question, reusable.quizzes.get(question)]));
    let voiceProblem = "";
    if (allowAI || !prepared) {
      const questionClips = narrateOpening ? quizVoiceClips(quizQuestionTexts(groups, mode), quizVoices) : [];
      if (allowAI) $("playbackSound").textContent = "AI 음성을 준비 중이에요.";
      const completed = await addNarration([...seq, ...questionClips], allowAI, style, gender, {
        onProgress(done, total) {
          const text = `AI 음성 준비 중 · ${done}/${total}`;
          $("status").textContent = text;
          if (allowAI) $("playbackSound").textContent = text;
        }
      });
      voiceProblem = completed.problem;
      quizVoices = new Map([...quizVoices, ...quizVoiceMap(questionClips)]);
    }
    const pictureScenes = [...photoScenes.values()];
    const narration = {
      added:pictureScenes.filter(scene => scene.voice).length,
      missed:allowAI ? pictureScenes.filter(scene => scene.narrationText.trim() && !scene.voice).length : prepared?.narration.missed ?? 0
    };
    let voicedQuestions = 0;
    for (const scene of quizScenes) {
      const voice = quizVoices.get(scene.question.trim());
      if (!voice) continue;
      attachNarration(scene, voice, gender);
      voicedQuestions++;
    }
    if(startedRevision!==revision){$("status").textContent="편집 내용을 반영하려면 다시 재생하거나 영화를 만들어 주세요.";return false}
    if (allowAI && (narration.missed || quizScenes.length) && !narration.added && !voicedQuestions) {
      reportPlaybackSound(voiceProblem || "AI 음성을 만들지 못했어요. 재생을 눌러 다시 시도해 주세요.");
      return false;
    }
    previewClips.clear();
    setFilmSize(rows);
    opening.icon = currentFilmIcon()?.image;
    segments=seq;dirty=false;elapsed=0;lastIndex=-1;
    projectFraming = {min:0, max:Infinity};
    for (const segment of photoScenes.values()) {
      const {still, moving} = photoFraming(segment, faceSafeAspectRange);
      projectFraming = intersectFraming(projectFraming, intersectFraming(still, moving));
    }
    previewAudioChosen = chosen;
    if (prepared && !allowAI) {
      preparedNarration = prepared;
    } else if (narration.added || opening.voice || voicedQuestions) {
      const captions = new Map(rows.map(photo => [photo, {
        text:photo.caption ?? "", generated:photo.generated, voice:photoScenes.get(photo)?.voice
      }]));
      preparedNarration = {captions, narration, style, gender, introVoice:opening.voice, quizzes:quizVoices};
    } else if (chosen) {
      preparedNarration = undefined;
    }
    const soundNotes = [];
    if (opening.voice) soundNotes.push("AI 목소리는 영화 시작부터 나와요.");
    else if (narration.added) soundNotes.push("자막이 있는 장면에서 AI 목소리가 나와요.");
    if (voicedQuestions) soundNotes.push(`퀴즈 질문 ${voicedQuestions}개를 AI가 읽어 드려요.`);
    if (narration.missed) soundNotes.push(`아직 음성이 없는 자막 ${narration.missed}개는 화면에 표시해요.`);
    if (allowAI && quizScenes.length > voicedQuestions) {
      soundNotes.push(`질문 ${quizScenes.length - voicedQuestions}개는 화면에서 읽어 주세요.`);
    }
    if (voiceProblem) soundNotes.push(voiceProblem);
    if (!soundNotes.length && hasNarrationText()) {
      if (canBuildNarration()) soundNotes.push("재생을 누르면 작성한 자막의 AI 음성을 준비해요.");
      else if (voiceServiceError) soundNotes.push(voiceServiceError);
    }
    $("playbackSound").textContent = soundNotes.join(" ");
    $("empty").hidden=true;
    $("modeBadge").textContent=mode==="film"?"영화만":"영화 → 퀴즈";
    $("chapterSummary").replaceChildren();
    summary.forEach(s=>{let box=el("div","chapter-box");box.append(el("strong",null,s.chapter),el("div",null,s.notes.join(" · ")));for (const quiz of s.quizzes) box.append(el("div", null, "퀴즈: " + quiz.question));$("chapterSummary").append(box)});
    paintPreview();
    updateTime();
    const generated = rows.filter(photo => isGeneratedMotion(photo.motion)).length;
    const live = rows.filter(photo => photo.motion && !isGeneratedMotion(photo.motion)).length;
    const unsupported = rows.filter(photo => photo.motionUnsupported).length;
    const parts = [aiMade ? "AI가 이야기를 엮었어요." : "우리의 영화가 준비됐어요. 재생 버튼으로 확인해 보세요."];
    if (live) parts.push(`실제 영상 ${live}장`);
    if (generated) parts.push(...generatedMotionSummary(rows));
    if (rows.length > live + generated) parts.push(`정지 사진 ${rows.length - live - generated}장`);
    parts.push(`약 ${fmt(lengthOf(seq))}`);
    if (unsupported) parts.push(`영상 재생을 지원하지 않는 ${unsupported}장은 사진으로 표시`);
    if (narration.added) parts.push(`AI 목소리 ${narration.added}장`);
    if (narration.missed) parts.push(`음성을 만들지 못한 ${narration.missed}장은 자막 사용`);
    $("status").textContent = parts.join(" · ");
    return true;
  } catch (error) {
    $("status").textContent = error.message;
    return false;
  } finally {
    building = false;
    syncProjectControls();
  }
}
function updateTime(total = lengthOf(segments)) {
  const time = $("time"), seek = $("seek");
  const label = fmt(elapsed) + " / " + fmt(total);
  const progress = total ? Math.round(elapsed / total * 1000) : 0;
  if (time.textContent !== label) time.textContent = label;
  if (seek.valueAsNumber !== progress) seek.value = progress;
}
function previewFraming(width, height, faces) {
  if (faces !== undefined && !faces?.length) {
    // Keep the whole source in view when a face could not be located reliably.
    const aspect = width / height;
    return {min:aspect, max:aspect};
  }
  return faceSafeAspectRange(width, height, faces);
}
function photoFraming({image, motion, faces, motionFaces}, rangeFor) {
  const still = rangeFor(image.naturalWidth, image.naturalHeight, faces);
  const moving = motion ? rangeFor(motion.width, motion.height, motionFaces ?? faces) : still;
  return {still, moving};
}
function intersectFraming(a, b) {
  return {min:Math.max(a.min, b.min), max:Math.min(a.max, b.max)};
}
function setFilmSize(rows) {
  sizeFilmCanvas(exportCanvas, rows);
  player.classList.toggle("portrait", exportCanvas.height > exportCanvas.width);
  previousFraming = undefined;
}
function framePreview(segment) {
  const width = player.clientWidth;
  if (previousFraming && previousFraming.segment === segment &&
      previousFraming.width === width && previousFraming.viewport === innerHeight) return;
  previousFraming = {segment, width, viewport:innerHeight};
  player.classList.remove("face-safe-stage");
  player.style.removeProperty("--face-safe-aspect");
  if (!segment) return;

  let range = projectFraming;
  if (segment.type === "photo") {
    const choices = photoFraming(segment, previewFraming);
    const shared = intersectFraming(choices.still, choices.moving);
    const sceneRange = shared.min <= shared.max ? shared : choices.moving;
    const stableRange = intersectFraming(range, sceneRange);
    range = stableRange.min <= stableRange.max ? stableRange : sceneRange;
  }
  if (!range || range.min > range.max || !width || !player.clientHeight) return;
  const base = width / player.clientHeight;
  const aspect = Math.min(range.max, Math.max(range.min, base));
  if (Math.abs(aspect - base) < 0.001) return;
  player.style.setProperty("--face-safe-aspect", aspect);
  player.classList.add("face-safe-stage");
}
function resizePreview(fillStage) {
  const {clientWidth, clientHeight} = player;
  if (!clientWidth || !clientHeight) return false;
  const aspect = exportCanvas.width / exportCanvas.height;
  const viewWidth = fillStage ? clientWidth : Math.min(clientWidth, clientHeight * aspect);
  const viewHeight = fillStage ? clientHeight : viewWidth / aspect;
  const scale = Math.min(devicePixelRatio || 1, 2, 1920 / Math.max(viewWidth, viewHeight));
  const width = Math.max(1, Math.round(viewWidth * scale));
  const height = Math.max(1, Math.round(viewHeight * scale));
  if (canvas.width === width && canvas.height === height) return false;
  canvas.width = width;
  canvas.height = height;
  return true;
}
function refreshPreviewSize() {
  if (!exporting && !running) paintPreview();
}
const previewResize = new ResizeObserver(refreshPreviewSize);
previewResize.observe(player);
window.addEventListener("resize", refreshPreviewSize);
function paintPreview(position = segments.length ? at(segments, elapsed) : null) {
  const segment = position?.seg;
  const photo = segment?.type === "photo";
  const frame = position ? previewClips.frame(segments, position, running) : null;
  framePreview(segment);
  const samePhoto = photo && paintedPhoto?.segment === segment;
  if (!frame && running && previewClips.buffering && samePhoto && paintedPhoto.moving) return;
  const resized = resizePreview(photo);
  if (!frame && !resized && samePhoto && !paintedPhoto.moving) return;
  draw(ctx, segment, position?.offset, frame);
  paintedPhoto = photo ? {segment, moving:Boolean(frame)} : undefined;
}
function showQuiz({seg, start}) {
  pause();
  quizWait = true;
  music.speak(seg.voice);
  syncProjectControls();
  $("quizBox").hidden = false;
  $("quizPrompt").textContent = `${seg.chapter + 1}장 · ${seg.chapterName} | ${seg.question}`;
  $("quizOptions").replaceChildren();
  $("quizFeedback").textContent = "정답을 선택하세요.";
  $("quizNext").disabled = true;
  for (const option of seg.options) {
    const button = el("button", null, option);
    button.onclick = () => {
      $("quizFeedback").textContent = option === seg.answer ? "정답입니다!" : `아쉽지만 정답은 ${seg.answer}입니다.`;
      for (const choice of $("quizOptions").children) choice.disabled = true;
      $("quizNext").disabled = false;
    };
    $("quizOptions").append(button);
  }
  $("quizNext").onclick = () => {
    music.stopVoice();
    quizWait = false;
    $("quizBox").hidden = true;
    elapsed = start + seg.seconds + .001;
    lastIndex = -1;
    void play({prepareVoice:false}).catch(showPlaybackError);
  };
}
function reportPlaybackSound(message) {
  const status = $("playbackSound");
  status.textContent = message;
  status.setAttribute("data-error", "");
  $("status").textContent = message;
}
function clearPlaybackSoundError(message) {
  const status = $("playbackSound");
  if (!status.hasAttribute("data-error")) return;
  if ($("status").textContent === status.textContent) $("status").textContent = message;
  status.removeAttribute("data-error");
  status.textContent = message;
}
const audioStartMessage = "브라우저에서 소리를 시작하지 못했어요. 탭의 소리 설정을 확인하고 재생을 다시 눌러 주세요.";
const originalMusicSelected = () => $("music").checked;
const customBackgroundMusic = () => originalMusicSelected() ? null : backgroundAudio?.buffer ?? null;
const backgroundMusicEnabled = () => originalMusicSelected() || Boolean(backgroundAudio);

async function playBackground(chapter) {
  const customMusic = customBackgroundMusic();
  try {
    await music.set(chapter, backgroundMusicEnabled(), {customMusic, elapsed});
    if (backgroundMusicEnabled() && (running || startingPlayback)) {
      clearPlaybackSoundError("배경음악이 재생 중이에요.");
    }
    return true;
  } catch {
    reportPlaybackSound(customMusic ? "추가한 배경음악을 재생하지 못했어요. 다른 파일을 선택해 주세요."
      : "배경음악을 불러오지 못했어요. 네트워크 연결을 확인한 뒤 재생해 주세요.");
    return false;
  }
}
async function play({prepareVoice = true} = {}) {
  if (exporting || building || loadingPhotos || loadingBackgroundAudio || openingStory || subtitleRequest || motionRequest || startingPlayback) return;
  if (running) {
    pause();
    syncProjectControls();
    return;
  }
  if (quizWait || !photosReady()) return;
  if (!photos.length) {
    $("status").textContent = "재생할 사진을 추가하거나 샘플을 선택해 주세요.";
    return;
  }
  const rebuild = dirty || !segments.length;
  const prepare = prepareVoice && canBuildNarration() && !currentNarration();
  if (prepare && !projectVoiceConsent) {
    requestBuild(true);
    return;
  }
  const prepared = narrationForSettings();
  const resume = !rebuild && elapsed < lengthOf(segments) ? at(segments, elapsed) : null;
  const needsSound = prepare || prepared || backgroundMusicEnabled() || segments.some(seg => seg.voice) ||
    (rebuild && photos.some(photo => photo.sample));
  startingPlayback = true;
  syncProjectControls();
  const startedRevision = revision;
  let total, lastPreviewFrame = -1;
  try {
    if (needsSound) {
      try {
        await music.start();
      } catch {
        reportPlaybackSound(audioStartMessage);
        return;
      }
    }
    if (!photos.length || exporting || building || openingStory || loadingPhotos || subtitleRequest) return;
    if (prepare || rebuild) {
      if (!await build(prepare, prepare || Boolean(prepared), prepared, {draftCaptions:false})) {
        if (!$("playbackSound").hasAttribute("data-error")) reportPlaybackSound($("status").textContent);
        return;
      }
      if (resume && segments[resume.index]) {
        const segment = segments[resume.index];
        const offset = Math.min(resume.offset, Math.max(0, segment.seconds - 0.001));
        elapsed = lengthOf(segments.slice(0, resume.index)) + offset;
      }
    }
    total = lengthOf(segments);
    if (elapsed >= total) elapsed = 0;
    const first = at(segments, elapsed);
    const hasVoice = segments.some(segment => segment.voice);
    if (backgroundMusicEnabled() && first.seg.type !== "quiz") {
      if (!await playBackground(first.seg.chapter ?? 0) && !hasVoice && backgroundMusicEnabled()) return;
      if (originalMusicSelected()) {
        const otherChapters = new Set(segments.map(({chapter}) => Math.min(chapter ?? 0, 4)));
        otherChapters.delete(Math.min(first.seg.chapter ?? 0, 4));
        for (const chapter of otherChapters) void music.prepare(chapter).catch(() => {});
      }
    }
    if (revision !== startedRevision || !photos.length || exporting || building || openingStory || loadingPhotos || subtitleRequest) {
      music.stop();
      return;
    }
    if (!backgroundMusicEnabled()) {
      music.pauseMusic();
      clearPlaybackSoundError(hasVoice ? "AI 목소리를 재생해요." : "");
      if (!hasVoice && !voiceServiceError) $("playbackSound").textContent = "소리 없이 재생 중이에요. 배경음악을 켜면 소리를 들을 수 있어요.";
    }
    running = true;
    $("play").textContent = "Ⅱ 일시정지";
    lastTick = performance.now();
    lastIndex = -1;
    raf = requestAnimationFrame(tick);
  } finally {
    startingPlayback = false;
    syncProjectControls();
  }
  function tick(now) {
    if (!running) return;
    elapsed = Math.min(total, elapsed + Math.max(0, (now - lastTick) / 1000));
    lastTick = now;
    const position = at(segments, elapsed);
    const changed = position.index !== lastIndex;
    const visualFrame = Math.floor(elapsed * FILM_FPS);
    if (changed || visualFrame !== lastPreviewFrame) {
      paintPreview(position);
      lastPreviewFrame = visualFrame;
    }
    updateTime(total);
    if (changed) {
      lastIndex = position.index;
      if (position.seg.type === "quiz") { showQuiz(position); return; }
      void playBackground(position.seg.chapter ?? 0);
      music.speak(position.seg.voice, position.offset);
    }
    if (elapsed >= total) {
      pause();
      syncProjectControls();
      return;
    }
    raf = requestAnimationFrame(tick);
  }
}
function reset(){quizWait=false;pause();$("quizBox").hidden=true;elapsed=0;lastIndex=-1;paintPreview();updateTime();syncProjectControls()}
$("fileInput").onchange = event => {
  if (requireStudioLogin()) void addFiles(event.target.files);
  else event.target.value = "";
};
$("emptyDemo").onclick = () => loadDemo().catch(error => { $("status").textContent = error.message; });
$("build").onclick = () => requestBuild();
$("addPhoto").onclick = () => {
  if (!requireStudioLogin()) return;
  if (photos.length >= MAX_PROJECT_PHOTOS) showPhotoLimit();
  else $("fileInput").click();
};
$("aiConsent").addEventListener("change", updateBuildConsent);
$("buildCancel").onclick = () => $("buildDialog").close();
async function finishBuild(allowAI) {
  const autoplay = playAfterBuild;
  $("buildDialog").close();
  if (allowAI) projectVoiceConsent = true;
  if (autoplay) {
    await play({prepareVoice:allowAI});
  } else {
    await build(allowAI, true, allowAI ? narrationForSettings() : null);
  }
}
$("buildOffline").onclick = () => finishBuild(false).catch(showPlaybackError);
$("buildConfirm").onclick = () => {
  if (!$("aiConsent").checked) {
    $("buildMessage").textContent = "AI 기능을 사용하려면 자막 텍스트 전송에 동의해 주세요.";
    $("aiConsent").focus();
    return;
  }
  void finishBuild(true).catch(showPlaybackError);
};
$("play").onclick = () => play().catch(showPlaybackError);
$("restart").onclick = reset;
$("seek").oninput = () => {
  quizWait = false;
  pause();
  $("quizBox").hidden = true;
  elapsed = Number($("seek").value) / 1000 * lengthOf(segments);
  lastIndex = -1;
  paintPreview();
  updateTime();
  syncProjectControls();
};
for (const id of ["mode","duration"]) $(id).onchange = mark;
$("voiceGender").onchange=async()=>{pause();mark();try{localStorage.setItem("memoryfilm.voiceGender",$("voiceGender").value)}catch{}if(photos.length&&photos.every(p=>p.sample)&&!building&&!exporting)await build(false)};
async function refreshBackgroundPlayback() {
  if (!backgroundMusicEnabled()) {
    music.pauseMusic();
    if (running && !segments.some(segment => segment.voice)) $("playbackSound").textContent = "배경음악을 껐어요.";
    return;
  }
  if (!running) return;
  try {
    await music.start();
    if (running && await playBackground(at(segments, elapsed).seg.chapter ?? 0) &&
        !segments.some(segment => segment.voice)) {
      $("playbackSound").textContent = "배경음악이 재생 중이에요.";
    }
  } catch {
    reportPlaybackSound(audioStartMessage);
  }
}

function showBackgroundAudio(error = "") {
  const status = $("backgroundAudioStatus");
  status.textContent = error || (backgroundAudio ? (originalMusicSelected()
    ? `${backgroundAudio.name} · 오리지널 체크를 해제하면 이 파일이 재생돼요.`
    : `${backgroundAudio.name} · 재생과 영화 저장에 사용돼요.`) : "");
  status.toggleAttribute("data-error", Boolean(error));
}

async function decodeBackgroundAudio(record) {
  const buffer = await music.decode(await record.blob.arrayBuffer());
  if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) throw Error("배경음악 파일을 재생할 수 없어요.");
  return {...record, buffer};
}

$("music").checked = $("music").defaultChecked;
$("backgroundAudioFile").accept = BACKGROUND_AUDIO_ACCEPT;
$("music").onchange = () => {
  showBackgroundAudio();
  void refreshBackgroundPlayback();
};
$("chooseBackgroundAudio").onclick = () => {
  if (requireStudioLogin()) $("backgroundAudioFile").click();
};
$("backgroundAudioFile").onchange = async event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file || $("chooseBackgroundAudio").disabled || !requireStudioLogin()) return;
  if (file.size > MAX_BACKGROUND_AUDIO_BYTES) {
    showBackgroundAudio("20MB 이하의 배경음악 파일을 선택해 주세요.");
    return;
  }
  if (!backgroundAudioFileType(file, file.name)) {
    showBackgroundAudio("지원하는 오디오 파일을 선택해 주세요.");
    return;
  }
  loadingBackgroundAudio = true;
  syncProjectControls();
  $("backgroundAudioStatus").removeAttribute("data-error");
  $("backgroundAudioStatus").textContent = "배경음악 파일을 읽는 중이에요.";
  const owner = motionOwner;
  try {
    const audio = await decodeBackgroundAudio({name:file.name, blob:file});
    if (!studioRole || motionOwner !== owner) return;
    backgroundAudio = audio;
    backgroundAudioRevision++;
    $("music").checked = false;
    showBackgroundAudio();
    void refreshBackgroundPlayback();
  } catch {
    showBackgroundAudio("이 파일을 재생할 수 없어요. MP3나 WAV 파일로 다시 시도해 주세요.");
  } finally {
    loadingBackgroundAudio = false;
    syncProjectControls();
  }
};
$("removeBackgroundAudio").onclick = () => {
  if (!backgroundAudio) return;
  backgroundAudio = undefined;
  $("music").checked = true;
  showBackgroundAudio();
  syncProjectControls();
  void refreshBackgroundPlayback();
};
$("downloadVideo").onclick = async () => {
  if (exporting || loadingPhotos || loadingBackgroundAudio || !requireStudioLogin() || !await ensureBuilt()) return;
  const exported = readEdits();
  const state = $("exportState");
  reset();
  previewClips.clear();
  exporting = true;
  syncProjectControls();
  state.textContent = "고화질 영상을 만드는 중이에요.";
  try {
    let compatible = false;
    const result = await recordFilm(exportCanvas, segments, music, backgroundMusicEnabled(), (progress, fallback) => {
      compatible ||= !!fallback;
      const label = compatible ? "호환 방식으로 영상 저장 중" : "고화질 영상 저장 중";
      state.textContent = `${label} · ${Math.floor(progress * 100)}%`;
    }, customBackgroundMusic());
    const title = ($("title").value || "우리의 시간").replace(/[\\/:*?"<>|]/g, "_");
    download(result.blob, `${title}.${result.extension}`);
    home.markSaved(exported);
    state.textContent = `영상 파일 저장 완료 · ${result.extension.toUpperCase()} · ${exportCanvas.width}×${exportCanvas.height} · ${result.compatibility ? "호환 모드" : "30fps"}`;
  } catch (error) {
    state.textContent = error.message;
  } finally {
    exporting = false;
    syncProjectControls();
    reset();
  }
};
function hasCurrentPreview() {
  return segments.length > 0 && !dirty && !building;
}

function storyFeedback(message, error = false) {
  const result = $("storySaveResult");
  result.textContent = message;
  result.toggleAttribute("data-error", error);
}

function photosReady() {
  const missing = photos.filter(photo => !photo.img).length;
  if (!missing) return true;
  const message = `원본 사진 ${missing}장을 다시 연결해 주세요.`;
  $("status").textContent = message;
  storyFeedback(message, true);
  $("photos").querySelector(".photo-relink")?.focus();
  return false;
}

$("downloadStory").onclick = () => {
  if (!photos.length || building || exporting || openingStory || loadingPhotos || loadingBackgroundAudio || subtitleRequest || motionRequest || !requireStudioLogin()) return;
  pause();
  const previewReady = hasCurrentPreview();
  try {
    const rows = sortedChapters();
    const prepared = narrationForSettings();
    const tracks = rows.map(photo => matchingNarration(prepared, photo));
    const encoded = new Map();
    const encode = buffer => {
      if (!buffer) return null;
      if (!encoded.has(buffer)) encoded.set(buffer, encodeNarrationWav(buffer));
      return encoded.get(buffer);
    };
    const quizzes = quizQuestionTexts(undefined, "emotion").flatMap(question => {
      const voice = encode(prepared?.quizzes?.get(question));
      return voice ? [{question, voice}] : [];
    });
    const audio = {opening:encode(prepared?.introVoice), photos:tracks.map(track => encode(track?.voice)), quizzes};
    const hasAudio = audio.opening || audio.photos.some(Boolean) || quizzes.length > 0;
    const videos = rows.map(photo => isGeneratedMotion(photo.motion) ? photo.motion.blob : null);
    const hasVideos = videos.some(Boolean);
    const icon = currentFilmIcon();
    const scenario = {
      title: $("title").value,
      filmIcon: icon ? {title:icon.title, dataUrl:icon.dataUrl} : undefined,
      occasion: $("occasion").value,
      occasionStyle: occasions.profile().style,
      mode: $("mode").value,
      duration: Number($("duration").value),
      music: $("music").checked,
      voiceGender: $("voiceGender").value,
      aiCaptions: $("aiCaptions").checked,
      chapters: chapters.names,
      photos: rows.map(({img, src, blob, motion, faces, motionFaces, motionUnsupported, savedVideoUnreadable,
        videoSource, generated, ...photo}, index) => {
        const rendered = tracks[index]?.generated || (previewReady ? generated : "");
        if (rendered) photo.generated = rendered;
        if (isGeneratedMotion(motion)) photo.videoSource = motion.source;
        return photo;
      }),
      segments: previewReady
        ? segments.map(({image, icon, voice, motion, faces, motionFaces, ...segment}) => ({ ...segment, hasNarration:!!voice }))
        : []
    };
    download(packScenario(scenario, rows.map(photo => photo.blob ?? null),
      hasAudio ? audio : undefined, hasVideos ? videos : undefined, backgroundAudio), "memory-story.mfstory");
    home.markSaved();
    const missing = rows.filter(photo => !photo.img).length;
    const media = [hasVideos && "생성 영상", hasAudio && "AI 목소리", backgroundAudio && "배경음악", icon && "AI 아이콘"].filter(Boolean).join(" · ");
    storyFeedback(missing
      ? `원본이 연결되지 않은 사진 ${missing}장을 제외하고 시나리오를 저장했어요.`
      : media ? `${media}도 담은 시나리오 다운로드를 시작했어요.` : "편집용 시나리오 다운로드를 시작했어요.");
    const dialog = $("storySavedDialog");
    $("storySavedQuestion").textContent = missing
      ? `재생하려면 빠진 사진 ${missing}장을 먼저 연결해야 해요. 재생하시겠습니까?`
      : media ? `저장한 시나리오에 ${media}도 들어 있어요. 재생하시겠습니까?` : "재생하시겠습니까?";
    if (!dialog.open) dialog.showModal();
  } catch (error) {
    storyFeedback(error.message || "시나리오 파일을 저장하지 못했어요. 다시 시도해 주세요.", true);
  }
};

function discardPhotoUrls(items) {
  for (const photo of items) {
    if (photo.src.startsWith("blob:")) URL.revokeObjectURL(photo.src);
    if (photo.motion) URL.revokeObjectURL(photo.motion.url);
  }
}

async function scenarioPhotos(scenario) {
  const loaded = [];
  try {
    const reused = matchPhotoNames(scenario.photos, photos.filter(photo => canUsePhoto(photo.blob)));
    for (const [index, photo] of scenario.photos.entries()) {
      const blob = scenario.images[index] ?? reused[index]?.blob ?? null;
      const exampleIndex = photo.sample
        ? demoRows.findIndex(row => photo.name === "가상 가족 · " + row[0])
        : -1;
      const src = blob ? URL.createObjectURL(blob) : exampleIndex >= 0 ? `./demo/0${exampleIndex + 1}.svg` : "";
      const entry = { ...photo, blob, src, img:null, order:index, sample:!blob && exampleIndex >= 0 };
      loaded.push(entry);
      if (src) {
        try {
          Object.assign(entry, await photoAsset(blob, src, scenario.videos[index], photo.videoSource));
        } catch {
          discardPhotoUrls([entry]);
          Object.assign(entry, {blob:null, src:"", sample:false});
        }
      }
    }
    return loaded;
  } catch (error) {
    discardPhotoUrls(loaded);
    throw error;
  }
}

async function readSavedNarration(scenario, loaded) {
  let unreadable = scenario.audioUnreadable;
  async function readTrack(blob) {
    if (!blob) return null;
    try {
      return await music.decode(await blob.arrayBuffer());
    } catch {
      unreadable = true;
      return null;
    }
  }

  const introVoice = await readTrack(scenario.audio.opening);
  const captions = new Map();
  const quizzes = new Map();
  let added = 0, missed = 0;
  for (const [index, photo] of loaded.entries()) {
    const voice = await readTrack(scenario.audio.photos[index]);
    const text = photo.caption ?? "";
    const generated = voice ? photo.generated : undefined;
    captions.set(photo, {text, generated, voice});
    if (voice) added++;
    else if (text.trim()) missed++;
  }
  for (const track of scenario.audio.quizzes) {
    const voice = await readTrack(track.voice);
    if (voice) quizzes.set(track.question, voice);
  }
  const prepared = added || introVoice || quizzes.size
    ? {captions, narration:{added, missed}, introVoice, quizzes} : null;
  return {prepared, unreadable};
}

async function openScenario(file) {
  if (!file || openingStory || building || exporting || loadingPhotos || loadingBackgroundAudio || motionRequest || !requireStudioLogin()) return;
  openingStory = true;
  syncProjectControls();
  storyFeedback("시나리오를 읽는 중이에요.");
  let loaded;
  let readyForPreview = false;
  try {
    const scenario = await readScenario(file);
    if (!scenario.photos.length) throw Error("사진이 0장인 빈 시나리오예요. 사진을 넣어 저장한 시나리오 파일을 선택해 주세요.");
    loaded = await scenarioPhotos(scenario);
    const saved = await readSavedNarration(scenario, loaded);
    const restoredIcon = scenario.filmIcon ? await readFilmIcon(scenario.filmIcon).catch(() => undefined) : undefined;
    const restoredMusic = scenario.backgroundAudio
      ? await decodeBackgroundAudio(scenario.backgroundAudio).catch(() => undefined) : undefined;
    const musicUnreadable = scenario.backgroundAudioUnreadable || Boolean(scenario.backgroundAudio && !restoredMusic);
    if (!studioRole || building || exporting) throw Error("현재 작업이 끝난 뒤 다시 불러와 주세요.");
    if (home.hasChanges() && !confirm("저장하지 않은 편집 내용을 불러온 시나리오로 바꿀까요?")) {
      storyFeedback("불러오기를 취소했어요.");
      return;
    }
    pause();
    previewClips.clear();
    discardPhotoUrls(photos);
    photos = loaded;
    clearFilmIcon();
    filmIcon = restoredIcon;
    motionFeedback = "";
    preparedNarration = undefined;
    projectVoiceConsent = false;
    loaded = null;
    chapters.openProject(scenario.chapters);
    occasions.openProject(scenario.occasion, scenario.occasionStyle);
    $("title").value = scenario.title;
    $("mode").value = scenario.mode;
    $("duration").value = String(scenario.duration);
    $("music").checked = scenario.music;
    backgroundAudio = restoredMusic;
    if (restoredMusic) backgroundAudioRevision++;
    showBackgroundAudio(musicUnreadable ? "시나리오에 저장된 배경음악을 재생할 수 없어요." : "");
    $("voiceGender").value = scenario.voiceGender;
    $("aiCaptions").checked = scenario.aiCaptions;
    if (saved.prepared) {
      preparedNarration = {
        ...saved.prepared, style:occasions.profile().style, gender:scenario.voiceGender
      };
    }
    $("aiConsent").checked = false;
    updateBuildConsent();
    segments = [];
    previewAudioChosen = false;
    setFilmSize([]);
    $("chapterSummary").replaceChildren();
    $("empty").hidden = false;
    $("modeBadge").textContent = scenario.mode === "film" ? "영화만" : "영화 → 퀴즈";
    reset();
    renderPhotos();
    mark();
    home.markSaved();
    const missing = photos.filter(photo => !photo.img).length;
    readyForPreview = missing === 0;
    const captionCount = photos.filter(photo => photo.caption.trim()).length;
    let message = `${file.name} 불러오기 완료 · 사진 ${photos.length}장 · 자막 ${captionCount}개`;
    const videos = generatedMotionSummary(photos);
    if (videos.length) message += ` · ${videos.join(" · ")}`;
    if (restoredMusic) message += " · 배경음악 포함";
    if (musicUnreadable) message += " · 읽을 수 없는 배경음악 파일이 있어요.";
    if (currentFilmIcon()) message += " · AI 아이콘";
    if (scenario.videoUnreadable || photos.some(photo => photo.savedVideoUnreadable)) {
      message += " · 읽을 수 없는 영상이 있는 사진은 원본 사진으로 표시해요.";
    }
    if (saved.prepared) {
      const voices = saved.prepared.narration.added;
      if (voices) message += ` · 사진 음성 ${voices}장`;
      if (saved.prepared.introVoice) message += " · 시작 음성 포함";
      const questions = quizQuestionTexts();
      const voiced = questions.filter(question => saved.prepared.quizzes.get(question)).length;
      if (voiced) message += ` · 질문 음성 ${voiced}개`;
      if (voiceReady && (saved.prepared.narration.missed || questions.length > voiced)) {
        message += " · 빠진 음성은 재생할 때 준비해요.";
      }
    } else if (hasNarrationText() && !saved.unreadable) {
      message += " · 재생을 누르면 AI 음성을 준비해요.";
    }
    if (saved.unreadable) message += " · 파일에서 읽을 수 없는 음성이 있어요.";
    if (missing) message += ` · 사진 ${missing}장은 ‘원본 사진 한꺼번에 연결’에서 다시 연결해 주세요.`;
    $("storyLoadResult").textContent = message;
    $("status").textContent = "";
    const heading = $("timelineHeading");
    heading.focus({ preventScroll:true });
    heading.scrollIntoView({ behavior:"smooth", block:"start" });
  } catch (error) {
    storyFeedback(error.message || "시나리오를 불러오지 못했어요.", true);
  } finally {
    if (loaded) discardPhotoUrls(loaded);
    openingStory = false;
    syncProjectControls();
  }
  if (readyForPreview) {
    const prepared = narrationForSettings();
    await build(false, !!prepared, prepared);
  }
}

$("openStory").onclick = async () => {
  if (building || exporting || openingStory || loadingPhotos || motionRequest || !requireStudioLogin()) return;
  if (typeof window.showOpenFilePicker !== "function") {
    $("scenarioFile").click();
    return;
  }
  try {
    const [selection] = await window.showOpenFilePicker({
      startIn:"downloads",
      types:[{
        description:"우리의 시간 시나리오",
        accept:{ "application/octet-stream":[".mfstory"], "application/json":[".json"] }
      }]
    });
    if (selection) await openScenario(await selection.getFile());
  } catch (error) {
    if (error.name === "AbortError") return;
    if (error.name === "SecurityError" || error.name === "NotSupportedError") {
      $("scenarioFile").click();
      return;
    }
    storyFeedback("파일을 열 수 없어요. 시나리오 불러오기를 다시 눌러 주세요.", true);
  }
};
$("scenarioFile").onchange = event => {
  const file = event.target.files[0];
  event.target.value = "";
  void openScenario(file);
};
$("scenarioPhoto").onchange = async event => {
  const file = event.target.files[0];
  const photo = photoToRelink;
  event.target.value = "";
  photoToRelink = null;
  if (!file || !photo || motionRequest || !photos.includes(photo) || !requireStudioLogin()) return;
  if (!canUsePhoto(file)) {
    storyFeedback("지원하는 형식의 20MB 이하 사진을 선택해 주세요.", true);
    return;
  }
  const src = URL.createObjectURL(file);
  let connected = false;
  let asset;
  try {
    asset = await photoAsset(file, src);
    if (!photos.includes(photo) || !studioRole || motionRequest) return;
    discardPhotoUrls([photo]);
    Object.assign(photo, {...asset, src, blob:file, name:file.name, sample:false});
    connected = true;
    renderPhotos();
    mark();
    storyFeedback("사진을 다시 연결했어요. 시나리오를 저장하면 이 사진도 함께 들어갑니다.");
  } catch (error) {
    storyFeedback(error.message, true);
  } finally {
    if (!connected) discardPhotoUrls([{src, ...asset}]);
  }
};

$("restoreStoryPhotos").onclick = () => {
  if (!openingStory && !building && !exporting && !motionRequest && requireStudioLogin()) $("scenarioOriginals").click();
};
$("scenarioOriginals").onchange = async event => {
  const files = [...event.target.files].filter(canUsePhoto);
  event.target.value = "";
  if (!files.length || motionRequest || !requireStudioLogin()) return;
  const missing = photos.filter(photo => !photo.img);
  const matches = matchPhotoNames(missing, files);
  let connected = 0;
  for (const [index, photo] of missing.entries()) {
    const blob = matches[index];
    if (!blob) continue;
    const src = URL.createObjectURL(blob);
    let kept = false;
    let asset;
    try {
      asset = await photoAsset(blob, src);
      if (!photos.includes(photo) || photo.img || !studioRole || motionRequest) continue;
      Object.assign(photo, {...asset, src, blob, sample:false});
      kept = true;
      connected++;
    } catch {
      // Keep the placeholder available so another original can be selected.
    } finally {
      if (!kept) discardPhotoUrls([{src, ...asset}]);
    }
  }
  if (connected) {
    renderPhotos();
    mark();
  }
  const remaining = photos.filter(photo => !photo.img).length;
  storyFeedback(connected
    ? `원본 사진 ${connected}장을 연결했어요.${remaining ? ` 남은 ${remaining}장은 이름이 같은 원본을 선택하거나 각 항목에서 다시 연결해 주세요.` : " 이제 재생할 수 있어요."}`
    : "이름이 같은 사진을 찾지 못했어요. 각 사진 항목에서 원본을 직접 선택할 수 있어요.", !connected);
};

function showPlaybackError() {
  const message = "영화를 재생하지 못했어요. 재생 버튼을 다시 눌러 주세요.";
  $("status").textContent = message;
  $("playbackSound").textContent = message;
}

$("playSavedStory").onclick = () => {
  $("storySavedDialog").close();
  if (!requireStudioLogin() || building || exporting || openingStory) return;
  if (!photosReady()) return;
  reset();
  document.querySelector(".player").scrollIntoView({ behavior:"smooth", block:"start" });
  $("play").focus({ preventScroll:true });
  void play().catch(showPlaybackError);
};
$("printQuiz").onclick=async()=>{if(!requireStudioLogin()||!photos.length)return;let quiz=sortedChapters().flatMap((photo, index) => {
  const custom = customQuizzes(photo, index);
  if (custom.length) return custom;
  const fallback = yearQuiz(photo);
  return fallback ? [fallback] : [];
});if(!quiz.length){$("status").textContent="퀴즈 질문과 정답 또는 촬영일을 먼저 입력하세요.";return}let w=window.open("","_blank");if(!w){$("status").textContent="팝업을 허용해 주세요.";return}w.document.write("<!doctype html><html><meta charset=utf-8><title>추억 퀴즈</title><style>body{font-family:'Malgun Gothic',sans-serif;max-width:760px;margin:30px auto;padding:20px;color:#28382e}h1{color:#875b41}li{margin-bottom:18px}button{padding:10px}@media print{button{display:none}.answers{page-break-before:always}}</style><body><button onclick='window.print()'>PDF 저장 / 인쇄</button><h1>"+escapeTxt($("title").value)+" · 추억 퀴즈</h1><ol>"+quiz.map(q=>"<li>"+escapeTxt(q.question)+"<br>"+q.options.map((o,i)=>String.fromCharCode(65+i)+". "+escapeTxt(o)).join("　 ")+"</li>").join("")+"</ol><div class=answers><h2>진행자용 정답</h2><ol>"+quiz.map(q=>"<li>"+escapeTxt(q.answer)+"</li>").join("")+"</ol></div></body></html>");w.document.close()};
try{const saved=localStorage.getItem("memoryfilm.voiceGender");if(saved==="female"||saved==="male")$("voiceGender").value=saved}catch{}occasions=initOccasions({onChange:mark});
chapters = initChapters({
  countPhotos: index => photos.filter(photo => photo.chapter === index).length,
  onChange: applyChapterChanges,
  canEdit: () => !building && !exporting
});
$("manageChapters").onclick = () => { if (requireStudioLogin()) chapters.open(); };
renderPhotos();

function editorFields() {
  const prepared = narrationForSettings();
  const tracks = prepared ? photos.map(photo => {
    const entry = matchingNarration(prepared, photo);
    return entry?.voice ? entry.generated || entry.text : null;
  }) : [];
  const hasIntro = Boolean(prepared?.introVoice);
  const voicedQuestions = prepared?.quizzes
    ? quizQuestionTexts(undefined, "emotion").filter(question => prepared.quizzes.get(question)) : [];
  return [
    ...["title","occasion","voiceGender","mode","duration"].map(id => $(id).value),
    ...["music","aiCaptions"].map(id => $(id).checked),
    backgroundAudio ? backgroundAudioRevision : null,
    chapters.names,
    hasIntro || tracks.some(Boolean) || voicedQuestions.length ? [hasIntro, tracks, voicedQuestions] : null,
    currentFilmIcon()?.dataUrl ?? null
  ];
}
const readEdits = () => editorSnapshot(editorFields(), photos);
const home = guardHome({
  link: document.querySelector("header .brand"),
  dialog: $("leaveDialog"),
  read: readEdits,
  pending() {
    if (openingStory) return "시나리오를 불러오는 중이에요. 이동하면 작업이 중단돼요.";
    if (motionRequest) return "사진을 영상으로 만드는 중이에요. 이동하면 앱의 대기가 중단되며 이미 요청한 작업은 계속될 수 있어요.";
    if (filmIconRequest) return "AI 아이콘을 만드는 중이에요. 이동하면 지금 화면에서 결과를 받을 수 없어요.";
    if (subtitleRequest) return "자막과 음성을 만드는 중이에요. 이동하면 작업이 중단돼요.";
    if (exporting) return "홈으로 이동하면 영상 저장이 중단되고 저장하지 않은 내용이 사라져요.";
    if (building) return "홈으로 이동하면 영화 제작이 중단되고 저장하지 않은 내용이 사라져요.";
    if (loadingPhotos) return "아직 사진을 불러오는 중이에요. 이동하면 작업이 중단돼요.";
    if (loadingBackgroundAudio) return "배경음악 파일을 읽는 중이에요. 이동하면 작업이 중단돼요.";
    return "";
  }
});

async function refreshVoiceStatus() {
  try {
    const response = await fetch("./api/status", {cache:"no-store"});
    if (!response.ok) throw Error(response.status === 401 ? voiceErrors[401] : "AI 음성 서비스에 연결하지 못했어요.");
    const status = await response.json();
    const importedOrder = status.role === "admin" && Boolean(mfOrderId);
    aiReady = importedOrder && status.ai === true;
    voiceReady = (status.role === "customer" || status.role === "admin") && status.voice === true;
    filmIconReady = status.icon === true;
    voiceServiceError = voiceReady ? "" : voiceErrors[503];
    $("voiceSettings").hidden = !voiceReady;
    $("voiceSetupNote").hidden = voiceReady;
    $("voiceSetupNote").textContent = voiceServiceError;
    return status;
  } catch (error) {
    aiReady = false;
    voiceReady = false;
    filmIconReady = false;
    voiceServiceError = error.message;
    $("voiceSettings").hidden = true;
    $("voiceSetupNote").hidden = !studioRole;
    $("voiceSetupNote").textContent = voiceServiceError;
    return null;
  } finally {
    syncProjectControls();
  }
}
const studioStatus = refreshVoiceStatus();
async function refreshMotionStatus(owner) {
  motionChecking = true;
  syncProjectControls();
  let status;
  try {
    status = await motionAvailability();
  } catch {
    status = null;
  }
  if (motionOwner === owner) {
    motionService = status;
    motionChecking = false;
    syncProjectControls();
  }
}
const mfBase=new URL('../',location.href);
const accountHeader = initAccountHeader({
  leave:home.leave,
  onSession(profile) {
    const nextRole = profile?.role ?? null;
    const nextOwner = nextRole ? profile.username : null;
    if (nextOwner !== motionOwner) {
      clearFilmIcon();
      updatePreviewTitle();
      motionRequest?.abort();
      motionOwner = nextOwner;
      motionService = undefined;
      motionChecking = false;
      motionFeedback = "";
      if (nextOwner) void refreshMotionStatus(nextOwner);
    }
    if (studioRole !== nextRole) {
      const refresh = studioRole !== undefined && nextRole && !mfOrderId;
      if (!nextRole) projectVoiceConsent = false;
      studioRole = nextRole;
      $("projectFields").disabled = !studioRole;
      if (photos.length) renderPhotos();
      else syncProjectControls();
      if (refresh) void refreshVoiceStatus();
    }
  }
});
void accountHeader.refresh();
async function mfFetch(p,options={}) {
  let body=options.body;
  if(body) body=JSON.stringify({...JSON.parse(body),orderId:mfOrderId});
  return fetch(p,{...options,body,headers:{...(options.headers||{}),'X-MF-Request':'1'}});
}
(async function importCustomerOrder(){
 if(!mfOrderId || (await studioStatus)?.role !== "admin")return;
 const portalLink=el("a","outline","고객 접수 관리로 돌아가기");
 portalLink.href=new URL('?view=work',mfBase);
 portalLink.addEventListener('click', event => {
   if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
   event.preventDefault();
   home.leave(() => location.assign(portalLink.href));
 });
 document.querySelector(".settings").prepend(portalLink);
 const notice=el("div","fine","고객 접수 자료를 불러오는 중입니다…");$("studio").prepend(notice);
 try{
  const response=await fetch(new URL("api/admin/orders/"+mfOrderId,mfBase));if(!response.ok)throw Error("주문 접근 권한이 없습니다.");
  const o=await response.json(),e=o.event;
  clearFilmIcon();
  orderAllowsFilmIcon = e.aiConsent === true && o.paid === true;
  $("title").value=e.title||o.title||"우리의 시간";
  if(occasions.has(e.occasion))occasions.set(e.occasion);else {const option=el("option",null,e.occasion||"기타");option.value=e.occasion||"기타";$("occasion").append(option);$("occasion").value=option.value}
  $("mode").value=e.quiz?"emotion":"film";
  $("duration").value="5";$("voiceGender").value=e.voice==="male"?"male":"female";
  $("aiConsent").checked=e.aiConsent===true&&o.paid;
  if(!e.aiConsent||!o.paid){
    aiReady = false;
    voiceReady = false;
    $("voiceSettings").hidden = true;
    $("aiCaptions").checked = false;
  }
  const loadedFields = editorFields(), imported = [];
  for(const [i,p] of o.photos.entries()){
    const r=await fetch(new URL("api/media/"+o.id+"/"+p.id,mfBase));if(!r.ok)throw Error("사진을 불러오지 못했습니다.");
    const blob=await r.blob();const src=URL.createObjectURL(blob);
    let asset;
    try { asset=await photoAsset(blob,src); }
    catch(error) { URL.revokeObjectURL(src); discardPhotoUrls(imported); throw error; }
    imported.push({src,...asset,blob,name:p.name,date:p.date,caption:p.note||"",order:i,chapter:0,
      quizzes:photoQuestions(p),sample:false,pixverseRestricted:true});
  }
  photos.push(...imported);
  autoChapter();renderPhotos();mark();
  home.markSaved(editorSnapshot(loadedFields, imported));
  notice.textContent="고객 접수 완료 · "+o.photos.length+"장 · 기념일 "+(e.date||"-")+" · 납기 "+(e.due||"-")+" · "+(o.paid?"결제 확인":"결제 미확인")+"\n사연: "+(e.story||"미입력");notice.style.whiteSpace="pre-wrap";
  $("status").textContent="등록된 사진과 날짜, 자막을 확인한 후 스토리 영화를 만들어 주세요.";
  let pb=el("button","outline","20초 확인용 영상 저장");pb.id="downloadPreview";pb.type="button";$("downloadVideo").after(pb);
  syncProjectControls();
  pb.onclick = async () => {
    if (exporting || building || loadingBackgroundAudio || !await ensureBuilt()) return;
    pause();
    exporting = true;
    syncProjectControls();
    try {
      let total = 0;
      const excerpt = [];
      for (const segment of segments) {
        if (segment.type === "quiz" || segment.type === "answer" || total >= 20) break;
        const seconds = Math.min(segment.seconds, 20 - total);
        excerpt.push({...segment, seconds});
        total += seconds;
      }
      const {blob, extension} = await recordFilm(exportCanvas, excerpt, music, backgroundMusicEnabled(), progress => {
        $("exportState").textContent = "확인용 영상 저장 " + Math.floor(progress * 100) + "%";
      }, customBackgroundMusic());
      download(blob, "preview-" + o.id + "." + extension);
      $("exportState").textContent = "확인용 영상 저장 완료 (" + extension.toUpperCase() + ")";
    } catch (error) {
      $("exportState").textContent = error.message;
    } finally {
      exporting = false;
      syncProjectControls();
      reset();
    }
  };
 }catch(e){notice.textContent=e.message;}
})();
