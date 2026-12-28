const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const model=require('./shipping-ui/model.js');
const source=fs.readFileSync(__dirname+'/shipping-ui/app.js','utf8').split("$('refresh').addEventListener")[0];
const tick=()=>new Promise(setImmediate);
function harness({channel='MOMO',saved=false,printFailure=false,saveFailure=false,delay=false,refreshFailure=false,metadataDelay=false}={}){
  const elements=new Map(),calls=[],prints=[];let releases={},dialogs=0;
  function element(id){if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',textContent:'',hidden:false,disabled:false,open:false,append(){},
    classList:{toggle(){}},querySelectorAll:()=>[],addEventListener(){},showModal(){dialogs++;this.open=true;},close(){this.open=false;}});return elements.get(id);}
  const row={key:['官網','蝦皮'].includes(channel)?'EasyStore:123':channel+':123',externalId:'123',orderNo:'TEST1234567890',platform:['蝦皮','官網','LINE'].includes(channel)?'EasyStore':channel==='酷澎'?'Coupang':'MOMO',
    channel,stage:'pending',date:'2026-11-20',handled:false,tracking:saved?'TRACK':'',documentReady:saved,canCreate:!saved,canDownload:saved,
    carrierCode:'TWL_HCT',items:[{id:'1',name:'TEST ITEM',quantity:1,sku:'123'}],paidAmountStatus:'confirmed',paidAmount:'1800',paidCurrency:'TWD',
    ...(['官網','LINE'].includes(channel)?{documentType:'postal-address-v1',shippingMethod:'postal'}:{})};
  const rows=[row];
  const snapshot=()=>({orders:rows,errors:{},days:3,updated:new Date().toISOString()});
  const window={};window.self=window;window.top=window;
  window.ShippingTransport={loggedIn:()=>true,api:async(path,body)=>{
    calls.push({path,body});
    if(path==='/api/refresh'){
      if(delay)await new Promise(resolve=>releases.refresh=resolve);
      if(refreshFailure)throw Error('host offline');return snapshot();
    }
    if(path==='/api/orders')return snapshot();
    if(path==='/api/es-print-sync'){if(saveFailure&&!releases.allowSync)throw Error('offline');row.handled=true;return {ok:true,stage:'shipped'};}
    if(path==='/api/momo-parcels' && body.selectedSeqs){
      const selected=row.items.filter(i=>body.selectedSeqs.includes(i.id)),left=row.items.filter(i=>!body.selectedSeqs.includes(i.id));
      const make=items=>({...row,key:'MOMO:123:'+items.map(i=>i.id).join(','),items});
      const batch=make(selected);rows.splice(0,1,batch,make(left));return {key:batch.key};
    }
    const current=rows.find(r=>r.key===body?.key)||row;
    if(path==='/api/preview' && current.canLookupShopeeOriginal)return {action:'original',key:current.key,orderNo:current.orderNo,tracking:'TRACK'};
    if(path==='/api/preview')return {...current,action:'create',fingerprint:'F'};
    if(path==='/api/process'){current.documentReady=true;current.handlingAction='acquired';current.handled=true;return {};}
    if(path==='/api/document-link')return {print:'/saved.pdf'};
    if(['/api/print-event','/api/handling'].includes(path)){if(saveFailure)throw Error('save offline');return {};}
    throw Error('Unexpected '+path);
  }};
  window.YouziLocalPrint={reset(){},async printDocument(row,links,submitted,options){
    prints.push({row,links,options});options.onStatus('準備中');
    if(delay)await new Promise(resolve=>releases.print=resolve);
    if(printFailure)throw Error('送印結果尚未確認');
    if(options.isActive())await submitted();
  }};
  window.YouziShopeeBridge={cancel(){},async getDocument(row,progress,options){calls.push({path:'helper',options});return {tracking:'TRACK',pdf:new Uint8Array([1,2,3])};}};
  window.YouziLocalMetadata={async read(){calls.push({path:'metadata'});if(metadataDelay)await new Promise(resolve=>releases.metadata=resolve);return {results:[],verifiedAt:new Date().toISOString()};}};
  const timers=new Map();let clock=100000,timerId=0;
  class Clock extends Date{static now(){return clock;}}
  const context=vm.createContext({window,ShippingModel:model,document:{createElement:id=>element(id),getElementById:element,querySelector:()=>null,documentElement:{classList:{toggle(){}}}},row,Blob,URL:{createObjectURL:()=>'/blob.pdf',revokeObjectURL(){}},Uint8Array,
    crypto:require('node:crypto'),localStorage:{items:new Map(),getItem(k){return this.items.get(k);},setItem(k,v){this.items.set(k,v);}},Date:Clock,setInterval:callback=>{timers.set(++timerId,callback);return timerId;},clearInterval:id=>timers.delete(id)});
  vm.runInContext(source+'\ndata.orders=[row];selected=row.key;',context);
  return {row,rows,calls,prints,releases,element,timers,advance:ms=>{clock+=ms;for(const callback of timers.values())callback();},dialogs:()=>dialogs,run:code=>vm.runInContext(code,context)};
}
for(const channel of ['蝦皮','MOMO','酷澎','官網','LINE'])test(channel+' one click acquires and prints without opening a preview, then returns to pending',async()=>{
  const h=harness({channel});await h.run('printOrder(row)');
  assert.equal(h.prints.length,1);assert.equal(h.dialogs(),0);assert.equal(h.run('activeWork'),'pending');assert.equal(h.row.handled,true);
  assert.ok(h.calls.some(c=>c.path===(channel==='蝦皮'?'/api/handling':channel==='官網'?'/api/es-print-sync':'/api/print-event')));
  if(channel==='蝦皮')assert.equal(h.calls.find(c=>c.path==='helper').options.direct,true);
  assert.equal(h.run('busy'),false);
});
for(const channel of ['蝦皮','MOMO','酷澎','官網','LINE'])test(channel+' packing action obtains the same label and submits one combined job',async()=>{
  const h=harness({channel});await h.run('printPacking(row)');
  assert.equal(h.prints.length,1);assert.equal(h.prints[0].options.packingSheet,true);
  assert.equal(h.prints[0].row.orderNo,h.row.orderNo);assert.equal(h.dialogs(),0);
  assert.equal(h.row.handled,true);assert.equal(h.run('activeWork'),'pending');
});
test('manager first print cannot skip an unloaded invoice panel or preselect a partial website parcel',async()=>{
  for(const channel of ['蝦皮','官網']){
    const h=harness({channel});
    await h.run("window.ShippingTransport.managesInvoices=true;printOrder(row)");
    assert.equal(h.prints.length,0);
    assert.equal(h.calls.length,0);
    assert.match(h.element('notice').textContent,/尚未載入發票核對功能/);
  }
  const h=harness({channel:'官網'});
  h.row.items[0].quantity=2;
  h.run("window.YouziShippingInvoice={eligible:()=>true,needsCheck:()=>true,available:()=>true,prepare:()=>{throw Error('should not select')},mount(){},historyButton(){}};shipmentSelections.set(row.key,{'1':1})");
  await h.run('printOrder(row)');
  assert.match(h.element('notice').textContent,/官網分批出貨/);
  assert.equal(h.calls.length,0);
  assert.equal(h.prints.length,0);
});
test('a combined print failure leaves the order pending and never requests a separate label print',async()=>{
  const h=harness({saved:true,printFailure:true});await h.run('printPacking(row)');
  assert.equal(h.prints.length,1);assert.equal(h.row.handled,false);
  assert.equal(h.calls.some(c=>c.path==='/api/print-event'),false);
});
test('saved labels go straight to their document link without creating another shipment',async()=>{
 const h=harness({saved:true});await h.run('printOrder(row)');
 assert.equal(h.prints.length,1);assert.equal(h.calls.some(c=>['/api/preview','/api/process'].includes(c.path)),false);
});
test('double click waits on the same print; uncertain printing is not recorded as completed',async()=>{
 const h=harness({delay:true,printFailure:true,saved:true});const first=h.run('printOrder(row)');await tick();await h.run('printOrder(row)');
 assert.equal(h.prints.length,1);h.releases.print();await first;
 assert.equal(h.row.handled,false);assert.match(h.element('notice').textContent,/尚未確認/);
 assert.equal(h.calls.some(c=>c.path==='/api/print-event'),false);
});
test('changed or invalid order cannot create or print a shipment',async()=>{
 const h=harness();h.row.stale=true;await h.run('printOrder(row)');assert.equal(h.calls.length,0);assert.equal(h.prints.length,0);
});
test('refresh button stays waiting through both host update and local deadline read',async()=>{
 const h=harness({channel:'蝦皮',delay:true,metadataDelay:true});const update=h.run('refresh()');await tick();
 assert.equal(h.element('refresh').disabled,true);assert.equal(h.element('refresh').textContent,'更新中，請等待…');
 await h.run('refresh()');assert.equal(h.calls.filter(c=>c.path==='/api/refresh').length,1);
 h.releases.refresh();await tick();assert.equal(h.element('refresh').disabled,true);assert.ok(h.releases.metadata);
 h.releases.metadata();await update;assert.equal(h.element('refresh').disabled,false);assert.equal(h.element('refresh').textContent,'更新讀取最新訂單');
});
test('failed refresh restores the button and displays its error',async()=>{
 const h=harness({refreshFailure:true});await h.run('refresh()');assert.equal(h.element('refresh').disabled,false);
 assert.equal(h.element('refresh').textContent,'更新讀取最新訂單');assert.match(h.element('notice').textContent,/host offline/);
});

function batchHarness(options={}){
 const h=harness({saved:true,...options});
 h.rows.push({...h.row,key:'MOMO:456',orderNo:'SECOND12345678',items:[...h.row.items]});
 h.run("data.orders.push({...row,key:'MOMO:456',orderNo:'SECOND12345678'});checkedOrders.add(row.key);checkedOrders.add('MOMO:456');");
 return h;
}
test('batch prints serially once, blocks double click and other manual actions, then clears successes',async()=>{
 const h=batchHarness({delay:true});h.element('batchMode').value='packing';
 const task=h.run('printBatch()');await tick();
 assert.equal(h.prints.length,1);await h.run('printBatch()');await h.run('printOrder(row)');await h.run('refresh()');
 assert.equal(h.prints.length,1);assert.equal(h.calls.some(c=>c.path==='/api/refresh'),false);
 h.releases.print();await tick();assert.equal(h.prints.length,2);h.releases.print();await task;
 assert.equal(new Set(h.prints.map(p=>p.row.key)).size,2);assert.ok(h.prints.every(p=>p.options.packingSheet));
 assert.equal(h.run('checkedOrders.size'),0);assert.equal(h.run('batchRun'),null);assert.equal(h.run('activeWork'),'pending');
});
test('uncertain first print stops the batch without automatically retrying or marking any order printed',async()=>{
 const h=batchHarness({printFailure:true});await h.run('printBatch()');
 assert.equal(h.prints.length,1);assert.equal(h.run('checkedOrders.size'),2);assert.equal(h.calls.some(c=>c.path==='/api/print-event'),false);
 assert.match(h.element('batchStatus').textContent,/已暫停/);
});
test('stop finishes current order and leaves remaining selection without submitting another job',async()=>{
 const h=batchHarness({delay:true});const task=h.run('printBatch()');await tick();h.run('batchRun.stop=true');h.releases.print();await task;
 assert.equal(h.prints.length,1);assert.equal(h.run('checkedOrders.size'),1);
});
test('receipt save failure stops after submission and never selects that order for automatic reprint',async()=>{
 const h=batchHarness({saveFailure:true});await h.run('printBatch()');
 assert.equal(h.prints.length,1);assert.equal(h.run('checkedOrders.size'),1);
 assert.equal(h.run(`checkedOrders.has(${JSON.stringify(h.prints[0].row.key)})`),false);assert.match(h.element('batchStatus').textContent,/已送印 1／2.*未保存/);
});
test('a changed order is not printed when the next snapshot says it was already handled',async()=>{
 const h=batchHarness();h.rows.forEach(r=>Object.assign(r,{handled:true,handlingAction:'printed',handledAt:new Date().toISOString()}));
 await h.run('printBatch()');assert.equal(h.prints.length,0);
});
test('expired unhandled orders are separate, retain both print actions, and can print in a batch',async()=>{
 const h=harness({saved:true});Object.assign(h.row,{shippingDeadlineAt:'2020-01-01T19:00:00+08:00',shippingDeadlinePrecision:'minute',shippingDeadlineSource:'平台'});
 h.run("activeWork='all'");assert.equal(h.run('filtered().length'),0);
 h.run("activeWork='expired';render()");assert.equal(h.run('filtered().length'),1);
 assert.match(h.element('detail').innerHTML,/id="packing"/);assert.match(h.element('detail').innerHTML,/id="showProvidedDocument"|id="prepare"/);
 assert.match(h.element('detail').innerHTML,/管理人已處理/);
 h.run('checkedOrders.add(row.key)');await h.run('printBatch()');assert.equal(h.prints.length,1);assert.equal(h.run('checkedOrders.size'),0);
});

test('visible packing mode survives redraws and is used by the whole batch',async()=>{
 const h=batchHarness();
 h.run(`document.querySelector=selector=>selector==='input[name="batchMode"]:checked'?{value:'packing'}:null;render();renderBatch();`);
 assert.equal(h.prints.length,0);
 await h.run('printBatch()');
 assert.equal(h.prints.length,2);assert.ok(h.prints.every(p=>p.options.packingSheet));
 assert.equal(h.element('refresh').disabled,false);
});

test('order redraw preserves scroll and focused checkbox; unchanged markup is not replaced',()=>{
 const h=harness();const list=h.element('orders');let markup='old',writes=0,focusOptions;
 Object.defineProperty(list,'innerHTML',{get:()=>markup,set:value=>{markup=value;writes++;list.scrollTop=0;}});
 list.scrollTop=375;list.contains=()=>true;
 list.querySelectorAll=()=>[{dataset:{check:'MOMO:123'},focus:options=>{focusOptions=options;}}];
 h.run("document.activeElement={dataset:{check:'MOMO:123'}};updateOrderMarkup('new')");
 assert.equal(list.scrollTop,375);assert.equal(focusOptions.preventScroll,true);assert.equal(writes,1);
 h.run("updateOrderMarkup('new')");assert.equal(writes,1);
});

test('updating selection controls does not rebuild orders or submit printing',()=>{
 const h=harness();const list=h.element('orders'),input={dataset:{check:h.row.key},checked:false};
 list.innerHTML='existing list';list.querySelectorAll=()=>[input];list.scrollTop=240;
 h.run('checkedOrders.add(row.key);renderBatch()');assert.equal(input.checked,true);
 h.run('checkedOrders.clear();renderBatch()');assert.equal(input.checked,false);
 assert.equal(list.innerHTML,'existing list');assert.equal(list.scrollTop,240);assert.equal(h.prints.length,0);
});

test('progress stays in the disabled shipping button with simple steps until actual completion',async()=>{
 const h=harness({saved:true,delay:true});const task=h.run('printOrder(row)');await tick();
 h.run("directProgress('本機助手正在核對條碼與頁數…',4)");h.advance(31000);
 assert.equal(h.element('printProgress').hidden,true);
 assert.match(h.element('showProvidedDocument').innerHTML,/準備列印中/);
 assert.doesNotMatch(h.element('showProvidedDocument').innerHTML,/本機助手|0:31|已等待/);
 assert.match(h.element('showProvidedDocument').className,/running/);
 assert.equal(h.element('showProvidedDocument').disabled,true);
 h.run('renderDetail()');assert.match(h.element('showProvidedDocument').innerHTML,/準備列印中/);
 const list=h.element('orders').innerHTML;h.advance(2000);assert.equal(h.element('orders').innerHTML,list);
 h.releases.print();await task;
 assert.equal(h.timers.size,0);assert.equal(h.run('printProgress.state'),'done');
 assert.match(h.element('showProvidedDocument').innerHTML,/已送交印表機/);
 assert.doesNotMatch(h.element('showProvidedDocument').className,/running/);
 const completed=h.element('showProvidedDocument').innerHTML;h.advance(90000);assert.equal(h.element('showProvidedDocument').innerHTML,completed);
});

test('failure retains its stage and reason, and never leaves a running timer',async()=>{
 const h=harness({saved:true,printFailure:true});await h.run('printOrder(row)');
 assert.equal(h.run('printProgress.state'),'error');assert.equal(h.timers.size,0);
 assert.match(h.element('showProvidedDocument').innerHTML,/列印暫停/);
 assert.match(h.element('printActionHint').textContent,/送印結果尚未確認/);
 assert.equal(h.element('printActionHint').hidden,false);
 assert.equal(h.run('printProgress.step'),3);assert.equal(h.row.handled,false);
});

test('a batch retains filters and pins the submitted order while its receipt is saving',async()=>{
 const h=batchHarness({delay:true});h.run("activeChannel='MOMO';activeLogistics='hct';activeWork='pending'");h.element('search').value='TEST';
 let releaseSave;const original=h.run('window.ShippingTransport.api');
 h.run('window').ShippingTransport.api=async(path,body)=>{if(path==='/api/print-event')await new Promise(resolve=>releaseSave=resolve);return original(path,body);};
 const task=h.run('printBatch()');await tick();const first=h.prints[0].row.key;
 h.releases.print();await tick();
 assert.equal(h.run('selected'),first);assert.equal(h.run('activeChannel'),'MOMO');assert.equal(h.run('activeLogistics'),'hct');assert.equal(h.element('search').value,'TEST');
 assert.equal(h.run('printProgress.step'),6);assert.equal(h.prints.length,1);
 h.run('batchRun.stop=true');releaseSave();await task;
 assert.equal(h.run('activeChannel'),'MOMO');assert.equal(h.run('activeLogistics'),'hct');assert.equal(h.element('search').value,'TEST');
 assert.equal(h.run('checkedOrders.size'),1);assert.equal(h.timers.size,0);
});

test('a batch waiting for its snapshot shows its item number in the current shipping button',async()=>{
 const h=batchHarness();let releaseSnapshot;const original=h.run('window.ShippingTransport.api');
 h.run('window').ShippingTransport.api=async(path,body)=>{if(path==='/api/orders')await new Promise(resolve=>releaseSnapshot=resolve);return original(path,body);};
 const task=h.run('printBatch()');await tick();h.advance(12000);
 assert.match(h.element('showProvidedDocument').innerHTML,/第 1／2 筆.*核對訂單中/);assert.equal(h.prints.length,0);
 h.run('batchRun.stop=true');releaseSnapshot();await task;assert.equal(h.timers.size,0);assert.equal(h.prints.length,0);
 assert.match(h.element('printActionHint').textContent,/本筆尚未送印/);
});




test('website retry reconciles the submitted parcel without printing again',async()=>{
  const h=harness({channel:'官網',saveFailure:true});
  const outcome=await h.run('printOrder(row)');
  assert.match(outcome.error,/已送印，官網出貨狀態更新失敗/);
  assert.equal(h.run('Object.keys(receipts()).length'),1);
  h.releases.allowSync=true;
  await h.run('reconcileShipment(Object.values(receipts())[0])');
  assert.equal(h.calls.filter(c=>c.path==='/api/es-print-sync').length,2);
  assert.equal(h.run('Object.keys(receipts()).length'),0);
  assert.equal(h.prints.length,1);
});
test('combined postal print uses selected quantity and forwards its tracking on writeback',async()=>{
  const h=harness({channel:'官網'});
  h.row.items[0].quantity=4;
  await h.run("shipmentSelections.set(row.key,{'1':2});parcelTracking.set(row.key,'TRACK123');printPacking(row)");
  assert.equal(h.prints.length,1);
  assert.equal(h.prints[0].row.items[0].quantity,2);
  assert.equal(h.prints[0].row.tracking,'');
  const body=h.calls.find(c=>c.path==='/api/es-print-sync').body;
  assert.equal(body.lines[0].before,4);
  assert.equal(body.lines[0].quantity,2);
  assert.equal(body.tracking,'TRACK123');
  assert.equal(body.receipt,h.calls.find(c=>c.path==='/api/document-link').body.receipt);
});

test('processed web order reuses original without a second fulfillment',async()=>{
  const h=harness({channel:'官網',saved:true});
  Object.assign(h.row,{handled:true,handlingAction:'printed',printCount:1});
  await h.run('printOrder(row)');
  assert.equal(h.prints.length,1);
  assert.deepEqual(h.calls.map(c=>c.path),['/api/document-link']);
  assert.deepEqual(Object.keys(h.calls[0].body),['key']);
});
function archivedWebsite(){
  const h=harness({channel:'官網',saved:true});
  Object.assign(h.row,{orderNo:'#TEST-123',tracking:'',handled:true,handlingAction:'print_requested',
    printCount:1,handledAt:new Date().toISOString(),websiteReprintReceipt:'original'});
  h.run(`activeWork='done';
    saveReceipt({receipt:'original',key:row.key,orderNo:row.orderNo});
    data.dismissedReceipts=['original'];render();`);
  return h;
}
test('the archived pending postal label stays in processed history with two separate statuses and a reprint-only button',async()=>{
  const h=archivedWebsite();
  for(const id of ['orders','detail']){
    assert.match(h.element(id).innerHTML,/已送印/);
    assert.match(h.element(id).innerHTML,/官網未出貨 · 已封存/);
    assert.doesNotMatch(h.element(id).innerHTML,/官網已出貨/);
  }
  assert.match(h.element('detail').innerHTML,/id="showProvidedDocument"[^>]*>補印原貨運單/);
  assert.doesNotMatch(h.element('detail').innerHTML,/id="reopen"|data-shipment-line|id="prepare"|id="parcelTracking"/);
  assert.equal(h.run('batchEligible(row)'),false);
  assert.equal(h.run('Object.keys(receipts()).length'),0);
  assert.equal(h.run('Object.keys(localReceipts()).length'),0);
  assert.equal(h.calls.length,0);
  await h.run('printOrder(row)');
  assert.equal(h.prints.length,1);
  assert.deepEqual(h.calls.map(c=>[c.path,Object.keys(c.body)]),[['/api/document-link',['key']]]);
  assert.equal(h.row.stage,'pending');
  assert.match(h.element('notice').textContent,/官網出貨狀態未變更/);
  assert.equal(h.run('Object.keys(receipts()).length'),0);
});
test('pending receipt never resubmits through reprint or packing, even without older handling flags',async()=>{
  for(const command of ['printOrder(row)','printPacking(row)']){
    const h=archivedWebsite();
    Object.assign(h.row,{handled:false,handlingAction:'',printCount:0});
    h.run(`data.dismissedReceipts=[];data.pendingReceipts=[{receipt:'original',key:row.key,orderNo:row.orderNo}];render();`);
    assert.equal(h.run('batchEligible(row)'),false);
    await h.run(command);
    assert.equal(h.prints.length,1);
    assert.deepEqual(h.calls.map(c=>[c.path,Object.keys(c.body)]),[['/api/document-link',['key']]]);
    assert.equal(h.run('Object.keys(receipts()).length'),1);
  }
});
test('an invalid original or unavailable PDF never falls back to a new order or a print',async()=>{
  for(const changes of [{stale:true},{handlingChanged:true},{documentReady:false},{stage:'cancelled'},{stage:'review'}]){
    const h=archivedWebsite();
    Object.assign(h.row,changes);
    await h.run('printOrder(row)');
    assert.equal(h.prints.length,0);assert.equal(h.calls.length,0);
  }
  const h=archivedWebsite();
  h.run("window.ShippingTransport.api=async(path,body)=>{if(path==='/api/document-link'&&!body.receipt)throw Error('資料已變更');throw Error('unexpected');}");
  assert.match((await h.run('printOrder(row)')).error,/資料已變更/);
  assert.equal(h.prints.length,0);
});
test('only explicit dismissals hide retry copies across browsers, and an orphan receipt still requires confirmation',async()=>{
  const h=harness({channel:'官網'});
  h.run(`for(const receipt of ['one','two','three','four','offline'])saveReceipt({receipt,key:row.key,orderNo:row.orderNo});
    data.pendingReceipts=[{receipt:'three',key:row.key,orderNo:row.orderNo}];
    data.dismissedReceipts=['one','two','three','four'];render();
    window.confirm=()=>false;`);
  assert.equal(h.run("Object.keys(receipts()).join()"),'offline');
  assert.equal(h.run("Object.keys(localReceipts()).join()"),'offline');
  await h.element('button').onclick();
  assert.equal(h.calls.length,0);
  await assert.rejects(h.run("reconcileShipment({receipt:'three'})"),/已封存/);
  assert.equal(h.calls.length,0);
  h.run('window.confirm=()=>true');
  await h.element('button').onclick();
  assert.equal(h.calls.filter(c=>c.path==='/api/es-print-sync').length,1);
  assert.equal(h.prints.length,0);
});
test('a recent completed website label distinguishes successful shipping from submitted printing',()=>{
  const h=archivedWebsite();
  Object.assign(h.row,{stage:'shipped',websiteReprintReceipt:undefined,recentWebsitePrint:true});
  h.run('render()');
  assert.match(h.element('detail').innerHTML,/已送印.*官網已出貨/);
  assert.doesNotMatch(h.element('detail').innerHTML,/官網未出貨|已封存/);
});
test('when original is missing, a reprint rejects a new shipment',async()=>{
  const h=harness();Object.assign(h.row,{handled:true,handlingAction:'print_requested'});
  await h.run('printOrder(row)');
  assert.equal(h.prints.length,0);
  assert.deepEqual(h.calls.map(c=>c.path),['/api/preview']);
});

test('momo prints only checked lines and leaves the other lines pending',async()=>{
  const h=harness();h.row.canSelectMomoItems=true;
  h.row.items=Array.from({length:6},(_,i)=>({id:String(i+1),sku:String(i+1),name:'Product'+i,quantity:1}));
  assert.equal(h.run('selectedMomoItems(row).length'),6);
  h.run("momoSelections.set(row.key,new Set(['1','2','3']))");
  await h.run('printOrder(row)');
  assert.equal(h.prints.length,1);
  assert.deepEqual(h.prints[0].row.items.map(i=>i.id),['1','2','3']);
  assert.equal(h.calls.find(c=>c.path==='/api/print-event').body.key,'MOMO:123:1,2,3');
  assert.deepEqual(h.rows[1].items.map(i=>i.id),['4','5','6']);
  assert.equal(h.rows[1].handled,false);
});

test('processed Shopee order with a stale blank tracking number checks the original only',async()=>{
  const h=harness({channel:'蝦皮'});
  Object.assign(h.row,{handled:true,handlingAction:'processed',canLookupShopeeOriginal:true});
  h.run("renderDetail()");
  assert.match(h.element('detail').innerHTML,/補印貨運單/);
  h.run("window.YouziLocalPrint.savedShopeeDocument=async row=>{if(row.tracking!=='TRACK')throw Error('wrong tracking');return null};window.YouziShopeeBridge.getDocument=async (r,p,o)=>{if(!o.reprint)throw Error('create');throw Error('沒有可用的交貨便服務單')}");
  const result=await h.run('printOrder(row)');
  assert.match(result.error,/沒有可用的交貨便服務單/);
  assert.equal(h.element('printActionHint').hidden,false);
  assert.deepEqual(h.calls.map(c=>c.path),['/api/preview']);
  assert.equal(h.prints.length,0);
});

test('handled Shopee order without platform tracking uses its bound archived original',async()=>{
  const h=harness({channel:'蝦皮'});
  Object.assign(h.row,{handled:true,handlingAction:'processed',canLookupShopeeOriginal:true,savedOriginalTracking:'1234567890'});
  h.run("window.YouziLocalPrint.savedShopeeDocument=async r=>{if(r.tracking!==row.savedOriginalTracking||r.orderNo!==row.orderNo)throw Error('wrong parcel');return {pdf:new Uint8Array([1]),tracking:r.tracking}}");
  await h.run('printOrder(row)');
  assert.equal(h.prints.length,1);
  assert.equal(h.prints[0].row.tracking,'1234567890');
  assert.deepEqual(h.calls,[]);
});

test('missing referenced local original stops the reprint without contacting the platform',async()=>{
  const h=harness({channel:'蝦皮'});
  Object.assign(h.row,{handled:true,savedOriginalTracking:'1234567890'});
  h.run('window.YouziLocalPrint.savedShopeeDocument=async()=>null');
  const outcome=await h.run('printOrder(row)');
  assert.match(outcome.error,/副機保存的原單/);
  assert.deepEqual(h.calls,[]);
  assert.equal(h.prints.length,0);
});

function sellerHarness(opts={}){
 const h=harness({channel:'蝦皮',...opts});
 Object.assign(h.row,{recipient:'收件測試',phone:'****',address:'420臺中市 Taichung City豐原區420台中市豐原區示例路123號',
  carrier:'Shipping Fee',carrierCode:'',deliveryMethod:'賣家宅配：大型/超重物品運送',canCreate:false});
 h.run("data.localShopeePrintEvent=true;window.YouziLocalPrint.supportsSellerAddress=async()=>true;renderDetail()");
 return h;
}
test('oversize seller delivery without phone prints one address, records submission and reprints separately',async()=>{
 const h=sellerHarness(),panel=h.element('detail').innerHTML;
 assert.match(panel,/列印賣家宅配單/);assert.match(panel,/電話（選填）/);
 assert.doesNotMatch(panel,/shopeeDirectPrint|data-shopee-helper-target|provideDocument|\*{4}|Taichung City/);
 const result=await h.run('printOrder(row)');
 assert.ok(result.submitted&&result.recorded);
 const p=h.prints[0];assert.equal(p.row.documentType,'shopee-address-v1');assert.equal(p.row.shippingMethod,'seller-home');
 assert.deepEqual({...p.links.sellerAddress},{recipient:'收件測試',phone:'',address:'420台中市豐原區示例路123號'});
 assert.deepEqual(Object.keys(p.links),['sellerAddress']);assert.equal(h.row.documentType,undefined);assert.equal(h.row.phone,'****');
 assert.equal(h.row.handled,true);h.run('selected=row.key;renderDetail()');assert.match(h.element('detail').innerHTML,/補印賣家宅配單/);
 await h.run('printOrder(row)');assert.equal(h.prints.length,2);
 assert.equal(h.calls.filter(c=>c.path==='/api/print-event').length,1);
 assert.ok(h.calls.every(c=>['/api/orders','/api/print-event'].includes(c.path)));
});
test('seller packing sheet and batch include a valid supplied phone, drop masked input and keep invoice guard',async()=>{
 const h=sellerHarness();h.row.phone='04-12345678';
 h.run("window.inv=[];window.YouziShippingInvoice={historyButton(){},mount(){},eligible:()=>true,needsCheck:()=>true,prepare:async()=>window.inv.push('prepare'),submitted:()=>window.inv.push('done')}");
 await h.run('printPacking(row)');assert.equal(h.prints[0].options.packingSheet,true);
 assert.equal(h.prints[0].links.sellerAddress.phone,h.row.phone);assert.equal(h.run("window.inv.join(',')"),'prepare,done');
 const b=sellerHarness();b.row.phone='0912***555';await b.run('checkedOrders.add(row.key);printBatch()');
 assert.equal(b.prints.length,1);assert.equal(b.prints[0].links.sellerAddress.phone,'');assert.equal(b.row.handled,true);
});
test('seller form edits stay bound to the original order and address only',()=>{
 const h=sellerHarness();h.run("sellerPhones.set(row.key,{binding:sellerBinding(row),phone:'0912345678'})");
 assert.equal(h.run("sellerContactFor(row).phone"),'0912345678');
 h.row.address='台中市豐原區測試路25號';assert.equal(h.run("sellerContactFor(row).phone"),'');
 assert.equal(h.run("sellerStreet(row.address)"),h.row.address);
 assert.equal(h.run("sellerHome({...row,channel:'官網'})"),false);
 assert.equal(h.run("sellerHome({...row,deliveryMethod:'蝦皮店到店'})"),false);
});
test('seller shipment never falls through to platform or marks handled when blocked or interrupted',async()=>{
 for(const change of [{address:'****'},{recipient:'陳○○'},{tracking:'TRACK'},{stage:'cancelled'},{stale:true},{deliveryMethodNote:'待核對'}]){
  const h=sellerHarness();Object.assign(h.row,change);await h.run('printOrder(row)');
  assert.equal(h.prints.length,0);assert.equal(h.row.handled,false);assert.ok(h.calls.every(c=>c.path==='/api/orders'));
 }
 const h=sellerHarness();h.rows[0]={...h.row,address:'台中市豐原區異動地址8號'};
 await h.run('printOrder(row)');assert.equal(h.prints.length,0);assert.equal(h.row.handled,false);
 const f=sellerHarness({printFailure:true});await f.run('printOrder(row)');assert.equal(f.row.handled,false);
 const i=sellerHarness();i.run("window.YouziShippingInvoice={historyButton(){},mount(){},eligible:()=>true,needsCheck:()=>true,prepare(){throw Error('發票待確認')}}");
 await i.run('printOrder(row)');assert.equal(i.prints.length,0);assert.equal(i.row.handled,false);
});
test('unsupported seller printer stops before invoice selection or carrier requests',async()=>{
 const h=sellerHarness();
 h.run("window.YouziLocalPrint.supportsSellerAddress=async()=>false; window.inv=0;window.YouziShippingInvoice={historyButton(){},mount(){},eligible:()=>true,needsCheck:()=>true,prepare(){window.inv++}}");
 const result=await h.run("printOrder(row)");
 assert.match(result.error,/出貨列印助手/);assert.equal(h.run("window.inv"),0);assert.equal(h.prints.length,0);
 assert.equal(h.row.handled,false);assert.equal(h.calls.length,0);
});
