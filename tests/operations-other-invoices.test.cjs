const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), vm=require('node:vm'), path=require('node:path');
const ctx=vm.createContext({window:{},HTMLElement:class{}});
function read(file){return fs.readFileSync(path.resolve(__dirname,'..',file),'utf8')}
vm.runInContext(read('operations-invoice-live.js'),ctx);
vm.runInContext(read('operations-other-invoices.js').replace('global.YouziOtherInvoices={mount}', 'global.test={blank,makeVoid,canVoid,submitVoid,makeIssue,submitIssue,submitCredit,makeCredit,ready,unpack,balance,used,validate}'),ctx);
const m=ctx.window.test;
const key='eec7bb60-63a6-4301-8d8a-9679ad5f2b02';
const draft=()=>({...m.blank(),ref:'TEST-102',items:[{name:'琴弦',qty:'2',price:'250'},{name:'調音',qty:'1',price:'450'}]});
const iso={manualProtocol:1,manualAvailableUntil:Date.now()+50000,manualInvoicesEnabled:true,environment:'production',enabled:true,availableUntil:Date.now()+50000};
const accept=(s,no)=>{
  const j=s.posInvoice;
  const entry={code:'00000',receipt:'SIMULATED',action:j.action,number:no,date:'20261226'};
  if(j.action==='issue'){j.number=no;j.date=entry.date}else entry.change=j.change;
  j.history.push(entry);j.state='accepted';s.invoicePending=false;
};
const request=(x={})=>({requestId:key,number:'ZZ00000001',revision:1,kind:'return',inputs:[1,0],ref:'R1',reason:'顧客退貨',consent:true,evidence:'退貨單一',...x});
test('transport requires active authorized service and current protocol',()=>{
 assert.ok(m.ready(iso));
 for(const delta of [{manualAvailableUntil:0},{manualProtocol:0},{manualInvoicesEnabled:false},{enabled:false},{availableUntil:0},{environment:'test'}])assert.ok(!m.ready({...iso,...delta}));
});
test('individual, company and delivery, 25 lines and invalid inputs',()=>{
 const d=draft();
 assert.equal(m.makeIssue(d,'operator',key).total,950);
 for(const [method,code] of [[1,'/ABC1234'],[2,'AB12345678901234'],[3,'1234']]){
   const inv=m.makeIssue({...d,method,code},'op',key).posInvoice;
   assert.equal(method===3?inv.donation:inv.carrier,code);
 }
 assert.throws(()=>m.makeIssue({...d,company:true,vat:'12345675'},'op',key));
 assert.throws(()=>m.makeIssue({...d,company:true,vat:'00000000',title:'音樂行'},'op',key));
 assert.equal(m.makeIssue({...d,company:true,vat:'12345675',title:'音樂行'},'op',key).posInvoice.buyer,'12345675');
 for(const bad of ['','-1','1.5','0','1e3'])assert.ok(m.validate({...d,items:[{...d.items[0],qty:bad}]}));
 d.items=Array.from({length:25},()=>d.items[0]);assert.equal(m.makeIssue(d,'op',key).total,12500);
});
test('partial return and discount are distinct, replay rejected, full balance exhausted exactly',()=>{
 const s=m.makeIssue(draft(),'op',key);assert.throws(()=>m.makeCredit(s,request(),'op'));
 accept(s,'ZZ00000001');
 for(const x of [{inputs:[3,0]},{evidence:''},{consent:false},{revision:2},{number:'ZZ00000000'}])assert.throws(()=>m.makeCredit(s,request(x),'op'));
 Object.assign(s,m.makeCredit(s,request(),'op'));assert.equal(s.posInvoice.refund,250);
 assert.throws(()=>m.makeCredit(s,request(),'op'));accept(s,'A1');
 assert.throws(()=>m.makeCredit(s,request({revision:2}),'op'));
 Object.assign(s,m.makeCredit(s,request({kind:'price',inputs:[100],revision:2,ref:'R2'}),'op'));accept(s,'A2');
 const d=m.unpack(s);assert.equal(m.used(d),350);assert.equal(m.balance(d,0).qty,1);
 Object.assign(s,m.makeCredit(s,request({inputs:[1,1],revision:3,ref:'R3'}),'op'));accept(s,'A3');
 assert.equal(m.used(m.unpack(s)),950);assert.throws(()=>m.makeCredit(s,request({revision:4,ref:'R4'}),'op'));
});
test('transaction checks readiness again, deduplicates across counters, writes only manual queue',async()=>{
 let status={...iso,enabled:false},store=new Map(),writes=0;
 const transport={id:'transport',collection:n=>{assert.equal(n,'manualInvoices');return {doc:id=>({id})}}};
 const tx={get:async r=>r===transport?{exists:true,data:()=>status}:{exists:store.has(r.id),data:()=>store.get(r.id)},
 set:(r,s)=>{writes++;store.set(r.id,s)},update:(r,u)=>{writes++;Object.assign(store.get(r.id),u)}};
 const db={collection:n=>{assert.equal(n,'opsSettings');return {doc:id=>{assert.equal(id,'posInvoiceTransport');return transport}}},runTransaction:fn=>fn(tx)};
 const ops={db,stamp:()=>new Date(),operator:'op'};
 await assert.rejects(m.submitIssue(ops,draft(),key));assert.equal(writes,0);status=iso;
 const doc=await m.submitIssue(ops,draft(),key);await m.submitIssue(ops,draft(),key);
 await assert.rejects(m.submitIssue(ops,{...draft(),ref:'test-102'},key.slice(0,-1)+'1'));assert.equal(writes,1);
 const s=store.get(doc.id);accept(s,'ZZ00000001');const d=m.unpack(s);
 s.items[0].unitPrice=251;s.items[0].lineTotal=502;s.total=952;
 await assert.rejects(m.submitCredit(ops,d,request()),/重新核對/);assert.equal(writes,1);
 s.items[0].unitPrice=250;s.items[0].lineTotal=500;s.total=950;
 await m.submitCredit(ops,d,request());await assert.rejects(m.submitCredit(ops,d,request()));assert.equal(writes,2);
});
test('both entry pages link after POS and before platform, no synthetic receipts',()=>{
 for(const file of ['portal.html','operations-hub.html']){
   const data=read(file); assert.match(data,/id="opsSalesGroup"[\s\S]*?data-view="sales"[\s\S]*?id="opsSalesSubmenu">\s*<a href="#other-invoices"/);
   assert.ok(data.indexOf('operations-other-invoices.js')>data.indexOf('operations-invoice-live.js'));
   assert.ok(data.indexOf('operations-phase1.js')>data.indexOf('operations-other-invoices.js'));
 }
 assert.doesNotMatch(read('operations-other-invoices.js'),/模擬開立|模擬送出|opsStoreSales|opsQuickIncomes|opsInternalProducts|state\s*=\s*['"]accepted/);
});

async function sampleDesk(t,{pending=false,company=false,items=draft().items}={}){
 const {JSDOM}=require('jsdom');
 const dom=new JSDOM('<main></main>',{url:'https://example.test/',runScripts:'outside-only'});
 const w=dom.window;t.after(()=>w.close());
 w.HTMLDialogElement.prototype.close=function(){this.open=false};
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
 const s=m.makeIssue({...draft(),items,ref:'',company,vat:company?'01234567':'',title:company?'琴行 & 公司':''},'op',key);
 if(!pending){accept(s,'ZZ00000001');s.posInvoice.date=s.posInvoice.history[0].date=today()}
 s.posInvoice.printFormats=['thermal'];
 let writes=0;
 const row={exists:true,id:s.orderKey,data:()=>s};
 const events={};
 const status={...iso,manualVoidProtocol:1,manualVoidUntil:Date.now()+60000,manualAvailableUntil:Date.now()+60000,availableUntil:Date.now()+60000};
 const transport={onSnapshot:(options,callback)=>{
   callback({data:()=>({...status}),metadata:{fromCache:false}});return ()=>{};
 },collection:n=>{
   assert.equal(n,'manualInvoices');
   return {orderBy:()=>({limit:()=>({get:async()=>({docs:[row],size:1})})}),
           doc:id=>{assert.equal(id,row.id);return {id,get:async()=>row,
             onSnapshot:fn=>{events.receipt=fn;return ()=>{events.stopReceipt=true}},
             collection:name=>({where:(...where)=>({limit:n=>({onSnapshot:(options,fn,err)=>{
               events.query={id,name,where,n};events.print=fn;events.printError=err;return ()=>{events.stopPrint=true};
             }})})})}}};
 }};
 const db={collection:n=>{assert.equal(n,'opsSettings');return {doc:()=>transport}},
   runTransaction:fn=>fn({get:async ref=>ref===transport?{exists:true,data:()=>status}:row,
     update:(doc,changes)=>{assert.equal(doc.id,row.id);writes++;Object.assign(s,changes)}})};
 w.eval(read('operations-invoice-live.js'));w.eval(read('operations-other-invoices.js'));
 const src=read('operations-phase1.js');
 w.eval(src.slice(src.indexOf('  function watchIssueDelivery('),src.indexOf('  function watchInvoice(')));
 w.YouziOtherInvoices.mount(w.document.querySelector('main'),{operator:'op',db,stamp:()=>new Date(),watchIssueDelivery:w.watchIssueDelivery});
 const root=w.document.querySelector('youzi-other-invoices').shadowRoot;
 const $=sel=>root.querySelector(sel);
 const act=async a=>{$('[data-act="'+a+'"]').click();await new Promise(r=>setImmediate(r))};
 const input=(id,value)=>{const el=$('#'+id);el.value=value;el.dispatchEvent(new w.Event('input',{bubbles:true}))};
 assert.equal($('#transport').textContent,'');
 await act('history');await act('detail');
 return {s,$,act,input,status,events,writes:()=>writes};
}
test('company history puts the full tax number beside the invoice once and keeps the buyer name',async t=>{
 const {$}=await sampleDesk(t,{company:true});
 const first=$('#history .rec > div');
 assert.equal(first.querySelector('b').textContent,'ZZ00000001');
 assert.equal(first.querySelector('small').textContent,'三聯發票 · 統編 01234567');
 assert.equal(($('#history').textContent.match(/01234567/g)||[]).length,1);
 assert.match($('#history .product').textContent,/琴行 & 公司/);
 assert.doesNotMatch($('#modal').textContent,/第一次開啟為正本/);
 const personal=await sampleDesk(t);
 assert.doesNotMatch(personal.$('#history').textContent,/三聯發票|統編|0000000000/);
});
test('manual paper follows only this request until a server receipt, never treating submitted as accepted',async t=>{
 const {s,$,events,writes}=await sampleDesk(t,{pending:true,company:true});
 assert.deepEqual(events.query,{id:s.orderKey,name:'invoiceProofs',where:['revision','==',1],n:2});
 const mark={number:'ZZ00000001',date:today(),revision:1,format:'thermal',count:1,delivery:'submitted',spoolId:7};
 const doc={id:mark.number+'-opened',data:()=>mark};
 assert.match($('#modal').textContent,/開立中/);assert.doesNotMatch($('#modal').textContent,/待配號|已送印/);
 events.print({docs:[doc],metadata:{fromCache:true}});
 assert.doesNotMatch($('#modal').textContent,/已送印/);
 events.print({docs:[doc]});
 for(const sel of ['#modal','#history'])assert.match($(sel).textContent,/ZZ00000001[\s\S]*已送印・回執處理中/);
 assert.equal($('[data-act="proof"],[data-act="return"],[data-act="voidOnly"]'),null);
 assert.equal(s.posInvoice.number,undefined);assert.equal(s.invoicePending,true);
 accept(s,mark.number);s.posInvoice.date=s.posInvoice.history[0].date=mark.date;
 for(const requestId of ['other',s.requestId]){
   events.receipt({metadata:{},exists:true,data:()=>({...s,requestId})});
   if(requestId==='other')assert.match($('#modal').textContent,/回執處理中/);
 }
 assert.equal(events.stopPrint,true);assert.equal(events.stopReceipt,true);
 events.print({docs:[doc]});
 assert.match($('#modal').textContent,/平台已確認/);assert.doesNotMatch($('#modal').textContent,/回執處理中/);
 assert.ok($('[data-act="proof"]'));assert.equal(writes(),0);
});
test('manual delivery read error never blocks a rejection or offers reprint',async t=>{
 const {s,$,events,writes}=await sampleDesk(t,{pending:true});
 events.printError();
 assert.match($('#modal').textContent,/開立中/);
 s.posInvoice.state='review';s.invoicePending=false;s.posInvoice.error='回執異常';
 events.receipt({metadata:{},exists:true,data:()=>s});
 assert.match($('#modal').textContent,/回執異常.*勿重開或重印/);
 assert.equal($('[data-act="proof"],[data-act="return"],[data-act="voidOnly"]'),null);
 assert.equal(writes(),0);
});
test('ordinary record offers credit and full void immediately, with no accidental write or print',async t=>{
 const {$,act,writes}=await sampleDesk(t);
 assert.equal($('.invoice-actions').children.length,2);
 assert.match($('[data-act="return"]').textContent,/部分退貨／折讓/);
 assert.match($('[data-act="voidOnly"]').textContent,/整張作廢/);
 assert.doesNotMatch($('#modal').textContent,/查看平台回執|更新回執|發票資料開錯了/);
 assert.ok($('[data-act="proof"]'));
 await act('voidOnly');
 assert.match($('#modalTitle').textContent,/確認整張作廢/);assert.equal(writes(),0);
 assert.match($('#modal').textContent,/ZZ00000001/);assert.match($('#modal').textContent,/950/);
 assert.equal($('#voidReason').options.length,5);
 assert.equal($('#voidPaper').checked,false);assert.equal($('#voidConfirmed').checked,false);
 await act('back');assert.ok($('[data-act="return"]'));assert.equal(writes(),0);
});
test('partial credit starts with original lines, generates a reference and never writes before final confirmation',async t=>{
 const {s,$,act,input,writes}=await sampleDesk(t);
 await act('return');
 assert.match($('#modal').textContent,/琴弦/);assert.match($('#modal').textContent,/調音/);
 assert.equal($('#returnRef'),null);
 await act('all');assert.match($('#calc').textContent,/950/);
 input('r0','1');input('r1','0');assert.match($('#calc').textContent,/250/);
 assert.equal($('#p0').disabled,true);assert.equal($('[data-act="discount"]'),null);
 await act('clearCredit');input('p0','95');assert.match($('#calc').textContent,/95/);
 assert.equal($('#r0').disabled,true);assert.equal($('#reason').value,'退還差價');
 await act('checkCredit');assert.match($('#dialogError').textContent,/合意|確認/);
 input('evidence','雙方簽收記錄');$('#agree').click();input('p0','100');assert.equal($('#agree').checked,false);
 $('#agree').click();await act('checkCredit');
 assert.ok($('[data-act="submitCredit"]'));assert.equal(writes(),0);
 assert.ok($('#printSlip').checked);$('#printSlip').click();
 await act('creditEdit');await act('checkCredit');assert.equal($('#printSlip').checked,false);await act('submitCredit');
 assert.equal(s.posInvoice.change.printSlip,false);
 assert.equal(writes(),1);assert.equal(s.posInvoice.change.kind,'price');
 assert.equal(s.posInvoice.refund,100);assert.match(s.posInvoice.change.ref,/^R-[A-F0-9-]{36}$/);
 assert.equal(s.posInvoice.returnId,s.posInvoice.change.ref);
 assert.equal($('[data-act="return"]'),null);assert.equal($('[data-act="voidOnly"]'),null);
});

test('manual credit 5000 → 4000 keeps the item, original invoice and order identity',async t=>{
 const {s,$,act,input,writes}=await sampleDesk(t,{items:[{name:'吉他',qty:'1',price:'5000'}]});
 await act('return');
 assert.equal($('#r0').value,'');assert.equal($('#p0').value,'');
 input('p0','1000');input('evidence','雙方議價紀錄');$('#agree').click();
 await act('checkCredit');
 assert.equal(writes(),0);assert.match($('#modal').textContent,/本次折讓NT\$ 1,000折讓後餘額NT\$ 4,000/);
 await act('submitCredit');
 assert.equal(writes(),1);assert.equal(s.posInvoice.change.printSlip,true);
 assert.equal(s.posInvoice.number,'ZZ00000001');assert.equal(s.posInvoice.refund,1000);
 assert.equal(s.posInvoice.items[0].returnedQty,0);assert.equal(s.items[0].qty,1);
 accept(s,'A1');const d=m.unpack(s);
 assert.equal(m.balance(d,0).qty,1);assert.equal(m.balance(d,0).value,4000);
});
test('two different lines can be returned and discounted together, then remaining balances can be returned',async t=>{
 const {s,$,act,input,writes}=await sampleDesk(t);
 await act('return');input('r0','1');input('p1','100');
 assert.equal($('#reason').value,'商品退貨及退還差價');
 assert.match($('#calc').textContent,/350.*600/);
 input('evidence','簽收單');$('#agree').click();await act('checkCredit');
 assert.equal(writes(),0);await act('submitCredit');
 assert.equal(s.posInvoice.change.kind,'mixed');accept(s,'A1');
 const d=m.unpack(s);
 assert.equal(m.balance(d,0).qty,1);assert.equal(m.balance(d,1).qty,1);
 const again=request({requestId:s.requestId,revision:2,ref:'R2'});
 for(const bad of [[{qty:1,price:10}],[{price:251}],[{qty:2}],[{price:0},{price:351}]])
   assert.throws(()=>m.makeCredit(s,{...again,kind:'mixed',inputs:bad},'op'));
 Object.assign(s,m.makeCredit(s,{...again,inputs:[1,1]},'op'));
 assert.equal(s.posInvoice.refund,600);accept(s,'A2');assert.equal(m.used(m.unpack(s)),950);
});
function today(){return new Date(Date.now()+8*3600000).toISOString().slice(0,10).replace(/-/g,'')}
const voidForm={confirm:true,reason:'誤開發票',paperCollected:true};
test('void only requires confirmations and live service and does not touch sale, stock or issue queue',async t=>{
 const {s,$,act,writes,status}=await sampleDesk(t);
 const seen=m.unpack(s);
 await act('voidOnly');await act('submitVoid');assert.equal(writes(),0);
 $('#voidConfirmed').checked=true;await act('submitVoid');assert.equal(writes(),0);
 $('#voidPaper').checked=true;status.manualVoidProtocol=0;await act('submitVoid');assert.equal(writes(),0);
 status.manualVoidProtocol=1;await act('submitVoid');assert.equal(writes(),1);
 assert.equal(s.posVoidPending,true);assert.equal(s.invoicePending,false);
 const j=s.posInvoice;
 assert.equal(j.action,'voidOnly');assert.equal(j.cancelSale,false);assert.equal(j.stockChoices.length,0);
 assert.equal(j.revision,2);assert.equal(j.voidBy,'op');assert.equal(j.voidConfirmed,true);
 assert.ok(!('newBuyer' in j)&&!('change' in j)&&!('refund' in j));
 assert.equal(m.unpack(s).pending,true);assert.throws(()=>m.makeVoid(s,seen,voidForm,'op'));
 assert.equal($('[data-act="return"]'),null);assert.equal($('[data-act="proof"]'),null);
 s.posVoidPending=false;j.state='voided';j.history.push({number:j.number,date:today(),action:j.action,receipt:'SIM',code:'00000'});
 await act('receipt');assert.match($('#modal').textContent,/已作廢/);
 assert.equal(m.unpack(s).voided,true);assert.throws(()=>m.makeCredit(s,request({revision:2}),'op'));
 j.history[1].number='ZZ00000002';assert.throws(()=>m.unpack(s));
});
test('void rejects stale amounts, past periods, donations, pending and credited documents',async t=>{
 const {s}=await sampleDesk(t),d=m.unpack(s);
 for(const patch of [{invoicePending:true},{posVoidPending:true},{requestId:'other'},{method:3},{reported:true},{total:85}])
   assert.throws(()=>m.makeVoid({...s,...patch},d,voidForm,'op'));
 const old=structuredClone(s);old.posInvoice.date=old.posInvoice.history[0].date='20000101';
 assert.equal(m.canVoid(m.unpack(old)),false);
 const other=structuredClone(s);other.items[0].name='other';assert.throws(()=>m.makeVoid(other,d,voidForm,'op'));
 const credit=m.makeCredit(s,request(),'op');Object.assign(s,credit);accept(s,'AB00000001');
 assert.equal(m.canVoid(m.unpack(s)),false);assert.throws(()=>m.makeVoid(s,d,voidForm,'op'));
});
