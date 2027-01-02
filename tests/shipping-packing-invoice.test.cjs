'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {database}=require('./helpers/security-fixtures.cjs');
const {createAccess,hash}=require('../functions/shippingDeskAccess');
const {createPackingInvoice}=require('../functions/packingInvoice');

const host='opsSettings/posInvoiceTransport';
const state='shippingDeskPrivate/state';
const queue='shippingInvoiceDeskRequests/';
const shopee={key:'EasyStore:100',orderNo:'261200XY000031',channel:'蝦皮'};
const web={key:'EasyStore:101',orderNo:'#1034',channel:'官網'};
const company={kind:'company',buyer:'12345675',title:'測試樂器企業社'};
const handled={handled:true,handlingAction:'printed',printCount:1};
const quote={basis:'1a'.repeat(32),amount:3384,discount:216,freight:0,items:[
  {id:'21',sku:'A',name:'鍵盤',qty:1,unitPrice:3500},
  {id:'22',sku:'B',name:'譜夾',qty:1,unitPrice:100}
]};
const adjustment={basis:quote.basis,total:3284,reason:'取消譜夾',confirmed:true,
  items:quote.items.map(({sku,...line},i)=>({...line,qty:i?0:1}))};
const request=(action,body)=>({requestId:randomUUID(),action,body});
const select=(id=shopee)=>request('select',{...id,kind:'personal'});
const adjusted=()=>request('select',{...shopee,...company,adjustment});
const lookup=(body=shopee)=>({action:'lookup',ban:company.buyer,body});
const result=({requestId})=>({requestId,action:'result'});

async function fixture(){
  let time=1760000000000;
  const now=()=>time;
  const orders=[shopee,web].map(id=>({...id,platform:'EasyStore',stage:'pending',
    handled:false,printCount:0,items:[{name:'測試商品',quantity:1}],paidAmountStatus:'pending_collection',payableAmount:3384}));
  const {db,rows}=database({
    'opsSettings/inventoryCount':{pinHash:hash('test-only-password')},
    'shippingDeskPrivate/config':{enabled:true,version:'v1'},
    [state]:{agentSeenAt:time,snapshot:{orders,updated:new Date(time).toISOString()}},
    [host]:{shippingDeskEnabled:true,shippingDeskAvailableUntil:time+120000}
  });
  const access=createAccess({db,now});
  const login=async mode=>(await access.login('test-only-password','ip',mode)).token;
  const token=await login('desktop');
  assert.equal((await access.session(token)).desktop,true);
  const lookups=[];
  const desk=createPackingInvoice({db,access,now,findName:async ban=>{
    lookups.push(ban);return {ban,name:company.title};
  }});
  return {rows,access,token,login,lookups,orders:rows.get(state).snapshot.orders,
    call:(cmd,session=token)=>desk(session,cmd),advance:ms=>time+=ms,
    jobs:()=>[...rows.keys()].filter(k=>k.startsWith(queue))};
}

const denied=(promise,status=409)=>assert.rejects(promise,{status});

test('packing invoice requires a current desktop session, independent of the shared PIN alone',async()=>{
  const f=await fixture();
  const mobile=await f.login();
  for(const token of ['', 'test-only-password', mobile]){
    await denied(f.call(select(),token),token===mobile?403:401);
    await denied(f.call(lookup(),token),token===mobile?403:401);
  }
  await f.access.logout(f.token);
  await denied(f.call(select()),401);
  const other=await f.login('desktop');
  f.rows.get('opsSettings/inventoryCount').pinHash=hash('changed-pin');
  await denied(f.call(lookup(),other),401);
  assert.deepEqual(f.jobs(),[]);
  assert.deepEqual(f.lookups,[]);
});

test('pending Shopee and website orders allow company lookup and two- or three-part selection',async()=>{
  const f=await fixture();
  assert.deepEqual(await f.call(lookup()),{ban:company.buyer,name:company.title});
  assert.deepEqual(f.lookups,[company.buyer]);
  assert.deepEqual(f.jobs(),[]);
  for(const req of [request('select',{...shopee,...company}),select(web)]){
    assert.equal((await f.call(req)).status,'pending');
    const job=f.rows.get(queue+req.requestId);
    assert.equal(job.requestId,req.requestId);
    assert.equal(job.action,'select');
    assert.equal(job.status,'pending');
    assert.deepEqual(job.body,req.body);
    assert.ok(job.uid&&job.operator);
    assert.ok(!JSON.stringify(job).includes(f.token));
    assert.ok(job.expiresAtMs>job.createdAtMs&&job.expiresAtMs-job.createdAtMs<=120000);
  }
  assert.equal(f.jobs().length,2);
});

test('packing selection and lookup are bound to one matching pending, unprinted EasyStore order',async()=>{
  const f=await fixture();
  const original={...f.orders[0]};
  for(const patch of [{key:'EasyStore:111'},{orderNo:'261200XY000033'},{channel:'官網'},
      {platform:'MOMO'},{stage:'cancelled'},{stage:'shipped'},{handled:true},
      {printCount:1},{handlingAction:'printed'},{handlingAction:'print_requested'},{recentWebsitePrint:true},
      {stale:true},{handlingChanged:true},handled]){
    f.orders[0]={...original,...patch};
    await denied(f.call(select()));
    await denied(f.call(lookup()));
  }
  f.orders[0]=original;
  await denied(f.call(request('detail',shopee)));
  f.orders.push({...original});
  await denied(f.call(select()));
  await denied(f.call(lookup()));
  assert.deepEqual(f.lookups,[]);
  assert.deepEqual(f.jobs(),[]);
});

test('packing endpoint rejects malformed invoice choices and manager-only commands',async()=>{
  const f=await fixture();
  for(const req of [request('select',{...shopee,...company,buyer:'123'}),
      request('select',{...shopee,...company,title:''}),request('select',{...shopee,kind:'personal',buyer:company.buyer}),
      {...select(),operator:'manager'},{...select(),requestId:'not-a-uuid'},{...lookup(),ban:'00000000'}]){
    await denied(f.call(req),400);
  }
  Object.assign(f.orders[0],handled);
  const invoice={...shopee,number:'ZZ00000001',revision:1};
  for(const [action,body] of [['search',{query:shopee.orderNo}],
      ['reprint',{...invoice,confirm:true}],['retry',{...invoice,confirm:true}],
      ['voidOnly',{...invoice,total:3384,reason:'誤開發票',paperCollected:true,confirm:true}],
      ['return',{...invoice,ref:'R1',quantities:[1],reason:'退貨',evidence:'已收回',consent:true,refund:3384}],
      ['correct',{...invoice,buyer:company.buyer,title:company.title,reason:'統編漏填',evidence:'已收回',
        consent:true,paperRecovered:true,neverDelivered:false,queueClear:false,unreported:true}]]){
    await denied(f.call(request(action,body)),403);
  }
  assert.deepEqual(f.lookups,[]);
  assert.deepEqual(f.jobs(),[]);
});

test('disabled or expired invoice host never receives a new packing selection',async()=>{
  const f=await fixture(),status=f.rows.get(host);
  status.shippingDeskEnabled=false;
  await denied(f.call(select()),503);
  status.shippingDeskEnabled=true;
  f.advance(90000);
  await denied(f.call(select()),503);
  f.advance(30000);
  f.rows.get(state).agentSeenAt+=120000;
  await denied(f.call(select()),503);
  assert.deepEqual(f.jobs(),[]);
});

test('one request has a single owner, no cross-session replay or changed buyer',async()=>{
  const f=await fixture(),other=await f.login('desktop');
  const req=select(),poll=result(req);
  const duplicate=await Promise.all([f.call(req),f.call(req)]);
  assert.deepEqual(duplicate.map(r=>r.status),['pending','pending']);
  assert.equal((await f.call(poll)).status,'pending');
  await denied(f.call({...req,body:{...shopee,...company}}));
  await denied(f.call(req,other),404);
  await denied(f.call(poll,other),404);
  assert.deepEqual(f.jobs(),[queue+req.requestId]);
  const job=f.rows.get(queue+req.requestId);
  assert.deepEqual(job.body,req.body);
  const receipt={saved:true,version:randomUUID(),amount:3384,awaitingTracking:true};
  Object.assign(job,{status:'done',result:receipt});
  assert.deepEqual((await f.call(poll)).result,receipt);
  await denied(f.call(poll,other),404);
  await f.access.logout(f.token);
  await denied(f.call(poll),401);
});

test('handled invoice status is read-only and hides buyer data on poll and replay',async()=>{
  const f=await fixture();
  Object.assign(f.orders[0],handled);
  const req=request('detail',shopee);
  assert.equal((await f.call(req)).status,'pending');
  const job=f.rows.get(queue+req.requestId);
  Object.assign(job,{status:'done',result:{state:'accepted',number:'ZZ00000001',total:3384,
    ...company,items:[{name:'測試商品',value:3384}],canReturn:true,canCorrect:true,paper:true,printed:true}});
  for(const cmd of [result(req),req]){
    const reply=await f.call(cmd);
    assert.equal(reply.status,'done');
    assert.equal(reply.result.state,'accepted');
    assert.equal(reply.result.number,'ZZ00000001');
    for(const field of ['buyer','title','items','canReturn','canCorrect'])assert.ok(!Object.hasOwn(reply.result,field));
    assert.ok(!JSON.stringify(reply).includes(company.buyer));
    assert.ok(!JSON.stringify(reply).includes(company.title));
  }
  assert.deepEqual(f.jobs(),[queue+req.requestId]);
});

test('worker errors and expired requests do not leak partial results or enqueue a second operation',async()=>{
  const f=await fixture(),req=select();
  await f.call(req);
  const job=f.rows.get(queue+req.requestId);
  Object.assign(job,{status:'error',error:'需重新確認',result:{...company}});
  assert.deepEqual(await f.call(result(req)),{status:'error',error:'需重新確認'});
  f.advance(120001);
  for(const cmd of [result(req),req]){
    const expired=await f.call(cmd);
    assert.equal(expired.status,'error');
    assert.match(expired.error,/逾時/);
    assert.equal(expired.result,undefined);
  }
  assert.deepEqual(f.jobs(),[queue+req.requestId]);
  assert.equal(f.rows.get(queue+req.requestId).status,'error');
});

test('a desktop packing quote discloses only original invoice lines and amounts to its own session',async()=>{
  const f=await fixture(),other=await f.login('desktop');
  const req=request('quote',shopee);
  assert.deepEqual(await f.call(req),{status:'pending'});
  const job=f.rows.get(queue+req.requestId);
  assert.deepEqual(job.body,shopee);
  Object.assign(job,{status:'done',result:{...quote,...company,internal:'secret',
    items:quote.items.map(line=>({...line,cost:44,meta:{hidden:true}}))}});
  for(const cmd of [req,result(req)]){
    await denied(f.call(cmd,other),404);
    assert.deepEqual(await f.call(cmd),{status:'done',result:quote});
  }
  job.result.items[0].name={private:'secret'};
  const malformed=await f.call(result(req));
  assert.equal(malformed.status,'error');
  assert.equal(malformed.result,undefined);
  await f.access.logout(f.token);
  await denied(f.call(result(req)),401);
  assert.deepEqual(f.jobs(),[queue+req.requestId]);
});

test('an adjusted packing selection keeps original and invoice totals separate on poll and replay',async()=>{
  const f=await fixture(),req=adjusted(),other=await f.login('desktop');
  assert.deepEqual(await f.call(req),{status:'pending'});
  const job=f.rows.get(queue+req.requestId);
  assert.deepEqual(job.body.adjustment,adjustment);
  await denied(f.call({...req,body:{...req.body,adjustment:{...adjustment,reason:'原因變更'}}}));
  const saved={saved:true,amount:3384,invoiceTotal:3284,version:randomUUID()};
  Object.assign(job,{status:'done',result:{...saved,...company,adjustment,operator:'hidden'}});
  for(const cmd of [req,result(req)]){
    assert.deepEqual(await f.call(cmd),{status:'done',result:saved});
    await denied(f.call(cmd,other),404);
  }
  assert.deepEqual(f.jobs(),[queue+req.requestId]);
});

test('packing quotes and invoice changes cannot cross channels, sessions or shipment state',async()=>{
  const f=await fixture(),mobile=await f.login(),original=f.orders[0];
  const cmds=[request('quote',shopee),adjusted()];
  for(const req of cmds){
    await denied(f.call(req,mobile),403);
    await denied(f.call(req,''),401);
    await denied(f.call({...req,body:{...req.body,...web}}),400);
    await denied(f.call({...req,body:{...req.body,operator:'manager'}}),400);
    for(const patch of [handled,{handlingAction:'reopen'},{printCount:1},{stage:'shipped'},
      {stale:true},{handlingChanged:true},{platformPrinted:true},{platformAcquired:true}]){
      f.orders[0]={...original,...patch};
      await denied(f.call(req));
    }
    f.orders[0]=original;
  }
  for(const cmd of [request('quote',{...shopee,version:'v1'}),request('quote',{...shopee,adjustment}),
    request('select',{...shopee,kind:'personal',adjustment:{...adjustment,confirmed:false}}),
    request('select',{...shopee,kind:'personal',adjustment:{...adjustment,freight:0}})]){
    await denied(f.call(cmd),400);
  }
  f.rows.get(host).shippingDeskEnabled=false;
  for(const req of cmds)await denied(f.call(req),503);
  assert.deepEqual(f.jobs(),[]);
});

test('desktop packing reprint gets only the matching edited packing fields',async()=>{
  const f=await fixture();
  Object.assign(f.orders[0],handled);
  const req=request('detail',shopee);
  await f.call(req);
  const job=f.rows.get(queue+req.requestId);
  const packingAdjustment={original:quote,agreed:adjustment,actor:'private-author'};
  Object.assign(job,{status:'done',result:{state:'pending',number:'ZZ00000001',total:3284,
    printed:true,packingAdjustment,...company}});
  const show=await f.call(result(req));
  assert.deepEqual(show.result.packingAdjustment,{
    original:{items:quote.items,discount:216,freight:0,amount:3384},
    agreed:{items:adjustment.items,total:3284}});
  for (const secret of [quote.basis,company.title,adjustment.reason,'private-author'])
    assert.ok(!JSON.stringify(show).includes(secret));
  job.result.state='accepted';
  assert.equal((await f.call(result(req))).result.packingAdjustment.agreed.total,3284);
  job.result.total=3384;
  assert.equal((await f.call(result(req))).status,'error');
});
