/* Phone view of the remote desk. No shipping, invoice or print commands. */
(function (global) {
  'use strict';
  if (!global.matchMedia || global.self !== global.top) return;
  const $ = id => document.getElementById(id);
  const media = matchMedia('(max-width: 780px) and (any-pointer: coarse), (pointer: coarse) and (max-width: 1024px) and (max-height: 600px)');
  const root = document.documentElement, dialog = $('pickSheet'), orders = $('orders');
  const current = new Map();
  let helpers, previousMarkup = '';
  function active() { return root.classList.contains('phone-picking'); }
  function reset() {
    if (dialog.open) dialog.close();
    $('pickContents').replaceChildren();
    previousMarkup = '';
    current.clear();
  }
  function setMode() {
    if (!media.matches) reset();
    root.classList.toggle('phone-picking', media.matches);
    document.querySelector('#packingApp .page-title h1').textContent = media.matches ? '手機揀貨' : '包貨窗口';
    $('refresh').textContent = media.matches ? '更新清單' : '更新讀取最新訂單';
    if (media.matches) $('detail').replaceChildren();
  }
  setMode();
  $('packingLogout').addEventListener('click', reset);
  dialog.addEventListener('close', () => {
    root.classList.remove('pick-open');
    $('pickContents').replaceChildren();
  });
  $('pickClose').onclick = () => dialog.close();
  function photo(item, zoom) {
    const {escapeHtml:e} = helpers;
    const url = typeof item.image === 'string' && item.image.startsWith('https:') ? e(item.image) : '';
    if (!url) return '<span class="pick-photo missing">尚無圖片</span>';
    const label = item.imageSource === '參考圖' || item.imageSource === '商品主圖' ? item.imageSource : '';
    const title = item.imageSource === '參考圖' ? [item.name, item.variant || item.imageVariant, label].filter(Boolean).join(' · ') : item.variant || item.name;
    const img = `<img src="${url}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="${e(title)}">${label ? '<small>'+label+'</small>' : ''}`;
    return zoom ? `<button type="button" class="pick-photo" data-zoom="${url}" aria-label="放大${e(item.name)}">${img}</button>`
      : `<span class="pick-photo">${img}</span>`;
  }
  function itemCard(item, zoom) {
    const {escapeHtml:e} = helpers;
    if (!item) return '<span class="pick-missing">沒有可揀商品</span>';
    return `<span class="pick-visual">${photo(item,zoom)}<b class="pick-qty">${Number(item.quantity)} 件</b></span>
      <b class="pick-sku">${e(ShippingModel.formatSku(item.sku) || '未提供貨號')}</b>
      <span class="pick-variant">${e(item.variant || (item.imageSource === '參考圖' && item.imageVariant) || '未提供規格')}</span>
      <span class="pick-name">${e(item.name)}</span>
      ${item.heldQuantity ? '<strong class="pick-warning">有取消申請，請先核對</strong>' : ''}`;
  }
  function card(row) {
    const {escapeHtml:e, packingItems, badge, deadlineHtml} = helpers;
    const items = packingItems(row);
    const qty = items.reduce((sum,i) => sum + Number(i.quantity), 0);
    current.set(row.key, {row, items, qty});
    const first = items[0];
    const multiple = items.length > 1;
    const check = row.stale ? '資料待更新' : items.slice(1).some(i=>i.heldQuantity) ? '有取消申請，請先核對' : '';
    return `<button type="button" class="pick-card" data-pick="${e(row.key)}" aria-haspopup="dialog">
      <span class="pick-head">${badge(row)}<span>${e(ShippingModel.status(row))}</span></span>
      <span class="pick-number">${e(row.orderNo)}</span>
      ${itemCard(first,false)}
      ${check ? `<strong class="pick-warning">${e(check)}</strong>` : ''}
      <span class="pick-spacer"></span>
      <span class="pick-method">${e(ShippingModel.deliveryMethod(row))}</span>
      ${deadlineHtml(row)}
      <span class="pick-more${multiple?' many':''}">${multiple ? `展開 ${items.length} 項・共 ${qty} 件` : '查看明細'}<b aria-hidden="true">›</b></span>
    </button>`;
  }
  function render(groups, utils) {
    helpers = utils;
    current.clear();
    const unknown = document.querySelector('#channels [data-channel="來源待確認"]');
    if (unknown) { unknown.textContent = '待確認'; unknown.setAttribute('aria-label','來源待確認'); }
    const expired = document.querySelector('#workTabs [data-work="expired"]');
    if (expired?.firstChild?.nodeType === 3) expired.firstChild.textContent = '逾期未處理 ';
    const freight = document.querySelector('#logisticsTabs [data-logistics="hct"]');
    if (freight) freight.title = '新竹物流／貨運';
    const html = groups.filter(group => group.rows.length).map(group =>
      `<section class="pick-group"><div class="group-heading"><strong>${utils.escapeHtml(group.label)}</strong><span>${group.rows.length} 筆</span></div>
        <div class="pick-grid">${group.rows.map(card).join('')}</div></section>`).join('');
    const next = html || '<div class="empty">沒有符合條件的訂單</div>';
    // Keep focus and already-loaded thumbnails during polling.
    if (previousMarkup !== next) {
      orders.innerHTML = next;
      previousMarkup = next;
    }
  }
  orders.addEventListener('click', event => {
    if (!active()) return;
    const selection = event.target.closest('[data-pick]');
    const entry = selection && current.get(selection.dataset.pick);
    if (!entry) return;
    const {row, items, qty} = entry;
    const {escapeHtml:e, badge, paidAmountHtml, deadlineHtml, websiteStatusHtml, localDay} = helpers;
    const note = String(row.note || '').split('\n').filter(line=>!/^買家帳號[：:]/.test(line.trim())).join('\n').trim();
    $('pickTitle').textContent = row.orderNo;
    $('pickContents').innerHTML = `<div class="pick-summary">${badge(row)}${e(ShippingModel.status(row))} ${websiteStatusHtml(row)}
        <strong>${items.length} 項・共 ${qty} 件</strong></div>
      <div class="pick-summary">${paidAmountHtml(row)} ${e(localDay(row.date))}</div>
      ${deadlineHtml(row)}
      ${row.stale ? '<p class="pick-warning">訂單資料待更新，請先核對。</p>' : ''}
      ${note ? `<p class="pick-note">${e(note)}</p>` : ''}
      <div class="pick-grid">${items.map(item=>`<article class="pick-card">${itemCard(item,true)}</article>`).join('') || '<p>沒有可揀商品</p>'}</div>`;
    dialog.showModal();
    dialog.scrollTop = 0;
    root.classList.add('pick-open');
  });
  dialog.addEventListener('click', event => {
    const button = event.target.closest('[data-zoom]');
    if (!button) return;
    $('largeImage').src = button.dataset.zoom;
    $('largeImage').alt = $('imageTitle').textContent = button.querySelector('img').alt;
    $('imageDialog').showModal();
  });
  function fallback(event) {
    const image = event.target;
    if (image.tagName !== 'IMG' || !image.closest('.pick-photo')) return;
    const box = image.closest('.pick-photo');
    box.classList.add('missing');
    box.textContent = '圖片未載入';
    if (box.tagName === 'BUTTON') box.disabled = true;
  }
  orders.addEventListener('error', fallback, true);
  dialog.addEventListener('error', fallback, true);
  global.YouziMobilePicking = {
    active, render,
    onChange(fn) {
      const changed = () => {
        previousMarkup = '';
        setMode();
        if (global.ShippingTransport.loggedIn()) fn();
      };
      if (media.addEventListener) media.addEventListener('change',changed);
      else media.addListener(changed);
    }
  };
})(window);
