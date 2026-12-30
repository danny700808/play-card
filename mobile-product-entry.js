/* Shared by stock count and product media. Login never waits for the catalog. */
'use strict';
window.setupMobileProductEntry = function ({mode, operator, message, setProducts}) {
  const $ = id => document.getElementById(id);
  let countToken = '', passkeys = null, loading = null, loaded = false;

  async function countCall(name, data) {
    const config = window.APP_CONFIG;
    if (!config?.FIREBASE_CONFIG?.projectId) throw Error('連線設定未載入，請重新整理頁面。');
    const base = 'https://' + (config.FUNCTION_REGION || 'asia-east1') + '-' +
      config.FIREBASE_CONFIG.projectId + '.cloudfunctions.net/';
    const controller = new AbortController();
    const delay = name === 'inventoryCountProductsHttp' ? 110000 : 45000;
    const timer = setTimeout(() => controller.abort(), delay);
    try {
      const response = await fetch(base + name, {
        method: 'POST', headers: {'Content-Type':'application/json'}, cache: 'no-store',
        body: JSON.stringify({...data, token: countToken}), signal: controller.signal
      });
      const result = await response.json();
      if (!response.ok || result.ok === false) throw Error(result.message || '服務暫時無法使用。');
      return result;
    } catch (err) {
      if (/abort|failed to fetch|networkerror|load failed|network request|timeout/i.test(err.name + ' ' + err.message)) {
        const read = [mode, 'mobile-uploads'].includes(data.action);
        if (read) throw Error('商品資料讀取中斷，請確認網路連線。');
        if (name === 'inventoryCountLoginHttp') throw Error('連線中斷，請確認網路後再試。');
        throw Error('連線中斷，請先核對儲存結果，避免重複送出。');
      }
      throw err;
    } finally { clearTimeout(timer); }
  }
  const login = data => countCall('inventoryCountLoginHttp', data);
  function enter(result) {
    if (!result?.token) throw Error('登入未完成，請重新登入。');
    countToken = result.token;
    $('pinInput').value = '';
    try {
      sessionStorage.setItem('inventoryCountSession', countToken);
      sessionStorage.setItem('inventoryCountOperator', operator);
    } catch (_) {}
    message('');
    $('pinScreen').classList.add('hidden');
    $('countScreen').classList.remove('hidden');
    passkeys?.offer(result);
    $('skuInput').focus();
  }
  try {
    passkeys = window.createInventoryPasskeyUI?.({call: login, enter, message});
  } catch (_) { /* Password login remains available. */ }
  async function verifyPin() {
    if ($('pinButton').disabled || passkeys?.isBusy()) return;
    const pin = $('pinInput').value.trim();
    if (!pin) return message('請輸入密碼。', 'error');
    $('pinButton').disabled = true;
    passkeys?.busy(true);
    try {
      enter(await login(passkeys ? {action:'passkeyPin', pin, manualEnrollment:true} : {pin}));
    } catch (err) { message(err.message, 'error'); }
    finally { passkeys?.busy(false); $('pinButton').disabled = false; }
  }
  $('pinButton').onclick = verifyPin;
  $('pinInput').addEventListener('keydown', e => { if (e.key === 'Enter') verifyPin(); });

  // One in-flight read for all search events, including a barcode decoded mid-search.
  function loadCountProducts(refresh = false) {
    if (loading) return loading;
    if (loaded && !refresh) return Promise.resolve();
    loaded = false;
    $('retryProducts').hidden = true;
    $('productLoading').hidden = false;
    $('productStatus').textContent = '正在讀取商品…';
    loading = countCall('inventoryCountProductsHttp', {action:mode}).then(result => {
      if (!Array.isArray(result.products)) throw Error('未收到完整的商品資料。');
      setProducts(result.products);
      loaded = true;
      $('productLoading').hidden = true;
    }).catch(err => {
      const expired = /失效|重新輸入|停用/.test(err.message);
      $('productStatus').textContent = err.message;
      const retry = $('retryProducts');
      retry.textContent = expired ? '重新登入' : '重新載入商品';
      retry.hidden = false;
      retry.onclick = () => {
        if (expired) return location.reload();
        // Retry only the read and re-run the current search, never a save or upload.
        loadCountProducts().then(() => {
          if ($('skuInput').value.trim()) $('searchButton').click();
        }).catch(() => {});
      };
      throw err;
    }).finally(() => { loading = null; });
    return loading;
  }
  return {countCall, loadCountProducts};
};
