const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
function fixture(embedded=true,device=null,picking=false){
  let listener,reads=0;const requests=[],elements={};
  const element=id=>elements[id]??={hidden:false,value:'',addEventListener(){},classList:{toggle(){}}};
  const user={getIdToken:async()=> 'verified.firebase.token'};
  const auth={currentUser:user,onAuthStateChanged(fn){listener=fn;return ()=>{};}};
  const location={origin:'https://danny700808.github.io',search:embedded?'?embedded=1':''};
  const window={parent:{location,firebase:{auth:()=>auth}},addEventListener(){}};
  const redirects=[];
  location.replace=url=>redirects.push(url);
  if(device){
    window.top=window.parent=window;
    window.navigator=device;
    window.YouziMobilePicking={active:()=>picking};
  }
  const context={window,location,URLSearchParams,AbortSignal,document:{getElementById:element,querySelectorAll:()=>[]},
    localStorage:{getItem(){reads++;return null;},removeItem(){}},sessionStorage:{getItem(){reads++;return null;},removeItem(){}},
    fetch:async(url,options)=>{requests.push(options);return {ok:true,json:async()=>({orders:[],agentOnline:true})};}};
  vm.runInNewContext(fs.readFileSync('shipping-desk.js','utf8'),context);
  return {window,auth,user,elements,requests,redirects,reads:()=>reads,notify:async u=>{auth.currentUser=u;await listener(u);}};
}
test('portal entry uses parent Firebase identity without password or stored packing session',async()=>{
  const f=fixture();let starts=0;
  f.window.ShippingTransport.ready(async()=>{starts++;await f.window.ShippingTransport.api('/api/orders');});
  assert(!f.elements.packingLogin.innerHTML.includes('type="password"'));
  assert.equal(f.reads(),0);
  await f.notify(f.user);
  assert.equal(starts,1);assert.equal(f.elements.packingLogin.hidden,true);
  assert.equal(f.requests[0].headers.Authorization,'Bearer verified.firebase.token');
  assert.equal(JSON.parse(f.requests[0].body).action,'orders');
  await f.notify(null);
  assert.equal(f.elements.packingApp.hidden,true);assert.equal(f.window.ShippingTransport.loggedIn(),false);
  await assert.rejects(f.window.ShippingTransport.api('/api/orders'));
  assert.equal(f.requests.length,1);
});
test('missing system login stays locked and never calls the API',async()=>{
  const f=fixture();f.window.ShippingTransport.ready(()=>assert.fail('must not start'));
  await f.notify(null);assert.equal(f.requests.length,0);assert.equal(f.elements.packingApp.hidden,true);
});
test('desktop bookmarks route to authenticated shipping, even with a copied embedded flag',()=>{
  for(const flag of [false,true]){
    const f=fixture(flag,{userAgent:'Windows',platform:'Win32',maxTouchPoints:0});
    f.window.ShippingTransport.ready(()=>assert.fail('no standalone start'));
    assert.deepEqual(f.redirects,['portal.html#shipping']);
    assert.equal(f.window.ShippingTransport.loggedIn(),false);
    assert.equal(f.window.ShippingTransport.managesInvoices,false);
    assert.equal(f.elements.packingLogin.hidden,true);
    assert.equal(f.requests.length,0);
    assert.equal(f.reads(),0);
  }
});
test('standalone phone and tablet picking keep the password gate without invoice privileges',()=>{
  for(const [device,picking] of [[{userAgent:'iPhone'},false],[{userAgent:'Android'},false],
    [{userAgent:'Macintosh',platform:'MacIntel',maxTouchPoints:5},false],[{userAgent:'Mobile'},true]]){
    const f=fixture(false,device,picking);
    f.window.ShippingTransport.ready(()=>assert.fail('no unauthenticated start'));
    assert.deepEqual(f.redirects,[]);
    assert.equal(f.window.ShippingTransport.managesInvoices,false);
    assert.equal(f.elements.packingLogin.hidden,false);
    assert.equal(f.requests.length,0);
    assert.equal(f.reads(),0);
  }
});
