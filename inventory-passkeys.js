/* Shared PIN stays available even when the browser or passkey service is unavailable. */
(function (global) {
  'use strict';
  const localId = 'youzi-inventory-credential-v1';
  const skipKey = 'youzi-staff-skip-passkey-offer-v1';
  function skipOffer(value) {
    try {
      if (value === true) localStorage.setItem(skipKey, '1');
      if (value === false) localStorage.removeItem(skipKey);
      return localStorage.getItem(skipKey) === '1';
    } catch (_) { return false; }
  }
  function hint(value) {
    try {
      if (value === null) localStorage.removeItem(localId);
      else if (value) localStorage.setItem(localId, value);
      return localStorage.getItem(localId) || '';
    } catch (_) { return ''; }
  }

  global.createInventoryPasskeyUI = function ({call, enter, message, packing = false}) {
    const ids = packing ? {pinScreen:'packingLoginForm', pinButton:'packingLoginButton', pinInput:'packingPassword'} : {};
    const $ = id => document.getElementById(ids[id] || id);
    if (location.origin !== 'https://danny700808.github.io' || global.top !== global.self) return null;
    // This is a UI preference only. A narrow window or a touch screen is not a phone.
    const ua = global.navigator.userAgent;
    const ios = /\biPhone\b|\biPod\b/i.test(ua) && !/\biPad\b/i.test(ua);
    const android = /\bAndroid\b/i.test(ua) && /\bMobile\b/i.test(ua);
    if (!ios && !android) {
      const subtitle = document.querySelector('.mobile-entry-top span');
      if (subtitle) subtitle.textContent = '員工作業';
      return null;
    }
    // In-app views may expose WebAuthn but reject the actual system prompt.
    const line = /\b(?:Line|LIFF)\//i.test(ua);
    const inApp = line || /\b(?:FBAN|FBAV|Instagram|MicroMessenger|wv)\b/i.test(ua) ||
      (ios && !global.navigator.standalone && !/\b(?:Safari|CriOS|FxiOS|EdgiOS)\//i.test(ua));
    const api = global.SimpleWebAuthnBrowser;
    const screen = $('pinScreen');
    if (inApp || !global.isSecureContext || !api?.browserSupportsWebAuthn() ||
        typeof global.HTMLDialogElement?.prototype?.showModal !== 'function') {
      const note = document.createElement('p');
      note.id = 'pkIntro';
      const browser = ios ? 'Safari' : 'Chrome';
      note.textContent = line
        ? `請用密碼登入。要用通行密鑰，請點 LINE 的「⋯」，改用 ${browser} 開啟。`
        : `請用密碼登入。要用通行密鑰，請改用 ${browser} 開啟，並確認手機已啟用螢幕鎖定。`;
      screen.querySelector('h1').after(note);
      return null;
    }
    screen.querySelector('h1').insertAdjacentHTML('afterend', `
    <p class="muted" id="pkIntro" hidden style="margin:-8px 0 16px;font-size:14px">首次請用密碼登入，再設定通行密鑰。</p>
    <button type="button" hidden id="pkLogin">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="8" r="4"/><path d="M1 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 3 1"/><circle cx="19" cy="11" r="3.2"/><path d="M19 15v7m0-4h2m-2 3h1"/></svg>
      用通行密鑰登入
    </button>
    <div class="pk-divider" id="pkDivider" hidden>或用密碼登入</div>`);
    document.body.insertAdjacentHTML('beforeend', `
<dialog id="pkDialog" aria-labelledby="pkTitle" aria-describedby="pkExplain">
  <form id="pkForm">
    <small>柚子樂器 · 員工作業</small>
    <h2 id="pkTitle">要啟用通行密鑰嗎？</h2>
    <p id="pkExplain">下次用 Face&nbsp;ID、指紋或手機解鎖碼，就能登入盤點、商品登錄和包貨。請只在自己的手機上設定。</p>
    <label for="pkName">辨識名稱（供管理者查看）</label>
    <input class="field" type="text" id="pkName" placeholder="例如：小美的手機" maxlength="24" required autocomplete="off" autocapitalize="none" spellcheck="false">
    <p id="pkFeedback" role="alert"></p>
    <div class="actions">
      <button type="button" id="pkSkip" class="btn">稍後再說</button>
      <button type="submit" id="pkEnable" class="btn primary">啟用通行密鑰</button>
    </div>
  </form>
</dialog>`);
    const dialog = $('pkDialog');
    let enrollment, enrollUntil, loginBusy = false, saving = false;
    const login = $('pkLogin'), pin = $('pinButton');
    login.hidden = $('pkDivider').hidden = false;
    if (hint()) {
      $('pinScreen').classList.add('pk-enabled');
    } else {
      $('pkIntro').hidden = false;
      $('pkDivider').textContent = '已經設定過？';
      $('pinScreen').classList.add('pk-first');
      $('pinScreen').append($('pkDivider'), login);
    }

    function busy(on) {
      loginBusy = on;
      login.disabled = pin.disabled = on;
      $('pinInput').disabled = on;
    }
    function expireEnrollment() {
      enrollment = null;
      $('pkOpen').hidden = true;
      if (dialog.open) dialog.close();
      message('設定時間已過，仍可繼續操作。若要設定通行密鑰，請重新用密碼登入。');
    }
    function canEnroll() {
      if (!enrollment) return false;
      if (Date.now() < enrollUntil) return true;
      expireEnrollment();
      return false;
    }
    function openPrompt() {
      if (dialog.open || !canEnroll()) return;
      $('pkFeedback').textContent = '';
      dialog.showModal();
    }
    function dismiss() {
      if (saving) return;
      skipOffer(true);
      dialog.close();
      $('skuInput')?.focus();
    }
    $('pkSkip').onclick = dismiss;
    dialog.addEventListener('cancel', e => {
      e.preventDefault();
      dismiss();
    });
    $('pkOpen').onclick = openPrompt;
    $('pkForm').onsubmit = async e => {
      e.preventDefault();
      if (saving || !canEnroll()) return;
      const label = $('pkName').value.trim();
      if (!label || label.length > 24 || /[\p{Cc}\p{Cf}<>]/u.test(label)) {
        $('pkFeedback').textContent = '請填寫 1 至 24 字的辨識名稱。';
        $('pkName').focus();
        return;
      }
      const save = $('pkEnable');
      saving = save.disabled = $('pkSkip').disabled = $('pkName').disabled = true;
      save.textContent = '驗證中…';
      $('pkFeedback').textContent = '';
      try {
        // Options arrived with the PIN login, so iOS receives a direct user gesture.
        const user = {...enrollment.user, name: '柚子樂器 · ' + label, displayName: '柚子樂器 · ' + label};
        const response = await api.startRegistration({optionsJSON: {...enrollment, user}});
        const result = await call({action: 'passkeyRegister', response, label});
        if (!result.keyCode) throw Error('未完成設定，請稍後再試。');
        hint(response.id);
        skipOffer(false);
        enrollment = null;
        $('pkOpen').hidden = true;
        $('pkName').value = '';
        dialog.close();
        message('已啟用通行密鑰，下次點「用通行密鑰登入」即可。', 'success');
        $('skuInput')?.focus();
      } catch (err) {
        if (/辨識名稱/.test(err.message)) {
          $('pkFeedback').textContent = err.message;
          return;
        }
        // A failed optional setup must never block the already authenticated workspace.
        skipOffer(true);
        if (Date.now() >= enrollUntil || /驗證已逾時/.test(err.message)) {
          expireEnrollment();
          return;
        }
        dialog.close();
        message(err.name === 'InvalidStateError'
          ? '這支手機可能已設定過通行密鑰。已用密碼登入，可繼續操作。'
          : '已用密碼登入，可繼續操作。通行密鑰尚未設定完成，稍後可再點「設定通行密鑰」。');
      } finally {
        saving = save.disabled = $('pkSkip').disabled = $('pkName').disabled = false;
        save.textContent = '啟用通行密鑰';
      }
    };
    login.onclick = async () => {
      if (loginBusy) return;
      busy(true);
      message('正在準備手機驗證…');
      try {
        const {options, ticket} = await call({action: 'passkeyBegin'});
        if (!options || !ticket) throw Error('請先使用密碼登入。');
        const id = hint();
        if (/^[A-Za-z0-9_-]{1,1400}$/.test(id)) options.allowCredentials = [{id, type: 'public-key'}];
        const response = await api.startAuthentication({optionsJSON: options});
        const result = await call({action: 'passkeyFinish', ticket, response});
        if (!result.token) throw Error('請使用密碼登入。');
        hint(response.id);
        await enter(result);
      } catch (err) {
        if (/這把通行密鑰無法使用/.test(err.message)) hint(null);
        const cancel = ['NotAllowedError', 'AbortError'].includes(err.name);
        message(cancel ? '未完成手機驗證。可再試一次，或使用密碼登入。'
          : /包貨入口|盤點入口|過於頻繁|這把通行密鑰|逾時/.test(err.message) ? err.message
          : '暫時無法使用通行密鑰。請用密碼登入，或改用 Safari、Chrome 開啟。', 'error');
      } finally { busy(false); }
    };
    return {
      busy, isBusy: () => loginBusy,
      offer(result) {
        enrollment = result.enrollment || null;
        enrollUntil = Date.now() + 5 * 60 * 1000; // Matches the server's enrollment window.
        $('pkName').value = '';
        $('pkOpen').hidden = !enrollment;
        if (enrollment && !hint() && !skipOffer()) { openPrompt(); return true; }
        if (result.enrollmentUnavailable) message('這次無法設定通行密鑰，仍可正常使用。');
        return false;
      }
    };
  };
})(window);
