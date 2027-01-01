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
  block('  function openDrawer(','  function closeDrawer(')+block('  function invoiceDetail(','  async function loadInvoiceCounter(')+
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
  assert.equal(d.querySelector('[data-action="invoice-test-amount"]').closest('details').open,false);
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
