'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),{JSDOM}=require('jsdom');
const read=p=>fs.readFileSync(p,'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function station(t,{live=true,lostReply=false,handled=false,saveFailed=false,editable=false,documentReady=false,
    choiceVersion='v1',sellerReady=false,awaitingTracking,compact=false}={}){
  const {window:w}=new JSDOM(read('shipping-desk.html'),{runScripts:'outside-only',
    url:'https://test.invalid/shipping-desk.html',pretendToBeVisual:true});
  t.after(()=>w.close());
  const find=s=>w.document.querySelector(s),events=[],jobs=[],calls=[],reports=[],packing=[];
  let orders;
  const row={platform:'EasyStore',key:'EasyStore:41',externalId:'41',channel:'蝦皮',
    orderNo:'261200XY000041',items:[{name:'鍵盤',sku:'120-0308-1',quantity:1}],stage:'pending',
    handled,handledAt:new Date().toISOString(),printCount:handled?1:0,canCreate:true,documentReady,
    paidAmountStatus:'pending_collection',payableAmount:3384};
  if(editable)row.items=['11','12'].map(id=>({id,sku:'2300129',quantity:1,name:'測試鍵盤'}));
  const original={amount:3384,freight:0,discount:216,
    items:[{id:'12',sku:'2300129',name:'測試鍵盤',qty:1,unitPrice:1600},{id:'11',sku:'2300129',name:'測試鍵盤',qty:1,unitPrice:2000}]};
  w.ShippingModel=require('../store-agent/shipping-ui/model.js');
  w.AbortSignal=AbortSignal;
  w.URL.createObjectURL=()=> 'blob:fixture';
  w.URL.revokeObjectURL=()=>{};
  w.setTimeout=fn=>{queueMicrotask(fn);return 1;};
  w.setInterval=()=>0;
  w.matchMedia=query=>({matches:compact&&query.includes('min-width'),addEventListener(){}});
  w.YouziShopeeBridge={cancel(){},available:()=>true,async getDocument(){
    events.push('waybill');return {tracking:'TEST',pdf:new Uint8Array([1])};
  }};
  w.YouziLocalPrint={reset(){},async printDocument(row,links,after,options){
    packing.push(options.invoicePacking?.(row));
    events.push('printer');await after();
  }};
  w.fetch=async (url,opts)=>{
    const d=JSON.parse(opts.body);
    calls.push(d.action);
    if(d.action!=='login')assert.equal(opts.headers.Authorization,'Bearer packing-only');
    const reply=value=>({ok:true,status:200,json:async()=>value});
    if(d.action==='login'){
      assert.equal(d.client,'desktop');assert.equal(d.password,'fixture');
      return reply({token:'packing-only'});
    }
    if(d.action==='orders'){
      orders=[{...row}];
      return reply({orders,errors:{},connectors:[],updated:new Date().toISOString(),
        ...(sellerReady?{deskHealth:{seller:'ready',sellerAt:new Date().toISOString()}}:{}),
        agentOnline:true,localShopeePrintEvent:true,invoiceReadyMs:live?90000:0});
    }
    if(d.action==='packingInvoice'){
      const c=d.command;jobs.push(c);events.push(c.action);
      if(c.action==='quote')return reply({status:'done',result:{basis:'9'.repeat(64),...original}});
      if(c.action==='lookup')return reply({ban:c.ban,name:'測試樂器企業社'});
      if(c.action==='detail'){
        const result={kind:'company',total:3384,number:'ZZ00000041',state:'accepted',paper:true};
        if(editable&&handled){
          result.total=1784;
          result.packingAdjustment={original,agreed:{total:1784,items:[{...original.items[0],qty:0},original.items[1]]}};
        }
        return reply({status:'done',result});
      }
      if(c.action==='select'&&lostReply)throw new TypeError('network');
      if(['result','select'].includes(c.action))return reply({status:'done',result:{saved:true,amount:3384,version:choiceVersion,
        ...(awaitingTracking===undefined?{}:{awaitingTracking}),...(c.body?.adjustment?{invoiceTotal:1784}:{})}});
    }
    if(d.action==='enqueue'){
      if(d.command==='print-event')reports.push(d.body);
      events.push(d.command);return reply({jobId:'fake-'+d.command});
    }
    if(d.action==='result'&&d.jobId==='fake-document-link')return reply({status:'done',result:sellerReady&&!documentReady
      ?{sellerAction:'fallback',key:row.key,orderNo:row.orderNo}:{label:'blob:fixture'}});
    if(d.action==='result')return reply(saveFailed?{status:'error',error:'測試未保存'}:{status:'done',result:{ok:true}});
    if(d.action==='logout')return reply({ok:true});
    throw Error('unexpected simulated request');
  };
  for(const p of ['shipping-desk.js','shipping-mobile-picking.js','shipping-desk-layout.js','store-agent/shipping-ui/invoice.js','store-agent/shipping-ui/app.js'])w.eval(read(p));
  assert.equal(w.location.pathname,'/shipping-desk.html');
  assert.equal(w.firebase,undefined);
  assert.equal(find('#packingLogin').hidden,false);
  assert.deepEqual(calls,[]);
  find('#packingPassword').value='fixture';
  find('#packingLoginForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
  await tick();
  assert.equal(find('#packingApp').hidden,false);
  assert.equal(w.ShippingTransport.managesInvoices,true);
  assert.ok(!find('#managerMobileNav'));
  return {w,find,events,calls,jobs,row,reports,packing,get orders(){return orders;}};
}
const choiceVersion='11111111-2222-4333-8444-555555555555';
async function withLocalPrint(t,options={}){
  const desk=await station(t,{choiceVersion,...options});
  const {w,events}=desk,transport=w.fetch,requests=[],waybills=[];
  w.eval(read('shipping-local-print.js'));
  w.FileReader=class{readAsDataURL(){this.result='data:application/pdf;base64,JVBERi0=';this.onload();}};
  if(options.sellerReady)w.YouziShopeeBridge.canStartNew=async()=>{
    events.push('probe');
    return options.canStartNew!==false;
  };
  w.YouziShopeeBridge.getDocument=async(order,onProgress,mode)=>{
    events.push('waybill');
    waybills.push({key:order.key,reprint:mode.reprint});
    if(options.helperFails)throw Error('取單助手已接手，等待貨運單逾時。');
    return {tracking:'TW1234R',pdf:new Uint8Array([1]),...options.document};
  };
  let prepares=0;
  const reply=value=>({ok:true,status:200,json:async()=>value});
  w.fetch=async(url,opts)=>{
    if(url==='blob:fixture')return {ok:true,blob:async()=>new Blob(['%PDF-1.7'])};
    if(url.endsWith('/health'))return reply({service:'youzi-shipping-print',packingLayouts:['packing-footer-v1']});
    if(url.endsWith('/cached-document'))return {ok:false,status:422,json:async()=>({code:'not_ready'})};
    if(url.endsWith('/prepare')){
      events.push('prepare');
      if(options.removedDuringPrepare)desk.orders.splice(0);
      const change=options.prepared?.(++prepares)||{};
      return reply({status:'prepared',jobId:'a'.repeat(32),layoutVersion:'packing-footer-v1',
        preview:'data:image/png;base64,AA==',pages:1,barcodeCount:1,...change});
    }
    if(url.endsWith('/print')){
      events.push('printer');
      await options.holdLabel;
      return reply({status:options.labelFails?'uncertain':'submitted'});
    }
    const d=JSON.parse(opts.body);
    if(d.command==='shopee-invoice'){
      events.push('shopee-invoice');requests.push(d.body);
      await options.holdInvoice;
      if(options.invoiceFails)throw new TypeError('network');
      return reply({jobId:'fake-shopee-invoice'});
    }
    return transport(url,opts);
  };
  return {...desk,requests,waybills};
}
test('compact desktop sends one simulated waybill and one invoice without the packing sheet action',async t=>{
  const {find,events,requests,reports}=await withLocalPrint(t,{compact:true,sellerReady:true,awaitingTracking:true});
  assert.equal(find('#packing, [data-check]'),null);
  assert.equal(find('#shopeeDirectPrint').textContent,'列印貨運單＋發票');
  find('#shopeeDirectPrint').click();await tick();
  assert.deepEqual(events,['select','probe','waybill','prepare','prepare','printer','shopee-invoice','print-event']);
  assert.equal(requests.length,1);
  assert.equal(reports.length,1);
});
test('a confirmed new Shopee parcel goes straight to a ready helper even when the seller host is available',async t=>{
  const {find,events,waybills,requests,reports,row}=await withLocalPrint(t,{sellerReady:true,awaitingTracking:true});
  find('#shopeeDirectPrint').click();await tick();
  assert.deepEqual(events,['select','probe','waybill','prepare','prepare','printer','shopee-invoice','print-event'],find('#notice').textContent);
  assert.deepEqual(waybills,[{key:row.key,reprint:false}]);
  assert.deepEqual(requests,[{key:row.key,orderNo:row.orderNo,tracking:'TW1234R',version:choiceVersion}]);
  assert.deepEqual(reports,[{key:row.key}]);
});
test('a legacy selection or unavailable direct helper still asks the seller host before using its fallback',async t=>{
  for(const options of [{},{awaitingTracking:true,choiceVersion:'legacy'},{awaitingTracking:true,canStartNew:false}]){
    const {find,events,waybills,reports,row}=await withLocalPrint(t,{sellerReady:true,...options});
    find('#shopeeDirectPrint').click();await tick();
    assert.deepEqual(events.filter(e=>['select','document-link','waybill','printer','print-event'].includes(e)),
      ['select','document-link','waybill','printer','print-event'],find('#notice').textContent);
    assert.deepEqual(waybills,[{key:row.key,reprint:false}]);
    assert.deepEqual(reports,[{key:row.key}]);
  }
});
test('a tracking update during the capability check stops both routes before either can request shipping',async t=>{
  const {w,find,events,orders}=await withLocalPrint(t,{sellerReady:true,awaitingTracking:true});
  w.YouziShopeeBridge.canStartNew=async()=>{
    events.push('probe');
    orders[0].tracking='TW9999R';
    return true;
  };
  find('#shopeeDirectPrint').click();await tick();
  assert.deepEqual(events,['select','probe']);
  assert.match(find('#notice').textContent,/狀態已變更.*尚未送印/);
});
test('an existing fulfillment never asks the helper to create a new parcel or dispatches another invoice',async t=>{
  const {find,events,waybills,requests,row}=await withLocalPrint(t,{sellerReady:true,awaitingTracking:false});
  find('#shopeeDirectPrint').click();await tick();
  assert.deepEqual(waybills,[{key:row.key,reprint:true}],find('#notice').textContent);
  assert.deepEqual(requests,[]);
  assert.equal(events.filter(e=>e==='printer').length,1);
});
test('a direct Shopee helper failure after handoff never falls back to another creation request',async t=>{
  const {find,events,waybills,requests,reports,row}=await withLocalPrint(t,{sellerReady:true,awaitingTracking:true,helperFails:true});
  find('#shopeeDirectPrint').click();await tick();
  assert.deepEqual(events,['select','probe','waybill']);
  assert.deepEqual(waybills,[{key:row.key,reprint:false}]);
  assert.deepEqual(requests,[]);assert.deepEqual(reports,[]);
  assert.match(find('#notice').textContent,/等待貨運單逾時/);
});
test('a fresh Shopee label and its selected invoice start together, and print-event only waits for the label',async t=>{
  let releaseLabel,releaseInvoice;
  const holdLabel=new Promise(resolve=>{releaseLabel=resolve;});
  const holdInvoice=new Promise(resolve=>{releaseInvoice=resolve;});
  const {find,row,events,requests,reports}=await withLocalPrint(t,{holdLabel,holdInvoice,editable:true});
  find('[data-si=edit]').click();find('[data-line="0"] [data-si=omit]').click();
  find('[data-si=short]').click();find('[name=agreed]').click();find('[data-si=apply]').click();
  find('#shopeeDirectPrint').click();await tick();
  assert.deepEqual(events,['quote','select','waybill','prepare','prepare','printer','shopee-invoice'],find('#notice').textContent);
  assert.deepEqual(requests,[{key:row.key,orderNo:row.orderNo,tracking:'TW1234R',version:choiceVersion}]);
  assert.deepEqual(reports,[]);
  releaseLabel();await tick();
  assert.deepEqual(reports,[{key:row.key}]);
  assert.match(find('#notice').textContent,/貨運單已送印/);
  releaseInvoice();await tick();
  assert.equal(requests.length,1);
  assert.equal(events.filter(e=>e==='printer').length,1);
});
test('parallel invoice request never fires for legacy, existing shipping, preview, failed or repeated label jobs',async t=>{
  for(const options of [
    {choiceVersion:'legacy'}, {choiceVersion:null}, {document:{tracking:'!'}}, {document:{alreadySubmitted:true}},
    {prepared:n=>n===1?{status:'preview',alreadySubmitted:true}:{}},
    {prepared:n=>n===2?{alreadySubmitted:true}:{}},
    {prepared:n=>n===2?{status:'submitted'}:{}},
    {prepared:n=>n===2?{status:'uncertain'}:{},blocked:true},
    {prepared:n=>n===1?{layoutVersion:'old'}:{},blocked:true},
    {handled:true}, {existing:true}, {documentReady:true}
  ]){
    const {find,orders,requests,events}=await withLocalPrint(t,options);
    if(options.existing)orders[0].tracking='TW1234R';
    if(options.handled){find('[data-work=done]').click();await tick();}
    find(options.documentReady?'#showProvidedDocument':'#shopeeDirectPrint').click();await tick();
    assert.deepEqual(requests,[],events.join(' '));
    assert.equal(events.includes('printer'),!options.blocked,events.join(' ')+' '+find('#notice').textContent);
  }
});
test('a refreshed order list cannot drop a verified parcel during preparation',async t=>{
  const {find,reports,row,requests}=await withLocalPrint(t,{removedDuringPrepare:true});
  find('#shopeeDirectPrint').click();await tick();
  assert.equal(requests.length,1);
  assert.deepEqual(reports,[{key:row.key}]);
});
test('parallel invoice network error leaves the original first-print event intact',async t=>{
  const {find,reports,row,requests,events}=await withLocalPrint(t,{invoiceFails:true});
  find('#shopeeDirectPrint').click();await tick();
  assert.equal(requests.length,1);
  assert.deepEqual(reports,[{key:row.key}]);
  assert.equal(events.filter(e=>e==='printer').length,1);
  assert.match(find('#notice').textContent,/接續核對/);
});
test('a failed label after a parallel invoice request warns against reissuing, also in batch mode',async t=>{
  for(const batch of [false,true]){
    const {find,reports,requests}=await withLocalPrint(t,{labelFails:true});
    if(batch)find('#selectVisible').click();
    find(batch?'#batchPrint':'#shopeeDirectPrint').click();await tick();
    assert.equal(requests.length,1);
    assert.deepEqual(reports,[]);
    assert.match(find('#notice').textContent,/送印結果不明.*核對發票.*勿重開發票或重印貨運單/);
    assert.doesNotMatch(find('#notice').textContent,/已出紙|立即送印/);
  }
});
test('packing station preserves original prices by line ID and uses agreed invoice lines on the label',async t=>{
  const {find,events,jobs,row,packing}=await station(t,{editable:true});
  assert.deepEqual(events,['quote']);
  assert.match(find('[data-line-id="11"] .si-price').textContent,/單價 NT\$2,000.*小計 NT\$2,000/);
  assert.match(find('[data-line-id="12"] .si-price').textContent,/單價 NT\$1,600.*小計 NT\$1,600/);
  assert.equal(find('[data-si=edit]').textContent,'修改二聯發票');
  find('[data-si=edit]').click();
  find('[data-line="0"] [data-si=omit]').click();
  find('[data-si=short]').click();
  find('[name=agreed]').click();
  find('#shopeeDirectPrint').click();await tick();
  assert.match(find('#notice').textContent,/尚未套用/);
  assert.deepEqual(events,['quote']);
  find('[data-si=apply]').click();
  assert.match(find('.si-balance .si-final').textContent,/1,784/);
  find('#shopeeDirectPrint').click();await tick();
  assert.deepEqual(events,['quote','select','waybill','printer','print-event']);
  assert.equal(jobs[1].body.adjustment.total,1784);
  assert.deepEqual(jobs[1].body.adjustment.items[0],{id:'12',name:'測試鍵盤',qty:0,unitPrice:1600});
  assert.equal(packing[0]?.total,1784);
  assert.deepEqual(Array.from(packing[0].items,item=>item.id),['11']);
  assert.equal(row.items[1].quantity,1);
  assert.equal(row.payableAmount,3384);
});
test('confirmed first Shopee print reports its original key once after the row ships or leaves the queue',async t=>{
  for(const stage of ['shipped','removed']){
    const desk=await station(t);
    const {w,find,events,reports,row,packing}=desk;
    const send=w.YouziLocalPrint.printDocument;
    w.YouziLocalPrint.printDocument=async (order,links,after,options)=>{
      if(stage==='removed')desk.orders.splice(0,1);
      else desk.orders[0]={...desk.orders[0],stage,handlingAction:'shipped',handled:true};
      await send(order,links,after,options);
      await after(); // A duplicate notification from the same job must not enqueue another event.
    };
    find('#shopeeDirectPrint').click();await tick();
    assert.deepEqual(reports,[{key:row.key}],find('#notice').textContent);
    assert.deepEqual(events.filter(x=>x!=='detail'),['select','waybill','printer','print-event']);
    assert.deepEqual(packing,[undefined]);
    assert.match(find('#notice').textContent,/核對開立後會立即送印/);
    if(stage==='shipped')assert.equal(desk.orders[0].handlingAction,'shipped');
    else assert.equal(desk.orders.length,0);
  }
});
test('changed identity, tracking or cancellation after submission requires an invoice check without another print',async t=>{
  for(const change of [{orderNo:'WRONG'},{tracking:'OTHER'},{stage:'cancelled'}]){
    const desk=await station(t);
    const {w,find,events,reports}=desk;
    const send=w.YouziLocalPrint.printDocument;
    w.YouziLocalPrint.printDocument=async (...args)=>{
      Object.assign(desk.orders[0],change);
      await send(...args);
    };
    find('#shopeeDirectPrint').click();await tick();
    assert.deepEqual(reports,[]);
    assert.deepEqual(events.filter(x=>x!=='detail'),['select','waybill','printer']);
    assert.match(find('#notice').textContent,/核對發票.*請勿重印貨運單/);
  }
});
test('printing from a saved label preview waits for async dialog cleanup before starting the invoice',async t=>{
  const {w,find,events,reports,row}=await station(t,{documentReady:true});
  const dialog=find('#documentDialog');
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;queueMicrotask(()=>dialog.dispatchEvent(new w.Event('close')));};
  find('#showDocument').click();await tick();
  assert.equal(dialog.open,true);
  find('[data-es-print]').click();
  assert.deepEqual(events,['document-link']);
  await tick();
  assert.deepEqual(events,['document-link','select','document-link','printer','print-event'],find('#notice').textContent);
  assert.deepEqual(reports,[{key:row.key}]);
});
test('packing-only password, company look-up, select before getting a label, then one print event',async t=>{
  const {w,find,events,jobs,row}=await station(t);
  assert.equal(find('#shopeeDirectPrint').textContent,'列印貨運單＋發票');
  assert.equal(find('[data-si=personal]').getAttribute('aria-pressed'),'true');
  find('[data-si=company]').click();
  const buyer=find('[name=buyer]');buyer.value='12345675';buyer.dispatchEvent(new w.Event('input'));
  find('[data-si=lookup]').click();await tick();
  assert.equal(find('[name=title]').value,'測試樂器企業社');
  assert.equal(jobs[0].body.key,row.key);
  find('#shopeeDirectPrint').click();await tick();
  assert.deepEqual(events,['lookup','select','waybill','printer','print-event'],find('#notice').textContent);
  assert.match(find('#notice').textContent,/貨運單已送印.*核對開立後會立即送印.*回執在背景處理.*已處理/);
  assert.doesNotMatch(find('#notice').textContent,/補印/);
  assert.equal(jobs[1].body.kind,'company');
  assert.equal(jobs[1].body.buyer,'12345675');
  find('#packingLogout').click();await tick();
  assert.equal(w.ShippingTransport.loggedIn(),false);
  assert.equal(find('#packingLogin').hidden,false);
  assert.equal(find('[name=buyer]'),null);
});
test('default personal invoice never resends a selection after a lost response',async t=>{
  const {events,jobs,find}=await station(t,{lostReply:true});
  find('#shopeeDirectPrint').click();await tick();
  assert.deepEqual(events,['select','result','waybill','printer','print-event'],find('#notice').textContent);
  assert.equal(jobs[0].requestId,jobs[1].requestId);
  assert.equal(jobs[0].body.kind,'personal');
});
test('immediate invoice submission notice follows the saved shipment only, including batch prints',async t=>{
  for(const batch of [true,false]){
    for(const saveFailed of [true,false]){
      const {events,find}=await station(t,{saveFailed});
      if(batch)find('#selectVisible').click();
      find(batch?'#batchPrint':'#shopeeDirectPrint').click();await tick();
      const message=find('#notice').textContent;
      assert.deepEqual(events,['select','waybill','printer','print-event'],message);
      if(saveFailed){
        assert.match(message,/未保存/);
        assert.match(message,/核對發票.*請勿重印貨運單/);
        assert.doesNotMatch(message,/已印好/);
        assert.doesNotMatch(message,/立即送印|回執在背景/);
      }else{
        assert.match(message,/核對開立後會立即送印.*回執在背景處理.*已處理/);
        assert.doesNotMatch(message,/5～10 分鐘|已出紙/);
        assert.match(message,batch?/本批已送印 1／1.*1 筆需開票/:/貨運單已送印/);
      }
    }
  }
});
test('unavailable host or incomplete company selection blocks the shipment before any print',async t=>{
  for(const live of [true,false]){
    const {events,find}=await station(t,{live});
    if(live)find('[data-si=company]').click();
    find('#shopeeDirectPrint').click();await tick();
    assert.deepEqual(events,[]);
    assert.match(find('#notice').textContent,/尚未取單/);
  }
});
test('handled orders display the invoice result without history or management actions',async t=>{
  const {events,find,reports}=await station(t,{handled:true});
  find('[data-work=done]').click();await tick();
  assert.match(find('.si-panel').textContent,/三聯發票.*ZZ00000041/);
  assert.doesNotMatch(find('.si-panel').textContent,/退貨|更正|補印|作廢/);
  assert.equal(find('#si-history'),null);
  assert.deepEqual(events,['detail']);
  find('#shopeeDirectPrint').click();await tick();
  assert.match(find('#notice').textContent,/原貨運單已再次送印/);
  assert.doesNotMatch(find('#notice').textContent,/立即送印|回執在背景/);
  assert.equal(events.includes('select'),false);
  assert.deepEqual(reports,[]);
});
test('a reprinted Shopee label uses its existing packing details without selecting or reporting a new invoice',async t=>{
  const {events,find,packing,reports}=await station(t,{handled:true,editable:true});
  find('[data-work=done]').click();await tick();
  find('#shopeeDirectPrint').click();await tick();
  assert.equal(packing[0]?.total,1784,find('#notice').textContent);
  assert.deepEqual(Array.from(packing[0].items,item=>item.id),['11']);
  assert.deepEqual(events,['detail','waybill','printer']);
  assert.deepEqual(reports,[]);
});
