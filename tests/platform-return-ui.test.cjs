'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('operations-phase1.js','utf8');
const start=source.indexOf('async function savePlatformReturn(');
const end=source.indexOf('function renderSync()',start);
assert(start>=0&&end>start);
function setup(extra={}) {
 const order={id:'o',productId:'p',quantity:2,costTotal:60,inventoryApplied:true,processingStatus:'manual-return-review',...extra};
 const rows=new Map([['orders/o',order],['products/p',{currentStock:8}]]);
 let counter=0,serial=Promise.resolve();const sync=[];
 const db={collection:name=>({doc:id=>({path:name+'/'+(id||++counter)})}),runTransaction(fn){const result=serial.then(async()=>{const writes=[];await fn({get:async ref=>({exists:rows.has(ref.path),data:()=>({...rows.get(ref.path)})}),set:(ref,data)=>writes.push(()=>rows.set(ref.path,{...rows.get(ref.path),...data}))});writes.forEach(fn=>fn());});serial=result.catch(()=>{});return result;}};
 const ctx={state:{db,platformOrders:[{...order}]},COLLECTIONS:{platformOrders:'orders',products:'products',inventory:'inventory'},FormData:class{constructor(form){this.form=form;}get(k){return this.form[k];}},clean:v=>String(v??'').trim(),serverTimestamp:()=>1,userLabel:()=> 'test',VERSION:'test',global:{YouziInventoryAverageCost:{snapshot:()=>({layers:[],averageCost:30,inventoryValue:300,costIncomplete:false})}},queueInventorySyncInTransaction(){},platformReturnDispositionLabel:v=>v,writeAudit:async()=>{},closeDrawer(){},toast(){},loadAll:async()=>{},openPlatformOrderDetail(){},platformOrderGroupKey:()=> 'o'};
 vm.runInNewContext(source.slice(start,end),ctx);
 ctx.queueInventorySyncInTransaction=(...args)=>sync.push(args.slice(1));
 return {rows,sync,save:(disposition,quantity=2)=>ctx.savePlatformReturn({dataset:{id:'o'},disposition,quantity})};
}
test('waiting for physical receipt never increases sellable inventory',async()=>{const x=setup();await x.save('waiting');assert.equal(x.rows.get('products/p').currentStock,8);assert.equal(x.rows.get('orders/o').returnHandlingStatus,'waiting-return');});
test('two stale manual return submissions restock only once',async()=>{const x=setup();const results=await Promise.allSettled([x.save('restock'),x.save('restock')]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(x.rows.get('products/p').currentStock,10);await assert.rejects(x.save('waiting'));});
test('unknown cancellation cannot be converted to waiting and bypass review',async()=>{const x=setup({processingStatus:'cancellation-review'});await assert.rejects(x.save('waiting'));await assert.rejects(x.save('restock'));assert.equal(x.rows.get('products/p').currentStock,8);});
test('manual receipt cannot restock quantities already cancelled automatically',async()=>{const x=setup({cancellationRestockedQuantity:1});await assert.rejects(x.save('restock',2));await x.save('restock',1);assert.equal(x.rows.get('products/p').currentStock,9);});

test('ordinary deducted order can be returned and queues restored stock',async()=>{
 const x=setup({processingStatus:'inventory-applied',sku:'SKU'});
 await x.save('restock');
 assert.equal(x.rows.get('products/p').currentStock,10);
 assert.equal(x.rows.get('orders/o').returnHandlingStatus,'completed');
 assert.equal(x.rows.get('orders/o').processingStatus,'return-processed');
 assert.equal(x.sync.length,1);
 assert.deepEqual(x.sync[0],['p','SKU',10,'platformReturn']);
});

test('return list renders with rows and normal orders expose manual return',()=>{
 const row={id:'o',platform:'MOMO',productId:'p',quantity:2,inventoryApplied:true,orderedAt:'2026-10-09',externalOrderNo:'O1',productName:'Sample'};
 const ctx={state:{platformOrders:[row],platformOrderIssueFilter:'returns',platformOrderPlatform:'all',platformOrderSearch:'',platformSyncRuns:[],platformOrderMonth:'2026-10',platformOrderRange:'all'},clean:v=>String(v??'').trim(),lower:v=>String(v??'').toLowerCase(),platformOrderSkipsInventory:()=>false,platformOrderBounds:()=>({}),platformReturnRows:r=>r,visiblePlatformOrders:r=>r,platformOrderIsEffective:()=>false,dateFrom:v=>v?new Date(v):null,platformFeeMetrics:()=>({perRow:new Map()}),sum:(r,f)=>r.reduce((a,x)=>a+Number(f(x)||0),0),platformOrderGroupKey:r=>r.externalOrderNo,platformOrderFirstDate:r=>r[0].orderedAt,dateText:()=> '2026-10-09',attr:String,escapeHtml:String,platformOrderDateKey:()=> '2026-10-09',todayDateKey:()=> '2026-10-09',formatNumber:String,money:String,statusTag:String,platformOrderGross:()=>100,platformOrderCost:()=>30,platformOrderPlacedAtText:()=> '2026-10-09',kpi:()=>'',emptyHtml:()=>''};
 ctx.platformOrderIsCancelledState=()=>false;
 ctx.platformOrderIsCustomerCancelled=()=>false;
 ctx.platformOrderListRows=rows=>rows;
 vm.runInNewContext(source.slice(source.indexOf('function platformOrderCanReturn('),source.indexOf('function openPlatformOrderReturn(')),ctx);
 vm.runInNewContext(source.slice(source.indexOf('function renderSync(){'),source.indexOf('  function renderConnection(){')),ctx);
 const html=ctx.renderSync();assert.match(html,/退貨待處理/);assert.match(html,/platform-order-return/);
 assert.equal(ctx.platformOrderCanReturn({...row,returnHandlingStatus:'completed'}),false);
 assert.equal(ctx.platformOrderCanReturn({...row,inventoryApplied:false}),false);
 assert.equal(ctx.platformOrderCanReturn({...row,processingStatus:'cancellation-review'}),false);
 ctx.state.platformOrderIssueFilter='all';ctx.platformOrderIsCustomerCancelled=()=>true;ctx.platformOrderIsCancelledState=()=>true;
 const cancelled=ctx.renderSync();assert.match(cancelled,/客戶取消/);assert.doesNotMatch(cancelled,/data-action="platform-order-return"/);assert.match(cancelled,/<td class="num">0<\/td>/);
});

test('confirmed unshipped cancellations remain visible but never count as effective sales',()=>{
 const ctx={clean:v=>String(v||''),platformOrderHasFulfillment:r=>r.shipmentConfirmed===true,platformOrderIsCancelledState:r=>['ignored-cancelled','inventory-reversed'].includes(r.processingStatus),platformOrderHasReliableOrderDate:r=>!!r.orderedAt,dedupePlatformOrders:r=>r,platformOrderIsHidden:r=>r.processingStatus!=='inventory-applied',platformOrderHasReturn:r=>r.processingStatus==='manual-return-review'};
 vm.runInNewContext(source.slice(source.indexOf('function platformOrderIsCustomerCancelled('),source.indexOf('function platformOrderNeedsAttention(')),ctx);
 const active={id:'active',processingStatus:'inventory-applied',orderedAt:'2026-10-09'};
 const cancelled={id:'cancelled',processingStatus:'inventory-reversed',orderedAt:'2026-10-09',reversalApplied:true};
 const beforeSync={...cancelled,id:'never-deducted',processingStatus:'ignored-cancelled'};
 const shipped={...cancelled,id:'shipped',shipmentConfirmed:true};
 const pending={...cancelled,id:'pending',processingStatus:'cancellation-review'};
 assert.deepEqual(Array.from(ctx.platformOrderListRows([active,cancelled,beforeSync,shipped,pending]),r=>r.id),['active','cancelled','never-deducted']);
 assert.equal(ctx.platformOrderIsEffective(cancelled),false);assert.equal(ctx.platformOrderIsEffective(beforeSync),false);
});

function orderDesk(...changes){
 const {JSDOM}=require('jsdom');
 const rows=changes.map((patch,i)=>({platform:'EasyStore',externalOrderNo:'#123',externalOrderId:'00042',
   id:'line'+i,sku:'sku'+i,quantity:1,unitPrice:250,productId:'product'+i,productName:'商品'+i,
   inventoryApplied:true,processingStatus:'inventory-applied',orderDateSource:'easystore-created-at',
   orderedAt:'2027-01-02',customerName:'買家甲',...patch}));
 const calls=[],warnings=[];
 const host={available:()=>true,statusText:()=>'主機離線',openOrder:id=>calls.push(id)};
 const ctx={window:{YouziShippingInvoice:host},DEFAULT_PLATFORM_FEE_SETTINGS:{},
   state:{platformOrders:rows,platformOrderIssueFilter:'all',platformOrderPlatform:'all',platformOrderSearch:'',
     platformSyncRuns:[],platformOrderMonth:'2027-01',platformOrderRange:'all',platformFeeSettings:{}},
   clean:v=>String(v??'').trim(),lower:v=>String(v??'').toLowerCase(),dateFrom:v=>v?new Date(v):null,
   platformOrderBounds:()=>({}),dateText:()=> '2027-01-02',dateTimeText:String,platformOrderDateKey:()=> '2027-01-02',
   todayDateKey:()=> '2027-01-02',sum:(r,f)=>r.reduce((a,x)=>a+Number(f(x)||0),0),money:String,
   attr:String,escapeHtml:String,formatNumber:String,statusTag:String,kpi:()=>'',emptyHtml:()=>'',
   openDrawer:(title,subtitle,html)=>{ctx.drawer={title,subtitle,body:JSDOM.fragment(html),centered:false}},
   openInvoiceWindow:(title,subtitle,html)=>{ctx.drawer={title,subtitle,body:JSDOM.fragment(html),centered:true}},
   closeDrawer:()=>{ctx.drawer.closed=true},
   toast:(title,message)=>warnings.push(message)};
 const handlers=source.slice(source.indexOf('  function handleAction('),source.indexOf('  async function handleSubmit('));
 vm.runInNewContext([source.slice(source.indexOf('function platformOrderGross('),start),
   source.slice(source.indexOf('function renderSync(){'),source.indexOf('  function renderConnection(){')),handlers].join('\n'),ctx);
 const key=ctx.platformOrderGroupKey(rows[0]);
 const act=button=>ctx.handleAction(button.dataset.action,button);
 const open=()=>ctx.handleAction('platform-order-return',{dataset:{key,orderId:ctx.platformOrderInvoiceId(rows)}});
 return {ctx,host,rows,key,calls,warnings,act,open,view:()=>JSDOM.fragment(ctx.renderSync())};
}

test('overview has one combined return entry, separate from viewing the order',()=>{
 const {ctx,view,act,calls,open}=orderDesk({});
 const list=view(),entries=list.querySelectorAll('[data-action="platform-order-return"]');
 assert.equal(entries.length,1);assert.equal(entries[0].dataset.orderId,'00042');
 assert.match(entries[0].textContent,/發票與退貨/);
 assert.equal(list.querySelector('[data-action="order-invoice-return"]'),null);
 act(entries[0]);
 assert.equal(ctx.drawer.centered,true);
 assert.equal(ctx.drawer.title,'發票與退貨');assert.match(ctx.drawer.subtitle,/#123/);
 const {body}=ctx.drawer;
 assert.match(body.textContent,/買家甲/);assert.match(body.textContent,/不會自動退款/);
 assert.equal(body.querySelector('form'),null);
 assert.deepEqual(calls,[]);
 assert.equal(body.querySelector('[data-action="order-invoice-return"]').textContent,'查看發票與折讓');
 act(body.querySelector('[data-action="order-invoice-return"]'));
 assert.deepEqual(calls,['00042']);assert.equal(ctx.drawer.closed,true);
 open();act(ctx.drawer.body.querySelector('[data-action="platform-return-open"]'));
 assert.equal(ctx.drawer.centered,true);
 assert.equal(ctx.drawer.body.querySelector('#platformReturnForm').dataset.id,'line0');
 act(ctx.drawer.body.querySelector('[data-action="platform-order-detail"]'));
 assert.equal(ctx.drawer.centered,true);
 assert.ok(ctx.drawer.body.querySelector('.ops-order-return-window [data-action="drawer-close"]'));
 assert.deepEqual(calls,['00042']);
 act(list.querySelector('[data-action="platform-order-detail"]'));
 assert.equal(ctx.drawer.centered,false);
 assert.ok(ctx.drawer.body.querySelector('[data-action="order-invoice-return"]'));
});

test('one stock state per item, all items shown, one pair of actions and a single order total',()=>{
 const {view}=orderDesk({},{returnInventoryApplied:true},{},{},{});
 const table=view().querySelector('.ops-platform-orders-table'),rows=table.querySelectorAll('tbody tr');
 assert.equal(rows.length,1);
 const lines=rows[0].querySelectorAll('.ops-order-product-line');
 assert.equal(lines.length,5);
 assert.match(lines[0].firstElementChild.textContent,/已扣中央庫存/);
 assert.match(lines[1].firstElementChild.textContent,/退貨已回補庫存/);
 assert.match(lines[4].lastElementChild.textContent,/商品4/);
 assert.deepEqual([...rows[0].querySelectorAll('.ops-order-row-actions button')].map(b=>b.textContent),['查看','發票與退貨']);
 assert.equal(rows[0].children[5].textContent,'1250');
});

test('invoice lookup checks every source row including conflicting hidden SKU duplicates and stale buttons',()=>{
 const {ctx,rows,open,act,warnings,calls,key,view}=orderDesk({});
 const idOf=ctx.platformOrderInvoiceId;
 assert.equal(idOf([]),'');
 for(const externalOrderId of ['','12x','1'.repeat(27)])assert.equal(idOf([{...rows[0],externalOrderId}]),'');
 assert.equal(idOf([rows[0],{...rows[0],platform:'MOMO'}]),'');
 open();const check=ctx.drawer.body.querySelector('[data-action="order-invoice-return"]');
 rows.push({...rows[0],id:'duplicate',externalOrderId:'00043'});
 const listAction=view().querySelector('[data-action="platform-order-return"]');
 assert.equal(listAction.dataset.orderId,'');assert.equal(listAction.textContent,'退貨');
 act(check);
 ctx.handleAction('platform-order-return',{dataset:{key,orderId:'00042'}});
 assert.equal(warnings.length,2);
 ctx.openPlatformOrderDetail(key);
 assert.equal(ctx.drawer.body.querySelector('[data-action="order-invoice-return"]'),null);
 assert.match(ctx.drawer.body.textContent,/無法核對/);
 rows.pop();rows[0].externalOrderId='00043';act(check);
 assert.equal(warnings.length,3);assert.deepEqual(calls,[]);
});

test('a filtered item cannot select the wrong invoice and archived orders expose only the original invoice',()=>{
 const {ctx,view,act,calls}=orderDesk({},{externalOrderId:'00088'});
 ctx.state.platformOrderSearch='sku0';
 const filtered=view().querySelector('[data-action="platform-order-return"]');
 assert.equal(filtered.dataset.orderId,'');
 act(filtered);assert.equal(ctx.drawer.body.querySelector('[data-action="order-invoice-return"]'),null);
 assert.deepEqual(calls,[]);
 const archived=orderDesk({returnQueueArchived:true,processingStatus:'manual-return-review',orderedAt:''});
 Object.assign(archived.ctx.state,{platformOrderIssueFilter:'returns',platformReturnArchiveView:true});
 archived.act(archived.view().querySelector('[data-action="platform-order-return"]'));
 const body=archived.ctx.drawer.body;
 assert.equal(body.querySelector('[data-action="platform-return-open"]'),null);
 archived.act(body.querySelector('[data-action="order-invoice-return"]'));
 assert.deepEqual(archived.calls,['00042']);
});

test('disconnected or unavailable invoice service leaves merchandise handling independent',()=>{
 const {ctx,host,open,act,calls,warnings}=orderDesk({});
 open();const body=ctx.drawer.body,check=body.querySelector('[data-action="order-invoice-return"]');
 host.available=()=>false;act(check);assert.match(warnings[0],/離線/);
 assert.ok(!ctx.drawer.closed);
 delete ctx.window.YouziShippingInvoice;act(check);assert.match(warnings[1],/尚未就緒/);
 assert.deepEqual(calls,[]);assert.equal(ctx.drawer.body,body);
 act(body.querySelector('[data-action="platform-return-open"]'));
 assert.ok(ctx.drawer.body.querySelector('#platformReturnForm'));
});

test('cancelled, archived or already received lines cannot restock again, but retain invoice lookup',()=>{
 for(const patch of [{processingStatus:'ignored-cancelled'},{returnQueueArchived:true},{inventoryApplied:false},
    {returnHandlingStatus:'completed',processingStatus:'return-processed'},{returnInventoryApplied:true},
    {returnedReceivedAt:'2027-01-02'},{processingStatus:'return-processed'},{cancellationRestockedQuantity:1}]){
   const {ctx,open,act,calls,rows,key}=orderDesk(patch);
   open();
   assert.equal(ctx.drawer.body.querySelector('[data-action="platform-return-open"]'),null);
   assert.equal(ctx.platformOrderCanReturn(rows[0]),false);
   ctx.openPlatformOrderDetail(key);
   act(ctx.drawer.body.querySelector('[data-action="order-invoice-return"]'));
   assert.deepEqual(calls,['00042']);
 }
});

test('only eligible merchandise remains actionable and other platforms retain direct single-line returns',()=>{
 const {ctx,open,act,rows}=orderDesk({returnHandlingStatus:'completed'},{},{returnQueueArchived:true});
 open();
 const actions=ctx.drawer.body.querySelectorAll('[data-action="platform-return-open"]');
 assert.deepEqual([...actions].map(b=>b.dataset.id),['line1']);
 rows[1].returnHandlingStatus='completed';act(actions[0]);
 assert.equal(ctx.drawer.body.querySelector('#platformReturnForm'),null);
 const other=orderDesk({platform:'MOMO'});
 other.open();assert.ok(other.ctx.drawer.body.querySelector('#platformReturnForm'));
 assert.equal(other.ctx.drawer.centered,true);
 assert.match(other.ctx.drawer.body.textContent,/發票作廢與折讓由平台辦理/);
 assert.equal(other.ctx.drawer.body.querySelector('[data-action="order-invoice-return"]'),null);
});
