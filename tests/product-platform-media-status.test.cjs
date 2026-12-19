const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../operations-phase1.js'),'utf8');const c={clean:x=>String(x||''),attr:x=>String(x||'').replaceAll('"','&quot;'),escapeHtml:x=>String(x||'').replaceAll('<','&lt;'),normalizeProductVideoRecords:x=>x||[]};vm.createContext(c);vm.runInContext(source.slice(source.indexOf('  function productPlatformMediaState('),source.indexOf('  function productMediaPresenceBadges(')),c);
test('new central evidence overrides stale case evidence',()=>{const p={platformMediaAudit:{momo:{video:{status:'verified',checkedAt:'2026-11-04T10:00:00Z'}}},mediaReceipt:{platformMediaAudit:{momo:{video:{status:'missing',checkedAt:'2026-11-03T10:00:00Z'}}}}};assert.equal(c.productPlatformMediaState(p,'momo','video').label,'有');});
test('price uses verified platform value rather than central configured price',()=>{assert.match(c.productPlatformCardPrice({momoPrice:300},'momo'),/待查/);const html=c.productPlatformCardPrice({momoPrice:300,platformMediaAudit:{momo:{price:{actualPrice:350,checkedAt:'2026-11-04'}}}},'momo');assert.match(html,/\$350/);assert.match(html,/不一致/);});
test('local photo/video and successful other platform do not imply publication',()=>{const p={physicalImageUrls:['local.jpg'],productVideos:[{platformVideoResults:{momo:{status:'completed'}}}]};assert.equal(c.productPlatformMediaState(p,'shopee','video').label,'待確認');assert.equal(c.productPlatformMediaState(p,'momo','video').label,'有');assert.equal(c.productPlatformMediaState(p,'momo','photo').label,'待確認');});
test('pending review remains pending even with saved media',()=>{assert.equal(c.productPlatformMediaState({mediaReceipt:{platformMediaAudit:{coupang:{video:{status:'pending-review',present:true}}}}},'coupang','video').label,'待審');});
test('fresh audit missing overrides old success; denied does not become green',()=>{const p={productVideos:[{platformVideoResults:{coupang:{status:'completed'}}}],mediaReceipt:{platformMediaAudit:{coupang:{video:{status:'video-missing'}}}}};assert.equal(c.productPlatformMediaState(p,'coupang','video').label,'缺少');p.mediaReceipt.platformMediaAudit.coupang.video={status:'platform-denied',present:true};assert.equal(c.productPlatformMediaState(p,'coupang','video').label,'受阻');});
test('unknown receipt and read failure are not absence',()=>{assert.equal(c.productPlatformMediaState({mediaReceipt:{}},'momo','photo').label,'待確認');assert.equal(c.productPlatformMediaState({mediaReceiptError:'failed'},'momo','video').label,'讀取失敗');});
test('four platform cells each contain independent photo/video; no combined badges',()=>{c.PRODUCT_LISTING_PLATFORMS=[{key:'easyStore',label:'官網'},{key:'shopee',label:'蝦皮'},{key:'momo',label:'MOMO'},{key:'coupang',label:'酷澎'}];c.productPlatformStatus=()=>({status:'mapped'});c.productPlatformPresence=()=>({exists:true,listingId:'123'});c.productPlatformStatusIsInvalid=()=>false;const html=c.productPlatformStatusHtml({docId:'a',sku:'123'},false);assert.equal((html.match(/ops-platform-media-cell/g)||[]).length,4);assert.equal((html.match(/ops-platform-media-line/g)||[]).length,8);assert.ok(!html.includes('四平台已完成'));assert.ok(source.includes("queryAll('.ops-product-card-layout-a, .ops-product-text-row')"));});
test('a newer receipt replaces stale evidence, then a still newer audit has priority',()=>{
 const p={easyStorePrice:500,platformMediaAudit:{easyStore:{price:{actualPrice:800,checkedAt:'2026-11-01'}}},platformPriceSync:{EasyStore:{lastSyncedPrice:500,lastSucceededAt:{seconds:Date.parse('2026-11-03')/1000},status:'success'}}};
 assert.match(c.productPlatformCardPrice(p,'easyStore'),/已同步.*\$500/);
 p.platformMediaAudit.easyStore.price={actualPrice:700,checkedAt:'2026-11-04'};
 const html=c.productPlatformCardPrice(p,'easyStore');assert.match(html,/\$700/);assert.match(html,/不一致/);
});
test('pending and failed changes keep the last actual value visible, and never mark a target verified',()=>{
 const p={coupangPrice:400,platformMediaAudit:{coupang:{price:{actualPrice:480,checkedAt:'2026-10-20'}}},platformPriceSync:{Coupang:{targetPrice:400,status:'pending',requestedAt:new Date().toISOString()}}};
 let info=c.productPriceInfo(p,'coupang');assert.equal(info.label,'同步中');assert.equal(info.shown,'$480');
 p.platformPriceSync.Coupang.status='error';assert.equal(c.productPriceInfo(p,'coupang').label,'未同步');
 assert.equal(c.productPriceInfo({easyStorePrice:490},'shopee').shown,'待查');
 const only=c.productPriceInfo({easyStorePrice:490},'easyStore');assert.equal(only.label,'設定價');assert.equal(only.price,'');
});
test('wrong variant and wrong listing can never supply a price',()=>{
 const p={platformListingStatus:{shopee:{listingId:'789',variantId:'123'}},platformMediaAudit:{shopee:{price:{listingId:'789',variantId:'234',actualPrice:100}}}};
 assert.equal(c.productPriceInfo(p,'shopee').price,'');p.platformMediaAudit.shopee.price.variantId='123';
 assert.equal(c.productPriceInfo(p,'shopee').price,'$100');p.platformMediaAudit.shopee.price.listingId='321';
 assert.equal(c.productPriceInfo(p,'shopee').price,'');
});
test('The editor labels only missing values, retained targets and exceptions beside their own fields',()=>{
 const p={easyStorePrice:2540,shopeePrice:2550,platformMediaAudit:{easyStore:{price:{status:'mismatch',actualPrice:2540,checkedAt:'2026-12-17'}}},platformListingStatus:{shopee:{status:'missing',lastCheckedAt:'2026-12-19'},momo:{listingId:'m1',status:'active'}}};
 assert.equal(c.editorPriceHint(p,'easyStore').text,'');
 assert.equal(c.editorPriceHint(p,'shopee').text,'（可能未上架）');
 assert.equal(c.editorPriceHint(p,'momo').text,'（價格待確認）');
 p.platformPriceSync={Shopee:{status:'seller-upload',targetPrice:2550,requestedAt:'2026-12-19'}};
 assert.equal(c.editorPriceHint(p,'shopee').text,'（待送蝦皮）');
 assert.equal(c.productPriceInfo({platformMediaAudit:{momo:{price:{status:'pending-review',actualPrice:450}}}},'momo').price,'');
});
