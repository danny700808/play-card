'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../operations-phase1.js'),'utf8');
const model=require('../functions/inventoryAverageCost');
function extract(name){const start=source.search(new RegExp('^  (?:async )?function '+name+'\\(','m'));assert(start>=0,name);const rest=source.slice(start),end=rest.slice(1).search(/\n  (?:async )?function /);return end<0?rest:rest.slice(0,end+1);}
const clean=x=>x==null?'':String(x).trim(),num=x=>x==null||x===''?null:Number(x);
function fixture(options={}){
  let seq=0,commits=0,choices=0;
  const raw={internalSku:'2000110',internalName:'測試吉他弦',averageCost:470,latestPurchaseCost:450,currentStock:options.before??0,updatedAt:new Date('2026-10-27T01:00:00Z'),storePrice:720,easyStorePrice:720,momoPrice:720,coupangPrice:720,...options.raw};
  const rows=new Map();if(!options.newProduct)rows.set('products/p1',{...raw});
  const fields=Object.fromEntries(Object.entries({internalSku:raw.internalSku,internalName:raw.internalName,currentStock:options.after??4,averageCost:options.average??470,latestPurchaseCost:450,storePrice:720,easyStorePrice:720,momoPrice:720,coupangPrice:720,...options.fields}).map(([name,value])=>[name,{name,value,defaultValue:value}]));
  const submit={disabled:true},form={dataset:{id:options.newProduct?'':'p1'},fields,elements:Object.values(fields)};
  const state={internalProducts:options.newProduct?[]:[{...raw,docId:'p1'}],purchases:[],inventory:[],suppliers:[{id:'s1',name:'供應商甲'}]};
  const snapshot=ref=>({exists:rows.has(ref.path),data:()=>rows.get(ref.path)});
  const db={collection:collection=>({doc(id){const ref={id:id||'id'+(++seq)};ref.path=collection+'/'+ref.id;ref.get=async()=>{if(options.readFailure)throw Error('read failed');return snapshot(ref);};return ref;}}),async runTransaction(fn){
    if(options.concurrent)rows.set('products/p1',{...raw,currentStock:raw.currentStock+1});
    if(options.concurrentMetadata)rows.set('products/p1',{...raw,updatedAt:new Date('2026-10-28T01:00:00Z')});
    if(options.serverChanges)rows.set('products/p1',{...rows.get('products/p1'),...options.serverChanges});
    let pending=[];const tx={get:async ref=>snapshot(ref),set:(ref,data,opts)=>pending.push({ref,data,merge:opts?.merge}),update:(ref,data)=>pending.push({ref,data,merge:true})};
    if(options.retry){await fn(tx);pending=[];}
    await fn(tx);if(options.failCommit)throw Error('commit failed');
    for(const op of pending)rows.set(op.ref.path,{...(op.merge?rows.get(op.ref.path):{}),...op.data});commits++;
  }};state.db=db;
  const context={state,Date,Number,Map,Set,Array,Math,Error,console,FormData:class{constructor(form){this.form=form;}get(key){return this.form.fields[key]?.value??'';}},COLLECTIONS:{products:'products',purchases:'purchases',inventory:'inventory',platformInventoryQueue:'queue',platformSyncRequests:'priceQueue'},VERSION:'test',global:{YouziInventoryAverageCost:model,confirm:()=>true},clean,normalizeCode:clean,numberOrNull:num,firstValue:(obj,keys)=>{for(const key of keys)if(obj[key]!=null&&obj[key]!=='')return obj[key];return null;},firstNumber:(obj,keys)=>({value:Number(obj[keys.find(k=>obj[k]!=null)]||0)}),uid:prefix=>prefix+'-'+(++seq),userLabel:()=> 'tester',serverTimestamp:()=>new Date('2026-10-28T05:00:00Z'),dateFrom:x=>x?new Date(x):null,formatNumber:String,money:x=>'NT$ '+Number(x).toLocaleString('en-US'),query:(selector,form)=>selector==='[type="submit"]'?submit:form.fields[selector.match(/name="([^"]+)"/)[1]],queryAll:()=>[],catalogById:id=>{const p=state.internalProducts.find(p=>p.docId===id);return p?{...p,internal:p}:null;},normalizeInternal:(raw,id)=>({...raw,docId:id}),mergeCatalog(){},replaceLiveSearchHtml(){},productSearchResultsHtml:()=>'',writeAudit:async()=>{},toast(){},clearProductEditorState(){},loadProductsOnly:async()=>{},setTimeout(){},location:{},dateText:x=>new Date(x).toISOString().slice(0,10),sum:(arr,fn)=>arr.reduce((a,x)=>a+fn(x),0),queueInventorySyncInTransaction(){},resetPurchaseEntry(){},loadAll:async()=>{}};
  Object.assign(context,{byId:()=>null,saveFastStateCache(){}});
  for(const name of ['supplierById','normalizeCostLayers','statsFromLayers','normalizePurchase','normalizeInventory','productStockPurchase','adjustFifoLayers','rebaseCostLayersToAverage','addFifoLayer','revisePurchaseLayers','productSaveValues','productSaveNotice','refreshProductSaveForm','refreshSavedProduct','reconcileProductSave','saveProduct','saveProductChanges','savePurchase'])vm.runInNewContext(extract(name),context);
  context.chooseProductStockSave=async details=>{choices++;if(options.waitChoice)await options.waitChoice;if(options.cancel)return null;return {mode:options.mode||'purchase',supplierId:'',supplier:'',receivedAt:'',paymentStatus:'unknown',...options.choice};};
  return {context,state,rows,form,submit,raw,save:()=>context.saveProduct(form,{keepOpen:true}),list:collection=>[...rows].filter(([key])=>key.startsWith(collection+'/')).map(([,value])=>value),get commits(){return commits;},get choices(){return choices;}};
}
test('0 to 4 uses the entered purchase price and replaces the empty-stock average; metadata can be blank',async()=>{
  const f=fixture();await f.save();const p=f.list('purchases')[0],m=f.list('inventory')[0];
  assert.equal(f.list('products')[0].currentStock,4);assert.equal(f.list('products')[0].averageCost,450);
  assert.equal(p.items[0].qty,4);assert.equal(p.items[0].unitCost,450);assert.equal(p.totalCost,1800);
  assert.equal(p.supplier,'');assert.equal(p.receivedAt,null);assert.equal(p.paymentStatus,'unknown');assert.equal(p.paymentDate,'');
  assert.equal(m.type,'purchase');assert.equal(m.qtyChange,4);assert.equal(m.referenceId,p.purchaseNo);assert.equal(m.beforeStock,0);assert.equal(m.afterStock,4);
  assert.equal(f.list('inventory').length,1);assert.equal(f.list('queue')[0].targetStock,4);assert.equal(f.commits,1);assert.equal(f.submit.disabled,false);
  const visible=f.state.purchases[0];assert.equal(visible.receivedAtProvided,false);assert.equal(visible.receivedAt.getTime(),visible.createdAt.getTime());assert.equal(f.context.normalizePurchase(p).receivedAt.getTime(),p.createdAt.getTime());assert.equal(visible.paymentStatus,'unknown');
});
test('3 to 7 weights only the four added units against the saved average, ignoring simultaneous manual average edits',async()=>{
  const f=fixture({before:3,after:7,average:500,fields:{latestPurchaseCost:490}});await f.save();assert.equal(f.list('purchases')[0].totalCost,1960);assert.equal(f.list('purchases')[0].items[0].qty,4);assert.equal(f.list('products')[0].currentStock,7);assert.equal(f.list('products')[0].inventoryValue,3367);assert.equal(f.list('inventory').length,1);assert.equal(f.list('inventory')[0].beforeAverageCost,470);assert.equal(f.list('inventory')[0].afterAverageCost,481);
});
test('plain correction creates no receipt and does not replace purchase cost',async()=>{
  const f=fixture({mode:'adjustment'});await f.save();assert.equal(f.list('purchases').length,0);assert.equal(f.list('inventory')[0].type,'adjustment');assert.equal(f.list('products')[0].latestPurchaseCost,450);
});

test('4 at 475 plus 5 at 490 saves 483, preserves receipt price and uses 483 for the next sale',async()=>{
  const f=fixture({before:4,after:9,raw:{averageCost:475},average:475,fields:{latestPurchaseCost:490}});
  f.rows.set('sales/history',{costTotal:475});await f.save();
  const p=f.list('products')[0],receipt=f.list('purchases')[0];
  assert.equal(p.averageCost,483);assert.equal(p.latestPurchaseCost,490);assert.equal(p.inventoryValue,4347);
  assert.equal(receipt.totalCost,2450);assert.equal(receipt.items[0].unitCost,490);assert.equal(receipt.items[0].beforeAverageCost,475);
  assert.equal(f.form.fields.averageCost.value,483);assert.equal(model.consume(p,2).costTotal,966);assert.equal(f.rows.get('sales/history').costTotal,475);
});

test('initial receipts need no old average; plain stock edits retain their existing average',async()=>{
  const f=fixture({newProduct:true,fields:{averageCost:'',latestPurchaseCost:490.5}});await f.save();assert.equal(f.list('products')[0].averageCost,491);assert.equal(f.list('purchases')[0].items[0].unitCost,490.5);
  const g=fixture({before:4,after:9,mode:'adjustment',raw:{averageCost:475},average:475,fields:{latestPurchaseCost:490}});await g.save();assert.equal(g.list('products')[0].averageCost,475);assert.equal(g.list('purchases').length,0);
});

function receiptForm(f,{id='',qty=5,unitCost=490,extraCost=0}={}){
  const form={dataset:{id},fields:Object.fromEntries(Object.entries({receivedAt:'',supplier:'',supplierId:'',paymentStatus:'unknown',extraCost}).map(([name,value])=>[name,{value}]))};
  const row={fields:Object.fromEntries(Object.entries({productId:'p1',qty,unitCost}).map(([name,value])=>[name,{value}]))};
  f.context.queryAll=selector=>selector==='.purchase-row'?[row]:[];return form;
}

test('normal inventory receipts use the same weighted integer cost and retain actual price and optional metadata',async()=>{
  for(const extraCost of [0,50]){
    const f=fixture({before:4,raw:{averageCost:475}});await f.context.savePurchase(receiptForm(f,{extraCost}));
    const p=f.list('products')[0],receipt=f.list('purchases')[0];
    assert.equal(p.currentStock,9);assert.equal(p.averageCost,extraCost?489:483);assert.equal(p.latestPurchaseCost,490);
    assert.equal(receipt.items[0].unitCost,490);assert.equal(receipt.items[0].effectiveUnitCost,extraCost?500:490);assert.equal(receipt.totalCost,2450+extraCost);
    assert.equal(receipt.receivedAt,null);assert.equal(receipt.paymentStatus,'unknown');assert.equal(receipt.supplier,'');
  }
});

test('editing receipt metadata preserves average; quantity or price corrections recompute from the original baseline without rounding drift',async()=>{
  const f=fixture({before:4,after:9,raw:{averageCost:475},average:475,fields:{latestPurchaseCost:490}});await f.save();const id=f.state.purchases[0].id;
  await f.context.savePurchase(receiptForm(f,{id}));assert.equal(f.list('products')[0].averageCost,483);assert.equal(f.list('inventory').length,1);
  await f.context.savePurchase(receiptForm(f,{id,qty:4}));assert.equal(f.list('products')[0].averageCost,483);assert.equal(f.list('products')[0].currentStock,8);
  await f.context.savePurchase(receiptForm(f,{id,qty:5,unitCost:500}));assert.equal(f.list('products')[0].averageCost,489);assert.equal(f.list('products')[0].currentStock,9);
  await f.context.savePurchase(receiptForm(f,{id,qty:5,unitCost:490}));assert.equal(f.list('products')[0].averageCost,483);assert.equal(f.list('purchases').length,1);
});
test('new products can record initial stock as a receipt instead of a second opening movement',async()=>{
  const f=fixture({newProduct:true});await f.save();assert.equal(f.list('products')[0].openingStock,0);assert.equal(f.list('products')[0].currentStock,4);assert.equal(f.list('purchases').length,1);assert.equal(f.list('inventory').length,1);assert.equal(f.list('inventory')[0].type,'purchase');
});
function desktop(f){
  const {state,context,form}=f,baseQuery=context.query;
  const ui={meta:{},cost:{textContent:'鎖定中'},hiddenCost:{},listing:{dataset:{inline:'1',id:form.dataset.id,dirty:'1'},fields:{currentStock:{value:f.raw.currentStock}}}};
  state.view='products';
  Object.assign(context,{
    byId:id=>({productForm:form,productListingCaseForm:ui.listing})[id],
    lower:v=>clean(v).toLowerCase(),
    query(selector,root){
      if(selector==='.ops-inline-product-meta'&&root===form)return ui.meta;
      if(selector==='.ops-product-title-stat b')return ui.cost;
      if(selector==='.ops-private-value'&&root===ui.cost)return ui.hiddenCost;
      return baseQuery(selector,root);
    },
    mergeCatalog(){state.catalog=state.internalProducts.map(product=>({...product}));},
    saveFastStateCache(){ui.cached=state.catalog[0].currentStock;},
    productSearchResultsHtml:()=>String(state.catalog[0].currentStock),
    replaceLiveSearchHtml(id,html){assert.equal(id,'productSearchResults');ui.list=html;},
    openProductEdit(id){ui.opened={id,stock:context.catalogById(id).currentStock};},
    loadProductsOnly(){throw Error('unexpected full catalog reload');}
  });
  vm.runInNewContext(extract('productEditorHasUnsavedChanges'),context);
  return ui;
}
test('the new product opens with its committed quantity even if the optional read fails',async()=>{
  for(const mode of ['purchase','adjustment']){
    const f=fixture({newProduct:true,mode,readFailure:true}),ui=desktop(f);
    const id=await f.context.saveProduct(f.form);
    assert.deepEqual(ui.opened,{id,stock:4});assert.equal(ui.cached,4);assert.equal(f.list('queue')[0].targetStock,4);
    assert.equal(f.list('inventory').length,1);assert.equal(f.list('purchases').length,mode==='purchase'?1:0);
  }
});
test('desktop editor, inline listing, filtered list and cache reflect the same stock including zero',async()=>{
  const f=fixture(),ui=desktop(f);await f.save();
  assert.equal(ui.meta.textContent,'SKU 2000110 ・ 庫存 4');assert.equal(ui.hiddenCost.textContent,'NT$ 1,800');assert.equal(ui.cost.textContent,'鎖定中');
  f.form.fields.currentStock.value=0;await f.save();
  assert.equal(ui.meta.textContent,'SKU 2000110 ・ 庫存 0');assert.equal(ui.hiddenCost.textContent,'NT$ 0');
  assert.equal(ui.listing.fields.currentStock.value,0);assert.equal(ui.listing.dataset.dirty,'1');assert.equal(ui.list,'0');assert.equal(ui.cached,0);
  assert.equal(f.form.fields.currentStock.defaultValue,0);assert.equal(f.list('queue')[0].targetStock,0);assert.equal(f.list('inventory').length,2);
});
test('cancelled and failed saves do not display uncommitted quantities, conflicts display the latest stock',async()=>{
  for(const opts of [{cancel:true},{failCommit:true}]){const f=fixture(opts),ui=desktop(f);await assert.rejects(f.save());assert.equal(ui.cached,undefined);assert.equal(ui.list,undefined);}
  const f=fixture({concurrent:true}),ui=desktop(f);await assert.rejects(f.save(),/本次尚未儲存/);
  assert.equal(ui.meta.textContent,'SKU 2000110 ・ 庫存 1');assert.equal(ui.cached,1);assert.equal(ui.list,'1');assert.equal(f.list('inventory').length,0);
});
test('a newer movement on server read updates clean forms but does not rebase a newly typed quantity',async()=>{
  for(const draft of [false,true]){
    const f=fixture(),ui=desktop(f),collection=f.state.db.collection;
    f.state.db.collection=name=>({doc(id){
      const ref=collection(name).doc(id);
      if(name==='products')ref.get=async()=>{
        if(draft)f.form.fields.currentStock.value=12;
        return {exists:true,data:()=>({...f.rows.get(ref.path),currentStock:3,inventoryValue:1350})};
      };
      return ref;
    }});
    await f.save();
    assert.equal(ui.list,'3');assert.equal(ui.cached,3);assert.equal(ui.meta.textContent,'SKU 2000110 ・ 庫存 3');
    assert.equal(f.form.fields.currentStock.value,draft?12:3);
    assert.equal(JSON.parse(f.form.dataset.saveBaseline).currentStock,draft?4:3);
  }
});
test('a catalog read already in progress cannot erase a newly created product or roll back saved stock',async()=>{
  for(const newProduct of [false,true]){
    const f=fixture({newProduct}),ui=desktop(f);
    let resolveRows,loadError;
    const waitRows=new Promise(resolve=>resolveRows=resolve);
    Object.assign(f.context,{
      clearAlert(){},loadOnlineProducts:async()=>{},getCollection:()=>waitRows,setText(){},dateTimeText:String,
      render(){},loadProductListingQueue:async()=>{},errorMessage:String,showAlert:msg=>{loadError=msg;},
      syncTimestampMillis:value=>new Date(value||0).getTime()
    });
    for(const name of ['productsAfterRead','loadProductsOnly'])vm.runInNewContext(extract(name),f.context);
    const reading=f.context.loadProductsOnly(true);
    await f.save();
    resolveRows(newProduct?[]:[{__id:'p1',...f.raw}]);
    await reading;
    assert.equal(loadError,undefined);assert.equal(f.state.internalProducts.length,1);
    assert.equal(f.state.catalog[0].currentStock,4);assert.equal(ui.cached,4);
    const saved=f.state.internalProducts[0];
    const fresher={...saved,currentStock:9,updatedAt:new Date('2026-11-03')};
    assert.equal(f.context.productsAfterRead([fresher],new Set())[0].currentStock,9);
    assert.equal(f.context.productsAfterRead([],new Set([saved])).length,0);
  }
});
test('decreases and unchanged stock do not offer or create receipts',async()=>{
  for(const after of [2,4]){const f=fixture({before:4,after});await f.save();assert.equal(f.choices,0);assert.equal(f.list('purchases').length,0);assert.equal(f.list('products')[0].currentStock,after);}
});
test('cancel and transaction failure leave all records unchanged and re-enable save',async()=>{
  for(const opts of [{cancel:true},{failCommit:true}]){const f=fixture(opts);await assert.rejects(f.save());assert.equal(f.list('products')[0].currentStock,0);assert.equal(f.list('purchases').length,0);assert.equal(f.list('inventory').length,0);assert.equal(f.list('queue').length,0);assert.equal(f.submit.disabled,false);}
});
test('concurrent inventory changes reject a stale receipt and refresh the form without a page reload',async()=>{
  const f=fixture({concurrent:true,fields:{internalName:'保留我的新名稱'}});
  await assert.rejects(f.save(),/本次尚未儲存或入庫/);
  assert.equal(f.list('purchases').length,0);assert.equal(f.list('inventory').length,0);assert.equal(f.commits,0);
  assert.equal(f.form.fields.currentStock.value,1);assert.equal(f.form.fields.internalName.value,'保留我的新名稱');assert.equal(f.submit.disabled,false);
  await f.save();assert.equal(f.list('purchases').length,0);assert.equal(f.list('products')[0].currentStock,1);
  f.form.fields.currentStock.value=4;await f.save();assert.equal(f.list('purchases').length,1);assert.equal(f.list('purchases')[0].items[0].qty,3);
});

test('media updates and sync acknowledgements do not block a receipt or get overwritten',async()=>{
  const changes={imageUrls:['new-photo'],productVideoUrls:['new-video'],reservedStock:2,saleRewardPercent:8,source:'import',enabled:false,platformPriceSync:{MOMO:{status:'synced',ack:'latest'}}};
  const f=fixture({concurrentMetadata:true,serverChanges:changes});await f.save();
  const p=f.list('products')[0];for(const [key,value] of Object.entries(changes))assert.deepEqual(p[key],value,key);
  assert.equal(p.currentStock,4);assert.equal(f.list('purchases').length,1);assert.equal(f.list('priceQueue').length,0);
});

test('unedited names, hidden fields and prices retain newer server values',async()=>{
  const f=fixture({serverChanges:{internalName:'後台新名稱',originalName:'後台原名',momoPrice:800,note:'新的備註'}});await f.save();
  const p=f.list('products')[0];assert.equal(p.internalName,'後台新名稱');assert.equal(p.originalName,'後台原名');assert.equal(p.momoPrice,800);assert.equal(p.note,'新的備註');
  assert.equal(f.form.fields.internalName.value,'後台新名稱');assert.equal(f.form.fields.momoPrice.value,800);assert.equal(f.list('priceQueue').length,0);
});

test('same-field edits conflict atomically while retaining the draft for a reviewed retry',async()=>{
  const f=fixture({after:0,fields:{internalName:'我的名稱'},serverChanges:{internalName:'另一人的名稱'}});
  await assert.rejects(f.save(),/你修改的欄位/);assert.equal(f.commits,0);assert.equal(f.form.fields.internalName.value,'我的名稱');
  assert.equal(JSON.parse(f.form.dataset.saveBaseline).internalName,'另一人的名稱');await f.save();assert.equal(f.list('products')[0].internalName,'我的名稱');
});

test('a metadata-only edit preserves concurrent inventory and refreshes the visible stock',async()=>{
  const f=fixture({after:0,fields:{internalName:'新名稱'},serverChanges:{currentStock:8,averageCost:500,costLayers:[{qtyRemaining:8,unitCost:500}],inventoryValue:4000}});
  await f.save();const p=f.list('products')[0];assert.equal(p.currentStock,8);assert.equal(p.averageCost,500);assert.equal(p.inventoryValue,4000);assert.equal(p.costLayers.length,1);
  assert.equal(f.form.fields.currentStock.value,8);assert.equal(f.form.fields.averageCost.value,500);assert.equal(f.list('inventory').length,0);
});

test('a catalog refresh cannot silently replace the baseline of an open edited form',async()=>{
  const f=fixture();f.form.dataset.saveBaseline=JSON.stringify(f.context.productSaveValues(f.raw));
  f.state.internalProducts[0].currentStock=3;f.rows.get('products/p1').currentStock=3;
  await assert.rejects(f.save(),/本次尚未儲存或入庫/);assert.equal(f.list('purchases').length,0);assert.equal(f.form.fields.currentStock.value,3);
});

test('average or receipt-cost changes block stock edits, even if the quantity stays unchanged',async()=>{
  for(const serverChanges of [{averageCost:490},{latestPurchaseCost:460}]){const f=fixture({serverChanges});await assert.rejects(f.save(),/本次尚未儲存或入庫/);assert.equal(f.commits,0);assert.equal(f.list('purchases').length,0);}
});

test('editing one platform price preserves other targets and fresh sync metadata',async()=>{
  const f=fixture({after:0,fields:{momoPrice:800},serverChanges:{easyStorePrice:900,platformPriceSync:{MOMO:{status:'synced',ack:'new'},EasyStore:{status:'synced',targetPrice:900}}}});
  await f.save();const p=f.list('products')[0];assert.equal(p.momoPrice,800);assert.equal(p.easyStorePrice,900);assert.equal(p.platformPriceSync.MOMO.targetPrice,800);assert.equal(p.platformPriceSync.MOMO.status,'pending');assert.equal(p.platformPriceSync.MOMO.ack,'new');assert.equal(p.platformPriceSync.EasyStore.targetPrice,900);assert.equal(f.list('priceQueue').length,1);assert.deepEqual(Array.from(f.list('priceQueue')[0].platforms),['MOMO']);
});
test('transaction retries, repeated saves and a failed post-save read never add stock twice',async()=>{
  const f=fixture({retry:true});await f.save();await f.save();assert.equal(f.list('purchases').length,1);assert.equal(f.list('inventory').length,1);assert.equal(f.list('products')[0].currentStock,4);
  const g=fixture({readFailure:true});await g.save();await g.save();assert.equal(g.list('purchases').length,1);assert.equal(g.list('products')[0].currentStock,4);
});
test('parallel clicks cannot open a second receipt save',async()=>{
  let release;const waitChoice=new Promise(resolve=>release=resolve),f=fixture({waitChoice});const saving=f.save();await assert.rejects(f.save(),/正在儲存/);release();await saving;assert.equal(f.list('purchases').length,1);
});
test('optional supplier, arrival and payment values are preserved without inventing a payment date',async()=>{
  const f=fixture({choice:{supplierId:'s1',receivedAt:'2026-10-25T10:00',paymentStatus:'paid'}});await f.save();const p=f.list('purchases')[0];assert.equal(p.supplier,'供應商甲');assert.equal(p.paymentStatus,'paid');assert.equal(p.paymentDate,'');assert.equal(p.receivedAt.getTime(),new Date('2026-10-25T10:00').getTime());assert.equal(f.list('inventory')[0].occurredAt.getTime(),p.receivedAt.getTime());
});
test('zero purchase price is valid; missing or negative prices cannot turn into a receipt',async()=>{
  const f=fixture({fields:{latestPurchaseCost:0}});await f.save();assert.equal(f.list('purchases')[0].totalCost,0);assert.equal(f.list('products')[0].averageCost,0);
  for(const unitCost of [null,-1,NaN]){const g=fixture();assert.throws(()=>g.context.productStockPurchase({mode:'purchase'},{before:0,after:4,unitCost}),/最近一次進貨成本/);}
});
test('receipt edits can keep metadata empty and change quantity by the delta',async()=>{
  const f=fixture();await f.save();const purchase=f.state.purchases[0];
  const receiptForm={dataset:{id:purchase.id},fields:Object.fromEntries(Object.entries({receivedAt:'',supplier:'',supplierId:'',paymentStatus:'unknown',extraCost:0}).map(([name,value])=>[name,{value}]))};
  const row={fields:Object.fromEntries(Object.entries({productId:'p1',qty:6,unitCost:470}).map(([name,value])=>[name,{value}]))};
  f.context.queryAll=selector=>selector==='.purchase-row'?[row]:[];
  await f.context.savePurchase(receiptForm);assert.equal(f.list('purchases').length,1);assert.equal(f.list('purchases')[0].receivedAt,null);assert.equal(f.list('purchases')[0].paymentStatus,'unknown');assert.equal(f.list('products')[0].currentStock,6);assert.equal(f.list('purchases')[0].totalCost,2820);
});
test('rendering or reopening a receipt does not fill in an omitted arrival time',()=>{
  const f=fixture();Object.assign(f.context,{purchaseEntrySearchResult:()=>({rows:[],html:''}),emptyHtml:()=>'',purchaseEntrySeriesTabs:()=>'',mobileSearchPadHtml:()=>'',supplierSelectOptions:()=>'',purchaseSupplierSummary:()=>'',attr:clean,escapeHtml:clean});Object.assign(f.state,{purchaseEntryReceivedAt:'',purchaseEntryCart:[]});vm.runInNewContext(extract('renderPurchaseEntry'),f.context);const html=f.context.renderPurchaseEntry();assert.equal(f.state.purchaseEntryReceivedAt,'');assert.match(html,/value="unknown"/);assert.doesNotMatch(html,/id="purchaseEntryReceivedAt"[^>]*required/);assert.doesNotMatch(html,/id="purchaseEntrySupplier"[^>]*required/);
});
test('Shopee edits are independent of store, website, inventory and outbound API requests',async()=>{
  const f=fixture({after:0,raw:{shopeePrice:750},fields:{shopeePrice:810}});
  await f.save();
  const p=f.list('products')[0];
  assert.equal(p.shopeePrice,810);assert.equal(p.storePrice,720);assert.equal(p.easyStorePrice,720);
  assert.equal(p.platformPriceSync.Shopee.status,'seller-upload');assert.equal(p.platformPriceSync.Shopee.autoSyncEnabled,false);
  assert.equal(f.list('queue').length,0);assert.equal(f.list('priceQueue').length,0);
});
test('Three independently changed channels enter one scoped request without touching Shopee or store',async()=>{
  const f=fixture({after:0,raw:{shopeePrice:751},fields:{easyStorePrice:709,shopeePrice:751,momoPrice:849,coupangPrice:870}});
  await f.save();await f.save();
  const p=f.list('products')[0];assert.equal(p.storePrice,720);assert.equal(p.shopeePrice,751);
  assert.equal(p.platformPriceSync.Shopee,undefined);
  assert.equal(f.list('priceQueue').length,1);
  assert.deepEqual(Array.from(f.list('priceQueue')[0].platforms),['EasyStore','MOMO','Coupang']);
  for(const k of f.list('priceQueue')[0].platforms)assert.equal(p.platformPriceSync[k].orderSyncSku,'2000110');
});
test('A preexisting odd Coupang price, a missing listing and unchanged receipt do not generate a write to a platform',async()=>{
  const f=fixture({after:0,raw:{coupangPrice:715,platformListingStatus:{easyStore:{status:'missing'}}},fields:{easyStorePrice:740,coupangPrice:715}});
  await f.save();assert.equal(f.list('products')[0].platformPriceSync.EasyStore.status,'manual-required');
  assert.equal(f.list('priceQueue').length,0);
});
