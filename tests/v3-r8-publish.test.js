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

const executionRevision = 'youzi-v3-execution-2026-12-19-r9';
const workflowVersion = 'youzi-four-channel-listing-v3';
const url = (name) => 'https://example.com/' + name;
const sku = '010-A';
const other = '010-B';
const assetFlags = {containsContactInfo:false, containsLogo:false, containsQrCode:false,
  containsText:false, greenBrandTemplate:false, momoPromotionEligible:false};
const image = (key, role = 'cleanMain') => ({sourceImageUrl:url(key), url:url(key+'-done'),
  roles:[role], assetFlags, localizationStatus:'completed', status:'ready'});
const plan = {
  imageReferenceCases: [
    {sku, productId:'one', sourceImageUrls:[url('a'),url('d')], representativeSourceImageUrl:url('a'), representativeCompletedImageUrl:url('a-done')},
    {sku:other, productId:'two', sourceImageUrls:[url('b')], representativeSourceImageUrl:url('b'), representativeCompletedImageUrl:url('b-done')}
  ],
  roleAssignments:[
    {...image('a'), productId:'one', internalIdentificationImageUrl:url('card')},
    {...image('d','specification'), productId:'one'}, {...image('b'), productId:'two'},
    {...image('hero','brandedHero'), productId:'one'}
  ]
};
const snapshot = {executionRevision, sku, productId:'one', listingTargetScope:'momo', platformImagePlan:plan,
  descriptionImageUrls:[url('a-done'),url('b-done'),url('d-done')]};

function mockDb(entries) {
  function merge(a,b) {
    for (const [key,value] of Object.entries(b)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) merge(a[key] ||= {},value);
      else a[key] = value;
    }
  }
  const tx = {
    get: ref => ref.get(), set: (ref,data) => merge(entries[ref.key] ||= {}, data),
    commit: async () => {}
  };
  return {collection: name => ({doc(id) {
    const key = name+'/'+id;
    return {key, id, get: async () => ({exists:!!entries[key], id, data:() => entries[key]})};
  }}), batch:()=>tx, runTransaction:fn=>fn(tx)};
}

test('r8 waits for full classification, preserves the authorized input and rejects a swapped representative', () => {
  const sourceImageUrls=[url('a'),url('b')];
  const frozen = {executionRevision,workflowVersion, snapshotId:'s', sku, productId:'one',
    imageStandardVersion:'youzi-v3-brand-image-standard-2026-09-04', sourceMediaSku:sku,
    sourceMediaPlan:{sourceSku:sku, sourceProductId:'one', sourceImageUrls, targetSkus:[sku,other],status:'pending-classification'},
    cases:[{sku,productId:'one',sourceImageUrls},{sku:other,productId:'two',sourceImageUrls:[]}]};
  const fingerprint = h.frozenInputSnapshotFingerprint(frozen);
  const cases = {
    one:{productSku:sku, selectedReferenceImageUrls:[url('a')], generatedListingImages:[image('a')], variantGroupPrimaryImageUrl:url('a')},
    two:{productSku:other,selectedReferenceImageUrls:[url('b')], generatedListingImages:[image('b')],variantChildImageUrl:url('b')}
  };
  assert.throws(()=>h.finalizePreparedMediaSnapshot(frozen,cases), /未分類/);
  cases.one.sourceMediaAllocation = {snapshotId:'s',sourceSku:sku,status:'classified',
    items:sourceImageUrls.map((sourceImageUrl,i)=>({sourceImageUrl, skus:[i?other:sku], representativeFor:[i?other:sku], reason:'model'}))};
  const ready = h.finalizePreparedMediaSnapshot(frozen,cases);
  assert.equal(ready.inputSnapshotFingerprint,fingerprint);
  assert.equal(h.frozenInputSnapshotFingerprint(frozen),fingerprint);
  assert.deepEqual(ready.cases.map(c=>c.representativeCompletedImageUrl),[url('a-done'),url('b-done')]);
  cases.two.variantChildImageUrl=url('a');
  assert.throws(()=>h.finalizePreparedMediaSnapshot(frozen,cases), /代表圖/);
});

test('central cards contain own detail photos, archive originals and preserve prices and unassigned siblings', async () => {
  const product = {sku, imageUrl:url('a'), imageUrls:[url('a')], price:800,
    variants:[{sku:other,price:250},{sku:'other',imageUrl:url('untouched')}]};
  const entries = {'opsInternalProducts/one':product,'opsInternalProducts/two':{sku:other}};
  await h.syncPreparedCentralImagesBeforePublish(mockDb(entries),snapshot);
  assert.deepEqual(product.imageUrls,[url('card'),url('a-done'),url('d-done')]);
  assert.deepEqual(product.archivedProductImageUrls,[url('a')]);
  assert.equal(product.price,800);
  assert.equal(product.variants[0].price,250);
  assert.equal(product.variants[0].imageUrl,url('b-done'));
  assert.equal(product.variants[1].imageUrl,url('untouched'));
  const check = entries['opsProductListingCases/one'].centralImageReferenceVerification;
  assert.equal(check.status,'verified');
  assert.equal(check.sourceImageMappings.length,2);
  entries['opsInternalProducts/two'].sku=sku;
  await assert.rejects(h.syncPreparedCentralImagesBeforePublish(mockDb(entries),snapshot),/貨號不一致/);
});

test('over-capacity descriptions must combine two complete same-SKU photos without losing the physical image', () => {
  const sources = Array.from({length:9},(_,i)=>url(i));
  const contents = {imageReferenceCases:[{sku,productId:'one',sourceImageUrls:sources}],
    roleAssignments:sources.map((_,i)=>({...image(i,'localizedDetail'),productId:'one'}))};
  assert.throws(()=>h.completeDescriptionImages(contents,url('hero'),[url('actual')]),/上下合併/);
  contents.roleAssignments[0].url = contents.roleAssignments[1].url;
  const images=h.completeDescriptionImages(contents,url('hero'),[url('actual')]);
  assert.equal(images.length,10);
  assert.equal(images.at(-1),url('actual'));
});

const state = {status:'verified',receipt:{listingId:'M2',status:'active'}};
const evidence = {listingId:'M2',url:url('listing'),skus:[sku,other],galleryVerified:true,
  fixedNoticesVerified:true,warrantyFieldVerified:true,descriptionVerified:true,variantsVerified:true,videoStatus:'not-applicable'};
test('r12 records only checked promotions per SKU and preserves previous or limited jobs', async()=>{
 const rev=require('../functions/listingPromotions');
 const current={...snapshot,executionRevision:rev.revision,listingIntent:'create-group',momoPrice:680,promotionCost:250,
   variantGroupVariants:[{sku:other,momoPrice:40,promotionCost:10}]};
 const offer={sku,price:680,kind:'multi',status:'verified',total2:1245,total3:1771,activityIds:['A','B'],
   buyerVerified:true,sellerVerified:true,sameVariantVerified:true};
 const excluded={sku:other,price:40,kind:'excluded',status:'not-applicable'};
 const ok={...evidence,promotions:[offer,excluded]};
 const check=(rows, data=current)=>h.buyerPageProblems(data,'momo',state,{...evidence,promotions:rows});
 assert.deepEqual(check(ok.promotions),[]);
 assert.deepEqual(check(undefined),['promotion-sku-mismatch']);
 for(const patch of [{total2:1244},{total3:1770},{price:40},{status:'scheduled'},{buyerVerified:false},
   {sameVariantVerified:false},{activityIds:[]},{sellerVerified:false},{sku:other},{kind:'excluded'}])
   assert.ok(check([{...offer,...patch},excluded]).length);
 for(const patch of [{listingIntent:'update-existing'},{workflowPurpose:'refresh-description-media'},
   {executionRevision:'youzi-v3-execution-2026-12-19-r11'}])assert.deepEqual(check(undefined,{...current,...patch}),[]);
 for(const listingIntent of ['add-variant','merge-existing','create-single'])assert.ok(check(undefined,{...current,listingIntent}).length);
 const stages=h.initialListingStages(current);
 stages.momo=structuredClone(state);
 const job={workflowVersion,productId:'one',preparedSnapshot:current,stages,currentStage:'finalizing'};
 const entries={'opsSyncJobs/j':job,'opsProductListingCases/one':{},'opsProductListingCases/two':{}};
 const db=mockDb(entries);
 await assert.rejects(h.recordBuyerPageEvidence(db,'j','momo',evidence,'manager'),/promotion-sku-mismatch/);
 await h.recordBuyerPageEvidence(db,'j','momo',ok,'manager');
 for(const id of ['one','two']){
   const saved=entries['opsProductListingCases/'+id].buyerPageEvidence.momo;
   assert.deepEqual(check(saved.promotions),[]);assert.equal(saved.promotions[0].total3,1771);
 }
 assert.deepEqual(check(job.stages.momo.buyerPageEvidence.promotions),[]);
});

test('buyer page evidence covers the complete SKU set and same listing and video action', () => {
  const problems = (patch, data = snapshot) => h.buyerPageProblems(data,'momo',state,{...evidence,...patch});
  assert.deepEqual(problems({}),[]);
  assert.ok(problems({fixedNoticesVerified:false}).includes('buyer-page-fixed-notices-unverified'));
  assert.ok(problems({warrantyFieldVerified:false}).includes('buyer-page-warranty-field-unverified'));
  assert.deepEqual(problems({fixedNoticesVerified:false,warrantyFieldVerified:false}, {...snapshot,executionRevision:executionRevision.replace('r9','r8')}),[]);
  assert.ok(problems({listingId:'M1'}).includes('buyer-page-listing-id-mismatch'));
  assert.ok(problems({skus:[sku,sku]}).includes('buyer-page-sku-mismatch'));
  assert.ok(problems({}, {...snapshot,videoAction:'preserve'}).includes('buyer-page-video-status-mismatch'));
  assert.deepEqual(problems({videoStatus:'preserved'}, {...snapshot,videoAction:'preserve'}),[]);
});

test('submission under review cannot close a job or accept a buyer page as an official receipt', async () => {
  const stages=h.initialListingStages(snapshot);
  stages.momo={status:'verified',receipt:{listingId:'M2',status:'under-review'}};
  const job={workflowVersion,productId:'one',preparedSnapshot:snapshot,stages,currentStage:'finalizing'};
  const entries={'opsSyncJobs/j':job,'opsProductListingCases/one':{},'opsProductListingCases/two':{}};
  const db=mockDb(entries);
  assert.equal((await h.finalizeListingJobIfReady(db,'j','manager')).status,'pending-review');
  await assert.rejects(h.recordBuyerPageEvidence(db,'j','momo',evidence,'manager'),/official-list-not-live/);
  assert.equal(job.currentStage,'finalizing');
  stages.momo=structuredClone(state);
  const result=await h.recordBuyerPageEvidence(db,'j','momo',evidence,'manager');
  assert.equal(result.status,'blocked-image-reference-verification');
  for (const id of ['one','two']) assert.equal(entries['opsProductListingCases/'+id].buyerPageEvidence.momo.jobId,'j');
  assert.equal(job.stages.momo.receipt.listingId,'M2');
  assert.equal(job.stages.momo.buyerPageEvidence.checkedBy,'manager');
});

test('media refresh retains the player and does not send price, stock or unrelated settings', () => {
  const video='<iframe src="https://www.youtube.com/embed/abc"></iframe>';
  const data={...snapshot,workflowPurpose:'refresh-description-media',videoAction:'preserve',bodyHtml:'<p>new</p>'};
  const patch=h.easyStoreExistingProductBody(data,{body_html:video+'<p>old</p>'});
  assert.deepEqual(Object.keys(patch.product),['body_html','images']);
  assert.equal(patch.product.body_html,video+data.bodyHtml);
  assert.throws(()=>h.easyStoreExistingProductBody(data,{}),/原影片/);
});

test('r11 requires live English and both languages on EasyStore, and individual white main checks for full jobs', () => {
  const full = {...snapshot, executionRevision:'youzi-v3-execution-2026-12-19-r11',listingTargetScope:'all'};
  const ok = {...evidence, englishTextVerified:true, languageSwitchVerified:true,whiteMainVerifiedSkus:[sku,other]};
  const check = (ev, data=full) => h.buyerPageProblems(data,'easyStore',state,ev);
  assert.deepEqual(check(ok),[]);
  assert.ok(check({...ok,englishTextVerified:false}).includes('buyer-page-english-text-unverified'));
  assert.ok(check({...ok,languageSwitchVerified:false}).includes('buyer-page-language-switch-unverified'));
  assert.ok(check({...ok,whiteMainVerifiedSkus:[sku,sku]}).includes('internal-white-main-unverified'));
  assert.deepEqual(check({...ok,whiteMainVerifiedSkus:undefined},{...full,listingTargetScope:'website'}),[]);
  assert.deepEqual(check(evidence,{...full,executionRevision:full.executionRevision.replace('r11','r10')}),[]);
  assert.deepEqual(h.buyerPageProblems(full,'momo',state,evidence),[]);
});
