'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const read=path=>fs.readFileSync(path,'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));

async function station(t,{phone=false,offline=false,momo,shopeeItem}={}){
  const {window:w}=new JSDOM(read('shipping-desk.html'),{
    runScripts:'outside-only',url:'https://fixture.invalid/shipping-desk.html',pretendToBeVisual:true
  });
  t.after(()=>w.close());
  const find=sel=>w.document.querySelector(sel);
  const all=sel=>Array.from(w.document.querySelectorAll(sel));
  const now=new Date().toISOString(),past=new Date(Date.now()-86400000).toISOString().replace(/\.\d{3}Z/,'Z');
  const orders=['蝦皮','LINE','來源待確認','官網','MOMO','酷澎','LINE','來源待確認'].map((channel,i)=>({
    channel,platform:'EasyStore',externalId:String(i+1),key:'EasyStore:'+(i+1),orderNo:'TEST000000000'+i,
    stage:'pending',date:now,handled:i>=6,handledAt:now,canCreate:true,deliveryMethod:'蝦皮店到店',
    paidCurrency:'TWD',paidAmountStatus:'confirmed',paidAmount:240,
    items:[{sku:'120-0308-'+i,name:'鍵盤',quantity:2}],
    ...(i===2?{shippingDeadlineAt:past,shippingDeadlineText:past,shippingDeadlinePrecision:'minute',
      shippingDeadlineSource:'測試',shippingDeadlineVerifiedAt:now}:{})
  }));
  if(shopeeItem)orders[0].items=[shopeeItem];
  if(momo)Object.assign(orders.find(row=>row.channel==='MOMO'),{
    key:'MOMO:TEST0000000004:1',platform:'MOMO',shippingMethod:'third',carrier:'新竹貨運',deliveryMethod:'新竹貨運',...momo
  });
  const deskHealth={seller:'ready',easy:'ready',momo:'ready',coupang:'ready',printer:'ready',
    sellerAt:now,easyAt:now,checkedAt:now,printerAt:now};
  const snapshot={orders,updated:now,errors:{},agentOnline:true,deskHealth};
  let start;
  const media={matches:true,addEventListener(type,fn){this.change=fn;}};
  if(phone)Object.defineProperty(w.navigator,'userAgent',{value:'iPhone'});
  w.matchMedia=q=>q.includes('min-width')?media:{matches:phone,addEventListener(){}};
  w.setInterval=()=>0;
  w.AbortSignal=AbortSignal;
  w.fetch=async url=>{
    assert.equal(url,'http://127.0.0.1:18182/health');
    return {ok:true,json:async()=>({service:'youzi-shipping-print'})};
  };
  const calls=[];
  w.ShippingTransport={loggedIn:()=>true,ready(fn){start=fn;},
    packingInvoices:phone?null:{ready:()=>true,call:async action=>{calls.push(action);throw Error('unexpected invoice action');}},
    async api(path){calls.push(path);if(offline)throw Error('讀取失敗');return structuredClone(snapshot);}
  };
  find('#packingApp').hidden=false;
  for(const p of ['store-agent/shipping-ui/model.js','shipping-mobile-picking.js','shipping-desk-layout.js',
    'shipping-health.js','store-agent/shipping-ui/invoice.js','store-agent/shipping-ui/app.js'])w.eval(read(p));
  await start();await settle();
  return {w,find,all,media,calls,snapshot};
}

test('verified reference displays the colour and source on thumbnail and zoom without mutating the order',async t=>{
  const item={name:'AROMA TG-08 音箱-黃色',variant:'',sku:'2040930-4',quantity:1,
    image:'https://fixture.invalid/yellow.png',imageSource:'參考圖',imageVariant:'黃色'};
  const {find}=await station(t,{shopeeItem:item});
  find('[data-channel="蝦皮"]').click();
  assert.equal(find('#detail .item-variant').textContent,'黃色');
  assert.equal(find('#detail .image-kind').textContent,'參考圖');
  assert.equal(find('#detail .item-photo img').getAttribute('referrerpolicy'),'no-referrer');
  find('#imageDialog').showModal=()=>{};
  find('#detail .item-photo').click();
  assert.equal(find('#largeImage').src,item.image);
  assert.match(find('#imageTitle').textContent,/黃色.*參考圖/);
  assert.equal(item.variant,'');
});

test('desktop shows one print option, keeps company entry, and groups other sources with overdue warnings',async t=>{
  const {w,find,all,calls,media}=await station(t);
  assert.deepEqual(all('[data-channel]').map(b=>b.textContent),['全部','蝦皮','酷澎','MOMO','官網','其他']);
  assert.deepEqual(all('[data-work]').map(b=>b.textContent),['未處理 6','已處理 2']);
  assert.equal(find('#orders [data-check]'),null);
  assert.equal(find('#batchPrint').disabled,true);
  find('[data-channel="蝦皮"]').click();
  assert.match(find('.desk-id').textContent,/NT\$240\s*2 件/);
  assert.match(find('.desk-delivery').textContent,/蝦皮店到店最晚出貨/);
  assert.deepEqual(all('#detail .actions button').map(b=>b.textContent),['列印貨運單＋發票']);
  assert.doesNotMatch(find('#detail').textContent,/二聯經買方同意|貨運單與發票分別送印/);
  find('[data-si=company]').click();
  assert.ok(find('[name=buyer]')&&find('[name=title]'));
  find('[data-channel="其他"]').click();
  assert.equal(find('[data-logistics=all] strong').textContent,'2');
  assert.deepEqual(all('.desk-card .badge').map(b=>b.textContent).sort(),['LINE','來源待確認'].sort());
  assert.ok(find('.desk-card .overdue'));
  find('#search').value='12003082';
  find('#search').dispatchEvent(new w.Event('input'));
  assert.equal(all('.desk-card').length,1);
  assert.ok(find('#resolveExpired'));
  find('#search').value='';
  find('[data-work=done]').click();
  assert.equal(all('.desk-card').length,2);
  media.matches=false;media.change();
  assert.equal(find('[data-channel].active').textContent,'全部');
  assert.ok(find('[data-work=expired]'));
  assert.deepEqual(calls,['/api/orders']);
});
test('MOMO hides only the first-print pickup reminder, never the error or pickup result',async t=>{
  const hint='新竹貨運｜首次列印取號會一併叫件，即使未出紙也可能通知物流。補印不重叫。';
  const pending='新竹貨運｜叫件結果待確認，請查 momo 店＋「未安排取件」。補印不會重叫。';
  for(const [momo,expected] of [
    [{blockReason:hint},null],
    [{jobError:'列印失敗 <請核對> '+hint},'列印失敗 <請核對>'],
    [{blockReason:'地址有異動 '+hint},'地址有異動'],
    [{blockReason:pending},pending],
    [{stale:true,blockReason:hint},'資料尚未更新，請重新讀取。']
  ]){
    const {find,calls}=await station(t,{momo});
    find('[data-channel="MOMO"]').click();
    assert.equal(find('#detail .badge').textContent,'MOMO');
    assert.equal(find('#detail .block-note')?.textContent??null,expected);
    assert.doesNotMatch(find('#detail').textContent,/首次列印取號/);
    if(!expected)assert.equal(find('#prepare:not(:disabled)').textContent,'列印貨運單');
    assert.deepEqual(calls,['/api/orders']);
  }
});
test('desktop light tracks problems while collapsed and retains the repair links',async t=>{
  const {w,find,snapshot}=await station(t);
  const light=find('#deskHealthToggle');
  assert.equal(light.textContent,'出貨狀態');
  assert.equal(light.closest('.desk-health-menu').previousElementSibling,find('#packingApp .page-title h1'));
  assert.equal(find('.packing-session #deskHealthToggle'),null);
  assert.equal(light.dataset.state,'ready');
  assert.ok(find('#deskHealth').hidden);
  snapshot.deskHealth.easy='login';
  w.YouziHealth.update(snapshot);
  assert.equal(light.dataset.state,'warning');
  light.click();
  assert.equal(find('#deskHealth').hidden,false);
  assert.equal(find('#healthEasy').textContent,'主機需登入');
  assert.ok(find('#healthEasy').closest('a[href]'));
  light.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(light.getAttribute('aria-expanded'),'false');
  snapshot.deskHealth.easy='ready';
  w.YouziHealth.update(snapshot);
  assert.equal(light.dataset.state,'ready');
});
test('first disconnected read has a red indicator and leaves the failure visible',async t=>{
  const {find}=await station(t,{offline:true});
  assert.equal(find('#deskHealthToggle').dataset.state,'warning');
  assert.equal(find('#healthHost').textContent,'未連線');
  assert.match(find('#notice').textContent,/讀取失敗/);
});
test('embedded desktop uses the visible parent title, preserves live diagnostics and cleans up on exit',async t=>{
  const {window:portal}=new JSDOM('<div><h1 id="opsPageTitle">出貨工作台</h1></div><section id="opsContent"><div><iframe id="opsShippingFrame"></iframe></div></section>',{
    runScripts:'outside-only',url:'https://fixture.invalid/portal.html#shipping',pretendToBeVisual:true
  });
  t.after(()=>portal.close());
  const find=sel=>portal.document.querySelector(sel);
  const w=find('iframe').contentWindow;
  w.document.open();w.document.write(read('shipping-desk.html'));w.document.close();
  w.setInterval=()=>0;
  w.AbortSignal=AbortSignal;
  w.fetch=async()=>({ok:true,json:async()=>({service:'youzi-shipping-print'})});
  w.ShippingTransport={loggedIn:()=>true};
  w.YouziDeskLayout={compact:()=>true,onChange(){}};
  w.document.querySelector('#packingApp').hidden=false;
  w.eval(read('shipping-health.js'));
  const now=new Date().toISOString();
  const data={agentOnline:true,deskHealth:{seller:'ready',easy:'ready',momo:'ready',coupang:'ready',printer:'ready',
    sellerAt:now,easyAt:now,printerAt:now,checkedAt:now}};
  w.YouziHealth.update(data);await settle();
  const light=find('#opsPageTitle + .desk-health-menu #deskHealthToggle');
  assert.equal(light.dataset.state,'ready');
  assert.equal(w.document.querySelector('#deskHealthToggle'),null);
  assert.equal(w.document.querySelector('#deskHealth').hidden,true);
  light.click();assert.equal(find('#deskHealth').hidden,false);
  data.agentOnline=false;w.YouziHealth.update(data);
  assert.equal(light.dataset.state,'warning');
  assert.equal(find('#healthHost').textContent,'未連線');
  assert.ok(find('#healthEasy').closest('a[href]'));
  find('#opsPageTitle').click();assert.equal(find('#deskHealth').hidden,true);
  find('#opsContent').replaceChildren();await settle();
  assert.equal(find('#deskHealthToggle'),null);
});
test('phone keeps the separate sources, original progress tabs and read-only picker',async t=>{
  const {find,all,calls}=await station(t,{phone:true});
  assert.ok(find('html.phone-picking:not(.compact-desk)'));
  assert.equal(all('[data-channel]').length,7);
  assert.ok(find('[data-channel="LINE"]')&&find('[data-channel="來源待確認"]'));
  assert.equal(all('[data-work]').length,4);
  assert.ok(find('.pick-card'));
  assert.equal(find('#deskHealthToggle, #detail .actions'),null);
  assert.deepEqual(calls,['/api/orders']);
});
