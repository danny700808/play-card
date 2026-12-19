'use strict';

// Keep the authorized input immutable. The reviewed allocation is a separate,
// snapshot-bound record. Only the selected original URLs can become sources.
const { HttpsError } = require('firebase-functions/v2/https');
const { FieldValue } = require('firebase-admin/firestore');
const WORKFLOW = 'youzi-four-channel-listing-v3';
const MAX_SOURCES = 20;
const clean = x => typeof x === 'string' ? x.trim() : '';
const list = x => Array.isArray(x) ? x : [];
const distinct = a => [...new Set(a)];
const same = (a,b) => a.length === b.length && a.every((x,i) => x === b[i]);
function requireValid(value, message) {
  if (!value) throw new HttpsError('failed-precondition', message);
}
function validUrls(value) {
  return Array.isArray(value) && value.length <= MAX_SOURCES &&
    distinct(value).length === value.length && value.every(x => {
      try { return clean(x) === x && /^https?:$/.test(new URL(x).protocol); } catch { return false; }
    });
}
function inventory(frozen) {
  const p = frozen?.sourceMediaPlan;
  const rows = list(frozen?.cases);
  requireValid(frozen?.workflowVersion === WORKFLOW && clean(frozen.snapshotId) &&
    p && p.status === 'pending-classification', '必須是原 V3 集中收圖待分類案件。');
  const skus = rows.map(c => clean(c.sku));
  const ids = rows.map(c => clean(c.productId));
  requireValid(rows.length && !skus.includes('') && distinct(skus).length === rows.length &&
    distinct(ids).length === rows.length && ids.every(x => x && !x.includes('/')) &&
    ids.includes(frozen.productId) && rows.every(c => clean(c.sku) === c.sku &&
      clean(c.productId) === c.productId && validUrls(c.sourceImageUrls)), '商品、完整貨號或來源清單有遺漏、重複或超限。');
  requireValid(same([...skus].sort(), [...list(p.targetSkus)].sort()), '分圖對象必須與原案件的完整貨號集合相符。');
  const root = rows.find(c => c.productId === frozen.productId);
  requireValid(root.sku === frozen.sku,'根案件貨號不符。');
  if (frozen.listingIntent === 'add-variant') {
    const parentId=clean(root.preparedCase?.variantParentProductId);
    requireValid(rows.length===2 && parentId!==root.productId && ids.includes(parentId),'加入既有細項時必須核對原父商品。');
  }
  const origin = rows.find(c => c.productId === p.sourceProductId);
  requireValid(origin && origin.sku === p.sourceSku && p.sourceSku === frozen.sourceMediaSku &&
    validUrls(p.sourceImageUrls) && p.sourceImageUrls.length && same(p.sourceImageUrls,origin.sourceImageUrls),
    '集中收圖貨號或原始圖序不符。');
  // Supplemental images stored on each variant are reviewed too. A selection
  // on a different card never becomes a pool for unrelated siblings.
  const urls = distinct([...p.sourceImageUrls, ...rows.flatMap(c => c.sourceImageUrls)]);
  return { rows, skus, urls, origin };
}
function allocationTemplate(frozen) {
  const {urls,rows} = inventory(frozen);
  return { snapshotId: frozen.snapshotId, sourceSku: frozen.sourceMediaSku, targetSkus: rows.map(c => c.sku),
    items: urls.map((sourceImageUrl,i) => ({ ordinal:i+1,sourceImageUrl,
      from: rows.filter(c=>c.sourceImageUrls.includes(sourceImageUrl)).map(c=>c.sku),
      skus:[],representativeFor:[],reason:'' })) };
}
function checkUnchangedSelection(frozen,root,classified) {
  if (Array.isArray(root?.galleryExcludedKeys)) {
    requireValid(same([...root.galleryExcludedKeys].sort(),[...list(frozen.galleryExcludedKeys)].sort()),
      '圖片排除清單已變更，請先核對並建立新修訂。');
  }
  if (typeof root?.sourceMediaSku==='string') {
    requireValid(root.sourceMediaSku===(classified?'':frozen.sourceMediaSku),
      '集中收圖貨號已變更，請重新核對。');
  }
}
function classify(frozen, input) {
  const { rows, skus, urls, origin } = inventory(frozen);
  requireValid(input && input.snapshotId === frozen.snapshotId && input.sourceSku === origin.sku,
    '尚未完成集中分圖，或分圖紀錄與本次收圖貨號、快照不符。');
  requireValid(Array.isArray(input.items) && same(input.items.map(r => r?.sourceImageUrl),urls),
    '來源必須依原序逐張對照，不可遺漏、調序、重複或插入新圖。');
  const chosen = new Map(skus.map(s=>[s,[]]));
  const reps = new Map();
  const excludedKeys=new Set(list(frozen.galleryExcludedKeys));
  // A finished preview may have been deselected by its output URL.
  for (const c of rows) {
    for (const img of list(c.preparedCase?.generatedListingImages)) {
      if (img?.sourceImageUrl && excludedKeys.has(c.productId+'|'+img.url)) {
        excludedKeys.add(c.productId+'|'+img.sourceImageUrl);
      }
    }
  }
  const items = input.items.map((raw,i) => {
    const {sourceImageUrl:url,skus:targets,representativeFor:rep} = raw;
    const reason = clean(raw.reason);
    requireValid(Array.isArray(targets) && Array.isArray(rep) && same(targets,distinct(targets)) &&
      same(rep,distinct(rep)) && rep.every(x => targets.includes(x)) && targets.every(x => skus.includes(x)),
      '第 '+(i+1)+' 張的適用貨號或代表圖對象錯誤。');
    requireValid(reason && reason.length<=500, '第 '+(i+1)+' 張請記錄辨識依據或排除原因。');
    requireValid(targets.length || raw.excluded === true, '第 '+(i+1)+' 張仍待分配，排除須明確標示 excluded。');
    requireValid(!targets.length || raw.excluded !== true, '排除的圖片不可用於任何規格。');
    requireValid(!targets.length || !excludedKeys.has(origin.productId+'|'+url),'收圖時已排除的圖片不可重新選入。');
    for (const sku of targets) {
      requireValid(!excludedKeys.has(rows.find(c=>c.sku===sku).productId+'|'+url),'請保留細項已排除的圖片選擇。');
      requireValid(origin.sourceImageUrls.includes(url) || rows.find(c=>c.sku===sku).sourceImageUrls.includes(url),
        '其他細項的專用補圖不可轉給 '+sku+'。');
      chosen.get(sku).push(url);
    }
    for (const sku of rep) {
      requireValid(!reps.has(sku), sku+' 不可指定兩張代表圖。');
      reps.set(sku,url);
    }
    return { sourceImageUrl:url, skus:targets.slice(), representativeFor:rep.slice(), reason, excluded: !targets.length };
  });
  const selection = rows.map(c => {
    const sourceImageUrls = chosen.get(c.sku), representativeSourceImageUrl = reps.get(c.sku);
    requireValid(representativeSourceImageUrl && sourceImageUrls.length, c.sku+' 缺少本款來源及代表圖，須完成分圖才能上架。');
    requireValid(sourceImageUrls.length<=MAX_SOURCES,c.sku+' 的來源超過單案容量，請分批整理並保留逐圖對照。');
    const gallerySourceImageUrls = distinct(rows.flatMap(r=>list(r.gallerySourceImageUrls))).filter(u=>sourceImageUrls.includes(u));
    return {...c,sourceImageUrls,gallerySourceImageUrls,representativeSourceImageUrl,
      preparedCase:{...c.preparedCase, selectedReferenceImageUrls:sourceImageUrls, gallerySourceImageUrls}};
  });
  return { allocation:{status:'classified',snapshotId:frozen.snapshotId,sourceSku:origin.sku,items}, selection };
}
function resolveSourceMediaSnapshot(frozen,currentCasesById) {
  if (!frozen?.sourceMediaPlan && !frozen?.sourceMediaSku) return frozen;
  const get = id => currentCasesById instanceof Map ? currentCasesById.get(id) : currentCasesById?.[id];
  const a = get(frozen.productId)?.sourceMediaAllocation;
  requireValid(a?.status === 'classified','集中收圖尚未分類，請先依完整貨號分配並保存來源及代表圖。');
  checkUnchangedSelection(frozen,get(frozen.productId),true);
  const {selection} = classify(frozen, a);
  for (const c of selection) {
    const live=get(c.productId);
    const rootIsChild=frozen.listingIntent==='add-variant';
    const isParent=(c.productId===frozen.productId)!==rootIsChild;
    const hero=isParent ? live?.variantGroupPrimaryImageUrl : live?.variantChildImageUrl;
    requireValid(live && live.productSku === c.sku && same(list(live.selectedReferenceImageUrls),c.sourceImageUrls)
      && hero===c.representativeSourceImageUrl &&
      (!rootIsChild || !isParent || get(frozen.productId)?.variantParentImageUrl===hero),
      c.sku+' 的來源或代表圖已變動，請重新核對。');
  }
  return {...frozen,sourceMediaPlan:{...frozen.sourceMediaPlan,status:'classified'},cases:selection};
}
function casePatches(frozen,records,input) {
  const {allocation,selection}=classify(frozen,input);
  const root=records.get(frozen.productId);
  const mediaById = new Map(selection.map(c=>[c.productId,c]));
  const patches = new Map();
  const rootIsChild=frozen.listingIntent==='add-variant';
  const parentId=rootIsChild ? mediaById.get(frozen.productId).preparedCase.variantParentProductId : frozen.productId;
  const parentHero=mediaById.get(parentId).representativeSourceImageUrl;
  requireValid(!rootIsChild || root?.variantParentProductId===parentId,'新增規格指定的原父商品有變動。');
  const prev=root.sourceMediaAllocation;
  if (prev?.snapshotId===frozen.snapshotId && prev.status==='classified') {
    requireValid(JSON.stringify(classify(frozen,prev).allocation)===JSON.stringify(allocation),
      '本次分圖已定案。變更對象請建立新修訂，不能覆蓋已使用的紀錄。');
    resolveSourceMediaSnapshot(frozen,records);
    return patches;
  }
  checkUnchangedSelection(frozen,root,false);
  const updateRow = row => {
    const c=mediaById.get(row.productId);
    requireValid(c && (!row.sku || c.sku===row.sku), '目前細項與收圖清單不同，請重新整理。');
    return {...row, sourceImageUrls:c.sourceImageUrls, gallerySourceImageUrls:c.gallerySourceImageUrls,
      representativeSourceImageUrl:c.representativeSourceImageUrl, imageUrls:[c.representativeSourceImageUrl],completedImageUrls:[]};
  };
  for (const c of selection) {
    const record=records.get(c.productId);
    const initial=frozen.cases.find(r=>r.productId===c.productId);
    requireValid(record?.productSku===c.sku,'找不到相符的原上架案件 '+c.sku);
    const known=new Set([...initial.sourceImageUrls,...list(initial.preparedCase?.referenceImageUrls)]);
    requireValid((!Array.isArray(initial.savedSelectionAtHandoff) ||
        same(list(record.selectedReferenceImageUrls),initial.savedSelectionAtHandoff)) &&
      list(record.referenceImageUrls).every(url=>known.has(url)) &&
      (!list(record.selectedReferenceImageUrls).length ||
        same(record.selectedReferenceImageUrls,initial.sourceImageUrls.filter(u=>record.selectedReferenceImageUrls.includes(u)))) &&
      initial.sourceImageUrls.every(url=>list(record.referenceImageUrls).includes(url) ||
        list(root.variantImageProcessingQueue).some(r=>r.productId===c.productId && list(r.sourceImageUrls).includes(url))),
      c.sku+' 有交接後新增或修改的來源圖，請先納入新修訂。');
    const isRoot=c.productId===frozen.productId;
    const allRefs=distinct([...list(record.referenceImageUrls),...c.sourceImageUrls]);
    requireValid(allRefs.length<=MAX_SOURCES,c.sku+' 的來源總數已超過容量，請保留原圖、分批整理。');
    const patch={referenceImageUrls:allRefs,selectedReferenceImageUrls:c.sourceImageUrls,
      gallerySourceImageUrls:c.gallerySourceImageUrls,sourceMediaSku:'',
      sourceImageRetentionPolicy:{...record.sourceImageRetentionPolicy,retainSourceBinaries:true,
        cleanupStatus:'retained',sourceBinaryCleanupRequired:false,cleanupWorkerRequired:false,eligibleForDeletion:false},
      updatedBy:'V3 集中收圖分配',updatedAt:FieldValue.serverTimestamp()};
    if (isRoot) patch.sourceMediaAllocation=allocation;
    if (c.productId===parentId) {
      patch.variantGroupPrimaryImageUrl=parentHero;
      if (isRoot && Array.isArray(record.variantGroupItems)) patch.variantGroupItems=record.variantGroupItems.map(updateRow);
    } else {
      requireValid(!record.variantParentProductId || record.variantParentProductId===parentId,
        c.sku+' 的主商品已變更。');
      patch.variantChildImageUrl=c.representativeSourceImageUrl;
      patch.variantParentImageUrl=parentHero;
    }
    if (isRoot && Array.isArray(record.variantImageProcessingQueue)) {
      patch.variantImageProcessingQueue=record.variantImageProcessingQueue.map(updateRow);
    }
    patches.set(c.productId,patch);
  }
  return patches;
}
async function assignSourceMedia(db,rootId,input) {
  const col=db.collection('opsProductListingCases');
  const result=await db.runTransaction(async tx=>{
    const root=await tx.get(col.doc(rootId));
    const frozen=root.data()?.codexHandoff?.preflightSnapshot;
    requireValid(root.exists && frozen?.productId===rootId,'找不到本次根案件。');
    const {rows}=inventory(frozen);
    const records=new Map([[rootId,root.data()]]);
    for (const c of rows) {
      if (c.productId!==rootId) records.set(c.productId,(await tx.get(col.doc(c.productId))).data());
      const product=(await tx.get(db.collection('opsInternalProducts').doc(c.productId))).data();
      requireValid(product && clean(product.internalSku||product.sku)===c.sku,'中央商品編號與分圖清單不符。');
    }
    const patches=casePatches(frozen,records,input);
    for (const [id,patch] of patches) tx.update(col.doc(id),patch);
    return {snapshotId:frozen.snapshotId,ids:rows.map(c=>c.productId),updated:patches.size};
  });
  const live=new Map(await Promise.all(result.ids.map(async id=>[id,(await col.doc(id).get()).data()])));
  const frozen=live.get(rootId)?.codexHandoff?.preflightSnapshot;
  requireValid(frozen?.snapshotId===result.snapshotId,'保存期間案件已更新，請重新核對。');
  const checked=resolveSourceMediaSnapshot(frozen,live);
  return {snapshotId:result.snapshotId,status:'classified',updated:result.updated,
    cases:checked.cases.map(c=>({sku:c.sku,sourceCount:c.sourceImageUrls.length}))};
}
module.exports={allocationTemplate,classify,resolveSourceMediaSnapshot,casePatches,assignSourceMedia};
