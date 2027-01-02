'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const fs=require('node:fs');
const read=f=>fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const src=read('operations-phase1.js');
function block(a,b){
  const start=src.indexOf(a),end=src.indexOf(b,start+1);
  assert.ok(start>=0&&end>start,a);
  return src.slice(start,end);
}
const core=['clean','money','sum','formatNumber','setText','query','queryAll','attr','html','byId','isCompactMobile'].map(n=>block('  function '+n+'(','\n')).join('\n')+
  block('  function escapeHtml(','  function attr(')+block('  function enhanceMobileNumberInputs(','  function recentActivity(')+
  block('  function openDrawer(','  function closeDrawer(')+block('  function closeDrawer(','\n')+'\n'+block('  function openInvoiceWindow(','  async function loadInvoiceCounter(')+
  block('  function returnedQtyForItem(','  function returnLedgerVersion(')+block('  function handleAction(','  async function handleSubmit(');
const markup=read('operations-hub.html').split('<aside class="ops-drawer"')[1].split('</aside>')[0];
function mock(){
  const dom=new JSDOM('<div id="opsDrawerBackdrop"></div><aside class="ops-drawer"'+markup+'</aside>',{runScripts:'outside-only'});
  const w=dom.window;
  w.state={sales:[{id:'s',saleNo:'TEST',items:[{name:'A & B',qty:3,lineTotal:300,productId:'p1'},{name:'C',qty:1,lineTotal:100,productId:'p2'}],total:360,subtotal:400,returnedAmount:90,
    posInvoice:{state:'accepted',environment:'production',revision:2,action:'allowance',number:'ZZ12345678',printFormats:['thermal']}}],
    customers:[],salesReturns:[{saleId:'s',items:[{productId:'p1',qty:1}],refundAmount:90}]};
  w.eval('var global=window;\n'+core);
  return w;
}
test('invoice details show the return action and keep corrections separate',()=>{
  const w=mock(),sale=w.state.sales[0],d=w.document;
  w.invoiceDetail(sale);
  assert.match(d.body.textContent,/查看發票/);
  assert.doesNotMatch(d.body.textContent,/更新回執|熱感|改商品/);
  assert.ok(d.querySelector('[data-action="sale-return"]'));
  sale.returnedAmount=0; sale.posInvoice.action='issue'; w.invoiceDetail(sale);
  assert.ok(d.querySelector('[data-action="invoice-only-void"]'));
  assert.equal(d.querySelector('[data-action="invoice-test-amount"]'),null);
  sale.invoicePending=true; w.invoiceDetail(sale);
  assert.equal(d.querySelector('[data-action="sale-return"],[data-action="invoice-preview"],#invoiceCorrectionForm'),null);
  sale.invoicePending=false;sale.returnedAmount=sale.total; w.invoiceDetail(sale);
  assert.equal(d.querySelector('[data-action="sale-return"]'),null);
});
test('an accepted sale offers just return and void before the collapsed item list, print and status controls',t=>{
  const w=mock(),d=w.document,sale=w.state.sales[0];
  t.after(()=>w.close());
  Object.assign(sale,{returnedAmount:0,invoicePending:false,saleType:'sale',status:'completed',paymentStatus:'paid'});
  Object.assign(sale.posInvoice,{action:'issue',revision:1,printFormats:['thermal','a4']});
  w.state.salesReturns=[];
  w.invoiceDetail(sale);
  const panel=d.querySelector('#opsDrawerBody .pos-invoice'),more=panel.querySelector('details');
  const main=[...panel.querySelectorAll('button')].filter(b=>!b.closest('details'));
  assert.deepEqual(main.map(b=>b.querySelector('b').textContent),['退貨／折讓','作廢發票']);
  assert.match(main[0].textContent,/全部或部分/);assert.match(main[1].textContent,/整張作廢，不重開/);
  assert.match(panel.querySelector(':scope > .pos-ticket').textContent,/ZZ12345678.*NT\$ 360/);
  assert.equal(more.open,false);assert.equal(more.querySelector('summary').textContent,'明細與列印');
  assert.ok(more.previousElementSibling.classList.contains('pos-choice'));
  assert.match(more.textContent,/A & B.*折扣與折抵.*NT\$ 40/);
  assert.equal(more.querySelectorAll('[data-action="invoice-preview"]').length,2);
  assert.equal(more.querySelectorAll('[data-action="invoice-proof"]').length,2);
  assert.ok(more.querySelector('[data-action="invoice-test-refresh"]'));
  w.handleAction(main[0].dataset.action,main[0]);
  const form=d.querySelector('#saleReturnForm');
  assert.equal(form.querySelector('[data-fill="all"]').textContent,'全部退貨');
  assert.equal(form.querySelector('[data-fill="none"]').textContent,'清空數量');
  assert.match(form.textContent,/部分退貨/);
  assert.equal(form.querySelector('#returnRefundAmount').textContent,'NT$ 360');
  assert.equal(form.checkValidity(),false);
  w.invoiceDetail(sale);
  const cancel=d.querySelector('[data-action="invoice-only-void"]');
  w.handleAction(cancel.dataset.action,cancel);
  const voidForm=d.querySelector('#posVoidForm');
  assert.match(voidForm.textContent,/整張作廢，不重開/);
  assert.ok(voidForm.elements.voidReason.required&&voidForm.elements.paperCollected.required);
  assert.equal(voidForm.elements.cancelSale.checked,false);assert.equal(d.querySelector('#voidStocks').hidden,true);
  assert.equal(voidForm.checkValidity(),false);
});
test('remaining quantities, full, partial, invalid, consent and cancelled review',async()=>{
  const w=mock(),d=w.document;
  w.openSaleReturn('s');
  const form=d.querySelector('form'),inputs=[...form.querySelectorAll('[name="qty"]')];
  const click=sel=>w.handleAction('return-qty',form.querySelector(sel));
  assert.deepEqual(inputs.map(i=>i.value),['2','1']);
  assert.equal(d.querySelector('#returnRefundAmount').textContent,'NT$ 270');
  assert.equal(form.querySelector('[name="note"]'),null);
  click('[data-step="-1"]'); assert.equal(inputs[0].value,'1');
  assert.equal(d.querySelector('#returnRefundAmount').textContent,'NT$ 180');
  click('[data-step="1"]');assert.equal(inputs[0].value,'2');
  click('[data-fill="none"]');assert.ok(form.querySelector('[type="submit"]').disabled);
  click('[data-fill="all"]'); inputs[0].value='3';assert.equal(w.returnPreview(form).valid,false);
  inputs[0].value='1';inputs[1].value='0';assert.equal(w.returnPreview(form).refund,90);
  assert.equal(form.checkValidity(),false);
  form.elements.invoiceAgreed.checked=true;form.elements.invoiceEvidence.value='簽單 5';assert.ok(form.checkValidity());
  let count=0;
  w.confirmAction=async(title,msg)=>{assert.match(msg,/A & B × 1/);assert.match(msg,/90/);return false};
  w.saveSaleReturn=()=>count++;await w.confirmSaleReturn(form);assert.equal(count,0);
  w.confirmAction=async()=>true;await w.confirmSaleReturn(form);assert.equal(count,1);
});
test('preview reads only the marked PDF copy and never claims the original',async()=>{
  const w=mock();const docs=[];
  const ref={collection:()=>({doc:key=>key})};
  w.open=()=>({location:{replace(){}},close(){}});
  w.URL.createObjectURL=()=> 'blob:mock';w.setTimeout=()=>{};
  w.state.db={runTransaction:fn=>fn({get:async key=>{
    if(key===ref)return {data:()=>({...w.state.sales[0],invoicePending:false})};
    docs.push(key);return {exists:true,data:()=>({number:'ZZ12345678',layout:'thermal',pdf:{toUint8Array:()=>new Uint8Array()}})};
  }})};
  await w.openInvoiceProof('s','thermal',ref,{number:'ZZ12345678',revision:2},true);
  assert.deepEqual(docs,['ZZ12345678-thermal-copy']);
});
test('correction requests cancellation first, return creates an allowance, both wait for acceptance',()=>{
  const w=mock(),sale=w.state.sales[0];
  w.eval(read('operations-invoice-live.js'));
  const pos=w.YouziPosInvoice;
  assert.throws(()=>pos.correction(sale,2,'','','test'),/異動/);
  sale.returnedAmount=0;sale.posInvoice.action='issue';
  const correction=pos.correction(sale,2,'','','test');
  assert.equal(correction.posInvoice.action,'cancel');
  assert.equal(correction.invoicePending,true);
  const credit=pos.allowance(sale,[{qty:1}],90,'test');
  assert.equal(credit.posInvoice.action,'allowance');
  assert.equal(credit.posInvoice.number,sale.posInvoice.number);
  assert.equal(credit.invoicePending,true);
  assert.equal(sale.posInvoice.state,'accepted');
});

test('opt into cancelling the sale, default to full stock, cancel one, split one and never request reissue',async()=>{
  const w=mock(),sale=w.state.sales[0],d=w.document;
  Object.assign(sale,{returnedAmount:0,invoicePending:false,saleType:'sale',status:'completed',paymentStatus:'paid',
    items:Array.from({length:5},(_,i)=>({name:'P'+i,qty:i+1,productId:'p'+i,lineTotal:24}))});
  Object.assign(sale.posInvoice,{action:'issue',revision:1});
  w.invoiceDetail(sale);
  assert.ok(d.querySelector('#opsDrawer.pos-window'));
  w.showVoidSale('s');
  const form=d.querySelector('#posVoidForm');
  assert.equal(form.elements.cancelSale.checked,false);
  form.elements.cancelSale.click();
  assert.equal(d.querySelector('#voidStocks').hidden,false);
  const toggles=form.querySelectorAll('[data-stock-toggle]');
  const fields=[...form.querySelectorAll('[data-stock-count]')];
  assert.deepEqual(fields.map(f=>f.value),['1','2','3','4','5']);
  toggles[1].click();fields[4].value='3';fields[4].dispatchEvent(new w.Event('input'));
  assert.deepEqual(fields.map(f=>f.value),['1','0','3','4','3']);
  assert.equal(form.querySelectorAll('[data-skip]')[4].textContent,'不入庫 2 件');
  form.elements.paperCollected.checked=true;form.elements.voidReason.value='未成交誤開';
  w.YouziPosInvoice={ready:()=>true,readyDocument:()=>1};w.userLabel=()=> 'test';
  let writes=[];w.COLLECTIONS={sales:"sales"};
  w.state.db={collection:()=>({doc:()=>2}),runTransaction:fn=>fn({
    get:async ref=>({exists:true,data:()=>ref===1?{posVoidUntil:Date.now()+5000,posVoidProtocol:1}:sale}),
    update:(_,data)=>writes.push(data)
  })};
  w.closeDrawer=w.toast=w.refreshInvoiceDetail=()=>{};
  w.confirmAction=async()=>false;await w.confirmVoidSale(form);assert.equal(writes.length,0);
  w.confirmAction=async()=>true;await w.confirmVoidSale(form);
  assert.equal(writes[0].invoicePending,false);assert.equal(writes[0].posVoidPending,true);
  assert.equal(writes[0].posInvoice.action,'voidOnly');
  assert.deepEqual(Array.from(writes[0].posInvoice.stockChoices,r=>r.restock),[1,0,3,4,3]);
  form.elements.cancelSale.click();await w.confirmVoidSale(form);
  assert.equal(writes[1].posInvoice.cancelSale,false);
  assert.ok(writes[1].posInvoice.stockChoices.every(r=>r.restock===0));
  Object.assign(sale,writes[0]);await assert.rejects(w.confirmVoidSale(form),/變更/);
  sale.posInvoice.state='voided';w.invoiceDetail(sale);
  assert.ok(!d.querySelector('[data-action="sale-return"],[data-action="invoice-only-void"],[data-action="invoice-proof"]'));
});
test('return qty and stock qty are independent',()=>{
  const w=mock();w.openSaleReturn('s');
  const form=w.document.querySelector('form'),f=form.elements.restock0;
  f.value=1;f.dispatchEvent(new w.Event('input'));
  assert.equal(w.returnPreview(form).refund,270);
  assert.equal(f.value,'1');
  form.querySelector('[data-stock-toggle]').click();
  assert.equal(f.value,'0');assert.equal(w.returnPreview(form).refund,270);
  form.querySelector('[data-stock-toggle]').click();
  assert.equal(f.value,'2');
  form.querySelector('[name="qty"]').value=1;assert.equal(w.returnPreview(form).refund,180);
  assert.equal(f.value,'1');
});

function pendingTicket(action='voidOnly'){
  const w=mock(),sale=w.state.sales[0],ticket={stops:0,w,sale};
  w.COLLECTIONS={sales:'sales',salesReturns:'returns'};
  w.normalizeSale=data=>({...data,id:data.__id});
  w.normalizeSaleReturn=data=>data;
  w.productImageCollectionSession=null;
  if(action==='voidOnly'){sale.returnedAmount=0;w.state.salesReturns=[];}
  sale.invoicePending=action==='allowance';
  Object.assign(sale.posInvoice,{action,state:'pending'});
  const ref={onSnapshot(options,update,fail){
    ticket.ref=ref;ticket.emit=update;ticket.fail=fail;return ()=>ticket.stops++;
  }};
  ticket.snapshot=(state,other={},metadata={})=>({exists:true,metadata,data:()=>({...sale,
    status:state==='voided'?'voided':'completed',invoicePending:false,posInvoice:{...sale.posInvoice,state,...other}})});
  w.state.db={collection:()=>({doc:()=>ref,where:()=>({get:async()=>({docs:w.state.salesReturns.map(r=>({data:()=>r}))})})})};
  w.invoiceDetail(sale);
  return ticket;
}
test('pending void switches to confirmed status and stock count only on server confirmation',async()=>{
  const t=pendingTicket(),d=t.w.document;
  assert.match(d.body.textContent,/作廢發票處理中.*自動顯示/);
  await t.emit(t.snapshot('voided',{},{fromCache:true}));
  await t.emit(t.snapshot('voided',{},{hasPendingWrites:true}));
  assert.doesNotMatch(d.body.textContent,/作廢完成/);
  await t.emit(t.snapshot('voided',{cancelSale:true,stockProcessed:true,stockChoices:[{restock:3},{restock:1}]}));
  assert.match(d.body.textContent,/作廢完成.*財政部已確認作廢.*已取消銷售，回補 4 件/);
  assert.equal(t.stops,1);
  assert.equal(t.w.state.sales.length,0);
  assert.equal(d.querySelector('[data-action="invoice-only-void"]'),null);
});
test('failure, manual stock review and a completed allowance are distinct',async()=>{
  const a=pendingTicket(),b=pendingTicket(),c=pendingTicket('allowance');
  await a.emit(a.snapshot('failed',{error:'傳輸失敗'}));
  assert.match(a.w.document.body.textContent,/作廢發票失敗.*傳輸失敗/);
  assert.doesNotMatch(a.w.document.body.textContent,/作廢完成/);
  await b.emit(b.snapshot('voided',{stockReview:true}));
  assert.match(b.w.document.body.textContent,/銷售和庫存待核對/);
  await c.emit(c.snapshot('accepted'));
  assert.match(c.w.document.body.textContent,/財政部已確認折讓/);
  assert.equal(c.stops,1);
});
test('late replies cannot reopen a closed invoice or displace a different form',async()=>{
  const a=pendingTicket(),b=pendingTicket('allowance');
  a.w.closeDrawer();
  await a.emit(a.snapshot('voided'));
  assert.equal(a.stops,1);
  assert.ok(!a.w.document.getElementById('opsDrawer').classList.contains('open'));
  const reply=b.emit(b.snapshot('accepted'));
  b.w.openDrawer('另一筆','','另一筆表單');
  await reply;
  assert.equal(b.stops,1);
  assert.match(b.w.document.body.textContent,/另一筆表單/);
});

test('if the subscription stops, a read-only server check picks up the result',async()=>{
  const t=pendingTicket();
  let retry;
  t.w.setTimeout=fn=>{retry=fn;return 1;};
  t.ref.get=async options=>{
    assert.equal(options.source,'server');
    return t.snapshot('voided',{cancelSale:false});
  };
  t.fail();
  await retry();
  assert.match(t.w.document.body.textContent,/作廢完成.*銷售和庫存已保留/);
  assert.equal(t.stops,1);
});
