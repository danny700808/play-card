'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const engine = fs.readFileSync('operations-phase1.js', 'utf8');
const mobileHistory = fs.readFileSync('operations-mobile-pos-v4.js', 'utf8');
const portal = fs.readFileSync('portal.html', 'utf8');
const hub = fs.readFileSync('operations-hub.html', 'utf8');
const firestoreRules = fs.readFileSync('firestore.rules', 'utf8');
const storageRules = fs.readFileSync('storage.rules', 'utf8');
const productAiResearchSource = fs.readFileSync('functions/productAiResearch.js', 'utf8');
const productListingPublishSource = fs.readFileSync('functions/productListingPublish.js', 'utf8');

const searchFields = [
  ['posSearch', 'posSearchResults'],
  ['productSearch', 'productSearchResults'],
  ['mediaSearch', 'mediaSearchResults'],
  ['purchaseLowSearch', 'purchaseLowSearchResults'],
  ['purchaseEntrySearch', 'purchaseEntrySearchResults'],
  ['stocktakeSearch', 'stocktakeSearchResults'],
  ['inventorySearch', 'inventorySearchResults']
];

function functionBody(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `missing function ${name}`);
  const openingBrace = source.indexOf('{', start);
  let depth = 0;
  let quote = '';
  let escaped = false;

  for (let index = openingBrace; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === quote) quote = '';
      continue;
    }
    if (character === "'" || character === '"' || character === '`') {
      quote = character;
      continue;
    }
    if (character === '{') depth += 1;
    if (character === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openingBrace + 1, index);
    }
  }
  assert.fail(`unterminated function ${name}`);
}

test('obsolete waiting and input-stability search layers are completely removed', () => {
  for (const path of [
    'operations-search-product-ux-v1.js',
    'operations-search-product-ux-v1.css',
    'operations-input-stability-v1.js',
    'operations-input-stability-v1.css'
  ]) {
    assert.equal(fs.existsSync(path), false, `${path} must be deleted`);
  }

  for (const html of [portal, hub]) {
    assert.doesNotMatch(html, /operations-(?:search-product-ux|input-stability)-v1/);
    assert.doesNotMatch(html, /等待輸入/);
    assert.match(html, /operations-phase1\.css\?v=\d{8}-[^"\s]+/);
    assert.match(html, /operations-phase1\.js\?v=\d{8}-[^"\s]+/);
    assert.match(html, /operations-shopee-autofill-handoff-v1\.js\?v=20260830-shopee-native-description-v2/);
  }
  const script = /operations-phase1\.js\?v=[^"\s]+/;
  assert.equal(portal.match(script)[0], hub.match(script)[0], 'both entry points must use the same product save code');
});

test('merged variants show every SKU image and persist optional priority selections', () => {
  const handoffPrompt = functionBody(engine, 'productListingCodexHandoffPrompt');
  assert.match(engine, /上架圖片預覽/);
  assert.match(engine, /ops-listing-variant-processing-flat/);
  assert.match(engine, /name="variantGallerySourceImageUrls"/);
  assert.match(engine, /gallerySourceImageUrls:gallerySourceImageUrls/);
  assert.match(engine, /gallerySourceImageUrls:item\.gallerySourceImageUrls\|\|\[\]/);
  assert.match(engine, /name="currentCompletedImageUrls"/);
  assert.match(handoffPrompt, /每個案件最多 20 張 selectedReferenceImageUrls/);
  assert.match(handoffPrompt, /一般來源截圖、localizedDetail、specification 與 variantRepresentative 只能做最小幅度繁體化/);
  assert.match(handoffPrompt, /全部編號的完成輸出公平合併/);
  assert.match(handoffPrompt, /整組最多 15 個不同完成圖 URL/);
  assert.match(handoffPrompt, /未勾選圖片不得加入平台圖庫/);
  assert.match(handoffPrompt, /目標 10 點不重複、具體且可驗證特色/);
  assert.match(handoffPrompt, /目標 8 點有來源的使用方式／使用心得/);
  assert.match(handoffPrompt, /平台保固欄仍依商品類型填寫/);
  assert.doesNotMatch(functionBody(engine, 'productListingAutomaticDescription'), /• 保固：/);
  assert.match(handoffPrompt, /標題、內文、圖卡都不得加入「柚子樂器」/);
  assert.match(handoffPrompt, /PRODUCT_PHYSICAL_PRODUCT_DISCLAIMER/);
  assert.match(handoffPrompt, /同一案件、同一 SKU、同一平台草稿與目前階段/);
  assert.match(handoffPrompt, /本次根節點為/);
  assert.match(handoffPrompt, /未選通路不得建立、修改、排隊或送出/);
  assert.match(handoffPrompt, /單一操作鎖/);
  assert.match(handoffPrompt, /蝦皮.*只依賴 EasyStore/);
  assert.match(handoffPrompt, /蝦皮基本欄位與發布先使用 EasyStore 官方通路頁/);
  assert.match(handoffPrompt, /詳細介紹固定接續 Seller Center 同一商品/);
  assert.match(handoffPrompt, /每站送出後只以本案完全相同 SKU 做一次正式資料核對/);
  assert.match(handoffPrompt, /SKU、售價、庫存、送出／審核狀態及正式清單存在/);
  assert.match(handoffPrompt, /只補缺漏欄位後再次送出/);
  assert.match(handoffPrompt, /專推圖只可從 MOMO 完成圖順序第 2 或第 3 張/);
  const variantPublisher = functionBody(engine, 'confirmAndPublishProductVariantGroup');
  assert.match(variantPublisher, /callProductListingPublishWithTransientRetry\(draft\.id/);
  assert.doesNotMatch(variantPublisher, /for\s*\(const product of products\)/);
  assert.match(functionBody(engine, 'confirmAndPublishProductListingCase'), /callProductListingPublishWithTransientRetry/);
});

test('all seven searches keep their input and replace only a stable results container', () => {
  const updater = functionBody(engine, 'renderLiveSearchResults');

  for (const [inputId, resultsId] of searchFields) {
    assert.match(engine, new RegExp(`id=["']${resultsId}["']`), `${inputId} needs a stable results container`);
    assert.match(updater, new RegExp(`inputId===['"]${inputId}['"]`), `${inputId} must use the shared partial updater`);
    assert.match(updater, new RegExp(`replaceLiveSearchHtml\\(['"]${resultsId}['"]`), `${inputId} must update only ${resultsId}`);
  }

  assert.doesNotMatch(updater, /rerenderKeepingFocus|opsContent|\.innerHTML\s*=/);
  assert.match(functionBody(engine, 'replaceLiveSearchHtml'), /replaceChildren/);
});

test('search paints the typed value before it starts replacing a large result list', () => {
  const scheduler = functionBody(engine, 'scheduleLiveSearchRender');

  assert.match(scheduler, /renderLiveSearchResults\(inputId\)/);
  assert.match(scheduler, /if\(!renderLiveSearchResults\(inputId\)\)rerenderKeepingFocus/);
  assert.match(scheduler, /setTimeout\(queueAfterInputPaint,inputIdleMs\)/);
  assert.match(scheduler, /requestAnimationFrame\(waitOnePaint\)/);
  assert.match(scheduler, /requestAnimationFrame\(run\)/);
  assert.match(scheduler, /liveSearchJobs\[inputId\]!==job/);
  assert.doesNotMatch(scheduler, /if\(immediate\)return run\(\)/);
  assert.doesNotMatch(engine, /SEARCH_IDLE_DELAY_MS|scheduleDeferredSearchRender|deferredSearchTimers|requestIdleCallback/);
});

test('rapid input is coalesced and the final value gets two paint frames before results render', () => {
  const jobs = Object.create(null);
  const timers = new Map();
  const frames = new Map();
  const delays = [];
  let nextId = 0;
  let renderCount = 0;
  const input = { value: '' };
  const fakeGlobal = {
    setTimeout(callback, delay) {
      const id = ++nextId;
      delays.push(delay);
      timers.set(id, callback);
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(callback) {
      const id = ++nextId;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) { frames.delete(id); }
  };
  const cancel = Function('liveSearchJobs', 'global', 'inputId', functionBody(engine, 'cancelLiveSearchRender'))
    .bind(null, jobs, fakeGlobal);
  const scheduleRaw = Function(
    'cancelLiveSearchRender', 'global', 'byId', 'renderLiveSearchResults', 'rerenderKeepingFocus',
    'liveSearchJobs', 'LIVE_SEARCH_INPUT_IDLE_MS', 'inputId', 'value', 'immediate',
    functionBody(engine, 'scheduleLiveSearchRender')
  );
  function schedule(value, immediate = false) {
    input.value = value;
    return scheduleRaw(cancel, fakeGlobal, () => input, () => { renderCount += 1; return true; },
      () => assert.fail('stable search container must avoid a full render'), jobs, 240, 'productSearch', value, immediate);
  }
  function runOnly(queue) {
    assert.equal(queue.size, 1);
    const [[id, callback]] = queue;
    queue.delete(id);
    callback();
  }

  schedule('1');
  const staleOneDigitJob = [...timers.values()][0];
  assert.equal(renderCount, 0);
  schedule('12');
  assert.equal(timers.size, 1, 'the stale one-digit search must be cancelled');
  assert.deepEqual(delays, [500, 500]);
  staleOneDigitJob();
  assert.equal(frames.size, 0, 'a cancelled callback must not revive the stale one-digit search');

  runOnly(timers);
  assert.equal(renderCount, 0);
  runOnly(frames);
  assert.equal(renderCount, 0, 'the first animation frame is reserved for painting 12 in the input');
  runOnly(frames);
  assert.equal(renderCount, 1);
  assert.equal(input.value, '12');
});

test('desktop and mobile keypads share the same caret-aware core action', () => {
  const action = functionBody(engine, 'applySearchKeyInput');
  const valueBuilder = functionBody(engine, 'nextSearchKeyValue');

  for (const [inputId] of searchFields) {
    assert.match(action, new RegExp(`${inputId}:['"]${inputId}['"]`));
  }
  assert.match(engine, /action==='mobile-key'\) return applySearchKeyInput\(el\.dataset\.target,el\.dataset\.key\)/);
  assert.match(engine, /action==='pos-key'\)return applySearchKeyInput\('posSearch',el\.dataset\.key\)/);
  assert.match(engine, /action==='pos-clear-search'\)return applySearchKeyInput\('posSearch','clear'\)/);
  assert.match(valueBuilder, /selection\.start/);
  assert.match(valueBuilder, /selection\.end/);
  assert.match(valueBuilder, /key==='clear'/);
  assert.match(valueBuilder, /key==='back'/);
  assert.match(action, /scheduleLiveSearchRender\(targetId,next\.value,false\)/);
});

test('manual average cost correction becomes the new inventory cost baseline after one confirmation', () => {
  const productForm = functionBody(engine, 'productFormHtml');
  const saveProduct = functionBody(engine, 'saveProductChanges');
  const rebaseBody = functionBody(engine, 'rebaseCostLayersToAverage');

  assert.match(productForm, /name="averageCost"/);
  assert.doesNotMatch(productForm, /name="averageCost"[^>]*readonly/);
  assert.doesNotMatch(productForm, /後續進貨會從這個數字繼續計算平均值/);
  assert.equal((saveProduct.match(/global\.confirm\(/g) || []).length, 1);
  assert.match(saveProduct, /確定變動/);
  assert.match(saveProduct, /averageChangeApplied/);
  assert.match(saveProduct, /rebaseCostLayersToAverage/);
  assert.match(saveProduct, /type:quickPurchase\?'purchase':finalStock!==oldStock\?\(p\?'adjustment':'opening'\):'costAdjustment'/);
  assert.match(saveProduct, /beforeAverageCost:oldAverage/);
  assert.match(saveProduct, /afterAverageCost:layerResult\.averageCost/);

  const rebase = Function('numberOrNull', 'uid', 'statsFromLayers', 'newStock', 'averageCost', 'meta', rebaseBody);
  const statsFromLayers = (layers) => ({
    layers,
    averageCost: layers[0].unitCost,
    nextFifoCost: layers[0].unitCost,
    inventoryValue: layers[0].qtyRemaining * layers[0].unitCost,
    costIncomplete: false
  });
  const result = rebase((value) => value == null || value === '' ? null : Number(value), () => 'AVG-1', statsFromLayers, 5, 120, { referenceId: 'P-1' });
  assert.equal(result.layers.length, 1);
  assert.equal(result.layers[0].qtyRemaining, 5);
  assert.equal(result.layers[0].unitCost, 120);
  assert.equal(result.layers[0].referenceType, 'manualAverageAdjustment');
  assert.equal(result.averageCost, 120);
  assert.equal(result.inventoryValue, 600);
});

test('physical photos and video live inside products while old media deep links remain compatible', () => {
  const upload = functionBody(engine, 'uploadPhysicalProductPhoto');
  const labeler = functionBody(engine, 'physicalPhotoLabeledBlob');
  const tray = functionBody(engine, 'physicalProductImageTrayHtml');
  const listingForm = functionBody(engine, 'productListingCaseFormHtml');
  const mediaPage = functionBody(engine, 'renderProductMediaWorkspace');
  const selectedMedia = functionBody(engine, 'selectedProductMediaHtml');
  const videoUpload = functionBody(engine, 'uploadProductVideo');
  const mediaPrompt = functionBody(engine, 'productMediaBatchPrompt');

  for (const html of [portal, hub]) assert.doesNotMatch(html, /href="#media"/);
  assert.match(functionBody(engine, 'productFormHtml'), /productInlineMediaHtml/);
  assert.match(mediaPage, /mediaSearch/);
  assert.match(mediaPage, /id="mediaSearchResults"/);
  assert.match(mediaPage, /renderProductPreviewModal/);
  assert.match(mediaPage, /autocorrect="off"[\s\S]*spellcheck="false"/);
  assert.match(mediaPage, /productMediaQueueHtml/);
  assert.match(selectedMedia, /mediaPhysicalCamera[\s\S]*capture="environment"/);
  assert.match(selectedMedia, /mediaVideoCamera[\s\S]*capture="environment"/);
  assert.match(upload, /\/physical\//);
  assert.match(upload, /physicalImageUrls/);
  assert.match(upload, /physicalOriginalImageUrls/);
  assert.match(upload, /physicalImages/);
  assert.match(upload, /mediaQueueStatus:'queued'/);
  assert.match(upload, /-original\./);
  assert.match(upload, /-labeled\.jpg/);
  assert.doesNotMatch(upload, /listingImageUrls|imageUrls:fv\.arrayUnion/);
  assert.match(labeler, /watermark='柚子樂器｜實體圖'/);
  assert.match(tray, /<strong>實體圖<\/strong>/);
  assert.match(tray, /product-physical-image-preview/);
  assert.doesNotMatch(tray, /target="_blank"/);
  assert.match(listingForm, /productPhysicalImageUpload/);
  assert.match(listingForm, /physicalProductImageTrayHtml\(row\.physicalImageUrls,p\.docId\)/);
  assert.doesNotMatch(listingForm, /productListingSection\('實體圖片'/);
  assert.match(videoUpload, /\/video\//);
  assert.match(videoUpload, /shopeeClipDurationSeconds/);
  assert.match(videoUpload, /youtubeCategoryId:'10'/);
  assert.match(videoUpload, /youtubePlaylistName:'柚子樂器｜商品實拍與介紹'/);
  assert.match(videoUpload, /youtubeThumbnailStatus:'pending'/);
  assert.match(mediaPrompt, /YouTube 必須先製作並上傳品牌完整版，不得上傳原片/);
  assert.match(mediaPrompt, /最多 54\.7 秒主片/);
  assert.match(mediaPrompt, /youtubeVideoId/);
  assert.match(mediaPrompt, /youtubePlaylistStatus/);
  assert.match(mediaPrompt, /platformVideoResults/);
  assert.match(storageRules, /match \/ops-product-listing-cases\/\{productId\}\/physical\/\{fileName\}/);
  assert.match(storageRules, /match \/ops-product-listing-cases\/\{productId\}\/video\/\{fileName\}/);
});

test('product header owns the saved listing queue and starts it sequentially in Codex', () => {
  const products = functionBody(engine, 'renderProducts');
  const queue = functionBody(engine, 'productListingQueueDrawerHtml') + functionBody(engine, 'productListingOnlyQueueHtml');
  const start = functionBody(engine, 'startProductListingQueue');
  const prompt = functionBody(engine, 'productListingBatchActivationPrompt');
  const listingForm = functionBody(engine, 'productListingCaseFormHtml');
  const actionGrid = functionBody(engine, 'productListingActionGridHtml');

  assert.match(products, /product-new[\s\S]*product-listing-queue-open[\s\S]*product-recent/);
  assert.match(products, /待網路上架商品/);
  assert.match(products, /新增未上架/);
  assert.match(queue, /開始處理全部/);
  assert.match(queue, /第一次待處理/);
  assert.match(queue, /上次未完成，可再次處理/);
  assert.match(queue, /productListingQueueRetryReady/);
  assert.match(listingForm, /productListingActionGridHtml\(row\)/);
  assert.match(actionGrid, /data-action="product-listing-queue-add"/);
  assert.match(start, /batchQueueStatus:'queued'/);
  assert.match(start, /prepareSavedV3Handoff/);
  assert.match(start, /batchPosition:index\+1/);
  assert.match(start, /productListingCodexThreadUrl/);
  assert.match(prompt, /一件完成後才處理下一件/);
  assert.match(prompt, /batchQueueStatus 設為 completed/);
  assert.match(prompt, /batchPlatformFailures/);
  assert.match(prompt, /batchRetryPlatforms/);
  assert.match(prompt, /已 verified 通路禁止重做/);
});

test('listing form freezes one of five explicit product intents and never infers a different action inside a platform', () => {
  const intent = functionBody(engine, 'normalizeProductListingIntent');
  const policy = functionBody(engine, 'productListingIntentPolicy');
  const mode = functionBody(engine, 'productListingModeSectionHtml');
  const saver = functionBody(engine, 'saveProductListingCase');
  const prompt = functionBody(engine, 'productListingCodexHandoffPrompt');

  for (const value of ['create-single', 'create-group', 'merge-existing', 'add-variant', 'update-existing']) {
    assert.match(mode, new RegExp("choice\\('" + value + "'"));
  }
  assert.doesNotMatch(mode, /<small>|一個 SKU 建立一個全新商品|只修改同一件商品|listingChangeInstructions/);
  assert.match(intent, /PRODUCT_LISTING_INTENTS\.includes\(explicit\)/);
  assert.match(policy, /preserveUnmentionedContent/);
  assert.match(saver, /listingIntent:listingIntent/);
  assert.match(saver, /listingIntentPolicy:listingIntentPolicy/);
  assert.match(saver, /listingChangeInstructions:listingChangeInstructions/);
  assert.match(saver, /listingIntent==='update-existing'&&!listingChangeInstructions/);
  assert.match(prompt, /必須只依這個 intent 執行/);
  assert.match(prompt, /不得根據平台目前是否有編號自行改成另一種處理方式/);
});

test('switching product searches skips the old editor prompt and POS clears the previous product text', () => {
  const keypad = functionBody(engine, 'applySearchKeyInput');
  const openProduct = functionBody(engine, 'openProductEdit');
  const bind = functionBody(engine, 'bindEvents');
  const cart = functionBody(engine, 'addCartProduct');

  assert.match(keypad, /targetId==='productSearch'&&!closeProductEditorForListChange\(true\)/);
  assert.match(openProduct, /closeProductEditorForListChange\(\)/);
  assert.match(bind, /input\.id==='productSearch'[\s\S]*closeProductEditorForListChange\(true\)/);
  assert.match(cart, /state\.posSearch=''/);
  assert.match(cart, /byId\('posSearch'\)/);
  assert.match(cart, /input\.focus\(\)/);
});

test('mobile search again uses an explicit submit outside the live input map', () => {
  const html = Function(functionBody(engine, 'productSearchDialogHtml'))();
  assert.match(html, /aria-haspopup="dialog"[^>]*>再次搜尋<\/button>/);
  assert.match(html, /<form id="productDockForm"[^>]*><input id="productDockSearch".*<button type="submit">搜尋<\/button>/);
  assert.doesNotMatch(functionBody(engine, 'bindEvents'), /productDockSearch\s*:/);
  assert.match(functionBody(engine, 'handleSubmit'), /form.id==='productDockForm'\)return submitProductSearchAgain/);
  assert.doesNotMatch(functionBody(engine, 'renderLiveSearchResults'), /productDockSearch|scrollIntoView/);
});

test('search again leaves composing text and declined edits alone, then jumps to committed results', () => {
  const submit = Function('byId', 'state', 'productImageCollectionSession', 'closeProductEditorForListChange',
    'cancelLiveSearchRender', 'renderLiveSearchResults', 'PRODUCT_PAGE_SIZE', 'global',
    functionBody(engine, 'submitProductSearchAgain'));
  const state = {productSearch:'吉他', productVisible:96, productSeries:'21', productFilter:'low', productDisplayMode:'text'};
  const calls = [];
  const nodes = {
    productSearchDialog:{open:true, close(){this.open=false;}},
    productSearch:{value:'吉他'},
    productDockSearch:{value:' 5000913 ', dataset:{opsImeComposing:'1'}},
    productSearchResults:{isConnected:true, focus(){calls.push('focus');}, scrollIntoView({block}){calls.push(block);}}
  };
  function run(allow, session = null) {
    submit(id=>nodes[id], state, session, skip=>{
      assert.ok(!skip);
      calls.push('confirm');
      return allow;
    }, id=>calls.push('cancel '+id), id=>calls.push('render '+id), 24, {requestAnimationFrame:fn=>fn()});
  }
  run(true);
  assert.equal(nodes.productSearchDialog.open, true);
  assert.deepEqual(calls, []);
  delete nodes.productDockSearch.dataset.opsImeComposing;
  run(false);
  assert.deepEqual(calls, ['confirm']);
  assert.equal(state.productSearch, '吉他');
  assert.equal(nodes.productSearch.value, '吉他');
  nodes.productSearchDialog.open=true;
  calls.length=0;
  run(true);
  assert.deepEqual(calls, ['confirm','cancel productSearch','render productSearch','focus','start']);
  assert.equal(nodes.productSearch.value, '5000913');
  assert.deepEqual(state, {productSearch:'5000913', productVisible:24, productSeries:'all', productFilter:'all', productDisplayMode:'text'});
  nodes.productSearchDialog.open=true;
  nodes.productDockSearch.value='';
  calls.length=0;
  run(false, {active:true});
  assert.deepEqual(calls, ['cancel productSearch','render productSearch','focus','start']);
  assert.equal(state.productSearch, '');
});

test('keypad value logic handles 1, 12, backspace, clear and a middle caret', () => {
  const fakeDocument = { activeElement: null };
  const selection = Function('document', 'input', functionBody(engine, 'searchInputSelection')).bind(null, fakeDocument);
  const nextValue = Function('searchInputSelection', 'input', 'key', functionBody(engine, 'nextSearchKeyValue')).bind(null, selection);
  const input = { value: '', selectionStart: 0, selectionEnd: 0 };
  fakeDocument.activeElement = input;

  function apply(key) {
    const next = nextValue(input, key);
    input.value = next.value;
    input.selectionStart = next.caret;
    input.selectionEnd = next.caret;
    return next;
  }

  assert.deepEqual(apply('1'), { value: '1', caret: 1 });
  assert.deepEqual(apply('2'), { value: '12', caret: 2 });
  assert.deepEqual(apply('back'), { value: '1', caret: 1 });
  assert.deepEqual(apply('clear'), { value: '', caret: 0 });

  input.value = '12';
  input.selectionStart = 1;
  input.selectionEnd = 1;
  assert.deepEqual(apply('3'), { value: '132', caret: 2 });
  input.selectionStart = 0;
  input.selectionEnd = 2;
  assert.deepEqual(apply('back'), { value: '2', caret: 0 });
});

test('mobile enhancement has no second POS search implementation', () => {
  assert.doesNotMatch(mobileHistory, /posSearch|updateSearchResults|stopImmediatePropagation/);
  assert.match(mobileHistory, /buildHistoryCards/);
});

test('IME Enter cannot start a search while iPhone composition is still active', () => {
  assert.match(engine, /event\.isComposing\|\|event\.keyCode===229\|\|event\.target\.dataset\.opsImeComposing==='1'/);
});

test('catalog search text and SKU order are prepared once and reused', () => {
  assert.match(engine, /prepareCatalogSearchIndex\(\)/);
  assert.match(engine, /function catalogRowsInSkuOrder\(/);
  assert.match(engine, /function catalogMatchesSearch\(/);
  assert.match(functionBody(engine, 'productFiltered'), /catalogRowsInSkuOrder\(\)/);
  assert.match(functionBody(engine, 'purchaseEntryFilteredProducts'), /catalogRowsInSkuOrder\(\)/);
  assert.match(functionBody(engine, 'stocktakeFilteredProducts'), /catalogRowsInSkuOrder\(\)/);
});

test('product search renders 24 at a time while the other working searches retain their existing bounds', () => {
  const product = functionBody(engine, 'productSearchResultsHtml');
  const pos = functionBody(engine, 'posSearchResultsHtml');
  const purchaseEntry = functionBody(engine, 'purchaseEntrySearchResult');
  const stocktake = functionBody(engine, 'stocktakeSearchResult');
  const purchaseLow = functionBody(engine, 'purchaseLowSearchResult');
  const inventory = functionBody(engine, 'inventorySearchResult');

  assert.match(product, /visible=rows\.slice\(0,state\.productVisible\)/);
  assert.doesNotMatch(product, /hasSearch\?rows/);
  assert.match(pos, /catalogRowsInSkuOrder\(\)\.filter/);
  assert.match(purchaseEntry, /clean\(state\.purchaseEntrySearch\)\?all:all\.slice\(0,240\)/);
  assert.match(stocktake, /clean\(state\.stocktakeSearch\)\?all:all\.slice\(0,240\)/);
  assert.match(purchaseLow, /term\?filtered:filtered\.slice\(0,80\)/);
  assert.match(inventory, /term\?filtered:filtered\.slice\(0,300\)/);

  for (const body of [product, pos, purchaseEntry, stocktake, purchaseLow, inventory]) {
    assert.doesNotMatch(body, /slice\(0,\s*30\)|length\s*>=\s*30|\?30:/);
  }
  for (const name of ['renderSales', 'renderSalesV4', 'renderSalesV5']) {
    assert.doesNotMatch(functionBody(engine, name), /slice\(0,\s*30\)|length\s*>=\s*30/);
  }
});

test('listing preparation is a simple per-product workspace and no longer part of the product editor', () => {
  const productForm = functionBody(engine, 'productFormHtml');
  const saveProduct = functionBody(engine, 'saveProductChanges');
  const openCase = functionBody(engine, 'openProductListingCase');
  const caseForm = functionBody(engine, 'productListingCaseFormHtml');
  const saveCase = functionBody(engine, 'saveProductListingCase');

  for (const field of ['productResearchStatus', 'shopeeCategoryPath', 'shippingDecision', 'packageLengthCm']) {
    assert.doesNotMatch(productForm, new RegExp(field), `${field} must stay out of the main product form`);
    assert.doesNotMatch(saveProduct, new RegExp(field), `${field} must not be written by saveProduct`);
    assert.match(saveCase, new RegExp(field), `${field} must be written by saveProductListingCase`);
  }
  assert.match(caseForm, /productResearchStatus/);
  assert.match(caseForm, /shopeeCategoryPath/);
  assert.match(caseForm, /productShippingChoiceHtml\(shipping\.decision\)/);
  assert.match(caseForm, /name="shopeeAttributeValues"/);
  assert.match(saveCase, /shopeeAttributeValues:productShopeeAttributesFromForm/);
  assert.match(caseForm, /productShopeeAttributeEditorHtml\(p,row\)/);
  assert.match(engine, /愛好與收藏品 > 樂器與樂器配件 > 弦樂器 > 吉他、貝斯/);
  assert.match(engine, /Warranty Duration/);
  assert.match(engine, /Warranty Type/);
  assert.match(engine, /管理者於上架前確認/);
  assert.match(engine, /function productMusicFamily\(p,row,path\)/);
  assert.match(engine, /shopeeMusicFamilyFromText\(productText\)\|\|shopeeMusicFamilyFromText\(path\)/);
  assert.match(engine, /const descendants=family===existingFamily/);
  assert.match(engine, /data-shopee-attribute-original/);
  assert.match(caseForm, /packageLengthCm/);

  assert.match(engine, /listingCases:'opsProductListingCases'/);
  assert.match(firestoreRules, /'opsProductListingCases'/);
  assert.match(openCase, /COLLECTIONS\.listingCases\)\.doc\(id\)\.get\(\)/);
  assert.doesNotMatch(engine, /getCollection\(COLLECTIONS\.listingCases/);
  assert.match(engine, /data-action="product-listing-case-open"/);
  assert.match(saveCase, /COLLECTIONS\.listingCases\)\.doc\(id\)/);
  assert.match(saveCase, /priceSnapshot/);
  assert.match(saveCase, /easyStore:productListingAutomaticPrice\(p,'easyStorePrice'\)/);
  assert.match(saveCase, /enabledPlatforms:\{easyStoreShopee:true,momo:true,coupang:true\}/);
  assert.match(caseForm, /name="enabledEasyStoreShopee" value="1"/);
  assert.match(caseForm, /name="enabledMomo" value="1"/);
  assert.match(caseForm, /name="enabledCoupang" value="1"/);
  assert.doesNotMatch(caseForm, /type="checkbox" name="enabled(?:EasyStoreShopee|Momo|Coupang)"/);
  assert.match(caseForm, /不需勾選/);
  assert.match(functionBody(engine, 'productListingAutomaticPrice'), /p&&p\.storePrice/);
  assert.match(caseForm, /不先搜尋平台目錄/);
  assert.match(caseForm, /新增商品遇到既有平台編號會停止/);
  assert.match(caseForm, /修改商品缺少既有編號也會停止/);
  assert.doesNotMatch(caseForm, /shopeeListingDecision/);
  assert.doesNotMatch(caseForm, /蝦皮防重複檢查|Match product|系統先檢查/);
  assert.doesNotMatch(caseForm, /<label>商品網址<\/label>/);
  assert.doesNotMatch(caseForm, /<label>注意事項<\/label>|商品資料、抓圖範圍或不能出現的內容/);
  assert.match(caseForm, /ops-listing-media-actions/);
  assert.match(caseForm, /開始搜圖/);
  assert.match(caseForm, /productSupplierShortcutsHtml\('ops-listing-single-image-controls'\)/);
  assert.match(engine, /href="https:\/\/www\.taobao\.com\/"/);
  assert.match(engine, /href="https:\/\/www\.1688\.com\/"/);
  assert.match(engine, /ops-listing-supplier-shortcuts/);
  assert.match(caseForm, /productReferenceImageUpload/);
  assert.match(caseForm, /選擇圖片上傳/);
  assert.match(caseForm, /productPhysicalImageUpload/);
  assert.doesNotMatch(caseForm, /從淘寶／1688 框選截圖/);
  assert.match(caseForm, /product-image-collection-toggle/);
  assert.doesNotMatch(caseForm, /這一步只收圖，不做簡繁轉換|截錯可在下方直接刪除|Ctrl＋Shift＋Y/);
  assert.match(caseForm, /productReferenceImageSelectorHtml/);
  assert.doesNotMatch(caseForm, /重新製作勾選圖片/);
  assert.match(caseForm, /imageGenerationInstructions/);
  assert.match(caseForm, /name="listingChangeInstructions"/);
  assert.match(caseForm, /ops-listing-instruction-grid/);
  assert.ok(caseForm.indexOf('productReferenceImagePreview') < caseForm.indexOf('name="listingChangeInstructions"'));
  assert.equal((caseForm.match(/data-action="product-listing-speech"/g) || []).length, 2);
  assert.doesNotMatch(caseForm, /product-ai-image-generate/);
  assert.doesNotMatch(caseForm, /整理文案與圖片/);
  assert.match(caseForm, /id="productCompletedImageUpload"/);
  assert.match(caseForm, /進階回填角色完成圖/);
  assert.doesNotMatch(caseForm, />上傳 Codex 已完成圖片</);
  assert.match(caseForm, /product-listing-speech/);
  assert.doesNotMatch(caseForm, /圖片來源可選一種|固定圖片格式已套用|商品與抓圖注意事項|進階：直接貼圖片網址/);
  assert.match(engine, /const warrantyInfo=[^\n]+\|\|'保固半年'/);
  assert.match(engine, /warrantyInfo:warrantyInfo/);
  assert.match(caseForm, /完整商品介紹/);
  assert.match(caseForm, /固定目標為 10 個可驗證特色、8 個使用重點/);
  assert.match(caseForm, /實體商品免責句固定放在最後/);
  assert.match(caseForm, /商品規格/);
  assert.match(caseForm, /name="productDescription"/);
  assert.match(caseForm, /<textarea name="sellingPoints" hidden>/);
  assert.match(caseForm, /<textarea name="commonProductDescription" hidden>/);
  assert.doesNotMatch(caseForm, /一句商品賣點|活潑商品介紹|勾選的原圖直接上架|先把你有的資料放進來|有網址或照片就放進來|ops-detail-no-image/);
  assert.doesNotMatch(caseForm, /完整研究|身分確認依據|版本／來源衝突|實際採用的研究來源/);
  assert.match(caseForm, /commonContentDecision/);
  assert.match(caseForm, /momoHtml/);
  assert.match(caseForm, /coupangDescriptionHtml/);
  assert.match(functionBody(engine, 'productResearchReady'), /draft\.productDescription/);
});

test('listing page does not expose its legacy OpenAI runner and never starts it on open', () => {
  const runner = functionBody(engine, 'runProductAiResearch');
  const saveProduct = functionBody(engine, 'saveProductChanges');
  const openCase = functionBody(engine, 'openProductListingCase');
  const caseForm = functionBody(engine, 'productListingCaseFormHtml');

  assert.doesNotMatch(caseForm, /data-action="product-ai-research-run"/);
  assert.doesNotMatch(caseForm, /data-action="product-ai-image-generate"/);
  assert.match(engine, /researchProductListingCase/);
  assert.match(runner, /productId:id/);
  assert.match(runner, /requestProductListingImageGeneration/);
  assert.match(runner, /selectedReferenceImageUrls/);
  assert.match(runner, /COLLECTIONS\.listingCases|openProductListingCase/);
  assert.doesNotMatch(runner, /COLLECTIONS\.products|opsInternalProducts/);
  assert.doesNotMatch(saveProduct, /aiResearch|researchProductListingCase/);
  assert.doesNotMatch(engine, /function shouldAutoResearchProductListingCase/);
  assert.doesNotMatch(openCase, /runProductAiResearch/);
  assert.doesNotMatch(caseForm, /整理文案與圖片/);
  assert.match(engine, /已停用網頁 OpenAI/);
  assert.doesNotMatch(engine, /OPENAI_API_KEY|api\.openai\.com/);
});

test('Codex handoff repairs legacy decision states instead of blocking the task', () => {
  const normalizer = functionBody(engine, 'normalizeProductListingDecision');
  const caseNormalizer = functionBody(engine, 'normalizeProductListingCase');
  const saver = functionBody(engine, 'saveProductListingCase');
  const draft = functionBody(engine, 'productListingDraftFromForm');

  assert.match(normalizer, /pending.*accepted.*rejected/);
  assert.match(normalizer, /:['"]pending['"]/);
  assert.match(caseNormalizer, /normalizeProductListingDecision\(source\.identityDecision\)/);
  assert.match(saver, /decisionValues\[name\]=normalizeProductListingDecision/);
  assert.doesNotMatch(saver, /採用狀態格式不正確/);
  assert.match(draft, /normalizeProductListingDecision\(data\.get\('identityDecision'\)\)/);
});

test('listing case supports manager-only image processing and a truthful actual publish call', () => {
  const uploader = functionBody(engine, 'uploadProductReferenceImages');
  const completedUploader = functionBody(engine, 'uploadProductCompletedListingImages');
  const completedImageSync = functionBody(engine, 'syncCompletedListingImagesToProduct');
  const urlImporter = functionBody(engine, 'importProductListingImagesFromUrls');
  const generator = functionBody(engine, 'generateProductListingImage');
  const generationRequester = functionBody(engine, 'requestProductListingImageGeneration');
  const publisher = functionBody(engine, 'prepareProductListingPublish');
  const formRenderer = functionBody(engine, 'productListingCaseFormHtml');
  const storageRules = fs.readFileSync('storage.rules', 'utf8');

  assert.match(hub, /firebase-storage-compat\.js/);
  assert.match(uploader, /requireEasyStoreManagerAuth/);
  assert.match(urlImporter, /importProductListingImages/);
  assert.match(urlImporter, /requireEasyStoreManagerAuth/);
  assert.match(uploader, /ops-product-listing-cases/);
  assert.match(uploader, /image\/jpeg/);
  assert.match(storageRules, /ops-product-listing-cases/);
  assert.match(storageRules, /isManagerAuth/);
  assert.match(storageRules, /generated/);
  assert.match(storageRules, /completed/);
  assert.match(generator, /requireEasyStoreManagerAuth/);
  assert.match(generator, /requestProductListingImageGeneration/);
  assert.match(generationRequester, /generateProductListingImage/);
  assert.match(generator, /selectedReferenceImageUrls/);
  assert.match(generationRequester, /imageUrls:reference/);
  assert.match(productAiResearchSource, /listingImageUrls: listingImageUrls\.slice\(0, 12\)/);
  assert.doesNotMatch(productAiResearchSource, /STORE_PROMO_IMAGE_URL/);
  assert.match(productAiResearchSource, /status: 'ready'/);
  assert.match(productAiResearchSource, /已加入準備上架/);
  assert.match(uploader, /slice\(0,PRODUCT_REFERENCE_IMAGE_MAX\)/);
  assert.match(completedUploader, /slice\(0,PRODUCT_SELECTED_IMAGE_MAX\)/);
  assert.match(formRenderer, /id="productCompletedImageUpload"/);
  assert.match(formRenderer, /進階回填角色完成圖/);
  assert.doesNotMatch(formRenderer, /上傳 Codex 已完成圖片/);
  assert.match(completedUploader, /requireEasyStoreManagerAuth/);
  assert.match(completedUploader, /codex-chat-single-pass/);
  assert.match(completedUploader, /localizationStatus:'completed'/);
  assert.match(completedUploader, /qaStatus:'approved'/);
  assert.match(completedUploader, /listingImageUrls:sharedListingUrls/);
  assert.match(completedUploader, /syncCompletedListingImagesToProduct\(id,completedCase\)/);
  assert.match(completedImageSync, /COLLECTIONS\.products/);
  assert.match(completedImageSync, /imageUrl:images\[0\]/);
  assert.match(completedImageSync, /imageUrls:images/);
  assert.match(completedImageSync, /parentImageUrls:images/);
  assert.match(completedImageSync, /variantImageUrls:\[primary\]/);
  assert.doesNotMatch(completedImageSync, /referenceImageUrls:\[\]/);
  assert.doesNotMatch(completedImageSync, /selectedReferenceImageUrls:\[\]/);
  assert.doesNotMatch(completedImageSync, /referenceImagesCleared:true/);
  assert.doesNotMatch(functionBody(engine, 'openProductListingCase'), /syncCompletedListingImagesToProduct\(id,row,true\)/);
  assert.doesNotMatch(completedUploader, /requestProductListingImageGeneration/);
  assert.doesNotMatch(generator, /identityDecision|identityStatus/);
  assert.match(publisher, /confirmAndPublishProductVariantGroup|confirmAndPublishProductListingCase/);
  assert.doesNotMatch(publisher, /dryRun:true|status:'prepared'/);
  assert.match(functionBody(engine, 'confirmAndPublishProductListingCase'), /callProductListingPublish/);
  assert.match(functionBody(engine, 'callProductListingPublish'), /publishProductListingCase/);
  assert.match(productListingPublishSource, /dryRun: false/);
  assert.match(productListingPublishSource, /upsertEasyStoreProduct/);
  assert.match(productListingPublishSource, /findEasyStoreMappingInProduct/);
  assert.match(productListingPublishSource, /acquirePublishLock/);
  assert.match(productListingPublishSource, /正在上架，請等待目前工作完成/);
  assert.match(productListingPublishSource, /platformQueueFingerprint/);
  assert.match(productListingPublishSource, /already-queued/);
  assert.match(productListingPublishSource, /mode === 'block-duplicate'/);
  assert.match(productListingPublishSource, /onMultiple: 'block'/);
  assert.match(productListingPublishSource, /awaiting-store-agent/);
  assert.match(productListingPublishSource, /waiting-easystore-sync/);
  assert.match(firestoreRules, /'opsProductListingQueue'/);
});

test('listing case offers the standard platform actions plus one fixed description-and-image refresh action', () => {
  const renderer = functionBody(engine, 'productListingCaseFormHtml');
  const actionGrid = functionBody(engine, 'productListingActionGridHtml');
  const oneClick = functionBody(engine, 'handoffProductListingToCodex');

  assert.match(renderer, /網路上架處理/);
  assert.match(renderer, /直接點一個方塊/);
  assert.match(renderer, /productListingActionGridHtml\(row\)/);
  assert.match(actionGrid, /\['all','momo','coupang','website'\]/);
  assert.match(actionGrid, /data-action="product-listing-queue-add"/);
  assert.match(actionGrid, /data-action="product-listing-codex-complete"/);
  assert.match(actionGrid, /加入待處理/);
  assert.match(actionGrid, /立即處理/);
  assert.match(actionGrid, /修改圖片及網路介紹/);
  assert.match(actionGrid, /data-purpose="'\+PRODUCT_DESCRIPTION_MEDIA_REFRESH_PURPOSE\+'"/);
  assert.match(functionBody(engine, 'applyProductListingWorkflowPurpose'), /update-existing/);
  assert.match(functionBody(engine, 'applyProductListingWorkflowPurpose'), /PRODUCT_DESCRIPTION_MEDIA_REFRESH_INSTRUCTIONS/);
  assert.match(renderer, /需要時才修改/);
  assert.doesNotMatch(renderer, /儲存並檢查/);
  assert.match(oneClick, /saveProductListingCase/);
  assert.match(oneClick, /caseStatus:'waiting-codex'/);
  assert.match(oneClick, /codexHandoff:\{status:'pending'/);
  assert.match(oneClick, /productListingCodexThreadUrl/);
  assert.doesNotMatch(oneClick, /researchProductListingCase/);
  assert.doesNotMatch(oneClick, /requestProductListingImageGeneration/);
  assert.match(oneClick, /completedMediaReady/);
  assert.match(oneClick, /listingTargetScope:listingTargetScope/);
  assert.match(oneClick, /listingTargetPlatforms:listingTargetPlatforms/);
  assert.match(engine, /applyProductListingWorkflowPurpose\(form,el\.dataset\.purpose\)/);
  assert.match(oneClick, /callProductListingPublishWithTransientRetry/);
  assert.match(functionBody(engine, 'productListingImageGenerationReady'), /status\)\.toLowerCase\(\)!=='completed'/);
  assert.match(functionBody(engine, 'productListingImageGenerationReady'), /sourceImageUrls/);
  assert.match(functionBody(engine, 'productListingImageGenerationReady'), /failedCount/);
  assert.match(functionBody(engine, 'productListingImageGenerationReady'), /processedCount/);
  assert.match(functionBody(engine, 'productListingImageGenerationReady'), /localizationStatus==='completed'/);
  assert.doesNotMatch(oneClick, /dryRun/);
  assert.match(productAiResearchSource, /分類必須限定在「樂器／樂器配件」分類樹內/);
  assert.match(productAiResearchSource, /Only outputs created by this localization run may enter the publish list/);
  assert.doesNotMatch(productAiResearchSource, /existingListingImageUrls\.filter/);
  const generatorStart = productAiResearchSource.indexOf('target.generateProductListingImage = onCall');
  assert.notEqual(generatorStart, -1);
  const generator = productAiResearchSource.slice(generatorStart);
  assert.match(generator, /processingMode: 'single-pass'/);
  assert.match(generator, /localizationStatus: 'completed'/);
  // A read-only QA pass compares source and final artwork. Never auto-redraw rejected lettering.
  assert.match(generator, /callOpenAIImageQa\(/);
  assert.match(generator, /if \(!nativeTextQa.approved\) throw new Error/);
  assert.ok(generator.indexOf('if (!nativeTextQa.approved)') < generator.indexOf('await bucket.file(objectPath).save'));
  assert.doesNotMatch(generator, /buildProductImageCorrectionPrompt\(/);
});

test('listing review honors manager identity and brand decisions and gates logistics truthfully', () => {
  const normalizer = functionBody(engine, 'normalizeProductListingCase');
  const formRenderer = functionBody(engine, 'productListingCaseFormHtml');
  const identityRenderer = functionBody(engine, 'productIdentityReviewHtml');
  const saver = functionBody(engine, 'saveProductListingCase');
  const drafter = functionBody(engine, 'productListingDraftFromForm');
  const logistics = functionBody(engine, 'productListingShopeeLogisticsReady');
  const readiness = functionBody(engine, 'productListingReadiness');
  const preview = functionBody(engine, 'openProductListingPreview');
  const resultRenderer = functionBody(engine, 'openProductListingPublishResult');
  const savedPublisher = functionBody(engine, 'publishSavedProductListingCase');
  const publisher = functionBody(engine, 'prepareProductListingPublish');

  assert.match(normalizer, /identityManualConfirmed/);
  assert.match(normalizer, /identityManualConfirmedAt/);
  assert.match(normalizer, /identityManualConfirmedBy/);
  assert.match(normalizer, /identityManualConfirmationNote/);
  assert.match(formRenderer, /productIdentityReviewHtml/);
  assert.match(identityRenderer, /我已人工核對，確認是同一件商品/);
  assert.match(saver, /shopeeBrand:clean\(data\.get\('shopeeBrand'\)\)\|\|clean\(data\.get\('brand'\)\)/);
  assert.match(saver, /identityManualConfirmedAt=serverTimestamp\(\)/);
  assert.match(saver, /writeAudit\('人工確認同一商品'/);
  assert.match(saver, /productPackageFromFormData\(data,false\)/);
  assert.doesNotMatch(saver, /shopeeListingDecision/);
  assert.match(drafter, /productPackageFromFormData\(data,false\)/);
  assert.doesNotMatch(drafter, /shopeeListingDecision/);
  assert.match(logistics, /longest<=45&&total<=105&&weight<=5/);
  assert.match(logistics, /shippingDecision==='home'\)return true/);
  assert.match(logistics, /longest<=150&&total<=210&&weight<=20/);
  assert.match(readiness, /shopeeLogisticsReady/);
  assert.match(readiness, /shopeeLogisticsManualConfirmationRequired/);
  assert.match(preview, /一般宅配可以先送出/);
  assert.match(preview, /蝦皮實際物流尚未自動選好/);
  assert.match(preview, /可送出・待選物流/);
  assert.match(preview, /listingIntentPolicy\.identityAction/);
  assert.match(preview, /禁止建立重複商品/);
  assert.match(preview, /不預先搜尋平台目錄/);
  assert.match(preview, /還有幾個上架欄位需要補/);
  assert.doesNotMatch(preview, /Match product|防重複方式/);
  assert.match(resultRenderer, /一般宅配的實際物流仍須確認/);
  assert.match(resultRenderer, /已凍結的處理方式與中央平台 ID/);
  assert.match(resultRenderer, /沒有擅自改成新增或修改/);
  assert.match(resultRenderer, /只有送出結果不明時才精確查同 SKU/);
  assert.doesNotMatch(resultRenderer, /新增／更新狀態仍須確認|多筆或不確定就停止/);
  assert.match(savedPublisher, /shippingDecision:clean\(raw\.shippingDecision\)/);
  assert.doesNotMatch(savedPublisher, /shopeeListingDecision/);
  assert.match(publisher, /if\(!readiness\.all\)/);
  assert.match(publisher, /尚未送出上架/);
});

test('variant-first product images are retained in the core renderer', () => {
  assert.match(engine, /const mainImage=variantImages\[0\]\|\|parentImages\[0\]/);
  assert.match(engine, /const systemName=clean\(p\.originalName\|\|p\.name\|\|p\.onlineName\)/);
});
