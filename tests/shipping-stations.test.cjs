'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const read=path=>require('node:fs').readFileSync(path,'utf8');
const invoice=read('store-agent/shipping-ui/invoice.js');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function station(t,snapshot){
  const {window:w}=new JSDOM(read('shipping-desk.html'),{
    runScripts:'outside-only',url:'https://test.invalid/shipping-desk.html?embedded=1',pretendToBeVisual:true
  });
  t.after(()=>w.close());
  const calls=[],find=selector=>w.document.querySelector(selector);
  let poll,start;
  w.setInterval=(fn,ms)=>{if(fn.name==='pollSnapshot'){assert.equal(ms,15000);poll=fn;}};
  w.ShippingModel=require('../store-agent/shipping-ui/model.js');
  w.ShippingTransport={managesInvoices:true,loggedIn:()=>true,ready(fn){start=fn;},
    async api(path){calls.push(path);assert.equal(path,'/api/orders');return structuredClone(snapshot);}};
  w.eval(invoice.slice(0,invoice.indexOf('// The preview generator'))+'\nW.install=install;\n})(window);');
  w.YouziShippingInvoice=w.install(async action=>{
    calls.push(action);assert.equal(action,'detail');
    return {state:'accepted',kind:'company',paper:true,printed:true,number:'ZZ00000041',total:3384};
  });
  w.eval(read('store-agent/shipping-ui/app.js'));
  await start();
  return {w,find,calls,poll};
}
test('two signed-in stations update from one snapshot without printing, losing active input or reissuing',async t=>{
  const order={platform:'EasyStore',channel:'蝦皮',stage:'pending',externalId:'41',orderNo:'261200XY000041',
    key:'EasyStore:41',items:[{name:'鍵盤',quantity:1}],paidAmountStatus:'pending_collection',payableAmount:3384};
  const snapshot={orders:[order],updated:new Date().toISOString(),errors:{},connectors:[]};
  const main=await station(t,snapshot),second=await station(t,snapshot);
  for(const {find} of [main,second]){
    assert.equal(find('#shopeeDirectPrint').textContent,'列印貨運單＋發票');
    assert.equal(find('[data-si=personal]').getAttribute('aria-pressed'),'true');
    assert.equal(find('[data-work=pending] strong').textContent,'1');
  }
  second.find('[data-si=company]').click();
  const buyer=second.find('[name=buyer]');
  buyer.value='12345675';buyer.dispatchEvent(new second.w.Event('input'));
  assert.ok(second.find('[name=title]'));
  await second.poll();
  assert.equal(second.calls.length,1);
  assert.equal(second.find('[name=buyer]'),buyer);
  buyer.blur();
  await second.poll();
  assert.equal(second.find('[name=buyer]').value,'12345675');
  assert.equal(main.find('[name=buyer]'),null);
  Object.assign(order,{handled:true,handlingAction:'printed',printCount:1,handledAt:new Date().toISOString()});
  for(const {poll,find,calls} of [main,second]){
    await poll();
    assert.equal(find('[data-work=pending] strong').textContent,'0');
    assert.equal(find('[data-work=done] strong').textContent,'1');
    find('[data-work=done]').click();await tick();
    assert.match(find('.si-panel').textContent,/三聯發票.*ZZ00000041/);
    assert.match(find('#shopeeDirectPrint').textContent,/再次列印貨運單/);
    assert.ok(calls.every(path=>path==='/api/orders'||path==='detail'));
  }
});
