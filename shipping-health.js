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
  let health = {}, hostOnline, active = false;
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
    if (hostOnline === false) state = 'offline';
    else if (!Number.isFinite(age) || age < -30_000) state = 'unknown';
    else if (age >= maxAge) state = 'stale';
    display(id, state, success);
  }

  // Reuse the live diagnostic rows and their repair links in the desktop menu.
  // A collapsed menu must keep receiving updates, including asynchronous probes.
  function desktopHealth() {
    const logout = byId('packingLogout');
    const layout = window.YouziDeskLayout;
    if (!layout || !logout) return;
    const header = app.querySelector('header');
    const menu = document.createElement('div');
    menu.className = 'desk-health-menu';
    const button = document.createElement('button');
    button.id = 'deskHealthToggle';
    button.type = 'button';
    button.setAttribute('aria-controls', strip.id);
    const hostRow = document.createElement('span');
    hostRow.textContent = '出貨主機 ';
    const hostStatus = document.createElement('b');
    hostStatus.id = 'healthHost';
    hostRow.append(hostStatus);
    menu.append(button);

    function expand(open) {
      button.setAttribute('aria-expanded', String(open));
      strip.hidden = !open;
    }
    button.addEventListener('click', () => expand(strip.hidden));
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !strip.hidden) {
        expand(false);
        button.focus();
      }
    });
    function dismiss(event) {
      if (menu.isConnected && !strip.hidden && !menu.contains(event.target)) expand(false);
    }
    document.addEventListener('click', dismiss);
    document.addEventListener('focusin', dismiss);

    function sync() {
      if (!layout.compact() || !active) {
        if (menu.isConnected) {
          hostRow.remove();
          header.after(strip);
          menu.remove();
        }
        strip.hidden = !active;
        return;
      }
      if (!menu.isConnected) {
        expand(false);
        strip.prepend(hostRow);
        menu.append(strip);
        logout.before(menu);
      }
      display('healthHost', hostOnline === true ? 'ready' : hostOnline === false ? 'offline' : 'unknown', '已連線');
      const checks = strip.querySelectorAll('b');
      const ready = Array.from(checks).every(el => el.parentElement.hidden || el.dataset.state === 'ready');
      button.dataset.state = ready ? 'ready' : 'warning';
      button.title = ready ? '連線狀態正常，查看明細' : '連線狀態需確認，查看明細';
      button.setAttribute('aria-label', button.title);
    }
    layout.onChange(sync);
    window.addEventListener('youzi-shopee-helper-ready', sync);
    return sync;
  }
  const syncHealth = desktopHealth() || (() => { strip.hidden = !active; });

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
    syncHealth();
  }

  function reset() {
    session++;
    active = probing = false;
    hostOnline = undefined;
    syncHealth();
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
    syncHealth();
    if (!probing && (!localAt || elapsed < 0 || elapsed >= localPeriod)) probeLocal(session);
  }

  window.YouziHealth = {
    update(data) {
      if (!authorized()) return reset();
      active = true;
      if (typeof data?.agentOnline === 'boolean') hostOnline = data.agentOnline;
      health = data?.deskHealth || {};
      tick();
    }
  };
  byId('packingLogout')?.addEventListener('click', reset);
  document.addEventListener('visibilitychange', tick);
  setInterval(tick, 5000);
})();
