import { initAccount } from './account.js';
import { initAccountHeader } from './account-header.js?v=1.9';
import { photoQuestions } from './photo-quizzes.js';
import { mountQuizEditor, readQuizEditor } from './quiz-editor.js';
import { uploadOrderMedia } from './vercel-media.js';
const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels={intake:'자료 접수 중',submitted:'제작 대기',preview_ready:'미리보기 확인',revision_requested:'수정 요청',approved:'고객 확인 완료',delivered:'최종 영상 전달',revoked:'접수 종료'};
const occasions=['결혼기념일','결혼식','환갑','칠순','팔순','생일','졸업','퇴직','가족 행사','친구 기념일','기타'];
const base=new URL('./',location.href).pathname.replace(/\/$/,''),url=p=>base+p;
let role=null,order=null,selected=null,busy=false,adminOrders=[];
let directUploads=false;
function hasUnsavedFields(root) {
  if (root.querySelector('[data-quiz-edited]')) return true;
  return Array.from(root.querySelectorAll('input,textarea,select')).some(field => {
    if (field.type === 'checkbox') return field.checked !== field.defaultChecked;
    if (field.type === 'file') return field.files.length > 0;
    if (field.tagName === 'SELECT') {
      const initial = Array.from(field.options).find(option => option.defaultSelected) || field.options[0];
      return field.value !== initial?.value;
    }
    return field.value !== field.defaultValue;
  });
}
const homeLink = document.querySelector('header .brand');
const leaveDialog = $('leaveDialog');
let nextAction;
function leave(action) {
  if (busy) return;
  if (role && hasUnsavedFields($(role))) {
    if (role === 'customer' && order?.status === 'intake') {
      nextAction = action;
      $('leaveError').hidden = true;
      if (!leaveDialog.open) leaveDialog.showModal();
      return;
    }
    if (!confirm('저장하지 않은 내용이 있어요. 계속 이동할까요?')) return;
  }
  action();
}
$('leaveCancel').onclick = () => leaveDialog.close();
$('leaveDiscard').onclick = () => {
  leaveDialog.close();
  nextAction();
};
$('leaveSave').onclick = async () => {
  if (busy) return;
  busy = true;
  const buttons = leaveDialog.querySelectorAll('button');
  buttons.forEach(button => { button.disabled = true });
  $('leaveError').hidden = true;
  try {
    await save();
    renderCustomer();
    leaveDialog.close();
    nextAction();
  } catch (error) {
    $('leaveError').textContent = error.message;
    $('leaveError').hidden = false;
  } finally {
    buttons.forEach(button => { button.disabled = false });
    busy = false;
  }
};
leaveDialog.addEventListener('cancel', event => {
  if (busy) event.preventDefault();
});
homeLink.addEventListener('click', event => {
  if (!role || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
      event.shiftKey || event.altKey) return;
  event.preventDefault();
  leave(() => location.assign(homeLink.href));
});
function status(msg='',isError=false){$('status').textContent=msg;$('status').className=isError?'error':'success'}
async function req(p,options={}){const method=options.method||'GET',h={...(options.headers||{})};if(method!=='GET')h['X-MF-Request']='1';if(order && p.startsWith('/api/customer/') && p!=='/api/customer/orders')h['X-MF-Order']=order.id;if(options.json!==undefined)h['Content-Type']='application/json';let r=await fetch(url(p),{...options,headers:h,body:options.json!==undefined?JSON.stringify(options.json):options.body,credentials:'same-origin'});if(!r.ok){let e=await r.json().catch(()=>({}));throw Error(e.error||'요청을 처리하지 못했습니다.')}return r.json()}
async function task(fn){if(busy)return;busy=true;try{await fn()}catch(e){status(e.message,true)}finally{busy=false}}
function show(page) {
  role = page === 'customer' || page === 'admin' ? page : null;
  $('orderPicker').hidden = true;
  $('login').hidden = page !== 'login';
  $('customer').hidden = page !== 'customer';
  $('admin').hidden = page !== 'admin';
}
function replaceView(view, next) {
  const destination = new URL(location.href);
  destination.searchParams.set('view', view);
  if (next) destination.searchParams.set('next', next);
  else destination.searchParams.delete('next');
  history.replaceState(null, '', destination);
}
async function enterWork(profile) {
  if (makeStory || (profile.role === 'customer' && !requestedOrders)) {
    location.replace(url('/studio/#studio'));
    return;
  }
  directUploads = profile.directUploads === true;
  replaceView('work');
  show(profile.role);
  try { await refresh() } catch (error) { status(error.message,true) }
}
async function signedIn(profile) {
  accountHeader.update(profile);
  await enterWork(profile);
}
function photoUrl(o,p){return url('/api/media/'+o.id+'/'+p.id)}
function photoCard(order, photo, index, editable) {
  const questions = photoQuestions(photo).filter(entry => entry.question);
  const actions = editable ? `
    <div class="row">
      <button type="button" class="subtle" data-move="-1" data-index="${index}" ${index === 0 ? 'disabled' : ''}>↑</button>
      <button type="button" class="subtle" data-move="1" data-index="${index}" ${index === order.photos.length - 1 ? 'disabled' : ''}>↓</button>
      <button type="button" class="danger" data-remove="${esc(photo.id)}">삭제</button>
    </div>` : '';
  const details = editable ? `
    <label>사진 속 날짜
      <input data-field="date" data-index="${index}" placeholder="예: 2015-05-01 또는 2015" value="${esc(photo.date)}" maxlength="10">
    </label>
    <label>이날의 이야기
      <textarea data-field="note" data-index="${index}" maxlength="140" placeholder="누구와 어디에서 어떤 일이 있었나요?">${esc(photo.note)}</textarea>
    </label>
    <details class="photo-quiz" ${openPhotoQuizzes.has(photo.id) ? 'open' : ''}>
      <summary>추억 퀴즈 직접 입력 (선택)</summary>
      <div class="quiz-editor" data-photo-quiz="${index}"></div>
    </details>` : `
    <p class="muted">${esc(photo.date || '날짜 미입력')}</p>
    <p>${esc(photo.note || '사연 미입력')}</p>
    ${questions.length ? `<ul aria-label="추억 퀴즈 질문">${questions.map(entry => `<li>${esc(entry.question)}</li>`).join('')}</ul>` : ''}`;
  return `<article class="photo">
    <div>
      <img src="${esc(photoUrl(order, photo))}" alt="사진 ${index + 1}">
      <h3>${String(index + 1).padStart(2, '0')} · ${esc(photo.name)}</h3>
      ${actions}
    </div>
    <div>${details}</div>
  </article>`;
}
const openPhotoQuizzes = new Set();
function mountPhotoQuizzes() {
  document.querySelectorAll('#photos [data-photo-quiz]').forEach(editor => {
    const photo = order.photos[Number(editor.dataset.photoQuiz)];
    mountQuizEditor(editor, photoQuestions(photo));
    const details = editor.closest('details');
    details.addEventListener('toggle', () => {
      if (details.open) openPhotoQuizzes.add(photo.id);
      else openPhotoQuizzes.delete(photo.id);
    });
  });
}
function formValue(){const e=order.event;return {title:$('fTitle').value,occasion:$('fOccasion').value,date:$('fDate').value,due:$('fDue').value,story:$('fStory').value,voice:$('fVoice').value,quiz:$('fQuiz').checked,consent:$('fConsent').checked,aiConsent:$('fAI').checked}}
function sync() {
  if (!$('fTitle')) return;
  order.event = formValue();
  document.querySelectorAll('#photos [data-field]').forEach(field => {
    const photo = order.photos[Number(field.dataset.index)];
    if (photo) photo[field.dataset.field] = field.value;
  });
  document.querySelectorAll('#photos [data-photo-quiz]').forEach(editor => {
    const photo = order.photos[Number(editor.dataset.photoQuiz)];
    if (photo) photo.quizzes = readQuizEditor(editor);
  });
}
async function save(){sync();order=await req('/api/customer/order',{method:'POST',json:{event:order.event,photos:order.photos}})}
function renderCustomer(){const o=order,e=o.event||{},edit=o.status==='intake';$('customer').innerHTML='<div class="card customer-top"><p class="eyebrow">OUR MEMORY FILM</p><div class="row spread"><h1>'+esc(e.title||'소중한 추억을 모아주세요.')+'</h1><span class="pill">'+labels[o.status]+'</span></div><p>사진 최대 '+o.maxPhotos+'장 · 약 '+o.duration+'분 영화</p><div class="steps"><span class="step '+(edit?'active':'')+'">01 자료 접수</span><span class="step '+(o.status==='submitted'?'active':'')+'">02 제작</span><span class="step '+(['preview_ready','revision_requested','approved'].includes(o.status)?'active':'')+'">03 미리보기 확인</span><span class="step '+(o.status==='delivered'?'active':'')+'">04 영화 전달</span></div></div>';
if(edit){$('customer').insertAdjacentHTML('beforeend','<div class="card"><p class="eyebrow">01 · STORY</p><h2>어떤 날을 기억할까요?</h2><div class="grid"><label class="wide">영화 제목<input id="fTitle" value="'+esc(e.title)+'" maxlength="50" placeholder="우리의 37년, 함께한 시간"></label><label>기념일<select id="fOccasion"><option value="">선택해 주세요</option>'+occasions.map(x=>'<option '+(x===e.occasion?'selected':'')+'>'+esc(x)+'</option>').join('')+'</select></label><label>기념일 날짜<input id="fDate" type="date" value="'+esc(e.date)+'"></label><label>완성 영상 필요일<input id="fDue" type="date" value="'+esc(e.due)+'"></label><label>내레이션<select id="fVoice"><option value="female" '+(e.voice==='female'?'selected':'')+'>여성 · 따뜻한 목소리</option><option value="male" '+(e.voice==='male'?'selected':'')+'>남성 · 깊이 있는 목소리</option><option value="none" '+(e.voice==='none'?'selected':'')+'>자막만</option></select></label><label class="wide">소중한 사연<textarea id="fStory" rows="4" maxlength="3000" placeholder="가족의 추억, 꼭 전하고 싶은 말">'+esc(e.story)+'</textarea></label><label class="wide"><input id="fQuiz" type="checkbox" '+(e.quiz?'checked':'')+'> 영화가 끝난 뒤 기억 퀴즈를 넣어 주세요.</label></div></div><div class="card"><div class="row spread"><div><p class="eyebrow">02 · PHOTOS</p><h2>사진과 추억</h2></div><span class="pill">'+o.photos.length+' / '+o.maxPhotos+'장</span></div><p class="muted">JPG, PNG, WebP · 1장 10MB 이하. 사진 순서와 날짜·사연을 입력할 수 있어요.</p><label class="button secondary">+ 사진 선택<input type="file" hidden id="upload" accept="image/jpeg,image/png,image/webp" multiple></label><div id="photos" style="margin-top:16px">'+o.photos.map((p,i)=>photoCard(o,p,i,true)).join('')+'</div></div><div class="card"><h2>접수 동의</h2><label><input id="fConsent" type="checkbox" '+(e.consent?'checked':'')+'> 사진의 이용 권한이 있고, 주문 제작 및 검수를 위해 개인정보와 사진을 처리하는 데 동의합니다.</label><label><input id="fAI" type="checkbox" '+(e.aiConsent?'checked':'')+'> 입력한 사연·날짜·자막 텍스트를 AI 스토리 및 내레이션 생성에 사용하는 데 동의합니다. 사진 자체는 AI 서비스로 전송하지 않습니다. (선택)</label><p class="muted">접수 완료 후에는 관리자와 협의해 수정할 수 있습니다. 주문 결제와 거래확정은 이용 중인 판매 플랫폼에서 진행해 주세요.</p><div class="row"><button id="save" class="subtle">임시 저장</button><button id="submit" class="primary">접수 완료</button></div></div>');
mountPhotoQuizzes();
$('upload').onchange=e=>task(async()=>{await save();let files=[...e.target.files];let remaining=order.maxPhotos-order.photos.length;for(let [i,f] of files.slice(0,remaining).entries()){status('사진 업로드 중 '+(i+1)+'/'+Math.min(files.length,remaining));order=await uploadOrderMedia(req,'/api/customer/upload',f,{direct:directUploads});renderCustomer()}status('사진 업로드 완료'+(files.length>remaining?' · 한도를 초과한 사진은 제외':'')+'.')});
$('save').onclick=()=>task(async()=>{await save();renderCustomer();status('임시 저장했습니다.')});
$('submit').onclick=()=>task(async()=>{await save();order=await req('/api/customer/submit',{method:'POST',json:{}});renderCustomer();status('접수 완료! 제작 진행을 안내드리겠습니다.')});
document.querySelectorAll('[data-move]').forEach(b=>b.onclick=()=>task(async()=>{sync();let i=+b.dataset.index,j=i+ +b.dataset.move;[order.photos[i],order.photos[j]]=[order.photos[j],order.photos[i]];order=await req("/api/customer/order",{method:"POST",json:{event:order.event,photos:order.photos}});renderCustomer()}));
document.querySelectorAll('[data-remove]').forEach(b=>b.onclick=()=>task(async()=>{await save();order=await req('/api/customer/photo/'+b.dataset.remove,{method:'DELETE'});renderCustomer();status('사진을 삭제했습니다.')}));
}else{let preview=o.preview&&['preview_ready','revision_requested','approved','delivered'].includes(o.status),final=o.final&&o.status==='delivered';$('customer').insertAdjacentHTML('beforeend','<div class="card"><h2>접수된 이야기</h2><p>'+esc(e.occasion)+' · '+esc(e.date)+' / 희망 납기 '+esc(e.due)+'</p><p>'+esc(e.story)+'</p><p class="muted">사진 '+o.photos.length+'장 · '+(e.voice==='none'?'자막만':e.voice==='male'?'남성 내레이션':'여성 내레이션')+'</p></div>'+(preview?'<div class="card"><h2>미리보기 영상</h2><video controls playsinline preload="metadata" src="'+esc(url('/api/media/'+o.id+'/preview'))+'"></video>'+(o.status==='preview_ready'?'<label>수정 요청 (필요한 경우)<textarea id="feedback" maxlength="1000" placeholder="수정하고 싶은 부분"></textarea></label><div class="row"><button class="primary" id="approve">미리보기 확인 완료</button><button class="secondary" id="revise">수정 요청</button></div>':'<p class="notice">'+labels[o.status]+'</p>')+'</div>':'<div class="card notice">자료가 접수되었습니다. 제작 후 미리보기 영상을 이곳에서 확인하실 수 있습니다.</div>')+(final?'<div class="card"><h2>완성된 우리의 시간</h2><video controls playsinline src="'+esc(url('/api/media/'+o.id+'/final'))+'"></video><a class="button primary" href="'+esc(url('/api/media/'+o.id+'/final'))+'" download="우리의시간.mp4">완성 영상 다운로드</a></div>':''));
if($('approve'))$('approve').onclick=()=>task(()=>decision('approve'));if($('revise'))$('revise').onclick=()=>task(()=>decision('revise'))}}
async function decision(d){order=await req('/api/customer/decision',{method:'POST',json:{decision:d,version:order.previewVersion,feedback:$('feedback')?.value||''}});renderCustomer();status('확인되었습니다.')}
function renderAdmin(){let list=adminOrders.map(o=>'<button class="subtle '+(selected===o.id?'selected':'')+'" data-order="'+o.id+'"><strong>'+esc(o.title)+'</strong><br><small>'+esc(o.username||'미연결')+' · '+labels[o.status]+' · '+o.photos.length+'장</small></button>').join('');$('admin').innerHTML='<div class="card customer-top"><p class="eyebrow">PRODUCER · PRIVATE</p><h1>고객 접수 관리</h1><p>고객 계정별 주문과 사진, 사연, 영상을 관리합니다.</p></div><div class="admin-layout"><aside><div class="card"><h2>새 주문</h2><label>가입한 고객 아이디<input id="aUsername" autocomplete="off" maxlength="30"></label><label>구분<input id="aTitle" placeholder="예: 김 고객 결혼기념일"></label><label>판매 플랫폼 주문번호 (선택)<input id="aRef"></label><label>상품<select id="aPackage"><option value="basic">기본 · 사진 20장 / 약 2분</option><option value="standard">확장 · 사진 30장 / 약 3분</option></select></label><button id="create" class="primary">주문 추가</button></div><div class="card order-list"><div class="row spread"><h2>접수 목록</h2><button class="subtle" id="refresh">새로고침</button></div>'+(list||'<p class="muted">아직 주문이 없습니다.</p>')+'</div></aside><div id="orderDetail" class="card"><p class="muted">접수 목록에서 주문을 선택하세요.</p></div></div>';
$('create').onclick=()=>task(async()=>{let r=await req('/api/admin/orders',{method:'POST',json:{username:$('aUsername').value,title:$('aTitle').value,orderRef:$('aRef').value,package:$('aPackage').value}});selected=r.order.id;adminOrders=await req('/api/admin/orders');renderAdmin();await openOrder(selected);status('고객 계정에 주문을 추가했습니다.')});
$('refresh').onclick=()=>task(refresh);document.querySelectorAll('[data-order]').forEach(b=>b.onclick=()=>task(async()=>{selected=b.dataset.order;await openOrder(selected)}));}

async function openOrder(id){let o=await req('/api/admin/orders/'+id),e=o.event;
$('orderDetail').innerHTML='<div class="row spread"><h2>'+esc(o.title)+'</h2><span class="pill">'+labels[o.status]+'</span></div><p>고객 아이디 <strong>'+esc(o.username||'미연결')+'</strong></p>'+(!o.username&&o.status!=='revoked'?'<label>기존 자료를 연결할 고객 아이디<input id="assignName" autocomplete="off"></label><button class="secondary" id="assign">계정 연결</button>':'')+'<p class="muted">주문번호: '+esc(o.orderRef||'-')+' · 내부 ID '+esc(o.id)+'</p><p>플랫폼 결제 확인: <strong>'+(o.paid?'완료':'미확인')+'</strong></p><p>기념일: '+esc(e.occasion||'-')+' / 기념일 날짜: '+esc(e.date||'-')+' / 납기: '+esc(e.due||'-')+'</p><p>'+esc(e.title||'')+'</p><p>'+esc(e.story||'')+'</p><p>내레이션 '+esc(e.voice)+' · 퀴즈 '+(e.quiz?'포함':'미포함')+' · AI 텍스트 동의 '+(e.aiConsent?'완료':'미동의')+'</p>'+(o.feedback?'<p class="notice">고객 수정 요청: '+esc(o.feedback)+'</p>':'')+'<div class="row">'+(!o.paid?'<button class="secondary" id="payment">플랫폼 결제 확인 처리</button>':'')+(o.status!=='revoked'?'<button class="danger" id="revoke">접수 종료</button>':'')+'</div><h3 style="margin-top:24px">사진 '+o.photos.length+'장</h3>'+o.photos.map((p,i)=>photoCard(o,p,i,false)).join('')+(o.photos.length?'<a class="button primary" href="'+esc(url('/studio/?order='+o.id))+'">제작 스튜디오로 불러오기</a>':'')+((o.paid&&['submitted','revision_requested','preview_ready'].includes(o.status))?'<div class="notice"><h3>고객 확인용 짧은 MP4</h3><p>최종 영상의 일부만 등록하세요. 15~30초 권장, 최대 100MB. 등록 즉시 이 주문 고객에게만 공개됩니다.</p><input id="previewFile" type="file" accept="video/mp4"><button id="sendPreview" class="primary">미리보기 등록</button></div>':'')+(o.status==='approved'&&o.paid?'<div class="notice"><h3>최종 영상 전달</h3><input id="finalFile" type="file" accept="video/mp4"><button id="sendFinal" class="primary">완성 영상 등록</button></div>':'')+(o.preview?'<h3>현재 미리보기</h3><video controls playsinline preload="metadata" src="'+esc(url('/api/media/'+o.id+'/preview'))+'"></video>':'');
if($('payment'))$('payment').onclick=()=>task(async()=>{if(!confirm('판매 플랫폼의 결제가 실제로 확인되었습니까?'))return;await req('/api/admin/orders/'+id+'/payment',{method:'POST',json:{confirm:true}});await openOrder(id);status('결제 확인 상태를 저장했습니다.')});
if ($('assign')) $('assign').onclick = () => task(async () => {
  const username = $('assignName').value.trim();
  if (!username || !confirm(username + ' 계정에서 이 주문의 사진과 사연을 볼 수 있습니다. 고객을 확인하셨나요?')) return;
  await req('/api/admin/orders/'+id+'/assign',{method:'POST',json:{username}});
  await refresh();
  status('기존 자료를 고객 계정에 연결했습니다.');
});
if($('revoke'))$('revoke').onclick=()=>task(async()=>{if(!confirm('이 고객의 접수와 미리보기 접근 권한을 종료할까요?'))return;await req('/api/admin/orders/'+id+'/revoke',{method:'POST',json:{}});await refresh();status('고객 접근 권한을 종료했습니다.')});
for(let [action,key] of [['preview','sendPreview'],['final','sendFinal']])if($(key))$(key).onclick=()=>task(async()=>{let f=$(action+'File').files[0];if(!f)throw Error('MP4 파일을 선택해 주세요.');if(!confirm(action==='preview'?'15~30초 일부 영상인지 검수하셨습니까?':'최종 승인 및 전달 권한을 확인하셨습니까?'))return;status('영상 업로드 중...');await uploadOrderMedia(req,'/api/admin/orders/'+id+'/'+action,f,{direct:directUploads,type:'video/mp4'});await refresh();status('등록 완료.')})}
async function refresh() {
  if (role === 'customer') {
    order = await req('/api/customer/order');
    renderCustomer();
    const orders = await req('/api/customer/orders');
    $('orderPicker').hidden = orders.length < 2;
    $('myOrders').replaceChildren(...orders.map(o => new Option(o.title+' · '+labels[o.status],o.id)));
    $('myOrders').value = order.id;
  } else if (role === 'admin') {
    adminOrders = await req('/api/admin/orders');
    renderAdmin();
    if (selected) await openOrder(selected);
  }
}
$('myOrders').onchange = () => {
  const id = $('myOrders').value;
  $('myOrders').value = order.id;
  task(async () => {
    if (order.status === 'intake') await save();
    order = await req('/api/customer/orders',{method:'POST',json:{id}});
    $('myOrders').value = order.id;
    status();
    renderCustomer();
  });
};
const params = new URLSearchParams(location.search);
const view = params.get('view');
const makeStory = view === 'login' && params.get('next') === 'make';
const requestedOrders = view === 'work' || (view === 'login' && params.get('next') === 'work');
const wantsWork = view === 'work' || view === 'login';
const resetting = initAccount({ req, signedIn });
const accountHeader = initAccountHeader({ leave });

function showLogin() {
  show('login');
  replaceView('login', makeStory ? 'make' : requestedOrders ? 'work' : undefined);
}

if (resetting) {
  show('login');
  void accountHeader.refresh();
} else if (!wantsWork) {
  location.replace(url('/studio/#studio-home'));
} else {
  req('/api/me').then(profile => {
    accountHeader.update(profile);
    if (!profile.role) return showLogin();
    return enterWork(profile);
  }).catch(error => {
    accountHeader.update(null);
    showLogin();
    status(error.message,true);
  });
}
