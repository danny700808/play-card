'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const bc = require('../functions/listingBrandCreative');
const src = fs.readFileSync('operations-phase1.js', 'utf8');

test('r10 client and backend share 30 art directions while old assignments still work', () => {
  const client = Function(src.slice(src.indexOf('const PRODUCT_BRAND_CREATIVE_STYLE_CATALOG'), src.indexOf('const PRODUCT_BRAND_TEMPLATE_CONTRACT')) +
    src.slice(src.indexOf('function shuffledProductBrandCreativeStyleIds'), src.indexOf('function normalizedProductBrandCreativeStyleAssignment')) +
    'return { active: PRODUCT_ACTIVE_STYLES, shuffle: shuffledProductBrandCreativeStyleIds };')();
  assert.deepEqual(client.active, bc.ACTIVE_STYLES);
  assert.equal(new Set(client.active.map(s => s.direction)).size, 30);
  assert.equal(bc.STYLE_SELECTION_POLICY.catalogSize, 30);
  const ids = new Set(client.shuffle());
  assert.equal(ids.size, 30);
  for (const styleId of bc.STYLE_IDS) {
    assert.equal(bc.assignment({ styleId }).styleId, styleId);
    assert.ok(ids.has(bc.assignment({}, styleId).styleId));
  }
});
