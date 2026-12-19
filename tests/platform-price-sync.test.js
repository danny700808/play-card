'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../functions/platformOrderSync')._test;
const settings = {platforms:{EasyStore:true,MOMO:true,Coupang:true}};
const requested = new Set(['p']);
const now = Date.parse('2026-12-17T08:00:00Z');
const pending = {status:'pending',targetPrice:1500,requestedAt:'2026-12-17T07:58:00Z'};
const failed = {status:'error',targetPrice:1500,autoSyncEnabled:true,lastAttemptAt:'2026-12-17T06:00:00Z'};
const listing = {listingId:'100',variantId:'222',status:'active',checkedAt:'2026-11-04'};
function item(channels, overrides={}) {
  const raw={internalSku:'SKU',easyStorePrice:1500,momoPrice:1500,coupangPrice:1500,
    platformPriceSync:channels,platformListingStatus:{easyStore:listing},...overrides};
  return {id:'p',sku:'SKU',raw,ref:{get:async()=>({exists:true,data:()=>raw})}};
}
function explicit(p) { return {plan:api.pricePlan([p],settings,requested,true,now)}; }
function transactionDb(raw) {
  const writes=[];
  return {writes,collection:()=>({doc:()=>({})}),runTransaction:fn=>fn({
    get:async()=>({exists:true,data:()=>raw}),
    set:(ref,patch,options)=>{assert.equal(options.merge,true);writes.push(patch);}
  })};
}
function official(t,variants) {
  const edits=[],reads=[];
  t.mock.method(global,'fetch',async(url,options)=>{
    assert.match(url,/\/products\/100(?:\.json|\/variants\.json)$/);
    if(options.method==='PUT'){
      const data=JSON.parse(options.body);
      edits.push(data);
      return new Response('{}');
    }
    reads.push(url);
    const values=typeof variants==='function'?variants(reads.length):variants;
    return new Response(JSON.stringify({product:{id:100,variants:values}}));
  });
  return {edits,reads};
}

test('Only the intended pending channel is sent, even when another has a stale agent task', async()=>{
  const p=item({MOMO:pending,Coupang:{...failed,status:'agent-required',runId:'old',retryCount:0}});
  const plan=api.pricePlan([p],settings,requested,true,now);
  assert.deepEqual(plan.selected.get('p'),['MOMO']);
  assert.equal(plan.deferred,1);
  const db=transactionDb(p.raw);
  const stats=await api.syncCandidatePrices(db,[p],settings,{},'new',{plan,deferCoupangToAgent:true,productMap:api.buildProductMap([p])});
  assert.equal(stats.candidates,1);
  assert.equal(stats.deferred,1);
  assert.equal(db.writes.length,1);
  assert.equal(db.writes[0].platformPriceSync.Coupang,undefined);
  assert.deepEqual(api.priceTargetsForAgent([p],'new'),[]);
  assert.equal(api.momoPriceTargetsForAgent([p],'new').length,1);
});
test('Manual refresh skips prior permanent and transient failures. Fresh retries bypass the delay',()=>{
  const p=item({MOMO:{...failed,message:'MOMO 市價空白'},Coupang:{...failed},EasyStore:{...failed,status:'unmapped'}});
  const manual=api.pricePlan([p],settings,new Set(),true,now);
  assert.equal(manual.selected.size,0);
  assert.equal(manual.needsReview,2);
  assert.equal(manual.deferred,1);
  assert.deepEqual(api.pricePlan([p],settings,new Set(),false,now).selected.get('p'),['Coupang']);
  p.raw.platformPriceSync.Coupang.retryCount=4;
  assert.equal(api.pricePlan([p],settings,new Set(),false,now).selected.size,0);
  p.raw.platformPriceSync.Coupang={...pending,autoSyncEnabled:false};
  assert.deepEqual(api.pricePlan([p],settings,requested,true,now).selected.get('p'),['Coupang']);
  assert.equal(api.pricePlan([p],{platforms:{}},requested,true,now).selected.size,0);
});
test('No writes from blank, stale, cleared, unrequested or conflicting settings',()=>{
  for(const sync of [{},{status:'success',targetPrice:1690},{status:'pending',targetPrice:1690},{status:'cleared'}, {...failed,autoSyncEnabled:false}]){
    assert.equal(api.pricePlan([item({EasyStore:sync})],settings,requested,true,now).selected.size,0);
  }
  assert.equal(api.pricePlan([item({MOMO:pending},{platformPricesInitialized:true,momoPrice:null})],settings,requested,true,now).selected.size,0);
  assert.equal(api.pricePlan([item({MOMO:pending},{productArchived:true})],settings,requested,true,now).selected.size,0);
});
test('EasyStore checks exactly one seller SKU, writes only its price and verifies the readback',async t=>{
  const p=item({EasyStore:pending}),db=transactionDb(p.raw);
  const {edits,reads}=official(t,n=>[{id:111,sku:'SKU-1',price:'2650.0'},{id:222,sku:'sku',price:n===1?'1690.0':'1500.0'}]);
  const stats=await api.syncCandidatePrices(db,[p],settings,{easyStoreToken:'test'},'current',{...explicit(p),productMap:api.buildProductMap([p])});
  assert.deepEqual(edits,[{variants:[{id:222,price:1500}]}]);
  assert.equal(reads.length,2);
  assert.equal(stats.EasyStore.success,1);
  const patch=db.writes[0];
  assert.deepEqual(patch.platformMappings.easyStore,{productId:'100',variantIds:['222']});
  assert.equal(patch.platformMediaAudit.easyStore.price.actualPrice,1500);
  assert.equal(patch.platformPriceSync.EasyStore.lastSyncedPrice,1500);
  assert.equal(patch.currentStock,undefined);
});
test('EasyStore rejects duplicate or conflicting SKU/ID evidence without editing',async t=>{
  let fixtures=[{id:222,sku:'SKU',price:'1690'},{id:333,sku:'SKU',price:'1690'}];
  const {edits}=official(t,()=>fixtures);
  const p=item({EasyStore:pending});
  const price=()=>api.easyStoreUpdateProductPrice(p,1500,'test');
  assert.equal((await price()).status,'unmapped');
  fixtures=[{id:333,sku:'SKU',price:1690}];
  assert.equal((await price()).status,'unmapped');
  fixtures=[{id:222,sku:'SKU-2',price:1690}];
  assert.equal((await price()).status,'unmapped');
  p.raw.sourceProductId='999';
  assert.equal((await price()).status,'unmapped');
  p.raw.sourceProductId='100';
  fixtures=[{id:222,sku:'SKU',price:1690}];
  const db=transactionDb(p.raw);
  await api.syncCandidatePrices(db,[p],settings,{easyStoreToken:'test'},'run',{...explicit(p),productMap:api.buildProductMap([p,{...p,id:'duplicate'}])});
  assert.equal(db.writes[0].platformPriceSync.EasyStore.status,'unmapped');
  assert.equal(edits.length,0);
});
test('A price mismatch after PUT is an error and never gets a success receipt',async t=>{
  const p=item({EasyStore:pending}),db=transactionDb(p.raw);
  official(t,[{id:222,sku:'SKU',price:'1690.00'}]);
  await api.syncCandidatePrices(db,[p],settings,{easyStoreToken:'test'},'run',explicit(p));
  assert.equal(db.writes[0].platformPriceSync.EasyStore.status,'error');
  assert.equal(db.writes[0].platformPriceSync.EasyStore.lastSyncedPrice,undefined);
  assert.equal(db.writes[0].platformMediaAudit.easyStore.price.status,'mismatch');
  assert.equal(db.writes[0].platformMediaAudit.easyStore.price.actualPrice,1690);
});
test('A concurrent edit before PUT suppresses the outgoing request and the stale receipt',async t=>{
  const p=item({EasyStore:pending}),db=transactionDb(p.raw);
  const {edits}=official(t,[{id:222,sku:'SKU',price:1690}]);
  p.ref.get=async()=>({exists:true,data:()=>({...p.raw,easyStorePrice:1600})});
  await api.syncCandidatePrices(db,[p],settings,{easyStoreToken:'test'},'old',explicit(p));
  assert.equal(edits.length,0);
  assert.equal(db.writes.length,0);
});
test('Agent reports cannot acknowledge an older run, SKU, price or a same-price re-edit',async()=>{
  const task={...pending,runId:'new',status:'agent-required'},p=item({Coupang:task});
  const db=transactionDb(p.raw);
  const message={productId:'p',sku:'SKU',platform:'Coupang',status:'success',targetPrice:1500,vendorItemIds:['100']};
  const submit=(r,extra={})=>api.recordAgentCoupangPriceResults(db,[{...message,...extra}],r,'report');
  assert.equal((await submit('old')).ignored,1);
  assert.equal((await submit('new',{sku:'SKU-B'})).ignored,1);
  assert.equal((await submit('new',{targetPrice:1600})).ignored,1);
  task.status='pending';
  assert.equal((await submit('new')).ignored,1);
  assert.equal(db.writes.length,0);
  task.status='agent-required';
  assert.equal((await submit('new')).success,1);
  assert.deepEqual(db.writes[0].platformMappings.coupang.vendorItemIds,['100']);
  assert.equal(db.writes[0].platformMediaAudit,undefined);
});
test('The online bundle SKU is distinct from a single and existing prices do not need editing',async t=>{
  const p=item({EasyStore:pending,MOMO:{...pending,status:'agent-required',runId:'new'}},{onlinePackSku:'SKU-2P',onlinePackUnits:2,platformListingStatus:{easyStore:listing,momo:listing}});
  const {edits,reads}=official(t,[{id:111,sku:'SKU',price:700},{id:222,sku:'SKU-2P',price:1500}]);
  assert.equal((await api.easyStoreUpdateProductPrice(p,1500,'test')).status,'same');
  assert.equal(edits.length,0);
  assert.equal(reads.length,1);
  const [row]=api.momoPriceTargetsForAgent([p],'new');
  assert.equal(row.sku,'SKU-2P');
  assert.deepEqual(row.platformMappings,{goodsCode:'100',goodsdtCode:'222'});
});
test('Only changed stock and retryable or explicitly requested products need fresh documents',async()=>{
  const rows=['stock','price','retry','explicit','ignore'].map((id,i)=>({id,ref:{id},raw:{platformPriceSync:{MOMO:[{},pending,failed,{}, {...failed,autoSyncEnabled:false}][i]}}}));
  const db={getAll:async(...args)=>{
    const options=args.pop();assert.ok(options.fieldMask.includes('onlinePackSku'));
    assert.ok(!options.fieldMask.includes('productVideos'));
    return args.map(ref=>({exists:true,id:ref.id,ref,data:()=>({internalSku:ref.id,currentStock:4})}));
  }};
  const fresh=await api.refreshAgentProducts(db,rows,new Set(['stock']),new Set(['explicit']));
  assert.deepEqual(fresh.map(p=>p.id),['stock','retry','explicit']);
});

test('A historical pending channel never rides along with a fresh grant or an unrelated order sync',()=>{
  const old={...pending,requestedAt:'2026-08-05T00:00:00Z'};
  const p=item({EasyStore:old,MOMO:pending,Coupang:pending});
  const pick=(r,scopes=[])=>api.pricePlan([p],settings,r,true,now,scopes).selected.get('p');
  assert.equal(pick(new Set()),undefined);
  assert.deepEqual(pick(requested),['MOMO','Coupang']);
  assert.deepEqual(pick(requested,[{productIds:['p'],platforms:['MOMO']}]),['MOMO']);
  assert.deepEqual(pick(requested,[{productIds:['p'],requestedAt:{_seconds:Date.parse(pending.requestedAt)/1000,_nanoseconds:0}}]),['MOMO','Coupang']);
  assert.equal(pick(requested,[{productIds:['p'],platforms:['MOMO'],requestedAt:old.requestedAt}]),undefined);
  assert.equal(pick(requested,[{productIds:['p'],platforms:['unknown']}]),undefined);
  assert.equal(pick(requested,[{productIds:['other'],platforms:['MOMO']}]),undefined);
  const oldAgent=item({MOMO:{...failed,status:'agent-required',runId:'prior'}});
  assert.equal(api.pricePlan([oldAgent],settings,new Set(),false,now).needsReview,1);
});

test('MOMO and Coupang readback receipts require exact run, SKU, expected price and IDs',async()=>{
  for(const [platform,key] of [['MOMO','momo'],['Coupang','coupang']]){
    const task={...pending,runId:'new',status:'agent-required'};
    const p=item({[platform]:task},{platformListingStatus:{[key]:listing},platformMappings:{coupang:{vendorItemIds:['222']}}});
    if(platform==='Coupang')assert.equal(api.priceTargetsForAgent([p],'new')[0].platformMappings.sellerProductId,'100');
    const db=transactionDb(p.raw),evidence={actualPrice:1500,expectedPrice:1500,listingId:'100',variantId:'222',status:'verified',checkedAt:new Date().toISOString(),source:platform+' API'};
    const submit=(extra={},sku='SKU')=>api.recordAgentCoupangPriceResults(db,[{
      productId:'p',sku,platform,status:'success',targetPrice:1500,evidence:{...evidence,...extra}
    }],'new','report');
    for(const mismatch of [{listingId:'101'},{variantId:'111'},{expectedPrice:1200},{source:'unknown'},{actualPrice:1110}])assert.equal((await submit(mismatch)).ignored,1);
    assert.equal((await submit({},'')).ignored,1);
    assert.equal(db.writes.length,0);
    assert.equal((await submit()).success,1);
    assert.equal(db.writes[0].platformMediaAudit[key].price.actualPrice,1500);
    assert.equal((await submit({actualPrice:1200,status:'mismatch'})).errors,1);
    assert.equal(db.writes[1].platformMediaAudit[key].price.status,'mismatch');
    assert.equal(db.writes[1].platformPriceSync[platform].lastSyncedPrice,undefined);
    p.raw.platformMediaAudit={[key]:{price:{checkedAt:new Date(Date.now()+60000).toISOString()}}};
    await submit();
    assert.equal(db.writes[2].platformMediaAudit,undefined);
  }
});
test('Both order paths resume only a saved channel with the same SKU and unchanged target', async()=>{
  const queued={...pending,autoSyncEnabled:true,orderSyncSku:'SKU'};
  const p=item({EasyStore:queued,MOMO:pending,Shopee:queued});
  const run=(product,manual)=>api.pricePlan([product],settings,new Set(),manual,now).selected.get('p');
  for(const manual of [true,false]){
    assert.deepEqual(run(p,manual),['EasyStore']);
    for(const extra of [{easyStorePrice:1600},{enabled:false},{internalSku:'SKU',onlinePackSku:'OTHER',onlinePackUnits:3},{platformListingStatus:{easyStore:{status:'inactive'}}}]){
      assert.equal(run(item({EasyStore:queued},extra),manual),undefined);
    }
    for(const edit of [{autoSyncEnabled:false},{status:'success'},{orderSyncSku:'SKU-2'},{targetPrice:0},{requestedAt:null}]){
      assert.equal(run(item({EasyStore:{...queued,...edit}}),manual),undefined);
    }
    assert.equal(run(item({Shopee:queued}),manual),undefined);
  }
  const db={getAll:async (...args)=>{args.pop();return args.map(ref=>({exists:true,id:'p',ref,data:()=>p.raw}))}};
  assert.equal((await api.refreshAgentProducts(db,[p],new Set(),new Set())).length,1);
});
