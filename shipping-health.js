'use strict';
(() => {
  const byId = id => document.getElementById(id);
  const strip = byId('deskHealth');
  const app = byId('packingApp');
  if (!strip || !app) return;

  const maxAge = 8 * 60_000;
  const localPeriod = 45_000;
  const messages = {
    login: '主機需登入', verification: '主機需驗證', blocked: '存取受限',
    offline: '未連線', error: '失敗', checking: '檢查中', stale: '待更新', unknown: '待確認'
  };
  let health = {}, hostOffline = false, active = false;
  let probing = false, localAt = 0, localState = 'unknown', session = 0;

  function authorized() {
    return !app.hidden && window.ShippingTransport?.loggedIn() === true;
  }

  function display(id, state, success) {
    const item = byId(id);
    const label = state === 'ready' ? success : messages[state] || messages.unknown;
    if (item.textContent !== label) {
      item.textContent = label;
      item.dataset.state = state === 'ready' ? 'ready' :
        ['login','verification','blocked','offline','error'].includes(state) ? 'warning' : 'pending';
    }
  }

  function host(id, state, timestamp, success) {
    const age = Date.now() - Date.parse(timestamp);
    if (hostOffline) state = 'offline';
    else if (!Number.isFinite(age) || age < -30_000) state = 'unknown';
    else if (age >= maxAge) state = 'stale';
    display(id, state, success);
  }

  // This endpoint only reports the local helper. It cannot confirm physical output.
  async function probeLocal(generation) {
    probing = true;
    let result = 'offline';
    try {
      const response = await fetch('http://127.0.0.1:18182/health', {
        method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error',
        referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(3500)
      });
      if (response.ok && (await response.json()).service === 'youzi-shipping-print') result = 'ready';
    } catch { /* A browser may also block access to the local network. */ }
    if (session !== generation) return;
    probing = false;
    if (!authorized()) return reset();
    localAt = Date.now();
    localState = result;
    display('healthLocal', result, '已連線');
  }

  function reset() {
    session++;
    strip.hidden = true;
    active = probing = hostOffline = false;
    health = {};
    localAt = 0;
    localState = 'unknown';
  }

  function tick() {
    if (!active) return;
    if (window.YouziMobilePicking?.active()) return reset();
    if (!authorized()) return reset();
    if (document.hidden) return;
    host('healthSeller', health.seller, health.sellerAt, '已登入');
    host('healthEasy', health.easy, health.easyAt, '已登入');
    host('healthMomo', health.momo, health.checkedAt, '正常');
    host('healthCoupang', health.coupang, health.checkedAt, '正常');
    host('healthPrinter', health.printer, health.printerAt, '正常');
    const elapsed = Date.now() - localAt;
    if (!localAt || elapsed < 0 || elapsed >= localPeriod * 2) localState = 'checking';
    display('healthLocal', localState, '已連線');
    strip.hidden = false;
    if (!probing && (!localAt || elapsed < 0 || elapsed >= localPeriod)) probeLocal(session);
  }

  window.YouziHealth = {
    update(data) {
      if (!authorized()) return reset();
      active = true;
      if (typeof data?.agentOnline === 'boolean') hostOffline = !data.agentOnline;
      health = data?.deskHealth || {};
      tick();
    }
  };
  byId('packingLogout')?.addEventListener('click', reset);
  document.addEventListener('visibilitychange', tick);
  setInterval(tick, 5000);
})();
