const test=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const {findName}=require('../functions/invoiceBusinessName');
const read=file=>require('fs').readFileSync(file,'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const id='00123456';
const data={ban:id,name:'樂器試驗行'};

test('registry only receives a business ID and returns a verified match with no extra fields',async()=>{
 let called=0;
 const fake=async (url,options)=>{
   assert.equal(url,'https://eip.fia.gov.tw/OAI/api/businessRegistration/'+id);
   assert.equal(options.redirect,'error');called++;
   return {ok:true,json:async()=>({ban:id,businessNm:' '+data.name+' ',businessAddress:'private'})};
 };
 for(const v of ['00000000','',12345678,'1234567A','12345678/','123456789'])await assert.rejects(findName(v,fake));
 assert.deepEqual(await findName(id,fake),data);assert.equal(called,1);
 for(const record of [{ban:'12345678',businessNm:'錯誤公司'},{ban:id,businessNm:id},{ban:id,businessNm:' '},{ban:id,businessNm:'超'.repeat(61)}]){
   await assert.rejects(findName(id,async()=>({ok:true,json:async()=>record})));
 }
 assert.equal(await findName(id,async()=>({status:404})),null);
 await assert.rejects(findName(id,async()=>({status:503})));
});
function desk(t,lookup){
 const dom=new JSDOM('<main></main>',{url:'https://danny700808.github.io/play-card/portal.html#other-invoices',runScripts:'outside-only'});
 const w=dom.window;t.after(()=>w.close());
 w.HTMLDialogElement.prototype.close=function(){this.open=false};
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
 w.firebase={app:()=>({functions:region=>({httpsCallable:name=>args=>{
   assert.equal(region,'asia-east1');assert.equal(name,'invoiceBusinessName');return lookup(args);
 }})})};
 const db={collection:k=>{assert.equal(k,'opsSettings');return {doc:key=>{
   assert.equal(key,'posInvoiceTransport');return {onSnapshot:()=>()=>{}};
 }}}};
 w.eval(read('operations-invoice-live.js'));w.eval(read('operations-other-invoices.js'));
 w.YouziOtherInvoices.mount(w.document.querySelector('main'),{operator:'test',db});
 const root=w.document.querySelector('youzi-other-invoices').shadowRoot;
 const $=s=>root.querySelector(s);
 const act=k=>$('[data-act="'+k+'"]').click();
 const input=(key,val)=>{
   const el=$('#'+key);el.value=val;
   el.dispatchEvent(new w.Event(key==='method'?'change':'input',{bubbles:true}));
 };
 return {$,act,input};
}
test('personal help follows delivery selection, customer only needs to supply the ID for lookup',async t=>{
 let calls=0;
 const {$,act,input}=desk(t,args=>{calls++;assert.deepEqual({...args},{ban:id});return {data}});
 assert.deepEqual([...$('#method').options].map(el=>el.textContent),['紙本發票','載具條碼','自然人憑證','捐贈']);
 for(const [k,text] of ['列印','存載具','不用插卡','不會多收錢'].entries()){
   input('method',k);assert.ok($('.field-help').textContent.includes(text));
 }
 assert.equal($('.field-help a').hostname,'www.einvoice.nat.gov.tw');
 act('company');assert.match($('[data-act="company"]').textContent,/三聯發票/);
 act('lookupName');assert.equal(calls,0);
 input('vat',id);assert.equal(calls,0);act('lookupName');await tick();
 assert.equal(calls,1);assert.equal($('#title').value,data.name);assert.ok($('#paper').textContent.includes(data.name));
 input('name0','測試');input('price0','300');act('confirmIssue');
 assert.ok($('#modal').textContent.includes(data.name));assert.ok($('[data-act="issue"]').disabled);
 act('close');input('vat','11112222');assert.equal($('#title').value,'');assert.ok(!$('#paper').textContent.includes(data.name));
});
test('manual text survives lookup disagreement, explicit replacement and not-found',async t=>{
 let fail=false;
 const {$,act,input}=desk(t,async()=>{if(fail)throw {code:'functions/not-found'};return {data}});
 act('company');input('title','手填名稱');for(let i=1;i<=id.length;i++)input('vat',id.slice(0,i));
 act('lookupName');await tick();assert.equal($('#title').value,'手填名稱');
 $('#lookupStatus button').click();assert.equal($('#title').value,data.name);
 fail=true;act('lookupName');await tick();
 assert.match($('#lookupStatus').textContent,/查無/);assert.equal($('#title').value,data.name);
 assert.equal($('[data-act="lookupName"]').disabled,false);
});
test('stale or mismatched responses never alter the current invoice',async t=>{
 let resolve;
 const {$,act,input}=desk(t,()=>new Promise(r=>resolve=r));
 act('company');input('vat',id);act('lookupName');input('vat','88888888');resolve({data});await tick();
 assert.equal($('#title').value,'');act('lookupName');resolve({data});await tick();
 assert.equal($('#title').value,'');assert.match($('#lookupStatus').textContent,/無法核對/);
 input('vat',id);act('lookupName');input('title','自行填入');resolve({data});await tick();
 assert.equal($('#title').value,'自行填入');
 input('title','');act('lookupName');act('personal');act('company');resolve({data});await tick();
 assert.equal($('#title').value,'');
});
test('only visible counter shrinks, not the icon slot or row',t=>{
 const dom=new JSDOM(read('portal.html'));const w=dom.window,d=w.document;t.after(()=>w.close());
 const style=d.createElement('style');style.textContent=read('operations-phase1.css');d.head.append(style);
 const icons=d.querySelectorAll('#opsNav [data-pending]>span');assert.ok(icons.length);
 for(const el of icons){
   const before=w.getComputedStyle(el).height;el.classList.add('ops-pending-count');
   const dot=d.createElement('span');dot.textContent='5';el.replaceChildren(dot);
   assert.equal(w.getComputedStyle(el).height,before);
   assert.equal(parseInt(w.getComputedStyle(dot).height)*2,parseInt(before));
 }
});
