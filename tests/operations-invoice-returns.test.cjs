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
  block('  function returnParts(','  function returnLedgerVersion(')+block('  function handleAction(','  async function handleSubmit(');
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
  assert.equal(form.querySelector('[data-fill="none"]').textContent,'清空');
  assert.match(form.textContent,/退貨數量.*折讓金額/);
  assert.equal(form.querySelector('#returnRefundAmount').textContent,'NT$ 0');
  assert.equal(form.elements.printSlip.checked,true);
  assert.equal(form.querySelector('[type="submit"]').disabled,true);
  w.handleAction('return-qty',form.querySelector('[data-fill="all"]'));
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
  assert.deepEqual(inputs.map(i=>i.value),['0','0']);
  click('[data-fill="all"]');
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
  w.handleAction('return-qty',form.querySelector('[data-fill="all"]'));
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

function pendingTicket(action='voidOnly',options={}){
  const w=mock(),sale=w.state.sales[0],ticket={stops:0,w,sale};
  w.COLLECTIONS={sales:'sales',salesReturns:'returns'};
  w.normalizeSale=data=>({...data,id:data.__id});
  w.normalizeSaleReturn=data=>data;
  w.productImageCollectionSession=null;
  if(action==='voidOnly'){sale.returnedAmount=0;w.state.salesReturns=[];}
  sale.invoicePending=action==='allowance';
  Object.assign(sale.posInvoice,{action,state:'pending'});
  if(action==='issue'||action==='reissue'){
    sale.invoicePending=true;sale.returnedAmount=0;w.state.salesReturns=[];
    Object.assign(sale.posInvoice,{number:'',revision:1,history:[],...options});
  }
  const ref={onSnapshot(options,update,fail){
    ticket.ref=ref;ticket.emit=update;ticket.fail=fail;return ()=>ticket.stops++;
  },collection:name=>({where:(...where)=>({limit:n=>({onSnapshot:(options,update,fail)=>{
    ticket.subscription={name,where,n};ticket.print=update;ticket.printError=fail;
    return ()=>{ticket.printStopped=true};
  }})})})};
  ticket.snapshot=(state,other={},metadata={})=>({exists:true,metadata,data:()=>({...sale,
    status:state==='voided'?'voided':'completed',invoicePending:false,posInvoice:{...sale.posInvoice,state,...other}})});
  w.state.db={collection:()=>({doc:()=>ref,where:()=>({get:async()=>({docs:w.state.salesReturns.map(r=>({data:()=>r}))})})})};
  w.invoiceDetail(sale);
  return ticket;
}
function ledger(changes={},id='ZZ12345678-opened'){
  return {id,data:()=>({number:'ZZ12345678',date:'20270102',revision:1,count:1,format:'thermal',delivery:'submitted',spoolId:22,...changes})};
}
test('replacement reflects the new paper only after verified cancellation',t=>{
  const original='ZZ12345677';
  const a=pendingTicket('reissue',{number:original,date:'20270101',buyer:'0000000000',newBuyer:'12345675',
    revision:2,history:[{action:'issue',code:'00000',number:original,receipt:'one'},
    {action:'cancel',code:'00000',number:original,receipt:'two'}]});
  t.after(()=>a.w.close());
  const panel=a.w.document.querySelector('#opsDrawerBody .pos-invoice');
  assert.deepEqual(a.subscription.where,['revision','==',2]);
  a.print({docs:[ledger({number:original,revision:2},original+'-opened')]});
  assert.doesNotMatch(panel.textContent,/已送印/);
  a.print({docs:[ledger({revision:2})]});
  assert.match(panel.textContent,/ZZ12345678已送印・回執處理中.*三聯發票 · 統編 12345675/);
});
test('paper issue tracks only one matching server print record, never consuming it or unlocking actions',async session=>{
  const t=pendingTicket('issue',{buyer:'01234567'}),d=t.w.document;
  session.after(()=>t.w.close());
  const panel=d.querySelector('#opsDrawerBody .pos-invoice');
  assert.match(panel.textContent,/開立中.*三聯發票 · 統編 01234567/);
  assert.doesNotMatch(panel.textContent,/等待配號|已送印|明細與列印/);
  assert.deepEqual(t.subscription,{name:'invoiceProofs',where:['revision','==',1],n:2});
  for(const docs of [[],[ledger(),ledger()],[ledger({},'ZZ12345678-thermal')],[ledger({number:'ZZ12345679'})],
      [ledger({revision:3})],[ledger({format:'a4'})],[ledger({count:0})],[ledger({delivery:'missing'})],[ledger({date:''})],
      [ledger({spoolId:0})],[ledger({spoolId:null})],[ledger({date:'20270001'})]]){
    t.print({docs});assert.doesNotMatch(panel.textContent,/已送印|ZZ12345678/);
  }
  for(const metadata of [{fromCache:true},{hasPendingWrites:true}])t.print({docs:[ledger()],metadata});
  assert.doesNotMatch(panel.textContent,/已送印|ZZ12345678/);
  for(const delivery of ['reserved','uncertain']){
    t.print({docs:[ledger({delivery})]});
    assert.match(panel.textContent,/送印待核對/);assert.doesNotMatch(panel.textContent,/已送印/);
  }
  t.print({docs:[ledger()]});
  assert.match(panel.textContent,/ZZ12345678已送印・回執處理中/);
  assert.equal(t.sale.posInvoice.number,'');assert.equal(t.sale.posInvoice.state,'pending');
  assert.equal(panel.querySelector('[data-action="invoice-proof"],[data-action="invoice-preview"],[data-action="invoice-only-void"],[data-action="sale-return"]'),null);
  await t.emit(t.snapshot('accepted',{number:'ZZ12345678',date:'20270102'}));
  assert.equal(t.stops,1);assert.equal(t.printStopped,true);
  t.print({docs:[ledger({delivery:'uncertain'})]});
  assert.match(d.body.textContent,/財政部已確認開立/);
  assert.doesNotMatch(d.body.textContent,/回執處理中|送印待核對/);
});
test('print monitoring is optional, skipped on carrier, donation and sandbox, and stopped on close or failure',async session=>{
  for(const options of [{carrier:'/ABC1234'},{donation:'12345'},{environment:'test'},{revision:2}]){
    const t=pendingTicket('issue',options);assert.equal(t.subscription,undefined);t.w.close();
  }
  const t=pendingTicket('issue'),d=t.w.document;
  session.after(()=>t.w.close());
  assert.doesNotMatch(d.body.textContent,/三聯發票|統編/);
  t.printError();assert.match(d.body.textContent,/開立中/);
  await t.emit(t.snapshot('failed',{error:'未受理'}));
  assert.match(d.body.textContent,/未受理.*勿重開或重印/);
  assert.equal(t.printStopped,true);
  assert.equal(d.querySelector('[data-action="invoice-proof"]'),null);
  const late=pendingTicket('issue');late.w.closeDrawer();
  late.print({docs:[ledger()]});assert.equal(late.printStopped,true);
  assert.doesNotMatch(late.w.document.body.textContent,/已送印/);late.w.close();
});
test('unconfirmed spool blocks reprints, submitted originals use marked copy and preserve printer metadata',async session=>{
  const w=mock(),calls=[],writes=[];
  session.after(()=>w.close());
  const ref={collection:()=>({doc:key=>key})},saved={...ledger().data(),openedBy:'原送印',openedAt:1};
  w.open=()=>({location:{replace(){}},close(){}});w.userLabel=()=> '測試';w.serverTimestamp=()=>2;
  w.URL.createObjectURL=()=> 'blob:mock';w.setTimeout=()=>{};
  w.state.db={runTransaction:fn=>fn({
    get:async key=>{
      if(key===ref)return {data:()=>({invoicePending:false,posInvoice:{...w.state.sales[0].posInvoice,date:'20270102',printFormats:['a4']}})};
      calls.push(key);
      if(key.endsWith('-opened'))return {exists:true,data:()=>saved};
      return {exists:true,data:()=>({number:'ZZ12345678',layout:'a4',pdf:{toUint8Array:()=>new Uint8Array()}})};
    },set:(key,data,options)=>writes.push({key,data,options})
  })};
  const open=()=>w.openInvoiceProof('s','a4',ref,{number:'ZZ12345678',revision:2});
  for(const delivery of ['reserved','uncertain']){
    saved.delivery=delivery;
    await assert.rejects(open,/核對.*勿重印/);
  }
  assert.equal(writes.length,0);assert.ok(calls.every(key=>key.endsWith('-opened')));
  saved.delivery='submitted';await open();assert.equal(calls.at(-1),'ZZ12345678-a4-copy');
  assert.equal(writes.length,1);assert.equal(writes[0].key,'ZZ12345678-opened');assert.equal(writes[0].options.merge,true);
  const after={...saved,...writes[0].data};
  assert.equal(after.count,2);assert.equal(after.lastOpenedFormat,'a4');
  for(const k of ['number','date','revision','format','delivery','spoolId','openedBy','openedAt'])assert.equal(after[k],saved[k]);
});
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

test('one item 5000 → 4000 is price only, confirm or cancel without returning stock',async()=>{
  const w=mock(),sale=w.state.sales[0];
  Object.assign(sale,{items:[{name:'吉他',qty:1,lineTotal:5000,productId:'g'}],total:5000,subtotal:5000,returnedAmount:0});
  w.state.salesReturns=[];
  w.openSaleReturn('s');
  const form=w.document.querySelector('#saleReturnForm'),price=form.elements.price;
  const fill=value=>{price.value=value;price.dispatchEvent(new w.Event('input'));};
  fill(1000);
  const q=w.returnPreview(form);
  assert.ok(q.valid);
  assert.deepEqual([q.kind,q.refund,q.remaining,q.count,q.items[0].qty,q.items[0].returnedQty],['price',1000,4000,0,1,0]);
  assert.ok(form.querySelector('.pos-stock').hidden);
  assert.ok(form.elements.restock0.disabled&&form.elements.qty.disabled);
  assert.match(form.textContent,/不動庫存.*1,000.*4,000/);
  form.elements.invoiceAgreed.checked=true;
  form.elements.invoiceEvidence.value='訊息 01-02';
  assert.ok(form.checkValidity());
  w.confirmAction=async(_,m)=>{assert.match(m,/吉他.*1,000.*不動庫存.*4,000.*列印折讓單/);return false;};
  let saved;w.saveSaleReturn=(_,q)=>saved=q;
  await w.confirmSaleReturn(form);assert.equal(saved,undefined);
  form.elements.printSlip.checked=false;
  w.confirmAction=async(_,m)=>{assert.doesNotMatch(m,/列印折讓單/);return true;};
  await w.confirmSaleReturn(form);assert.equal(saved.refund,1000);
  for(const n of [1000.5,5001,-1]){
    fill(n);assert.equal(w.returnPreview(form).valid,false);assert.ok(form.querySelector('[type="submit"]').disabled);
  }
  fill(1000);form.elements.qty.value='1';assert.equal(w.returnPreview(form).valid,false);
  w.handleAction('return-qty',form.querySelector('[data-fill="all"]'));
  assert.equal(w.returnPreview(form).refund,5000);
  assert.equal(form.elements.price.value,'');assert.equal(form.elements.restock0.value,'1');
});
test('different items support a single mixed adjustment, never two modes per item',()=>{
  const w=mock();w.openSaleReturn('s');
  const form=w.document.querySelector('#saleReturnForm');
  form.elements.qty[0].value='1';form.elements.price[1].value='50';
  const q=w.returnPreview(form);
  assert.deepEqual([q.kind,q.refund,q.remaining,q.count,q.items[1].returnedQty],['mixed',140,130,1,0]);
  assert.deepEqual([...form.querySelectorAll('.pos-stock')].map(box=>box.hidden),[false,true]);
  form.elements.price[1].value='91';assert.equal(w.returnPreview(form).valid,false);
  form.elements.price[1].value='';form.elements.qty[0].value='';assert.equal(w.returnPreview(form).refund,0);
});
test('a price cut uses remaining gross values and a later return drains the exact balance with points',()=>{
  const w=mock(),sale={items:[{productId:'p',qty:3,lineTotal:6020,name:'甲'},{productId:'t',qty:1,lineTotal:6020,name:'乙'}],
    total:10001,subtotal:12040,pointsEarned:100,pointsRedeemed:200},previous=[];
  assert.deepEqual(Array.from(w.returnParts(10001,[6020,6020])),[5001,5000]);
  const credit=(index,qty,price)=>w.returnQuote(sale,previous,[{index,qty,price,item:sale.items[index]}]);
  const record=q=>{
    previous.push({refundAmount:q.refund,pointsReversed:q.reverse,pointsRestored:q.restore,items:q.items.map(i=>({...i,qty:i.returnedQty}))});
    sale.returnedAmount=(sale.returnedAmount||0)+q.refund;
  };
  const p=credit(0,0,1000);record(p);
  assert.deepEqual([p.refund,p.reverse,p.restore,p.items[0].qty,p.items[0].returnedQty],[1000,10,20,3,0]);
  assert.throws(()=>credit(0,0,4002),/餘額/);
  const r=credit(0,1,0);record(r);assert.equal(r.refund,1334);
  const next=credit(0,2,0);record(next);assert.equal(next.refund,2667);
  assert.throws(()=>credit(0,1,0));assert.throws(()=>credit(0,0,1));
  const last=credit(1,1,0);record(last);assert.equal(last.remaining,0);
  assert.equal(sale.returnedAmount,sale.total);
  assert.equal(previous.reduce((n,r)=>n+r.pointsRestored,0),sale.pointsRedeemed);
  assert.equal(previous.reduce((n,r)=>n+r.pointsReversed,0),sale.pointsEarned);
});
