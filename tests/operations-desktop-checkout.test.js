const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('operations-phase1.js','utf8');
function code(name){const start=source.search(new RegExp('(?:async )?function '+name+'\\('));assert.ok(start>=0,name);const tail=source.slice(start);return tail.slice(0,tail.slice(3).search(/\n\s*(?:async )?function /)+3);}
function harness({desktop=true,preorder=false,member=false,ready=true}={}){
 const customer=member?{id:'member1',name:'測試會員',customerType:'member',pointBalance:20}:null;
 const values={orderType:preorder?'preorder':'sale',customerId:member?'member1':'',paymentMethod:'轉帳',paymentStatus:preorder?'partial':'paid',discount:'50',pointsToRedeem:'0',earnPointsEnabled:'false',receivedAmount:'200'};
 let drawer;
 const ctx={state:{cart:[{productId:'p1',name:'測試琴弦',qty:2,unitPrice:300}],checkoutOrderType:values.orderType,posCustomerMode:member?'member':'walkin',checkoutPaymentMethod:'轉帳',checkoutPaymentStatus:'unpaid',checkoutPoints:0,checkoutDiscount:50,checkoutReceived:'200',checkoutActualCash:''},global:{matchMedia:()=>({matches:desktop}),YouziPosInvoice:{ready:()=>ready}},sum:(a,f)=>a.reduce((n,x)=>n+f(x),0),selectedCustomer:()=>customer,membershipRuleForDate:()=>({}),maxRedeemablePoints:()=>20,pointDiscount:n=>n,catalogById:()=>({}),calculatePreparedRewardPoints:()=>0,clean:v=>String(v??'').trim(),attr:v=>String(v??''),escapeHtml:v=>String(v??''),formatNumber:v=>v,money:v=>'NT$ '+v,byId:()=>({reportValidity:()=>true}),FormData:class {get(k){return values[k]??null;}entries(){return Object.entries(values);}},openDrawer:(title,subtitle,html)=>{drawer={title,subtitle,html};}};
 vm.createContext(ctx);vm.runInContext(['desktopSalesCheckout','desktopCheckoutActions','openDesktopCheckoutReview','invoiceSandbox','invoiceCheckoutFields','posChoiceButtons','renderInlineCheckout'].map(code).join('\n'),ctx);
 return {ctx,values,drawer:()=>drawer};
}
test('desktop sale has payment choices and next-step actions without a redundant status or immediate submit',()=>{
 const h=harness({member:true}),html=h.ctx.renderInlineCheckout();
 assert.doesNotMatch(html,/收款狀態|data-name="paymentStatus"|type="submit"/);
 assert.match(html,/name="paymentStatus" value="paid"/);
 for(const mode of ['none','personal','company'])assert.match(html,new RegExp('data-mode="'+mode+'"'));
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
 h.ctx.state.checkoutInvoiceMode='company';h.ctx.openDesktopCheckoutReview('none');assert.equal(h.ctx.state.checkoutInvoiceMode,'none');assert.doesNotMatch(h.drawer().html,/name="invoiceBuyer"/);
});
test('mobile keeps its existing inline checkout and member collection status choices',()=>{
 const h=harness({desktop:false,member:true}),html=h.ctx.renderInlineCheckout();assert.match(html,/收款狀態/);assert.match(html,/type="submit"/);assert.doesNotMatch(html,/pos-checkout-next/);
});
