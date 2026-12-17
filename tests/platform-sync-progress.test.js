'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('operations-phase1.js','utf8');
const ui=source.slice(source.indexOf('function platformOrderSyncStamp('),source.indexOf('  function renderConnection('));
const body=source.slice(source.indexOf('function setPlatformSyncProgress('),source.indexOf('  function salesHistoryBaseDate('));
const requestId='a0123456789b01234567';
const finish='2026-12-17T08:33:45Z';
const snap=data=>({exists:!!data,data:()=>data});
const settle=()=>new Promise(resolve=>setImmediate(resolve));

function setup(options={}){
  let observer,breakStream,clock,now=100000,stopped=0,renders=0,writes=0,checks=0;
  const reads=[],notifications=[],button={setAttribute(){}},panel={},clockLabel={},memory=options.memory||new Map();
  const listeners=new Map(),events={addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener:type=>listeners.delete(type)};
  const global={...events,document:{...events,hidden:false},navigator:{onLine:!options.offline},
    sessionStorage:{getItem:key=>memory.get(key),setItem:(key,value)=>memory.set(key,value),removeItem:key=>memory.delete(key)}};
  const ref={id:requestId,async set(row){writes++;assert.equal(row.status,'pending');if(options.fail)throw Error('offline');},
    onSnapshot(fn,err){observer=fn;breakStream=err;return ()=>stopped++;}};
  const state={view:'sync',platformSyncRuns:[],internalProducts:[],inventory:[],platformOrders:[{id:'old'}],
    db:{collection:name=>({doc:id=>{
      if(name!=='requests')return {id,name};
      if(id)assert.equal(id,requestId);
      return ref;
    }})}};
  const ctx={
    state,global,queryAll:selector=>selector.includes('elapsed')?[clockLabel]:selector.includes('progress')?[panel]:[button],
    COLLECTIONS:{platformSyncRequests:'requests',platformSyncRuns:'runs',platformOrders:'orders',inventory:'inventory',products:'products'},
    serverTimestamp:()=>1,userLabel:()=> 'manager',VERSION:'test',clean:x=>String(x||'').trim(),errorMessage:e=>e.message,
    escapeHtml:x=>String(x).replace(/</g,'&lt;'),dateFrom:x=>new Date(x),dateTimeText:x=>x.toISOString().slice(0,16),
    syncTimestampMillis:x=>Date.parse(x)||0,
    Date:class extends Date{static now(){return now;}},
    setInterval:fn=>{clock=fn;return 123;},clearInterval:()=>{clock=null;},
    setTimeout:fn=>queueMicrotask(fn),
    renderKeepingViewport:()=>renders++,toast:(...args)=>notifications.push(args),
    getCollection:async(name,limit,field,dir)=>{
      reads.push([name,limit,field,dir]);
      if(name==='orders'){
        if(options.failRead)throw Error('no data');
        return [{__id:'new'}];
      }
      if(name==='inventory')return [{__id:'tx',createdAt:finish,orderLineId:'new',productId:'p'}];
      throw Error('Unexpected full read '+name);
    },
    getOperationDocument:async doc=>{
      if(doc.name==='runs')return snap({runId:doc.id,status:'completed',summary:options.summary||{fetchedLines:9},startedAt:'2026-12-17T08:32:17Z',finishedAt:'2026-12-17T08:33:41Z'});
      if(doc.name==='products')return snap({currentStock:7});
      assert.equal(doc,ref);
      checks++;
      if(options.failCheck)throw Error('no network');
      return snap(options.progress||{status:'pending'});
    },
    normalizePlatformSyncRun:x=>x,normalizePlatformOrder:x=>({id:x.__id}),normalizeInventory:x=>({...x,id:x.__id}),
    normalizeInternal:(r,id)=>({...r,docId:id}),mergeCatalog:()=>{},
    loadPlatformInventoryQueueErrors:async()=>{},loadPlatformLocalAgent:async()=>{}
  };
  vm.runInNewContext(ui+body,ctx);
  return {state,button,panel,clockLabel,ctx,memory,listeners,notifications,reads,
    get writes(){return writes;},get checks(){return checks;},get renders(){return renders;},get stopped(){return stopped;},
    start:()=>ctx.syncPlatformOrdersNow(),resume:()=>ctx.resumePlatformOrderSync(),failStream:()=>breakStream(Error('disconnected')),
    emit:(status,fields={})=>observer(snap({status,...fields})),
    done:(fields={})=>observer(snap({status:'completed',runId:'r1',finishedAt:finish,...fields})),
    tick:async ms=>{now+=ms;if(clock)clock();await settle();}
  };
}

test('one request, visible stages, single refresh, elapsed seconds and final receipt after rerender',async()=>{
  const x=setup();
  await x.start();await x.start();
  assert.equal(x.writes,1);
  assert.equal(x.button.disabled,true);
  assert.match(x.panel.innerHTML,/等待店內電腦/);
  await x.tick(4000);
  assert.match(x.clockLabel.textContent,/4 秒/);
  await x.emit('running');
  assert.match(x.state.platformSyncMessage,/同步中/);
  await x.emit('running',{stage:'orders'});
  assert.match(x.panel.innerHTML,/平台訂單/);
  await x.emit('running',{stage:'inventory',progressSummary:{orders:{lines:9}}});
  assert.match(x.panel.innerHTML,/9 筆訂單明細/);
  await x.emit('running',{stage:'price'});
  assert.match(x.panel.innerHTML,/核對平台售價/);
  await Promise.all([x.done(),x.done()]);
  assert.equal(x.stopped,1);assert.equal(x.renders,1);assert.equal(x.listeners.size,0);
  assert.equal(x.notifications.length,1);assert.equal(x.button.disabled,false);
  assert.equal(x.memory.size,0);
  assert.equal(x.state.platformOrders[0].id,'new');
  assert.deepEqual(x.reads,[['orders',10000,'orderedAt','desc']]);
  assert.match(x.ctx.platformOrderSyncFeedback(),/同步完成.*08:33:45.*9 筆訂單明細/);
  x.state.platformSyncRuns.unshift({finishedAt:'2026-12-17T09:00:31Z',summary:{priceReport:{}}});
  assert.match(x.ctx.platformOrderSyncTools(),/最近完成.*08:33:45/);
});

test('offline or rejected writes release the button and preserve the order list',async()=>{
  for(const options of [{fail:true},{offline:true}]){
    const x=setup(options);await x.start();
    assert.equal(x.writes,options.offline?0:1);assert.equal(x.button.disabled,false);
    assert.match(x.state.platformSyncMessage,/未送出/);
    assert.equal(x.memory.size,0);assert.equal(x.state.platformOrders[0].id,'old');
  }
});

test('failed and partial results stay visible and escape server text',async()=>{
  const failed=setup();await failed.start();await failed.emit('failed',{error:'<bad>',finishedAt:finish});
  assert.match(failed.panel.innerHTML,/同步失敗.*&lt;bad>/);
  assert.equal(failed.state.platformOrders[0].id,'old');
  for(const [fields,summary] of [[{status:'completed-with-errors'},{}],[{},{processing:{errors:1}}],[{progressSummary:{inventory:{errors:1}}},{}]]){
    const x=setup({summary});await x.start();await x.done(fields);
    assert.match(x.panel.innerHTML,/部分項目待確認/);
    assert.equal(x.notifications[0][2],'warning');
  }
});

test('disconnected listener falls back to the same server request without rewriting it',async()=>{
  const x=setup({progress:{status:'completed',runId:'r1',finishedAt:finish}});
  await x.start();x.failStream();await settle();
  assert.equal(x.checks,1);assert.equal(x.writes,1);assert.equal(x.renders,1);
  assert.match(x.panel.innerHTML,/同步完成/);
});

test('after three offline checks or timeout only retry the existing request',async()=>{
  for(const timeout of [false,true]){
    const opts={failCheck:true},x=setup(opts);await x.start();
    if(timeout)await x.tick(901000);
    else{await x.tick(15000);await x.tick(5000);await x.tick(10000);}
    assert.equal(x.button.disabled,false);assert.equal(x.button.textContent,'重查進度');
    assert.equal(x.listeners.size,0);
    const previous=x.checks;await x.tick(30000);assert.equal(x.checks,previous);
    opts.failCheck=false;opts.progress={status:'completed',runId:'r1',finishedAt:finish};
    await x.start();assert.equal(x.writes,1);assert.equal(x.renders,1);
  }
});

test('page reload restores the originating request and completion does not reset another editor',async()=>{
  const x=setup();await x.start();
  const y=setup({memory:x.memory,progress:{status:'running'}});
  y.resume();await settle();assert.equal(y.writes,0);assert.equal(y.checks,1);
  y.state.view='products';await y.done();
  assert.equal(y.renders,0);assert.equal(y.memory.size,0);
  assert.match(y.ctx.platformOrderSyncFeedback(),/同步完成/);
});

test('refresh failure offers read-only retry and never re-submits a completed request',async()=>{
  const opts={failRead:true},x=setup(opts);await x.start();await x.done();
  assert.equal(x.state.platformOrders[0].id,'old');
  assert.match(x.panel.innerHTML,/尚未更新/);
  assert.match(x.button.textContent,/重新讀取/);
  opts.failRead=false;await x.start();
  assert.equal(x.writes,1);assert.equal(x.renders,1);assert.equal(x.state.platformOrders[0].id,'new');
});

test('only changed stock is refreshed, even when another dataset is already loading',async()=>{
  const x=setup({summary:{changedProducts:1,processing:{applied:1}}});
  x.state.internalProducts=[{docId:'p',currentStock:8},{docId:'other',currentStock:5}];
  await x.start();x.state.loading=true;
  const result=x.done();x.state.loading=false;await result;
  assert.equal(x.state.internalProducts[0].currentStock,7);assert.equal(x.state.internalProducts[1].currentStock,5);
  assert.equal(x.state.inventory[0].id,'tx');
  assert.equal(x.renders,1);
});

test('old queue issues are not mislabelled as a clean sync or double-counted',async()=>{
  const x=setup({summary:{priceSync:{deferred:4,needsReview:3}}});
  await x.start();await x.done({progressSummary:{inventory:{deferred:7,superseded:2},price:{deferred:4,needsReview:3}}});
  assert.match(x.panel.innerHTML,/部分項目待確認/);
  assert.match(x.panel.innerHTML,/售價延後重試 4 項/);
  assert.match(x.panel.innerHTML,/售價待人工確認 3 項/);
  assert.match(x.panel.innerHTML,/庫存延後重試 7 項/);
  assert.match(x.panel.innerHTML,/庫存已有較新異動 2 項/);
});

test('stale read cannot replace a later progress event and foreground return rechecks the same ID',async()=>{
  const x=setup();await x.start();
  let release;
  x.ctx.getOperationDocument=()=>new Promise(resolve=>{release=resolve;});
  x.listeners.get('visibilitychange')();
  await x.emit('running',{stage:'price'});
  release(snap({status:'pending'}));await settle();
  assert.match(x.panel.innerHTML,/核對平台售價/);
  assert.equal(x.writes,1);
  await x.emit('failed');
});

test('a stalled store computer is explained and a late success is still recognized',async()=>{
  const x=setup();await x.start();await x.tick(70000);
  assert.match(x.panel.innerHTML,/仍在等待店內電腦/);
  await x.done();assert.match(x.panel.innerHTML,/同步完成/);
  assert.equal(x.writes,1);
});

test('reload keeps final store completion time separate from the earlier order import and ignores unrelated heartbeat',()=>{
  const x=setup();
  x.state.platformSyncRuns=[{runId:'r1',finishedAt:'2026-12-17T08:32:17Z',status:'completed',summary:{priceSync:{needsReview:4}}}];
  x.state.platformLocalAgent={lastRunId:'r1',lastRunStatus:'completed',lastRunFinishedAt:finish};
  assert.match(x.ctx.platformOrderSyncTools(),/最近部分完成.*08:33:45/);
  x.state.platformLocalAgent.lastRunId='unrelated';
  assert.match(x.ctx.platformOrderSyncTools(),/最近完成.*08:32:17/);
});

test('sync errors and deferred work have separate visible counts',async()=>{
  const x=setup({summary:{inventorySync:{errors:12,deferred:258}}});
  await x.start();await x.done({progressSummary:{price:{errors:2},inventory:{errors:12}}});
  assert.match(x.panel.innerHTML,/庫存同步異常 12 項.*售價同步異常 2 項.*庫存延後重試 258 項/);
});
