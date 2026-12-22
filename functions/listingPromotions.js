'use strict';

// Buyer-page receipts, never instructions to submit or renew an activity.
const revision = 'youzi-v3-execution-2026-12-22-r12';
const money = n => Number.isSafeInteger(n) && n > 0;
const identifier = v => typeof v === 'string' && !!v.trim() && v.length <= 160;
const upper = v => typeof v === 'string' ? v.trim().toUpperCase() : '';

function required(snapshot) {
  return snapshot.executionRevision === revision && snapshot.workflowPurpose !== 'refresh-description-media'
    && snapshot.listingIntent !== 'update-existing';
}

function kind(platform, price) {
  if (!money(price)) return 'invalid';
  if (price < 150) return 'excluded';
  if (platform === 'coupang') return price <= 3000 ? 'multi' : 'excluded';
  return price <= 2000 ? 'multi' : 'addon';
}

function cost(product) {
  return Math.max(Number(product.averageCost || 0), Number(product.latestPurchaseCost || 0)) || null;
}

function checkMulti(row, basis) {
  if (!Number.isFinite(basis) || basis <= 0) return 'cost';
  const net = row.price * 85, cents = Math.ceil(basis * 100 - 1e-7);
  const floor = percent => Math.ceil((percent * net + (100 - percent) * cents) / 8500);
  const second = row.total2 - row.price, third = row.total3 - row.total2;
  if (net <= cents || !money(row.total2) || !money(row.total3) ||
      second >= row.price || third > second || second < floor(70) || third < floor(60)) return 'margin';
  if (row.sameVariantVerified !== true) return 'mixed-variants';
  if ((second !== floor(70) || third !== floor(60)) && !identifier(row.roundingReason)) return 'amounts';
  return '';
}

function checkAddons(row, expected) {
  const items = row.addons;
  if (!Array.isArray(items) || items.length !== 5 ||
      new Set(items.map(a => upper(a?.sku))).size !== 5) return 'five-addons';
  if (items.some(a => !identifier(a?.sku) || expected.has(upper(a.sku)) || !identifier(a.reason)
    || !money(a.price) || !money(a.regularPrice) || a.regularPrice < 150 || a.price >= a.regularPrice
    || !Number.isFinite(a.cost) || a.cost <= 0
    || a.price * 8500 < 70 * a.regularPrice * 85 + 30 * Math.ceil(a.cost * 100 - 1e-7)
    || a.stockVerified !== true || a.marginVerified !== true)) return 'addon-check';
  return '';
}

function problems(snapshot, platform, expected, rows) {
  if (!required(snapshot)) return [];
  if (!Array.isArray(rows) || rows.length !== expected.size ||
      new Set(rows.map(r => upper(r?.sku))).size !== expected.size ||
      rows.some(r => !expected.has(upper(r?.sku)))) return ['promotion-sku-mismatch'];
  const bySku = new Map([snapshot, ...(snapshot.variantGroupVariants || [])].map(r => [upper(r.sku), r]));
  const issues = [];
  for (const row of rows) {
    const sku = upper(row.sku), source = bySku.get(sku);
    const price = source?.[platform + 'Price'] ?? (platform === 'shopee' ? source?.easyStorePrice : null);
    const mode = kind(platform, price);
    let reason;
    if (row.price !== price || mode === 'invalid' || row.kind !== mode) reason = 'price-band';
    else if (mode === 'excluded') {
      if (row.status !== 'not-applicable' || row.activityIds?.length || row.addons?.length) reason = 'exclusion';
    } else if (row.status !== 'verified' || row.sellerVerified !== true || row.buyerVerified !== true ||
        !Array.isArray(row.activityIds) || !row.activityIds.length || row.activityIds.length > 10 ||
        !row.activityIds.every(identifier)) reason = 'pending';
    else reason = mode === 'multi' ? checkMulti(row, source.promotionCost) : checkAddons(row, expected);
    if (reason) issues.push('promotion-' + reason + ':' + sku);
  }
  return issues;
}

// Persist only the fields used for the check, never arbitrary form input or credentials.
function receipt(rows) {
  return rows.map(row => {
    const base = {sku:upper(row.sku), price:row.price, kind:row.kind, status:row.status};
    if (row.kind === 'excluded') return base;
    const verified = {...base, activityIds:row.activityIds, sellerVerified:true, buyerVerified:true};
    if (row.kind === 'multi') return {...verified, total2:row.total2, total3:row.total3,
      sameVariantVerified:true, roundingReason:identifier(row.roundingReason) ? row.roundingReason : ''};
    return {...verified, addons:row.addons.map(a => ({sku:upper(a.sku), price:a.price,
      regularPrice:a.regularPrice, cost:a.cost, reason:a.reason, marginVerified:true, stockVerified:true}))};
  });
}

module.exports = {revision, required, cost, kind, problems, receipt};
