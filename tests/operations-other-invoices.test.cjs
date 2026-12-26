const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), vm=require('node:vm'), path=require('node:path');
const ctx=vm.createContext({window:{},HTMLElement:class{}});
function read(file){return fs.readFileSync(path.resolve(__dirname,'..',file),'utf8')}
vm.runInContext(read('operations-invoice-live.js'),ctx);
vm.runInContext(read('operations-other-invoices.js').replace('global.YouziOtherInvoices={mount}', 'global.test={blank,makeIssue,submitIssue,submitCredit,makeCredit,ready,unpack,balance,used,validate}'),ctx);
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
