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
  block('  function openDrawer(','  function closeDrawer(')+block('  function openInvoiceWindow(','  async function loadInvoiceCounter(')+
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

test('five lines default to full stock, cancel one, split one, and never request reissue',async()=>{
  const w=mock(),sale=w.state.sales[0],d=w.document;
  Object.assign(sale,{returnedAmount:0,invoicePending:false,saleType:'sale',status:'completed',paymentStatus:'paid',
    items:Array.from({length:5},(_,i)=>({name:'P'+i,qty:i+1,productId:'p'+i,lineTotal:24}))});
  Object.assign(sale.posInvoice,{action:'issue',revision:1});
  w.invoiceDetail(sale);
  assert.ok(d.querySelector('#opsDrawer.pos-window'));
  w.showVoidSale('s');
  const form=d.querySelector('#posVoidForm');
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
