'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const source = fs.readFileSync('operations-phase1.js', 'utf8');

function section(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + 1);
  assert.ok(first >= 0 && last > first, `找不到程式區段：${start}`);
  return source.slice(first, last);
}

function loadPureFunction(start, end, name, dependencies) {
  const body = section(start, end);
  const names = Object.keys(dependencies || {});
  const values = names.map((key) => dependencies[key]);
  return Function(...names, "'use strict';\n" + body + "\nreturn " + name + ";")(...values);
}

test('八個直接處理方塊把選定範圍帶入指定 Codex 對話並授權後端續跑', () => {
  assert.match(source, /const PRODUCT_LISTING_CODEX_THREAD_URL = 'codex:\/\/threads\/'/);
  assert.match(source, /function productListingCodexThreadUrl\(prompt\)/);
  assert.match(source, /params\.set\('prompt',clean\(prompt\)\)/);
  assert.match(source, /async function handoffProductListingToCodex\(form,targetScope\)/);
  assert.match(source, /listingTargetScope:listingTargetScope/);
  assert.match(source, /listingTargetPlatforms:listingTargetPlatforms/);
  assert.match(source, /caseStatus:'waiting-codex'/);
  assert.match(source, /codexHandoff:\{status:'pending'/);
  assert.match(source, /workflowVersion:PRODUCT_LISTING_WORKFLOW_VERSION/);
  assert.match(source, /preflightSnapshot:snapshot/);
  assert.match(source, /neverRebuildPreflightDuringRetry:true/);
  assert.match(source, /global\.location\.href=threadUrl/);
  assert.match(source, /autoPublishAuthorization:\{granted:true/);
  assert.match(source, /noSecondConfirmation:true/);
  assert.match(source, /momoMainAdAndPromotionImagesAreSeparate:true/);
  assert.match(source, /momoPromotionRequiredBeforeFirstSubmit:true/);
  assert.match(source, /easyStoreImageUrlUploadFallback:true/);
  assert.match(source, /retrySameUrlInFreshInAppWorkTabWhenClaimedTabInputFails:true/);
  assert.match(source, /batchSessionPreflightBeforeFirstProduct:true/);
  assert.match(source, /requireAllPlatformSessionsOperableBeforeBatchStart:false,platformSessionBlockersAreIsolated:true/);
  assert.match(source, /lightweightSessionProbeBeforeEveryProductAndStage:true/);
  assert.match(source, /autoRecoverSavedCredentialSessions:true/);
  assert.match(source, /neverAskUserForRecoverableSessionRestart:true/);
  assert.match(source, /fillStableControlsInSingleSectionPass:true/);
  assert.match(source, /snapshot\.executionPolicy\.validateSectionOnceAfterBatch=false/);
  assert.match(source, /snapshot\.executionPolicy\.validateDynamicSectionOnceAfterBatch=true/);
  assert.match(source, /snapshot\.executionPolicy\.fastEssentialVerification=false/);
  assert.match(source, /dynamicControlsSequentialWithinSection:true/);
  assert.match(source, /shopeeLargeItemHctAndSellerDelivery:true/);
  assert.match(source, /easyStoreGroupedGalleryOfficialMaximum:9/);
  assert.match(source, /easyStoreVariantImageBindingMode:'in-app-browser-admin-selector'/);
  assert.doesNotMatch(source, /Codex 待辦已建立/);
});

test('立即處理方塊不再直接執行 OpenAI 文案與圖片 API 流程', () => {
  const handler = source.match(/if\(action==='product-listing-codex-complete'\)\{[\s\S]*?\n\s*\}/)[0];
  assert.match(handler, /handoffProductListingToCodex/);
  assert.doesNotMatch(handler, /completeProductListingWithCodex/);
  assert.doesNotMatch(source, /async function completeProductListingWithCodex/);
  assert.doesNotMatch(handler, /researchProductListingCase|generateProductListingImage/);
  assert.match(source, /完成圖已齊全，正在啟動/);
  assert.match(source, /同一份 v3 快照只會處理本次選擇的通路/);
  assert.match(source, /callProductListingPublishWithTransientRetry\(id,form\)/);
  assert.match(source, /不得重新呼叫網站的 OpenAI 文案或圖片 API/);
  assert.match(source, /已停用網頁 OpenAI/);
});

test('交接會等待收圖、保存後重讀案件，再從固定快照建立指令', () => {
  const handoff = section('async function handoffProductListingToCodex(form,targetScope)', 'function productListingCodexResultDraft');
  const wait = handoff.indexOf('await finishProductImageCollectionBeforeHandoff(form)');
  const refresh = handoff.indexOf('await refreshProductListingHandoffMediaFromDatabase(form)');
  const save = handoff.indexOf('await saveProductListingCase(form,false,true,true)');
  const reload = handoff.indexOf('await loadProductListingCodexHandoffSnapshot(product)');
  const prompt = handoff.indexOf('productListingCodexHandoffPrompt(product,snapshot)');
  assert.ok(wait >= 0 && refresh > wait && save > refresh && reload > save && prompt > reload);
  assert.doesNotMatch(handoff, /const draft=productListingDraftFromForm\(form\)/);
  assert.doesNotMatch(handoff, /confirmAction\(/);
});

test('沒有待存圖片時不等待舊收圖 Promise，交接進度能定位每個保存階段', () => {
  const drain = section('async function drainProductImageCollectionUploads(form)', 'async function stopProductImageCollection(form)');
  const handoff = section('async function handoffProductListingToCodex(form,targetScope)', 'function productListingCodexResultDraft');
  assert.match(drain, /if\(productImageCollectionPendingUploads===0\)/);
  assert.ok(drain.indexOf('if(productImageCollectionPendingUploads===0)') < drain.indexOf('await Promise.race'));
  assert.match(drain, /productImageCollectionUploadChain=Promise\.resolve\(\)/);
  assert.match(handoff, /收圖已固定，正在重讀完成圖/);
  assert.match(handoff, /細項代表圖已確認，正在保存案件/);
  assert.match(handoff, /案件已保存，正在建立不可變快照/);
});

test('Codex deep link 只帶短交接，完整規則仍保存在案件避免多細項連結過長', () => {
  const activation = section('function productListingCodexActivationPrompt', 'function productListingCodexThreadUrl');
  const handoff = section('async function handoffProductListingToCodex(form,targetScope)', 'function productListingCodexResultDraft');
  assert.match(activation, /\[固定流程 v3 短交接\]/);
  assert.match(activation, /codexHandoff\.prompt 與 codexHandoff\.preflightSnapshot/);
  assert.match(activation, /本組每個商品的繁體完成圖/);
  assert.match(activation, /只准處理 .*未選通路禁止操作/);
  assert.match(activation, /啟動本次已選通路/);
  assert.match(handoff, /activationPrompt=productListingCodexActivationPrompt\(product,snapshot\)/);
  assert.match(handoff, /threadUrl=productListingCodexThreadUrl\(activationPrompt\)/);
  assert.match(handoff, /activationPrompt:activationPrompt,prompt:prompt/);
  assert.match(handoff, /copyProductListingCodexPrompt\(activationPrompt\)/);
  assert.doesNotMatch(handoff, /productListingCodexThreadUrl\(prompt\)/);
});

test('固定流程鎖定綠底品牌母版、MOMO 專推圖與 EasyStore 後立即接蝦皮', () => {
  assert.match(source, /product-listing-brand-template-portrait\.png/);
  assert.match(source, /上方品牌區固定高 200 px，精確占整張高度 20%/);
  assert.match(source, /Logo 位於頁首中間偏右、完整留在品牌區內/);
  assert.match(source, /商品詳細介紹的每張圖先建立含 SKU、內容指紋與順序的唯一檔名，再使用「上傳圖片」→「此裝置上傳」/);
  assert.match(source, /preparedPlatformFieldPlan 產生專推圖網址、唯一素材檔名與指紋/);
  assert.match(source, /三處未齊全時禁止第一次發布/);
  assert.match(source, /禁止沿用同名素材銀行舊圖/);
  assert.match(source, /單一商品、同款多細項與加入既有商品成為細項都使用同一 firstSubmitMediaGate/);
  assert.match(source, /整筆主商品共用一張專推圖/);
  assert.match(source, /MOMO 商店分類最多 5 個/);
  assert.match(source, /preparedPlatformFieldPlan\.momo\.preparedFields\.firstSubmitMediaGate/);
  assert.match(source, /零庫存保留 0/);
  assert.match(source, /不套舊1000件門檻/);
  assert.match(source, /不自動下架範圍外商品/);
  assert.match(source, /受限保存同一草稿及原因/);
  assert.match(source, /EasyStore 一經正式核對 verified/);
  assert.match(source, /EasyStore verified 後立刻解除蝦皮依賴/);
  assert.match(source, /後續區段已填後禁止返回或重新產生/);
  assert.match(source, /長邊以 1600～2000 px 為宜/);
});

test('新 SKU 必須先回正各平台固定入口，且同 SKU 重試保留原草稿', () => {
  assert.match(source, /newCaseBoundaryResetRequired:true/);
  assert.match(source, /discardPreviousCaseUiState:true/);
  assert.match(source, /openCanonicalPlatformEntryBeforeNewCase:true/);
  assert.match(source, /doNotResetSameSkuRetryDraft:true/);
  assert.match(source, /新案件邊界規則/);
  assert.match(source, /不得把上一件畫面當成資料錯誤/);
});

test('交接中用 inert 鎖住互動，但不會 disabled 表單欄位後再保存空資料', () => {
  const ui = section('function setProductListingCodexUi', 'function productListingCodexMediaSnapshot');
  assert.match(ui, /button\.disabled=running/);
  assert.match(ui, /form\.inert=running/);
  assert.doesNotMatch(ui, /lockProductListingCaseForm/);
  assert.doesNotMatch(ui, /form\.disabled/);
});

test('獨立商品真正沒有來源圖與完成圖時不建立零圖工作', () => {
  const validator = section('function requireProductListingCodexHandoffMedia', 'function productListingCodexHandoffPrompt');
  const handoff = section('async function handoffProductListingToCodex(form,targetScope)', 'function productListingCodexResultDraft');
  assert.match(validator, /item\.imageStatus==='missing-source'/);
  assert.match(validator, /item\.imageStatus==='missing-lineage'/);
  assert.match(validator, /圖片尚未完整保存到商品案件/);
  assert.match(validator, /不會拿同系列商品圖片替代/);
  assert.ok(handoff.indexOf('requireProductListingCodexHandoffMedia(snapshot)') < handoff.indexOf("caseStatus:'waiting-codex'"));
});

test('交接逐案件列出來源、待繁體化、完成圖與圖片狀態', () => {
  const media = section('function productListingCodexMediaSnapshot', 'async function loadProductListingCodexHandoffCase');
  const prepared = section('function productListingCodexPreparedCase', 'async function loadProductListingCodexHandoffCase');
  const prompt = section('function productListingCodexHandoffPrompt', 'function productListingCodexThreadUrl');
  assert.match(media, /selectedReferenceImageUrls/);
  assert.match(media, /generatedListingImages/);
  assert.match(media, /sourceImageUrl/);
  assert.match(media, /completedImageUrls/);
  assert.match(media, /missing-lineage/);
  assert.match(prepared, /selectedReferenceImageUrls/);
  assert.match(prepared, /imageGenerationInstructions/);
  assert.match(prepared, /priceSnapshot/);
  assert.match(prepared, /shippingDecision/);
  assert.match(prompt, /codexHandoff\.preflightSnapshot 是不可變的 handoff input snapshot/);
  assert.match(prompt, /Codex 完成圖片後，把 generatedListingImages 寫回各商品案件/);
  assert.match(prompt, /第一次進入平台前，後端會重讀全部案件的最新完成輸出/);
  assert.match(prompt, /目標通路.*及所有重試只准沿用該快照/);
  assert.match(prompt, /來源圖 .*待繁體化／定案 .*完成圖 .*實體圖 .*缺少角色 .*狀態/);
  assert.match(prompt, /這是唯一標準流程/);
  assert.match(prompt, /目標範圍：/);
  assert.match(prompt, /不得擴大到其他通路/);
  assert.match(prompt, /每站送出後只以本案完全相同 SKU 做一次正式資料核對/);
  assert.match(prompt, /本次根節點為/);
  assert.match(prompt, /蝦皮.*只依賴 EasyStore/);
  assert.match(prompt, /productListingVerificationInstructions\(\)/);
  assert.match(prompt, /內部辨識圖不得送平台/);
  assert.match(prompt, /來源不符、原圖冒充完成圖、缺角色或 assetFlags 時必須停止/);
  assert.match(prompt, /最終 job preparedSnapshot 建立後，一次完成/);
  assert.match(prompt, /共用池內 storefrontPortrait 最多一張、brandedHero 最多一張/);
  assert.match(prompt, /MOMO 第 2 或第 3 張必須先保留專推圖/);
  assert.match(prompt, /商品主圖、廣告用圖與商品詳細介紹編輯器內的專推圖是三個互相獨立的必填位置/);
  assert.match(prompt, /甲指第三方 000001 仍保存/);
  assert.match(prompt, /storefrontPortrait 使用 700×1000 px、7:10/);
  assert.match(prompt, /brandedHero 使用 1000×1000 px、1:1/);
  assert.match(prompt, /cleanMain 為 1000×1000 px、1:1/);
  assert.match(prompt, /上方品牌區固定高 200 px，精確占整張高度 20%/);
  assert.match(prompt, /不得貼邊或跨入內容區/);
  assert.match(prompt, /內容區外框固定 #4F775F、內縮約 7 px、圓角細線/);
  assert.match(prompt, /30 種完整商業海報藝術方向以 random-without-replacement/);
  assert.match(prompt, /1:1 與 7:10 沿用相同藝術方向/);
  assert.match(prompt, /OCR 逐字辨識/);
  assert.match(prompt, /禁止用筆畫塗改、描字/);
  assert.match(prompt, /找不到就列待補並保存原件及原因，不得放大假清晰/);
  assert.match(prompt, /同一輪圖片處理只產生本次目標通路需要的首圖版型/);
  assert.match(prompt, /不得進平台後才重新裁切或設計/);
  assert.match(prompt, /第三方商家浮水印並完整移除/);
  assert.match(prompt, /半截文字整塊刪除/);
  assert.match(prompt, /preflightSnapshot\.decisionContract 是唯一執行契約/);
  assert.match(prompt, /只有 judgmentFields 可以由 Codex/);
  assert.match(prompt, /Codex 對話旁邊的內建瀏覽器/);
  assert.match(prompt, /不得操作使用者主要 Chrome/);
  assert.match(prompt, /未選通路不得登入、開頁或操作/);
  assert.match(prompt, /只暫停該平台，記錄原因及可重試時間/);
  assert.match(prompt, /可恢復登入應使用內建瀏覽器保存帳密與已知入口自動恢復/);
  assert.match(prompt, /每件商品及每個平台階段開始前只做輕量存活檢查/);
  assert.match(prompt, /不得因可恢復的頁籤或登入失效詢問是否重開、是否登入或是否繼續/);
  assert.match(prompt, /同一內建瀏覽器開一個工作頁籤載入完全相同網址/);
  assert.match(prompt, /輸入控制備援，不是第二條上架路徑/);
  assert.match(prompt, /按下「立即處理」已授權/);
  assert.match(prompt, /listingTargetPlatforms 全部 verified/);
  assert.match(prompt, /不得再產生「確認上架／確認提交／套用細項」/);
  assert.match(prompt, /本案專用本機暫存目錄/);
  assert.match(prompt, /「商品描述 → 新增圖片 → 從電腦裝置上傳」原生欄位/);
  assert.match(prompt, /商品主圖、廣告用圖、編輯器專推圖三處完成並儲存後/);
  assert.match(prompt, /只重開同一商品一次確認兩段固定原文各一次、全部 CDN 圖片、完整順序/);
  assert.match(prompt, /不得先送空缺版本再回頭補/);
  assert.match(prompt, /此帳號無此功能權限/);
  assert.match(prompt, /不得直接判定整個帳號無權限/);
  assert.match(prompt, /唯一檔名/);
  assert.match(prompt, /規格異動流程/);
  assert.match(prompt, /只有規格異動流程也明確拒絕一次後/);
  assert.match(prompt, /先收合內嵌客服聊天/);
  assert.match(prompt, /已存在的繁體完成圖庫選取/);
  assert.match(prompt, /不得開啟 Windows 原生選檔視窗/);
  assert.match(prompt, /包裝重量換算的必填公克數/);
  assert.match(prompt, /進入第一個平台前先產生本次目標通路完整欄位表/);
  assert.match(prompt, /不得每站重新掃描整頁/);
  assert.match(prompt, /頁面版型未改變時直接套用已準備欄位/);
  assert.match(prompt, /MOMO 第三方 000001/);
  assert.match(prompt, /generatedListingImages 的公開完成圖網址批次加入/);
  assert.match(prompt, /蝦皮大型商品必須同時開啟符合材積級距的新竹物流與「賣家宅配：大型\/超重物品運送」/);
  assert.match(prompt, /「商品描述 → 新增圖片 → 從電腦裝置上傳」原生欄位/);
  assert.match(prompt, /價格同步只固定勾選「套用價格調整」/);
  assert.match(prompt, /酷澎新增固定走已驗證的「以圖片建立」同一草稿/);
  assert.match(prompt, /修改既有商品固定以精確賣家 SKU 與唯一 Vendor Inventory ID 開啟原商品/);
  assert.match(prompt, /同時在商品基本資訊與每一個細項列的「編輯選項屬性」/);
  assert.match(prompt, /修改選項後必須重讀兩層/);
  assert.match(prompt, /不得虛構 GTIN 或未知屬性/);
  assert.match(prompt, /product-listing-store-promo\.png 放在最後補充圖/);
  assert.match(prompt, /PC 預覽確認實體商品說明與出貨及保固說明依序結尾，不含導外圖/);
  assert.match(prompt, /按一次「產生商品資訊」/);
  assert.match(prompt, /每一個細項各自的 cleanMain/);
  assert.match(prompt, /不得只上傳第一個細項的圖片/);
  assert.match(prompt, /以每一列為範圍/);
  assert.match(prompt, /不得用整頁動態 nth 順序跨列填寫/);
  assert.match(prompt, /立即開啟自動儲存並儲存同一草稿/);
  assert.match(prompt, /把新細項改回舊值/);
  assert.match(prompt, /細項欄位若呈唯讀或值無效，只能在尚未填寫細項商務、配送或介紹以前/);
  assert.match(prompt, /審核中只記為已送審，不得誤報已上架/);
  assert.match(prompt, /只依 preflightSnapshot\.listingIntent 決定/);
  assert.match(prompt, /新增模式遇到既有 ID 必須停止/);
  assert.match(prompt, /修改模式缺少既有 ID 必須停止/);
  assert.match(prompt, /送出前後或結果不明時.*精確查詢一次/);
  assert.match(prompt, /不得用名稱廣搜/);
  assert.match(prompt, /productDescription 只有通用提醒、商品編號、免責文字時，一律視為內容尚未完成/);
  assert.match(prompt, /「商品特色」「使用方式／適用情境」「商品規格」三段/);
  assert.match(prompt, /目標 10 點不重複/);
  assert.match(prompt, /目標 8 點有來源的使用方式／使用心得/);
  assert.match(prompt, /每個特色、使用重點與規格屬性都必須在 fieldEvidence 指向來源/);
  assert.match(prompt, /一般商品標題、內文、圖卡.*不得加入「柚子樂器」/);
  assert.match(prompt, /兩段固定說明/);
  assert.match(prompt, /出貨與保固說明為最後區塊，回條記 fixedNoticesAtEnd/);
  assert.match(prompt, /後端重讀確認後才可建立 preparedSnapshot/);
  assert.match(prompt, /本次 .*沿用同一份已完成介紹/);
});

test('固定快照會標記通用備援文案未完成，避免非空白文字被誤當正式介紹', () => {
  const prepared = section('function productListingCodexPreparedCase', 'async function loadProductListingCodexHandoffCase');
  const contract = section('function productListingDecisionContract', 'async function loadProductListingCodexHandoffSnapshot');
  assert.match(source, /function productListingDescriptionStatus\(value\)/);
  assert.match(prepared, /productDescriptionStatus:descriptionStatus/);
  assert.match(contract, /genericFallbackIsIncomplete:true/);
  assert.match(contract, /writeBackToEveryCaseBeforePreparedSnapshot:true/);
  assert.match(source, /requireStructuredVerifiedDescriptionBeforePreparedSnapshot:true/);
});

test('新細項的父商品會沿用已儲存的來源圖佇列，但不把未驗證完成圖當成繁體圖', () => {
  const merge = section('function mergeProductListingCodexQueuedMedia', 'async function loadProductListingCodexHandoffSnapshot');
  const snapshot = section('async function loadProductListingCodexHandoffSnapshot', 'function requireProductListingCodexHandoffMedia');
  assert.match(merge, /queuedSources=normalizeProductResearchSourceUrls\(row\.sourceImageUrls\)/);
  assert.match(merge, /selectedReferenceImageUrls:sourceImageUrls\.slice\(\)/);
  assert.match(merge, /pending-localization/);
  assert.doesNotMatch(merge, /row\.completedImageUrls/);
  assert.match(snapshot, /mergeProductListingCodexQueuedMedia\(item,queued,normalized\.listingTargetScope,isRoot\)/);
});

test('Codex 交接指令明確區分乾淨主圖、官網直式首圖與蝦皮方形品牌首圖', () => {
  const prompt = section('function productListingCodexHandoffPrompt', 'function productListingCodexThreadUrl');
  assert.match(prompt, /cleanMain 是純白底、無品牌框、無新增 Logo/);
  assert.match(prompt, /正好三項簡潔且已查證的特色，以及正好三張有框線的小細節圖/);
  assert.match(prompt, /上方品牌區固定高 200 px，精確占整張高度 20%/);
  assert.match(prompt, /Logo 位於頁首中間偏右、完整留在品牌區內/);
  assert.match(prompt, /30 種完整商業海報藝術方向以 random-without-replacement 抽一種/);
  assert.match(prompt, /未完成完整商業海報階段.*都在進平台前停止/);
  assert.match(prompt, /使用淺色低對比背景/);
  assert.match(prompt, /被判定為資訊卡.*都在進平台前停止/);
  assert.match(prompt, /商業海報視覺 QA 與 brandRenderProof/);
  assert.match(prompt, /商品本體原有且不可分離的印字必須保留/);
  assert.match(prompt, /1:1 與 7:10 沿用相同藝術方向及相同三張細節來源/);
  assert.match(prompt, /主商品與三張細節小圖必須來自同一完整貨號四張不同照片/);
  assert.match(prompt, /不得加入地址、電話、QR Code、價格、導外訊息、左下娃娃、PIC COLLAGE 或殘缺文字/);
  assert.match(prompt, /半截文字整塊刪除/);
});

test('交接只用 v3 固定流程，不留舊版降級或第二路徑', () => {
  const prompt = section('function productListingCodexHandoffPrompt', 'function productListingCodexThreadUrl');
  assert.match(source, /const PRODUCT_LISTING_WORKFLOW_VERSION = 'youzi-four-channel-listing-v3'/);
  assert.match(prompt, /v2 或任何其他舊快照一律停止/);
  assert.match(prompt, /不得沿用、混合或降級/);
  assert.match(prompt, /禁止先全面瀏覽或搜尋任一平台商品清單/);
  assert.match(prompt, /送出前後、回應逾時或精確狀態無法判定時，以本案件完全相同 SKU 做一次精確查詢/);
  assert.match(prompt, /蝦皮基本欄位與發布先使用 EasyStore 官方通路頁/);
  assert.match(prompt, /詳細介紹固定接續 Seller Center 同一商品/);
  assert.doesNotMatch(prompt, /MOMO 首圖必須是 (?:brandedHero|綠底|品牌圖)/);
  assert.doesNotMatch(prompt, /(?:改用|備援使用|另開一條)[^\n。]{0,30}蝦皮賣家中心/);
});

test('四通路圖片實際依完成圖角色排序，不會把來源原圖送上平台', () => {
  const normalizeUrls = (values) => Array.from(new Set((Array.isArray(values) ? values : [])
    .filter((value) => /^https?:\/\//.test(String(value)))));
  const planImages = loadPureFunction(
    'function productListingPlatformImagePlan',
    'function immutableProductListingSnapshot',
    'productListingPlatformImagePlan',
    { normalizeProductResearchSourceUrls: normalizeUrls, PRODUCT_GROUP_LISTING_IMAGE_MAX: 12 }
  );
  const sourceUrl = 'https://supplier.example.com/simplified-source.jpg';
  const secondSourceUrl = 'https://supplier.example.com/second-simplified-source.jpg';
  const heroUrl = 'https://cdn.example.com/branded-hero-zh-tw.jpg';
  const storefrontUrl = 'https://cdn.example.com/storefront-portrait-zh-tw.jpg';
  const cleanUrl = 'https://cdn.example.com/clean-main-zh-tw.jpg';
  const detailUrl = 'https://cdn.example.com/detail-zh-tw.jpg';
  const emptyFlags = {
    containsLogo: false, containsContactInfo: false, containsQrCode: false,
    greenBrandTemplate: false, momoPromotionEligible: false
  };
  const rows = [
    { sourceImageUrl: sourceUrl, url: sourceUrl, roles: ['cleanMain'], assetFlags: emptyFlags },
    { sourceImageUrl: sourceUrl, url: secondSourceUrl, roles: ['localizedDetail'], assetFlags: emptyFlags },
    { sourceImageUrl: sourceUrl, url: storefrontUrl, roles: ['storefrontPortrait'], assetFlags: { ...emptyFlags, containsLogo: true, containsText: true, greenBrandTemplate: true } },
    { sourceImageUrl: sourceUrl, url: heroUrl, roles: ['brandedHero'], assetFlags: { ...emptyFlags, containsLogo: true, greenBrandTemplate: true } },
    { sourceImageUrl: sourceUrl, url: cleanUrl, roles: ['cleanMain'], assetFlags: emptyFlags },
    { sourceImageUrl: sourceUrl, url: detailUrl, roles: ['localizedDetail'], assetFlags: { ...emptyFlags, momoPromotionEligible: true } }
  ];
  const plan = planImages(rows, [sourceUrl, secondSourceUrl]);
  assert.deepEqual(plan.easyStore.imageUrls.slice(0, 2), [storefrontUrl, cleanUrl]);
  assert.deepEqual(plan.shopee.imageUrls.slice(0, 2), [heroUrl, cleanUrl]);
  assert.deepEqual(plan.coupang.imageUrls.slice(0, 2), [cleanUrl, heroUrl]);
  assert.deepEqual(plan.momo.imageUrls.slice(0, 3), [cleanUrl, detailUrl, heroUrl]);
  assert.equal(plan.momo.promotionImageUrl, detailUrl);
  assert.equal(plan.momo.promotionImageReady, true);
  for (const platform of ['easyStore', 'shopee', 'coupang', 'momo']) {
    assert.equal(plan[platform].imageUrls.includes(sourceUrl), false);
    assert.equal(plan[platform].imageUrls.includes(secondSourceUrl), false);
  }
});

test('營運中心 12 張共用池只保留根案件品牌首圖並公平涵蓋細項乾淨圖', () => {
  const normalizeUrls = (values) => Array.from(new Set((Array.isArray(values) ? values : [])
    .filter((value) => /^https?:\/\//.test(String(value)))));
  const sharedRows = loadPureFunction(
    'function productListingSharedCompletedRows',
    'function productListingPlatformImagePlan',
    'productListingSharedCompletedRows',
    {
      readyProductListingImageRows: (prepared) => prepared.rows || [],
      productListingConflictingRoleUrls: () => new Set(),
      normalizeProductResearchSourceUrls: normalizeUrls,
      PRODUCT_GROUP_LISTING_IMAGE_MAX: 12
    }
  );
  const safeFlags = { containsLogo: false, containsText: false, containsContactInfo: false, containsQrCode: false, greenBrandTemplate: false, momoPromotionEligible: true };
  const cases = Array.from({ length: 13 }, (_, index) => ({
    gallerySourceImageUrls: [],
    preparedCase: { rows: [
      { sourceImageUrl: `https://supplier.example.com/${index}-clean.jpg`, url: `https://cdn.example.com/variant-${index}-clean.jpg`, roles: ['cleanMain'], sourceOrder: 1, assetFlags: safeFlags },
      { sourceImageUrl: `https://supplier.example.com/${index}-storefront.jpg`, url: `https://cdn.example.com/variant-${index}-storefront.jpg`, roles: ['storefrontPortrait'], sourceOrder: 1, assetFlags: { ...safeFlags, containsLogo: true, containsText: true, greenBrandTemplate: true, momoPromotionEligible: false } },
      { sourceImageUrl: `https://supplier.example.com/${index}-brand.jpg`, url: `https://cdn.example.com/variant-${index}-brand.jpg`, roles: ['brandedHero'], sourceOrder: 1, assetFlags: { ...safeFlags, containsLogo: true, containsText: true, greenBrandTemplate: true, momoPromotionEligible: false } }
    ] }
  }));
  const result = sharedRows(cases);
  assert.equal(result.length, 12);
  assert.equal(result.some((row) => row.roles.includes('cleanMain')), true);
  assert.equal(result.some((row) => row.roles.includes('brandedHero')), true);
  assert.equal(result.some((row) => row.roles.includes('storefrontPortrait')), true);
  assert.equal(result.filter((row) => row.roles.includes('brandedHero')).length, 1);
  assert.equal(result.filter((row) => row.roles.includes('storefrontPortrait')).length, 1);
  const represented = new Set(result.map((row) => /variant-(\d+)-/.exec(row.url)?.[1]).filter(Boolean));
  assert.equal(represented.size, 10);
});

test('原圖 URL 即使被舊資料誤標 ready 也不能成為完成圖', () => {
  const readyRows = section('function readyProductListingImageRows', 'function productListingConflictingRoleUrls');
  const platformPlan = section('function productListingPlatformImagePlan', 'function immutableProductListingSnapshot');
  assert.match(readyRows, /allSourceUrls\.has\(row\.url\)/);
  assert.match(platformPlan, /frozenSources\.has\(row\.url\)/);
});

test('同一案件的另一張來源圖不可冒充繁體完成圖', () => {
  const normalizeUrls = (values) => Array.from(new Set((Array.isArray(values) ? values : [])
    .filter((value) => /^https?:\/\//.test(String(value)))));
  const normalizeGenerated = (values) => (Array.isArray(values) ? values : []).map((row) => ({ ...row }));
  const readyRows = loadPureFunction(
    'function readyProductListingImageRows',
    'function productListingConflictingRoleUrls',
    'readyProductListingImageRows',
    {
      normalizeGeneratedListingImages: normalizeGenerated,
      normalizeProductResearchSourceUrls: normalizeUrls,
      normalizedProductBrandCreativeStyleAssignment: () => null,
      productBrandCreativeRenderProofMatches: () => false,
      PRODUCT_BRAND_TEMPLATE_CONTRACT: {}
    }
  );
  const sourceOne = 'https://supplier.example.com/source-one.jpg';
  const sourceTwo = 'https://supplier.example.com/source-two.jpg';
  const rows = readyRows({
    referenceImageUrls: [sourceOne, sourceTwo],
    selectedReferenceImageUrls: [sourceOne, sourceTwo],
    generatedListingImages: [
      { sourceImageUrl: sourceOne, url: sourceTwo, status: 'ready', localizationStatus: 'completed', roles: ['cleanMain'] },
      { sourceImageUrl: sourceTwo, url: 'https://cdn.example.com/source-two-zh-tw.jpg', status: 'ready', localizationStatus: 'completed', roles: ['cleanMain'] }
    ]
  });
  assert.equal(rows.some((row) => row.url === sourceTwo), false);
  assert.equal(rows.some((row) => row.url === 'https://cdn.example.com/source-two-zh-tw.jpg'), true);
});

test('同一來源可有多個角色輸出，但同一完成圖不可同時當乾淨圖與品牌圖', () => {
  const conflictingUrls = loadPureFunction(
    'function productListingConflictingRoleUrls',
    'function productListingImageRowsForRole',
    'productListingConflictingRoleUrls',
    {}
  );
  const sameSource = 'https://supplier.example.com/source.jpg';
  const validRows = [
    { sourceImageUrl: sameSource, url: 'https://cdn.example.com/clean.jpg', roles: ['cleanMain'] },
    { sourceImageUrl: sameSource, url: 'https://cdn.example.com/hero.jpg', roles: ['brandedHero'] }
  ];
  assert.deepEqual(Array.from(conflictingUrls(validRows)), []);
  const conflictRows = validRows.concat({
    sourceImageUrl: sameSource, url: 'https://cdn.example.com/clean.jpg', roles: ['brandedHero']
  });
  assert.deepEqual(Array.from(conflictingUrls(conflictRows)), ['https://cdn.example.com/clean.jpg']);
});

test('指定 v3 job 續跑只接受同一 productId 並直接交給蝦皮助手', () => {
  const resume = section('async function resumeExplicitShopeeListingFromQuery', 'function productListingTransientFailure');
  assert.match(resume, /resumeListingJob/);
  assert.match(resume, /await requireEasyStoreManagerAuth\(\)/);
  assert.match(resume, /result&&result\.jobId\)!==jobId/);
  assert.match(resume, /clean\(easyStoreStage\.status\)!=='verified'/);
  assert.match(resume, /clean\(shopeeStage\.status\)==='verified'/);
  assert.match(resume, /payload\.workflowVersion\)!==PRODUCT_LISTING_WORKFLOW_VERSION/);
  assert.match(resume, /YouziShopeeAutofill\.queue\(payload\)/);
});

test('蝦皮正式狀態儲存後沿用同一 v3 job 完成四通路工作', () => {
  const advance = section('async function advanceFixedV3AfterShopeeStatus', 'async function saveProductPlatformStatus');
  assert.match(advance, /clean\(job\.workflowVersion\)!==PRODUCT_LISTING_WORKFLOW_VERSION/);
  assert.match(advance, /clean\(easyStoreStage\.status\)!=='verified'/);
  assert.match(advance, /clean\(shopeeStage\.status\)==='verified'/);
  assert.match(advance, /await requireEasyStoreManagerAuth\(\)/);
  assert.match(advance, /httpsCallable\('verifyProductListingStage'/);
  assert.match(advance, /stage:'shopee'/);
  assert.match(advance, /platformListMatched:true,officialCatalogMatched:false/);
  assert.doesNotMatch(advance, /imageEvidenceComplete|appliedImageUrls|officialImageUrls/);
  const save = section('async function saveProductPlatformStatus', 'const LABEL_PRINT_ENDPOINTS');
  assert.match(save, /advanceFixedV3AfterShopeeStatus\(p,statuses\)/);
});
