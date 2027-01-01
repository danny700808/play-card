'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),{JSDOM}=require('jsdom');
const read=p=>fs.readFileSync(p,'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function station(t,{live=true,lostReply=false,handled=false,saveFailed=false,editable=false}={}){
  const {window:w}=new JSDOM(read('shipping-desk.html'),{runScripts:'outside-only',
    url:'https://test.invalid/shipping-desk.html',pretendToBeVisual:true});
  t.after(()=>w.close());
  const find=s=>w.document.querySelector(s),events=[],jobs=[],calls=[];
  const row={platform:'EasyStore',key:'EasyStore:41',externalId:'41',channel:'蝦皮',
    orderNo:'261200XY000041',items:[{name:'鍵盤',sku:'120-0308-1',quantity:1}],stage:'pending',
    handled,handledAt:new Date().toISOString(),printCount:handled?1:0,canCreate:true,
    paidAmountStatus:'pending_collection',payableAmount:3384};
  if(editable)row.items=['11','12'].map(id=>({id,sku:'2300129',quantity:1,name:'測試鍵盤'}));
  w.ShippingModel=require('../store-agent/shipping-ui/model.js');
  w.AbortSignal=AbortSignal;
  w.URL.createObjectURL=()=> 'blob:fixture';
  w.URL.revokeObjectURL=()=>{};
  w.setTimeout=fn=>{queueMicrotask(fn);return 1;};
  w.setInterval=()=>0;
  w.matchMedia=()=>({matches:false,addEventListener(){}});
  w.YouziShopeeBridge={cancel(){},available:()=>true,async getDocument(){
    events.push('waybill');return {tracking:'TEST',pdf:new Uint8Array([1])};
  }};
  w.YouziLocalPrint={reset(){},async printDocument(row,links,after){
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
    if(d.action==='orders')return reply({orders:[{...row}],errors:{},connectors:[],
      updated:new Date().toISOString(),agentOnline:true,localShopeePrintEvent:true,invoiceReadyMs:live?90000:0});
    if(d.action==='packingInvoice'){
      const c=d.command;jobs.push(c);events.push(c.action);
      if(c.action==='quote')return reply({status:'done',result:{basis:'9'.repeat(64),amount:3384,freight:0,discount:216,
        items:[{id:'12',sku:'2300129',name:'測試鍵盤',qty:1,unitPrice:1600},{id:'11',sku:'2300129',name:'測試鍵盤',qty:1,unitPrice:2000}]}});
      if(c.action==='lookup')return reply({ban:c.ban,name:'測試樂器企業社'});
      if(c.action==='detail')return reply({status:'done',result:{kind:'company',total:3384,number:'ZZ00000041',state:'accepted',paper:true}});
      if(c.action==='select'&&lostReply)throw new TypeError('network');
      if(c.action==='select'&&c.body.adjustment)return reply({status:'done',result:{saved:true,amount:3384,invoiceTotal:1784,version:'edited'}});
      if(['result','select'].includes(c.action))return reply({status:'done',result:{saved:true,amount:3384,version:'v1'}});
    }
    if(d.action==='enqueue'){events.push(d.command);return reply({jobId:'fake-print-event'});}
    if(d.action==='result')return reply(saveFailed?{status:'error',error:'測試未保存'}:{status:'done',result:{ok:true}});
    if(d.action==='logout')return reply({ok:true});
    throw Error('unexpected simulated request');
  };
  for(const p of ['shipping-desk.js','shipping-mobile-picking.js','store-agent/shipping-ui/invoice.js','store-agent/shipping-ui/app.js'])w.eval(read(p));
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
  return {w,find,events,calls,jobs,row};
}
test('packing station shows original prices by line ID and sends applied changes only to the invoice command',async t=>{
  const {find,events,jobs,row}=await station(t,{editable:true});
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
  assert.equal(row.items[1].quantity,1);
  assert.equal(row.payableAmount,3384);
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
  const {events,find}=await station(t,{handled:true});
  find('[data-work=done]').click();await tick();
  assert.match(find('.si-panel').textContent,/三聯發票.*ZZ00000041/);
  assert.doesNotMatch(find('.si-panel').textContent,/退貨|更正|補印|作廢/);
  assert.equal(find('#si-history'),null);
  assert.deepEqual(events,['detail']);
  find('#shopeeDirectPrint').click();await tick();
  assert.match(find('#notice').textContent,/原貨運單已再次送印/);
  assert.doesNotMatch(find('#notice').textContent,/立即送印|回執在背景/);
  assert.equal(events.includes('select'),false);
});
