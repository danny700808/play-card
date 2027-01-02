'use strict';

// Match the catalog's SKU normalization. Display hyphens and variant suffixes
// are never added, removed or guessed here.
const skuOf = value => String(value ?? '').trim().replace(/^'+/, '').replace(/\u00a0/g, ' ').trim().toUpperCase();
const list = value => Array.isArray(value) ? value : [];
const fields = ['internalSku', 'enabled', 'easyStoreMatchStatus', 'archivedProductImageUrls',
  'variantImageUrls', 'variantImageUrl', 'parentImageUrls', 'imageUrl', 'imageUrls'];

function isPhoto(value) {
  if (typeof value !== 'string' || !value.startsWith('https://')) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password && !/(^|\/)no_image\.png$/i.test(decodeURIComponent(url.pathname));
  } catch { return false; }
}

function catalogPhoto(product) {
  if (!product || product.enabled === false || product.easyStoreMatchStatus === 'duplicate-sku') return null;
  const archived = new Set(list(product.archivedProductImageUrls));
  const usable = url => isPhoto(url) && !archived.has(url);
  const variant = list(product.variantImageUrls).find(usable) || product.variantImageUrl;
  if (usable(variant)) return {image:variant, imageSource:'規格圖'};
  const main = list(product.parentImageUrls).find(usable) ||
    (usable(product.imageUrl) ? product.imageUrl : list(product.imageUrls).find(usable));
  return main ? {image:main, imageSource:'商品主圖'} : null;
}

function createShippingImages(db, now = Date.now) {
  // The desk polls every 15 seconds. Cache only display fields, never orders.
  const cache = new Map();
  async function lookup(skus, found) {
    const {docs} = await db.collection('opsInternalProducts').where('internalSku', 'in', skus)
      .select(...fields).get();
    const matches = new Map();
    for (const doc of docs) {
      const product = doc.data(), sku = skuOf(product.internalSku);
      // Even identical photos cannot disambiguate duplicate SKU assignments.
      matches.set(sku, matches.has(sku) ? null : catalogPhoto(product));
    }
    for (const sku of skus) {
      const photo = matches.get(sku) || null;
      found.set(sku, photo);
      cache.set(sku, {photo, expires:now() + (photo ? 300000 : 60000)});
      if (cache.size > 512) cache.delete(cache.keys().next().value);
    }
  }

  return async function withImages(snapshot) {
    if (!Array.isArray(snapshot?.orders)) return snapshot;
    const missing = new Set(), found = new Map();
    for (const row of snapshot.orders) {
      for (const item of list(row?.items)) {
        if (!item || isPhoto(item.image)) continue;
        const sku = skuOf(item.sku);
        if (!sku || sku.length > 200) continue;
        const cached = cache.get(sku);
        if (cached && cached.expires > now()) found.set(sku, cached.photo);
        else missing.add(sku);
      }
    }
    if (missing.size) {
      // A slow or unavailable catalog must never hide the shipping queue.
      const keys = [...missing], deadline = Date.now() + 1500;
      for (let i = 0; i < keys.length && Date.now() < deadline; i += 10) {
        let timer;
        try {
          await Promise.race([lookup(keys.slice(i, i + 10), found),
            new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); })]);
        } catch { break; }
        finally { clearTimeout(timer); }
      }
    }
    // Display only. Do not change the host's order or saved document bindings.
    return {...snapshot, orders:snapshot.orders.map(row => !Array.isArray(row?.items) ? row : {
      ...row, items:row.items.map(item => {
        if (!item || isPhoto(item.image)) return item;
        return {...item, ...(found.get(skuOf(item.sku)) || {image:'', imageSource:''})};
      })
    })};
  };
}

module.exports = {createShippingImages};
