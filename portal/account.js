import { minPasswordLength, validNewPassword, passwordLengthMessage } from './password-policy.js';

const $ = id => document.getElementById(id);
const views = {
  login: ['로그인', '사진과 이야기를 이어서 기록해 보세요.', '로그인', '/api/login'],
  register: ['회원가입', '이메일을 등록하면 비밀번호를 찾을 수 있어요.', '가입하고 시작하기', '/api/register'],
  forgot: ['비밀번호 찾기', '가입한 아이디와 이메일을 입력하면 비밀번호 재설정 링크를 보내드려요.', '재설정 링크 받기', '/api/forgot-password'],
  reset: ['비밀번호 재설정', '새 비밀번호를 입력해 주세요.', '비밀번호 변경', '/api/reset-password']
};

export function initAccount({ req, signedIn }) {
  const form = $('loginForm');
  const links = document.querySelectorAll('[data-view]');
  let view, token, pending = false;
  function feedback(text, error = false) {
    $('authStatus').textContent = text;
    $('authStatus').className = error ? 'error' : 'success';
  }
  function reveal(active) {
    $('password').type = active ? 'text' : 'password';
    $('reveal').setAttribute('aria-pressed', String(active));
    $('reveal').setAttribute('aria-label', active ? '비밀번호 숨기기' : '비밀번호 보기');
    $('eyeSlash').toggleAttribute('hidden', !active);
  }
  function field(label, visible) {
    $(label).hidden = !visible;
    $(label).querySelector('input').disabled = !visible;
  }
  function switchView(next, focus = true) {
    const name = $('username').value;
    form.reset();
    feedback('');
    reveal(false);
    view = next;
    if (view !== 'reset') token = null;
    const [title, hint, submit] = views[view];
    $('authTitle').textContent = title;
    $('authHint').textContent = hint;
    $('authSubmit').textContent = submit;
    const signup = view === 'register', reset = view === 'reset';
    field('userField', !reset);
    field('passwordField', view !== 'forgot');
    field('repeatField', reset);
    field('emailField', signup || view === 'forgot');
    $('emailOptional').hidden = !signup;
    $('email').required = view === 'forgot';
    $('username').placeholder = signup ? '한글, 영문, 숫자 등 3~30자' : '아이디 입력';
    $('username').minLength = signup ? 3 : 1;
    if (!signup && !reset) $('username').value = name;
    $('passwordLabel').textContent = reset ? '새 비밀번호' : '비밀번호';
    $('password').autocomplete = view === 'login' ? 'current-password' : 'new-password';
    $('password').minLength = view === 'login' ? 1 : minPasswordLength;
    $('repeatPassword').minLength = minPasswordLength;
    $('password').placeholder = view === 'login' ? '비밀번호 입력' : `비밀번호 ${minPasswordLength}자 이상`;
    for (const button of links) button.hidden = (button.dataset.view === 'login') === (view === 'login');
    if (focus) $(reset ? 'password' : 'username').focus();
  }
  for (const button of links) button.onclick = () => switchView(button.dataset.view);
  $('reveal').onclick = () => reveal($('password').type === 'password');
  form.onsubmit = async event => {
    event.preventDefault();
    if (pending) return;
    const json = Object.fromEntries(new FormData(form));
    if ((view === 'register' || view === 'reset') && !validNewPassword(json.password)) {
      return feedback(passwordLengthMessage, true);
    }
    if (view === 'reset') {
      if (json.password !== json.repeatPassword) return feedback('새 비밀번호가 일치하지 않아요.', true);
      delete json.repeatPassword;
      json.token = token;
    }
    pending = true;
    feedback('');
    $('authSubmit').disabled = true;
    for (const button of links) button.disabled = true;
    try {
      const result = await req(views[view][3], { method:'POST', json });
      if (view === 'forgot') {
        feedback(result.preview
          ? '로컬 테스트 모드예요. 정보가 일치하면 서버의 mail-preview 폴더에 메일을 저장해요.'
          : '입력한 정보가 일치하면 가입한 이메일로 링크가 발송돼요. 15분 안에 확인해 주세요.');
      } else if (view === 'reset') {
        switchView('login');
        feedback('비밀번호가 변경됐어요. 새 비밀번호로 로그인해 주세요.');
      } else {
        form.reset();
        await signedIn(result);
      }
    } catch (error) {
      feedback(error.message, true);
    } finally {
      pending = false;
      $('authSubmit').disabled = false;
      for (const button of links) button.disabled = false;
    }
  };
  const fragment = location.hash.slice(1);
  if (fragment) history.replaceState(null, '', location.pathname + location.search);
  token = new URLSearchParams(fragment).get('reset');
  switchView(token ? 'reset' : 'login', false);
  return Boolean(token);
}
