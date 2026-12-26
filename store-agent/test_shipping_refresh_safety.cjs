const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const source=require('node:fs').readFileSync(__dirname+'/shipping-ui/app.js','utf8');
const snap=(id='1')=>({updated:'2026-12-26T10:00:00+08:00',errors:{},orders:[{
  key:'EasyStore:'+id,externalId:id,orderNo:'TEST12345678'+id,platform:'EasyStore',channel:'蝦皮',stage:'pending',
  date:'2026-12-26',items:[{name:'demo',quantity:1,id:'demo'}]
}]});
function harness(...answers){
  const elements=new Map(),calls=[];
  function element(id){
    if(!elements.has(id))elements.set(id,{value:'',textContent:'',innerHTML:'',addEventListener(){},classList:{toggle(){}},querySelectorAll:()=>[]});
    return elements.get(id);
  }
  const window={addEventListener(){},ShippingTransport:{ready(){},loggedIn:()=>true,api(path){calls.push(path);return answers.shift();}}};
  window.top=window.self=window;
  const document={getElementById:element,querySelector:()=>null,querySelectorAll:()=>[],documentElement:element('html'),addEventListener(){}};
  const ctx=vm.createContext({window,document,setInterval(){},ShippingModel:require('./shipping-ui/model.js')});
  const run=code=>vm.runInContext(code,ctx);
  run(source);
  return {element,calls,window,document,run};
}
test('late initial read and double click never overwrite a manual refresh',async()=>{
  const wait=Promise.withResolvers(),h=harness(wait.promise,snap('2'));
  const load=h.run('initializeWorkbench()'),manual=h.run('refresh()');
  await h.run('refresh()');await manual;
  wait.resolve(snap());await load;
  assert.equal(h.run('data.orders[0].externalId'),'2');
  assert.deepEqual(h.calls,['/api/orders','/api/refresh']);
});
test('logout during refresh discards a late host reply and stops helper calls',async()=>{
  const wait=Promise.withResolvers(),h=harness(wait.promise);
  const manual=h.run('refresh()');
  h.window.ShippingTransport.loggedIn=()=>false;
  let reads=0;
  h.window.YouziLocalMetadata={read(){reads++;}};
  wait.resolve(snap());await manual;
  assert.equal(h.run('data.orders.length'),0);
  assert.equal(h.run('busy||refreshingOrders'),false);
  assert.equal(reads,0);
});
test('invoice selection cannot silently use a full order for a partial website parcel',()=>{
  const h=harness();
  h.run("var web={platform:'EasyStore',channel:'官網',stage:'pending'}");
  assert.throws(()=>h.run('validateInvoiceParcel(web,{lines:[{quantity:1,before:2,total:2}]})'),/分批/);
  assert.throws(()=>h.run("validateInvoiceParcel({...web,stage:'partial'},{lines:[{quantity:1,before:1,total:2}]})"),/分批/);
  h.run('validateInvoiceParcel(web,{lines:[{quantity:2,before:2,total:2}]})');
  h.run("validateInvoiceParcel({channel:'MOMO'},null)");
});
test('partial and older snapshots keep the last list and restore the button',async()=>{
  const h=harness(snap(),{orders:[{key:'incomplete'}]},{...snap('2'),updated:'2025-01-01'},{...snap('3'),updated:'bad-date'});
  await h.run('initializeWorkbench()');
  for(const pattern of [/不完整/,/較舊/,/時間不完整/]){
    await h.run('refresh()');
    assert.match(h.element('notice').textContent,pattern);
    assert.equal(h.element('refresh').disabled,false);
    assert.equal(h.run('data.orders[0].externalId'),'1');
  }
});
test('poll returning after invoice editing starts cannot replace the form or print notice',async()=>{
  const wait=Promise.withResolvers(),h=harness(snap(),wait.promise,snap('3'));
  await h.run('initializeWorkbench()');
  const poll=h.run('pollSnapshot()');
  h.document.querySelector=()=>({});
  wait.resolve(snap('2'));await poll;
  assert.equal(h.run('data.orders[0].externalId'),'1');
  h.document.querySelector=()=>null;
  h.run("notice('送印結果尚未確認',true)");
  await h.run('pollSnapshot()');
  assert.equal(h.run('data.orders[0].externalId'),'3');
  assert.equal(h.element('notice').textContent,'送印結果尚未確認');
});
test('fresh day-first host proof skips duplicate local reads, but old, incomplete or conflicting proof never does',async()=>{
  const payload=snap(),row=payload.orders[0],reads=[];
  Object.assign(row,{shippingDeadlineText:'28-12-2099, 11:59 晚上',deliveryMethod:'店到店',
    shippingDeadlineSource:'EasyStore 蝦皮通路後台',shippingDeadlineVerifiedAt:new Date().toISOString()});
  const h=harness(payload);
  h.window.YouziLocalMetadata={read(rows){reads.push(rows.length);return {results:[]};}};
  await h.run('initializeWorkbench()');
  assert.equal(h.run('currentHostLogistics(data.orders[0])'),true);
  assert.deepEqual(reads,[]);
  for(const patch of [{shippingDeadlineNote:'timeout'},{shippingDeadlineText:'待確認'},
    {shippingDeadlineVerifiedAt:new Date(Date.now()-310000).toISOString()},
    {shippingDeadlineAt:'2099-12-28T11:59:00+08:00',shippingDeadlinePrecision:'minute'}]){
    assert.equal(h.run('currentHostLogistics({...data.orders[0],...'+JSON.stringify(patch)+'})'),false);
  }
});
test('concurrent Shopee metadata reads reuse unchanged bindings and only fetch new rows',async()=>{
  const wait=Promise.withResolvers(),reads=[],next=snap();
  next.orders.push(snap('2').orders[0]);
  const h=harness(snap(),next);
  h.window.YouziLocalMetadata={read(rows){reads.push(rows.map(r=>r.externalId).join(','));return reads.length===1?wait.promise:{results:[]};}};
  await h.run('initializeWorkbench()');
  const manual=h.run('refresh()');
  await new Promise(setImmediate);
  assert.equal(h.run('data.orders.length'),2);
  wait.resolve({results:[]});await manual;
  assert.deepEqual(reads,['1','2']);
  assert.deepEqual(h.calls,['/api/orders','/api/refresh']);
});
