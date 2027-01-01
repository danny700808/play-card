/* Informational only. Checkout still checks its own transaction and POS lease. */
(function (global) {
  'use strict';
  const result = (tone, label, note) => ({tone, label, note});
  const wait = note => result('wait', '確認中', note);
  const warn = (label, note) => result('warn', label, note);
  const bad = (label, note) => result('bad', label, note);
  const ms = value => Number(value?.toMillis?.() ?? value) || 0;

  function status(kind, source, now, online) {
    if (!online) return warn('無網路', '這台裝置已離線，連上網路後會自動更新。');
    if (source.error) return warn('讀取失敗', '無法取得雲端狀態，請確認網路或重新登入。');
    if (source.cache) return warn('待連線', '正在重新連線，暫時不採用快取資料。');
    if (!source.loaded) return wait('正在取得最新狀態。');
    const d = source.data;
    if (!d) return warn('未回報', '目前沒有狀態紀錄。請確認門市電腦已登入 Windows。');
    if (kind === 'pos') {
      if (d.environment !== 'production') return warn('未就緒', '尚未收到正式開票主機的訊號。');
      if (!ms(d.availableUntil) || ms(d.availableUntil) <= now)
        return bad('已逾時', '主機超過兩分鐘未回報。請檢查門市電腦、網路和開票程式。');
      if (ms(d.availableUntil) > now + 150000)
        return warn('校時', '時間不一致，請核對這台裝置和門市主機的時鐘。');
      if (d.enabled !== true) return bad('暫停', '主機已連線，但暫停開票。請核對當期字軌和剩餘號碼。');
      return result('ok', '已連線', '正式開票主機持續回報，已啟用現場銷售開票。');
    }
    const sent = ms(d.checkedAt), received = ms(d.receivedAt);
    if (!sent || !received || d.version !== 1)
      return warn('未確認', '尚未取得完整的排程檢查結果。');
    if (Math.abs(sent - received) > 60000 || received > now + 30000 || d.state === 'clock')
      return warn('校時', '請核對門市電腦和這台裝置的日期與時間。');
    if (now - Math.min(sent, received) >= 120000)
      return warn('未回報', '狀態檢查超過兩分鐘未更新，請檢查門市電腦和網路。');
    if (d.state === 'stopped') return bad('已停止', '未偵測到傳輸排程。請檢查 Turnkey 是否已啟動。');
    if (d.state === 'environment') return bad('環境異常', '請檢查 Turnkey 是否使用正式環境。');
    if (d.state === 'error') return bad('有異常', '近期傳輸有錯誤。請先查 Turnkey 交易日誌，勿重開發票。');
    if (d.state === 'waiting') return wait('正在等候首次上傳及下載紀錄。');
    if (d.state === 'stale') return warn('待檢查', '排程已啟動，但最近八分鐘內未確認完整的上傳與下載。');
    if (d.state !== 'running' || !ms(d.uploadAt) || !ms(d.downloadAt))
      return warn('未確認', '無法讀取排程狀態，請查看門市主機。');
    if (now - Math.min(ms(d.uploadAt), ms(d.downloadAt)) > 480000)
      return warn('已逾時', '最近八分鐘內未確認完整的上傳與下載，請檢查排程。');
    return result('ok', '排程正常', '正式排程運作中，最近一輪上傳、下載作業均有完成紀錄。');
  }

  if (typeof module === 'object' && module.exports) { module.exports = {status}; return; }
  let started = false;
  function start(uid) {
    const bar = document.querySelector('.ops-topbar');
    if (started || !bar || !uid || global.firebase.auth().currentUser?.uid !== uid) return;
    started = true;
    let unmount = null;
    function syncView() {
      const view = global.location.hash.slice(1).split('?')[0];
      if (view === 'sales' || view === 'other-invoices') {
        if (!unmount) unmount = mount(bar);
      } else if (unmount) {
        unmount();
        unmount = null;
      }
    }
    global.addEventListener('hashchange', syncView);
    global.addEventListener('pageshow', syncView);
    const detach = global.firebase.auth().onAuthStateChanged(user => {
      if (user?.uid === uid) return;
      global.removeEventListener('hashchange', syncView);
      global.removeEventListener('pageshow', syncView);
      unmount?.();
      unmount = null;
      started = false;
      detach();
    });
    syncView();
  }

  function mount(bar) {
    const box = document.createElement('details');
    box.id = 'opsInvoiceHealth';
    box.innerHTML = `<summary aria-label="查看 Turnkey 和門市開票連線詳情">
      <span class="ih-chip" data-id="tk" data-tone="wait"><i></i>Turnkey <b>確認中</b></span>
      <span class="ih-chip" data-id="pos" data-tone="wait"><i></i>門市開票 <b>確認中</b></span>
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 6 5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
    </summary>
    <div class="ih-panel">
      <header><strong>電子發票連線狀態</strong><button type="button" aria-label="關閉連線詳情">×</button></header>
      <section data-item="tk"><h3>Turnkey 傳輸排程 <b></b></h3><p></p>
        <dl><dt>最近上傳作業</dt><dd data-at="up"></dd><dt>最近下載作業</dt><dd data-at="down"></dd><dt>主機檢查時間</dt><dd data-at="check"></dd></dl></section>
      <section data-item="pos"><h3>門市電子發票 <b></b></h3><p></p>
        <dl><dt>主機訊號有效至</dt><dd data-at="lease"></dd></dl></section>
      <footer>時間採台灣時間。個別發票是否成功，請以該筆交易的財政部回執為準。</footer>
    </div>`;
    bar.appendChild(box);
    const q = selector => box.querySelector(selector);
    const summary = q('summary');
    const sources = {tk:{}, pos:{}};
    const format = new Intl.DateTimeFormat('zh-TW', {timeZone:'Asia/Taipei', month:'2-digit', day:'2-digit',
      hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
    function stamp(id, value) {
      const when = ms(value);
      q('[data-at="' + id + '"]').textContent = when > 0 && when < 8640000000000000 ? format.format(when) : '尚無紀錄';
    }
    function paint() {
      const now = Date.now(), labels = [];
      for (const kind of ['tk','pos']) {
        const s = status(kind, sources[kind], now, navigator.onLine !== false);
        const chip = q('[data-id="' + kind + '"]'), item = q('[data-item="' + kind + '"]');
        chip.dataset.tone = item.dataset.tone = s.tone;
        chip.querySelector('b').textContent = item.querySelector('b').textContent = s.label;
        item.querySelector('p').textContent = s.note;
        labels.push((kind === 'tk' ? 'Turnkey ' : '門市開票 ') + s.label);
      }
      summary.setAttribute('aria-label', labels.join('，') + '。查看連線詳情');
      const d = sources.tk.data;
      stamp('up',d?.uploadAt); stamp('down',d?.downloadAt);
      stamp('check',d?.checkedAt); stamp('lease',sources.pos.data?.availableUntil);
    }
    const db = global.firebase.firestore();
    const unsubs = [];
    let ended = false;
    function watch(kind, name) {
      const ref = db.collection('opsSettings').doc(name);
      const error = () => { sources[kind] = {error:true}; paint(); };
      try {
        unsubs.push(ref.onSnapshot({includeMetadataChanges:true}, snap => {
          if (ended) return;
          sources[kind] = {loaded:true, cache:snap.metadata.fromCache || snap.metadata.hasPendingWrites,
            data:snap.exists ? snap.data() : null};
          paint();
        }, error));
      } catch (_) { error(); }
    }
    const close = () => { box.open = false; summary.focus(); };
    const outside = e => { if (box.open && !box.contains(e.target)) box.open = false; };
    const esc = e => { if (e.key === 'Escape' && box.open) close(); };
    q('button').addEventListener('click', close);
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',esc);
    document.addEventListener('visibilitychange',paint);
    const events = ['offline','online','pageshow','focus'];
    events.forEach(event=>global.addEventListener(event,paint));
    const timer = global.setInterval(paint,5000);
    paint();
    watch('tk','posTurnkeyHealth');
    watch('pos','posInvoiceTransport');
    return () => {
      ended = true;
      box.open = false;
      unsubs.forEach(stop => stop());
      global.clearInterval(timer);
      events.forEach(event=>global.removeEventListener(event,paint));
      document.removeEventListener('visibilitychange',paint);
      document.removeEventListener('pointerdown',outside);
      document.removeEventListener('keydown',esc);
      box.remove();
    };
  }
  global.YouziInvoiceStatus = {start};
})(typeof window === 'undefined' ? globalThis : window);
