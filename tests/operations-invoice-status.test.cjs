const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
const {status} = require('../operations-invoice-status.js');
const read = p=>fs.readFileSync(p,'utf8');
const now = Date.now();
const pos = {enabled:true,environment:'production',availableUntil:now+120000};
const tk = {version:1, state:'running',checkedAt:now,receivedAt:{toMillis:()=>now},uploadAt:now-150000,downloadAt:now-146000};
const check = (kind,data,at=now) => status(kind,{loaded:true,data},at,true).tone;
test('Distinct signals, leases, browser offline, cache and invalid observations',()=>{
  assert.equal(check('pos',pos),'ok');
  assert.equal(check('pos',pos,now+120000),'bad');
  assert.equal(check('pos',{...pos,enabled:false}),'bad');
  assert.equal(check('pos',{...pos,environment:'sandbox'}),'warn');
  assert.equal(check('tk',tk),'ok');
  assert.equal(check('tk',tk,now+120000),'warn');
  for(const state of ['environment','error','stopped']) assert.equal(check('tk',{...tk,state}),'bad');
  for(const state of ['unknown','clock','stale']) assert.equal(check('tk',{...tk,state}),'warn');
  assert.equal(check('tk',{...tk,state:'waiting'}),'wait');
  assert.equal(check('tk',{...tk,downloadAt:now-481000}),'warn');
  for(const [kind,data] of [['tk',tk],['pos',pos]]){
    for(const flags of [{cache:true},{error:true}]) assert.equal(status(kind,{...flags,loaded:true,data},now,true).tone,'warn');
    assert.equal(status(kind,{loaded:true,data},now,false).tone,'warn');
    assert.equal(check(kind,null),'warn');
  }
});
for (const file of ['portal.html','operations-hub.html']) test(file+' · authenticated status does not change the sale',()=>{
 const dom=new JSDOM(read(file),{url:'https://example.test/'+file+'#sales',runScripts:'outside-only'});
 const w=dom.window,d=w.document,by=s=>d.querySelector(s);
 try{
  let callbacks={},authCallbacks=[],unsubs=0;
  const auth={currentUser:{uid:'manager'},onAuthStateChanged(fn){authCallbacks.push(fn);return ()=>{};}};
  const db={collection(name){assert.equal(name,'opsSettings');return {doc(key){return {onSnapshot(opt,ok,err){assert.equal(opt.includeMetadataChanges,true);callbacks[key]={ok,err};return ()=>{unsubs++};}};}};}};
  w.firebase={auth:()=>auth,firestore:()=>db,app:()=>({functions:()=>({httpsCallable:()=>async()=>({data:{}})})})};
  w.eval(read('operations-invoice-status.js'));w.eval(read('operations-sidebar.js'));
  w.YouziInvoiceStatus.start('different');
  assert.equal(by('#opsInvoiceHealth'),null);
  w.YouziSidebar.start();w.YouziSidebar.start();
  assert.equal(d.querySelectorAll('#opsInvoiceHealth').length,1);
  const snap=(data,cache=false)=>({exists:true,metadata:{fromCache:cache,hasPendingWrites:false},data:()=>data});
  const label=id=>by('[data-id="'+id+'"] b').textContent;
  const content=by('#opsContent');content.innerHTML='<input value="keep me">';
  const field=content.firstElementChild;
  callbacks.posInvoiceTransport.ok(snap(pos));callbacks.posTurnkeyHealth.ok(snap(tk));
  assert.equal(label('pos'),'已連線');assert.equal(label('tk'),'排程正常');
  by('#opsInvoiceHealth summary').click();
  assert.ok(by('#opsInvoiceHealth').open);assert.match(by('[data-at=up]').textContent,/\d\d:\d\d:\d\d/);
  callbacks.posTurnkeyHealth.ok(snap({...tk,state:'stopped'}));
  assert.equal(label('tk'),'已停止');assert.equal(label('pos'),'已連線');
  callbacks.posTurnkeyHealth.ok(snap(tk));callbacks.posInvoiceTransport.ok(snap(pos,true));
  assert.equal(label('tk'),'排程正常');assert.equal(label('pos'),'待連線');
  callbacks.posInvoiceTransport.err();assert.equal(label('pos'),'讀取失敗');
  by('#opsInvoiceHealth button').click();assert.ok(!by('#opsInvoiceHealth').open);
  assert.equal(content.firstElementChild,field);assert.equal(field.value,'keep me');
  const go=hash=>{
    w.history.replaceState(null,'',hash);
    w.dispatchEvent(new w.HashChangeEvent('hashchange'));
  };
  by('#opsInvoiceHealth summary').click();
  go('#course-calendar');
  assert.equal(by('#opsInvoiceHealth'),null);assert.equal(unsubs,2);
  for(const hash of ['#overview','#other-invoices?tab=issue','#sales?cart=1','#sales-summary','#products','#customers','#shipping','#sync','#course-students','#other-invoices','#sales']){
    go(hash);
    const allowed=['#sales','#sales?cart=1','#other-invoices','#other-invoices?tab=issue'].includes(hash);
    assert.equal(d.querySelectorAll('#opsInvoiceHealth').length,allowed?1:0,hash);
    if(allowed) assert.equal(by('#opsInvoiceHealth').open,false);
  }
  assert.equal(unsubs,4);
  auth.currentUser=null;
  authCallbacks.forEach(f=>f(null));assert.equal(unsubs,6);assert.equal(by('#opsInvoiceHealth'),null);
  go('#other-invoices');assert.equal(by('#opsInvoiceHealth'),null);
 }finally{w.close();}
});
test('no invoice header or status subscription on initial calendar or mobile home',()=>{
 for(const hash of ['#course-calendar','#overview','#products','']){
  const dom=new JSDOM(read('portal.html'),{url:'https://example.test/portal.html'+hash,runScripts:'outside-only'});
  const w=dom.window;
  try{
   let reads=0;
   w.firebase={auth:()=>({currentUser:{uid:'manager'},onAuthStateChanged:()=>()=>{}}),firestore(){reads++;}};
   w.eval(read('operations-invoice-status.js'));
   w.YouziInvoiceStatus.start('manager');
   assert.equal(w.document.getElementById('opsInvoiceHealth'),null);assert.equal(reads,0);
  }finally{w.close();}
 }
});
