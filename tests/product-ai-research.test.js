'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const originalLoad = Module._load;
const serverTimestamp = Object.freeze({ __serverTimestamp: true });

Module._load = function mockFirebase(request, parent, isMain) {
  if (request === 'firebase-functions/v2/https') {
    class HttpsError extends Error {
      constructor(code, message) { super(message); this.code = code; }
    }
    return { onCall: (_options, handler) => handler, HttpsError };
  }
  if (request === 'firebase-functions/params') {
    return { defineSecret: () => ({ value: () => '' }) };
  }
  if (request === 'firebase-admin') {
    const firestore = () => ({ collection: () => { throw new Error('database not used in helper tests'); } });
    firestore.FieldValue = { serverTimestamp: () => serverTimestamp };
    return { apps: [{}], firestore };
  }
  return originalLoad(request, parent, isMain);
};

const research = require('../functions/productAiResearch');
Module._load = originalLoad;

test('website OpenAI endpoints are disabled while listings use the Codex conversation', () => {
  assert.equal(research.CODEX_ONLY_LISTING_MODE, true);
});

test('main product image prompt locks the approved green brand template and Taiwan wording', () => {
  const prompt = research.buildMainTemplateImagePrompt({ name: 'Ibanez AZES40', brand: 'Ibanez', model: 'AZES40' }, { sellingPoints: 'HSS 拾音配置' });
  assert.match(prompt, /第一張是主商品來源圖/);
  assert.match(prompt, /第二、三、四張是三張不同來源的細節圖/);
  assert.match(prompt, /第五張是不可變品牌母版/);
  assert.match(prompt, /不可變品牌母版/);
  assert.match(prompt, /台灣繁體中文/);
  assert.match(prompt, /有音樂的生活更有風格/);
  assert.match(prompt, /圓形柚子樂器 Logo/);
  assert.match(prompt, /精確占整張高度 20%（200 px）/);
  assert.match(prompt, /#95C3A2/);
  assert.match(prompt, /直接使用核准原始素材/);
  assert.match(prompt, /右側安全距離至少為整張寬度 5%/);
  assert.match(prompt, /#4F775F 連續細綠色圓角框/);
  assert.match(prompt, /不可只記錄風格名稱/);
  assert.match(prompt, /真正可刊登的商業商品海報/);
  assert.match(prompt, /不得跳過完整海報創作階段/);
  assert.match(prompt, /明亮工業商業海報/);
  assert.match(prompt, /明亮生活風格海報/);
  assert.match(prompt, /普通矩形框/);
  assert.match(prompt, /制式資訊卡/);
  assert.match(prompt, /場景或圖像系統、商品融入方式、標題字體/);
  assert.match(prompt, /至少 65%/);
  assert.match(prompt, /正好三個有框線的細節小圖/);
  assert.match(prompt, /分別取自第二、第三、第四張來源圖/);
  assert.match(prompt, /特色文字必須直接對應該圖可見內容/);
  assert.match(prompt, /正好 3 個不重複且已查證的商品特色/);
  assert.match(prompt, /左下娃娃或 PIC COLLAGE/);
  assert.match(prompt, /700×1000（7:10）/);
  assert.match(prompt, /同一商品的 1:1 與 7:10/);
  assert.match(prompt, /針對比例獨立重新構圖/);
  assert.doesNotMatch(prompt, /不得套用店家品牌模板/);
  assert.match(prompt, /後加文案不得保留簡體字、大陸用語、亂碼、錯字或被裁掉一半的文字/);
});

test('commercial poster QA rejects generic information cards and requires the full approved design stage', () => {
  const style = {
    catalogVersion: 'youzi-full-commercial-poster-style-catalog-v2',
    styleId: 'light-industrial'
  };
  const request = research.buildBrandCommercialPosterQaRequest('YWJj', { name: 'YAMAHA C70 古典吉他', sku: '1020108' }, 'brandedHero', style);
  const instructions = request.input[0].content[0].text;
  assert.match(instructions, /真正完成商業海報設計/);
  assert.match(instructions, /三個普通矩形或膠囊標籤/);
  assert.match(instructions, /approved 必須為 false/);
  assert.equal(request.text.format.name, 'youzi_commercial_poster_visual_qa');
  assert.equal(research.brandCommercialPosterQaPasses({
    approved: true,
    fullCommercialPosterDesign: true,
    genericInformationCardLayoutFound: false,
    assignedStyleControlsWholeComposition: true,
    productIntegratedAsHero: true,
    strongCommercialHierarchy: true,
    threeFeaturesIntegrated: true,
    exactlyThreeDistinctDetailInsets: true,
    detailInsetsUseOtherSourceImages: true,
    detailInsetsMatchFeatureCopy: true,
    independentAspectRatioReflow: true,
    headerHeightExactly20Percent: true,
    brandGreenAndOriginalArtworkIntact: true,
    logoSafeMarginIntact: true,
    thinOuterFrameIntact: true,
    productUnobscured: true,
    fixedHeaderAndLogoIntact: true,
    borderDoesNotCrossLogo: true,
    issues: []
  }), true);
  assert.equal(research.brandCommercialPosterQaPasses({
    approved: true,
    fullCommercialPosterDesign: true,
    genericInformationCardLayoutFound: true,
    assignedStyleControlsWholeComposition: true,
    productIntegratedAsHero: true,
    strongCommercialHierarchy: true,
    threeFeaturesIntegrated: true,
    exactlyThreeDistinctDetailInsets: true,
    detailInsetsUseOtherSourceImages: true,
    detailInsetsMatchFeatureCopy: true,
    independentAspectRatioReflow: true,
    headerHeightExactly20Percent: true,
    brandGreenAndOriginalArtworkIntact: true,
    logoSafeMarginIntact: true,
    thinOuterFrameIntact: true,
    productUnobscured: true,
    fixedHeaderAndLogoIntact: true,
    borderDoesNotCrossLogo: true,
    issues: []
  }), false);
});

test('ordinary detail prompt uses OCR retyping and never redesigns or upscales blurry sources', () => {
  const prompt = research.buildLocalizedImagePrompt({ name: '商品' }, {}, 1, 1);
  assert.match(prompt, /先用 OCR 逐字辨識/);
  assert.match(prompt, /已授權依平台規格等比例調整尺寸/);
  assert.match(prompt, /不必再次詢問/);
  assert.match(prompt, /不得裁切、改構圖、重畫商品/);
  assert.match(prompt, /視覺可讀性/);
  assert.match(prompt, /真實可讀的繁體中文字型/);
  assert.match(prompt, /禁止用筆畫塗改、描字/);
  assert.match(prompt, /只做必要的繁體中文在地化/);
  assert.match(prompt, /改找同商品更清楚完整來源，找不到就跳過/);
  assert.match(prompt, /不得新增來源沒有的行銷賣點/);
});

test('platform image encoder always returns a JPEG below the shared one-megabyte limit', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'product-listing-brand-template-square.png'));
  const output = await research.encodePlatformListingImage(source);
  assert.equal(output[0], 0xff);
  assert.equal(output[1], 0xd8);
  assert.ok(output.length <= 1_000_000);
});

test('commercial poster prompt keeps graphic textures off products and rejects wrong-material seeds',()=>{
 const prompt=research.buildBrandTemplateImagePrompt({sku:'3000114',name:'木吉他袋'},{},'storefrontPortrait');
 assert.match(prompt,/風格紋理只能用在海報背景/);
 assert.match(prompt,/不能沿用錯圖反覆修補/);
 assert.match(prompt,/保留同一 styleId 重建/);
 assert.match(prompt,/image-qa-failed/);
});

test('approved v3 brand assets match the hashes enforced by the renderer', () => {
  const pairs = [
    ['storefrontPortrait', 'product-listing-brand-template-portrait.png', 'product-listing-brand-template-portrait-overlay.png'],
    ['brandedHero', 'product-listing-brand-template-square.png', 'product-listing-brand-template-square-overlay.png']
  ];
  pairs.forEach(([role, templateName, overlayName]) => {
    const profile = research.BRAND_TEMPLATE_PROFILES[role];
    const digest = (name) => crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', name))).digest('hex');
    assert.equal(digest(templateName), profile.sha256);
    assert.equal(digest(overlayName), profile.overlaySha256);
  });
});

function completeResult(overrides = {}) {
  return {
    identityStatus: 'confirmed',
    identifiedProductName: 'JUPITER 音樂書包',
    identityEvidence: '商品圖片與原廠頁面外觀一致。',
    identityConflictSummary: null,
    brand: 'JUPITER',
    model: null,
    barcode: null,
    alternateNames: '樂器書包、譜袋',
    searchKeywords: 'JUPITER 音樂書包、管樂譜袋',
    sellingPoints: '可收納樂譜與配件',
    productDescription: 'JUPITER 音樂書包適合日常練習與演出攜帶，能整齊收納樂譜與常用配件。\n\n商品特色\n1. 可收納樂譜\n2. 配件分層整理\n3. 附可調式背帶\n4. 輕巧好攜帶\n5. 適合日常練習\n6. 管樂學習用品整理\n\n商品規格\n品牌：JUPITER\n用途：樂譜與配件收納\n顏色：灰色',
    specificationText: '用途：樂譜收納\n品牌：JUPITER',
    includedItems: '書包本體、背帶',
    material: '聚酯纖維',
    color: '灰色',
    countryOfOrigin: null,
    warrantyInfo: '無保固',
    shortDescription: '樂譜與配件收納用書包。',
    commonProductDescription: 'JUPITER 樂器書包，適合收納樂譜與配件。',
    featureList: '1. 樂譜收納\n2. 配件分類\n3. 附背帶\n4. 輕巧攜帶\n5. 日常練習適用\n6. 管樂學習用品整理',
    faqText: 'Q：可放樂譜嗎？\nA：可以。',
    easyStoreHtml: '<h2>JUPITER 樂器書包</h2><p>適合收納樂譜與配件。</p>',
    shopeeTitle: 'JUPITER 音樂書包 樂譜收納袋',
    shopeeDescription: 'JUPITER 樂器書包，適合收納樂譜與配件。',
    shopeeRequiredNotes: '分類屬性待 EasyStore 發佈時確認。',
    shopeeBrand: 'JUPITER',
    shopeeAttributeValues: [
      { label: 'Quantity', value: '1', confidence: 'high', note: '單件販售' },
      { label: 'Quantity per Pack', value: '1', confidence: 'high', note: '單件販售' },
      { label: 'Item condition', value: 'New', confidence: 'high', note: '新品上架' }
    ],
    momoGoodsName: 'JUPITER 音樂書包',
    momoSlogan: '樂譜與配件收納',
    momoHtml: '<h2>JUPITER 音樂書包</h2><p>樂譜收納。</p>',
    momoRequiredNotes: '分類必要屬性待確認。',
    coupangTitle: 'JUPITER 音樂書包',
    coupangDescriptionHtml: '<h2>JUPITER 音樂書包</h2><p>樂譜收納。</p>',
    coupangRequiredNotes: '分類必要屬性待確認。',
    imagePlan: '1. 白底主圖\n2. 收納空間圖',
    shopeeCategoryPath: '愛好與收藏品 > 樂器與樂器配件 > 管樂器',
    momoCategoryCode: null,
    coupangCategoryCode: null,
    shippingDecision: 'convenience',
    packageLengthCm: null,
    packageWidthCm: null,
    packageHeightCm: null,
    packageWeightKg: null,
    packageMeasurementMode: 'not_found',
    packageResearchSourceUrl: null,
    packageResearchNote: '未找到原廠外箱尺寸，小型軟袋可保守估算。',
    productResearchSourceUrls: ['https://example.com/jupiter-bag'],
    fieldEvidence: [{ field: '品牌', sourceUrl: 'https://example.com/jupiter-bag', note: '原廠頁標示 JUPITER', confidence: 'high' }],
    sourceConflicts: [],
    confidence: 'medium',
    missingFields: ['model', 'barcode'],
    imageEvidenceUsed: true,
    researchSummary: '名稱與用途可確認，外箱尺寸未找到。',
    ...overrides
  };
}

test('OpenAI request uses web search, product images and strict structured output', () => {
  const context = {
    productId: 'p1', sku: '3800106', name: 'JUPITER 音樂書包', onlineName: '',
    brand: 'JUPITER', model: '', barcode: '', category: '管樂器', variantName: '',
    productUrl: '', referenceUrls: ['https://brand.example/product'], sourceProductDescription: '', researchInstructions: '', imageUrls: ['https://example.com/one.jpg', 'https://example.com/two.jpg']
  };
  const request = research.buildOpenAIRequest(context, research.DEFAULT_MODEL, true);

  assert.deepEqual(request.tools, [{ type: 'web_search' }]);
  assert.equal(request.model, 'gpt-5.6-sol');
  assert.deepEqual(request.reasoning, { effort: 'high' });
  assert.equal(request.store, false);
  assert.equal(request.input[0].content.filter((part) => part.type === 'input_image').length, 2);
  assert.ok(request.input[0].content.filter((part) => part.type === 'input_image').every((part) => part.detail === 'high'));
  assert.match(request.input[0].content[0].text, /https:\/\/brand\.example\/product/);
  assert.doesNotMatch(request.input[0].content[0].text, /3800106/);
  assert.match(request.input[0].content[0].text, /任務是把「這一件商品」整理成可直接檢查、修改與上架的資料/);
  assert.match(request.input[0].content[0].text, /productDescription 是店家唯一需要檢查與編輯的完整商品介紹/);
  assert.match(request.input[0].content[0].text, /先用 2～4 句自然、活潑的繁體中文介紹商品/);
  assert.match(request.input[0].content[0].text, /固定整理 10 個/);
  assert.match(request.input[0].content[0].text, /使用方式／適用情境/);
  assert.match(request.input[0].content[0].text, /固定整理 10 個有來源/);
  assert.match(request.input[0].content[0].text, /每一項特色、使用重點與規格都必須在 fieldEvidence 留下對應依據/);
  assert.match(request.input[0].content[0].text, /商品圖片與規格僅供參考，實際內容以收到的實體商品為準。/);
  assert.match(request.input[0].content[0].text, /都不得加入店名「柚子樂器」/);
  assert.match(request.input[0].content[0].text, /第三層只能從「鍵盤樂器、打擊樂器、管樂器、樂器配件、其他、弦樂器」選一個/);
  assert.match(request.input[0].content[0].text, /弦樂器 > 吉他、貝斯/);
  assert.match(request.input[0].content[0].text, /Warranty Duration/);
  assert.doesNotMatch(request.input[0].content[0].text, /這是完整研究|完成下列四個階段/);
  assert.equal(request.text.format.type, 'json_schema');
  assert.equal(request.text.format.strict, true);
  assert.equal(request.text.format.schema.additionalProperties, false);
  assert.deepEqual(new Set(request.text.format.schema.required), new Set(Object.keys(request.text.format.schema.properties)));
});

test('AI product image workflow localizes a source image without redesigning it', () => {
  const context = { name: 'aNueNue L10 木吉他', sku: '100117-1' };
  const request = research.buildOpenAIImageRequest(context, {
    researchedProductName: 'aNueNue L10 木吉他',
    productDescription: 'aNueNue L10 41 吋原聲木吉他。\n\n商品特色\n1. 雲杉面板\n2. 桃花心木側背板\n\n商品規格\n尺寸：41 吋',
    shortDescription: '41 吋原聲木吉他',
    featureList: '雲杉面板\n桃花心木側背板',
    imagePlan: '乾淨白底特色圖',
    imageGenerationInstructions: '不要放價格'
  }, ['https://example.com/guitar.jpg'], research.DEFAULT_IMAGE_WORKFLOW_MODEL);

  assert.equal(request.model, 'gpt-5.6');
  assert.deepEqual(request.tools, [{ type: 'image_generation', action: 'edit' }]);
  assert.equal(request.input[0].content.filter((part) => part.type === 'input_image').length, 1);
  assert.equal(request.input[0].content[1].detail, 'high');
  assert.match(request.input[0].content[0].text, /最小幅度的台灣繁體中文在地化/);
  assert.match(request.input[0].content[0].text, /不重新設計、不改成正方形/);
  assert.doesNotMatch(request.input[0].content[0].text, /100117-1/);
  assert.equal(research.responseGeneratedImageBase64({ output: [{ type: 'image_generation_call', result: 'YWJj' }] }), 'YWJj');

  const prompt = research.buildLocalizedImagePrompt(context, {
    researchedProductName: 'aNueNue L10 木吉他',
    brand: 'aNueNue', model: 'L10', color: '原木色'
  }, 2, 10);
  assert.match(prompt, /這是圖像編輯任務，不是重新設計/);
  assert.match(prompt, /第 2 張／共 10 張/);
  assert.match(prompt, /必須保留：商品本體與原廠包裝上的品牌、型號/);
  assert.equal(research.DEFAULT_IMAGE_EDIT_MODEL, 'gpt-image-2');
});

test('generated product images complete text inspection and editing in one pass', () => {
  const localized = research.buildLocalizedImagePrompt({ name: '中胡弦' }, {}, 1, 1);
  const main = research.buildMainTemplateImagePrompt({ name: '中胡弦' }, {});
  assert.match(localized, /同一次圖片編輯內/);
  assert.match(localized, /先用 OCR 逐字辨識圖片中所有可讀中文/);
  assert.match(localized, /簡體中文/);
  assert.match(localized, /中國大陸用語改為台灣常用說法/);
  assert.match(localized, /禁止用筆畫塗改、描字或生成像手畫的假字/);
  assert.match(localized, /被裁切一半/);
  assert.match(localized, /只有案件內存在已驗證完整內容時，才可在原位置重打完整繁體文字/);
  assert.match(main, /固定品牌區必須完全照核准版本/);
  assert.match(main, /正好 3 個不重複且已查證的商品特色/);
});

test('OpenAI image retry distinguishes temporary rate limits from exhausted quota', async () => {
  assert.equal(research.isRetryableOpenAIImageError({ status: 429, rawBody: { error: { code: 'rate_limit_exceeded' } } }), true);
  assert.equal(research.isRetryableOpenAIImageError({ status: 503, rawBody: { error: { code: 'service_unavailable' } } }), true);
  assert.equal(research.isRetryableOpenAIImageError({ status: 429, rawBody: { error: { code: 'insufficient_quota' } } }), false);
  assert.match(research.openAIErrorMessage(429, { error: { code: 'insufficient_quota' } }), /圖片額度不足/);
  assert.match(research.openAIErrorMessage(429, { error: { code: 'rate_limit_exceeded' } }), /速率受限/);

  let attempts = 0;
  const result = await research.withOpenAIImageRetry(async () => {
    attempts += 1;
    if (attempts < 3) {
      const error = new Error('temporary');
      error.status = 429;
      error.rawBody = { error: { code: 'rate_limit_exceeded' } };
      throw error;
    }
    return 'ok';
  }, [0, 0]);
  assert.equal(result, 'ok');
  assert.equal(attempts, 3);
});

test('remote image safety blocks local and private addresses', () => {
  assert.equal(research.isPrivateIpAddress('127.0.0.1'), true);
  assert.equal(research.isPrivateIpAddress('192.168.1.10'), true);
  assert.equal(research.isPrivateIpAddress('169.254.169.254'), true);
  assert.equal(research.isPrivateIpAddress('8.8.8.8'), false);
  assert.equal(research.isPrivateIpAddress('2001:4860:4860::8888'), false);
});

test('product page image discovery finds main, lazy, JSON-LD and escaped marketplace images', () => {
  const html = `
    <meta property="og:image" content="/images/main.jpg">
    <script type="application/ld+json">{"@type":"Product","image":["https://cdn.example.com/spec.webp"]}</script>
    <img data-ks-lazyload="//cdn.example.com/lifestyle.png" src="/images/loading.gif">
    <script>window.detail={"image":"https:\\/\\/cbu01.alicdn.com\\/img\\/ibank\\/detail.jpg"}</script>
  `;
  const rows = research.extractImageCandidatesFromHtml(html, 'https://shop.example.com/item/123');
  const urls = rows.map((row) => row.url);

  assert.equal(urls[0], 'https://shop.example.com/images/main.jpg');
  assert.ok(urls.includes('https://cdn.example.com/spec.webp'));
  assert.ok(urls.includes('https://cdn.example.com/lifestyle.png'));
  assert.ok(urls.includes('https://cbu01.alicdn.com/img/ibank/detail.jpg'));
  assert.ok(urls.indexOf('https://shop.example.com/images/loading.gif') === -1 || urls.indexOf('https://shop.example.com/images/loading.gif') > 2);
});

test('commerce login and verification pages are reported as blocked without requesting passwords', () => {
  assert.equal(research.isBlockedCommercePage('https://login.taobao.com/member/login.jhtml', '<html></html>', 200), true);
  assert.equal(research.isBlockedCommercePage('https://detail.1688.com/offer/1.html', '<h1>请登录后继续</h1><p>滑动验证</p>', 200), true);
  assert.equal(research.isBlockedCommercePage('https://www.ibanez.com/na/products/detail/azes40_1p_01.html', '<h1>AZES40</h1>', 200), false);
});

test('public image-source fallback searches exact product pages and does not expose internal SKU', () => {
  const request = research.buildProductImageSourceDiscoveryRequest({
    name: 'Ibanez AZES40-MGR 薄荷綠電吉他', brand: 'Ibanez', model: 'AZES40-MGR',
    variantName: '薄荷綠', sku: '1040160-1', referenceUrls: ['https://qr.1688.com/s/example']
  }, research.DEFAULT_MODEL);

  assert.deepEqual(request.tools, [{ type: 'web_search' }]);
  assert.match(request.input[0].content[0].text, /同一品牌、同一型號、同一顏色/);
  assert.match(request.input[0].content[0].text, /AZES40-MGR/);
  assert.doesNotMatch(request.input[0].content[0].text, /1040160-1/);
  assert.equal(request.text.format.strict, true);
});

test('response parsing combines cited sources with model sources', () => {
  const result = completeResult();
  const response = {
    output: [
      { type: 'web_search_call', action: { sources: [{ type: 'source', url: 'https://brand.example/product' }] } },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(result) }] }
    ]
  };
  const parsed = research.parseResearchResponse(response);

  assert.deepEqual(parsed.productResearchSourceUrls, [
    'https://brand.example/product',
    'https://example.com/jupiter-bag'
  ]);
});

test('platform HTML keeps only the small safe formatting allowlist', () => {
  const safe = research.sanitizeSafeProductHtml('<h2 class="bad">特色</h2><p onclick="x()">內容<strong>重點</strong></p><script>alert(1)</script><img src=x>');
  assert.equal(safe, '<h2>特色</h2><p>內容<strong>重點</strong></p>');
});

test('AI fills blank case fields while preserving manual copy and shipping choices', () => {
  const existing = {
    sellingPoints: '店長人工撰寫內容',
    shippingDecision: 'freight',
    packageLengthCm: 120,
    packageWidthCm: 50,
    packageHeightCm: 40,
    packageWeightKg: 18,
    packageMeasurementMode: 'measured',
    packageResearchStatus: 'manual',
    productResearchSourceUrls: ['https://shop.example/manual-source']
  };
  const merged = research.buildResearchUpdate(existing, completeResult(), {
    requestId: 'req-1', responseId: 'resp-1', model: 'gpt-5.4-mini', imageCount: 1, inputFingerprint: 'abc'
  });

  assert.equal(merged.update.brand, 'JUPITER');
  assert.equal(merged.update.researchedProductName, 'JUPITER 音樂書包');
  assert.equal(merged.update.shopeeTitle, 'JUPITER 音樂書包 樂譜收納袋');
  assert.equal(merged.update.identityStatus, 'confirmed');
  assert.equal(merged.update.schemaVersion, 8);
  assert.equal(merged.update.shopeeBrand, 'JUPITER');
  assert.equal(merged.update.shopeeAttributeValues.length, 3);
  assert.equal(merged.update.fieldEvidence.length, 1);
  assert.equal(merged.update.sellingPoints, undefined);
  assert.equal(merged.update.shippingDecision, undefined);
  assert.equal(merged.update.packageLengthCm, undefined);
  assert.deepEqual(merged.update.productResearchSourceUrls, [
    'https://shop.example/manual-source',
    'https://example.com/jupiter-bag'
  ]);
  assert.ok(merged.update.aiResearch.preservedManualFields.includes('sellingPoints'));
  assert.ok(merged.update.aiResearch.preservedManualFields.includes('shippingDecision'));
});

test('AI research writes the current listing-case schema and audit version', () => {
  const source = fs.readFileSync('functions/productAiResearch.js', 'utf8');
  assert.match(source, /updatedBy: 'OpenAI 上架整理',[\s\S]*schemaVersion: 8/);
  assert.match(source, /version: '2026\.08\.12-product-listing-ai-v5'/);
  assert.doesNotMatch(source, /updatedBy: 'OpenAI 上架整理',[\s\S]*schemaVersion: 7/);
});

test('URL image import keeps twelve selected images from a twenty-image candidate pool', () => {
  const source = fs.readFileSync('functions/productAiResearch.js', 'utf8');
  assert.match(source, /IMAGE_IMPORT_TARGET_IMAGES = 12/);
  assert.match(source, /IMAGE_IMPORT_MAX_IMAGES = 20/);
  assert.match(source, /IMAGE_IMPORT_MAX_SELECTED_IMAGES = 12/);
  assert.match(source, /requestedPageUrls\.length > 3/);
  assert.match(source, /IMAGE_IMPORT_TARGET_IMAGES - existingImageUrls\.length/);
  assert.match(source, /保固政策固定為「保固半年」/);
});

test('explicit refresh replaces only fields previously filled by AI', () => {
  const existing = {
    researchedProductName: '舊 AI 名稱',
    productDescription: '舊 AI 完整介紹',
    sellingPoints: '店長人工內容'
  };
  const merged = research.buildResearchUpdate(existing, completeResult(), {
    requestId: 'req-refresh', responseId: 'resp-refresh', model: 'gpt-5.6-sol',
    imageCount: 1, inputFingerprint: 'refresh',
    replaceFields: ['researchedProductName', 'productDescription']
  });

  assert.equal(merged.update.researchedProductName, 'JUPITER 音樂書包');
  assert.match(merged.update.productDescription, /商品特色/);
  assert.equal(merged.update.sellingPoints, undefined);
  assert.ok(merged.update.aiResearch.preservedManualFields.includes('sellingPoints'));
});

test('Shopee attribute research preserves manual values and adds missing researched fields', () => {
  const manual = [{ label: 'Warranty Type', value: 'Supplier Warranty', confidence: 'high', note: '店長設定' }];
  const first = research.buildResearchUpdate({ shopeeAttributeValues: manual }, completeResult(), {
    requestId: 'attrs-1', responseId: 'resp-1', model: 'gpt-5.6-sol', imageCount: 0, inputFingerprint: 'attrs'
  });
  assert.deepEqual(first.update.shopeeAttributeValues[0], manual[0]);
  assert.ok(first.update.shopeeAttributeValues.some((row) => row.label === 'Quantity' && row.value === '1'));

  const refreshed = research.buildResearchUpdate({ shopeeAttributeValues: manual }, completeResult({
    shopeeAttributeValues: [
      { label: ' Pickup Configuration ', value: ' HSS ', confidence: 'high', note: '原廠規格' },
      { label: 'pickup configuration', value: 'SSS', confidence: 'low', note: '重複資料' }
    ]
  }), {
    requestId: 'attrs-2', responseId: 'resp-2', model: 'gpt-5.6-sol', imageCount: 0,
    inputFingerprint: 'attrs-refresh', replaceFields: ['shopeeAttributeValues']
  });
  assert.deepEqual(refreshed.update.shopeeAttributeValues, [
    { label: 'Pickup Configuration', value: 'HSS', confidence: 'high', note: '原廠規格' }
  ]);
});

test('guitar template removes stale attributes while preserving manager-confirmed answers', () => {
  const merged = research.buildResearchUpdate({
    shopeeCategoryPath: '愛好與收藏品 > 樂器與配件 > 吉他與貝斯 > 電吉他',
    shopeeAttributeValues: [
      { label: 'Warranty Type', value: 'Supplier Warranty', confidence: 'high', note: '管理者於上架前確認' },
      { label: 'Item condition', value: 'New', confidence: 'high', note: '舊模板欄位' }
    ]
  }, completeResult({
    identifiedProductName: 'Ibanez AZES40 電吉他',
    shopeeTitle: 'Ibanez AZES40 電吉他',
    shopeeCategoryPath: '愛好與收藏品 > 樂器與配件 > 吉他與貝斯 > 電吉他',
    shopeeAttributeValues: [
      { label: 'Pickup Configuration', value: 'HSS', confidence: 'high', note: '原廠規格' }
    ]
  }), {
    requestId: 'guitar-template', responseId: 'resp-guitar', model: 'gpt-5.6-sol', imageCount: 0,
    inputFingerprint: 'guitar', context: { name: 'Ibanez AZES40 電吉他' }
  });

  assert.equal(merged.update.shopeeCategoryPath, '愛好與收藏品 > 樂器與樂器配件 > 弦樂器 > 吉他、貝斯');
  assert.ok(merged.update.shopeeAttributeValues.some((row) => row.label === 'Warranty Type' && row.confidence === 'high'));
  assert.ok(merged.update.shopeeAttributeValues.some((row) => row.label === 'Pickup Configuration' && row.value === 'HSS'));
  assert.equal(merged.update.shopeeAttributeValues.some((row) => row.label === 'Item condition'), false);
});

test('checked source images are the only image evidence used during refresh', () => {
  const context = research.buildProductContext('p1', {
    internalName: 'Ibanez AZES40-MGR',
    imageUrls: ['https://example.com/master.jpg']
  }, {
    referenceImageUrls: ['https://example.com/one.jpg', 'https://example.com/two.jpg'],
    listingImageUrls: ['https://example.com/old-listing.jpg'],
    selectedReferenceImageUrls: ['https://example.com/two.jpg']
  });

  assert.deepEqual(context.imageUrls, ['https://example.com/two.jpg']);
});

test('small convenience-store products receive safe estimates only when no package size exists', () => {
  const merged = research.buildResearchUpdate({}, completeResult(), {
    requestId: 'req-2', responseId: 'resp-2', model: 'gpt-5.4-mini', imageCount: 1, inputFingerprint: 'def'
  });

  assert.equal(merged.update.shippingDecision, 'convenience');
  assert.deepEqual([
    merged.update.packageLengthCm,
    merged.update.packageWidthCm,
    merged.update.packageHeightCm,
    merged.update.packageWeightKg
  ], [40, 30, 10, 1]);
  assert.equal(merged.update.packageMeasurementMode, 'estimated');
  assert.equal(merged.update.aiResearch.status, 'completed');
});

test('r10 compares actual sources with output, protects simplified product markings', () => {
  const qa = research;
  const req = qa.buildProductImageQaRequest('AAAA', { qaSourceImages: ['https://example.org/am702.jpg'] }, 'localizedDetail');
  assert.equal(req.input[0].content[1].image_url, 'https://example.org/am702.jpg');
  assert.match(req.input[0].content[0].text, /原生簡體不得列入/);
  for (const field of ['nativeMarkingsPreserved','uncertainTextOrigin']) assert.ok(req.text.format.schema.required.includes(field));
  assert.match(qa.buildProductImageCorrectionPrompt({}), /即使是簡體也原樣保留/);
});
