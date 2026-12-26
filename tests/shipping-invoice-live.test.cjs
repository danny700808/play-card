'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const js=require('fs').readFileSync('store-agent/shipping-ui/invoice.js','utf8');
function embed(t){
  const dom=new JSDOM('<iframe></iframe>',{runScripts:'outside-only',url:'https://test.invalid/portal.html'});
  t.after(()=>dom.window.close());
  const parent=dom.window;
  const child=parent.document.querySelector('iframe').contentWindow;
  const d=child.document;
  d.body.innerHTML='<div id="packingApp"><nav id="workTabs"></nav><main id="detail"></main></div>';
  const user={uid:'manager'};
  const calls=[];
  let next,changed;
  const auth={currentUser:user,onAuthStateChanged(fn){changed=fn;fn(user)}};
  parent.firebase={auth:()=>auth,firestore:()=>({collection:()=>({doc:()=>({onSnapshot(opts,fn){next=fn;return ()=>{}}})})}),
    app:()=>({functions:()=>({httpsCallable:name=>async cmd=>{
      calls.push([name,cmd]);return {data:{status:'done',result:{saved:true,version:'v1'}}};
    }})})};
  // jsdom does not navigate local iframes, supply the equivalent document URL.
  child.eval(js.replace('new URLSearchParams(location.search)',"new URLSearchParams('?embedded=1')").replace('W.parent.location.origin!==location.origin','W.parent.location.origin!=="https://test.invalid"'));
  const mount=(r,done=false)=>{
    d.querySelector('#detail').innerHTML='<div class="actions"></div>';
    child.YouziShippingInvoice.mount(r,done,false);
    child.YouziShippingInvoice.historyButton(done?'done':'pending',r.channel);
    return d.querySelector('.si-panel');
  };
  return {d,child,calls,mount,logout:()=>changed(null),status:(p,fromCache=false)=>next({data:()=>p,metadata:{fromCache}})};
}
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
