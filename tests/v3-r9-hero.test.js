'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const load = Module._load;
const FieldValue = {serverTimestamp: () => 'now'};
Module._load = function mock(name, ...args) {
  if (name === 'firebase-functions/v2/https') return {
    onCall: (_, fn) => fn,
    HttpsError: class extends Error { constructor(code, message) { super(message); this.code = code; } }
  };
  if (name === 'firebase-functions/v2/firestore') return {onDocumentWritten: (_, fn) => fn};
  if (name === 'firebase-functions/params') return {defineSecret: () => ({value: () => ''})};
  if (name === 'firebase-admin') return {firestore: {FieldValue}};
  if (name === 'firebase-admin/firestore') return {FieldValue};
  return load.call(this, name, ...args);
};
const h = require('../functions/productListingPublish')._test;
require('../functions/listingSourceMedia');
Module._load = load;

const bc = require('../functions/listingBrandCreative');
const executionRevision = 'youzi-v3-execution-2026-12-19-r9';
const imgs = ['https://example.org/A.jpg','https://example.org/B.jpg','https://example.org/C.jpg'];
const snapshot = { executionRevision, descriptionImageUrls: imgs, descriptionHeroImageUrl: imgs[0] };
test('r9 keeps exactly five stable layout families and deterministic retries', () => {
  const first = bc.STYLE_IDS.map(id => bc.layoutForStyle(id));
  assert.equal(new Set(first.map(f => f.id)).size, 5);
  assert.deepEqual(first, bc.STYLE_IDS.map(id => bc.layoutForStyle(id)));
  assert.equal(bc.layoutForStyle('swiss-grid').id, 1);
});
test('r9 keeps the last two product photos on Shopee and ends with both notices', () => {
  const plan = h.shopeeAdvancedDescriptionPlan(snapshot);
  assert.deepEqual(plan.imageUrls, imgs);
  assert.deepEqual(plan.fixedLastTwoImageUrls, []);
  assert.deepEqual(plan.blockPlan.slice(-2).map(x => x.key), ['actual-product-notice','warranty-support-notice']);
  assert.equal(h.shopeeAdvancedDescriptionPlan({...snapshot, executionRevision: executionRevision.replace('r9','r8')}).imageUrls.length, 5);
});
test('r9 limits store contact artwork to EasyStore and checks the end of marketplace descriptions', () => {
  const html = '<h3>商品特色</h3><p>一</p><h3>商品規格</h3><p>二</p><h3>使用建議</h3><p>三</p>';
  const store = h.appendShopDescriptionImages(html, imgs);
  const market = h.appendShopDescriptionImages(html, imgs, false);
  const gallery = [...imgs, 'https://example.org/product-listing-store-promo.png'];
  assert.match(store, /product-listing-description-promo-2/);
  assert.doesNotMatch(market, /product-listing-description-promo/);
  assert.deepEqual(h.marketplaceGallery(snapshot,gallery), imgs);
  for (const platform of ['MOMO','酷澎']) {
    assert.deepEqual(h.fixedDescriptionMediaMissingFields(snapshot, platform, market, imgs), []);
    assert.ok(h.fixedDescriptionMediaMissingFields(snapshot, platform, store, gallery).length > 0);
  }
});

test('warranty fields and fixed notices are independent', () => {
  const ordinary = h.warrantyFieldPlan('保固半年');
  assert.equal(ordinary.days, 180);
  assert.deepEqual(h.warrantyAttributes([],ordinary).map(r => r.value), ['6 Months','Supplier Warranty']);
  assert.equal(h.warrantyFieldPlan('原廠保固 24 個月').months,24);
  assert.equal(h.warrantyFieldPlan('原廠保固 1 年').days,365);
  assert.equal(h.warrantyFieldPlan('耗材，原廠保固 90 天').days,90);
  assert.equal(h.warrantyFieldPlan('原廠保固待查').days,null);
  const supplies = h.warrantyFieldPlan('消耗品');
  assert.equal(supplies.days,null);
  assert.deepEqual(h.warrantyAttributes(h.warrantyAttributes([],ordinary),supplies), []);
  const html = h.appendShopDescriptionImages('<h3>商品特色</h3>甲<h3>商品規格</h3>乙<h3>使用建議</h3>丙',imgs,false);
  assert.doesNotMatch(html,/半年/);
  assert.match(html,/耗材及正常使用/);
  assert.ok(h.fixedDescriptionMediaMissingFields(snapshot,'酷澎',html+html,imgs).some(s=>s.includes('各一次')));
});
