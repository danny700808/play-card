/* Shared PIN stays available even when the browser or passkey service is unavailable. */
(function (global) {
  'use strict';
  const localId = 'youzi-inventory-credential-v1';
  const $ = id => document.getElementById(id);
  function hint(value) {
    try {
      if (value === null) localStorage.removeItem(localId);
      else if (value) localStorage.setItem(localId, value);
      return localStorage.getItem(localId) || '';
    } catch (_) { return ''; }
  }

  global.createInventoryPasskeyUI = function ({call, enter, message}) {
    const api = global.SimpleWebAuthnBrowser;
    const dialog = $('pkDialog');
    if (location.origin !== 'https://danny700808.github.io' || !global.isSecureContext || !api?.browserSupportsWebAuthn() ||
        typeof dialog?.showModal !== 'function' || global.top !== global.self) return null;
    let enrollment, loginBusy = false, saving = false;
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
    function openPrompt() {
      if (!enrollment || dialog.open) return;
      $('pkFeedback').textContent = '';
      dialog.showModal();
    }
    function dismiss() {
      if (saving) return;
      dialog.close();
      $('skuInput').focus();
    }
    $('pkSkip').onclick = dismiss;
    dialog.addEventListener('cancel', e => {
      if (saving) e.preventDefault();
    });
    $('pkOpen').onclick = openPrompt;
    $('pkForm').onsubmit = async e => {
      e.preventDefault();
      if (saving || !enrollment) return;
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
        const user = {...enrollment.user, name: '柚子盤點 · ' + label, displayName: '柚子盤點 · ' + label};
        const response = await api.startRegistration({optionsJSON: {...enrollment, user}});
        const result = await call({action: 'passkeyRegister', response, label});
        if (!result.keyCode) throw Error('未完成設定，請稍後再試。');
        hint(response.id);
        enrollment = null;
        $('pkOpen').hidden = true;
        $('pkName').value = '';
        dialog.close();
        message('已啟用通行密鑰，下次點「用通行密鑰登入」即可。', 'success');
        $('skuInput').focus();
      } catch (err) {
        $('pkFeedback').textContent = err.name === 'NotAllowedError' || err.name === 'AbortError'
          ? '已取消或驗證逾時。可再試一次，或點「稍後再說」繼續盤點。'
          : err.name === 'InvalidStateError' ? '這支手機可能已設定，請先繼續盤點，下次試用通行密鑰登入。'
          : /逾時|辨識名稱/.test(err.message) ? err.message
          : '未完成設定。可點「稍後再說」繼續盤點，或改用 Safari、Chrome 開啟。';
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
        if (!options || !ticket) throw Error('請先使用盤點密碼登入。');
        const id = hint();
        if (/^[A-Za-z0-9_-]{1,1400}$/.test(id)) options.allowCredentials = [{id, type: 'public-key'}];
        const response = await api.startAuthentication({optionsJSON: options});
        const result = await call({action: 'passkeyFinish', ticket, response});
        if (!result.token) throw Error('請使用盤點密碼登入。');
        hint(response.id);
        await enter(result);
      } catch (err) {
        if (/這把通行密鑰無法使用/.test(err.message)) hint(null);
        const cancel = ['NotAllowedError', 'AbortError'].includes(err.name);
        message(cancel ? '未完成手機驗證。可再試一次，或使用下方的盤點密碼。'
          : /盤點入口|過於頻繁|這把通行密鑰|逾時/.test(err.message) ? err.message
          : '暫時無法使用通行密鑰。請用盤點密碼登入，或改用 Safari、Chrome 開啟。', 'error');
      } finally { busy(false); }
    };
    return {
      busy, isBusy: () => loginBusy,
      offer(result) {
        enrollment = result.enrollment || null;
        $('pkOpen').hidden = !enrollment;
        if (enrollment && !hint()) { openPrompt(); return true; }
        if (result.enrollmentUnavailable) message('這次無法設定通行密鑰，仍可正常盤點。');
        return false;
      }
    };
  };
})(window);
