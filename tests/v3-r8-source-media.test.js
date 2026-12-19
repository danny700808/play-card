'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {classify,allocationTemplate,resolveSourceMediaSnapshot,casePatches,assignSourceMedia}=require('../functions/listingSourceMedia');
const {cleanupReadinessBlocker}=require('../functions/productListingSourceCleanup');
const policy=require('../functions/listingExecutionPolicy');

function fixture(source='artist'){
  const a='5000310',b='5000310-1';
  const urls=Array.from({length:9},(_,i)=>'https://example.org/source/'+(i+1)+'.jpg');
  const cases=['artist','producer'].map((productId,i)=>({
    productId,sku:i?b:a,sourceImageUrls:source===productId?urls:[],
    gallerySourceImageUrls:source===productId?urls:[],preparedCase:{stockSnapshot:i?3:0}
  }));
  const sourceSku=cases.find(c=>c.productId===source).sku;
  const frozen={productId:'artist',sku:a,snapshotId:'batch-01',workflowVersion:'youzi-four-channel-listing-v3',
    executionRevision:policy.version,listingIntent:'merge-existing',sourceMediaSku:sourceSku,
    sourceMediaPlan:{status:'pending-classification',sourceSku,sourceProductId:source,sourceImageUrls:urls,targetSkus:[a,b]},cases};
  const plan=allocationTemplate(frozen);
  for(const item of plan.items){
    const n=item.ordinal;
    item.skus=[1,2,7].includes(n)?[a]:[3,8].includes(n)?[b]:[a,b];
    item.representativeFor=n===1?[a]:n===3?[b]:[];
    item.reason='已比對原圖面板及接口 '+n;
  }
  const records=new Map(cases.map(c=>[c.productId,{productSku:c.sku,referenceImageUrls:[...c.sourceImageUrls],
    selectedReferenceImageUrls:[...c.sourceImageUrls],storePrice:4150,currentStock:0,productVideos:['old-video']}]));
  Object.assign(records.get('artist'),{codexHandoff:{preflightSnapshot:frozen,autoPublishAuthorization:{granted:false}},
    variantGroupItems:[{productId:'producer',sku:b,attributeValue:'Producer 2.2'}]});
  return {a,b,frozen,urls,plan,records};
}
function apply(frozen,records,plan){
  for (const [id,patch] of casePatches(frozen,records,plan)) Object.assign(records.get(id),patch);
  return resolveSourceMediaSnapshot(frozen,records);
}
test('Onyx 原序九圖，兩款獨立代表與共用圖，保留原件及授權',()=>{
  const {frozen,records,plan,urls}=fixture();
  const original=JSON.stringify(frozen);
  const view=apply(frozen,records,plan);
  assert.equal(view.sourceMediaPlan.status,'classified');
  assert.equal(JSON.stringify(frozen),original);
  assert.deepEqual(view.cases.map(c=>c.sourceImageUrls.map(u=>urls.indexOf(u)+1)),[[1,2,4,5,6,7,9],[3,4,5,6,8,9]]);
  assert.deepEqual(view.cases.map(c=>c.representativeSourceImageUrl),[urls[0],urls[2]]);
  const root=records.get('artist');
  assert.deepEqual(root.referenceImageUrls,urls);
  assert.deepEqual(root.variantGroupItems[0].imageUrls,[urls[2]]);
  assert.equal(root.codexHandoff.autoPublishAuthorization.granted,false);
  assert.equal(root.currentStock,0);
  assert.deepEqual(root.productVideos,['old-video']);
  assert.equal(casePatches(frozen,records,plan).size,0);
  assert.equal(cleanupReadinessBlocker('artist',root,'id',{}).code,'retain-originals');
});
test('指定第二個貨號收圖及加入原商品細項，父商品不會反向綁錯',()=>{
  const {frozen,records,plan,urls}=fixture('producer');
  frozen.listingIntent='add-variant';
  frozen.cases[0].preparedCase.variantParentProductId='producer';
  records.get('artist').variantParentProductId='producer';
  const view=apply(frozen,records,plan);
  assert.equal(view.cases.length,2);
  assert.equal(records.get('artist').variantParentImageUrl,urls[2]);
  assert.equal(records.get('artist').variantChildImageUrl,urls[0]);
  assert.equal(records.get('producer').variantGroupPrimaryImageUrl,urls[2]);
});
test('未分類、缺圖、來源置換、錯 SKU 和代表圖不唯一皆阻擋',()=>{
  const {frozen,records,plan,urls}=fixture();
  assert.throws(()=>resolveSourceMediaSnapshot(frozen,records),/尚未分類/);
  for (const mutate of [
    p=>p.items.pop(),p=>p.items.reverse(),p=>p.items[0].sourceImageUrl='https://example.org/other.jpg',
    p=>p.items[0].skus.push('5000310-2'),p=>p.items[0].representativeFor=[],
    p=>p.items[1].representativeFor=['5000310'],p=>p.items[1].skus=[],p=>p.snapshotId='old',
    p=>p.items[1].reason='',p=>p.items[1].excluded=true,p=>p.items[1].representativeFor=['5000310-1']
  ]){const p=structuredClone(plan);mutate(p);assert.throws(()=>classify(frozen,p));}
  frozen.galleryExcludedKeys=['artist|'+urls[1]];
  assert.throws(()=>classify(frozen,plan),/已排除/);
  Object.assign(plan.items[1],{skus:[],excluded:true,reason:'已確認混入別款'});
  const resolved=apply(frozen,records,plan);
  assert.ok(!resolved.cases.some(c=>c.sourceImageUrls.includes(urls[1])));
  assert.ok(records.get('artist').referenceImageUrls.includes(urls[1]));
  records.get('producer').variantChildImageUrl=urls[0];
  assert.throws(()=>resolveSourceMediaSnapshot(frozen,records),/變動/);
});
test('未指定收圖的舊版 V3 保留原快照，其他細項的補圖不得混用',()=>{
  const normal={cases:[]};
  assert.equal(resolveSourceMediaSnapshot(normal,{}),normal);
  const {frozen,plan}=fixture();
  const extra='https://example.org/only-producer.jpg';
  frozen.cases[1].sourceImageUrls=[extra];
  plan.items.push({sourceImageUrl:extra,skus:['5000310'],representativeFor:[],reason:'錯用補圖'});
  assert.throws(()=>classify(frozen,plan),/專用補圖/);
});
test('中央 SKU 改變時整筆中止，正常交易會重讀各款，重跑不重寫',async()=>{
  const {records,plan}=fixture();
  const products=new Map([...records].map(([id,c])=>[id,{internalSku:c.productSku}]));
  let writes=0;
  const db={collection:name=>({doc:id=>({name,id,get:async()=>({exists:true,data:()=>(
    name==='opsInternalProducts'?products:records).get(id)})})}),
    runTransaction:fn=>fn({get:ref=>ref.get(),update:(ref,patch)=>{writes++;Object.assign(records.get(ref.id),patch);}})};
  products.get('producer').internalSku='wrong';
  await assert.rejects(assignSourceMedia(db,'artist',plan),/中央商品編號/);
  assert.equal(writes,0);
  products.get('producer').internalSku='5000310-1';
  const result=await assignSourceMedia(db,'artist',plan);
  assert.deepEqual(result.cases.map(c=>c.sourceCount),[7,6]);
  assert.equal((await assignSourceMedia(db,'artist',plan)).updated,0);
  assert.equal(writes,2);
});
test('交接後改勾選、改收圖貨號或排除成品，不能悄悄套用舊清單',()=>{
  const {frozen,records,plan,urls}=fixture();
  const root=records.get('artist');
  frozen.cases[0].savedSelectionAtHandoff=urls.slice();
  root.selectedReferenceImageUrls.pop();
  assert.throws(()=>casePatches(frozen,records,plan),/修改的來源圖/);
  root.selectedReferenceImageUrls=urls.slice();
  root.sourceMediaSku='5000310-1';
  assert.throws(()=>casePatches(frozen,records,plan),/收圖貨號已變更/);
  root.sourceMediaSku='5000310';
  const finished='https://example.org/finished.png';
  frozen.cases[0].preparedCase.generatedListingImages=[{url:finished,sourceImageUrl:urls[1]}];
  frozen.galleryExcludedKeys=['artist|'+finished];
  assert.throws(()=>casePatches(frozen,records,plan),/已排除/);
  Object.assign(plan.items[1],{skus:[],excluded:true,reason:'已排除該成品'});
  root.galleryExcludedKeys=frozen.galleryExcludedKeys.slice();
  records.get('producer').variantImageProcessingQueue=[{productId:'else'}];
  apply(frozen,records,plan);
  assert.deepEqual(records.get('producer').variantImageProcessingQueue,[{productId:'else'}]);
  root.galleryExcludedKeys=[];
  assert.throws(()=>resolveSourceMediaSnapshot(frozen,records),/排除清單已變更/);
});
test('r8 policy 明訂白底、圖片完整及原頁續跑',()=>{
  const s=policy.instructions.join('\n');
  assert.equal(policy.version,'youzi-v3-execution-2026-12-19-r11');
  for(const term of ['同款兩張完整圖上下合併','乾淨白底','買家頁','同 SKU 另外三張','細項圖片','集中收圖','58.9秒','13%']) {
    assert.ok(s.includes(term)||term==='13%'&&s.includes('0.13'),term);
  }
  assert.doesNotMatch(s,/商品主圖以既定綠底品牌圖為首|舊品下架、新品接替|每件只展示一張/);
});
