const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const row={key:'EasyStore:123',platform:'EasyStore',channel:'蝦皮',externalId:'123',orderNo:'ORDER-123',stage:'shipped',tracking:'TRACK-1'};
const newOrder={...row,stage:'pending',tracking:''};
function harness(){
  const sent=[],timers=new Map(),durations=new Map();let listener,n=0,now=1000;
  const elements=new Map();
  const element=()=>({children:[],open:false,dataset:{},style:{},append(...items){this.children.push(...items);},remove(){},addEventListener(){}});
  for(const id of ['shopeeHelperStatus','shopeeHelperVersion','shopeeHelperUpdate'])elements.set(id,element());
  elements.set('documentDialog',element());elements.set('directShipmentOptions',element());
  const origin='https://danny700808.github.io';
  const window={postMessage:m=>sent.push(m),addEventListener:(name,fn)=>{if(name==='message')listener=fn;},dispatchEvent(){}};
  vm.runInNewContext(fs.readFileSync(__dirname+'/../shipping-shopee-bridge.js','utf8'),{
    window,document:{getElementById:id=>elements.get(id),createElement:element,createTextNode:text=>text},location:{origin},crypto:{randomUUID:()=>String(++n)},Event:class{},atob,Uint8Array,
    Date:{now:()=>now},setTimeout:(fn,ms)=>{durations.set(n,ms);timers.set(n,fn);return n;},clearTimeout:id=>timers.delete(id)});
  function reply(message,overrides={}){listener({source:window,origin,...overrides,data:{namespace:'youzi-shipping-helper',version:1,direction:'helper',...message}});}
  const ready=()=>reply({requestId:sent.find(m=>m.type==='probe').requestId,type:'ready',capabilities:{unifiedDocument:true}});
  const document=()=>({type:'document',key:row.key,orderNo:row.orderNo,tracking:row.tracking,
    pdfBase64:Buffer.from('%PDF-1.7\noriginal').toString('base64'),previewDataUrl:'data:image/png;base64,iVBORw0KGgo='});
  return {bridge:window.YouziShopeeBridge,sent,reply,ready,document,timers,elements,durations,advance:ms=>now+=ms};
}
const flush=()=>new Promise(setImmediate);
test('loading only probes; getting an existing label requests reprint and returns bytes, never print',async()=>{
  const h=harness();assert.deepEqual(h.sent.map(m=>m.type),['probe']);
  h.ready();const promise=h.bridge.getDocument(row);await flush();
  const req=h.sent.at(-1);assert.equal(req.type,'get-document');assert.equal(req.order.mode,'reprint');
  h.reply({...h.document(),requestId:req.requestId});
  const result=await promise;assert.equal(Buffer.from(result.pdf).toString(),'%PDF-1.7\noriginal');
  assert.equal(h.sent.some(m=>m.type==='print'),false);
});

test('direct mode accepts complete platform defaults without opening a dialog and does not repeat a confirmation',async()=>{
 const h=harness();h.ready();const p=h.bridge.getDocument(newOrder,()=>{},{direct:true});await flush();
 const id=h.sent.at(-1).requestId;
 const form={requestId:id,type:'shipment-form',key:row.key,orderNo:row.orderNo,phase:'confirm',fields:[{id:'location',label:'寄件地點',type:'select',value:'1',options:[{id:'1',label:'既有寄件地點'}]}]};
 h.reply(form);assert.equal(h.sent.at(-1).type,'shipment-choice');assert.equal(h.sent.at(-1).values.location,'1');
 assert.equal(h.elements.get('documentDialog').open,false);assert.equal(h.elements.get('directShipmentOptions').children.length,0);
 h.reply(form);assert.equal(h.sent.filter(m=>m.type==='shipment-choice').length,1);
 h.reply({...h.document(),requestId:id});await p;
});
test('ambiguous shipping choices stay inline and are never guessed',async()=>{
 const h=harness();h.ready();const p=h.bridge.getDocument(newOrder,()=>{},{direct:true});await flush();const id=h.sent.at(-1).requestId;
 h.reply({requestId:id,type:'shipment-form',key:row.key,orderNo:row.orderNo,phase:'options',fields:[{id:'location',label:'寄件地點',type:'select',value:'',options:[{id:'1',label:'地點一'},{id:'2',label:'地點二'}]}]});
 assert.equal(h.sent.some(m=>m.type==='shipment-choice'),false);assert.equal(h.elements.get('directShipmentOptions').children.length,1);
 assert.equal(h.elements.get('documentDialog').open,false);h.reply({...h.document(),requestId:id});await p;
});
test('other windows, origins, request IDs and orders cannot complete a pending request',async()=>{
  const h=harness();h.ready();let done=false;
  const p=h.bridge.getDocument(row).then(r=>{done=true;return r;});await flush();
  const id=h.sent.at(-1).requestId,msg={...h.document(),requestId:id};
  h.reply(msg,{source:{}});h.reply(msg,{origin:'https://other.test'});
  h.reply({...msg,requestId:'wrong'});h.reply({...msg,orderNo:'OTHER'});await flush();assert.equal(done,false);
  h.reply(msg);await p;assert.equal(done,true);
});
test('tracking mismatch, non-PDF, and executable preview formats are rejected',async()=>{
  for(const change of [{tracking:'OTHER'},{pdfBase64:Buffer.from('<html>login</html>').toString('base64')},{previewDataUrl:'data:image/svg+xml,<svg/>'}]){
    const h=harness();h.ready();const p=h.bridge.getDocument(row);await flush();
    h.reply({...h.document(),...change,requestId:h.sent.at(-1).requestId});await assert.rejects(p);
  }
});
test('login-required stops in the shared dialog without an automatic navigation or new shipment',async()=>{
  const h=harness();h.ready();const p=h.bridge.getDocument(row);await flush();
  h.reply({type:'error',key:row.key,orderNo:row.orderNo,code:'login_required',requestId:h.sent.at(-1).requestId});
  await assert.rejects(p,/登入已失效/);assert.deepEqual(h.sent.map(m=>m.type),['probe','get-document']);
});
test('closing while discovery is pending does not start a late shipment',async()=>{
  const h=harness();const p=h.bridge.getDocument({...row,tracking:'',stage:'pending'});
  h.bridge.cancel();h.ready();await assert.rejects(p,/已關閉/);
  assert.equal(h.sent.some(m=>m.type==='get-document'),false);
});
test('cancelled and stale orders are blocked before the helper sees order data',async()=>{
  for(const changes of [{stage:'cancelled'},{stage:'partial'},{stale:true},{externalId:'123&other=456'}]){
    const h=harness();h.ready();await assert.rejects(h.bridge.getDocument({...row,...changes}));
    assert.equal(h.sent.some(m=>m.type==='get-document'),false);
  }
});
test('timeout does not retry a potentially completed shipment',async()=>{
  const h=harness();h.ready();const p=h.bridge.getDocument(newOrder);await flush();
  h.timers.get(Number(h.sent.at(-1).requestId))();
  await assert.rejects(p,/不會自動重送/);
  assert.deepEqual(h.sent.map(m=>m.type),['probe','get-document','cancel']);
});

test('missing historical original is distinct from a new label still being prepared',async()=>{
 const h=harness();h.ready();
 const p=h.bridge.getDocument(row);await flush();
 h.reply({type:'error',key:row.key,orderNo:row.orderNo,code:'not_ready',requestId:h.sent.at(-1).requestId});
 await assert.rejects(p,/已處理不代表這台電腦已保存原單/);
 assert.equal(h.sent.filter(m=>m.type==='get-document').length,1);
 assert.equal(h.sent.at(-1).order.mode,'reprint');
 const fresh=harness();fresh.ready();
 const newOrder={...row,stage:'pending',tracking:''};
 const pending=fresh.bridge.getDocument(newOrder);await flush();
 fresh.reply({type:'error',key:row.key,orderNo:row.orderNo,code:'not_ready',requestId:fresh.sent.at(-1).requestId});
 await assert.rejects(pending,/目前未能取得這筆貨運單/);
 assert.equal(fresh.sent.filter(m=>m.type==='get-document').length,1);
});


test('a handled order cannot start a shipment even without an explicit reprint option',async()=>{
 const h=harness();h.ready();const result=h.bridge.getDocument({...newOrder,handled:true},()=>{},{direct:true});
 await flush();const request=h.sent.at(-1);assert.equal(request.order.mode,'reprint');
 h.reply({requestId:request.requestId,type:'shipment-form',key:row.key,orderNo:row.orderNo,phase:'confirm',fields:[]});
 await assert.rejects(result,/停止補印/);
 assert.equal(h.sent.at(-1).type,'cancel');
 assert.equal(h.sent.some(m=>m.type==='shipment-choice'),false);
});

function modern(h){
  h.reply({requestId:h.sent.at(-1).requestId,type:'ready',helperVersion:'1.2.10',
    capabilities:{unifiedDocument:true,createShipment:true,readMetadata:true}});
}
test('only a responsive helper advertises creation and priority, stale probes never submit',async()=>{
  const h=harness();modern(h);
  assert.equal(await h.bridge.canStartNew(),true);assert.equal(h.bridge.prioritizesPrint(),true);
  h.advance(16000);assert.equal(h.bridge.prioritizesPrint(),false);
  const a=h.bridge.canStartNew(),b=h.bridge.canStartNew();
  assert.deepEqual(h.sent.map(x=>x.type),['probe','probe']);
  h.timers.get(Number(h.sent.at(-1).requestId))();
  assert.deepEqual(await Promise.all([a,b]),[false,false]);
  assert.equal(h.sent.some(m=>m.type==='get-document'),false);
  const old=harness();old.ready();assert.equal(await old.bridge.canStartNew(),false);
});
test('silent initial loading fails promptly without retry, a pending original keeps its full wait',async()=>{
  for(const stage of ['checking_login','reading_order','getting_document']){
    const h=harness();modern(h);const promise=h.bridge.getDocument(newOrder);await flush();
    const id=h.sent.at(-1).requestId;
    assert.equal(h.durations.get(Number(id)),25000);
    h.reply({type:'progress',stage,key:row.key,orderNo:row.orderNo,requestId:id});
    assert.equal(h.durations.get(Number(id)),stage==='getting_document'?180000:25000);
    h.timers.get(Number(id))();await assert.rejects(promise,/不會自動重送/);
    assert.deepEqual(h.sent.map(m=>m.type),['probe','get-document','cancel']);
  }
});
test('a valid form ends the initial timeout; original flags cannot launch a first invoice',async()=>{
  const h=harness();modern(h);const promise=h.bridge.getDocument(newOrder,()=>{},{direct:true});await flush();
  const id=h.sent.at(-1).requestId;
  h.reply({type:'shipment-form',phase:'confirm',fields:[],key:row.key,orderNo:row.orderNo,requestId:id});
  assert.equal(h.durations.get(Number(id)),180000);
  h.reply({...h.document(),requestId:id,reprint:true,alreadySubmitted:true});
  const d=await promise;assert.equal(d.reprint,true);assert.equal(d.alreadySubmitted,true);
});

test('1.2.10 offers the in-place update without blaming a silent order load on login',async()=>{
  const h=harness();modern(h);
  assert.equal(h.elements.get('shopeeHelperVersion').textContent,'1.2.10');
  assert.equal(h.elements.get('shopeeHelperUpdate').style.display,'inline-flex');
  const p=h.bridge.getDocument(newOrder);await flush();const id=h.sent.at(-1).requestId;
  h.reply({type:'progress',stage:'checking_login',key:row.key,orderNo:row.orderNo,requestId:id});
  h.timers.get(Number(id))();
  await assert.rejects(p,/更新取單助手/);
  assert.deepEqual(h.sent.map(m=>m.type),['probe','get-document','cancel']);
});
test('updated helper distinguishes missing order fields from login, without retrying',async()=>{
  for(const [code,pattern] of [['order_header',/出貨狀態/],['order_lines',/品名、數量/],['order_recipient',/取貨資料/],['login_required',/登入已失效/]]){
    const h=harness();
    h.reply({requestId:h.sent.at(-1).requestId,type:'ready',helperVersion:'1.2.11',
      capabilities:{unifiedDocument:true,createShipment:true,readMetadata:true}});
    assert.equal(h.elements.get('shopeeHelperVersion').textContent,'1.2.11');
    assert.equal(h.elements.get('shopeeHelperUpdate').style.display,'none');
    assert.equal(h.bridge.prioritizesPrint(),true);
    const p=h.bridge.getDocument(newOrder);await flush();const requestId=h.sent.at(-1).requestId;
    h.reply({type:'error',code,key:row.key,orderNo:row.orderNo,requestId});await assert.rejects(p,pattern);
    assert.deepEqual(h.sent.map(m=>m.type),['probe','get-document']);
  }
});

test('automatic defaults skip the form but end the initial read timeout at the verification pass',async()=>{
  for(const helperVersion of ['1.2.10','1.2.11']){
    const h=harness();
    h.reply({requestId:h.sent.at(-1).requestId,type:'ready',helperVersion,
      capabilities:{unifiedDocument:true,createShipment:true}});
    const progress=[];
    const p=h.bridge.getDocument(newOrder,msg=>progress.push(msg),{direct:true});await flush();
    const requestId=h.sent.at(-1).requestId;
    const send=stage=>h.reply({type:'progress',stage,key:row.key,orderNo:row.orderNo,requestId});
    send('checking_login');send('reading_order');
    assert.equal(h.durations.get(Number(requestId)),25000);
    const initial=h.timers.get(Number(requestId));
    send('reading_order');
    const verified=h.timers.get(Number(requestId));
    assert.equal(h.durations.get(Number(requestId)),180000);
    assert.match(progress.at(-1),/出貨狀態/);
    send('getting_document');
    assert.equal(h.timers.get(Number(requestId)),verified);
    h.reply({...h.document(),requestId});
    assert.equal((await p).tracking,row.tracking);
    assert.equal(h.timers.size,0);assert.equal(typeof initial,'function');
    assert.deepEqual(h.sent.map(m=>m.type),['probe','get-document']);
  }
});
