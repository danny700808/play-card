const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('operations-phase1.js','utf8');
function code(name){const start=source.search(new RegExp('(?:async )?function '+name+'\\('));assert.ok(start>=0,name);const tail=source.slice(start);return tail.slice(0,tail.slice(3).search(/\n\s*(?:async )?function /)+3);}
function harness({desktop=true,preorder=false,member=false,ready=true}={}){
 const customer=member?{id:'member1',name:'測試會員',customerType:'member',pointBalance:20}:null;
 const values={orderType:preorder?'preorder':'sale',customerId:member?'member1':'',paymentMethod:'轉帳',paymentStatus:preorder?'partial':'paid',discount:'50',pointsToRedeem:'0',earnPointsEnabled:'false',receivedAmount:'200'};
 let drawer;
 const ctx={state:{cart:[{productId:'p1',name:'測試琴弦',qty:2,unitPrice:300}],checkoutOrderType:values.orderType,posCustomerMode:member?'member':'walkin',checkoutPaymentMethod:'轉帳',checkoutPaymentStatus:'unpaid',checkoutPoints:0,checkoutDiscount:50,checkoutReceived:'200',checkoutActualCash:''},global:{matchMedia:()=>({matches:desktop}),YouziPosInvoice:{ready:()=>ready}},sum:(a,f)=>a.reduce((n,x)=>n+f(x),0),selectedCustomer:()=>customer,membershipRuleForDate:()=>({}),maxRedeemablePoints:()=>20,pointDiscount:n=>n,catalogById:()=>({}),calculatePreparedRewardPoints:()=>0,clean:v=>String(v??'').trim(),attr:v=>String(v??''),escapeHtml:v=>String(v??''),formatNumber:v=>v,money:v=>'NT$ '+v,byId:()=>({reportValidity:()=>true}),FormData:class {get(k){return values[k]??null;}entries(){return Object.entries(values);}},openDrawer:(title,subtitle,html,centered)=>{drawer={title,subtitle,html,centered};}};
 vm.createContext(ctx);vm.runInContext(['selectCheckoutType','checkoutAmounts','checkoutBalanceText','desktopSalesCheckout','desktopCheckoutActions','openDesktopCheckoutReview','invoiceSandbox','invoiceCheckoutFields',
   'checkoutBuyerFields','updateCheckoutBuyer','lookupCheckoutBuyer','stopInvoiceScanSubmit',
   'posChoiceButtons','posPaymentMethods','posPaymentButtons','selectCheckoutPaymentMethod','renderInlineCheckout'].map(code).join('\n'),ctx);
 return {ctx,values,drawer:()=>drawer};
}
test('desktop sale has clearly labelled no-invoice and invoice choices without implicit form submission',()=>{
 const h=harness({member:true}),html=h.ctx.renderInlineCheckout();
 assert.doesNotMatch(html,/收款狀態|data-name="paymentStatus"|type="submit"/);
 assert.match(html,/name="paymentStatus" value="paid"/);
 for(const mode of ['none','personal','company'])assert.match(html,new RegExp('data-mode="'+mode+'"'));
 assert.match(html,/僅結帳<\/button>.*二聯發票<\/button>.*三聯發票<\/button>/);assert.doesNotMatch(html,/個人發票|公司發票/);
 assert.match(html,/實際收到的現金/);assert.match(html,/額外折扣/);
 assert.doesNotMatch(html,/「僅結帳」會直接完成交易|二聯免統編，三聯請填統編/);
});

function counter(mode,desktop=true){
 const h=harness({desktop,member:true}),ctx=h.ctx;
 Object.assign(ctx.state,{salesMode:mode,sales:[],incomes:[],directIncomeAmount:'1280',directIncomeItemName:null,
   directIncomeNote:'測試備註',stockUsageNote:'測試耗用',stockUsageReason:'報廢',posSearch:''});
 Object.assign(ctx,{todayRows:()=>[],kpi:()=>'',posCustomerBarV5:()=>'<div id="customer"></div>',
   posSearchResultsHtml:()=>'',posNumberPadHtml:()=>'',renderOpenPreorderTrackingV1:()=>'',renderSalesHistoryV7:()=>'',
   estimateCartCost:()=>175,inputDateTime:()=>'2027-01-02T10:00'});
 vm.runInContext(['renderSalesV7','directIncomeLabel','renderDirectIncomeV5','renderStockUsageForm'].map(code).join('\n'),ctx);
 const {JSDOM}=require('jsdom');
 const root=JSDOM.fragment(ctx.renderSalesV7());
 const $=s=>root.querySelector(s);
 return {ctx,root,$};
}
test('all counter modes put entry before the confirmation panel; internal usage never offers payment',()=>{
 for(const desktop of [true,false]){
   for(const mode of ['product','repair','other','instrumentRental','lightingSound','usage']){
     const {root,$}=counter(mode,desktop),confirm=$('.ops-counter-confirm');
     assert.ok(confirm,mode);
     const entry=$('.ops-counter-fields,.ops-counter-income');
     assert.ok(entry.compareDocumentPosition(confirm)&4,mode);
     assert.equal(root.querySelectorAll('form').length,1);
     assert.equal(confirm.querySelector('textarea,input[type="number"],[data-cart-qty],[data-cart-price]'),null);
     assert.equal(!!confirm.querySelector('[data-name="paymentMethod"]'),mode!=='usage');
     if(mode==='product'||mode==='usage'){
       const search=$('.ops-counter-search');
       assert.doesNotMatch(search.textContent,/主要操作/);
       for(const field of ['#posSearch','[data-cart-qty]','[data-cart-price]'])assert.ok(search.querySelector(field),field);
       assert.equal($('#posSearch').form,null);
     }
     if(mode==='usage'){
       assert.equal($('#customer'),null);assert.equal($('[name="paymentMethod"]'),null);
       assert.equal(entry.querySelector('[name="usageReason"]').value,'報廢');
       assert.equal(entry.querySelector('#stockUsageNote').value,'測試耗用');
       assert.equal(confirm.querySelector('#stockUsageResult').textContent,'NT$ 425');
       assert.match(confirm.querySelector('[type="submit"]').textContent,/扣除庫存/);
     }else if(mode==='product'){
       assert.ok(entry.querySelector('#checkoutCash'));assert.ok(entry.querySelector('#checkoutDiscount'));
       assert.ok(confirm.querySelector('#inlineCheckoutTotal'));
     }else{
       for(const key of ['itemName','amount','note'])assert.ok(entry.querySelector('[name="'+key+'"]'),key);
       assert.equal($('[name="paymentStatus"],[name="receivedAmount"],[data-name="paymentStatus"]'),null);
       assert.doesNotMatch(root.textContent,/已收清|收款狀態|部分收款|未收款/);
       assert.equal(confirm.querySelector('#directIncomeTotal').textContent,'NT$ 1280');
       assert.equal(confirm.querySelector('[type="submit"]').form,$('#quickIncomeForm'));
     }
   }
 }
});
test('new member income saves in full even with a stale unpaid state and never creates a receivable',async t=>{
 const {JSDOM}=require('jsdom');
 for(const [mode,category] of [['repair','維修收入'],['other','其他收入'],['instrumentRental','樂器租用收入'],['lightingSound','燈光音響收入']]){
   const {ctx,$}=counter(mode);
   const {window:w}=new JSDOM($('#quickIncomeForm').outerHTML);
   t.after(()=>w.close());
   const form=w.document.querySelector('form'),writes=[];
   if(!form.elements.itemName.value)form.elements.itemName.value='測試項目';
   Object.assign(ctx,{FormData:w.FormData,numberOrNull:v=>v===null?null:Number(v),uid:()=>'QA',serverTimestamp:()=>0,
     COLLECTIONS:{incomes:'incomes',receivables:'receivables'},userLabel:()=>'測試',VERSION:'test',
     writeAudit:async()=>{},closeDrawer:()=>{},toast:()=>{},loadAll:async()=>{}});
   ctx.state.customers=[ctx.selectedCustomer()];
   ctx.state.db={collection:k=>({doc:()=>({id:k})}),runTransaction:fn=>fn({set:(ref,data)=>writes.push([ref.id,data])})};
   vm.runInContext(code('saveQuickIncome'),ctx);await ctx.saveQuickIncome(form);
   assert.equal(writes.length,1);assert.equal(writes[0][0],'incomes');
   const saved=writes[0][1];assert.equal(saved.category,category);
   assert.equal(saved.paymentStatus,'paid');assert.equal(saved.receivedAmount,1280);
   assert.equal(saved.customerId,'member1');assert.equal(saved.paymentMethod,'轉帳');
 }
});
test('preorder blocks payment fields until a member is selected, and offers both member entry paths',()=>{
 const h=harness({preorder:true}),html=h.ctx.renderInlineCheckout();
 assert.match(html,/data-action="pos-preorder-member"/);assert.match(html,/data-action="pos-customer-new"/);
 assert.doesNotMatch(html,/name="receivedAmount"|pos-checkout-next/);
 assert.throws(()=>h.ctx.openDesktopCheckoutReview('preorder'),/會員/);assert.equal(h.drawer(),undefined);
});
test('member preorder retains customer and deposit and review shows outstanding balance',()=>{
 const h=harness({preorder:true,member:true}),html=h.ctx.renderInlineCheckout();
 assert.match(html,/name="receivedAmount"/);assert.doesNotMatch(html,/預購成交、收款、交貨會分開追蹤/);
 h.ctx.openDesktopCheckoutReview('preorder');assert.equal(h.drawer().centered,false);const review=h.drawer().html;
 assert.match(review,/name="customerId" value="member1"/);assert.match(review,/name="receivedAmount" value="200"/);assert.match(review,/待收尾款<\/span><b>NT\$ 350/);
});
test('company next step carries payment amounts and requires company details; no checkout is submitted',()=>{
 const h=harness();h.ctx.openDesktopCheckoutReview('company');const review=h.drawer().html;
 assert.match(review,/name="invoiceMode" value="company"/);assert.match(review,/name="discount" value="50"/);assert.match(review,/name="paymentMethod" value="轉帳"/);
 assert.match(review,/name="invoiceBuyer"[^>]*required/);assert.match(review,/name="invoiceBuyerName"[^>]*required/);assert.match(review,/應收金額<\/span><b>NT\$ 550/);
});

const company={ban:'00123456',name:'樂器試驗行'};
function buyerForm(t,desktop,lookup=()=>({data:company})){
 const h=harness({desktop}),{ctx}=h;
 ctx.state.checkoutInvoiceMode='company';
 if(desktop)ctx.openDesktopCheckoutReview('company');
 const {JSDOM}=require('jsdom');
 const {window:w}=new JSDOM(desktop?'<aside id="opsDrawer" class="open">'+h.drawer().html+'</aside>':ctx.renderInlineCheckout());
 const doc=w.document,form=doc.querySelector(desktop?'#desktopCheckoutReviewForm':'#checkoutFormInline');
 const vat=form.elements.invoiceBuyer,title=form.elements.invoiceBuyerName;
 const button=form.querySelector('[data-action="pos-buyer-lookup"]'),status=form.querySelector('.ops-buyer-status');
 const calls=[];
 let pending,submissions=0;
 t.after(()=>{w.close();assert.equal(submissions,0,'lookup cannot submit a sale')});
 Object.assign(ctx,{document:doc,byId:id=>doc.getElementById(id)});
 vm.runInContext(code('handleAction'),ctx);
 ctx.global.firebase={app:()=>({functions:region=>({httpsCallable:(name,options)=>args=>{
   calls.push({region,name,timeout:options.timeout,args:{...args}});
   return lookup(args);
 }})})};
 doc.addEventListener('keydown',ctx.stopInvoiceScanSubmit,true);
 form.addEventListener('input',e=>{if(e.target.matches('.ops-buyer-fields input'))ctx.updateCheckoutBuyer(e.target)});
 form.addEventListener('submit',e=>{e.preventDefault();submissions++});
 button.addEventListener('click',()=>{pending=ctx.handleAction(button.dataset.action,button)});
 const type=(field,value)=>{field.value=value;field.dispatchEvent(new w.Event('input',{bubbles:true}))};
 const enter=field=>{
   const e=new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});
   field.dispatchEvent(e);assert.ok(e.defaultPrevented);
   return pending;
 };
 return {ctx,form,vat,title,button,status,calls,type,enter,search(){button.click();return pending}};
}
for(const desktop of [true,false]){
 const layout=desktop?'desktop':'mobile';
 test(layout+' company lookup sends only the eight-digit ID, keeps leading zeroes and cannot confirm payment',async t=>{
   const {ctx,form,vat,title,button,status,calls,type,enter,search}=buyerForm(t,desktop);
   assert.equal(button.type,'button');assert.ok(vat.required&&title.required);
   assert.equal(vat.maxLength,8);assert.equal(title.maxLength,60);
   for(const id of ['','00000000','1234567','1234567A']){
     type(vat,id);await search();assert.equal(calls.length,0);
   }
   type(vat,company.ban);assert.equal(calls.length,0);
   await enter(vat);
   assert.deepEqual(calls,[{region:'asia-east1',name:'invoiceBusinessName',timeout:16000,args:{ban:company.ban}}]);
   assert.equal(title.value,company.name);assert.ok(status.textContent);
   await enter(title);assert.equal(calls.length,1);
   assert.equal(form.elements.invoiceDonation,undefined);
   const carrier=form.elements.invoiceCarrier;
   assert.equal(carrier.required,false);assert.equal(carrier.value,'');assert.ok(carrier.checkValidity());
   assert.match(form.textContent,/紙本.*載具.*留空/);
   const fields=new ctx.document.defaultView.FormData(form);
   assert.equal(fields.get('invoiceCarrier'),'');
   assert.equal(fields.get('invoiceBuyer'),company.ban);
   assert.equal(fields.get('invoiceBuyerName'),company.name);
   if(!desktop)assert.ok(ctx.renderInlineCheckout().includes(company.name));
   type(vat,'88888888');assert.equal(title.value,'');
 });
}
test('a conflicting title requires explicit replacement, failed lookups preserve manual entry',async t=>{
 let error;
 const {vat,title,button,status,type,search}=buyerForm(t,true,async()=>{
   if(error)throw {code:error};
   return {data:company};
 });
 type(vat,company.ban);type(title,'手動填寫的抬頭');await search();
 assert.equal(title.value,'手動填寫的抬頭');assert.ok(status.textContent.includes(company.name));
 const apply=status.querySelector('button');assert.equal(apply.type,'button');
 apply.click();assert.equal(title.value,company.name);
 type(title,'保留名稱');
 for(const code of ['functions/not-found','functions/permission-denied','functions/unavailable']){
   error=code;await search();
   assert.equal(title.value,'保留名稱');assert.equal(button.disabled,false);
   assert.ok(!title.readOnly&&!title.disabled);assert.equal(status.querySelector('button'),null);
   if(code==='functions/not-found')assert.match(status.textContent,/查無/);
 }
});
test('old or mismatched replies never fill a different company, edited title or closed form',async t=>{
 let resolve;
 const {form,vat,title,button,status,type,search}=buyerForm(t,false,()=>new Promise(r=>{resolve=r}));
 type(vat,company.ban);const first=search(),finishFirst=resolve;
 assert.equal(button.disabled,true);
 type(vat,'88888888');assert.equal(button.disabled,false);
 const second=search();finishFirst({data:company});await first;
 assert.equal(title.value,'');assert.equal(button.disabled,true);
 resolve({data:company});await second;assert.equal(title.value,'');
 type(vat,company.ban);const third=search();type(title,'自行填寫');
 resolve({data:company});await third;
 assert.equal(title.value,'自行填寫');assert.equal(status.querySelector('button'),null);
 type(title,'');const fourth=search();form.remove();
 resolve({data:company});await fourth;assert.equal(title.value,'');
});
test('invalid names, closed checkout or a payment already in progress cannot populate the title',async t=>{
 let data=company;
 const {ctx,form,vat,title,type,search,calls}=buyerForm(t,true,async()=>({data}));
 type(vat,company.ban);
 for(const name of [' ',company.ban,'過'.repeat(61),'無\x00效']){
   data={ban:company.ban,name};await search();assert.equal(title.value,'');
 }
 data=company;
 const pending=search();form.closest('#opsDrawer').classList.remove('open');
 await pending;assert.equal(title.value,'');
 form.closest('#opsDrawer').classList.add('open');
 const paying=search();ctx.state.processingPayment=true;
 await paying;assert.equal(title.value,'');
 const sent=calls.length;await search();assert.equal(calls.length,sent);
});

test('unavailable invoices cannot advance and switching to no invoice removes the prior invoice intent',()=>{
 const h=harness({ready:false});assert.match(h.ctx.desktopCheckoutActions(false),/data-mode="company" disabled/);assert.throws(()=>h.ctx.openDesktopCheckoutReview('company'),/尚未就緒/);
 let direct;
 h.ctx.handleSubmit=(_,total)=>direct=total;h.ctx.state.checkoutInvoiceMode='company';h.ctx.state.invoiceDelivery={carrier:'/ABC1234'};
 h.ctx.openDesktopCheckoutReview('none');assert.equal(h.ctx.state.checkoutInvoiceMode,'none');
 assert.equal(h.drawer(),undefined);assert.equal(direct,550);assert.equal(h.ctx.state.invoiceDelivery.carrier,undefined);
});
test('mobile keeps its existing inline checkout and member collection status choices',()=>{
 const h=harness({desktop:false,member:true}),html=h.ctx.renderInlineCheckout();assert.match(html,/收款狀態/);assert.match(html,/type="submit"/);assert.doesNotMatch(html,/pos-checkout-next/);
});

test('installments require a member on desktop and mobile and never show a point or cash discount field',()=>{
 for(const desktop of [true,false]){
  const h=harness({desktop});
  h.ctx.selectCheckoutType('installment');
  const gate=h.ctx.renderInlineCheckout();
  assert.match(gate,/選擇會員/);assert.match(gate,/新增會員/);
  assert.doesNotMatch(gate,/receivedAmount|type="submit"|pos-checkout-next/);
  const m=harness({desktop,member:true});
  m.ctx.membershipRuleForDate=()=>({redemptionMode:'auto'});
  for(const mode of ['sale','preorder','installment']){
   m.ctx.selectCheckoutType(mode);
   assert.doesNotMatch(m.ctx.renderInlineCheckout(),/點數|折抵|累積|pointsToRedeem|earnPointsEnabled/);
  }
  m.ctx.state.checkoutReceived='200';
  const html=m.ctx.renderInlineCheckout();
  assert.match(html,/name="orderType" value="installment"/);
  assert.match(html,/name="receivedAmount" min="0" max="550"/);
  assert.doesNotMatch(html,/actualCashReceived|待交貨/);
  assert.match(html,/本次實收/);assert.match(html,/剩餘應收/);assert.match(html,/NT\$ 350/);
  assert.equal(html.includes('type="submit"'),!desktop);
 }
});
test('switching from an auto-discount to installments resets cash, switching from a manual discount retains it',()=>{
 const h=harness({member:true}),s=h.ctx.state;
 Object.assign(s,{checkoutDiscount:400,checkoutCashAutoDiscount:true,checkoutActualCash:'200'});
 h.ctx.selectCheckoutType('installment');assert.equal(s.checkoutDiscount,0);assert.equal(s.checkoutReceived,'');
 s.checkoutReceived='75';h.ctx.selectCheckoutType('installment');assert.equal(s.checkoutReceived,'75');
 h.ctx.selectCheckoutType('sale');assert.equal(s.checkoutReceived,'');
 Object.assign(s,{checkoutDiscount:55,checkoutActualCash:'545'});
 h.ctx.selectCheckoutType('installment');assert.equal(s.checkoutDiscount,55);
});
test('invoice reviews show only the installment amount as paid',()=>{
 for(const mode of ['personal','company']){
  const h=harness({member:true});
  h.ctx.selectCheckoutType('installment');
  Object.assign(h.values,{orderType:'installment',paymentStatus:'partial'});
  h.ctx.openDesktopCheckoutReview(mode);
  const review=h.drawer();
  assert.match(review.title,/分期/);assert.match(review.html,/訂單總額<\/span><b>NT\$ 550/);
  assert.match(review.html,/本次實收<\/span><b>NT\$ 200/);
  assert.match(review.html,/剩餘應收<\/span><b>NT\$ 350/);
  assert.match(review.html,/name="orderType" value="installment"/);
  h.values.receivedAmount='551';assert.throws(()=>h.ctx.openDesktopCheckoutReview(mode),/實收/);
 }
});
test('live preview updates for price, discount and receipt changes without applying points',()=>{
 const h=harness({member:true}),s=h.ctx.state,output={},fields={receivedAmount:{},discount:{}};
 Object.assign(h.ctx,{query:k=>fields[k.split('"')[1]],setText:(k,v)=>output[k]=v});
 vm.runInContext(code('updateInlineCheckoutTotals'),h.ctx);
 h.ctx.selectCheckoutType('installment');
 h.ctx.updateInlineCheckoutTotals();assert.equal(output.inlineOutstanding,'請輸入實收');
 s.checkoutReceived='80';h.ctx.updateInlineCheckoutTotals();assert.equal(output.inlineOutstanding,'NT$ 470');
 s.cart[0].qty=1;s.checkoutDiscount=20;h.ctx.updateInlineCheckoutTotals();
 assert.equal(output.inlineCheckoutTotal,'NT$ 280');assert.equal(output.inlineOutstanding,'NT$ 200');assert.equal(fields.receivedAmount.max,'280');
 s.checkoutReceived='300';h.ctx.updateInlineCheckoutTotals();assert.equal(output.inlineOutstanding,'請檢查金額');
});
test('a named customer keeps their identity on a cash sale but needs membership to use installments',()=>{
 const h=harness({member:true});
 h.ctx.selectedCustomer().customerType='teacher';
 assert.match(h.ctx.renderInlineCheckout(),/name="customerId" value="member1"/);
 h.ctx.selectCheckoutType('installment');
 assert.match(h.ctx.renderInlineCheckout(),/請先選擇或新增會員/);
});
test('installment without invoice validates the partial receipt then skips the drawer',()=>{
 const h=harness({member:true});h.ctx.selectCheckoutType('installment');
 Object.assign(h.values,{orderType:'installment',paymentStatus:'partial',receivedAmount:'580'});
 let direct;h.ctx.handleSubmit=(_,total)=>direct=total;
 assert.throws(()=>h.ctx.openDesktopCheckoutReview('none'),/實收/);assert.equal(direct,undefined);
 h.values.receivedAmount='125';h.ctx.openDesktopCheckoutReview('none');
 assert.equal(direct,550);assert.equal(h.drawer(),undefined);
});
test('both invoice choices keep explicit review and carrier scanner Enter cannot submit',()=>{
 const h=harness();
 for(const [mode,label] of [['personal','二聯發票'],['company','三聯發票']]){
   h.ctx.openDesktopCheckoutReview(mode);assert.equal(h.drawer().title,label);assert.equal(h.drawer().centered,true);
   assert.match(h.drawer().html,/載具條碼/);assert.equal(h.drawer().html.includes('name="invoiceDonation"'),mode==='personal');
 }
 const {JSDOM}=require('jsdom'),dom=new JSDOM('<form id="desktopCheckoutReviewForm"><input name="invoiceCarrier"><input name="invoiceDonation"><button>完成</button></form>');
 const w=dom.window;
 try{
   w.document.addEventListener('keydown',h.ctx.stopInvoiceScanSubmit,true);
   for(const el of w.document.querySelectorAll('input,button')){
     const event=new w.KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter'});
     el.dispatchEvent(event);assert.equal(event.defaultPrevented,el.tagName==='INPUT');
   }
 }finally{w.close()}
});
test('mobile receipt choices are renamed and remain a selection until confirmation',()=>{
 const h=harness({desktop:false}),html=h.ctx.renderInlineCheckout();
 assert.match(html,/ops-invoice-options/);assert.match(html,/僅結帳.*二聯發票.*三聯發票/);
 assert.doesNotMatch(html,/個人發票|公司發票/);assert.match(html,/確認結帳/);
});

test('Culture Points is a fourth payment option on both layouts, with no cash shortcut or stale cash discount',()=>{
 for(const desktop of [true,false]){
  const {ctx}=harness({desktop});
  const {JSDOM}=require('jsdom');
  const before=JSDOM.fragment(ctx.renderInlineCheckout());
  const buttons=before.querySelectorAll('[data-name="paymentMethod"]');
  assert.deepEqual(Array.from(buttons,b=>b.textContent),['現金','信用卡','轉帳','文化幣']);
  assert.equal(before.querySelectorAll('[data-name="orderType"]').length,3);
  Object.assign(ctx.state,{checkoutActualCash:'350',checkoutCashAutoDiscount:true,checkoutDiscount:250});
  ctx.renderKeepingViewport=()=>{};
  vm.runInContext(code('handleAction'),ctx);
  ctx.handleAction(buttons[3].dataset.action,buttons[3]);
  const after=JSDOM.fragment(ctx.renderInlineCheckout());
  assert.equal(after.querySelector('input[name="paymentMethod"]').value,'文化幣');
  assert.equal(after.querySelector('[data-name="paymentMethod"][aria-pressed="true"]').textContent,'文化幣');
  assert.equal(after.querySelector('#checkoutCash'),null);
  assert.equal(after.querySelector('#inlineCheckoutTotal').textContent,'NT$ 600');
  assert.match(after.textContent,/確認文化幣收款成功/);
  ctx.selectCheckoutPaymentMethod('現金');
  assert.equal(JSDOM.fragment(ctx.renderInlineCheckout()).querySelector('#checkoutCash').value,'');
  ctx.state.checkoutDiscount=50;
  ctx.selectCheckoutPaymentMethod('文化幣');
  assert.equal(JSDOM.fragment(ctx.renderInlineCheckout()).querySelector('#inlineCheckoutTotal').textContent,'NT$ 550');
 }
});
test('Culture Points stays selected in invoice reviews, sale edits and income forms',()=>{
 const h=harness(),ctx=h.ctx;
 ctx.selectCheckoutPaymentMethod('文化幣');
 h.values.paymentMethod='文化幣';
 for(const mode of ['personal','company']){
  ctx.openDesktopCheckoutReview(mode);
  assert.match(h.drawer().html,/付款方式<\/span><b>文化幣<\/b>/);
  assert.match(h.drawer().html,/name="paymentMethod" value="文化幣"/);
 }
 vm.runInContext(['posPaymentOptions','openSaleEdit','renderDirectIncomeV5','openIncomeEdit','directIncomeLabel'].map(code).join('\n'),ctx);
 Object.assign(ctx,{inputDateTime:()=>'',dateFrom:()=>null});
 Object.assign(ctx.state,{customers:[],salesReturns:[],sales:[{id:'s1',items:[],paymentStatus:'paid',paymentMethod:'文化幣'}],incomes:[{id:'i1',paymentMethod:'文化幣',amount:300}]});
 const {JSDOM}=require('jsdom');
 ctx.openSaleEdit('s1');
 assert.equal(JSDOM.fragment(h.drawer().html).querySelector('[name="paymentMethod"]:checked').value,'文化幣');
 assert.equal(JSDOM.fragment(ctx.renderDirectIncomeV5('other')).querySelector('[data-name="paymentMethod"].active').textContent,'文化幣');
 ctx.openIncomeEdit('i1');
 const select=JSDOM.fragment(h.drawer().html).querySelector('select[name="paymentMethod"]');
 assert.deepEqual(Array.from(select.options,o=>o.value),['現金','信用卡','轉帳','文化幣','LINE Pay','其他']);
 assert.equal(select.value,'文化幣');
 Object.assign(ctx,{lower:v=>String(v||'').toLowerCase(),dateText:()=>'2026-12-27',dateTimeText:()=>'',numberOrNull:Number});
 vm.runInContext(['renderSalesHistoryV7','statusTag'].map(code).join('\n'),ctx);
 ctx.state.sales.push({id:'s2',items:[],paymentStatus:'paid',paymentMethod:'現金'});
 ctx.state.saleInvoiceSearch='文化幣';
 const history=JSDOM.fragment(ctx.renderSalesHistoryV7()).querySelectorAll('tbody tr');
 assert.equal(history.length,2);
 for(const row of history)assert.match(row.cells[4].textContent,/文化幣/);
});
