const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../operations-phase1.js'),'utf8');
const code=source.slice(source.indexOf('  function productCard(p)'),source.indexOf('  function productTextRow(p)'));
const render=vm.runInNewContext(code+'\nproductCard',{clean:v=>String(v||''),attr:v=>String(v||''),escapeHtml:v=>String(v||''),formatNumber:v=>v,money:v=>v,state:{},productNeedsEasyStoreVariantImage:()=>false,productPlatformStatusHtml:()=>'<footer>platforms</footer>'});
test('A shows one variant image and preserves data; platforms last',()=>{
 const html=render({docId:'x',sku:'2040934',name:'音箱',variantImageUrls:['variant','other'],parentImageUrls:['parent'],imageUrls:['general'],currentStock:3});
 assert.equal((html.match(/<img /g)||[]).length,1);
 assert.ok(html.includes('src="variant"'));
 assert.ok(!html.includes('準備上架'));
 assert.ok(html.includes('列印條碼'));
 assert.ok(html.indexOf('platforms')>html.indexOf('平均成本'));
});
test('A leaves missing images empty rather than inventing a cover',()=>{
 const html=render({docId:'x',sku:'123',name:'無圖商品'});
 assert.ok(html.includes('無圖'));
 assert.ok(!html.includes('<img '));
});
test('mobile inventory fits three image cards per row and opens platform details at full width',()=>{
 const css=fs.readFileSync(require('node:path').join(__dirname,'../operations-catalog-layout-a.css'),'utf8');
 const start=css.indexOf('@media(max-width:780px){');
 assert.ok(start>=0);
 const mobile=css.slice(start,css.indexOf('\n}',start));
 assert.match(mobile,/--inventory-image-size:clamp\(108px,33vw,148px\)/);
 assert.match(mobile,/#productSearchResults>\.ops-products-grid\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)!important/);
 assert.match(mobile,/\.ops-product-card-layout-a\{[^}]*grid-template-columns:minmax\(0,1fr\)!important/);
 assert.match(mobile,/\.ops-product-image-grid\{[^}]*width:100%!important[^}]*aspect-ratio:1/);
 assert.match(mobile,/\.ops-product-card-layout-a:has\(>\.ops-platform-disclosure\[aria-expanded=true\]\)\{[^}]*grid-column:1\/-1/);
 assert.ok(!mobile.includes('.ops-product-text-list'));
});
test('compact desktop catalogue uses five columns',()=>{
 const css=fs.readFileSync(require('node:path').join(__dirname,'../operations-catalog-layout-a.css'),'utf8');
 const desktop=css.slice(css.indexOf('@media(min-width:1024px)'));
 assert.match(css,/ops-product-media-main img\{max-height:268px;object-fit:contain/);
 assert.ok(desktop.startsWith('@media(min-width:1024px)'));
 assert.match(desktop,/\.ops-products-grid\{grid-template-columns:repeat\(5,minmax\(0,1fr\)\)/);
 assert.match(desktop,/grid-template-rows:148px 1fr auto/);
 assert.match(desktop,/white-space:normal;overflow:visible;text-overflow:clip/);
 for(const entry of ['portal.html','operations-hub.html']){
  const html=fs.readFileSync(require('node:path').join(__dirname,'../',entry),'utf8');
  assert.match(html,/operations-catalog-layout-a\.css\?v=[^"\s]+/);
 }
});
test('desktop SKU, barcode action and stock all occupy the same row',()=>{
 const css=fs.readFileSync(require('node:path').join(__dirname,'../operations-catalog-layout-a.css'),'utf8');
 const desktop=css.slice(css.indexOf('@media(min-width:1024px)'));
 assert.match(desktop,/\.ops-product-sku-main\{display:contents\}/);
 assert.match(desktop,/\.ops-product-sku-main>b\{grid-column:1;grid-row:1;/);
 assert.match(desktop,/\.ops-label-print-button\{grid-column:2;grid-row:1;/);
 assert.match(desktop,/\.ops-product-inline-stock\{grid-column:3;grid-row:1;/);
});
const formSource=source.slice(source.indexOf('  function productFormHtml('),source.indexOf('  function listingCaseValue('));
const formContext={attr:v=>String(v==null?'':v).replaceAll('&','&amp;').replaceAll('"','&quot;'),escapeHtml:v=>String(v||''),formatNumber:v=>v,productImagePanelHtml:()=>'<div>images</div>',productInlineMediaHtml:()=>'<div>three media columns</div>'};
const saveValuesSource=source.slice(source.indexOf('  function productSaveValues('),source.indexOf('  function productSaveNotice('));
const renderForm=vm.runInNewContext(saveValuesSource+formSource+'\nproductFormHtml',{ ...formContext,editorPriceHint:()=>({text:'',note:''}),clean:v=>v==null?'':String(v).trim(),numberOrNull:v=>v==null||v===''?null:Number(v)});
test('editor A hides unwanted fields without losing their saved values',()=>{
 const html=renderForm({docId:'x',sku:'2040934',originalName:'音箱',storePrice:1500,easyStorePrice:1580,shopeePrice:1710,momoPrice:1680,coupangPrice:1600,internal:{brand:'M-VAVE',model:'Combo',barcode:'01234',category:'音箱',status:'inactive',note:'原備註'}});
 for(const [key,value] of Object.entries({brand:'M-VAVE',model:'Combo',barcode:'01234',category:'音箱',status:'inactive',note:'原備註'}))assert.ok(html.includes('type="hidden" name="'+key+'" value="'+value+'"'));
 for(const label of ['品牌','型號','國際條碼／GTIN','分類','狀態','備註','共同網路售價'])assert.ok(!html.includes('<label>'+label+'</label>'));
 assert.ok(!html.includes('重新套用到三平台'));
 assert.match(html,/官網（EasyStore）售價/);
 for(const key of ['easyStore','shopee','momo','coupang']){
  assert.ok(html.includes('data-platform-price="'+key+'"'),key+' price field missing from rendered editor');
 }
 assert.match(html,/蝦皮售價.*name="shopeePrice"[^>]*value="1710"/);
 assert.doesNotMatch(html,/opsPriceReceipts|ops-price-chip|已查驗/);
 assert.ok(html.includes('value="1580"')&&html.includes('value="1680"')&&html.includes('value="1600"'));
 assert.ok(html.indexOf('</form>')<html.indexOf('id="productInlineListing"'));
 assert.ok(html.includes('ops-product-identity-fields'));
});
test('only new products seed the original three platforms from store price',()=>{
 const fields=[{value:'1580',dataset:{priceOverride:'1'}},{value:'1680',dataset:{priceOverride:'1'}},{value:'1600',dataset:{priceOverride:'1'}}];
 const shared={value:'1500'},form={dataset:{id:'existing'}};
 const functions=source.slice(source.indexOf('  function applySharedOnlinePrice('),source.indexOf('  function markPlatformPriceOverride('));
 const apply=vm.runInNewContext(functions+'\napplyStorePriceToPlatforms',{query:()=>shared,queryAll:()=>fields});
 apply({closest:()=>form,value:'1800',validity:{valid:true}});
 assert.equal(shared.value,'1500');
 form.dataset.id='';
 assert.deepEqual(fields.map(x=>x.value),['1580','1680','1600']);
 apply({closest:()=>form,value:'1800',validity:{valid:true}});
 assert.deepEqual(fields.map(x=>x.value),['1800','1800','1800']);
 assert.ok(fields.every(x=>x.dataset.priceOverride==='0'));
 fields[1].value='1900';assert.equal(fields[0].value,'1800');
 apply({closest:()=>form,value:'',validity:{valid:true}});assert.equal(fields[1].value,'1900');
 assert.ok(source.includes('const initializingPlatformPrices=!p;'));
});
test('inline listing reads the case without rebuilding product images or nesting forms',()=>{
 assert.ok(source.includes('ensureInlineProductListing();'));
 const start=source.indexOf('async function openProductListingCase(');
 const end=source.indexOf('function validateProductListingHtml(',start);
 assert.ok(start>=0&&end>start);
 assert.doesNotMatch(source.slice(start,end),/syncCompletedListingImagesToProduct\(/);
 assert.ok(source.includes('await syncCompletedListingImagesToProduct(id,completedCase)'));
 assert.ok(source.includes("form.dataset.inline='1'"));
 assert.ok(source.includes('byId(\'productInlineListing\')!==requestedHost'));
 assert.ok(source.includes('replacement.replaceWith(oldEditor)'));
 assert.ok(source.includes('await saveProduct(master,{keepOpen:true})'));
});

test('V3 server receipt repairs stale thumbnails only for the same SKU and keeps edits intact',()=>{
 const code=source.slice(source.indexOf('  function refreshCatalogProductImages('),source.indexOf('  async function loadProductMediaReceipt('));
 const p={docId:'doc',sku:'123-2',internal:{imageUrls:[]},name:'Black',imageUrls:[],price:200};
 const grid={replaceChildren(el){this.src=el.src;}},panel={};
 const sync=vm.runInNewContext(code+'\nrefreshCatalogProductImages',{
  clean:v=>String(v||''),safeUrl:v=>v,catalogById:()=>p,normalizeInternal:v=>v,
  buildCatalogValues:(_,v)=>v,productDisplayImage:v=>v.variantImageUrls[0],
  queryAll:()=>[{dataset:{id:'doc'}}],query:s=>s.includes('grid')?grid:panel,
  productImagePanelHtml:v=>v.imageUrls[0],state:{productEditId:'doc'},document:{createElement:()=>({})}
 });
 const base={internalSku:'123-2',imageSource:'localized-clean-main',imageUrl:'kit',imageUrls:['kit','clean','detail'],variantImageUrls:['kit'],price:0};
 assert.equal(sync(p,{...base,internalSku:'123-1'}),false);
 assert.equal(sync(p,{...base,imageUrl:''}),false);
 assert.ok(sync(p,base));assert.equal(grid.src,'kit');assert.equal(panel.outerHTML,'kit');
 assert.equal(p.price,200);assert.equal(p.internal.imageUrls[2],'detail');assert.equal(sync(p,base),false);
});
test('V3 internal white kit and visual verification instructions reach long and short handoffs',()=>{
 const policy=require('../functions/listingExecutionPolicy').instructions.join('\n');
 const note=source.slice(source.indexOf('  function productListingVerificationInstructions('),source.indexOf('  function productListingBatchActivationPrompt('));
 for(const text of [policy,note])for(const term of ['純白底方圖','已確認隨附的配件','編輯頁主圖','細項圖片首張','不得報完成'])assert.ok(text.includes(term),term);
});

test('a broken product image has a visible error instead of a blank thumbnail',()=>{
 const html=render({docId:'x',sku:'123',name:'試用',imageUrls:['https://example.com/main.jpg']});
 assert.match(html,/nextElementSibling.hidden=false/);
 assert.match(html,/hidden>圖片載入失敗/);
});
