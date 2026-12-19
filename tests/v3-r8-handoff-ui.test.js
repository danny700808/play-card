'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('operations-phase1.js','utf8');
const a = 'https://example.org/a.jpg', b = 'https://example.org/b.jpg';
const detail = 'https://example.org/size.jpg', main = 'https://example.org/main.jpg';
const label = 'https://example.org/label.jpg';

function controls(mocks = {}) {
  const ctx = vm.createContext({
    normalizePlatformListingStatus:x=>x, clean:x => String(x || '').trim(), safeUrl:x => x || '', numberOrNull:x => x ?? null,
    PRODUCT_REFERENCE_IMAGE_MAX:20, PRODUCT_SELECTED_IMAGE_MAX:20, PRODUCT_GROUP_LISTING_IMAGE_MAX:15, ...mocks
  });
  for (const [start,end] of [
    ['normalizeProductResearchSourceUrls','normalizeProductVideoRecords'],
    ['requireProductListingSourceMember','productListingCodexHandoffPrompt'],
    ['productListingAllocationInstructions','productListingBatchActivationPrompt'],
    ['productListingRetentionPolicy','productListingCodexMediaSnapshot'],
    ['productAutomaticVariantRepresentative','productAutomaticVariantStatusLabel'],
    ['productVariantImages','cachedProductListingSourceImages'],
    ['buildCatalogValues','saveDashboardCache'],
    ['productListingConflictingRoleUrls','productListingImageRowsForRole'],
    ['syncCompletedListingImagesToProduct','normalizeProductShopeeAttributes']
  ]) {
    const pos=source.indexOf('function '+start+'(');
    const stop=source.indexOf('function '+end+'(',pos);
    assert.ok(pos>0&&stop>pos,start);
    vm.runInContext((source.slice(pos-6,pos)==='async '?'async ':'')+source.slice(pos,stop),ctx);
  }
  return ctx;
}

function group(holder=0) {
  const cases=['5000310-1','5000310-10'].map((sku,i)=>({
    productId:'p'+i, sku, imageStatus:holder===i?'pending-localization':'missing-source',
    sourceImageUrls:i===holder?[b,a]:[], completedImageUrls:[]
  }));
  return {snapshotId:'test-1',sourceMediaSku:cases[holder].sku,cases};
}

test('第一個或指定貨號可以集中收圖，保持原序且不替缺圖款指定第一張',()=>{
  const ui=controls();
  for(const index of [0,1]) {
    const snapshot=group(index);
    snapshot.sourceMediaPlan=ui.productListingSourceMediaPlan(snapshot,snapshot.cases);
    ui.requireProductListingCodexHandoffMedia(snapshot);
    assert.equal(snapshot.sourceMediaPlan.sourceProductId,'p'+index);
    assert.deepEqual([...snapshot.sourceMediaPlan.sourceImageUrls],[b,a]);
    assert.equal(snapshot.sourceMediaPlan.status,'pending-classification');
    assert.deepEqual(snapshot.cases[1-index].sourceImageUrls,[]);
    assert.equal(ui.productListingSourceMediaReady(snapshot,{}),false);
    assert.ok(ui.productListingAllocationInstructions(snapshot).includes(snapshot.sourceMediaSku));
  }
});

test('未填來源維持原驗證，前綴、重複貨號、空白來源及竄改圖序都不可交接',()=>{
  const ui=controls(), snapshot=group();
  assert.throws(()=>ui.requireProductListingCodexHandoffMedia({...snapshot,sourceMediaSku:''}),/尚未完整保存/);
  assert.throws(()=>ui.productListingSourceMediaPlan({sourceMediaSku:'5000310'},snapshot.cases),/完整貨號/);
  assert.throws(()=>ui.productListingSourceMediaPlan(snapshot,[snapshot.cases[0],snapshot.cases[0]]),/完整貨號/);
  assert.throws(()=>ui.productListingSourceMediaPlan({sourceMediaSku:'5000310-10'},snapshot.cases),/尚無/);
  snapshot.sourceMediaPlan=ui.productListingSourceMediaPlan(snapshot,snapshot.cases);
  snapshot.sourceMediaPlan.sourceImageUrls.reverse();
  assert.throws(()=>ui.requireProductListingCodexHandoffMedia(snapshot),/資料不符/);
});

test('僅同一快照已讀回每款代表圖及來源的分配才能續跑',()=>{
  const ui=controls(), snapshot=group();
  snapshot.sourceMediaPlan=ui.productListingSourceMediaPlan(snapshot,snapshot.cases);
  const items=snapshot.cases.map(({sku},i)=>({sourceImageUrl:[b,a][i],skus:[sku],representativeFor:[sku],reason:'款式已核對'}));
  const record={status:'classified',snapshotId:snapshot.snapshotId,sourceSku:snapshot.sourceMediaSku,items};
  const canResume=overrides=>ui.productListingSourceMediaReady(snapshot,{sourceMediaAllocation:{...record,...overrides}});
  assert.ok(canResume({}));
  assert.equal(canResume({status:'pending'}),false);
  assert.equal(canResume({snapshotId:'prior'}),false);
  assert.equal(canResume({items:items.slice(1)}),false);
  assert.equal(canResume({items:[...items].reverse()}),false);
  assert.equal(canResume({items:[items[0],{...items[1],representativeFor:[]}]}),false);
  assert.match(source,/const completedMediaReady=!snapshot.sourceMediaPlan&&/);
  assert.match(source,/const ready=productListingSourceMediaReady\(saved.snapshot,saved.raw\)&&/);
  assert.match(source,/savedSelectionAtHandoff:normalizeProductResearchSourceUrls\(raw.selectedReferenceImageUrls\)/);
});

test('內部主圖、可放大圖庫及細項首圖寫回讀回，網店舊圖不蓋掉內部圖，平台只選乾淨圖',async()=>{
  const central={internalSku:'5000310-1',imageUrl:a}, record={};
  const product={sku:central.internalSku,internal:{}};
  const refs={products:central,cases:record};
  const ui=controls({
    readyProductListingImageRows:x=>x.generatedListingImages,
    catalogById:()=>product, COLLECTIONS:{products:'products',listingCases:'cases'}, VERSION:'test',
    serverTimestamp:()=>0, userLabel:()=>'test',
    state:{db:{collection:key=>({doc:()=>({
      get:async()=>({exists:true,data:()=>refs[key]}),
      set:async patch=>Object.assign(refs[key],patch)
    })})}}
  });
  const listing={productId:'p0',productSku:product.sku,selectedReferenceImageUrls:[a,b],variantGroupPrimaryImageUrl:b,
    generatedListingImages:[
      {sourceImageUrl:a,url:detail,roles:['specification'],assetFlags:{}},
      {sourceImageUrl:b,url:main,roles:['cleanMain'],assetFlags:{},internalIdentificationImageUrl:label},
      {sourceImageUrl:a,url:'https://example.org/green.jpg',roles:['brandedHero'],assetFlags:{greenBrandTemplate:true}}
    ]};
  await assert.rejects(ui.syncCompletedListingImagesToProduct('p0',{...listing,productSku:'5000310-10'}),/貨號/);
  await assert.rejects(ui.syncCompletedListingImagesToProduct('p0',{...listing,variantGroupPrimaryImageUrl:a}),/乾淨代表圖/);
  assert.equal(central.imageUrl,a);
  await ui.syncCompletedListingImagesToProduct('p0',listing);
  assert.deepEqual([...central.imageUrls],[label,main,detail]);
  assert.deepEqual([...central.variantImageUrls],[label]);
  assert.deepEqual([...central.parentImageUrls],[label,main,detail]);
  assert.equal(record.sourceImageRetentionPolicy.eligibleForDeletion,false);
  const displayed=ui.buildCatalogValues({parentImageUrls:[a],variantImageUrls:[b],imageUrls:[a,b]},central);
  assert.equal(displayed.imageUrl,label);
  assert.deepEqual([...displayed.imageUrls],[label,main,detail]);
  assert.deepEqual([...ui.productVariantImages(displayed)],[main,detail]);
  assert.equal(ui.productAutomaticVariantRepresentative(displayed).url,main);
});
