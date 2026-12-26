'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
const script=fs.readFileSync(__dirname+'/../shipping-desk.js','utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function pending(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}
const ok=value=>({ok:true,status:200,json:async()=>value});
async function fixture(){
  let notify,now=100;
  const user={getIdToken:async()=> 'test-token'};
  const auth={currentUser:user,onAuthStateChanged(fn){notify=fn;return ()=>{};}};
  const location={origin:'https://example.invalid',search:'?embedded=1'};
  const window={parent:{location,firebase:{auth:()=>auth}},addEventListener(){}};
  const calls=[],timers=[],waits=[];
  const fake={user,calls,timers,waits,advance(ms){now+=ms;},
    respond:body=>body.action==='enqueue'?ok({jobId:'one'}):ok({status:'done',result:42})};
  vm.runInNewContext(script,{window,location,URLSearchParams,Date:{now:()=>now},
    document:{getElementById:()=>({}),querySelectorAll:()=>[]},crypto:{randomUUID:()=> 'fake-id'},
    AbortSignal:{timeout(ms){const controller=new AbortController();timers.push({controller,ms});return controller.signal;}},
    setTimeout(fn,ms){waits.push(ms);now+=ms;fn();},
    fetch:async(url,options)=>{
      const body=JSON.parse(options.body);calls.push(body);
      assert.equal(options.signal,timers.at(-1).controller.signal);
      return fake.respond(body);
    }});
  window.ShippingTransport.ready(async()=>{});
  await notify(user);
  fake.run=()=>window.ShippingTransport.api('/api/process',{key:'fake-order'});
  fake.relogin=async()=>{await notify(null);await notify(user);};
  return fake;
}
test('an expired token wait never enqueues later, and the next request works',async()=>{
  const f=await fixture(),token=pending();
  f.user.getIdToken=()=>token.promise;
  const job=f.run();
  f.timers[0].controller.abort();
  await assert.rejects(job,/尚未送出/);
  token.resolve('late');await settle();
  assert.equal(f.calls.length,0);
  assert.equal(await f.run(),42);
  assert.deepEqual(f.calls.map(c=>c.action),['enqueue','result']);
});
test('a suspended tab checks elapsed wall time even before the abort event',async()=>{
  const f=await fixture(),token=pending();
  f.user.getIdToken=()=>token.promise;
  const job=f.run();
  f.advance(f.timers[0].ms+1);token.resolve('late');
  await assert.rejects(job,/尚未送出/);
  assert.equal(f.calls.length,0);
});
test('signing back in as the same account invalidates a pending write',async()=>{
  const f=await fixture(),token=pending();
  f.user.getIdToken=()=>token.promise;
  const job=f.run();
  await f.relogin();token.resolve('old');
  await assert.rejects(job,/登入已變更/);
  assert.equal(f.calls.length,0);
});
for(const phase of ['fetch','json'])test(phase+' uses the token deadline and never resends an uncertain job',async()=>{
  const f=await fixture(),stage=pending(),token=pending();
  f.user.getIdToken=()=>token.promise;
  f.respond=()=>phase==='fetch'?stage.promise:ok(stage.promise);
  const job=f.run();
  f.advance(f.timers[0].ms-1);token.resolve('test');await settle();
  assert.equal(f.timers.length,1);
  assert.equal(f.calls.length,1);
  f.timers[0].controller.abort();
  await assert.rejects(job,e=>!e.retryable&&/先讀取最新訂單/.test(e.message));
  stage.resolve(phase==='fetch'?ok({jobId:'one'}):{jobId:'one'});await settle();
  assert.equal(f.calls.length,1);
});
test('a lost result token retries only the read for the same job',async()=>{
  const f=await fixture(),token=pending();
  let reads=0;
  f.user.getIdToken=()=>++reads===2?token.promise:Promise.resolve('test');
  const job=f.run();await settle();
  assert.equal(f.timers[1].ms,15000);
  f.timers[1].controller.abort();
  assert.equal(await job,42);
  token.resolve('late');await settle();
  assert.deepEqual(f.calls.map(c=>c.action),['enqueue','result']);
  assert.equal(f.calls[1].jobId,'one');
});
test('incomplete response cannot start a poll without a job id',async()=>{
  const f=await fixture();f.respond=()=>ok({});
  await assert.rejects(f.run(),/先讀取最新訂單/);
  assert.equal(f.calls.length,1);
});
