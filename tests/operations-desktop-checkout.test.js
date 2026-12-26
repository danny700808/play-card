const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('operations-phase1.js','utf8');
function code(name){const start=source.search(new RegExp('(?:async )?function '+name+'\\('));assert.ok(start>=0,name);const tail=source.slice(start);return tail.slice(0,tail.slice(3).search(/\n\s*(?:async )?function /)+3);}
function harness({desktop=true,preorder=false,member=false,ready=true}={}){
 const customer=member?{id:'member1',name:'測試會員',customerType:'member',pointBalance:20}:null;
 const values={orderType:preorder?'preorder':'sale',customerId:member?'member1':'',paymentMethod:'轉帳',paymentStatus:preorder?'partial':'paid',discount:'50',pointsToRedeem:'0',earnPointsEnabled:'false',receivedAmount:'200'};
 let drawer;
 const ctx={state:{cart:[{productId:'p1',name:'測試琴弦',qty:2,unitPrice:300}],checkoutOrderType:values.orderType,posCustomerMode:member?'member':'walkin',checkoutPaymentMethod:'轉帳',checkoutPaymentStatus:'unpaid',checkoutPoints:0,checkoutDiscount:50,checkoutReceived:'200',checkoutActualCash:''},global:{matchMedia:()=>({matches:desktop}),YouziPosInvoice:{ready:()=>ready}},sum:(a,f)=>a.reduce((n,x)=>n+f(x),0),selectedCustomer:()=>customer,membershipRuleForDate:()=>({}),maxRedeemablePoints:()=>20,pointDiscount:n=>n,catalogById:()=>({}),calculatePreparedRewardPoints:()=>0,clean:v=>String(v??'').trim(),attr:v=>String(v??''),escapeHtml:v=>String(v??''),formatNumber:v=>v,money:v=>'NT$ '+v,byId:()=>({reportValidity:()=>true}),FormData:class {get(k){return values[k]??null;}entries(){return Object.entries(values);}},openDrawer:(title,subtitle,html)=>{drawer={title,subtitle,html};}};
 vm.createContext(ctx);vm.runInContext(['selectCheckoutType','checkoutAmounts','checkoutBalanceText','desktopSalesCheckout','desktopCheckoutActions','openDesktopCheckoutReview','invoiceSandbox','invoiceCheckoutFields','posChoiceButtons','renderInlineCheckout'].map(code).join('\n'),ctx);
 return {ctx,values,drawer:()=>drawer};
}
test('desktop sale has clearly labelled no-invoice and invoice choices without implicit form submission',()=>{
 const h=harness({member:true}),html=h.ctx.renderInlineCheckout();
 assert.doesNotMatch(html,/收款狀態|data-name="paymentStatus"|type="submit"/);
 assert.match(html,/name="paymentStatus" value="paid"/);
 for(const mode of ['none','personal','company'])assert.match(html,new RegExp('data-mode="'+mode+'"'));
 assert.match(html,/僅結帳<\/button>.*二聯發票<\/button>.*三聯發票<\/button>/);assert.doesNotMatch(html,/個人發票|公司發票/);
 assert.match(html,/實際收到的現金/);assert.match(html,/額外折扣/);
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
 h.ctx.openDesktopCheckoutReview('preorder');const review=h.drawer().html;
 assert.match(review,/name="customerId" value="member1"/);assert.match(review,/name="receivedAmount" value="200"/);assert.match(review,/待收尾款<\/span><b>NT\$ 350/);
});
test('company next step carries payment amounts and requires company details; no checkout is submitted',()=>{
 const h=harness();h.ctx.openDesktopCheckoutReview('company');const review=h.drawer().html;
 assert.match(review,/name="invoiceMode" value="company"/);assert.match(review,/name="discount" value="50"/);assert.match(review,/name="paymentMethod" value="轉帳"/);
 assert.match(review,/name="invoiceBuyer"[^>]*required/);assert.match(review,/name="invoiceBuyerName"[^>]*required/);assert.match(review,/應收金額<\/span><b>NT\$ 550/);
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
   h.ctx.openDesktopCheckoutReview(mode);assert.equal(h.drawer().title,label);
   assert.match(h.drawer().html,/載具條碼/);assert.equal(h.drawer().html.includes('name="invoiceDonation"'),mode==='personal');
 }
 const {JSDOM}=require('jsdom'),dom=new JSDOM('<form id="desktopCheckoutReviewForm"><input name="invoiceCarrier"><input name="invoiceDonation"><button>完成</button></form>');
 const w=dom.window;
 try{
   vm.runInContext(code('stopInvoiceScanSubmit'),h.ctx);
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
