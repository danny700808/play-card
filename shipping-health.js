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
    // The embedded desk hides its own heading. Put the control beside the actual
    // portal title, keeping the original live rows in this document for probes.
    const frame = window.frameElement;
    const title = frame?.id === 'opsShippingFrame' && frame.ownerDocument.getElementById('opsPageTitle') ||
      header.querySelector('.page-title h1');
    const outer = title.ownerDocument !== document;
    const panel = outer ? strip.cloneNode(false) : strip;
    if (outer && !title.ownerDocument.querySelector('link[data-shipping-health]')) {
      const css = document.querySelector('link[data-shipping-health]').cloneNode();
      css.href = new URL(css.getAttribute('href'),document.baseURI).href;
      title.ownerDocument.head.append(css);
    }
    const menu = document.createElement('div');
    menu.className = 'desk-health-menu';
    const button = document.createElement('button');
    button.id = 'deskHealthToggle';
    button.type = 'button';
    button.textContent = '出貨狀態';
    button.setAttribute('aria-controls', strip.id);
    const hostRow = document.createElement('span');
    hostRow.textContent = '出貨主機 ';
    const hostStatus = document.createElement('b');
    hostStatus.id = 'healthHost';
    hostRow.append(hostStatus);
    menu.append(button);

    function expand(open) {
      button.setAttribute('aria-expanded', String(open));
      panel.hidden = !open;
    }
    button.addEventListener('click', () => expand(panel.hidden));
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !panel.hidden) {
        expand(false);
        button.focus();
      }
    });
    function dismiss(event) {
      if (menu.isConnected && !panel.hidden && !menu.contains(event.target)) expand(false);
    }
    document.addEventListener('click', dismiss);
    document.addEventListener('focusin', dismiss);
    if (outer) {
      const parent = title.ownerDocument;
      parent.addEventListener('click',dismiss);
      parent.addEventListener('focusin',dismiss);
      const cleanup = () => {
        menu.remove();
        parent.removeEventListener('click',dismiss);
        parent.removeEventListener('focusin',dismiss);
        observer.disconnect();
      };
      const observer = new MutationObserver(()=>{if(!frame.isConnected)cleanup()});
      observer.observe(frame.closest('#opsContent') || frame.parentNode,{childList:true});
      window.addEventListener('pagehide',cleanup,{once:true});
    }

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
        if (outer) strip.hidden = true;
        menu.append(panel);
        title.after(menu);
      }
      display('healthHost', hostOnline === true ? 'ready' : hostOnline === false ? 'offline' : 'unknown', '已連線');
      const checks = strip.querySelectorAll('b');
      const ready = Array.from(checks).every(el => el.parentElement.hidden || el.dataset.state === 'ready');
      button.dataset.state = ready ? 'ready' : 'warning';
      button.title = ready ? '出貨狀態正常，查看連線明細' : '出貨狀態需確認，查看連線明細';
      button.setAttribute('aria-label', button.title);
      if (outer && !panel.isEqualNode(strip)) {
        // Preserve focus on links when a periodic check has not changed any row.
        const rows = Array.from(strip.children);
        rows.forEach((row,index) => {
          const old = panel.children[index];
          if (!old) panel.append(row.cloneNode(true));
          else if (!old.isEqualNode(row)) old.replaceWith(row.cloneNode(true));
        });
      }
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
