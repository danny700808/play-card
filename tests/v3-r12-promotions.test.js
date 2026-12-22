const {test} = require('node:test');
const assert = require('node:assert/strict');
const promo = require('../functions/listingPromotions');
const {quote,initial} = require('../operations-same-variant.js');
const sku = 'SKU-2', expected = new Set([sku]);
const snapshot = {sku,executionRevision:promo.revision,listingIntent:'add-variant',
  momoPrice:2350,shopeePrice:2650,easyStorePrice:680,coupangPrice:3001,promotionCost:250};
const addon = {sku,price:2350,status:'verified',kind:'addon',activityIds:['X'],sellerVerified:true,buyerVerified:true,
  addons:Array.from({length:5},(_,i)=>({sku:'PART-'+i,price:170,regularPrice:200,cost:85,marginVerified:true,stockVerified:true,reason:'fits '+i}))};
test('r12 follows each platform price and includes both endpoints',()=>{
  assert.equal(promo.revision,require('../functions/listingExecutionPolicy').version);
  for(const platform of ['easyStore','momo','shopee','coupang']){
    const cp=platform==='coupang';
    for(const p of [149,150,2000,2001,3000,3001]){
      const kind=p<150?'excluded':p<=2000?'multi':cp?(p<=3000?'multi':'excluded'):'addon';
      assert.equal(promo.kind(platform,p),kind);
    }
  }
  assert.deepEqual(promo.problems(snapshot,'coupang',expected,[{sku,kind:'excluded',price:3001,status:'not-applicable'}]),[]);
  assert.ok(promo.problems(snapshot,'shopee',expected,[addon]).length);
  assert.deepEqual(promo.problems(snapshot,'shopee',expected,[{...addon,price:2650}]),[]);
  assert.equal(promo.cost({latestPurchaseCost:120,averageCost:130}),130);
  assert.equal(promo.cost({latestPurchaseCost:140,averageCost:130}),140);
});
test('five distinct related add-ons require inventory, reasons and profit protection',()=>{
  const check = r=>promo.problems(snapshot,'momo',expected,[r]);
  assert.deepEqual(check(addon),[]);
  assert.deepEqual(check(promo.receipt([addon])[0]),[]);
  assert.ok(check({...addon,addons:addon.addons.slice(1)}).length);
  for(const patch of [{sku},{sku:'part-3'},{cost:0},{price:169},{reason:''},{stockVerified:false},{regularPrice:149,price:148},
    {marginVerified:false},{price:200}])assert.ok(check({...addon,addons:[{...addon.addons[0],...patch},...addon.addons.slice(1)]}).length);
});
test('website and receipt use identical rounding and coupon adjustments never break the margin',()=>{
  for(const [price,cost] of [[150,10],[220,45.12],[680,250],[1000,400],[2000,1620]]){
    const {total2,total3}=quote(price,cost,initial);
    const row={sku,price,total2,total3,kind:'multi',status:'verified',sellerVerified:true,buyerVerified:true,sameVariantVerified:true,activityIds:['D']};
    const check=patch=>promo.problems({...snapshot,promotionCost:cost,coupangPrice:price},'coupang',expected,[{...row,...patch}]);
    assert.deepEqual(check({}),[]);
    assert.ok(check({total3:total3-1,roundingReason:'coupon'}).length);
    assert.ok(check({total3:total3+1}).length);
    assert.deepEqual(check({total3:total3+1,roundingReason:'coupon'}),[]);
  }
});
