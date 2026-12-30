'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
function mount() {
  const {window:w}=new JSDOM(fs.readFileSync('shipping-desk.html','utf8'),{
    runScripts:'outside-only',url:'https://fixture.invalid/shipping-desk.html'
  });
  const doc=w.document;
  let resize;
  const media={matches:true,addEventListener:(event,fn)=>{resize=fn;}};
  w.matchMedia=()=>media;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  w.ShippingModel=require('../store-agent/shipping-ui/model.js');
  w.eval(fs.readFileSync('shipping-mobile-picking.js','utf8'));
  return {w,doc,resize:()=>{media.matches=!media.matches;resize();}};
}
test('mobile picking shows a summary, opens the full order and exits without printing',()=>{
  const {w,doc,resize}=mount();
  try{
    const view=w.YouziMobilePicking;
    w.ShippingTransport={loggedIn:()=>true,api:()=>assert.fail('opening a card must not send a request')};
    let renders=0;
    view.onChange(()=>renders++);
    const rows=[{key:'test-1',orderNo:'test 1',items:[
      {name:'套弦',sku:'A',quantity:2,variant:'012'},
      {name:'調音器',sku:'B',quantity:1,variant:'黑色'}
    ]},{key:'test-2',orderNo:'test 2',items:[{name:'單弦',quantity:1}]}];
    const empty=()=>'';
    view.render([{label:'測試',rows}],{escapeHtml:x=>String(x||''),packingItems:r=>r.items,
      badge:empty,deadlineHtml:empty,websiteStatusHtml:empty,paidAmountHtml:empty,localDay:empty});
    const cards=doc.querySelectorAll('button.pick-card');
    assert.equal(cards.length,2);
    assert.match(cards[0].textContent,/展開 2 項・共 3 件/);
    assert.doesNotMatch(cards[0].textContent,/調音器/);
    assert.doesNotMatch(cards[1].textContent,/展開/);
    cards[0].click();
    assert.equal(doc.querySelectorAll('#pickSheet article').length,2);
    assert.match(doc.querySelector('#pickContents').textContent,/調音器/);
    assert.equal(doc.querySelector('#pickSheet [data-check], #orders [data-check]'),null);
    doc.querySelector('#pickClose').click();
    assert.equal(doc.querySelector('#pickContents').textContent,'');
    resize();assert.equal(view.active(),false);assert.equal(renders,1);
    assert.equal(doc.querySelector('#refresh').textContent,'更新讀取最新訂單');
  } finally {w.close();}
});
test('the phone UI can read the order snapshot but cannot submit shipping jobs',async()=>{
  const {w}=mount();
  try{
    w.AbortSignal=AbortSignal;
    const calls=[];
    w.fetch=async(_,options)=>{
      const {action}=JSON.parse(options.body);
      calls.push(action);
      return {ok:true,json:async()=>action==='login'?{token:'fixture'}:{orders:[]}};
    };
    w.eval(fs.readFileSync('shipping-desk.js','utf8'));
    const transport=w.ShippingTransport;
    await new Promise(resolve=>{
      transport.ready(resolve);
      w.document.querySelector('#packingPassword').value='fixture';
      w.document.querySelector('#packingLoginForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
    });
    await transport.api('/api/orders');
    for(const path of ['/api/refresh','/api/preview','/api/process','/api/handling']){
      await assert.rejects(transport.api(path,{}),/僅供查看/);
    }
    assert.deepEqual(calls,['login','orders']);
  } finally {w.close();}
});
