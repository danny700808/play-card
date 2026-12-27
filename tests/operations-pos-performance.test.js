const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('operations-phase1.js','utf8');
function code(name){const start=source.search(new RegExp('(?:async )?function '+name+'\\('));assert.ok(start>=0,name);const rest=source.slice(start+3),end=rest.search(/\n  (?:async )?function /);return source.slice(start,start+3+end);}
function harness({retry=false,fail=false}={}){
 const names=['products','sales','inventory','customers','points','receivables','receivablePayments','platformInventoryQueue'];const COLLECTIONS=Object.fromEntries(names.map(n=>[n,n]));let seq=0,commits=0,reads=0,renders=0;
 const dbRows=new Map([['products/p1',{currentStock:10,averageCost:30,internalName:'琴弦',internalSku:'101'}],['products/p2',{currentStock:5,averageCost:20,internalName:'琴袋',internalSku:'102'}],['customers/c1',{name:'測試會員',customerType:'member',pointBalance:100}]]);
 function ref(collection,id='new'+(++seq)){return {id,path:collection+'/'+id,parent:{id:collection}};}
 const state={cart:[{productId:'p1',qty:2,unitPrice:100,sku:'101',name:'琴弦'},{productId:'p2',qty:1,unitPrice:50,sku:'102',name:'琴袋'}],internalProducts:[],sales:[],inventory:[],customers:[],pointTransactions:[],receivables:[],receivablePayments:[]};
 state.db={collection:name=>({doc:id=>ref(name,id)}),runTransaction:async callback=>{
  async function attempt(){const pending=[];const tx={get:async r=>{reads++;return {exists:dbRows.has(r.path),data:()=>({...dbRows.get(r.path)})};},set:(r,d,options)=>pending.push([r,d,options?.merge]),update:(r,d)=>pending.push([r,d,true])};const result=await callback(tx);return {pending,result};}
  if(retry)await attempt();const a=await attempt();if(fail)throw new Error('offline');a.pending.forEach(([r,d,merge])=>dbRows.set(r.path,merge?{...dbRows.get(r.path),...d}:d));commits++;return a.result;
 }};
 const normalize=raw=>({...raw,id:raw.__id});
 const ctx={money:v=>String(v),state,COLLECTIONS,Map,Array,Date,Number,Math,FormData:class{constructor(form){this.form=form;}get(k){return this.form[k]??null;}},clean:v=>String(v??'').trim(),numberOrNull:v=>v==null||v===''?null:Number(v),uid:()=>String(++seq),sum:(a,f)=>a.reduce((n,r)=>n+f(r),0),consumeFifo:(raw,qty)=>({costTotal:raw.averageCost*qty,unknownCostQty:0,layers:[],inventoryValue:(raw.currentStock-qty)*raw.averageCost,averageCost:raw.averageCost,costIncomplete:false,breakdown:[]}),estimatePreorderCost:(raw,qty)=>({costTotal:raw.averageCost*qty,unknownCostQty:0,breakdown:[]}),normalizeCustomer:normalize,maxRedeemablePoints:c=>c?.pointBalance||0,membershipRuleForDate:()=>({redeemPoints:1,year:2026,rewardPercent:1}),pointDiscount:n=>n,calculatePreparedRewardPoints:()=>5,productRewardPercent:()=>1,serverTimestamp:()=>({serverTime:true}),userLabel:()=>'測試',VERSION:'test',writeAudit:()=>Promise.resolve(),toast:()=>{},closeDrawer:()=>{},render:()=>renders++,saveFastStateCache:()=>{},mergeCatalog:()=>{},normalizeInternal:raw=>({...raw,docId:raw.__id}),normalizeSale:normalize,normalizeInventory:normalize,normalizePointTransaction:normalize,normalizeReceivable:normalize,normalizeReceivablePayment:normalize};
 vm.createContext(ctx);vm.runInContext(['checkoutAmounts','queueInventorySyncInTransaction','trackCheckoutTransaction','applyCheckoutChanges','saveCheckoutV4'].map(code).join('\n'),ctx);
 return {ctx,state,dbRows,stats:()=>({commits,reads,renders}),submit:form=>ctx.saveCheckoutV4({paymentStatus:'paid',paymentMethod:'現金',...form})};
}
test('cash checkout only reads purchased products, mirrors committed stock and sale, and clears cart',async()=>{
 const h=harness();await h.submit({});assert.equal(h.dbRows.get('products/p1').currentStock,8);assert.equal(h.dbRows.get('products/p2').currentStock,4);assert.equal(h.state.sales[0].total,250);assert.equal(h.state.sales[0].costTotal,80);assert.equal(h.state.inventory.length,2);assert.equal(h.state.cart.length,0);assert.deepEqual(h.stats(),{commits:1,reads:2,renders:1});assert.equal(h.state.internalProducts.find(p=>p.docId==='p1').currentStock,8);
});
test('transaction retry only applies the successful attempt once, including member point balance',async()=>{
 const h=harness({retry:true});await h.submit({customerId:'c1',pointsToRedeem:10,earnPointsEnabled:'true'});assert.equal(h.state.sales.length,1);assert.equal(h.state.inventory.length,2);assert.equal(h.state.sales[0].total,240);assert.equal(h.state.pointTransactions.length,2);assert.equal(h.state.customers[0].pointBalance,95);assert.equal(h.stats().commits,1);
});
test('preorder deposit updates receivable and payment without reducing stock',async()=>{
 const h=harness();await h.submit({orderType:'preorder',customerId:'c1',receivedAmount:50});assert.equal(h.dbRows.get('products/p1').currentStock,10);assert.equal(h.state.inventory.length,0);assert.equal(h.state.receivables[0].outstandingAmount,200);assert.equal(h.state.receivablePayments[0].amount,50);assert.equal(h.state.sales[0].total,250);assert.equal(h.state.sales[0].fulfillmentStatus,'waiting_stock');
});
test('failed transaction keeps cart and never updates local sales or inventory',async()=>{
 const h=harness({fail:true});await assert.rejects(h.submit({}),/offline/);assert.equal(h.state.cart.length,2);assert.equal(h.state.sales.length,0);assert.equal(h.dbRows.get('products/p1').currentStock,10);assert.equal(h.stats().renders,0);
});
test('search caps DOM cards, more remains reachable and a new query resets the page',()=>{
 const rows=Array.from({length:100},(_,i)=>({docId:String(i),sku:String(i),initialized:true,name:'測試',variantImageUrls:['https://test/variant.jpg'],imageUrl:'https://test/main.jpg'}));const ctx={state:{posSearch:'測'},POS_PAGE_SIZE:24,lower:v=>String(v).toLowerCase(),catalogRowsInSkuOrder:()=>rows,catalogMatchesSearch:()=>true,safeUrl:v=>v||'',attr:v=>v,escapeHtml:v=>v,formatNumber:v=>v,money:v=>v};vm.createContext(ctx);vm.runInContext(code('productDisplayImage')+code('posSearchResultsHtml'),ctx);let html=ctx.posSearchResultsHtml();assert.equal((html.match(/data-action="cart-add"/g)||[]).length,24);assert.match(html,/pos-load-more/);assert.match(html,/variant.jpg/);ctx.state.posVisible=48;assert.equal((ctx.posSearchResultsHtml().match(/data-action="cart-add"/g)||[]).length,48);ctx.state.posSearch='另一個';assert.equal((ctx.posSearchResultsHtml().match(/data-action="cart-add"/g)||[]).length,24);
});
test('barcode and sales use the variant photo before parent and main photos',()=>{
 const barcode=fs.readFileSync('barcode-print.js','utf8');const start=barcode.indexOf('  function imageList('),end=barcode.indexOf('  function normalize(',start);const ctx={safeUrl:v=>/^https?:/.test(v||'')?v:''};vm.createContext(ctx);vm.runInContext(barcode.slice(start,end)+code('productDisplayImage'),ctx);for(const p of [{variantImageUrls:['https://test/variant'],parentImageUrls:['https://test/parent'],imageUrl:'https://test/main'},{parentImageUrls:['https://test/parent'],imageUrl:'https://test/main'},{imageUrls:['https://test/general'],imageUrl:'https://test/main'}])assert.equal(ctx.imageList(p)[0],ctx.productDisplayImage(p));
});
test('media status only fetches visible cards, caps concurrency at two and reuses cached receipts',async()=>{
 let observer,active=0,maxActive=0,requests=0;const finish=[];const cards=Array.from({length:24},(_,i)=>({dataset:{id:String(i)},isConnected:true}));const products=new Map(cards.map(c=>[c.dataset.id,{docId:c.dataset.id}]));const ctx={state:{view:'products',db:{}},Map,Date,Array,global:{IntersectionObserver:class{constructor(cb){this.cb=cb;observer=this;}observe(){}unobserve(){}disconnect(){}}},queryAll:()=>cards,catalogById:id=>products.get(id),refreshProductInlineMedia:()=>{},normalizeProductVideoRecords:v=>v,loadProductMediaReceipt:async p=>{requests++;active++;maxActive=Math.max(maxActive,active);await new Promise(r=>finish.push(r));active--;vm.runInContext(`productMediaCache.set('${p.docId}',{at:Date.now(),raw:{}})`,ctx);}};
 vm.createContext(ctx);const start=source.indexOf('  let productMediaObserver='),end=source.indexOf('  function productCreatedTime',start);vm.runInContext(source.slice(start,end),ctx);ctx.loadVisibleProductMediaPresence();assert.equal(requests,0);observer.cb(cards.slice(0,3).map(target=>({target,isIntersecting:true})));assert.equal(requests,2);finish.shift()();await new Promise(r=>setImmediate(r));assert.equal(requests,3);while(finish.length)finish.shift()();await new Promise(r=>setImmediate(r));assert.equal(maxActive,2);ctx.loadVisibleProductMediaPresence();observer.cb(cards.slice(0,3).map(target=>({target,isIntersecting:true})));assert.equal(requests,3);
});

test('live invoice checkout uses the same sale and verifies the production transport before committing',async()=>{
 const h=harness({retry:true});
 const storage=new Map();
 Object.assign(h.ctx,{window:h.ctx,global:h.ctx,invoiceSandbox:()=>false,
  crypto:{randomUUID:()=>'sale-with-invoice'},refreshInvoiceDetail:async()=>{},
  sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}});
 vm.runInContext(fs.readFileSync('operations-invoice-live.js','utf8'),h.ctx);
 const checkout={invoiceLive:'yes',invoiceBuyer:'',invoiceBuyerName:''};
 await assert.rejects(h.submit(checkout),/正式開票服務尚未啟用/);
 assert.equal(h.dbRows.get('products/p1').currentStock,10);
 assert.equal(h.stats().commits,0);
 h.dbRows.set('opsSettings/posInvoiceTransport',{environment:'production',enabled:true,availableUntil:Date.now()+120000});
 await h.submit(checkout);
 const sale=h.dbRows.get('sales/sale-with-invoice');
 assert.equal(sale.posInvoice.environment,'production');
 assert.equal(sale.invoicePending,true);assert.equal(sale.testInvoice,undefined);
 assert.equal(sale.total,250);assert.equal(h.dbRows.get('products/p1').currentStock,8);
 const issued={...sale,invoicePending:false,posInvoice:{...sale.posInvoice,state:'accepted',number:'AB00000001'}};
 const api=h.ctx.YouziPosInvoice;
 const correction=api.correction(issued,1,'','','更正');
 assert.equal(correction.posInvoice.action,'cancel');
 assert.equal(correction.posInvoice.number,issued.posInvoice.number);
 const allowance=api.allowance(issued,[{qty:1,lineAmount:100}],100,'return1');
 assert.equal(allowance.posInvoice.refund,100);
 assert.equal(allowance.posInvoice.returnId,'return1');
 assert.throws(()=>api.allowance({...issued,...allowance},[],100,'return2'),/回執/);
});

function enableInvoiceHarness(h) {
 const storage=new Map();
 Object.assign(h.ctx,{window:h.ctx,global:h.ctx,invoiceSandbox:()=>false,
   crypto:{randomUUID:()=>'invoice-sale'},refreshInvoiceDetail:async()=>{},
   sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}});
 vm.runInContext(fs.readFileSync('operations-invoice-live.js','utf8'),h.ctx);
 h.dbRows.set('opsSettings/posInvoiceTransport',{environment:'production',enabled:true,availableUntil:Date.now()+120000});
}
test('company checkout requires the UBN and name before the sale commits; personal ignores stale company fields',async()=>{
 const h=harness();enableInvoiceHarness(h);
 await assert.rejects(h.submit({invoiceMode:'company'}),/公司統編/);
 await assert.rejects(h.submit({invoiceMode:'company',invoiceBuyer:'12345678'}),/完整名稱/);
 assert.equal(h.stats().commits,0);
 await h.submit({invoiceMode:'company',invoiceBuyer:'12345678',invoiceBuyerName:'測試公司'});
 const company=h.dbRows.get('sales/invoice-sale').posInvoice;
 assert.equal(company.buyer,'12345678');assert.equal(company.buyerName,'測試公司');
 const other=harness();enableInvoiceHarness(other);
 await other.submit({invoiceMode:'personal',invoiceBuyer:'12345678',invoiceBuyerName:'舊抬頭'});
 assert.equal(other.dbRows.get('sales/invoice-sale').posInvoice.buyer,'0000000000');
});
test('correcting the product on an accepted invoice restores the wrong SKU and consumes the correct one',async()=>{
 const h=harness();enableInvoiceHarness(h);
 await h.submit({invoiceMode:'personal'});
 const sale=h.dbRows.get('sales/invoice-sale');
 Object.assign(sale,{invoicePending:false,posInvoice:{...sale.posInvoice,state:'accepted',number:'AB00000001'}});
 h.dbRows.set('products/p3',{internalSku:'103',internalName:'琴架',averageCost:25,currentStock:3});
 h.state.catalog=[{docId:'p3',sku:'103'}];
 const form={dataset:{id:'invoice-sale',invoiceRevision:'1'},paymentStatus:'paid',paymentMethod:'現金'};
 const rows=[{productId:'p1',replacementSku:'103',qty:2,unitPrice:115},{productId:'p2',qty:1,unitPrice:50}];
 Object.assign(h.ctx,{queryAll:()=>rows,query:(selector,row)=>({value:row[selector.split('"')[1]]||''}),
   productDisplayImage:()=>'',loadAll:async()=>{},restoreSaleItemToStock:(raw,item)=>({raw:{...raw,currentStock:raw.currentStock+item.qty},stock:raw.currentStock+item.qty}),
   YouziInventoryAverageCost:{snapshot:(raw,stock)=>({layers:[],inventoryValue:raw.averageCost*stock})}});
 vm.runInContext(code('saveSaleEdit'),h.ctx);
 await h.ctx.saveSaleEdit(form);
 const edited=h.dbRows.get('sales/invoice-sale');
 assert.deepEqual(Array.from(edited.items,x=>x.productId),['p3','p2']);
 assert.equal(edited.items[0].name,'琴架');assert.equal(edited.orderTotal,280);assert.equal(edited.total,280);
 assert.equal(h.dbRows.get('products/p1').currentStock,10);assert.equal(h.dbRows.get('products/p3').currentStock,1);
 assert.equal(edited.posInvoice.action,'cancel');assert.equal(edited.posInvoice.number,'AB00000001');
 await assert.rejects(h.ctx.saveSaleEdit(form),/原單|回執/);
 assert.equal(h.dbRows.get('products/p1').currentStock,10);
});

function setupCollect(h){
 Object.assign(h.ctx,{loadAll:async()=>{},money:v=>String(v),dateFrom:v=>new Date(v)});
 vm.runInContext(code('saveReceivablePayment')+'\n'+code('savePreorderFulfillment'),h.ctx);
 return amount=>h.ctx.saveReceivablePayment({dataset:{id:h.state.receivables[0].id},paidAt:'2026-12-19T13:30',amount,paymentMethod:'轉帳'});
}
test('one installment sale, first payment, partial collection and settlement remain linked during retries',async()=>{
 const h=harness({retry:true}),collect=setupCollect(h);
 await h.submit({customerId:'c1',orderType:'installment',paymentStatus:'partial',discount:'10',receivedAmount:'40',pointsToRedeem:20,earnPointsEnabled:'true'});
 const sale=h.state.sales[0],ar=h.state.receivables[0],getAR=()=>h.dbRows.get('receivables/'+ar.id),getSale=()=>h.dbRows.get('sales/'+sale.id);
 assert.equal(sale.saleType,'sale');assert.equal(sale.installment,true);assert.equal(ar.installment,true);
 assert.equal(sale.fulfillmentStatus,'delivered');assert.equal(sale.paymentStatus,'partial');
 assert.equal(ar.saleId,sale.id);assert.equal(ar.customerId,'c1');
 assert.equal(sale.total,240);assert.equal(sale.receivedAmount,40);assert.equal(ar.outstandingAmount,200);
 assert.equal(h.state.receivablePayments.length,1);assert.equal(h.state.receivablePayments[0].receivableId,ar.id);
 assert.equal(h.state.receivablePayments[0].amount,40);assert.match(h.state.receivablePayments[0].note,/分期首款/);
 assert.equal(h.dbRows.get('products/p1').currentStock,8);
 await collect(50);assert.equal(getAR().outstandingAmount,150);assert.equal(getSale().receivedAmount,90);
 await assert.rejects(collect(151),/超過/);await assert.rejects(collect(0.5),/整數/);
 await collect(150);assert.equal(getAR().outstandingAmount,0);assert.equal(getAR().status,'paid');assert.equal(getSale().paymentStatus,'paid');
 await assert.rejects(collect(1),/超過/);
 assert.equal(getSale().total,240);assert.equal(getSale().soldAt,sale.soldAt);
 assert.equal(h.dbRows.get('products/p1').currentStock,8);assert.equal(h.dbRows.get('customers/c1').pointBalance,100);
 const rows=prefix=>Array.from(h.dbRows).filter(([k])=>k.startsWith(prefix+'/'));
 assert.equal(rows('points').length,0);assert.equal(rows('sales').length,1);assert.equal(rows('inventory').length,2);
 assert.equal(rows('receivables').length,1);assert.equal(rows('receivablePayments').length,3);
 assert.equal(rows('receivablePayments').reduce((a,[,p])=>a+p.amount,0),240);
});
test('an explicit zero opens the full balance, a paid-in-full installment opens no debt',async()=>{
 for(const receivedAmount of [0,250]){
  const h=harness();await h.submit({customerId:'c1',orderType:'installment',receivedAmount});
  assert.equal(h.state.receivables.length,receivedAmount?0:1);
  assert.equal(h.state.sales[0].paymentStatus,receivedAmount?'paid':'unpaid');
  if(!receivedAmount)assert.equal(h.state.receivables[0].outstandingAmount,250);
  assert.equal(h.state.receivablePayments.length,receivedAmount?1:0);
 }
});
test('invalid receipts, non-members and stale totals never write inventory or sales',async()=>{
 for(const args of [{receivedAmount:''},{receivedAmount:-1},{receivedAmount:251},{receivedAmount:'a'},{receivedAmount:'20.5'},{customerId:''},{customerId:'missing'},{discount:251},{reviewTotal:290},{enabled:false},{customerType:'general'}]){
  const h=harness();
  h.state.checkoutOrderType='installment';
  if('enabled' in args||'customerType' in args)Object.assign(h.dbRows.get('customers/c1'),args);
  await assert.rejects(h.submit({customerId:'c1',orderType:'installment',receivedAmount:25,...args}));
  assert.equal(h.stats().commits,0);assert.equal(h.state.cart.length,2);assert.equal(h.dbRows.get('products/p1').currentStock,10);
 }
});
test('collecting a preorder never delivers it, handing it over cannot re-collect or deduct twice',async()=>{
 const h=harness(),collect=setupCollect(h);
 await h.submit({customerId:'c1',orderType:'preorder',receivedAmount:50});
 const id=h.state.sales[0].id;
 await collect(200);
 assert.equal(h.dbRows.get('sales/'+id).fulfillmentStatus,'waiting_stock');
 assert.equal(h.dbRows.get('products/p1').currentStock,10);
 const deliver=()=>h.ctx.savePreorderFulfillment({dataset:{id},deliveredAt:new Date(Date.now()+60000).toISOString()});
 await deliver();assert.equal(h.dbRows.get('sales/'+id).receivedAmount,250);
 await assert.rejects(deliver(),/已完成交貨/);
 assert.equal(h.dbRows.get('products/p1').currentStock,8);
});
function desktopHarness(opts){
 const {JSDOM}=require('jsdom'),h=harness(opts),ctx=h.ctx;
 const dom=new JSDOM('<div class="ops-v8-sales-page"><form id="checkoutFormInline"><input name="orderType" value="sale"><input name="paymentMethod" value="轉帳"><input name="paymentStatus" value="paid"><input name="discount" value="10"><button type="button">僅結帳</button></form></div>');
 const w=dom.window,form=w.document.querySelector('form'),errors=[];
 Object.assign(ctx,{FormData:w.FormData,global:{matchMedia:()=>({matches:true})},selectedCustomer:()=>null,query:(s,p)=>p.querySelector(s),byId:id=>w.document.getElementById(id),
   toast:(...a)=>errors.push(a),errorMessage:e=>e.message,attr:String,openDrawer:()=>assert.fail('unexpected drawer')});
 Object.assign(h.state,{checkoutInvoiceMode:'company',checkoutOrderType:'sale',checkoutInvoiceBuyer:'11111111',checkoutInvoiceName:'old'});
 vm.runInContext(['desktopSalesCheckout','openDesktopCheckoutReview','handleSubmit'].map(code).join('\n'),ctx);
 return {...h,form,errors,close:()=>w.close()};
}
test('direct checkout commits once without issuing an invoice, review or success popup',async t=>{
 const h=desktopHarness({retry:true});t.after(h.close);
 const first=h.ctx.openDesktopCheckoutReview('none');
 assert.equal(h.form.parentElement.inert,true);assert.equal(h.state.processingPayment,true);
 await h.ctx.openDesktopCheckoutReview('none');await first;
 assert.deepEqual(h.errors,[]);assert.equal(h.stats().commits,1);assert.equal(h.state.sales.length,1);
 assert.equal(h.state.sales[0].total,240);assert.equal(h.state.sales[0].paymentMethod,'轉帳');
 assert.equal(h.state.sales[0].receivedAmount,240);assert.equal(h.state.sales[0].posInvoice,undefined);
 assert.equal(h.state.sales[0].testInvoice,undefined);assert.equal(h.state.sales[0].invoicePending,undefined);
 assert.equal(h.state.inventory.length,2);assert.equal(h.state.cart.length,0);assert.match(h.state.lastCheckoutNote,/已結帳/);
 assert.equal(h.state.processingPayment,false);
});
test('unexpected enter, wrong total, or connection failure never silently clears the cart',async t=>{
 const h=desktopHarness({fail:true});t.after(h.close);
 await h.ctx.handleSubmit(h.form);assert.equal(h.stats().reads,0);
 assert.match(h.errors.pop()[1],/請點選/);
 h.state.checkoutInvoiceMode='none';await h.ctx.handleSubmit(h.form,249);assert.match(h.errors.pop()[1],/總額已變更/);
 await h.ctx.openDesktopCheckoutReview('none');assert.match(h.errors.pop()[1],/offline/);
 assert.equal(h.state.cart.length,2);assert.equal(h.state.sales.length,0);
 assert.equal(h.state.processingPayment,false);assert.equal(h.form.parentElement.inert,false);
});
test('an invoice cannot be stored on a carrier and donated at the same time', async()=>{
 const h=harness();await assert.rejects(h.submit({invoiceMode:'personal',invoiceCarrier:'/ABC1234',invoiceDonation:'1234'}),/擇一/);
 assert.equal(h.stats().reads,0);assert.equal(h.stats().commits,0);
});

test('Culture Points sale records the full receipt once, exports the method and defaults the next checkout to cash',async()=>{
 const h=harness({retry:true});
 h.state.checkoutPaymentMethod='文化幣';
 await h.submit({paymentMethod:'文化幣'});
 const sale=h.dbRows.get('sales/'+h.state.sales[0].id);
 assert.equal(sale.paymentMethod,'文化幣');
 assert.equal(sale.total,250);assert.equal(sale.receivedAmount,250);
 assert.equal(h.stats().commits,1);assert.equal(h.state.sales.length,1);
 assert.equal(h.state.checkoutPaymentMethod,'現金');
 let csv;
 Object.assign(h.state,{incomes:[],expenses:[]});
 Object.assign(h.ctx,{rangeRows:rows=>rows,dateText:()=>'',dateTimeText:()=>'',downloadBlob:(_,text)=>{csv=text;}});
 vm.runInContext(['csvCell','exportFinance'].map(code).join('\n'),h.ctx);
 h.ctx.exportFinance();
 assert.match(csv,/"現場銷售","[^"]+","250","80","文化幣"/);
});
