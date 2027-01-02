'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {database}=require('./helpers/security-fixtures.cjs');
const {createDesk,validateCommand}=require('../functions/shippingInvoiceDesk');

const host='opsSettings/posInvoiceTransport';
const queue='shippingInvoiceDeskRequests/';
const state='shippingDeskPrivate/state';
const base={key:'EasyStore:100',channel:'蝦皮',orderNo:'261200XY000031'};
const web={key:'EasyStore:101',channel:'官網',orderNo:'#1034'};
const quote={basis:'a1'.repeat(32),amount:3384,discount:216,freight:50,items:[
  {id:'11',sku:'A-1',name:'電子琴',qty:1,unitPrice:3500},
  {id:'12',sku:'B-1',name:'琴譜',qty:1,unitPrice:50}
]};
const adjustment={basis:quote.basis,confirmed:true,total:3334,reason:'原訂琴譜取消',
  items:quote.items.map(({sku,...line},index)=>({...line,qty:index?0:1}))};
const adjusted={...base,kind:'personal',adjustment};
const pending={status:'pending'};
const request=(action,body,requestId=randomUUID())=>({action,body,requestId});
function fixture() {
  let clock=1760000000000;
  const {db,rows}=database({
    [state]:{agentSeenAt:clock,snapshot:{orders:[{...base,platform:'EasyStore',stage:'pending'}]}},
    [host]:{shippingDeskEnabled:true,shippingDeskAvailableUntil:clock+120000},
    'admins/a':{email:'a@example.test',status:'active'},
    'admins/b':{email:'b@example.test',status:'active'},
    'employees/staff':{email:'staff@example.test',role:'staff',status:'active'}
  });
  const auth={verifyIdToken:async (token,revoked)=>{
    assert.equal(revoked,true);
    if(!['a','b','staff','claimless'].includes(token))throw Error('invalid token');
    return {uid:token,email:token==='claimless'?'a@example.test':token+'@example.test',
            employee:true,manager:token!=='claimless',name:'主管 '+token};
  }};
  const desk=createDesk({db,auth,now:()=>clock});
  return {rows,call:(data,token='a',uid=token)=>desk({data,auth:{uid},
      rawRequest:{headers:{authorization:'Bearer '+token}}}),advance:ms=>clock+=ms};
}
test('packing PIN, staff, inactive manager, mismatched identity and missing claims are denied before validation',async()=>{
  const {rows,call}=fixture();
  for(const token of ['','pin','staff','claimless']) await assert.rejects(call({},token),{code:'permission-denied'});
  await assert.rejects(call({},'a','b'),{code:'permission-denied'});
  rows.get('admins/a').status='disabled';
  await assert.rejects(call(request('search',{query:'ABC'})),{code:'permission-denied'});
  assert.equal([...rows.keys()].some(k=>k.startsWith(queue)),false);
});
test('first submit owns exactly one queue entry across races, polls and argument reordering',async()=>{
  const {call,rows}=fixture();
  const req=request('select',{...base,kind:'company',buyer:'12345675',title:'資料測試有限公司'});
  const replay={...req,body:Object.fromEntries(Object.entries(req.body).reverse())};
  const path=queue+req.requestId;
  const results=await Promise.all([call(req),call(replay),call(req)]);
  assert.deepEqual(results,[pending,pending,pending]);
  const job=rows.get(path);
  assert.equal(job.uid,'a');assert.equal(job.operator,'主管 a');
  assert.equal(job.createdAtMs,1760000000000);assert.equal(job.expiresAtMs-job.createdAtMs,120000);
  assert.equal(job.requestId,req.requestId);assert.equal(job.status,'pending');
  assert.equal([...rows.keys()].filter(k=>k.startsWith(queue)).length,1);
  await assert.rejects(call({...req,body:{...req.body,title:'不同抬頭'}}),{code:'already-exists'});
  await assert.rejects(call(request('detail',base,req.requestId)),{code:'already-exists'});
  await assert.rejects(call(req,'b'),{code:'not-found'});
  const poll={action:'result',requestId:req.requestId};
  await assert.rejects(call(poll,'b'),{code:'not-found'});
  await assert.rejects(call({...poll,requestId:randomUUID()}),{code:'not-found'});
  assert.deepEqual(await call(poll),pending);
  Object.assign(job,{status:'running',result:{notReady:true}});
  assert.deepEqual(await call(poll),pending);
  Object.assign(job,{status:'done',result:{selected:true},internal:'not in response'});
  assert.deepEqual(await call(poll),{status:'done',result:{selected:true}});
  assert.deepEqual(await call(req),await call(poll));
  rows.get('admins/a').status='disabled';
  await assert.rejects(call(poll),{code:'permission-denied'});
});
test('offline or disabled hosts receive no commands, expired requests cannot be replayed',async()=>{
  const {call,rows,advance}=fixture();
  const req=request('reprint',{...base,number:'ZZ00000001',revision:1,confirm:true});
  const path=queue+req.requestId;
  const cfg=rows.get(host);
  cfg.shippingDeskEnabled=false;
  assert.equal((await call(req)).status,'error');assert.ok(!rows.has(path));
  cfg.shippingDeskEnabled=true;cfg.shippingDeskAvailableUntil=1760000000000;
  assert.equal((await call(req)).status,'error');assert.ok(!rows.has(path));
  cfg.shippingDeskAvailableUntil+=500000;
  assert.deepEqual(await call(req),pending);
  const job=rows.get(path);Object.assign(job,{status:'error',error:'副機離線',result:{secret:true}});
  assert.deepEqual(await call({action:'result',requestId:req.requestId}),{status:'error',error:'副機離線'});
  advance(120000);
  assert.match((await call(req)).error,/逾時/);
  assert.equal(rows.get(path).status,'error');
});
test('manager-only void uses one queue request for a current invoice, never a correction or a refund',async()=>{
  const {call,rows,advance}=fixture();
  const body={...base,number:'ZZ00000001',revision:1,total:1200,reason:'誤開發票',confirm:true,paperCollected:true};
  const cmd=request('voidOnly',body),cfg=rows.get(host);
  await assert.rejects(call(cmd,'staff'),{code:'permission-denied'});
  assert.equal((await call(cmd)).status,'error');
  Object.assign(cfg,{manualVoidProtocol:1,manualVoidUntil:1760000060000});
  for(const patch of [{confirm:false},{reason:'不明原因'},{paperCollected:1},{total:0},{revision:2},{number:''},
                      {stockChoices:[]},{cancelSale:true},{change:{}},{buyer:'12345675'},{voidBy:'不明經辦人'}]){
    await assert.rejects(call(request('voidOnly',{...body,...patch})),{code:'invalid-argument'});
  }
  assert.ok(!rows.has(queue+cmd.requestId));
  assert.deepEqual(await call(cmd),pending);assert.deepEqual(await call(cmd),pending);
  const job=rows.get(queue+cmd.requestId);
  assert.equal(job.action,'voidOnly');assert.equal(job.operator,'主管 a');assert.deepEqual(job.body,body);
  assert.equal([...rows.keys()].filter(k=>k.startsWith(queue)).length,1);
  const webReq=request('voidOnly',{...body,...web,revision:3});
  assert.deepEqual(await call(webReq),pending);
  advance(60000);assert.equal((await call(request('voidOnly',body))).status,'error');
});
test('only explicit channel and valid fields are forwarded, no operator spoofing',async()=>{
  const {call,rows}=fixture();
  const receipt={number:'ZZ00000001',revision:1};
  const correct={...base,...receipt,buyer:'12345675',title:'測試樂器行',reason:'統編漏填',evidence:'原聯已收回',
            consent:true,paperRecovered:true,neverDelivered:false,queueClear:false,unreported:true};
  const credit={...web,...receipt,ref:'R1',quantities:[1,0],reason:'退貨',evidence:'已確認',consent:true,refund:1050};
  for(const [act,body] of [['search',{query:'ＺＺ-00000001'}],['search',{query:'#7'}],['detail',base],['correct',correct],
          ['correct',{...correct,neverDelivered:true,paperRecovered:false,queueClear:true}],
          ['return',credit],['retry',{...web,...receipt,confirm:true}],['select',{...web,kind:'personal',buyer:'',title:''}]]){
    const req=request(act,body);
    assert.deepEqual(await call(req),pending);
    assert.deepEqual(rows.get(queue+req.requestId).body,body);
  }
  const bad = [
    request('result',{uid:'a'}),request('document-link',base),request('constructor',base),
    request('search',{query:'  '}),request('search',{query:'12'}),request('detail',{...base,key:'MOMO:1:1'}),
    request('correct',{...correct,reason:'a'.repeat(21)}),request('reprint',{...web,confirm:true}),
    request('detail',{...web,channel:'酷澎'}),request('detail',{...base,channel:'LINE'}),
    request('detail',{...base,orderNo:'#1234'}),request('detail',{...base,number:'ZZ0000'}),
    request('detail',{...base,revision:-1}),request('search',{query:'x'.repeat(20000)}),
    request('detail',base,'no-uuid'),{...request('detail',base),operator:'a'},
    request('select',{...web,kind:'company',buyer:'12345675',title:''}),
    request('select',{...web,kind:'personal',buyer:'12345675'}),request('reprint',{...base,confirm:1}),
    request('retry',{...web,confirm:false}),request('correct',{...correct,unreported:false}),
    request('correct',{...correct,paperRecovered:false,neverDelivered:true}),
    request('correct',{...correct,consent:false}),request('return',{...credit,quantities:[-1]}),
    request('return',{...credit,quantities:[0,0]}),request('return',{...credit,refund:1.2}),
    request('return',{...credit,refund:0}),request('return',{...credit,ref:'R\n1'})
  ];
  for(const data of bad) assert.throws(()=>validateCommand(data),{code:'invalid-argument'});
});
test('manager quotes are owner-bound and disclose only the invoice basis, amounts and original items',async()=>{
  const {call,rows,advance}=fixture();
  const req=request('quote',base),poll=request('result',undefined,req.requestId);
  await assert.rejects(call(req,'staff'),{code:'permission-denied'});
  assert.deepEqual(await call(req),pending);
  const job=rows.get(queue+req.requestId);
  assert.deepEqual(job.body,base);
  Object.assign(job,{status:'done',result:{...quote,buyer:'hidden',internal:true,
    items:quote.items.map(i=>({...i,cost:123,meta:{secret:true}}))}});
  for(const cmd of [req,poll]){
    await assert.rejects(call(cmd,'b'),{code:'not-found'});
    assert.deepEqual(await call(cmd),{status:'done',result:quote});
  }
  job.result.items[0].sku={secret:true};
  const failed=await call(poll);
  assert.equal(failed.status,'error');
  assert.equal(failed.result,undefined);
  job.result=quote;
  advance(120000);
  assert.equal((await call(poll)).status,'error');
});
test('a manager can adjust one pending Shopee invoice while retaining the buyer total and zero-quantity lines',async()=>{
  const {call,rows}=fixture();
  const req=request('select',adjusted);
  assert.deepEqual(await call(req),pending);
  const job=rows.get(queue+req.requestId);
  assert.deepEqual(job.body,adjusted);
  await assert.rejects(call({...req,body:{...adjusted,adjustment:{...adjustment,reason:'其他原因'}}}),
    {code:'already-exists'});
  const saved={saved:true,version:randomUUID(),amount:3384,invoiceTotal:3334};
  Object.assign(job,{status:'done',result:saved});
  assert.deepEqual(await call(req),{status:'done',result:saved});
  assert.doesNotThrow(()=>validateCommand(request('select',{...adjusted,kind:'company',buyer:'12345675',
    title:'樂器行',version:'v1',adjustment:{...adjustment,reason:'𠮷'.repeat(80),
      items:[{...adjustment.items[0],name:'𠮷'.repeat(100),id:'9'.repeat(30)}]}})));
});
test('manager quotes and adjusted selections reject stale, changed, unlisted and previously handled shipments',async()=>{
  const {call,rows}=fixture();
  const live=rows.get(state),[original]=live.snapshot.orders;
  const rejectBoth=async()=>{
    for(const req of [request('quote',base),request('select',adjusted)]){
      assert.equal((await call(req)).status,'error');
      assert.equal(rows.has(queue+req.requestId),false);
    }
  };
  for(const orders of [[],[original,original],...[{orderNo:'261200XY000032'},{channel:'官網'},{handled:true},
    {handlingAction:'reopen'},{stage:'shipped'},{stale:true},{handlingChanged:true},{printCount:1},
    {platformPrinted:true},{platformAcquired:true}].map(patch=>[{...original,...patch}])]){
    live.snapshot.orders=orders;
    await rejectBoth();
  }
  live.snapshot.orders=[original];
  live.agentSeenAt-=90000;
  await rejectBoth();
});
test('only identity is accepted for a quote and only a complete bounded adjustment for Shopee select',()=>{
  const bad=[
    request('quote',web),request('select',{...adjusted,...web}),request('detail',{...base,adjustment}),
    ...[{version:'v1'},{number:'ZZ00000001'},{revision:1},{amount:3384},{kind:'personal'},{adjustment}]
      .map(extra=>request('quote',{...base,...extra})),
    ...[{invoiceTotal:3334},{number:'ZZ00000001'},{revision:1},{amount:3384},{adjustment:null}]
      .map(extra=>request('select',{...adjusted,...extra}))
  ];
  const line=adjustment.items[0];
  const invalidLine=[{id:11},{id:''},{id:'one'},{id:'1'.repeat(31)},{name:' '},{name:'a\nb'},
    {name:'\ud800'},{name:'𠮷'.repeat(101)},{qty:1.2},{qty:-1},{qty:1e9},{qty:true},{qty:'1'},
    {unitPrice:0},{unitPrice:1.2},{unitPrice:-1},{unitPrice:1e9},{unitPrice:'20'},
    {sku:'extra'},{lineTotal:3500},{discount:1}];
  for(const patch of [{basis:'z'.repeat(64)},{basis:'a'.repeat(63)},{basis:null},{reason:' '},
    {reason:'𠮷'.repeat(81)},{reason:'買家\n要求'},{confirmed:1},{confirmed:false},{total:0},
    {total:1.5},{total:'3334'},{total:1e9},{freight:50},{discount:216},{items:[]},{items:null},
    {items:[null]},{items:[line,line]},{items:[{...line,qty:0}]},
    {items:[line,{...line,id:'2',qty:0,unitPrice:0}]},
    ...invalidLine.map(p=>({items:[{...line,...p}]}))]){
    bad.push(request('select',{...adjusted,adjustment:{...adjustment,...patch}}));
  }
  for(const field of Object.keys(adjustment)){
    const missing={...adjustment};
    delete missing[field];
    bad.push(request('select',{...adjusted,adjustment:missing}));
  }
  for(const cmd of bad)assert.throws(()=>validateCommand(cmd),{code:'invalid-argument'});
});

test('manager-only discount and mixed returns validate one entry per line and refuse replay changes',async()=>{
  const {call,rows}=fixture();
  const body={...base,number:'ZZ00000001',revision:1,ref:'R-1',consent:true,evidence:'測試同意',
    reason:'退差價',quantities:[0,0],discounts:[1000,0],refund:1000,printSlip:true};
  const req=request('return',body);
  await assert.rejects(call(req,'staff'),{code:'permission-denied'});
  assert.deepEqual(await call(req),pending);
  assert.deepEqual(await call(req),pending);
  assert.deepEqual(rows.get(queue+req.requestId).body,body);
  await assert.rejects(call({...req,body:{...body,discounts:[0,1000]}}),{code:'already-exists'});
  for(const patch of [{quantities:[1,0]},{discounts:[0]},{discounts:[true,0]},{discounts:[1.1,0]},
                      {discounts:[-1,1001]},{discounts:[0,0]},{discounts:[1001,0]},
                      {quantities:[0,1]},{discounts:null},{discounts:'1000'},
                      {refund:999},{printSlip:1},{printSlip:'true'},{consent:false},{channel:'MOMO'},{channel:'Coupang'},{restock:1}]){
    await assert.rejects(call(request('return',{...body,...patch})),{code:'invalid-argument'});
  }
  const mixed=request('return',{...body,...web,quantities:[0,1],refund:1001});
  assert.deepEqual(await call(mixed),pending);
  assert.equal([...rows.keys()].filter(k=>k.startsWith(queue)).length,2);
});

test('折讓單列印只接受原單和折讓識別，禁止檔案、路徑或跨來源',()=>{
  const body={scope:'pos',id:'desk123',number:'ZZ00000000',allowanceNumber:'A0123456789ABCDE',copy:false};
  const send=patch=>validateCommand(request('printAllowance',{...body,...patch}));
  send({});send({scope:'manual',id:'manual-ref-%23123',copy:true});
  for(const patch of [{scope:'manual'},{id:'abc/test'},{scope:'../'},{pdf:'anything'},{copy:'true'},
    {number:'wrong'},{allowanceNumber:'ZZ00000099'},{refund:1000}])assert.throws(()=>send(patch));
});
