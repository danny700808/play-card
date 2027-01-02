'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'operations-phase1.js'), 'utf8');
function definition(name) {
  const start = source.indexOf('  function ' + name + '(');
  assert.ok(start >= 0, name);
  const end = source.indexOf('\n  function ', start + 1);
  return source.slice(start, end);
}
function view() {
  const empty = () => '';
  const scope = {
    state: { catalog: [{}], productSeries: 'all', productSearch: '', productSort: 'sku-asc', rentalSearch: '' },
    attr: String, escapeHtml: String, formatNumber: String, money: n => 'NT$ ' + n,
    sum: (rows, fn) => rows.reduce((a, r) => a + fn(r), 0),
    productSearchResultsHtml: empty, renderProductPreviewModal: empty,
    productSearchDialogHtml: empty, mobileSearchPadHtml: empty,
    lower: s => s.toLowerCase(), mergedRentals: () => [], dateText: String,
    rentalIsCancelled: () => false, rentalIsEstablished: r => r.established,
    rentalIsActive: r => r.active, daysUntil: () => 12, rentalStatusText: r => r.status
  };
  const series = source.slice(source.indexOf('  const PRODUCT_SERIES=['),source.indexOf('  function productSeriesLabel('));
  const names = ['productSeriesLabel','productSeriesTabs','displayModeToggleHtml','productSortSelectHtml',
    'renderProducts','renderRentals','emptyHtml','statusTag','kpi'];
  vm.runInNewContext(series + names.map(definition).join('\n'), scope);
  return scope;
}

test('商品庫存只顯示新增商品，不查未使用的佇列，顯示模式與貨號排序在搜尋欄前', () => {
  const ctx = view();
  const html = ctx.renderProducts();
  const head = html.split('ops-product-series-tabs')[0];
  assert.deepEqual([...head.matchAll(/data-action="([^"]+)"/g)].map(m => m[1]), ['product-new']);
  assert.equal((html.match(/data-action="product-series"/g) || []).length, 32);
  assert.match(html, /data-series="9">9系列 <span>書籍<\/span>/);
  assert.match(html, /圖片模式.*文字模式.*id="productSort".*id="productSearch"/);
  Object.assign(ctx.state,{productDisplayMode:'text',productSort:'sku-desc',productSeries:'9',productSearch:'教材'});
  assert.match(ctx.renderProducts(), /class="active" data-action="product-series" data-series="9".*data-mode="text" aria-pressed="true".*sku-desc" selected.*value="教材"/);
});

test('租賃營運直接前往申請管理，保留合約與到期統計', () => {
  const ctx = view();
  const empty = ctx.renderRentals();
  assert.match(empty, /<h2>租賃營運<\/h2><a [^>]*href="rental-admin.html">原租賃管理<\/a>/);
  assert.doesNotMatch(empty, /rental-system-hub|續約確認後會|同一合約續約|安排續租或退租|rentalContracts/);
  ctx.mergedRentals = () => [{active:true, established:true, status:'即將到期',contractNo:'RC01',
    initialIncome:300,renewalIncome:200,expectedIncome:500,customer:'測試',equipment:'電子琴',startDate:'2027-01-01',endDate:'2027-01-31'}];
  const rental = ctx.renderRentals();
  assert.match(rental, /租賃收入.*NT\$ 500.*30 日內到期.*<strong>1<\/strong>/);
  assert.match(rental, /契約編號：RC01.*初約（含運）NT\$ 300.*續約 NT\$ 200.*即將到期/);
  assert.doesNotMatch(rental, /已列入租賃收入|押金不計|保留顯示/);
});
