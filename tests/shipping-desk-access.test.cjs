'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {database}=require('./helpers/security-fixtures.cjs');
const {createAccess,validateCommand,hash}=require('../functions/shippingDeskAccess');
function fixture(){
  let time=Date.now();const salt='test-salt',agent='a'.repeat(43);
  const config={enabled:true,version:'v1',passwordSalt:salt,passwordHash:crypto.scryptSync('old-packing-password',salt,32).toString('hex'),agentHash:hash(agent)};
  const f=database({'opsSettings/inventoryCount':{pinHash:hash('test-only-password')},'shippingDeskPrivate/config':config,'shippingDeskPrivate/state':{agentSeenAt:time,snapshot:{orders:[]}}});
  return {...f,agent,api:createAccess({db:f.db,now:()=>time}),advance:ms=>time+=ms};
}
test('packing password yields a dedicated scope with an eight-hour session',async()=>{
  const f=fixture(),r=await f.api.login('test-only-password','ip');
  const s=await f.api.session(r.token);assert.equal(s.scope,'packing');assert(s.expiresAtMs<=Date.now()+8*3600000);
  assert.equal((await f.api.orders(r.token)).agentOnline,true);
  await assert.rejects(f.api.login('bad','ip'));
  await assert.rejects(f.api.login('old-packing-password','ip'));
  await assert.rejects(f.api.orders('inventory-session-token'));
  f.rows.get('opsSettings/inventoryCount').pinHash=hash('changed-pin');
  await assert.rejects(f.api.orders(r.token));
});
test('logout and password version change revoke all access including document tickets',async()=>{
  const f=fixture(),{token}=await f.api.login('test-only-password','ip');
  await f.api.logout(token);await assert.rejects(f.api.orders(token));
  const b=await f.api.login('test-only-password','ip');
  f.rows.get('shippingDeskPrivate/config').version='v2';
  await assert.rejects(f.api.orders(b.token));
});
test('packing scope cannot run administration, inject URLs, or change timeframe',()=>{
  for(const action of ['config','upload','inventory','provide-document','shell'])assert.throws(()=>validateCommand(action,{}));
  assert.deepEqual(validateCommand('refresh',{days:30}),{days:3});
  assert.throws(()=>validateCommand('process',{key:'../../config.json',fingerprint:'a'.repeat(64)}));
  assert.throws(()=>validateCommand('preview',{key:'Coupang:123',options:{carrier:'https://other'}}));
  assert.equal(validateCommand('document-link',{key:'MOMO:66101900908127:001,002,003'}).key,'MOMO:66101900908127:001,002,003');
  assert.throws(()=>validateCommand('document-link',{key:'MOMO:123:001,,003'}));
  assert.throws(()=>validateCommand('document-link',{key:'MOMO:123:001/secret'}));
});
test('queue is idempotent and each result is bound to the creating session',async()=>{
  const f=fixture(),a=await f.api.login('test-only-password','a'),b=await f.api.login('test-only-password','b');
  const input={command:'handling',body:{key:'Coupang:123',action:'printed'},requestId:'request-1234567890'};
  const one=await f.api.enqueue(a.token,input),two=await f.api.enqueue(a.token,input);assert.equal(one.jobId,two.jobId);
  await assert.rejects(f.api.result(b.token,one.jobId));
  await assert.rejects(f.api.enqueue(a.token,{...input,body:{key:'Coupang:123',action:'shipped'}}));
  await assert.rejects(f.api.poll('bad'));
  const {job}=await f.api.poll(f.agent);assert.equal(job.id,one.jobId);
  assert.equal((await f.api.poll(f.agent)).job,null);
  await f.api.complete(f.agent,job.id,job.claim,{ok:true});
  assert.equal((await f.api.result(a.token,job.id)).status,'done');
});
test('offline agent blocks requests, revoked sessions cannot execute queued jobs',async()=>{
  const f=fixture(),{token}=await f.api.login('test-only-password','a');
  const r=await f.api.enqueue(token,{command:'refresh',body:{},requestId:'refresh-123456789'});
  await f.api.logout(token);assert.equal((await f.api.poll(f.agent)).job,null);
  assert.equal(f.rows.get('shippingDeskJobs/'+r.jobId).status,'error');
  const b=await f.api.login('test-only-password','b');f.advance(91000);
  await assert.rejects(f.api.enqueue(b.token,{command:'refresh',body:{},requestId:'refresh-123456780'}));
});
test('signed document is bound to active packing session and expires',async()=>{
  const f=fixture(),{token}=await f.api.login('test-only-password','a'),owner=await f.api.session(token),id='a'.repeat(64),ticket='b'.repeat(43);
  f.rows.set('shippingDeskJobs/'+id,{owner:owner.id,status:'done',expiresAtMs:Date.now()+10000,documentTicketHash:hash(ticket)});
  assert(await f.api.document(id,ticket));
  await assert.rejects(f.api.document(id,'x'.repeat(43)));
  await f.api.logout(token);await assert.rejects(f.api.document(id,ticket));
});
test('login attempts are limited before doing password work',async()=>{
  const f=fixture();for(let i=0;i<12;i++)await assert.rejects(f.api.login('wrong','attacker'));
  await assert.rejects(f.api.login('test-only-password','attacker'),e=>e.status===429);
});

const invoice={action:'enqueue',command:'shopee-invoice',requestId:crypto.randomUUID(),
  body:{key:'EasyStore:123',orderNo:'261200XY000031',tracking:'SPX-TW-0123',version:crypto.randomUUID()}};
test('Shopee invoice requests accept only a matching identifier format and a v4 selection version',()=>{
  const {command,body}=invoice;
  assert.deepEqual(validateCommand(command,body),body);
  for(const tracking of ['A-12','a'.repeat(64)])assert.equal(validateCommand(command,{...body,tracking}).tracking,tracking);
  const malformed=[null,[],Object.create(body),{...body,amount:1},{...body,buyer:'other'},{...body,uid:'manager'}];
  for(const k of Object.keys(body)){
    const missing={...body};delete missing[k];
    malformed.push(missing,{...body,[k]:[body[k]]},{...body,[k]:body[k]+'\n'});
  }
  for(const [field,values] of Object.entries({
    key:['Coupang:123','MOMO:123:001','EasyStore:','EasyStore:1/2','EasyStore:'+'1'.repeat(31)],
    orderNo:['#123','261200xy000031','261200XY0000310','261200XY00003'],
    tracking:['','abc','A'.repeat(65),'SPX 123','台中123','123/456','A_BC'],
    version:['review-'+body.version,'bad',body.version.slice(0,14)+'1'+body.version.slice(15),
      body.version.slice(0,19)+'0'+body.version.slice(20)]
  }))for(const v of values)malformed.push({...body,[field]:v});
  for(const input of malformed)assert.throws(()=>validateCommand(command,input),{status:400});
});
test('only a valid desktop session can submit or retrieve its own Shopee invoice job through packing login',async()=>{
  const f=fixture(),mobile=await f.api.login('test-only-password','m');
  const desktop=await f.api.login('test-only-password','d','desktop');
  await assert.rejects(f.api.enqueue(mobile.token,invoice),{status:403});
  await assert.rejects(f.api.enqueue(desktop.token,{...invoice,operator:'manager'}),{status:400});
  await assert.rejects(f.api.enqueue(desktop.token,{...invoice,requestId:[invoice.requestId]}),{status:400});
  assert.equal((await f.api.poll(f.agent)).job,null);
  const job=await f.api.enqueue(desktop.token,invoice);
  assert.deepEqual(await f.api.enqueue(desktop.token,invoice),job);
  await assert.rejects(f.api.result(mobile.token,job.jobId),{status:404});
  await assert.rejects(f.api.enqueue(desktop.token,{...invoice,body:{...invoice.body,tracking:'OTHER'}}),{status:409});
  const {job:work}=await f.api.poll(f.agent);
  assert.equal(work.command,invoice.command);
  assert.deepEqual(work.body,invoice.body);
  assert.equal((await f.api.poll(f.agent)).job,null);
  const next=await f.api.enqueue(desktop.token,{...invoice,requestId:crypto.randomUUID()});
  f.rows.get('shippingDeskSessions/'+hash(desktop.token)).desktop=false;
  assert.equal((await f.api.poll(f.agent)).job,null);
  assert.equal(f.rows.get('shippingDeskJobs/'+next.jobId).status,'error');
});
test('a current manager identity also supports the same narrow Shopee invoice command',async()=>{
  const f=fixture(),token='valid.system.token';
  let allowed=true;
  const api=createAccess({db:f.db,requireManager:async req=>{
    assert.equal(req.headers.authorization,'Bearer '+token);
    if(!allowed)throw Error('denied');
    return {uid:'operator',auth_time:10,exp:Math.floor(Date.now()/1000)+3600};
  }});
  const {jobId}=await api.enqueue(token,invoice);
  const {job}=await api.poll(f.agent);
  assert.equal(job.id,jobId);
  assert.deepEqual(job.body,invoice.body);
  allowed=false;
  await assert.rejects(api.enqueue(token,invoice),/denied/);
  await assert.rejects(api.result(token,jobId),/denied/);
});
