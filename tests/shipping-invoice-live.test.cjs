'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const js=require('fs').readFileSync('store-agent/shipping-ui/invoice.js','utf8');
function embed(t,respond){
  const dom=new JSDOM('<iframe></iframe>',{runScripts:'outside-only',url:'https://test.invalid/portal.html'});
  t.after(()=>dom.window.close());
  const parent=dom.window;
  const child=parent.document.querySelector('iframe').contentWindow;
  const d=child.document;
  d.body.innerHTML='<div id="packingApp"><nav id="workTabs"></nav><main id="detail"></main></div>';
  const user={uid:'manager'};
  const calls=[];
  let next,changed,fail,watches=0;
  const auth={currentUser:user,onAuthStateChanged(fn){changed=fn;fn(user)}};
  parent.firebase={auth:()=>auth,firestore:()=>({collection:()=>({doc:()=>({onSnapshot(opts,fn,error){watches++;next=fn;fail=error;return ()=>{}}})})}),
    app:()=>({functions:()=>({httpsCallable:name=>async cmd=>{
      calls.push([name,cmd]);if(respond)return respond(cmd);
      return {data:{status:'done',result:{saved:true,version:'v1'}}};
    }})})};
  // jsdom does not navigate local iframes, supply the equivalent document URL.
  child.eval(js.replace('new URLSearchParams(location.search)',"new URLSearchParams('?embedded=1')").replace('W.parent.location.origin!==location.origin','W.parent.location.origin!=="https://test.invalid"'));
  const mount=(r,done=false)=>{
    d.querySelector('#detail').innerHTML='<div class="actions"></div>';
    child.YouziShippingInvoice.mount(r,done,false);
    child.YouziShippingInvoice.historyButton(done?'done':'pending',r.channel);
    return d.querySelector('.si-panel');
  };
  return {d,child,calls,mount,logout:()=>changed(null),fail:()=>fail(),watches:()=>watches,status:(p,fromCache=false)=>next({data:()=>p,metadata:{fromCache}})};
}
const web={key:'EasyStore:1',orderNo:'#101',channel:'官網',platform:'EasyStore'};
const liveStatus=()=>({shippingDeskEnabled:true,shippingDeskAvailableUntil:Date.now()+120000});
test('only a confirmed inactive server snapshot allows skipping selection; recheck never enqueues a command',async t=>{
  const {child,calls,mount,status,fail,watches}=embed(t);
  const desk=child.YouziShippingInvoice;
  assert.equal(desk.needsCheck(),true);
  status(undefined,true);
  assert.equal(desk.needsCheck(),true);
  fail();
  await assert.rejects(desk.prepare(web),/重新查詢開票狀態/);
  mount(web).querySelector('[data-si=check]').click();
  assert.equal(watches(),2);
  status(undefined);
  assert.equal(desk.needsCheck(),false);
  status({shippingDeskEnabled:'true'});
  assert.equal(desk.needsCheck(),true);
  assert.equal(desk.available(),false);
  status(liveStatus());
  status(undefined,true);
  assert.equal(desk.needsCheck(),true);
  assert.equal(desk.available(),false);
  assert.equal(calls.length,0);
});
test('lost select response queries the original request ID without re-enqueueing',async t=>{
  const {child,status,calls}=embed(t,cmd=>{
    if(cmd.action==='select')throw Error('lost response');
    return {data:{status:'done',result:{saved:true,version:'v1'}}};
  });
  status(liveStatus());
  const timer=child.setTimeout.bind(child);
  child.setTimeout=(cb,ms)=>timer(cb,ms<=900?0:ms);
  await child.YouziShippingInvoice.prepare(web);
  assert.deepEqual(calls.map(x=>x[1].action),['select','result']);
  assert.equal(calls[0][1].requestId,calls[1][1].requestId);
});
test('a stalled network call counts against the total deadline',async t=>{
  const {child,status,calls}=embed(t,()=>new Promise(()=>{}));
  status(liveStatus());
  let now=Date.now();
  child.Date.now=()=>now;
  child.setTimeout=(cb,ms)=>{now+=ms;queueMicrotask(cb);return 0;};
  const started=now;
  await assert.rejects(child.YouziShippingInvoice.prepare(web),/勿重複送出/);
  assert.equal(now-started,110000);
  assert.equal(calls.filter(x=>x[1].action==='select').length,1);
  assert.ok(calls.length>1&&calls.every(x=>x[1].requestId===calls[0][1].requestId));
});
test('embedded inactive panel keeps existing shipping, live receipt selection requires fresh host and manager',async t=>{
  const {d,child,calls,mount,logout,status}=embed(t);
  const r={key:'EasyStore:1',orderNo:'#101',channel:'官網',platform:'EasyStore'};
  const desk=child.YouziShippingInvoice;
  const live={shippingDeskEnabled:true,shippingDeskAvailableUntil:Date.now()+30000};
  status(live,true);
  assert.equal(desk.available(),false);
  status(undefined);
  for(const channel of ['MOMO','酷澎','LINE'])assert.equal(mount({...r,channel}),null);
  assert.equal(desk.needsCheck(),false);
  for(const row of [r,{...r,channel:'蝦皮',orderNo:'261212AB000002'}]){
    const p=mount(row);
    assert.match(p.textContent,/待核准啟用/);
    assert.ok(p.querySelector('button').disabled);
    assert.match(mount(row,true).textContent,/補印/);
    assert.ok(d.querySelector('#si-history').disabled);
  }
  assert.equal(calls.length,0);
  status(live);
  assert.equal(desk.needsCheck(),true);
  assert.equal(mount(r).querySelector('[aria-pressed=true]').textContent,'二聯發票');
  await desk.prepare(r);
  assert.equal(calls.length,1);
  assert.equal(calls[0][0],'shippingInvoiceDesk');
  assert.equal(calls[0][1].body.kind,'personal');
  status({...live,shippingDeskAvailableUntil:Date.now()-1});
  assert.match(mount(r).textContent,/未連線/);
  assert.equal(desk.needsCheck(),true);
  await assert.rejects(desk.prepare(r),/開票主機/);
  assert.equal(calls.length,1);
  logout();
  assert.equal(child.YouziShippingInvoice,undefined);
  assert.equal(d.querySelector('.si-panel'),null);
});


test('order overview waits for the authorized manager and only reads invoice state on its route',async t=>{
 const dom=new JSDOM('<body><script data-order-invoices>'+js+'</script></body>',{url:'https://test.invalid/portal.html#sync',runScripts:'dangerously'});
 t.after(()=>dom.window.close());
 const w=dom.window;
 let starts=0,watches=0,stops=0;
 assert.equal(w.YouziShippingInvoice,undefined);
 const user={uid:'manager'};
 const auth={currentUser:user,onAuthStateChanged(cb){starts++;cb(user)}};
 const doc={onSnapshot(opts,next){
   watches++;next({data:()=>liveStatus(),metadata:{}});
   return ()=>stops++;
 }};
 w.firebase={auth:()=>auth,firestore:()=>({collection:()=>({doc:()=>doc})})};
 w.YouziStartOrderInvoices();
 w.YouziStartOrderInvoices();
 assert.equal(starts,1);
 assert.equal(watches,1);
 assert.ok(w.YouziShippingInvoice.available());
 w.history.replaceState({},'','#shipping');
 w.dispatchEvent(new w.Event('hashchange'));
 assert.equal(stops,1);
 assert.equal(w.YouziShippingInvoice.available(),false);
 w.history.replaceState({},'','#sync');
 w.dispatchEvent(new w.Event('hashchange'));
 assert.equal(watches,2);
 assert.equal(w.YouziShippingInvoice.available(),true);
 const source=require('fs').readFileSync('operations-phase1.js','utf8');
 assert.ok(source.indexOf('global.YouziStartOrderInvoices?.()')>source.indexOf('state.db=initDb()'));
});
