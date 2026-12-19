'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const test=require('node:test');
const source=fs.readFileSync(require.resolve('../operations-phase1.js'),'utf8');
function section(start,end){
  const a=source.indexOf('  function '+start+'('),b=source.indexOf('  function '+end+'(');
  assert.ok(a>=0&&b>a);
  return source.slice(a,b);
}
const ui=section('shopeeComparisonItem','downloadProductTemplate');
function product(){
  return {sku:'TEST',docId:'p',name:'demo',internal:{shopeeStockKnown:true},easyStorePrice:300,availableStock:0,
    platformMediaAudit:{easyStore:{price:{actualPrice:300,status:'verified',checkedAt:'2026-12-17T02:55:30Z'}}},
    platformListingStatus:{easyStore:{listingId:'123',variantId:'456'},shopee:{listingId:'123',variantId:'456',url:'https://admin.easystore.co/products/123'}},
    platformMappings:{shopee:{itemId:'999',modelIds:['666']}}};
}
function setup(){
  const ctx={
    clean:x=>String(x??'').trim(),state:{catalog:[product()],db:{collection:()=>({doc:x=>x})}},
    COLLECTIONS:{products:'products'},normalizeInternal:data=>({...data,...data.internal}),buildCatalogValues:(_,row)=>row,
    getOperationDocument:async id=>({exists:id==='p',data:()=>ctx.server}),
    loadOperationDatasets:(rows,read)=>Promise.all(rows.map(read)),server:product()
  };
  vm.runInNewContext(section('productPlatformAuditEvidence','productPlatformIndicator')+
    section('priceTime','productPlatformCardPrice')+ui,ctx);
  return ctx;
}
test('Only readbacks and successful newer EasyStore receipts can suggest a price',()=>{
  const app=setup(),item=p=>app.shopeeComparisonItem(p,'easyStore');
  assert.equal(item(product()).price,300);
  assert.equal(item({...product(),platformMediaAudit:{}}).price,null);
  assert.equal(item({...product(),easyStorePrice:400}).price,null);
  for(const status of ['running','error','pending','manual-required','failed']){
    assert.equal(item({...product(),platformPriceSync:{EasyStore:{status}}}).price,null);
  }
  for(const bad of [{source:'guess'},{status:'estimated'},{checkedAt:null},{listingId:'1000'}]){
    const p=product();
    Object.assign(p.platformMediaAudit.easyStore.price,bad);
    assert.equal(item(p).price,null);
  }
  const p=product();
  p.easyStorePrice=400;
  p.platformPriceSync={EasyStore:{status:'success',lastSucceededAt:'2026-12-17T03:00:00Z',lastSyncedPrice:400}};
  assert.equal(item(p).price,400);
});
test('Stock zero is valid, missing counts, duplicates, sets and ambiguous IDs are ineligible',()=>{
  const {shopeeComparisonItem:item,shopeeComparisonCatalog:catalog,state}=setup();
  const p=product();
  assert.equal(item(p).stock,0);
  assert.equal(item({...p,internal:{}}).stock,null);
  assert.equal(item({...p,availableStock:-1}).stock,null);
  for(const bad of [{onlinePackSku:'PACK'},{onlinePackUnits:2},{productArchived:true},{enabled:false}]){
    assert.equal(item({...p,internal:bad}),null);
  }
  assert.equal(item(p).shopeeId,'999');
  assert.equal(item(p).modelId,'666');
  assert.equal(item({...p,platformMappings:{}}).shopeeId,'');
  assert.equal(item({...p,platformMappings:{}}).modelId,'');
  assert.equal(item({...p,platformMappings:{shopee:{modelIds:['1','2']}}}),null);
  state.catalog.push(p);
  assert.equal(catalog().length,0);
});
test('Before saving, re-read selected products and refuse stale values, IDs or missing records',async()=>{
  const ctx=setup(),rows=[{sku:'TEST',shopeeId:'999',modelId:'666',stockChanged:true,priceChanged:true,newStock:0,newPrice:300}];
  const before=new Map(ctx.shopeeComparisonCatalog('easyStore').map(v=>[v.sku,v]));
  const check=(stock=true,price=true)=>ctx.validateShopeeExport(rows,[{sku:'TEST',price,stock}],before,'easyStore');
  await check();
  ctx.server.availableStock=1;
  await assert.rejects(check(),/已改變/);
  await check(false);
  ctx.server=product();
  ctx.server.platformPriceSync={EasyStore:{status:'pending'}};
  await assert.rejects(check(),/已改變/);
  await check(true,false);
  ctx.server=product();
  ctx.server.platformMappings.shopee.itemId='888';
  await assert.rejects(check(),/已改變/);
  ctx.getOperationDocument=async()=>({exists:false});
  await assert.rejects(check(),/已改變/);
});
test('Both entry points load comparison before products, with per-field opt-in and download only',()=>{
  for(const path of ['portal.html','operations-hub.html']){
    const html=fs.readFileSync(require.resolve('../'+path),'utf8');
    assert.ok(html.includes('operations-shopee-compare.js'));
    assert.ok(html.indexOf('operations-shopee-compare.js')<html.indexOf('operations-phase1.js'));
  }
  assert.match(source,/data-action="product-shopee-compare"/);
  assert.match(ui,/field\(row,'price'\)\+field\(row,'stock'\)/);
  assert.match(ui,/!review\|\|!verified.checked\|\|!checked.size/);
  assert.match(ui,/await validateShopeeExport[\s\S]*await api.generate[\s\S]*downloadBlob/);
  assert.doesNotMatch(ui,/全選|fetch\(|\.update\(|\.add\(|XMLHttpRequest|uploadBytes/);
});

test('Shopee defaults to its own verified or explicitly edited price, with no website fallback',()=>{
  const {shopeeComparisonItem:item}=setup(),p=product();
  assert.equal(item(p).price,null);
  p.shopeePrice=320;
  p.platformMediaAudit.shopee={price:{status:'verified',actualPrice:320,checkedAt:'2026-12-11'}};
  assert.equal(item(p).price,320);
  assert.equal(item(p,'easyStore').price,300);
  p.shopeePrice=345;
  assert.equal(item(p).price,null);
  p.platformPriceSync={Shopee:{status:'seller-upload',targetPrice:345,requestedAt:'2026-12-19',orderSyncSku:'TEST'}};
  assert.equal(item(p).price,345);
  assert.equal(item({...p,sku:'OTHER'}).price,null);
});
