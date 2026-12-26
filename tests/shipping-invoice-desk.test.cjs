'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {database}=require('./helpers/security-fixtures.cjs');
const {createDesk,validateCommand}=require('../functions/shippingInvoiceDesk');

const host='opsSettings/posInvoiceTransport';
const queue='shippingInvoiceDeskRequests/';
const base={key:'EasyStore:100',channel:'蝦皮',orderNo:'261200XY000031'};
const web={key:'EasyStore:101',channel:'官網',orderNo:'#1034'};
const pending={status:'pending'};
const request=(action,body,requestId=randomUUID())=>({action,body,requestId});
function fixture() {
  let clock=1760000000000;
  const {db,rows}=database({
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
