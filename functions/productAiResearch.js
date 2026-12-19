const storageRouting = require('./storageRouting');
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const sharp = require('sharp');
const shopeeTaxonomy = require('./shopeeMusicTaxonomy');
const listingBrandCreative = require('./listingBrandCreative');

const OPENAI_API_KEY = defineSecret('OPENAI_API_KEY');
const REGION = 'us-central1';
const DEFAULT_MODEL = 'gpt-5.6-sol';
const DEFAULT_IMAGE_WORKFLOW_MODEL = 'gpt-5.6';
const DEFAULT_IMAGE_EDIT_MODEL = 'gpt-image-2';
const DEFAULT_IMAGE_QA_MODEL = 'gpt-5.6-sol';
const PRODUCT_COLLECTION = 'opsInternalProducts';
const LISTING_CASE_COLLECTION = 'opsProductListingCases';
const LOCK_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 480 * 1000;
const IMAGE_IMPORT_PAGE_LIMIT = 8;
const IMAGE_IMPORT_CANDIDATE_LIMIT = 40;
const IMAGE_IMPORT_TARGET_IMAGES = 12;
const IMAGE_IMPORT_MAX_IMAGES = 20;
const IMAGE_IMPORT_MAX_SELECTED_IMAGES = 12;
const ADMIN_EMAILS = new Set(['danny700808@gmail.com']);
const CODEX_ONLY_LISTING_MODE = true;
const BRAND_TEMPLATE_ASSET_BASE_URL = clean(process.env.YOUZI_HOSTING_URL || 'https://danny700808.github.io/play-card').replace(/\/$/, '');
const BRAND_IMAGE_STANDARD_VERSION = 'youzi-v3-brand-image-standard-2026-09-04';
const BRAND_TEMPLATE_VERSION = 'youzi-commercial-poster-brand-template-v5';
const BRAND_TEMPLATE_COMPOSITION = 'locked-20pct-brand-header-safe-logo-three-detail-commercial-poster-v5';
const BRAND_TEMPLATE_PROFILES = Object.freeze({
  storefrontPortrait: Object.freeze({
    url: `${BRAND_TEMPLATE_ASSET_BASE_URL}/product-listing-brand-template-portrait.png`,
    sha256: 'ed402eeacebddaf86397f00b7e9998fac2c3b3c5a302de773b783bcabb364e99',
    overlayUrl: `${BRAND_TEMPLATE_ASSET_BASE_URL}/product-listing-brand-template-portrait-overlay.png`,
    overlaySha256: '3fd54e8c59d3b6876753455a0a62cc1e371004d5a98d7546d17fd3a91d3a9518',
    widthPx: 700, heightPx: 1000, aspectRatio: '7:10', headerHeightPx: 200,
    panel: Object.freeze({ left: 10, top: 210, width: 680, height: 780 }),
    featureMinimum: 3, featureMaximum: 3
  }),
  brandedHero: Object.freeze({
    url: `${BRAND_TEMPLATE_ASSET_BASE_URL}/product-listing-brand-template-square.png`,
    sha256: '1e26c4a673279b5d22f3eb7aea729fb9d79efeb3e53700447057296a253691b1',
    overlayUrl: `${BRAND_TEMPLATE_ASSET_BASE_URL}/product-listing-brand-template-square-overlay.png`,
    overlaySha256: '9db471d5b1fc1ec5af657eb17d6d3fffd9ee9ab95efe13c9d497fb89a67750ce',
    widthPx: 1000, heightPx: 1000, aspectRatio: '1:1', headerHeightPx: 200,
    panel: Object.freeze({ left: 11, top: 211, width: 978, height: 778 }),
    featureMinimum: 3, featureMaximum: 3
  })
});

const RESEARCH_STRING_FIELDS = [
  'brand', 'model', 'barcode', 'alternateNames', 'searchKeywords',
  'sellingPoints', 'productDescription', 'specificationText', 'includedItems', 'material', 'color',
  'countryOfOrigin', 'warrantyInfo', 'commonProductDescription',
  'identityEvidence', 'identityConflictSummary', 'shortDescription',
  'featureList', 'faqText', 'easyStoreHtml',
  'shopeeTitle', 'shopeeDescription', 'shopeeRequiredNotes', 'shopeeBrand',
  'momoGoodsName', 'momoSlogan', 'momoHtml', 'momoRequiredNotes',
  'coupangTitle', 'coupangDescriptionHtml', 'coupangRequiredNotes',
  'imagePlan', 'shopeeCategoryPath', 'momoCategoryCode', 'coupangCategoryCode'
];

function clean(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeEmail(value) {
  return clean(value).toLowerCase();
}

function normalizeSku(value) {
  return clean(value).replace(/^'+/, '').replace(/\u00a0/g, ' ').toUpperCase();
}

function richDescriptionTargetStatus(value) {
  const lines = clean(value).replace(/\r/g, '').split('\n').map(clean).filter(Boolean);
  let section = '';
  let featureCount = 0;
  let usageCount = 0;
  let specificationCount = 0;
  lines.forEach((line) => {
    if (/^商品特色[：:]?$/.test(line)) { section = 'features'; return; }
    if (/^(?:使用方式(?:／適用情境)?|適用情境|使用重點|使用建議)[：:]?$/.test(line)) { section = 'usage'; return; }
    if (/^商品規格[：:]?$/.test(line)) { section = 'specifications'; return; }
    if (/^(?:包裝內容|適用對象|注意事項)[：:]?$/.test(line)) { section = ''; return; }
    const listItem = /^(?:\d+[.、]|[-•●])\s*\S+/.test(line);
    if (section === 'features' && listItem) featureCount += 1;
    if (section === 'usage' && listItem) usageCount += 1;
    if (section === 'specifications' && (listItem || /[：:]/.test(line))) specificationCount += 1;
  });
  return { featureCount, usageCount, specificationCount, ready: featureCount >= 10 && usageCount >= 10 && specificationCount > 0 };
}

function numberOrNull(value) {
  if (value === null || value === undefined || clean(value) === '') return null;
  const parsed = Number(String(value).replace(/,/g, '').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : null;
}

function timestampMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (Number.isFinite(Number(value.seconds))) return Number(value.seconds) * 1000;
  const parsed = Date.parse(clean(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function safeHttpUrl(value) {
  const raw = clean(value);
  if (!raw) return '';
  try {
    const url = new URL(raw);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch (_) {
    return '';
  }
}

function decodeHtmlEntities(value) {
  return clean(value)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Math.min(0x10ffff, Number(code) || 0)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Math.min(0x10ffff, parseInt(code, 16) || 0)))
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function parseHtmlAttributes(tag) {
  const attributes = {};
  String(tag || '').replace(/([^\s=/>]+)\s*(?:=\s*(?:(["'])([\s\S]*?)\2|([^\s>]+)))?/g, (_, name, _quote, quoted, bare) => {
    const key = clean(name).toLowerCase();
    if (key && key !== 'meta' && key !== 'img' && key !== 'source' && key !== 'link') {
      attributes[key] = decodeHtmlEntities(quoted === undefined ? bare || '' : quoted);
    }
    return '';
  });
  return attributes;
}

function normalizePageAssetUrl(value, pageUrl) {
  let raw = decodeHtmlEntities(value)
    .replace(/\\u002f/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/^[\s"']+|[\s"']+$/g, '');
  if (!raw || /^(?:data|blob|javascript):/i.test(raw)) return '';
  if (/^\/\//.test(raw)) raw = `https:${raw}`;
  try {
    return safeHttpUrl(new URL(raw, pageUrl).href);
  } catch (_) {
    return '';
  }
}

function imageCandidatePenalty(url) {
  const value = clean(url).toLowerCase();
  let penalty = 0;
  if (/(?:^|[\/_\-.])(logo|icon|favicon|avatar|sprite|spacer|loading|placeholder|qrcode|qr-code)(?:[\/_\-.]|$)/.test(value)) penalty += 80;
  if (/(?:badge|payment|rating|star|flag|social|emoji|tracking|pixel)/.test(value)) penalty += 45;
  if (/\.svg(?:$|\?)/.test(value)) penalty += 100;
  return penalty;
}

function extractImageCandidatesFromHtml(html, pageUrl) {
  const candidates = new Map();
  function add(value, priority, source) {
    if (!value) return;
    const parts = /(?:srcset|set)$/i.test(source || '')
      ? String(value).split(',').map((row) => row.trim().split(/\s+/)[0])
      : [value];
    parts.forEach((part) => {
      const url = normalizePageAssetUrl(part, pageUrl);
      if (!url) return;
      const score = Math.max(0, Number(priority) || 0) - imageCandidatePenalty(url);
      const existing = candidates.get(url);
      if (!existing || score > existing.score) candidates.set(url, { url, score, source: clean(source) || 'page' });
    });
  }

  const source = String(html || '');
  (source.match(/<meta\b[^>]*>/gi) || []).forEach((tag) => {
    const attributes = parseHtmlAttributes(tag);
    const key = clean(attributes.property || attributes.name || attributes.itemprop).toLowerCase();
    if (/^(?:og:image(?::secure_url)?|twitter:image(?::src)?|image|thumbnailurl)$/.test(key)) {
      add(attributes.content, 130, `meta:${key}`);
    }
  });
  (source.match(/<link\b[^>]*>/gi) || []).forEach((tag) => {
    const attributes = parseHtmlAttributes(tag);
    const rel = clean(attributes.rel).toLowerCase();
    if (rel === 'image_src' || (rel === 'preload' && clean(attributes.as).toLowerCase() === 'image')) {
      add(attributes.href, rel === 'image_src' ? 120 : 80, `link:${rel}`);
      add(attributes.imagesrcset, 78, 'link:srcset');
    }
  });
  (source.match(/<(?:img|source)\b[^>]*>/gi) || []).forEach((tag) => {
    const attributes = parseHtmlAttributes(tag);
    ['src', 'data-src', 'data-original', 'data-lazy-src', 'data-lazyload', 'data-ks-lazyload'].forEach((key) => add(attributes[key], key === 'src' ? 70 : 85, `tag:${key}`));
    ['srcset', 'data-srcset'].forEach((key) => add(attributes[key], 75, `tag:${key}`));
  });

  function visitJson(value, depth) {
    if (!value || depth > 8) return;
    if (typeof value === 'string') return add(value, 105, 'json-ld:image');
    if (Array.isArray(value)) return value.forEach((item) => visitJson(item, depth + 1));
    if (typeof value !== 'object') return;
    ['image', 'images', 'thumbnailUrl', 'contentUrl'].forEach((key) => {
      if (value[key]) visitJson(value[key], depth + 1);
    });
    if (value.url && /imageobject/i.test(clean(value['@type']))) add(value.url, 105, 'json-ld:imageobject');
    Object.entries(value).forEach(([key, item]) => {
      if (!['image', 'images', 'thumbnailUrl', 'contentUrl', 'url'].includes(key) && item && typeof item === 'object') visitJson(item, depth + 1);
    });
  }
  const jsonLdPattern = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi;
  let jsonMatch;
  while ((jsonMatch = jsonLdPattern.exec(source))) {
    try { visitJson(JSON.parse(decodeHtmlEntities(jsonMatch[1])), 0); } catch (_) { /* Ignore malformed third-party markup. */ }
  }

  const normalizedSource = source.replace(/\\u002f/gi, '/').replace(/\\\//g, '/');
  const embeddedPattern = /https?:\/\/[^"'<>\\\s]+?\.(?:jpe?g|png|webp|avif)(?:\?[^"'<>\\\s]*)?/gi;
  (normalizedSource.match(embeddedPattern) || []).forEach((url) => add(url, 45, 'embedded-url'));
  return Array.from(candidates.values())
    .sort((a, b) => b.score - a.score || a.url.localeCompare(b.url))
    .slice(0, IMAGE_IMPORT_CANDIDATE_LIMIT);
}

function isBlockedCommercePage(url, html, status) {
  if ([401, 403, 407, 429].includes(Number(status))) return true;
  const location = clean(url).toLowerCase();
  if (/(?:login|passport|captcha|verify|sec-check|punish)/.test(location)) return true;
  const text = clean(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 50000).toLowerCase();
  const markers = ['请登录', '請登入', '安全验证', '安全驗證', '滑动验证', '滑動驗證', '访问验证', '訪問驗證', '验证码', '驗證碼', 'captcha', 'verify you are human'];
  return markers.some((marker) => text.includes(marker));
}

function sanitizeSafeProductHtml(value) {
  const source = clean(value)
    .replace(/<\s*(script|style|iframe|object|embed|form)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  return source.replace(/<[^>]*>/g, (tag) => {
    const match = tag.match(/^<\s*(\/?)\s*(h2|h3|p|ul|li|strong|br)\b[^>]*>$/i);
    if (!match) return '';
    const closing = match[1] === '/';
    const name = match[2].toLowerCase();
    if (name === 'br') return '<br>';
    return closing ? `</${name}>` : `<${name}>`;
  }).trim();
}

function pushUrl(list, value) {
  if (Array.isArray(value)) {
    value.forEach((item) => pushUrl(list, item));
    return;
  }
  if (value && typeof value === 'object') {
    ['url', 'imageUrl', 'image_url', 'src', 'href'].forEach((key) => {
      if (value[key]) pushUrl(list, value[key]);
    });
    return;
  }
  const url = safeHttpUrl(value);
  if (url && !list.includes(url)) list.push(url);
}

function pushUrlRows(list, value) {
  if (typeof value === 'string' && /[\n|]/.test(value)) {
    value.split(/[\n|]+/).forEach((row) => pushUrl(list, row));
    return;
  }
  pushUrl(list, value);
}

function collectProductImages(product) {
  const images = [];
  [
    product.imageUrl, product.imageUrls, product.parentImageUrls,
    product.variantImageUrls, product.images, product.photos
  ].forEach((value) => pushUrl(images, value));
  return images.slice(0, 12);
}

function isAllowedManager(request) {
  const auth = request && request.auth;
  const token = auth && auth.token ? auth.token : {};
  const email = normalizeEmail(token.email || (auth && auth.email));
  const role = clean(token.role || token.userRole || token.permissionRole).toLowerCase();
  return !!(
    auth && (
      token.admin === true || token.manager === true || token.owner === true ||
      ['admin', 'manager', 'owner', '主管', '管理者'].includes(role) ||
      ADMIN_EMAILS.has(email)
    )
  );
}

function productValue(product, keys) {
  for (const key of keys) {
    if (product && product[key] !== undefined && product[key] !== null && clean(product[key])) {
      return clean(product[key]);
    }
  }
  return '';
}

function buildProductContext(productId, product, listingCase) {
  const source = listingCase || {};
  const name = productValue(product, ['internalName', 'originalName', 'name', 'onlineName']);
  const selectedImageUrls = [];
  pushUrlRows(selectedImageUrls, source.selectedReferenceImageUrls);
  const imageUrls = selectedImageUrls.length ? selectedImageUrls : collectProductImages(product);
  if (!selectedImageUrls.length) {
    [source.productImageUrl, source.productImageUrls, source.referenceImageUrls, source.listingImageUrls]
      .forEach((value) => pushUrlRows(imageUrls, value));
  }
  const referenceUrls = [];
  [source.referenceUrls, source.supplierReferenceUrls, source.productResearchSourceUrls,
    product.onlineUrl, product.url, product.productUrl]
    .forEach((value) => pushUrlRows(referenceUrls, value));
  return {
    productId: clean(productId),
    sku: normalizeSku(productValue(product, ['internalSku', 'sku', 'code', 'productCode'])),
    name,
    onlineName: productValue(product, ['onlineName']),
    brand: clean(source.brand) || productValue(product, ['brand']),
    model: clean(source.model) || productValue(product, ['model', 'modelNo']),
    barcode: clean(source.barcode) || productValue(product, ['barcode', 'ean', 'gtin']),
    category: productValue(product, ['category']),
    variantName: productValue(product, ['variantName']),
    color: clean(source.color),
    productUrl: referenceUrls[0] || '',
    referenceUrls: referenceUrls.slice(0, 15),
    sourceProductDescription: clean(source.sourceProductDescription),
    researchInstructions: clean(source.researchInstructions),
    imageUrls: imageUrls.slice(0, 12)
  };
}

function fingerprintProduct(context) {
  const stable = JSON.stringify({
    name: context.name,
    onlineName: context.onlineName,
    brand: context.brand,
    model: context.model,
    barcode: context.barcode,
    category: context.category,
    variantName: context.variantName,
    color: context.color,
    referenceUrls: context.referenceUrls,
    sourceProductDescription: context.sourceProductDescription,
    researchInstructions: context.researchInstructions,
    imageUrls: context.imageUrls
  });
  return crypto.createHash('sha256').update(stable).digest('hex');
}

function productResearchSchema() {
  const nullableText = { type: ['string', 'null'] };
  const nullableNumber = { type: ['number', 'null'] };
  return {
    type: 'object',
    additionalProperties: false,
    required: [
      'identityStatus', 'identifiedProductName', 'identityEvidence',
      'identityConflictSummary', 'brand', 'model', 'barcode', 'alternateNames',
      'searchKeywords', 'sellingPoints', 'specificationText', 'includedItems',
      'material', 'color', 'countryOfOrigin', 'warrantyInfo',
      'productDescription', 'shortDescription', 'commonProductDescription', 'featureList', 'faqText',
      'easyStoreHtml', 'shopeeTitle', 'shopeeDescription', 'shopeeRequiredNotes',
      'shopeeBrand', 'shopeeAttributeValues',
      'momoGoodsName', 'momoSlogan', 'momoHtml', 'momoRequiredNotes',
      'coupangTitle', 'coupangDescriptionHtml', 'coupangRequiredNotes',
      'imagePlan', 'shopeeCategoryPath', 'momoCategoryCode', 'coupangCategoryCode',
      'shippingDecision', 'packageLengthCm',
      'packageWidthCm', 'packageHeightCm', 'packageWeightKg',
      'packageMeasurementMode', 'packageResearchSourceUrl', 'packageResearchNote',
      'productResearchSourceUrls', 'fieldEvidence', 'sourceConflicts',
      'confidence', 'missingFields',
      'imageEvidenceUsed', 'researchSummary'
    ],
    properties: {
      identityStatus: { type: 'string', enum: ['confirmed', 'possible', 'conflict', 'not_found'] },
      identifiedProductName: nullableText,
      identityEvidence: nullableText,
      identityConflictSummary: nullableText,
      brand: nullableText,
      model: nullableText,
      barcode: nullableText,
      alternateNames: nullableText,
      searchKeywords: nullableText,
      sellingPoints: nullableText,
      specificationText: nullableText,
      includedItems: nullableText,
      material: nullableText,
      color: nullableText,
      countryOfOrigin: nullableText,
      warrantyInfo: nullableText,
      productDescription: nullableText,
      shortDescription: nullableText,
      commonProductDescription: nullableText,
      featureList: nullableText,
      faqText: nullableText,
      easyStoreHtml: nullableText,
      shopeeTitle: nullableText,
      shopeeDescription: nullableText,
      shopeeRequiredNotes: nullableText,
      shopeeBrand: nullableText,
      shopeeAttributeValues: {
        type: 'array', maxItems: 30,
        items: {
          type: 'object', additionalProperties: false,
          required: ['label', 'value', 'confidence', 'note'],
          properties: {
            label: { type: 'string' },
            value: { type: 'string' },
            confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
            note: nullableText
          }
        }
      },
      momoGoodsName: nullableText,
      momoSlogan: nullableText,
      momoHtml: nullableText,
      momoRequiredNotes: nullableText,
      coupangTitle: nullableText,
      coupangDescriptionHtml: nullableText,
      coupangRequiredNotes: nullableText,
      imagePlan: nullableText,
      shopeeCategoryPath: nullableText,
      momoCategoryCode: nullableText,
      coupangCategoryCode: nullableText,
      shippingDecision: { type: ['string', 'null'], enum: ['convenience', 'home', 'freight', null] },
      packageLengthCm: nullableNumber,
      packageWidthCm: nullableNumber,
      packageHeightCm: nullableNumber,
      packageWeightKg: nullableNumber,
      packageMeasurementMode: { type: 'string', enum: ['verified', 'estimated', 'not_found'] },
      packageResearchSourceUrl: nullableText,
      packageResearchNote: nullableText,
      productResearchSourceUrls: { type: 'array', items: { type: 'string' }, maxItems: 20 },
      fieldEvidence: {
        type: 'array', maxItems: 60,
        items: {
          type: 'object', additionalProperties: false,
          required: ['field', 'sourceUrl', 'note', 'confidence'],
          properties: {
            field: { type: 'string' }, sourceUrl: nullableText, note: { type: 'string' },
            confidence: { type: 'string', enum: ['high', 'medium', 'low'] }
          }
        }
      },
      sourceConflicts: {
        type: 'array', maxItems: 20,
        items: {
          type: 'object', additionalProperties: false,
          required: ['field', 'values', 'note'],
          properties: {
            field: { type: 'string' }, values: { type: 'array', items: { type: 'string' }, maxItems: 10 },
            note: { type: 'string' }
          }
        }
      },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
      missingFields: { type: 'array', items: { type: 'string' }, maxItems: 30 },
      imageEvidenceUsed: { type: 'boolean' },
      researchSummary: { type: 'string' }
    }
  };
}

function researchPrompt(context) {
  const referenceUrls = (context.referenceUrls || []).length
    ? context.referenceUrls.map((url, index) => `${index + 1}. ${url}`).join('\n')
    : '未提供';
  const categoryTemplate = shopeeTaxonomy.templateForProduct(context, context.category);
  const categoryTemplateGuide = categoryTemplate
    ? [
      `本商品套用的固定蝦皮分類模板：${categoryTemplate.path.join(' > ')}`,
      '此模板需要預先研究的屬性：',
      ...categoryTemplate.attributes.map((row) => `- ${row.label}：${row.research}${row.manualConfirmation ? '（必須保留給管理者確認）' : ''}`)
    ].join('\n')
    : '目前沒有命中已建檔的葉分類模板；仍須完整保留「愛好與收藏品 > 樂器與樂器配件 > 正確第三層」且不可跳層。';
  return [
    '你是台灣樂器行的商品上架編輯。任務是把「這一件商品」整理成可直接檢查、修改與上架的資料，不是撰寫研究或稽核報告。',
    '第一步必須逐張分析使用者提供的原始商品圖片與圖片內可辨識文字（OCR），並讀完既有商品說明；再用商品名稱、使用者網址、精確型號或條碼確認商品。使用者指定的型號、顏色與版本就是本次上架對象。內部 SKU 故意不提供，不可拿 SKU 當品牌、型號或搜尋依據。',
    '如果有使用者提供的商品頁，先打開該頁；再以品牌官網、台灣代理商、型錄或可用的零售頁補齊資料。沒有網址時，直接依商品名稱、品牌、型號與圖片搜尋。圖片、OCR、既有文字與外部來源的事實都要互相比對，不可跳過案件資料直接生成文案。',
    '條碼、認證、產地、包裝尺寸與重量不可憑空猜測；不確定就回傳 null。若固定內容數量仍缺乏可驗證事實，繼續查證；查證後仍不足則列入 missingFields 並讓發布門檻停止，絕不能用推測湊數。一般商品保固政策固定為「保固半年」。平台保固欄與商品介紹分開處理。一般商品有適用保固欄時預設半年店家保固，月份欄填 6 個月，日數欄填 180 天。若原廠明定最低期限，依原廠明定期限及方式填寫，不能縮短。已確定是耗材且欄位可省略時留白，必填則依實際條款選不適用或無保固，不虛填半年。無對應選項時記錄該站缺口。介紹末端固定保留「實體商品說明」與「出貨與保固說明」兩段原文，不加入半年字樣。存後重開後台和買家頁，分別查專欄及兩段原文各一次、逐字相符、順序正確。缺漏、重複或買家頁不可見均不得報完成。warrantyInfo 一般填「保固半年」，確認耗材填「耗材」，有原廠明定時填原廠保固與實際期限，附來源。',
    '參考網址若是淘寶或供應商頁，可以參考圖片、排版、簡體中文與特色，但請重新寫成自然的台灣繁體中文，不逐字複製。',
    'productDescription 是店家唯一需要檢查與編輯的完整商品介紹。格式固定為：先用 2～4 句自然、活潑的繁體中文介紹商品、適合對象與使用情境；空一行後寫「商品特色」，固定整理 10 個不重複且可驗證的重點並用「1. 」「2. 」編號；再空一行寫「使用方式／適用情境」，固定整理 10 個有來源的使用方法、注意事項、適用情境或使用心得；每一點以約 20 個中文字為原則；再空一行寫「商品規格」，把所有可查到的適用屬性逐欄列出，每項使用「欄位：內容」。必要時可加「包裝內容」。不得湊數、猜測或虛構心得；無法查證到 10＋10 時列入 missingFields，交由發布門檻停止。不要在對外文案寫研究過程、來源比對或身分確認說明。',
    '每一項特色、使用重點與規格都必須在 fieldEvidence 留下對應依據；先核對精確型號或條碼，再依序採用原廠／原廠說明書、台灣代理商或經銷商，以及多個可信的使用指南或實際使用經驗。來源互相衝突時不要自行選一個，請記錄在 sourceConflicts。',
    '為了相容既有資料，shortDescription、featureList、specificationText 分別放入 productDescription 的介紹段、特色段與規格段；faqText 放入使用方式／適用情境段；commonProductDescription 必須與 productDescription 相同。sellingPoints 可取最重要的一項特色。',
    '所有對外商品標題、介紹、平台 HTML 與商品圖卡都不得加入店名「柚子樂器」、店家標語、聯絡方式、QR Code、導流文字或與商品無關的宣傳。品牌名稱僅限商品本身已查證的原廠品牌。',
    '母文字內容只保留一次「商品圖片與規格僅供參考，實際內容以收到的實體商品為準。」免責文字；平台轉換器固定把它放在兩張指定固定介紹圖之前，再把兩張固定介紹圖放成詳細介紹的絕對最後兩個內容區塊。固定圖之後不得再放任何文字或圖片。',
    '根據同一份商品事實產生 EasyStore、蝦皮、MOMO 與 Coupang／酷澎內容；相同事實不重複發明，只調整各平台的標題、格式、分類與特殊必填欄位。',
    'EasyStore 使用安全 HTML；MOMO 轉成原生文字／圖片區塊；Coupang 使用安全 HTML 或等價的 IMAGE／TEXT contentDetails；蝦皮必須使用 EasyStore 通路的進階商品描述，把文字與全部圖片一起帶入，禁止只發布純文字。所有格式都不得放 script、外部追蹤碼或不受控嵌入內容。',
    '柚子樂器的蝦皮樂器分類固定先走「愛好與收藏品 > 樂器與樂器配件」，第三層只能從「鍵盤樂器、打擊樂器、管樂器、樂器配件、其他、弦樂器」選一個，不可跳層，也不可自行改寫分類名稱。',
    '電吉他、木吉他與貝斯的完整分類固定為「愛好與收藏品 > 樂器與樂器配件 > 弦樂器 > 吉他、貝斯」；不可寫成「吉他與貝斯」，不可略過「弦樂器」，也不可在後面杜撰「電吉他」等不存在的層級。其他商品必須依商品本身選正確第三層，不能沿用吉他分類。',
    'shopeeCategoryPath 決定後，必須把該分類模板列出的每個適用屬性逐欄研究並放入 shopeeAttributeValues。可由原廠規格確認的材質、弦數、拾音器配置等先找齊；適用的一般商品填 Warranty Duration=6 Months 與 Warranty Type=Supplier Warranty，耗材及原廠期限按前述例外。無可靠來源的重量或尺寸不可猜測，留空並列入 missingFields。',
    '平台分類只能提供實際查到或分類模板允許的路徑／名稱；未查到正式分類代碼時，不可杜撰代碼，並在對應 requiredNotes 說明待人工選擇。',
    '本店所有商品都屬於樂器、樂器配件、音樂教學或樂器周邊。MOMO 與 Coupang／酷澎分類必須限定在「樂器／樂器配件」分類樹內，再選最接近商品本質的有效葉分類；不可因名稱含弦、袋、架、線材或電子等字樣，誤分到五金、箱包、一般線材或一般消費電子。',
    '另外整理 EasyStore 發佈到蝦皮時可自動填寫的欄位：shopeeBrand 放品牌；shopeeAttributeValues 是陣列，每筆 label 必須盡量使用 EasyStore 畫面顯示的原文欄位名稱，value 使用畫面下拉選單最可能出現的簡短值。',
    '樂器常見 label 包含 Weight、Warranty Duration、Warranty Type、Accessory Type、Length、Neck Material、Traditional Music Instrument、Guitar Shape、Hand Configuration、Quantity、Quantity per Pack、Body Material、Guitar Type、Pickup Configuration、Fretboard Material、Dimension (L x W x H)、Number of Strings、Item condition、Color。只放與此商品有關且有根據的欄位。',
    categoryTemplateGuide,
    'NCC、BSMI、保固、產地等不可推測；不適用或不確定時不要加入 shopeeAttributeValues。Quantity 與 Quantity per Pack 若為單件商品可填 1；Item condition 只有明確為新品時才填 New。每筆標示 high、medium 或 low，並用 note 簡短寫依據。',
    'imagePlan 是進站前必須執行的圖片製作與編排指示，不是可略過的建議：要包含 EasyStore 700×1000（7:10）storefrontPortrait 首圖、蝦皮 1000×1000（1:1）brandedHero 首圖、MOMO／酷澎乾淨 1000×1000 cleanMain 首圖，以及依事實製作的繁體特色圖、規格圖、細項圖與 MOMO 專推圖。兩張品牌首圖的 #95C3A2 頁首均精確占高度 20%（200 px），使用未重畫的原始紅色標語及 Logo、5% 右側安全距離與 #4F775F 細框；下方必須有一張主圖、三項特色及三張來自不同且非主圖來源、直接對應特色的細節圖，1:1 與 7:10 必須獨立重新構圖。不得假設使用者有未提供的授權素材，也不得把來源原圖當成平台完成圖。',
    '包裝尺寸必須優先尋找外箱／包裝長寬高與毛重，不要把商品本體尺寸冒充包裝尺寸。',
    '若是明顯可超商寄送的小型商品，但找不到官方包裝尺寸，可用保守估算並將 packageMeasurementMode 設為 estimated；大型樂器不可估成小包裹。',
    '判斷 convenience 時，請查詢蝦皮台灣目前可用物流的材積與重量限制，並在 packageResearchNote 簡述判斷依據；若無法確認就不要把大型商品判成可超商。',
    'shippingDecision 僅能是 convenience（可超商）、home（一般宅配）或 freight（大型／新竹物流）。這只是 AI 建議，人工決定會優先。',
    'identityStatus、fieldEvidence、sourceConflicts、productResearchSourceUrls 是系統內部記錄：簡短、足夠追溯即可，不要讓這些內容取代實際的上架文案。productResearchSourceUrls 只列實際用到的完整網址，最多 20 個。',
    '',
    `商品名稱：${context.name || '未提供'}`,
    `EasyStore 名稱：${context.onlineName || '未提供'}`,
    `品牌：${context.brand || '未提供'}`,
    `型號：${context.model || '未提供'}`,
    `條碼／GTIN：${context.barcode || '未提供'}`,
    `既有分類：${context.category || '未提供'}`,
    `規格名稱：${context.variantName || '未提供'}`,
    `使用者提供的商品說明：${context.sourceProductDescription || '未提供'}`,
    `店家補充研究要求：${context.researchInstructions || '未提供'}`,
    '使用者提供／既有參考網址（請優先逐一打開）：',
    referenceUrls
  ].join('\n');
}

function buildOpenAIRequest(context, model, includeImages) {
  const content = [{ type: 'input_text', text: researchPrompt(context) }];
  if (includeImages) {
    context.imageUrls.forEach((url) => {
      content.push({ type: 'input_image', image_url: url, detail: 'high' });
    });
  }
  return {
    model,
    store: false,
    reasoning: { effort: 'high' },
    max_output_tokens: 20000,
    tools: [{ type: 'web_search' }],
    include: ['web_search_call.action.sources'],
    input: [{ role: 'user', content }],
    text: {
      format: {
        type: 'json_schema',
        name: 'product_listing_content',
        strict: true,
        schema: productResearchSchema()
      }
    }
  };
}

function buildProductImageSourceDiscoveryRequest(context, model) {
  return {
    model: model || DEFAULT_MODEL,
    store: false,
    reasoning: { effort: 'medium' },
    max_output_tokens: 3000,
    tools: [{ type: 'web_search' }],
    include: ['web_search_call.action.sources'],
    input: [{
      role: 'user',
      content: [{
        type: 'input_text',
        text: [
          '替台灣樂器行尋找「同一品牌、同一型號、同一顏色／版本」商品的公開網頁，目的是從頁面取得商品主圖、規格圖與情境圖。',
          '優先順序：品牌官網、台灣代理商、可公開瀏覽的授權零售頁。排除需要登入、App 才能開啟、社群貼文、搜尋結果頁與明顯不同顏色或不同型號。',
          '只能列出實際搜尋到且可直接開啟的完整 https 網址，不可捏造網址；最多六頁。',
          `商品名稱：${context.name || '未提供'}`,
          `品牌：${context.brand || '未提供'}`,
          `型號：${context.model || '未提供'}`,
          `規格／顏色：${context.color || context.variantName || '未提供'}`,
          `既有商品網址：${(context.referenceUrls || []).join('\n') || '未提供'}`
        ].join('\n')
      }]
    }],
    text: {
      format: {
        type: 'json_schema',
        name: 'product_image_source_pages',
        strict: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['pages'],
          properties: {
            pages: {
              type: 'array', maxItems: 6,
              items: {
                type: 'object', additionalProperties: false,
                required: ['url', 'reason'],
                properties: { url: { type: 'string' }, reason: { type: 'string' } }
              }
            }
          }
        }
      }
    }
  };
}

function buildOpenAIImageRequest(context, listingCase, imageUrls, model) {
  const source = listingCase || {};
  const content = [{
    type: 'input_text',
    text: [
      '僅後加的促銷文案、標題及圖解註記做臺灣繁體化。商品本體、按鍵、面板、螢幕、標籤及原廠包裝的原生文字即使是簡體也原樣保留，不改字、不擦除、不重畫。來源不明先保留原圖並列待查，未確認不發布該圖。',
      '這是一張已排版的供應商商品介紹圖，請做「最小幅度的台灣繁體中文在地化」。',
      '必須保留原圖的商品外觀、顏色、型號、材質、配件數量、拍攝角度、裁切、背景、圖示、視覺層級與整體版面；不重新設計、不改成正方形。',
      '先用 OCR 逐字辨識可讀文字，只移除後加文案的簡體字，再用真實可讀的繁體中文字型重新排回原位置；禁止用筆畫塗改、描字或生成像手畫的假字。尺寸、數字、型號、單位與已確認商品事實不變。',
      '可清除人民幣價格、折扣、購物平台介面標記、第三方店家名稱、賣家聯絡方式與賣家 QR code；商品本體或原廠包裝上的品牌、型號及原生印刷必須保留。',
      '若原文太小、模糊、被裁切或無法準確辨識，不可放大假清晰：改找同商品更清楚完整的來源，找不到就跳過該圖。後加文案截斷文字整塊移除，或只依已驗證資料重打完整句子；不新增行銷賣點、規格、認證、保固或贈品。',
      `確認商品：${clean(source.researchedProductName) || context.name || '未命名商品'}`,
      `已確認完整介紹：${clean(source.productDescription) || clean(source.commonProductDescription) || '未提供'}`,
      `圖片規劃：${clean(source.imagePlan) || '白底或簡潔情境的商品介紹圖'}`,
      `店家補充製圖要求：${clean(source.imageGenerationInstructions) || '未提供'}`
    ].join('\n')
  }];
  imageUrls.slice(0, 4).forEach((url) => {
    content.push({ type: 'input_image', image_url: url, detail: 'high' });
  });
  return {
    model: model || DEFAULT_IMAGE_WORKFLOW_MODEL,
    store: false,
    input: [{ role: 'user', content }],
    tools: [{ type: 'image_generation', action: 'edit' }]
  };
}

function buildLocalizedImagePrompt(context, listingCase, position, total) {
  const source = listingCase || {};
  return [
    '你正在編輯一張已完成排版的供應商商品介紹圖。目標是用於台灣電商上架，只做必要的繁體中文在地化。',
    '僅後加的促銷文案、標題及圖解註記做臺灣繁體化。商品本體、按鍵、面板、螢幕、標籤及原廠包裝的原生文字即使是簡體也原樣保留，不改字、不擦除、不重畫。來源不明先保留原圖並列待查，未確認不發布該圖。',
    '這是圖像編輯任務，不是重新設計。輸出必須保持與輸入圖相同的寬高比與構圖。',
    '嚴格保留：商品本體、品牌、型號、顏色、材質、配件數量、拍攝角度、背景、圖示、圖片順序感、文字區塊位置及視覺風格。',
    '在同一次圖片編輯內，先用 OCR 逐字辨識圖片中所有可讀中文，只移除後加文案的簡體文字，再以真實可讀的繁體中文字型重新排回原文字區塊；禁止用筆畫塗改、描字或生成像手畫的假字。',
    '只將後加文案中可清楚辨識的簡體中文改為自然、正確的台灣繁體中文；中國大陸用語改為台灣常用說法。數字、規格、型號與單位不得改變。',
    '後加文案在截圖邊緣若出現被裁切一半、不完整或無法正常閱讀的文字，整個殘缺文字區塊直接移除；只有案件內存在已驗證完整內容時，才可在原位置重打完整繁體文字，不得猜測補字。',
    '可移除：人民幣價格、折扣、購物平台介面元素、第三方店家名稱、賣家聯絡方式、賣家 QR code。',
    '必須保留：商品本體與原廠包裝上的品牌、型號、原生印刷及合法著作權標示；第三方商家浮水印不得誤當成原廠品牌保留。',
    '一般來源僅尺寸不足但商品與文字仍可辨識時，已授權依平台規格等比例調整尺寸，並以真實繁體字型重新排字；不必再次詢問。不得裁切、改構圖、重畫商品或把插值宣稱為新增細節。模糊、不完整或無法正常辨識的來源仍不得放大假清晰或憑印象重畫；改找同商品更清楚完整來源，找不到就跳過該圖。相容圖必須檢查實際尺寸、比例、格式、檔案大小與視覺可讀性，並保留來源與輸出雜湊。',
    '不得新增來源沒有的行銷賣點、規格、功能、認證、價格、保固或贈品；即使有留白，也只做原有文字的繁體化，不新增文案。',
    `本批第 ${Math.max(1, Number(position) || 1)} 張／共 ${Math.max(1, Number(total) || 1)} 張。`,
    `商品：${clean(source.researchedProductName) || context.name || '未命名商品'}`,
    `品牌：${clean(source.brand) || context.brand || '未提供'}`,
    `型號：${clean(source.model) || context.model || '未提供'}`,
    `顏色：${clean(source.color) || '以原圖為準'}`,
    `已查證完整介紹：${(clean(source.productDescription) || clean(source.commonProductDescription)).slice(0, 2200) || '未提供；不要自行新增'}`,
    `店家補充：${clean(source.imageGenerationInstructions) || '無；維持原版面即可'}`
  ].join('\n');
}

function buildCleanMainImagePrompt(context, listingCase) {
  const source = listingCase || {};
  return [
    '僅後加的促銷文案、標題及圖解註記做臺灣繁體化。商品本體、按鍵、面板、螢幕、標籤及原廠包裝的原生文字即使是簡體也原樣保留，不改字、不擦除、不重畫。來源不明先保留原圖並列待查，未確認不發布該圖。',
    '請以第一張真實商品來源圖製作 1000×1000 的乾淨商品主圖。',
    '背景為純白；商品完整去背、置中並放大，最長邊至少占畫面 80%，在不裁切商品的前提下以 90～95% 為目標。',
    '不得加入任何文字、店家 Logo、品牌框、標語、地址、電話、QR Code、浮水印、贈品、情境道具或未包含配件。商品本體原有且不可分離的印字與原廠標誌必須保留。',
    '不得改變商品顏色、型號、零件、比例、材質紋理、外觀或配件數量。',
    `商品：${clean(source.researchedProductName) || context.name || '未命名商品'}`,
    `品牌：${clean(source.brand) || context.brand || '未提供'}`,
    `型號：${clean(source.model) || context.model || '未提供'}`
  ].join('\n');
}

function buildBrandTemplateImagePrompt(context, listingCase, role) {
  const source = listingCase || {};
  const profile = BRAND_TEMPLATE_PROFILES[role] || BRAND_TEMPLATE_PROFILES.storefrontPortrait;
  const style = listingBrandCreative.assignment(
    source.brandCreativeStyleAssignment,
    `${clean(context && (context.productId || context.sku || context.name))}|${clean(source.researchedProductName)}`
  );
  const featureCount = profile.featureMinimum === profile.featureMaximum
    ? String(profile.featureMinimum)
    : `${profile.featureMinimum}～${profile.featureMaximum}`;
  return [
    '僅後加的促銷文案、標題及圖解註記做臺灣繁體化。商品本體、按鍵、面板、螢幕、標籤及原廠包裝的原生文字即使是簡體也原樣保留，不改字、不擦除、不重畫。來源不明先保留原圖並列待查，未確認不發布該圖。',
    '依案件指定風格為兩個比例分別排版，優先採用此字體與圖框設計。' + listingBrandCreative.directionForStyle(style.styleId),
    `第一張是主商品來源圖，第二、三、四張是三張不同來源的細節圖，第五張是不可變品牌母版 ${BRAND_TEMPLATE_VERSION} 的版面參考。最終角色為 ${role}，尺寸 ${profile.widthPx}×${profile.heightPx}（${profile.aspectRatio}）。`,
    `這不是資訊卡排版任務。必須先依 ${listingBrandCreative.COMMERCIAL_POSTER_STANDARD_VERSION} 完成一張真正可刊登的商業商品海報，再於最後合成固定品牌頁首、Logo 與框線；不得跳過完整海報創作階段。`,
    '固定品牌區必須完全照核准版本：綠色頁首固定為 #95C3A2，精確占整張高度 20%（200 px）；紅色標語「有音樂的生活更有風格」與圓形柚子樂器 Logo 必須直接使用核准原始素材，不得由 AI 重畫、改字、改色或變形。Logo 置於頁首中間偏右、完整留在頁首內，直徑為頁首高度 70%～78%，右側安全距離至少為整張寬度 5%，不得貼邊或被平台裁切。',
    '下方 80% 商業設計區四周固定保留一條 #4F775F 連續細綠色圓角框：1000 寬版線寬 4 px、700 寬版線寬 3 px，外框內縮約 7 px。照片、色塊、文字與裝飾全部停在框線內，不得蓋滿、吃掉或省略框線。',
    '核准視覺基準有兩類：其一為明亮工業商業海報，商品與場景、超大標題、技術線條、材質紋理及圖示特色整合成一張完整作品；其二為明亮生活風格海報，以情境照片、雜誌式大標與編號特色形成完整敘事。可創作其他風格，但完成度、整體性、視覺層級與商業感不得低於這兩類基準。',
    `本商品固定風格為 ${style.styleName}（${style.styleId}／${style.family}）：底色 ${style.background}，重點色 ${style.accents.join('、')}，版型 ${style.layout}。這些設定必須控制整個內容區的場景或圖像系統、商品融入方式、標題字體、三項特色的視覺敘事、材質、圖示與裝飾；不可只記錄風格名稱，也不可只換底色或色塊。`,
    '明確禁止：白底或淺底上排三個普通矩形框、三個同款膠囊標籤、資料卡、表格式規格卡、只有商品去背圖加幾行文字、或不同風格仍沿用同一骨架。只要看起來像制式資訊卡而不是商業海報，就必須整張重做。',
    '先建立符合風格的完整藝術指導與畫面概念，再把真實商品整合為海報主角，接著用商業字體、照片／質感背景、圖示或風格化圖形建立第一眼層級，並把三項特色融入同一視覺故事；完成後才套固定品牌圖層。',
    '同一商品的 1:1 與 7:10、以及同組所有細項必須沿用完全相同的藝術方向與視覺語言，但要針對比例獨立重新構圖，不可把一張圖生硬縮放、拉伸、裁切，也不可退回簡單資訊卡。',
    '內容區至少 65% 保持奶油白、白、淺灰或明亮照片；深色只可用於文字與小面積重點，禁止整片深色、黑底或厚重滿版。',
    '內容區固定包含一張清楚完整的主商品圖，以及正好三個有框線的細節小圖。三張細節圖必須分別取自第二、第三、第四張來源圖，彼此不同，也都不得是主圖的重複裁切；請挑選最能支持賣點的細節，不得無邏輯隨機取圖。每張細節圖旁的特色文字必須直接對應該圖可見內容，例如拾音器特色配拾音器近照、琴橋特色配琴橋近照。來源不足三張或無法找到兩張可對應賣點的不同細節圖時立即停止，不得複製主圖或虛構細節。商品必須清楚完整、比例正確並成為主視覺。',
    `用清楚的台灣繁體中文呈現正好 ${featureCount} 個不重複且已查證的商品特色；若不足 ${featureCount} 個，必須先停止主圖製作並補齊證據，不得少放或虛構。`,
    '文字可依風格使用不同但真正可讀的商業字體、大小、粗細與編排，不限定微軟正黑體；標題必須具有明確的商業海報層級，不能全部使用相同字級、字重或普通系統字。不可產生手畫假字。商品外觀、顏色、型號、零件、比例、材質與配件數量不得改變。',
    '材質保真：風格紋理只能用在海報背景，不得加到商品布面或改變口袋、五金。若先前生成圖已新增花紋或錯誤材質，不能沿用錯圖反覆修補；改用原始來源或已核對 cleanMain 作商品基準，保留同一 styleId 重建。相同材質錯誤連續兩次仍失敗就記錄 image-qa-failed，停止盲目循環，未核對完成不可標 ready 或 approved。',
    '不得加入價格、地址、電話、QR Code、導流文字、額外浮水印、左下娃娃或 PIC COLLAGE。後加文案不得保留簡體字、大陸用語、亂碼、錯字或被裁掉一半的文字。',
    `商品：${clean(source.researchedProductName) || context.name || '未命名商品'}`,
    `品牌：${clean(source.brand) || context.brand || '未提供'}`,
    `型號：${clean(source.model) || context.model || '未提供'}`,
    `已查證賣點：${clean(source.sellingPoints) || '未提供；只使用商品名稱、品牌與型號'}`,
    `店家補充：${clean(source.imageGenerationInstructions) || '無'}`
  ].join('\n');
}

function brandCommercialPosterQaSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: [
      'approved', 'fullCommercialPosterDesign', 'genericInformationCardLayoutFound',
      'assignedStyleControlsWholeComposition', 'productIntegratedAsHero',
      'strongCommercialHierarchy', 'threeFeaturesIntegrated', 'exactlyThreeDistinctDetailInsets',
      'detailInsetsUseOtherSourceImages', 'detailInsetsMatchFeatureCopy', 'independentAspectRatioReflow',
      'headerHeightExactly20Percent', 'brandGreenAndOriginalArtworkIntact', 'logoSafeMarginIntact',
      'thinOuterFrameIntact', 'productUnobscured', 'fixedHeaderAndLogoIntact', 'borderDoesNotCrossLogo',
      'issues', 'summary'
    ],
    properties: {
      approved: { type: 'boolean' },
      fullCommercialPosterDesign: { type: 'boolean' },
      genericInformationCardLayoutFound: { type: 'boolean' },
      assignedStyleControlsWholeComposition: { type: 'boolean' },
      productIntegratedAsHero: { type: 'boolean' },
      strongCommercialHierarchy: { type: 'boolean' },
      threeFeaturesIntegrated: { type: 'boolean' },
      exactlyThreeDistinctDetailInsets: { type: 'boolean' },
      detailInsetsUseOtherSourceImages: { type: 'boolean' },
      detailInsetsMatchFeatureCopy: { type: 'boolean' },
      independentAspectRatioReflow: { type: 'boolean' },
      headerHeightExactly20Percent: { type: 'boolean' },
      brandGreenAndOriginalArtworkIntact: { type: 'boolean' },
      logoSafeMarginIntact: { type: 'boolean' },
      thinOuterFrameIntact: { type: 'boolean' },
      productUnobscured: { type: 'boolean' },
      fixedHeaderAndLogoIntact: { type: 'boolean' },
      borderDoesNotCrossLogo: { type: 'boolean' },
      issues: { type: 'array', maxItems: 12, items: { type: 'string' } },
      summary: { type: 'string' }
    }
  };
}

function buildBrandCommercialPosterQaRequest(imageBase64, context, role, styleAssignment, model) {
  const style = listingBrandCreative.assignment(styleAssignment, clean(context && (context.productId || context.sku || context.name)));
  return {
    model: model || DEFAULT_IMAGE_QA_MODEL,
    store: false,
    reasoning: { effort: 'high' },
    max_output_tokens: 3200,
    input: [{
      role: 'user',
      content: [
        {
          type: 'input_text',
          text: [
            '你是台灣電商商業海報的嚴格視覺總監。請檢查這張商品主視覺是否真正完成商業海報設計，不可因為有商品、三段文字、品牌頁首或指定配色就通過。',
            '合格作品必須像完整廣告海報：有明確藝術指導，商品與情境照片或圖像系統整合，標題具有第一眼層級，三項特色以圖示、編號、節奏或其他符合風格的方法融入同一敘事，並有風格專屬的字體、材質、背景與裝飾。',
            '若只是淺色畫布、商品去背圖、三個普通矩形或膠囊標籤、表格式資訊卡、幾行同字級文字，或只換配色卻沿用通用骨架，genericInformationCardLayoutFound 必須為 true，approved 必須為 false。',
            '視覺完成度應達到明亮工業海報或生活雜誌海報的水準；不要求複製固定版型，但不可比這些基準簡陋。',
            '僅後加的促銷文案、標題及圖解註記做臺灣繁體化。商品本體、按鍵、面板、螢幕、標籤及原廠包裝的原生文字即使是簡體也原樣保留，不改字、不擦除、不重畫。來源不明先保留原圖並列待查，未確認不發布該圖。',
            '檢查字型、框型及編排。' + listingBrandCreative.directionForStyle(style.styleId),
            `指定風格：${style.styleName}（${style.family}），版型方向：${style.layout}，底色：${style.background}，重點色：${style.accents.join('、')}。指定風格必須控制整張內容區，不是只出現在小色塊。`,
            '固定品牌規則也必須同時成立：#95C3A2 綠色頁首精確為 200 px／20%，紅色標語與圓形 Logo 都是未重畫的原始素材，Logo 在頁首中間偏右且右側至少保留 5% 安全距離，#4F775F 細圓角外框完整。',
            '內容區必須有一張主商品圖與正好三張有框線的小細節圖，三張小圖來自三個不同且不是主圖的來源，並各自與旁邊特色文字直接相關。若是另一比例版本，必須獨立重新編排，不能拉伸或直接裁切。',
            `圖片角色：${role}；商品：${clean(context && context.name) || '未命名商品'}。`,
            '只有所有布林條件均符合、沒有制式資訊卡退化，而且 issues 為空時，approved 才可為 true。'
          ].join('\n')
        },
        { type: 'input_image', image_url: `data:image/png;base64,${clean(imageBase64)}`, detail: 'high' }
      ]
    }],
    text: {
      format: {
        type: 'json_schema',
        name: 'youzi_commercial_poster_visual_qa',
        strict: true,
        schema: brandCommercialPosterQaSchema()
      }
    }
  };
}

function brandCommercialPosterQaPasses(value) {
  const qa = value && typeof value === 'object' ? value : {};
  return qa.approved === true
    && qa.fullCommercialPosterDesign === true
    && qa.genericInformationCardLayoutFound === false
    && qa.assignedStyleControlsWholeComposition === true
    && qa.productIntegratedAsHero === true
    && qa.strongCommercialHierarchy === true
    && qa.threeFeaturesIntegrated === true
    && qa.exactlyThreeDistinctDetailInsets === true
    && qa.detailInsetsUseOtherSourceImages === true
    && qa.detailInsetsMatchFeatureCopy === true
    && qa.independentAspectRatioReflow === true
    && qa.headerHeightExactly20Percent === true
    && qa.brandGreenAndOriginalArtworkIntact === true
    && qa.logoSafeMarginIntact === true
    && qa.thinOuterFrameIntact === true
    && qa.productUnobscured === true
    && qa.fixedHeaderAndLogoIntact === true
    && qa.borderDoesNotCrossLogo === true
    && !(Array.isArray(qa.issues) && qa.issues.some((value) => clean(value)));
}

function buildMainTemplateImagePrompt(context, listingCase) {
  return buildBrandTemplateImagePrompt(context, listingCase, 'storefrontPortrait');
}

function productImageQaSchema() {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['approved', 'nativeMarkingsPreserved', 'uncertainTextOrigin', 'simplifiedChineseFound', 'mainlandWordingFound', 'garbledChineseFound', 'simplifiedFragments', 'mainlandFragments', 'garbledFragments', 'summary'],
    properties: {
      approved: { type: 'boolean' },
      nativeMarkingsPreserved: { type: 'boolean' },
      uncertainTextOrigin: { type: 'boolean' },
      simplifiedChineseFound: { type: 'boolean' },
      mainlandWordingFound: { type: 'boolean' },
      garbledChineseFound: { type: 'boolean' },
      simplifiedFragments: { type: 'array', maxItems: 20, items: { type: 'string' } },
      mainlandFragments: { type: 'array', maxItems: 20, items: { type: 'string' } },
      garbledFragments: { type: 'array', maxItems: 20, items: { type: 'string' } },
      summary: { type: 'string' }
    }
  };
}

function buildProductImageQaRequest(imageBase64, context, mode, model) {
  return {
    model: model || DEFAULT_IMAGE_QA_MODEL,
    store: false,
    reasoning: { effort: 'medium' },
    max_output_tokens: 3000,
    input: [{
      role: 'user',
      content: [
        {
          type: 'input_text',
          text: [
            '你是台灣電商商品圖片的發布前文字品管。請逐一檢查圖片內所有可見中文，不可因為圖片是 AI 產生就假設正確。',
            '僅後加的促銷文案、標題及圖解註記做臺灣繁體化。商品本體、按鍵、面板、螢幕、標籤及原廠包裝的原生文字即使是簡體也原樣保留，不改字、不擦除、不重畫。來源不明先保留原圖並列待查，未確認不發布該圖。',
            '最後一張是待驗成品，前面為原始來源。比對成品中的實物印字，改動、遮蓋、憑空重畫則 nativeMarkingsPreserved=false。無法區分的字標 uncertainTextOrigin=true。原生簡體不得列入問題欄位。',
            '只找出後加文案仍使用的簡體字、中國大陸用語，以及無法正常閱讀的亂碼、錯字或殘缺中文字。只回報圖片上實際看見的字，不可臆測。',
            '後加文案在圖片邊緣若有被截斷一半或排版不完整的文字，也必須列為問題；不得因仍能猜出原意就通過。',
            '繁簡字形相同的中文字不算簡體；品牌、型號、英文、數字與單位本身不算問題。',
            '若任何一項問題存在，approved 必須為 false；只有原字保留、歸屬明確且全部後加文案均為自然台灣繁體、可正常閱讀時，approved 才能為 true。',
            `圖片類型：${mode === 'main-template' ? '中性淺色商業商品主圖' : '商品介紹圖'}`,
            `商品：${context.name || '未命名商品'}`
          ].join('\n')
        },
        ...(context.qaSourceImages || []).slice(0, 4).map(url => ({ type: 'input_image', image_url: url, detail: 'high' })),
        { type: 'input_image', image_url: `data:image/${context.qaSourceImages ? 'jpeg' : 'png'};base64,${clean(imageBase64)}`, detail: 'high' }
      ]
    }],
    text: {
      format: {
        type: 'json_schema',
        name: 'taiwan_product_image_text_qa',
        strict: true,
        schema: productImageQaSchema()
      }
    }
  };
}

function buildProductImageCorrectionPrompt(qa) {
  const source = qa && typeof qa === 'object' ? qa : {};
  const issues = [];
  (Array.isArray(source.simplifiedFragments) ? source.simplifiedFragments : []).forEach((text) => issues.push(`簡體：${clean(text)}`));
  (Array.isArray(source.mainlandFragments) ? source.mainlandFragments : []).forEach((text) => issues.push(`大陸用語：${clean(text)}`));
  (Array.isArray(source.garbledFragments) ? source.garbledFragments : []).forEach((text) => issues.push(`亂碼／錯字：${clean(text)}`));
  return [
    '這張台灣電商圖片未通過文字品管。只修正下列文字問題，其他所有內容保持不變。',
    '僅後加的促銷文案、標題及圖解註記做臺灣繁體化。商品本體、按鍵、面板、螢幕、標籤及原廠包裝的原生文字即使是簡體也原樣保留，不改字、不擦除、不重畫。來源不明先保留原圖並列待查，未確認不發布該圖。',
    '只把後加文案中的簡體字改為自然台灣繁體，把中國大陸用語改為台灣常用說法；亂碼或殘缺中文字須改成可正常閱讀的正確繁體中文。',
    '嚴格保留商品、品牌、型號、顏色、尺寸、數字、單位、構圖、背景、圖示、文字位置與整體風格；不得新增未證實內容。',
    `已偵測問題：${issues.filter(Boolean).join('；') || clean(source.summary) || '中文文字未通過品管，請逐字檢查修正'}`
  ].join('\n');
}

function imageEditOutputSize(width, height) {
  const sourceWidth = Math.max(1, Number(width) || 1);
  const sourceHeight = Math.max(1, Number(height) || 1);
  const landscape = sourceWidth >= sourceHeight;
  const ratio = Math.min(3, Math.max(1, landscape ? sourceWidth / sourceHeight : sourceHeight / sourceWidth));
  const longEdge = 1536;
  const shortEdge = Math.max(512, Math.min(longEdge, Math.round((longEdge / ratio) / 16) * 16));
  return landscape ? `${longEdge}x${shortEdge}` : `${shortEdge}x${longEdge}`;
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function openAIErrorMessage(status, body) {
  const source = body && typeof body === 'object' ? body : {};
  const message = clean(source.error && source.error.message) || clean(source.message);
  const code = clean(source.error && (source.error.code || source.error.type)).toLowerCase();
  if (status === 401 || status === 403) return 'OpenAI API 金鑰無效或沒有使用權限。';
  if (status === 429 && /insufficient_quota|billing|credit/.test(code)) return 'OpenAI API 圖片額度不足，請先補充 API 額度後再試。';
  if (status === 429) return 'OpenAI 圖片服務目前速率受限，系統已等待重試；請稍後再試。';
  if (status >= 500) return 'OpenAI 服務暫時無法使用，請稍後再試。';
  return message ? `OpenAI 研究失敗：${message.slice(0, 300)}` : `OpenAI 研究失敗（HTTP ${status}）。`;
}

async function callOpenAI(apiKey, context, model, includeImages) {
  const response = await fetchWithTimeout('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(buildOpenAIRequest(context, model, includeImages))
  }, REQUEST_TIMEOUT_MS);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(openAIErrorMessage(response.status, body));
    error.status = response.status;
    error.rawBody = body;
    throw error;
  }
  return body;
}

async function discoverPublicProductPageUrls(apiKey, context, model) {
  const response = await fetchWithTimeout('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(buildProductImageSourceDiscoveryRequest(context, model))
  }, REQUEST_TIMEOUT_MS);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(openAIErrorMessage(response.status, body).replace('OpenAI 研究失敗', '公開圖片來源搜尋失敗'));
  let parsed = {};
  try { parsed = JSON.parse(responseOutputText(body) || '{}'); } catch (_) { parsed = {}; }
  const urls = [];
  (Array.isArray(parsed.pages) ? parsed.pages : []).forEach((row) => pushUrl(urls, row && row.url));
  collectResponseSourceUrls(body).forEach((url) => pushUrl(urls, url));
  return urls.slice(0, 6);
}

async function callOpenAIImage(apiKey, context, listingCase, imageUrls, model) {
  const response = await fetchWithTimeout('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(buildOpenAIImageRequest(context, listingCase, imageUrls, model))
  }, REQUEST_TIMEOUT_MS);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(openAIErrorMessage(response.status, body).replace('OpenAI 研究失敗', 'OpenAI 製圖失敗'));
    error.status = response.status;
    error.rawBody = body;
    throw error;
  }
  return body;
}

function isPrivateIpAddress(address) {
  const value = clean(address).toLowerCase();
  if (!value) return true;
  if (value === '::1' || value === '::' || value.startsWith('fc') || value.startsWith('fd') || value.startsWith('fe80:')) return true;
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  const ipv4 = mapped ? mapped[1] : value;
  if (net.isIP(ipv4) !== 4) return false;
  const parts = ipv4.split('.').map(Number);
  return parts[0] === 10 || parts[0] === 127 || parts[0] === 0 ||
    (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
    parts[0] >= 224;
}

async function assertPublicRemoteUrl(value) {
  const url = safeHttpUrl(value);
  if (!url) throw new Error('圖片網址格式不正確。');
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('圖片網址不可使用內部主機。');
  }
  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) throw new Error('圖片網址不可使用內部 IP。');
  } else {
    const addresses = await dns.lookup(host, { all: true, verbatim: true }).catch(() => []);
    if (!addresses.length || addresses.some((row) => isPrivateIpAddress(row && row.address))) {
      throw new Error('圖片網址無法安全讀取。');
    }
  }
  return url;
}

async function fetchPublicProductPage(value) {
  let url = await assertPublicRemoteUrl(value);
  for (let redirectCount = 0; redirectCount <= 5; redirectCount += 1) {
    const response = await fetchWithTimeout(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,image/avif,image/webp,image/png,image/jpeg;q=0.8,*/*;q=0.5',
        'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.7',
        'User-Agent': 'YouziProductImageImporter/1.0'
      }
    }, 90 * 1000);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = clean(response.headers.get('location'));
      if (!location || redirectCount === 5) throw new Error('商品頁轉址次數過多。');
      url = await assertPublicRemoteUrl(new URL(location, url).href);
      continue;
    }
    const contentType = clean(response.headers.get('content-type')).split(';')[0].toLowerCase();
    if (contentType.startsWith('image/')) {
      if (!response.ok) throw new Error(`無法讀取商品圖片（HTTP ${response.status}）。`);
      return { pageUrl: url, candidates: [{ url, score: 160, source: 'direct-image' }], blocked: false };
    }
    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > 5 * 1024 * 1024) throw new Error('商品頁內容過大，無法安全讀取。');
    const html = await response.text();
    if (Buffer.byteLength(html, 'utf8') > 5 * 1024 * 1024) throw new Error('商品頁內容過大，無法安全讀取。');
    if (isBlockedCommercePage(url, html, response.status)) {
      const error = new Error('商品頁要求登入或安全驗證，雲端無法直接讀取；不需要提供帳號密碼。');
      error.code = 'page-blocked';
      throw error;
    }
    if (!response.ok) throw new Error(`無法讀取商品頁（HTTP ${response.status}）。`);
    if (contentType && !/(?:html|xhtml|json|text)/.test(contentType)) throw new Error('這個網址不是可讀取的商品頁。');
    const candidates = extractImageCandidatesFromHtml(html, url);
    if (!candidates.length) throw new Error('商品頁可開啟，但沒有找到可用的商品圖片。');
    return { pageUrl: url, candidates, blocked: false };
  }
  throw new Error('無法讀取商品頁。');
}

async function downloadImageForImport(value, sourcePageUrl) {
  let url = await assertPublicRemoteUrl(value);
  for (let redirectCount = 0; redirectCount <= 4; redirectCount += 1) {
    const response = await fetchWithTimeout(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.5',
        Referer: safeHttpUrl(sourcePageUrl) || new URL(url).origin + '/',
        'User-Agent': 'YouziProductImageImporter/1.0'
      }
    }, 90 * 1000);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = clean(response.headers.get('location'));
      if (!location || redirectCount === 4) throw new Error('圖片轉址次數過多。');
      url = await assertPublicRemoteUrl(new URL(location, url).href);
      continue;
    }
    if (!response.ok) throw new Error(`無法讀取來源圖片（HTTP ${response.status}）。`);
    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > 20 * 1024 * 1024) throw new Error('來源圖片超過 20 MB。');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('來源圖片大小不正確。');
    const metadata = await sharp(bytes, { limitInputPixels: 100000000 }).metadata().catch(() => ({}));
    const width = Math.max(0, Number(metadata.width) || 0), height = Math.max(0, Number(metadata.height) || 0);
    if (!width || !height) throw new Error('來源圖片無法辨識。');
    if (Math.max(width, height) < 600 || width * height < 240000) throw new Error('圖片尺寸太小，略過圖示或縮圖。');
    const ratio = Math.max(width / height, height / width);
    if (ratio > 5) throw new Error('圖片比例過長，略過橫幅或裝飾圖。');
    const output = await sharp(bytes, { limitInputPixels: 100000000 })
      .rotate()
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
      .toBuffer();
    const outputMetadata = await sharp(output).metadata();
    return {
      bytes: output,
      contentType: 'image/jpeg',
      extension: 'jpg',
      finalUrl: url,
      width: Number(outputMetadata.width) || width,
      height: Number(outputMetadata.height) || height,
      hash: crypto.createHash('sha256').update(output).digest('hex')
    };
  }
  throw new Error('無法讀取來源圖片。');
}

async function downloadImageForEdit(value) {
  let url = await assertPublicRemoteUrl(value);
  for (let redirectCount = 0; redirectCount <= 4; redirectCount += 1) {
    const response = await fetchWithTimeout(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,*/*;q=0.7', 'User-Agent': 'YouziProductListingImageEditor/1.0' }
    }, 90 * 1000);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = clean(response.headers.get('location'));
      if (!location || redirectCount === 4) throw new Error('圖片轉址次數過多。');
      url = await assertPublicRemoteUrl(new URL(location, url).href);
      continue;
    }
    if (!response.ok) throw new Error(`無法讀取來源圖片（HTTP ${response.status}）。`);
    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > 20 * 1024 * 1024) throw new Error('來源圖片超過 20 MB。');
    const contentType = clean(response.headers.get('content-type')).split(';')[0].toLowerCase();
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) {
      throw new Error('只支援 JPG、PNG 或 WebP 來源圖片。');
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('來源圖片大小不正確。');
    const extension = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg';
    const metadata = await sharp(bytes, { limitInputPixels: 100000000 }).metadata().catch(() => ({}));
    const width = Math.max(0, Number(metadata.width) || 0), height = Math.max(0, Number(metadata.height) || 0);
    if (!width || !height) throw new Error('來源圖片無法辨識。');
    return { bytes, contentType, extension, finalUrl: url, width, height };
  }
  throw new Error('無法讀取來源圖片。');
}

async function callOpenAIImageEditWithSources(apiKey, sources, prompt, model) {
  if (!Array.isArray(sources) || !sources.length) throw new Error('找不到可編輯的來源圖片。');
  const source = sources[0];
  const form = new FormData();
  form.append('model', model || DEFAULT_IMAGE_EDIT_MODEL);
  sources.forEach((item, index) => form.append('image[]', new Blob([item.bytes], { type: item.contentType }), `source-${index + 1}.${item.extension}`));
  form.append('prompt', clean(prompt));
  form.append('quality', 'high');
  form.append('size', imageEditOutputSize(source.width, source.height));
  form.append('output_format', 'png');
  const response = await fetchWithTimeout('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form
  }, REQUEST_TIMEOUT_MS);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(openAIErrorMessage(response.status, body).replace('OpenAI 研究失敗', 'OpenAI 圖片轉換失敗'));
    error.status = response.status;
    error.rawBody = body;
    throw error;
  }
  const data = Array.isArray(body && body.data) ? body.data : [];
  const imageBase64 = clean(data[0] && data[0].b64_json);
  if (!imageBase64) throw new Error('OpenAI 沒有回傳可使用的繁體化圖片。');
  return { response: body, imageBase64, sourceFinalUrl: source.finalUrl, sourceFinalUrls: sources.map((item) => item.finalUrl) };
}

async function callOpenAIImageEdit(apiKey, sourceImageUrls, prompt, model) {
  const urls = (Array.isArray(sourceImageUrls) ? sourceImageUrls : [sourceImageUrls]).map(safeHttpUrl).filter(Boolean).slice(0, 5);
  if (!urls.length) throw new Error('找不到可編輯的來源圖片。');
  const sources = [];
  for (const url of urls) sources.push(await downloadImageForEdit(url));
  return callOpenAIImageEditWithSources(apiKey, sources, prompt, model);
}

async function callOpenAIImageEditBytes(apiKey, imageBytes, prompt, model) {
  const bytes = Buffer.isBuffer(imageBytes) ? imageBytes : Buffer.from(imageBytes || []);
  if (!bytes.length || bytes.length > 25 * 1024 * 1024) throw new Error('待修正圖片大小不正確。');
  const metadata = await sharp(bytes, { limitInputPixels: 100000000 }).metadata().catch(() => ({}));
  const width = Math.max(0, Number(metadata.width) || 0), height = Math.max(0, Number(metadata.height) || 0);
  if (!width || !height) throw new Error('待修正圖片無法辨識。');
  return callOpenAIImageEditWithSources(apiKey, [{ bytes, contentType: 'image/png', extension: 'png', finalUrl: '', width, height }], prompt, model);
}

async function composeLockedBrandTemplate(imageBytes, role) {
  const profile = BRAND_TEMPLATE_PROFILES[role];
  if (!profile) return Buffer.from(imageBytes);
  const [template, overlay] = await Promise.all([
    downloadImageForEdit(profile.url),
    downloadImageForEdit(profile.overlayUrl)
  ]);
  const templateHash = crypto.createHash('sha256').update(template.bytes).digest('hex');
  const overlayHash = crypto.createHash('sha256').update(overlay.bytes).digest('hex');
  if (templateHash !== profile.sha256 || overlayHash !== profile.overlaySha256) {
    throw new Error(`品牌母版 ${BRAND_TEMPLATE_VERSION} 尚未同步完成，已停止產圖以避免使用舊版 Logo／框線圖層。`);
  }
  const content = await sharp(Buffer.from(imageBytes))
    .resize(profile.panel.width, profile.panel.height, {
      fit: 'contain', background: { r: 255, g: 250, b: 240, alpha: 1 }, withoutEnlargement: false
    })
    .png()
    .toBuffer();
  return sharp(template.bytes)
    .resize(profile.widthPx, profile.heightPx, { fit: 'fill' })
    .composite([
      { input: content, left: profile.panel.left, top: profile.panel.top },
      { input: overlay.bytes, left: 0, top: 0 }
    ])
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
}

async function normalizeGeneratedListingImage(imageBytes, role) {
  if (BRAND_TEMPLATE_PROFILES[role]) return composeLockedBrandTemplate(imageBytes, role);
  if (role === 'cleanMain') {
    return sharp(Buffer.from(imageBytes))
      .resize(1000, 1000, { fit: 'contain', background: '#ffffff', withoutEnlargement: false })
      .flatten({ background: '#ffffff' })
      .png({ compressionLevel: 9, adaptiveFiltering: true })
      .toBuffer();
  }
  return Buffer.from(imageBytes);
}

async function encodePlatformListingImage(imageBytes) {
  const input = Buffer.from(imageBytes);
  for (const quality of [92, 88, 84, 80, 76, 72, 68]) {
    const output = await sharp(input)
      .flatten({ background: '#ffffff' })
      .jpeg({ quality, chromaSubsampling: '4:4:4', mozjpeg: true })
      .toBuffer();
    if (output.length <= 1_000_000) return output;
  }
  throw new Error('完成圖壓縮後仍超過 1,000,000 bytes。');
}

async function callOpenAIImageQa(apiKey, imageBase64, context, mode, model) {
  const response = await fetchWithTimeout('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(buildProductImageQaRequest(imageBase64, context, mode, model))
  }, REQUEST_TIMEOUT_MS);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(openAIErrorMessage(response.status, body).replace('OpenAI 研究失敗', '圖片繁體文字檢查失敗'));
    error.status = response.status;
    error.rawBody = body;
    throw error;
  }
  let result = null;
  try { result = JSON.parse(responseOutputText(body) || '{}'); } catch (_) { result = null; }
  if (!result || typeof result.approved !== 'boolean') throw new Error('圖片繁體文字檢查沒有回傳有效結果。');
  const hasReportedIssue = result.simplifiedChineseFound === true || result.mainlandWordingFound === true || result.garbledChineseFound === true ||
    [].concat(result.simplifiedFragments || [], result.mainlandFragments || [], result.garbledFragments || []).some((value) => clean(value));
  result.approved = result.approved === true && !hasReportedIssue && result.nativeMarkingsPreserved === true && result.uncertainTextOrigin === false;
  return result;
}

async function callOpenAIBrandCommercialPosterQa(apiKey, imageBase64, context, role, styleAssignment, model) {
  const response = await fetchWithTimeout('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(buildBrandCommercialPosterQaRequest(imageBase64, context, role, styleAssignment, model))
  }, REQUEST_TIMEOUT_MS);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(openAIErrorMessage(response.status, body).replace('OpenAI 研究失敗', '商業海報視覺檢查失敗'));
    error.status = response.status;
    error.rawBody = body;
    throw error;
  }
  let result = null;
  try { result = JSON.parse(responseOutputText(body) || '{}'); } catch (_) { result = null; }
  if (!result || typeof result.approved !== 'boolean') throw new Error('商業海報視覺檢查沒有回傳有效結果。');
  result.approved = brandCommercialPosterQaPasses(result);
  return result;
}

function isRetryableOpenAIImageError(error) {
  const status = Number(error && error.status) || 0;
  const rawError = error && error.rawBody && error.rawBody.error || {};
  const code = clean(rawError.code || rawError.type).toLowerCase();
  if (/insufficient_quota|billing|credit|account_deactivated/.test(code)) return false;
  return [408, 409, 425, 429, 500, 502, 503, 504].includes(status);
}

async function withOpenAIImageRetry(work, delays = [30000, 60000, 120000]) {
  let lastError = null;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await work(attempt + 1);
    } catch (error) {
      lastError = error;
      if (!isRetryableOpenAIImageError(error) || attempt >= delays.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(delays[attempt]) || 0)));
    }
  }
  throw lastError || new Error('OpenAI 圖片處理失敗。');
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function run() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = { ok: true, value: await worker(items[index], index) };
      } catch (error) {
        results[index] = { ok: false, error };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () => run()));
  return results;
}

function responseGeneratedImageBase64(response) {
  const output = Array.isArray(response && response.output) ? response.output : [];
  for (const item of output) {
    if (item && item.type === 'image_generation_call' && clean(item.result)) return clean(item.result);
  }
  return '';
}

function firebaseDownloadUrl(bucketName, objectPath, token) {
  return `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucketName)}/o/${encodeURIComponent(objectPath)}?alt=media&token=${encodeURIComponent(token)}`;
}

function responseOutputText(response) {
  const direct = clean(response && response.output_text);
  if (direct) return direct;
  const output = Array.isArray(response && response.output) ? response.output : [];
  for (const item of output) {
    const content = Array.isArray(item && item.content) ? item.content : [];
    for (const part of content) {
      if (part && part.type === 'output_text' && clean(part.text)) return clean(part.text);
    }
  }
  return '';
}

function collectResponseSourceUrls(response) {
  const urls = [];
  const seen = new Set();
  function visit(value, depth) {
    if (!value || depth > 8) return;
    if (typeof value === 'string') return;
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, depth + 1));
      return;
    }
    if (typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (value.type === 'url_citation' || value.type === 'web_search_result' || value.type === 'source') {
      pushUrl(urls, value.url || value.href);
    }
    if (value.sources) visit(value.sources, depth + 1);
    if (value.annotations) visit(value.annotations, depth + 1);
    if (value.output) visit(value.output, depth + 1);
    if (value.content) visit(value.content, depth + 1);
    if (value.action) visit(value.action, depth + 1);
  }
  visit(response, 0);
  return urls.slice(0, 20);
}

function parseResearchResponse(response) {
  const text = responseOutputText(response);
  if (!text) throw new Error('OpenAI 沒有回傳可使用的商品資料。');
  let result;
  try {
    result = JSON.parse(text);
  } catch (_) {
    throw new Error('OpenAI 回傳格式不完整，請重新研究。');
  }
  const citedUrls = collectResponseSourceUrls(response);
  const modelUrls = [];
  pushUrl(modelUrls, result.productResearchSourceUrls);
  const sourceUrls = [];
  citedUrls.concat(modelUrls).forEach((url) => {
    url = safeHttpUrl(url);
    if (url && !sourceUrls.includes(url)) sourceUrls.push(url);
  });
  result.productResearchSourceUrls = sourceUrls.slice(0, 20);
  result.packageResearchSourceUrl = safeHttpUrl(result.packageResearchSourceUrl);
  ['easyStoreHtml', 'momoHtml', 'coupangDescriptionHtml'].forEach((key) => {
    result[key] = sanitizeSafeProductHtml(result[key]);
  });
  result.fieldEvidence = (Array.isArray(result.fieldEvidence) ? result.fieldEvidence : []).map((row) => ({
    field: clean(row && row.field), sourceUrl: safeHttpUrl(row && row.sourceUrl),
    note: clean(row && row.note), confidence: ['high', 'medium', 'low'].includes(clean(row && row.confidence)) ? clean(row.confidence) : 'low'
  })).filter((row) => row.field && row.note).slice(0, 60);
  result.sourceConflicts = (Array.isArray(result.sourceConflicts) ? result.sourceConflicts : []).map((row) => ({
    field: clean(row && row.field), values: (Array.isArray(row && row.values) ? row.values : []).map(clean).filter(Boolean).slice(0, 10), note: clean(row && row.note)
  })).filter((row) => row.field && row.note).slice(0, 20);
  return result;
}

function mergeSourceUrls(existing, researched) {
  const result = [];
  (Array.isArray(existing) ? existing : []).concat(Array.isArray(researched) ? researched : []).forEach((value) => {
    const url = safeHttpUrl(value);
    if (url && !result.includes(url)) result.push(url);
  });
  return result.slice(0, 20);
}

function normalizeShopeeAttributeValues(value) {
  const rows = Array.isArray(value) ? value : [];
  const seen = new Set();
  const result = [];
  rows.forEach((row) => {
    const label = clean(row && row.label).slice(0, 120);
    const fieldValue = clean(row && row.value).slice(0, 300);
    const confidence = ['high', 'medium', 'low'].includes(clean(row && row.confidence))
      ? clean(row.confidence) : 'low';
    if (!label || !fieldValue) return;
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push({
      label,
      value: fieldValue,
      confidence,
      note: clean(row && row.note).slice(0, 500) || null
    });
  });
  return result.slice(0, 30);
}

function fillBlank(update, existing, key, value, filledFields, preservedFields, replaceExisting) {
  const existingValue = clean(existing[key]);
  if (existingValue && !replaceExisting) {
    if (clean(value)) preservedFields.push(key);
    return;
  }
  const normalized = clean(value);
  if (!normalized) {
    if (existingValue && replaceExisting) {
      update[key] = '';
      filledFields.push(key);
    }
    return;
  }
  update[key] = normalized;
  filledFields.push(key);
}

function normalizeResearchShopeeData(result, meta) {
  const source = { ...(result || {}) };
  const context = { ...((meta && meta.context) || {}), ...source };
  source.shopeeCategoryPath = shopeeTaxonomy.formatCategoryPath(source.shopeeCategoryPath, context);
  const template = shopeeTaxonomy.templateAttributeRows(context, source.shopeeCategoryPath);
  let attributes = normalizeShopeeAttributeValues(source.shopeeAttributeValues);
  if (template.length) {
    const fields = new Map(template.map((row) => [clean(row.label).toLowerCase(), row]));
    attributes = attributes.filter((row) => fields.has(clean(row.label).toLowerCase())).map((row) => {
      const field = fields.get(clean(row.label).toLowerCase());
      if (!field.manualConfirmation) return row;
      return {
        ...row,
        confidence: 'low',
        note: [clean(row.note), '此欄位必須由管理者依店家實際政策確認'].filter(Boolean).join('；')
      };
    });
    const existing = new Set(attributes.map((row) => clean(row.label).toLowerCase()));
    template.forEach((field) => {
      const key = clean(field.label).toLowerCase();
      if (existing.has(key) || !clean(field.defaultValue)) return;
      attributes.push({
        label: field.label,
        value: clean(field.defaultValue),
        confidence: 'high',
        note: clean(field.research) || '分類模板固定值'
      });
      existing.add(key);
    });
  }
  source.shopeeAttributeValues = attributes.slice(0, 30);
  return source;
}

function buildResearchUpdate(existingCase, result, meta) {
  const existing = existingCase || {};
  result = normalizeResearchShopeeData(result, meta);
  const update = {};
  const filledFields = [];
  const preservedFields = [];
  const replaceFields = new Set(Array.isArray(meta.replaceFields) ? meta.replaceFields.map(clean).filter(Boolean) : []);
  fillBlank(update, existing, 'researchedProductName', result.identifiedProductName, filledFields, preservedFields, replaceFields.has('researchedProductName'));
  RESEARCH_STRING_FIELDS.filter((key) => key !== 'shopeeCategoryPath').forEach((key) => {
    fillBlank(update, existing, key, result[key], filledFields, preservedFields, replaceFields.has(key));
  });
  const normalizedExistingCategory = shopeeTaxonomy.formatCategoryPath(existing.shopeeCategoryPath, {
    ...((meta && meta.context) || {}),
    ...existing,
    ...result
  });
  if (clean(result.shopeeCategoryPath) && clean(result.shopeeCategoryPath) !== clean(normalizedExistingCategory)) {
    update.shopeeCategoryPath = clean(result.shopeeCategoryPath);
    filledFields.push('shopeeCategoryPath');
  } else if (clean(normalizedExistingCategory) && clean(existing.shopeeCategoryPath) !== clean(normalizedExistingCategory)) {
    update.shopeeCategoryPath = clean(normalizedExistingCategory);
    filledFields.push('shopeeCategoryPath');
  } else if (!clean(existing.shopeeCategoryPath) && clean(result.shopeeCategoryPath)) {
    update.shopeeCategoryPath = clean(result.shopeeCategoryPath);
    filledFields.push('shopeeCategoryPath');
  }
  const storedShopeeAttributes = normalizeShopeeAttributeValues(existing.shopeeAttributeValues);
  const attributeTemplate = shopeeTaxonomy.templateAttributeRows({
    ...((meta && meta.context) || {}),
    ...existing,
    ...result
  }, result.shopeeCategoryPath || normalizedExistingCategory);
  const allowedAttributeLabels = new Set(attributeTemplate.map((row) => clean(row.label).toLowerCase()));
  const existingShopeeAttributes = attributeTemplate.length
    ? storedShopeeAttributes.filter((row) => allowedAttributeLabels.has(clean(row.label).toLowerCase()))
    : storedShopeeAttributes;
  const researchedShopeeAttributes = normalizeShopeeAttributeValues(result.shopeeAttributeValues);
  if (replaceFields.has('shopeeAttributeValues')) {
    update.shopeeAttributeValues = researchedShopeeAttributes;
    filledFields.push('shopeeAttributeValues');
  } else {
    const mergedAttributes = [...existingShopeeAttributes];
    const seenAttributes = new Set(mergedAttributes.map((row) => clean(row.label).toLowerCase()));
    researchedShopeeAttributes.forEach((row) => {
      const key = clean(row.label).toLowerCase();
      if (seenAttributes.has(key)) return;
      mergedAttributes.push(row);
      seenAttributes.add(key);
    });
    if (JSON.stringify(mergedAttributes) !== JSON.stringify(storedShopeeAttributes)) {
      update.shopeeAttributeValues = mergedAttributes.slice(0, 30);
      filledFields.push('shopeeAttributeValues');
    } else if (existingShopeeAttributes.length && researchedShopeeAttributes.length) {
      preservedFields.push('shopeeAttributeValues');
    }
  }
  update.identityStatus = ['confirmed', 'possible', 'conflict', 'not_found'].includes(clean(result.identityStatus)) ? clean(result.identityStatus) : 'not_found';
  update.fieldEvidence = Array.isArray(result.fieldEvidence) ? result.fieldEvidence : [];
  update.sourceConflicts = Array.isArray(result.sourceConflicts) ? result.sourceConflicts : [];

  const sourceUrls = mergeSourceUrls(existing.productResearchSourceUrls, result.productResearchSourceUrls);
  if (sourceUrls.length) update.productResearchSourceUrls = sourceUrls;

  const manualPackage = clean(existing.packageResearchStatus) === 'manual' || clean(existing.packageMeasurementMode) === 'measured';
  if (manualPackage) {
    preservedFields.push('shippingDecision', 'packageDimensions');
  } else {
    const decision = ['convenience', 'home', 'freight'].includes(clean(result.shippingDecision)) ? clean(result.shippingDecision) : '';
    if (!clean(existing.shippingDecision) && decision) {
      update.shippingDecision = decision;
      filledFields.push('shippingDecision');
    } else if (clean(existing.shippingDecision) && decision) {
      preservedFields.push('shippingDecision');
    }

    const dimensionMap = {
      packageLengthCm: numberOrNull(result.packageLengthCm),
      packageWidthCm: numberOrNull(result.packageWidthCm),
      packageHeightCm: numberOrNull(result.packageHeightCm),
      packageWeightKg: numberOrNull(result.packageWeightKg)
    };
    Object.entries(dimensionMap).forEach(([key, value]) => {
      if (numberOrNull(existing[key]) !== null) {
        if (value !== null) preservedFields.push(key);
      } else if (value !== null) {
        update[key] = value;
        filledFields.push(key);
      }
    });

    const finalDecision = clean(existing.shippingDecision) || clean(update.shippingDecision);
    const finalDimensions = {
      packageLengthCm: numberOrNull(existing.packageLengthCm) || numberOrNull(update.packageLengthCm),
      packageWidthCm: numberOrNull(existing.packageWidthCm) || numberOrNull(update.packageWidthCm),
      packageHeightCm: numberOrNull(existing.packageHeightCm) || numberOrNull(update.packageHeightCm),
      packageWeightKg: numberOrNull(existing.packageWeightKg) || numberOrNull(update.packageWeightKg)
    };
    const hasAnyDimension = Object.values(finalDimensions).some((value) => value !== null);
    if (finalDecision === 'convenience' && !hasAnyDimension) {
      Object.assign(update, { packageLengthCm: 40, packageWidthCm: 30, packageHeightCm: 10, packageWeightKg: 1 });
      filledFields.push('packageLengthCm', 'packageWidthCm', 'packageHeightCm', 'packageWeightKg');
    }

    const measurementMode = clean(result.packageMeasurementMode);
    const finalHasAllDimensions = ['packageLengthCm', 'packageWidthCm', 'packageHeightCm', 'packageWeightKg']
      .every((key) => numberOrNull(existing[key]) !== null || numberOrNull(update[key]) !== null);
    if (!clean(existing.packageMeasurementMode) && finalHasAllDimensions) {
      update.packageMeasurementMode = measurementMode === 'verified' ? 'provided' : 'estimated';
    }
    const packageSource = safeHttpUrl(result.packageResearchSourceUrl);
    if (!safeHttpUrl(existing.packageResearchSourceUrl) && packageSource) update.packageResearchSourceUrl = packageSource;
    if (!clean(existing.packageResearchNote) && clean(result.packageResearchNote)) update.packageResearchNote = clean(result.packageResearchNote);
    if (!clean(existing.packageResearchStatus) || clean(existing.packageResearchStatus) === 'not-searched') {
      update.packageResearchStatus = finalHasAllDimensions && packageSource ? 'found' : 'not-found';
    }
  }

  const merged = { ...existing, ...update };
  const richDescriptionStatus = richDescriptionTargetStatus(merged.productDescription || merged.commonProductDescription);
  const coreReady = !!((clean(merged.researchedProductName) || clean(merged.productName))
    && clean(merged.productDescription || merged.commonProductDescription) && richDescriptionStatus.ready);
  const platformReady = !!(
    clean(merged.shopeeTitle) && clean(merged.shopeeDescription) &&
    clean(merged.momoGoodsName) && clean(merged.momoHtml) &&
    clean(merged.coupangTitle) && clean(merged.coupangDescriptionHtml)
  );
  const ready = coreReady && platformReady;
  update.productResearchStatus = ready ? 'researched' : 'partial';
  if (!['published', 'archived'].includes(clean(existing.caseStatus))) update.caseStatus = ready ? 'ready' : 'draft';
  update.productResearchUpdatedAt = admin.firestore.FieldValue.serverTimestamp();
  const researchMissingFields = (Array.isArray(result.missingFields) ? result.missingFields : []).map(clean).filter(Boolean).slice(0, 30);
  if (!richDescriptionStatus.ready) researchMissingFields.push('商品特色 10 點、使用方式／適用情境 10 點與完整商品規格');
  update.aiResearch = {
    status: 'completed',
    requestId: meta.requestId,
    responseId: clean(meta.responseId),
    model: meta.model,
    confidence: ['high', 'medium', 'low'].includes(clean(result.confidence)) ? clean(result.confidence) : 'low',
    imageEvidenceUsed: result.imageEvidenceUsed === true && meta.imageCount > 0,
    imageCount: meta.imageCount,
    inputFingerprint: meta.inputFingerprint,
    researchSummary: clean(result.researchSummary),
    identityStatus: update.identityStatus,
    evidenceCount: update.fieldEvidence.length,
    conflictCount: update.sourceConflicts.length,
    richDescriptionStatus,
    missingFields: Array.from(new Set(researchMissingFields)).slice(0, 30),
    filledFields: Array.from(new Set(filledFields)),
    preservedManualFields: Array.from(new Set(preservedFields)),
    completedAt: admin.firestore.FieldValue.serverTimestamp()
  };
  update.updatedAt = admin.firestore.FieldValue.serverTimestamp();
  update.updatedBy = 'OpenAI 上架整理';
  update.schemaVersion = 8;
  return { update, ready, filledFields: update.aiResearch.filledFields };
}

function shouldRetryWithoutImages(error) {
  if (!error || !error.status || ![400, 422].includes(Number(error.status))) return false;
  const text = clean(error.message).toLowerCase();
  return /image|圖片|download|fetch|url/.test(text);
}

async function researchWithOpenAI(apiKey, context, model) {
  let response;
  let imageCount = context.imageUrls.length;
  try {
    response = await callOpenAI(apiKey, context, model, imageCount > 0);
  } catch (error) {
    if (!imageCount || !shouldRetryWithoutImages(error)) throw error;
    console.warn('Product AI research image input failed; retrying with text only.', error.message);
    response = await callOpenAI(apiKey, context, model, false);
    imageCount = 0;
  }
  return { response, result: parseResearchResponse(response), imageCount };
}

function registerProductAiResearch(target) {
  target.researchProductListingCase = onCall({
    region: [REGION, 'asia-east1'],
    timeoutSeconds: 540,
    memory: '1GiB',
    secrets: [OPENAI_API_KEY],
    enforceAppCheck: false
  }, async (request) => {
    if (!isAllowedManager(request)) throw new HttpsError('permission-denied', '請先使用管理者帳號登入。');
    if (CODEX_ONLY_LISTING_MODE) throw new HttpsError('failed-precondition', '目前商品流程已改為只交給指定 Codex 對話處理，不會從網頁啟動 OpenAI。');
    const productId = clean(request && request.data && request.data.productId);
    const force = request && request.data && request.data.force === true;
    if (!productId || productId.length > 200 || productId.includes('/')) {
      throw new HttpsError('invalid-argument', '商品 ID 格式不正確。');
    }

    const db = admin.firestore();
    const productRef = db.collection(PRODUCT_COLLECTION).doc(productId);
    const caseRef = db.collection(LISTING_CASE_COLLECTION).doc(productId);
    const [productSnap, caseSnap] = await Promise.all([productRef.get(), caseRef.get()]);
    if (!productSnap.exists) throw new HttpsError('not-found', '找不到中央商品主檔。');
    const existingCase = caseSnap.exists ? caseSnap.data() || {} : {};
    const context = buildProductContext(productId, productSnap.data() || {}, existingCase);
    if (!context.name && !context.brand && !context.model && !context.imageUrls.length && !context.referenceUrls.length) {
      throw new HttpsError('failed-precondition', '商品名稱、品牌、型號、參考網址與圖片都不足，無法整理上架資料。');
    }
    const inputFingerprint = fingerprintProduct(context);
    const existingAi = existingCase.aiResearch && typeof existingCase.aiResearch === 'object' ? existingCase.aiResearch : {};
    if (!force && clean(existingAi.status) === 'completed' && clean(existingAi.inputFingerprint) === inputFingerprint) {
      return { ok: true, status: 'completed', cached: true, productId, aiResearch: existingAi };
    }

    const requestId = `AI-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const lockResult = await db.runTransaction(async (transaction) => {
      const latestSnap = await transaction.get(caseRef);
      const latest = latestSnap.exists ? latestSnap.data() || {} : {};
      const latestAi = latest.aiResearch && typeof latest.aiResearch === 'object' ? latest.aiResearch : {};
      const runningAt = timestampMillis(latestAi.startedAt);
      if (clean(latestAi.status) === 'running' && runningAt && Date.now() - runningAt < LOCK_TTL_MS) {
        return { acquired: false, requestId: clean(latestAi.requestId) };
      }
      const seed = {
        productId,
        productSku: context.sku,
        productName: context.name,
        productImageUrl: context.imageUrls[0] || '',
        caseStatus: ['published', 'archived'].includes(clean(latest.caseStatus)) ? clean(latest.caseStatus) : 'researching',
        aiResearch: {
          status: 'running',
          requestId,
          model: clean(process.env.OPENAI_PRODUCT_RESEARCH_MODEL) || DEFAULT_MODEL,
          inputFingerprint,
          imageCount: context.imageUrls.length,
          filledFields: Array.isArray(latestAi.filledFields) ? latestAi.filledFields : [],
          startedAt: admin.firestore.FieldValue.serverTimestamp()
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: 'OpenAI 上架整理',
        schemaVersion: 8
      };
      if (!latestSnap.exists) {
        seed.createdAt = admin.firestore.FieldValue.serverTimestamp();
        seed.createdBy = 'OpenAI 自動研究';
      }
      transaction.set(caseRef, seed, { merge: true });
      return { acquired: true, requestId };
    });
    if (!lockResult.acquired) {
      return { ok: true, status: 'running', productId, requestId: lockResult.requestId };
    }

    const model = clean(process.env.OPENAI_PRODUCT_RESEARCH_MODEL) || DEFAULT_MODEL;
    try {
      let apiKey = '';
      try { apiKey = clean(OPENAI_API_KEY.value()); } catch (_) { apiKey = clean(process.env.OPENAI_API_KEY); }
      if (!apiKey || apiKey === 'OPENAI_API_KEY_NOT_CONFIGURED') {
        throw new Error('OpenAI API 尚未設定，請先設定 Firebase Secret：OPENAI_API_KEY。');
      }
      const researched = await researchWithOpenAI(apiKey, context, model);
      const latestCaseSnap = await caseRef.get();
      const latestCase = latestCaseSnap.exists ? latestCaseSnap.data() || {} : {};
      const latestAi = latestCase.aiResearch && typeof latestCase.aiResearch === 'object' ? latestCase.aiResearch : {};
      if (clean(latestAi.requestId) !== requestId) {
        return { ok: true, status: clean(latestAi.status) || 'superseded', productId, requestId, superseded: true };
      }
      const merged = buildResearchUpdate(latestCase, researched.result, {
        requestId,
        responseId: researched.response && researched.response.id,
        model,
        imageCount: researched.imageCount,
        inputFingerprint,
        context,
        replaceFields: force && Array.isArray(latestAi.filledFields) ? latestAi.filledFields : []
      });
      await caseRef.set(merged.update, { merge: true });
      await db.collection('opsAuditLogs').add({
        action: 'OpenAI 整理商品上架資料',
        entityType: 'productListingCase',
        entityId: productId,
        summary: `${context.sku || productId}｜${context.name || '未命名商品'}｜補入 ${merged.filledFields.length} 個欄位`,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: normalizeEmail(request.auth && request.auth.token && request.auth.token.email) || '管理者',
        version: '2026.08.12-product-listing-ai-v5'
      });
      return {
        ok: true,
        status: 'completed',
        productId,
        requestId,
        model,
        ready: merged.ready,
        imageCount: researched.imageCount,
        filledFields: merged.filledFields,
        sourceCount: merged.update.productResearchSourceUrls ? merged.update.productResearchSourceUrls.length : 0,
        confidence: merged.update.aiResearch.confidence
      };
    } catch (error) {
      const message = clean(error && error.message) || 'OpenAI 商品上架資料整理失敗。';
      console.error('researchProductListingCase failed:', error);
      await caseRef.set({
        caseStatus: ['published', 'archived'].includes(clean(existingCase.caseStatus)) ? clean(existingCase.caseStatus) : 'draft',
        aiResearch: {
          status: 'failed',
          requestId,
          model,
          inputFingerprint,
          error: message.slice(0, 500),
          failedAt: admin.firestore.FieldValue.serverTimestamp()
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: 'OpenAI 上架整理'
      }, { merge: true }).catch(() => {});
      if (error instanceof HttpsError) throw error;
      if (/尚未設定/.test(message)) throw new HttpsError('failed-precondition', message);
      if (/用量|速率限制/.test(message)) throw new HttpsError('resource-exhausted', message);
      throw new HttpsError('internal', message);
    }
  });

  target.importProductListingImages = onCall({
    region: [REGION, 'asia-east1'],
    timeoutSeconds: 540,
    memory: '2GiB',
    secrets: [OPENAI_API_KEY],
    enforceAppCheck: false
  }, async (request) => {
    if (!isAllowedManager(request)) throw new HttpsError('permission-denied', '請先使用管理者帳號登入。');
    if (CODEX_ONLY_LISTING_MODE) throw new HttpsError('failed-precondition', '目前商品流程已改為只交給指定 Codex 對話處理，不會從網頁啟動 OpenAI。');
    const productId = clean(request && request.data && request.data.productId);
    if (!productId || productId.length > 200 || productId.includes('/')) {
      throw new HttpsError('invalid-argument', '商品 ID 格式不正確。');
    }
    const requestedPageUrls = [];
    pushUrlRows(requestedPageUrls, request && request.data && request.data.pageUrls);
    if (requestedPageUrls.length > 3) {
      throw new HttpsError('invalid-argument', '商品網址一次最多提供 3 個。');
    }
    const db = admin.firestore();
    const productRef = db.collection(PRODUCT_COLLECTION).doc(productId);
    const caseRef = db.collection(LISTING_CASE_COLLECTION).doc(productId);
    const [productSnap, caseSnap] = await Promise.all([productRef.get(), caseRef.get()]);
    if (!productSnap.exists || !caseSnap.exists) throw new HttpsError('not-found', '找不到商品或上架案件。');
    const product = productSnap.data() || {};
    const listingCase = caseSnap.data() || {};
    const context = buildProductContext(productId, product, listingCase);
    const existingImageUrls = [];
    pushUrlRows(existingImageUrls, listingCase.referenceImageUrls);
    const availableSlots = Math.max(0, Math.min(
      IMAGE_IMPORT_MAX_IMAGES - existingImageUrls.length,
      IMAGE_IMPORT_TARGET_IMAGES - existingImageUrls.length
    ));
    if (!availableSlots) throw new HttpsError('failed-precondition', '這件商品已經有 12 張來源圖片；如需替換，請先移除不需要的圖片，或直接上傳新圖片。');

    const initialPageUrls = [];
    [requestedPageUrls, listingCase.referenceUrls, listingCase.productResearchSourceUrls, context.referenceUrls]
      .forEach((value) => pushUrlRows(initialPageUrls, value));
    const pageResults = [];
    const failures = [];
    const candidateMap = new Map();
    function failureRow(pageUrl, error) {
      let host = '';
      try { host = new URL(pageUrl).hostname; } catch (_) { host = clean(pageUrl).slice(0, 120); }
      return {
        pageUrl: safeHttpUrl(pageUrl),
        host,
        blocked: clean(error && error.code) === 'page-blocked',
        message: (clean(error && error.message) || '無法讀取此頁').slice(0, 240)
      };
    }
    async function collectPages(urls, origin) {
      const unique = [];
      (urls || []).forEach((url) => {
        url = safeHttpUrl(url);
        if (url && !pageResults.some((row) => row.requestedUrl === url) && !unique.includes(url)) unique.push(url);
      });
      const results = await mapWithConcurrency(unique.slice(0, IMAGE_IMPORT_PAGE_LIMIT), 2, async (pageUrl) => {
        const result = await fetchPublicProductPage(pageUrl);
        return { ...result, requestedUrl: pageUrl, origin };
      });
      results.forEach((row, index) => {
        const requestedUrl = unique[index];
        if (!row.ok) {
          failures.push(failureRow(requestedUrl, row.error));
          pageResults.push({ requestedUrl, origin, ok: false });
          return;
        }
        const page = row.value;
        pageResults.push({ requestedUrl, pageUrl: page.pageUrl, origin, ok: true, imageCount: page.candidates.length });
        page.candidates.forEach((candidate) => {
          if (existingImageUrls.includes(candidate.url)) return;
          const current = candidateMap.get(candidate.url);
          const next = { ...candidate, sourcePageUrl: page.pageUrl, origin };
          if (!current || next.score > current.score) candidateMap.set(candidate.url, next);
        });
      });
    }

    await caseRef.set({
      lastImageImport: {
        status: 'running',
        requestedPageCount: initialPageUrls.length,
        startedAt: admin.firestore.FieldValue.serverTimestamp()
      },
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedBy: '商品網址圖片匯入'
    }, { merge: true });

    try {
      await collectPages(initialPageUrls, 'provided');
      let searchedPublicSources = false;
      if (candidateMap.size < Math.max(6, availableSlots)) {
        let apiKey = '';
        try { apiKey = clean(OPENAI_API_KEY.value()); } catch (_) { apiKey = clean(process.env.OPENAI_API_KEY); }
        if (apiKey && apiKey !== 'OPENAI_API_KEY_NOT_CONFIGURED') {
          try {
            const discovered = await discoverPublicProductPageUrls(apiKey, context, clean(process.env.OPENAI_PRODUCT_RESEARCH_MODEL) || DEFAULT_MODEL);
            const alreadyTried = new Set(pageResults.map((row) => row.requestedUrl));
            const additional = discovered.filter((url) => !alreadyTried.has(url));
            if (additional.length) {
              searchedPublicSources = true;
              await collectPages(additional, 'public-search');
            }
          } catch (error) {
            failures.push(failureRow('https://api.openai.com/v1/responses', error));
          }
        }
      }

      const candidates = Array.from(candidateMap.values())
        .sort((a, b) => b.score - a.score || a.url.localeCompare(b.url))
        .slice(0, Math.min(24, IMAGE_IMPORT_CANDIDATE_LIMIT));
      const downloaded = [];
      const seenHashes = new Set();
      for (let offset = 0; offset < candidates.length && downloaded.length < availableSlots; offset += 4) {
        const batch = candidates.slice(offset, offset + 4);
        const rows = await mapWithConcurrency(batch, 3, async (candidate) => ({ candidate, image: await downloadImageForImport(candidate.url, candidate.sourcePageUrl) }));
        rows.forEach((row) => {
          if (!row.ok || downloaded.length >= availableSlots) return;
          if (seenHashes.has(row.value.image.hash)) return;
          seenHashes.add(row.value.image.hash);
          downloaded.push(row.value);
        });
      }
      if (!downloaded.length) {
        const blocked = failures.some((row) => row.blocked);
        throw new Error(blocked
          ? '供應商頁要求登入或安全驗證，雲端無法直接讀取；系統已嘗試同型號公開頁，但仍找不到足夠圖片。請直接上傳截圖或原圖，不需要提供帳號密碼。'
          : '目前網址與同型號公開頁都沒有找到尺寸足夠的商品圖片；可以改貼原廠商品頁，或直接上傳截圖。');
      }

      const bucket = storageRouting.writeBucket();
      const imported = [];
      for (let index = 0; index < downloaded.length; index += 1) {
        const row = downloaded[index], downloadToken = crypto.randomUUID();
        const objectPath = `ops-product-listing-cases/${productId}/references/imported/${Date.now()}-${String(index + 1).padStart(2, '0')}-${row.image.hash.slice(0, 10)}.jpg`;
        await bucket.file(objectPath).save(row.image.bytes, {
          resumable: false,
          metadata: {
            contentType: 'image/jpeg',
            cacheControl: 'public,max-age=31536000,immutable',
            metadata: {
              firebaseStorageDownloadTokens: downloadToken,
              productId,
              importedBy: 'product-page-image-import',
              sourcePageUrl: clean(row.candidate.sourcePageUrl).slice(0, 1000),
              sourceImageUrl: clean(row.image.finalUrl).slice(0, 1000)
            }
          }
        });
        imported.push({
          id: crypto.randomUUID(),
          url: firebaseDownloadUrl(bucket.name, objectPath, downloadToken),
          sourcePageUrl: safeHttpUrl(row.candidate.sourcePageUrl),
          sourceImageUrl: safeHttpUrl(row.image.finalUrl),
          width: row.image.width,
          height: row.image.height,
          importedAt: new Date().toISOString()
        });
      }
      const referenceImageUrls = existingImageUrls.concat(imported.map((row) => row.url)).slice(0, IMAGE_IMPORT_MAX_IMAGES);
      const selectedImageUrls = [];
      [listingCase.selectedReferenceImageUrls, imported.map((row) => row.url)].forEach((value) => pushUrlRows(selectedImageUrls, value));
      const existingImported = Array.isArray(listingCase.importedReferenceImages) ? listingCase.importedReferenceImages : [];
      await caseRef.set({
        referenceImageUrls,
        selectedReferenceImageUrls: selectedImageUrls.filter((url) => referenceImageUrls.includes(url)).slice(0, IMAGE_IMPORT_MAX_SELECTED_IMAGES),
        importedReferenceImages: existingImported.concat(imported).slice(-30),
        lastImageImport: {
          status: 'completed',
          requestedPageCount: initialPageUrls.length,
          readablePageCount: pageResults.filter((row) => row.ok).length,
          searchedPublicSources,
          importedCount: imported.length,
          blockedPageCount: failures.filter((row) => row.blocked).length,
          failures: failures.slice(0, 12),
          completedAt: admin.firestore.FieldValue.serverTimestamp()
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: '商品網址圖片匯入',
        schemaVersion: 6
      }, { merge: true });
      await db.collection('opsAuditLogs').add({
        action: '從商品網址匯入候選圖片',
        entityType: 'productListingCase',
        entityId: productId,
        summary: `${context.sku || productId}｜${context.name || '未命名商品'}｜匯入 ${imported.length} 張｜${searchedPublicSources ? '含同型號公開來源' : '商品頁來源'}`,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: normalizeEmail(request.auth && request.auth.token && request.auth.token.email) || '管理者',
        version: '2026.08.11-product-image-url-import-v1'
      });
      return {
        ok: true,
        productId,
        importedCount: imported.length,
        referenceImageUrls,
        searchedPublicSources,
        blockedPageCount: failures.filter((row) => row.blocked).length,
        failures: failures.slice(0, 12)
      };
    } catch (error) {
      const message = clean(error && error.message) || '商品網址圖片匯入失敗。';
      console.error('importProductListingImages failed:', error);
      await caseRef.set({
        lastImageImport: {
          status: 'failed',
          error: message.slice(0, 500),
          failures: failures.slice(0, 12),
          failedAt: admin.firestore.FieldValue.serverTimestamp()
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: '商品網址圖片匯入'
      }, { merge: true }).catch(() => {});
      if (/請先|已經有 10 張|要求登入|沒有找到|找不到足夠|改貼原廠|直接上傳/.test(message)) {
        throw new HttpsError('failed-precondition', message);
      }
      throw new HttpsError('internal', message);
    }
  });

  target.generateProductListingImage = onCall({
    region: [REGION, 'asia-east1'],
    timeoutSeconds: 1200,
    memory: '2GiB',
    secrets: [OPENAI_API_KEY],
    enforceAppCheck: false
  }, async (request) => {
    if (!isAllowedManager(request)) throw new HttpsError('permission-denied', '請先使用管理者帳號登入。');
    if (CODEX_ONLY_LISTING_MODE) throw new HttpsError('failed-precondition', '目前商品流程已改為只交給指定 Codex 對話處理，不會從網頁啟動 OpenAI。');
    const productId = clean(request && request.data && request.data.productId);
    if (!productId || productId.length > 200 || productId.includes('/')) {
      throw new HttpsError('invalid-argument', '商品 ID 格式不正確。');
    }
    const db = admin.firestore();
    const productRef = db.collection(PRODUCT_COLLECTION).doc(productId);
    const caseRef = db.collection(LISTING_CASE_COLLECTION).doc(productId);
    const [productSnap, caseSnap] = await Promise.all([productRef.get(), caseRef.get()]);
    if (!productSnap.exists || !caseSnap.exists) throw new HttpsError('not-found', '找不到商品或上架案件。');
    const listingCase = caseSnap.data() || {};
    const context = buildProductContext(productId, productSnap.data() || {}, listingCase);
    const allowedImageUrls = [];
    [listingCase.referenceImageUrls, listingCase.listingImageUrls].forEach((value) => pushUrlRows(allowedImageUrls, value));
    const requestedImageUrls = [];
    pushUrlRows(requestedImageUrls, request && request.data && request.data.imageUrls);
    const savedSelection = [];
    pushUrlRows(savedSelection, listingCase.selectedReferenceImageUrls);
    const preferredImageUrls = requestedImageUrls.length ? requestedImageUrls : savedSelection.length ? savedSelection : allowedImageUrls;
    const imageUrls = preferredImageUrls.filter((url) => allowedImageUrls.includes(url)).slice(0, 12);
    if (!imageUrls.length) {
      throw new HttpsError('failed-precondition', '請先上傳至少一張你有權使用的真實商品照片。');
    }
    if (new Set(imageUrls).size < 4 || new Set(imageUrls.slice(0, 4)).size < 4) {
      throw new HttpsError('failed-precondition', 'V3 品牌首圖需要一張主圖與三張不同來源的細節圖，請先準備至少四張真實商品照片。');
    }
    let apiKey = '';
    try { apiKey = clean(OPENAI_API_KEY.value()); } catch (_) { apiKey = clean(process.env.OPENAI_API_KEY); }
    if (!apiKey || apiKey === 'OPENAI_API_KEY_NOT_CONFIGURED') {
      throw new HttpsError('failed-precondition', 'OpenAI API 尚未設定，請先設定 Firebase Secret：OPENAI_API_KEY。');
    }
    const model = clean(process.env.OPENAI_PRODUCT_IMAGE_EDIT_MODEL) || DEFAULT_IMAGE_EDIT_MODEL;
    try {
      const bucket = storageRouting.writeBucket();
      const brandCreativeStyleAssignment = listingBrandCreative.assignment(
        listingCase.brandCreativeStyleAssignment,
        `${clean(context && (context.productId || context.sku || context.name))}|${clean(listingCase.researchedProductName)}`
      );
      const detailSourceImageUrls = imageUrls.slice(1, 4);
      const imageJobs = [
        { mode: 'clean-main', role: 'cleanMain', sourceOrder: 1, sourceImageUrl: imageUrls[0], sourceImageUrls: [imageUrls[0]] },
        { mode: 'storefront-template', role: 'storefrontPortrait', sourceOrder: 1, sourceImageUrl: imageUrls[0], detailSourceImageUrls, sourceImageUrls: [imageUrls[0], ...detailSourceImageUrls, BRAND_TEMPLATE_PROFILES.storefrontPortrait.url] },
        { mode: 'square-brand-template', role: 'brandedHero', sourceOrder: 1, sourceImageUrl: imageUrls[0], detailSourceImageUrls, sourceImageUrls: [imageUrls[0], ...detailSourceImageUrls, BRAND_TEMPLATE_PROFILES.brandedHero.url] }
      ].concat(imageUrls.slice(0, 12).map((sourceImageUrl, sourceIndex) => ({
        mode: 'localized', role: 'localizedDetail', sourceOrder: sourceIndex + 1,
        sourceImageUrl, sourceImageUrls: [sourceImageUrl]
      })));
      await caseRef.set({
        lastImageGeneration: {
          status: 'running', model, processingMode: 'single-pass', requestedCount: imageJobs.length, processedCount: 0,
          sourceImageUrls: imageUrls,
          instructions: clean(listingCase.imageGenerationInstructions),
          startedAt: admin.firestore.FieldValue.serverTimestamp()
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: 'OpenAI 圖片繁體化'
      }, { merge: true });
      // Single-pass image edits are intentionally serialized. A single product may
      // contain twelve images; parallel edits can exceed short OpenAI rate windows
      // and fail the entire otherwise valid listing batch.
      const batchResults = await mapWithConcurrency(imageJobs, 1, async (job, index) => {
        const basePrompt = job.role === 'cleanMain'
          ? buildCleanMainImagePrompt(context, listingCase)
          : BRAND_TEMPLATE_PROFILES[job.role]
            ? buildBrandTemplateImagePrompt(context, listingCase, job.role)
            : buildLocalizedImagePrompt(context, listingCase, job.sourceOrder, imageUrls.length);
        const brandProfile = BRAND_TEMPLATE_PROFILES[job.role] || null;
        let prompt = basePrompt;
        let edited = null;
        let normalizedBytes = null;
        let brandCommercialPosterQa = null;
        const maximumCreativeAttempts = brandProfile ? 3 : 1;
        for (let creativeAttempt = 1; creativeAttempt <= maximumCreativeAttempts; creativeAttempt += 1) {
          edited = await withOpenAIImageRetry(() => callOpenAIImageEdit(apiKey, job.sourceImageUrls, prompt, model));
          normalizedBytes = await normalizeGeneratedListingImage(Buffer.from(edited.imageBase64, 'base64'), job.role);
          if (!brandProfile) break;
          brandCommercialPosterQa = await withOpenAIImageRetry(() => callOpenAIBrandCommercialPosterQa(
            apiKey,
            Buffer.from(normalizedBytes).toString('base64'),
            context,
            job.role,
            brandCreativeStyleAssignment,
            DEFAULT_IMAGE_QA_MODEL
          ));
          if (brandCommercialPosterQaPasses(brandCommercialPosterQa)) break;
          if (creativeAttempt < maximumCreativeAttempts) {
            const issues = (Array.isArray(brandCommercialPosterQa.issues) ? brandCommercialPosterQa.issues : [])
              .map(clean).filter(Boolean).slice(0, 8).join('；');
            prompt = `${basePrompt}\n前一版未通過商業海報視覺驗收，必須重新創作整張內容區，不能只局部修補。未通過原因：${issues || clean(brandCommercialPosterQa.summary) || '畫面仍像制式資訊卡，缺少完整商業海報設計。'}`;
          }
        }
        if (brandProfile && !brandCommercialPosterQaPasses(brandCommercialPosterQa)) {
          const issues = (Array.isArray(brandCommercialPosterQa && brandCommercialPosterQa.issues) ? brandCommercialPosterQa.issues : [])
            .map(clean).filter(Boolean).slice(0, 8).join('；');
          throw new Error(`商業海報設計未通過 V3 視覺驗收：${issues || clean(brandCommercialPosterQa && brandCommercialPosterQa.summary) || '仍為制式資訊卡版型。'}`);
        }
        const brandRenderProof = brandProfile ? listingBrandCreative.renderProof(
          brandCreativeStyleAssignment,
          `${clean(context && (context.productId || context.sku || context.name))}|${clean(listingCase.researchedProductName)}`,
          {
            fullCommercialPosterStageCompleted: true,
            commercialPosterQaApproved: true,
            genericInformationCardFallbackDetected: false,
            styleControlsWholeComposition: brandCommercialPosterQa.assignedStyleControlsWholeComposition === true,
            productIntegratedAsHero: brandCommercialPosterQa.productIntegratedAsHero === true,
            strongCommercialHierarchy: brandCommercialPosterQa.strongCommercialHierarchy === true,
            threeFeaturesIntegrated: brandCommercialPosterQa.threeFeaturesIntegrated === true,
            exactlyThreeDistinctDetailInsets: brandCommercialPosterQa.exactlyThreeDistinctDetailInsets === true,
            detailInsetsUseOtherSourceImages: brandCommercialPosterQa.detailInsetsUseOtherSourceImages === true,
            detailInsetsMatchFeatureCopy: brandCommercialPosterQa.detailInsetsMatchFeatureCopy === true,
            independentAspectRatioReflow: brandCommercialPosterQa.independentAspectRatioReflow === true,
            headerHeightExactly20Percent: brandCommercialPosterQa.headerHeightExactly20Percent === true,
            logoSafeMarginIntact: brandCommercialPosterQa.logoSafeMarginIntact === true,
            thinOuterFrameIntact: brandCommercialPosterQa.thinOuterFrameIntact === true,
            exactOriginalRedSloganVisibleAndReadable: brandCommercialPosterQa.brandGreenAndOriginalArtworkIntact === true,
            originalCircularLogoVisibleAndUnmodified: brandCommercialPosterQa.fixedHeaderAndLogoIntact === true,
            headerAssetPairVerifiedFromFinalPixels: brandCommercialPosterQa.fixedHeaderAndLogoIntact === true && brandCommercialPosterQa.brandGreenAndOriginalArtworkIntact === true,
            verificationSource: 'openai-commercial-poster-visual-qa'
          }
        ) : null;
        const imageBytes = await encodePlatformListingImage(normalizedBytes);
        const nativeTextQa = await withOpenAIImageRetry(() => callOpenAIImageQa(
          apiKey, imageBytes.toString('base64'), { ...context, qaSourceImages: job.sourceImageUrls }, job.role, DEFAULT_IMAGE_QA_MODEL
        ));
        if (!nativeTextQa.approved) throw new Error('原生文字比對或後加文案未通過，保留原件待查。' + clean(nativeTextQa.summary));
        if (!imageBytes.length || imageBytes.length > 25 * 1024 * 1024) throw new Error('OpenAI 回傳的圖片大小不正確。');
        const downloadToken = crypto.randomUUID();
        const objectPath = `ops-product-listing-cases/${productId}/generated/${Date.now()}-${String(index + 1).padStart(2, '0')}-${job.role}-${crypto.randomBytes(4).toString('hex')}.jpg`;
        await bucket.file(objectPath).save(imageBytes, {
          resumable: false,
          metadata: {
            contentType: 'image/jpeg',
            cacheControl: 'public,max-age=31536000,immutable',
            metadata: {
              firebaseStorageDownloadTokens: downloadToken,
              productId,
              generatedBy: 'OpenAI',
              workflow: 'traditional-chinese-localization'
            }
          }
        });
        return {
          id: crypto.randomUUID(),
          url: firebaseDownloadUrl(bucket.name, objectPath, downloadToken),
          status: 'ready',
          mode: job.mode,
          model,
          processingMode: 'single-pass',
          processingPasses: 1,
          localizationStatus: 'completed',
          localizedAt: new Date().toISOString(),
          sourceImageUrl: job.sourceImageUrl,
          nativeTextQa,
          sourceFinalUrl: edited.sourceFinalUrl,
          sourceOrder: job.sourceOrder,
          roles: [job.role],
          assetFlags: job.role === 'cleanMain'
            ? { containsLogo: false, containsText: false, containsContactInfo: false, containsQrCode: false, greenBrandTemplate: false, momoPromotionEligible: true }
            : BRAND_TEMPLATE_PROFILES[job.role]
              ? { containsLogo: true, containsText: true, containsContactInfo: false, containsQrCode: false, greenBrandTemplate: true, momoPromotionEligible: false }
              : { containsLogo: false, containsText: true, containsContactInfo: false, containsQrCode: false, greenBrandTemplate: false, momoPromotionEligible: false },
          imageStandardVersion: BRAND_TEMPLATE_PROFILES[job.role] ? BRAND_IMAGE_STANDARD_VERSION : '',
          templateVersion: BRAND_TEMPLATE_PROFILES[job.role] ? BRAND_TEMPLATE_VERSION : '',
          templateAssetSha256: BRAND_TEMPLATE_PROFILES[job.role] ? BRAND_TEMPLATE_PROFILES[job.role].sha256 : '',
          templateComposition: BRAND_TEMPLATE_PROFILES[job.role] ? BRAND_TEMPLATE_COMPOSITION : '',
          detailSourceImageUrls: BRAND_TEMPLATE_PROFILES[job.role] ? job.detailSourceImageUrls.slice() : [],
          detailFeatureMappingsVerified: BRAND_TEMPLATE_PROFILES[job.role] ? brandCommercialPosterQa.detailInsetsMatchFeatureCopy === true : false,
          independentAspectRatioReflowVerified: BRAND_TEMPLATE_PROFILES[job.role] ? brandCommercialPosterQa.independentAspectRatioReflow === true : false,
          creativeStyleAssignment: BRAND_TEMPLATE_PROFILES[job.role] ? brandCreativeStyleAssignment : null,
          brandRenderProof: BRAND_TEMPLATE_PROFILES[job.role] ? brandRenderProof : null,
          brandCommercialPosterQa: BRAND_TEMPLATE_PROFILES[job.role] ? brandCommercialPosterQa : null,
          instructions: clean(listingCase.imageGenerationInstructions),
          createdAt: new Date().toISOString(),
          createdBy: normalizeEmail(request.auth && request.auth.token && request.auth.token.email) || '管理者'
        };
      });
      const completed = batchResults.filter((row) => row.ok).map((row) => row.value);
      const failed = batchResults.map((row, index) => row.ok ? null : {
        sourceImageUrl: imageJobs[index].sourceImageUrl,
        message: (clean(row.error && row.error.message) || '圖片轉換失敗。').slice(0, 300)
      }).filter(Boolean);
      if (!completed.length) throw (batchResults.find((row) => !row.ok) || {}).error || new Error('圖片轉換失敗。');
      const replacedSources = new Set(completed.map((row) => safeHttpUrl(row.sourceImageUrl)).filter(Boolean));
      const previousCandidates = (Array.isArray(listingCase.generatedListingImages) ? listingCase.generatedListingImages : [])
        .filter((row) => safeHttpUrl(row && row.url) && !replacedSources.has(safeHttpUrl(row && row.sourceImageUrl)));
      const candidates = completed.concat(previousCandidates).slice(0, 72);
      // Only outputs created by this localization run may enter the publish list.
      // Original supplier images remain references and must never be silently mixed
      // back in when one or more localized images fail.
      const listingImageUrls = completed.map((row) => row.url).slice(0, 12);
      await caseRef.set({
        generatedListingImages: candidates,
        listingImageUrls: listingImageUrls.slice(0, 12),
        lastImageGeneration: {
          status: failed.length ? 'partial' : 'completed', model, processingMode: 'single-pass',
          requestedCount: imageJobs.length, completedCount: completed.length, failedCount: failed.length,
          processedCount: completed.length,
          sourceImageUrls: imageUrls,
          instructions: clean(listingCase.imageGenerationInstructions),
          imageUrls: completed.map((row) => row.url), failures: failed,
          completedAt: admin.firestore.FieldValue.serverTimestamp()
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: 'OpenAI 圖片繁體化',
        schemaVersion: 5
      }, { merge: true });
      await db.collection('opsAuditLogs').add({
        action: 'OpenAI 批次繁體化商品圖',
        entityType: 'productListingCase',
        entityId: productId,
        summary: `${context.sku || productId}｜${context.name || '未命名商品'}｜完成 ${completed.length} 張／失敗 ${failed.length} 張｜已加入準備上架`,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        createdBy: normalizeEmail(request.auth && request.auth.token && request.auth.token.email) || '管理者',
        version: '2026.08.18-product-image-single-pass-v1'
      });
      return {
        ok: true, status: failed.length ? 'partial' : 'completed', productId, model,
        requestedCount: imageJobs.length, completedCount: completed.length, failedCount: failed.length, processedCount: completed.length,
        imageUrls: completed.map((row) => row.url), listingImageUrls: listingImageUrls.slice(0, 12), failures: failed
      };
    } catch (error) {
      const message = clean(error && error.message) || 'OpenAI 圖片繁體化失敗。';
      console.error('generateProductListingImage failed:', error);
      await caseRef.set({
        lastImageGeneration: {
          status: 'failed', model, error: message.slice(0, 500),
          sourceImageUrls: imageUrls,
          instructions: clean(listingCase.imageGenerationInstructions),
          failedAt: admin.firestore.FieldValue.serverTimestamp()
        },
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: 'OpenAI 圖片繁體化'
      }, { merge: true }).catch(() => {});
      if (/尚未設定|請先|至少一張/.test(message)) throw new HttpsError('failed-precondition', message);
      if (/用量|速率限制/.test(message)) throw new HttpsError('resource-exhausted', message);
      throw new HttpsError('internal', message);
    }
  });
}

module.exports = {
  registerProductAiResearch,
  buildProductContext,
  fingerprintProduct,
  productResearchSchema,
  buildOpenAIRequest,
  buildProductImageSourceDiscoveryRequest,
  buildOpenAIImageRequest,
  buildLocalizedImagePrompt,
  buildCleanMainImagePrompt,
  buildBrandTemplateImagePrompt,
  buildMainTemplateImagePrompt,
  brandCommercialPosterQaSchema,
  buildBrandCommercialPosterQaRequest,
  brandCommercialPosterQaPasses,
  productImageQaSchema,
  buildProductImageQaRequest,
  buildProductImageCorrectionPrompt,
  openAIErrorMessage,
  isRetryableOpenAIImageError,
  withOpenAIImageRetry,
  extractImageCandidatesFromHtml,
  isBlockedCommercePage,
  isPrivateIpAddress,
  responseGeneratedImageBase64,
  responseOutputText,
  collectResponseSourceUrls,
  parseResearchResponse,
  sanitizeSafeProductHtml,
  normalizeShopeeAttributeValues,
  normalizeResearchShopeeData,
  buildResearchUpdate,
  isAllowedManager,
  DEFAULT_MODEL,
  DEFAULT_IMAGE_WORKFLOW_MODEL,
  DEFAULT_IMAGE_EDIT_MODEL,
  DEFAULT_IMAGE_QA_MODEL,
  CODEX_ONLY_LISTING_MODE,
  BRAND_TEMPLATE_VERSION,
  BRAND_TEMPLATE_PROFILES,
  BRAND_TEMPLATE_COMPOSITION,
  encodePlatformListingImage
};
