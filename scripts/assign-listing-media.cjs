#!/usr/bin/env node
'use strict';

// Only inspect the exact SKU and its explicitly prepared V3 group.
// Use the operator's existing Firebase environment. Never store credentials.
const {parseArgs}=require('node:util');
const fs=require('node:fs');
const {allocationTemplate,classify,assignSourceMedia}=require('../functions/listingSourceMedia');
const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const {values:opt,positionals:[action]}=parseArgs({allowPositionals:true,options:{
  sku:{type:'string'},'source-sku':{type:'string'},snapshot:{type:'string'},plan:{type:'string'},out:{type:'string'}
}});
async function main(){
  if(!['inspect','check','apply'].includes(action) || !opt.sku || !opt['source-sku']){
    throw Error('用法見 docs/V3_MEDIA_ASSIGNMENT.md。請提供 inspect、check 或 apply，以及 --sku 和 --source-sku。');
  }
  let db, frozen;
  if(opt.snapshot){
    if(action==='apply')throw Error('離線快照只供檢查，不能寫回。');
    frozen=readJson(opt.snapshot);
  }else{
    const admin=require('../functions/node_modules/firebase-admin');
    admin.initializeApp({projectId:'youzi-c1b74'});
    db=admin.firestore();
    const found=await db.collection('opsInternalProducts').where('internalSku','==',opt.sku).limit(2).get();
    if(found.size!==1)throw Error('查無唯一中央貨號，請先核對完整編號。');
    const rootId=found.docs[0].id;
    const root=(await db.collection('opsProductListingCases').doc(rootId).get()).data();
    frozen=root?.codexHandoff?.preflightSnapshot;
    if(!frozen || frozen.productId!==rootId)throw Error('請查明原根案件，先在 V3 建立指定收圖貨號的交接。');
  }
  if(frozen.sku!==opt.sku || frozen.sourceMediaSku!==opt['source-sku'])throw Error('本次商品或集中收圖貨號與原交接不符。');
  const template=allocationTemplate(frozen);
  if(action==='inspect'){
    if(!opt.out)throw Error('請用 --out 指定本機新檔名以保存來源對照。');
    fs.writeFileSync(opt.out,JSON.stringify(template,null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify({snapshotId:template.snapshotId,skus:template.targetSkus,sourceCount:template.items.length}));
    return;
  }
  if(!opt.plan)throw Error('請指定 --plan 已逐圖核對的對照檔。');
  const plan=readJson(opt.plan);
  const {selection,allocation}=classify(frozen,plan);
  if(action==='check'){
    console.log(JSON.stringify({snapshotId:allocation.snapshotId,excluded:allocation.items.filter(x=>x.excluded).length,
      cases:selection.map(c=>({sku:c.sku,images:allocation.items.flatMap((x,i)=>x.skus.includes(c.sku)?[i+1]:[]),
        representative:allocation.items.findIndex(x=>x.representativeFor.includes(c.sku))+1}))},null,2));
    return;
  }
  const result=await assignSourceMedia(db,frozen.productId,allocation);
  console.log(JSON.stringify(result));
}
main().catch(err=>{console.error(err.message);process.exitCode=1});
