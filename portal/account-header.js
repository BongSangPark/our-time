import { minPasswordLength, maxPasswordLength, passwordLengthMessage, validNewPassword } from './password-policy.js';

const portalHome = new URL('./', import.meta.url);
const requestError = '계정 요청을 처리하지 못했어요. 다시 시도해 주세요.';

export async function accountRequest(path, options) {
  const response = await fetch(new URL('.' + path, portalHome), options).catch(() => {
    throw Error(requestError);
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw Object.assign(Error(data?.error || requestError), { status:response.status });
  }
  return data;
}

export function initAccountHeader({ leave = action => action(), onSession } = {}) {
  const login = document.getElementById('headerLogin');
  const trigger = document.getElementById('accountTrigger');
  const logout = document.getElementById('accountLogout');
  const dialog = document.createElement('dialog');
  dialog.className = 'account-dialog';
  dialog.setAttribute('aria-labelledby', 'accountHeading');
  dialog.innerHTML = `
    <h2 id="accountHeading">회원정보</h2>
    <dl>
      <dt>아이디</dt><dd id="profileName"></dd>
    </dl>
    <form id="accountForm" method="post" novalidate>
      <fieldset class="account-edit-fields">
        <label for="profileEmail">이메일 (선택)
          <input id="profileEmail" name="email" type="email" autocomplete="email" maxlength="254" aria-describedby="profileEmailHint">
          <span id="profileEmailHint" class="account-field-hint">비밀번호 찾기에 사용해요. 비워서 저장하면 등록된 이메일이 삭제돼요.</span>
        </label>
        <label for="currentPassword">현재 비밀번호
          <input id="currentPassword" name="currentPassword" type="password" autocomplete="current-password" maxlength="${maxPasswordLength}" required>
        </label>
        <label for="newPassword">새 비밀번호 (선택)
          <input id="newPassword" name="newPassword" type="password" autocomplete="new-password" minlength="${minPasswordLength}" maxlength="${maxPasswordLength}" aria-describedby="profilePasswordHint">
          <span id="profilePasswordHint" class="account-field-hint">변경할 때만 ${minPasswordLength}자 이상 입력해 주세요.</span>
        </label>
        <label for="confirmNewPassword">새 비밀번호 확인
          <input id="confirmNewPassword" name="confirmNewPassword" type="password" autocomplete="new-password" maxlength="${maxPasswordLength}">
        </label>
      </fieldset>
      <p id="accountStatus" role="status"></p>
      <div class="account-dialog-actions">
        <button id="accountClose" class="account-trigger account-logout" type="button" autofocus>닫기</button>
        <button id="accountSave" class="account-trigger" type="submit">변경 저장</button>
      </div>
    </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector('#accountForm');
  const fields = form.querySelector('fieldset');
  const name = dialog.querySelector('#profileName');
  const email = form.querySelector('#profileEmail');
  const current = form.querySelector('#currentPassword');
  const password = form.querySelector('#newPassword');
  const confirmation = form.querySelector('#confirmNewPassword');
  const status = form.querySelector('#accountStatus');
  const close = form.querySelector('#accountClose');
  const save = form.querySelector('#accountSave');
  let profile;
  let revision = 0;
  let initialEmail = '';
  let pending = false;

  function feedback(text, error = false) {
    status.textContent = text;
    status.toggleAttribute('data-error', error);
  }

  function setEmail() {
    initialEmail = profile?.email ?? '';
    email.value = initialEmail;
  }

  function resetEditor() {
    form.reset();
    setEmail();
  }

  function setPending(active) {
    pending = active;
    for (const control of [fields, save, close]) control.disabled = active;
  }

  function update(next) {
    revision++;
    const identityChanged = profile?.username !== next?.username || profile?.role !== next?.role;
    profile = next;
    const signedIn = Boolean(next?.role);
    login.hidden = signedIn;
    trigger.hidden = !signedIn;
    logout.hidden = !signedIn;
    name.textContent = next?.username ?? '';
    if (identityChanged) resetEditor();
    else if (!dialog.open || email.value === initialEmail) setEmail();
    if (identityChanged && dialog.open) dialog.close();
    onSession?.(next);
  }

  async function refresh() {
    if (pending) return;
    const started = ++revision;
    try {
      const next = await accountRequest('/api/me', { cache:'no-store' });
      if (revision === started) update(next);
    } catch {
      if (revision === started && !profile) update(null);
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (pending || !profile?.role) return;
    const nextEmail = email.value.trim();
    const emailChanged = nextEmail !== initialEmail;
    const passwordChanged = Boolean(password.value || confirmation.value);
    if (!emailChanged && !passwordChanged) {
      feedback('수정할 이메일이나 새 비밀번호를 입력해 주세요.', true);
      email.focus();
      return;
    }
    if (!current.value) {
      feedback('현재 비밀번호를 입력해 주세요.', true);
      current.focus();
      return;
    }
    if (emailChanged && email.validity.typeMismatch) {
      feedback('이메일 주소를 확인해 주세요.', true);
      email.focus();
      return;
    }
    if (passwordChanged && !validNewPassword(password.value)) {
      feedback(passwordLengthMessage, true);
      password.focus();
      return;
    }
    if (passwordChanged && password.value !== confirmation.value) {
      feedback('새 비밀번호가 일치하지 않아요.', true);
      confirmation.focus();
      return;
    }

    const body = { currentPassword:current.value };
    if (emailChanged) body.email = nextEmail;
    if (passwordChanged) body.newPassword = password.value;
    const started = ++revision;
    current.value = '';
    setPending(true);
    feedback('변경 내용을 저장하는 중이에요.');
    let checkSession = false;
    try {
      const updated = await accountRequest('/api/me', {
        method:'POST',
        headers:{ 'Content-Type':'application/json', 'X-MF-Request':'1' },
        body:JSON.stringify(body)
      });
      if (revision === started) {
        update(updated);
        resetEditor();
        feedback('회원정보를 저장했어요.');
      }
    } catch (failure) {
      if (revision === started) {
        feedback(failure.message, true);
        checkSession = failure.status === 401;
      }
    } finally {
      setPending(false);
      if (checkSession) await refresh();
      if (dialog.open) (status.hasAttribute('data-error') ? current : close).focus();
    }
  });
  form.addEventListener('input', () => feedback(''));
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (pending) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) resetEditor();
  });

  trigger.addEventListener('click', async () => {
    trigger.disabled = true;
    try {
      await refresh();
      if (profile?.role) {
        if (!dialog.open) {
          resetEditor();
          feedback('');
          dialog.showModal();
        }
      } else {
        location.assign(login.href);
      }
    } finally {
      trigger.disabled = false;
    }
  });

  logout.addEventListener('click', () => {
    dialog.close();
    leave(async () => {
      logout.disabled = true;
      try {
        await accountRequest('/api/logout', { method:'POST', headers:{ 'X-MF-Request':'1' } });
        update(null);
        location.assign(portalHome);
      } catch {
        feedback('로그아웃하지 못했어요. 다시 시도해 주세요.', true);
        if (!dialog.open) dialog.showModal();
      } finally {
        logout.disabled = false;
      }
    });
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refresh();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) void refresh();
  });
  return { update, refresh };
}
