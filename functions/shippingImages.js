'use strict';

// Match the catalog's SKU normalization. Display hyphens and variant suffixes
// are never added, removed or guessed here.
const skuOf = value => String(value ?? '').trim().replace(/^'+/, '').replace(/\u00a0/g, ' ').trim().toUpperCase();
const list = value => Array.isArray(value) ? value : [];
const fields = ['internalSku', 'enabled', 'easyStoreMatchStatus', 'archivedProductImageUrls',
  'variantImageUrls', 'variantImageUrl', 'parentImageUrls', 'imageUrl', 'imageUrls'];

// Packing-only references reviewed against the seller's SKU and colour. Never
// infer a match from a similar number or use this to remap inventory.
// https://melodicamusicstore.com/products/aroma-tg-08-portable-electric-guitar-amplifier-red (Yellow)
const references = new Map([
  ['2040930-4', {model:/\bAROMA[\s-]+TG[- ]?08(?=\s|$|[（(｜|])/i, variant:'黃色',
    image:'https://melodicamusicstore.com/cdn/shop/files/4_48e4f9da-c92b-4275-b692-c7aff5950953_large.png?v=1767685410'}]
]);

function referencePhoto(item) {
  const ref = references.get(skuOf(item.sku));
  if (!ref) return null;
  const name = String(item.name || '').trim(), variant = String(item.variant || '').trim();
  // Shopee can put the option only at the end of product_name.
  const suffix = name.match(/[\s－｜|-]\s*([^\s－｜|-]+色)$/u)?.[1];
  if (!ref.model.test(name) || (variant || suffix) !== ref.variant || (suffix && suffix !== ref.variant)) return null;
  return {image:ref.image, imageSource:'參考圖', imageVariant:ref.variant};
}

const needsPhoto = item => item && (!isPhoto(item.image) ||
  (item.imageSource === '商品主圖' && referencePhoto(item)));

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
  if (main) return {image:main, imageSource:'商品主圖'};
  return archived.size ? null : undefined;
}

// A platform SKU may not yet have an internal product. The EasyStore mirror
// retains old rows, so accept only one match from the last completed sync.
async function storePhotos(db, skus, matches) {
  if (!skus.length) return;
  const sync = (await db.collection('opsSettings').doc('easyStoreCatalogSync').get()).data();
  if (sync?.ok !== true || !sync.runId) return;
  const {docs} = await db.collection('opsEasyStoreCatalog').where('sku', 'in', skus)
    .select('sku','syncRunId','variantImageUrls','productVariantCount','parentImageUrls','productName','variantName').get();
  for (const doc of docs) {
    const row = doc.data(), sku = skuOf(row.sku);
    if (row.syncRunId !== sync.runId || !skus.includes(sku)) continue;
    if (matches.has(sku) || (references.has(sku) &&
        !referencePhoto({sku,name:row.productName,variant:row.variantName}))) {
      matches.set(sku, null);
      continue;
    }
    const variant = list(row.variantImageUrls).find(isPhoto);
    const main = row.productVariantCount === 1 && list(row.parentImageUrls).find(isPhoto);
    matches.set(sku, variant ? {image:variant,imageSource:'規格圖'} :
      main ? {image:main,imageSource:'商品主圖'} : undefined);
  }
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
    // null vetoes disabled, archived or duplicate SKUs. Publish internal
    // matches first so a timeout in the secondary lookup cannot drop them.
    const missing = [];
    for (const sku of skus) {
      if (matches.get(sku) === undefined) missing.push(sku);
      else remember(sku, matches.get(sku), found);
    }
    const store = new Map();
    await storePhotos(db, missing, store);
    for (const sku of missing) remember(sku, store.get(sku), found);
  }

  function remember(sku, photo, found) {
    found.set(sku, photo);
    cache.set(sku, {photo, expires:now() + (photo ? 300000 : 60000)});
    if (cache.size > 512) cache.delete(cache.keys().next().value);
  }

  return async function withImages(snapshot) {
    if (!Array.isArray(snapshot?.orders)) return snapshot;
    const missing = new Set(), found = new Map();
    for (const row of snapshot.orders) {
      for (const item of list(row?.items)) {
        if (!needsPhoto(item)) continue;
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
        if (!needsPhoto(item)) return item;
        const sku = skuOf(item.sku), photo = found.get(sku);
        const reference = referencePhoto(item);
        if (references.has(sku) && (item.name || item.variant) && !reference) return {...item, image:'', imageSource:''};
        if (photo?.imageSource === '規格圖') return {...item, ...photo};
        if (reference && found.has(sku) && photo !== null) return {...item, ...reference};
        return isPhoto(item.image) ? item : {...item, ...(photo || {image:'', imageSource:''})};
      })
    })};
  };
}

module.exports = {createShippingImages};
