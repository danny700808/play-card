'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const script=fs.readFileSync('store-agent/shipping-ui/invoice.js','utf8');
const boundary=script.indexOf('// The preview generator');
assert.ok(boundary>0,'Isolate UI tests from the Firebase bootstrap');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const shopee={key:'EasyStore:41',platform:'EasyStore',orderNo:'261200XY000041',channel:'蝦皮'};
const web={key:'EasyStore:42',platform:'EasyStore',orderNo:'#1042',channel:'官網'};
const company={buyer:'12345675',title:'測試樂器企業社'};
const receipt={number:'ZZ00000008',revision:1,kind:'personal',state:'accepted',paper:true,
  printed:true,canCorrect:true,canReturn:true,total:1050,items:[
    {name:'試用琴弦',qty:3,value:1000},{name:'試用琴袋',qty:1,value:50}]};
const identity=({key,orderNo,channel})=>({key,orderNo,channel});

function fixture(t,options={}) {
  const dom=new JSDOM('<nav id="workTabs"></nav><main id="detail"></main>',{
    url:'https://test.invalid/shipping-desk.html?embedded=1',runScripts:'outside-only'
  });
  t.after(()=>dom.window.close());
  const w=dom.window,doc=w.document,calls=[],lookups=[];
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  w.eval(script.slice(0,boundary)+'\nW.install=install;\n})(window);');
  const desk=w.install(async (action,body)=>{
    // Cross the same JSON boundary as an HTTPS callable, without touching the network.
    const data=JSON.parse(JSON.stringify(body));
    calls.push({action,body:data});
    if (options[action])return options[action](data);
    if (action==='select')return {saved:true,version:'v1'};
    if (action==='detail')return structuredClone(receipt);
    if (action==='search')return {rows:[shopee,web]};
    assert.ok(['correct','return','retry','reprint'].includes(action),'No shipping command from this dialog');
    return {message:'模擬主機已確認'};
  },async ban=>{
    lookups.push(ban);
    return options.lookup?options.lookup(ban):{ban,name:company.title};
  },options.mode,undefined,options.overview===true,options.packingOnly===true);
  const $=s=>doc.querySelector(s);
  function mount(r,done=false,locked=false) {
    $('#detail').innerHTML='<div class="actions"><button>列印貨運單</button></div>';
    desk.mount(r,done,locked);
  }
  function input(k,v,root='') {
    const el=$(root+' [name="'+k+'"]');
    assert.ok(el,k);
    if (el.type==='checkbox')el.checked=v;
    else el.value=String(v);
    el.dispatchEvent(new w.Event('input',{bubbles:true}));
  }
  async function click(act,root='#detail') {
    const b=$(root+' [data-si="'+act+'"]');
    assert.ok(b,act);b.click();await tick();
  }
  function submit(){
    $('dialog form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
    return tick();
  }
  const sent=action=>calls.filter(x=>x.action===action).map(x=>x.body);
  return {w,$,desk,calls,lookups,mount,input,click,submit,sent};
}

test('default two-part selection sits before the label and never applies to momo, Coupang or LINE',async t=>{
  const {$,desk,mount,sent}=fixture(t);
  for(const row of [shopee,web]){
    mount(row);
    assert.ok($('.si-panel + .actions'));
    assert.equal($('[data-si=personal]').getAttribute('aria-pressed'),'true');
    assert.equal($('[name=buyer]'),null);
    await desk.prepare(row);
  }
  for(const row of [{...shopee,channel:'MOMO'},{...web,channel:'酷澎'},{...web,channel:'LINE'},
                    {...shopee,platform:'Coupang'},{...web,key:'MOMO:1:1'}]){
    mount(row);
    assert.equal($('.si-panel'),null);
    assert.ok(!desk.eligible(row));
    await desk.prepare(row);
  }
  assert.deepEqual(sent('select'),[shopee,web].map(r=>({...identity(r),kind:'personal',buyer:'',title:''})));
});

test('company lookup and manual title survive rerender, remain order-scoped and clear on successful submission',async t=>{
  const {$,desk,mount,input,click,sent,lookups}=fixture(t);
  mount(shopee);
  await click('company');
  input('buyer','123');
  await click('lookup');assert.deepEqual(lookups,[]);
  await assert.rejects(desk.prepare(shopee),/統編/);
  input('buyer',company.buyer);
  await assert.rejects(desk.prepare(shopee),/抬頭/);
  assert.deepEqual(sent('select'),[]);
  await click('lookup');
  assert.equal($('[name=title]').value,company.title);
  mount(web);
  assert.equal($('[name=title]'),null);
  await click('company');
  input('buyer','01234567');input('title','另一家測試公司');
  await desk.prepare(web);
  mount(shopee,false,true);
  assert.ok($('fieldset').disabled);
  assert.equal($('[name=buyer]').value,company.buyer);
  assert.equal($('[name=title]').value,company.title);
  await desk.prepare(shopee);
  mount(shopee);await click('personal');
  await desk.prepare(shopee);
  assert.deepEqual(sent('select'),[
    {...identity(web),kind:'company',buyer:'01234567',title:'另一家測試公司'},
    {...identity(shopee),kind:'company',...company},
    {...identity(shopee),kind:'personal',buyer:'',title:'',version:'v1'}
  ]);
  desk.submitted(web);
  mount(web);await desk.prepare(web);
  assert.deepEqual(sent('select').at(-1),{...identity(web),kind:'personal',buyer:'',title:''});
});

test('late registry responses cannot overwrite a new buyer or manual edit; unsaved choice blocks printing',async t=>{
  let finish;
  const {$,desk,mount,input,click}=fixture(t,{
    lookup:()=>new Promise(r=>finish=r),select:()=>({saved:false})
  });
  mount(web);await click('company');
  input('buyer',company.buyer);await click('lookup');
  input('buyer','01234567');input('title','手動確認的抬頭');
  finish({ban:company.buyer,name:company.title});await tick();
  assert.equal($('[name=title]').value,'手動確認的抬頭');
  input('buyer','01111111');assert.equal($('[name=title]').value,'');
  input('title','新抬頭');
  await assert.rejects(desk.prepare(web),/尚未確認/);
});

test('handled search works without the active queue, filters irrelevant channels and opens a historical invoice',async t=>{
  const {$,desk,submit,input,sent,click}=fixture(t,{search:()=>({rows:[
    {...web,invoiceNumber:receipt.number,handledAt:'2025-04-01T00:00:00+08:00'},
    {...web,channel:'MOMO'},{...shopee,platform:'Coupang'}
  ]})});
  for(const state of [['pending','蝦皮'],['done','MOMO'],['done','酷澎']]){
    desk.historyButton(...state);assert.equal($('#si-history'),null);
  }
  desk.historyButton('done','全部');
  $('#si-history').click();
  input('q','ZZ');await submit();assert.deepEqual(sent('search'),[]);
  input('q','ZZ-00000008');await submit();
  assert.deepEqual(sent('search'),[{query:'ZZ-00000008'}]);
  assert.equal($('.si-results').children.length,1);
  assert.match($('.si-results').textContent,/2025-04-01/);
  $('.si-results button').click();await tick();
  assert.deepEqual(sent('detail'),[identity(web)]);
  assert.match($('dialog').textContent,/ZZ00000008/);
  assert.ok($('dialog [data-si=reprint]'));
  await click('back','dialog');
  assert.equal($('dialog [name=q]').value,'ZZ-00000008');
  desk.reset();assert.equal($('#si-history'),null);assert.equal($('dialog').open,false);
});

for(const [action,printed] of [['reprint',true],['retry',false]]){
  test('handled '+action+' requires confirmation, sends the original number once and makes no label request',async t=>{
    let finish;
    const {$,mount,click,input,submit,calls,sent}=fixture(t,{
      detail:()=>({...receipt,printed}),[action]:()=>new Promise(r=>finish=r)
    });
    mount(shopee,true);await tick();await click(action);
    assert.match($('dialog').textContent,/Q90EC/);
    await submit();
    assert.deepEqual(sent(action),[]);
    input('confirm',true);
    await Promise.all([submit(),submit()]);
    assert.deepEqual(sent(action),[{...identity(shopee),number:receipt.number,revision:1,confirm:true}]);
    finish({message:'送印完成'});await tick();
    assert.match($('dialog').textContent,/送印完成/);
    assert.ok(calls.every(c=>['detail',action].includes(c.action)));
  });
}

test('a changed, electronic or unaccepted invoice never silently prints',async t=>{
  let status=receipt;
  const {$,mount,click,calls}=fixture(t,{detail:()=>status});
  mount(web,true);await tick();
  status={...receipt,paper:false,canCorrect:false};
  await click('reprint');
  assert.equal($('dialog form'),null);
  assert.equal($('#detail [data-si=reprint]'),null);
  status={state:'pending',message:'等待回執'};
  await click('detail');
  assert.match($('dialog').textContent,/等待回執/);
  assert.equal($('#detail [data-si=retry]'),null);
  assert.ok(calls.every(c=>c.action==='detail'));
});

test('panel reads coalesce and a delayed result cannot replace a newer invoice',async t=>{
  let old;
  const newer={...receipt,number:'ZZ00000022',revision:2};
  const {$,mount,click,sent}=fixture(t,{detail:()=>old?newer:new Promise(resolve=>old=resolve)});
  mount(web,true);mount(web,true);
  assert.equal(sent('detail').length,1);
  await click('detail');
  old(receipt);await tick();
  assert.match($('.si-panel').textContent,/ZZ00000022/);
  mount(web,true);
  assert.match($('.si-panel').textContent,/ZZ00000022/);
  assert.equal(sent('detail').length,2);
  const clock=$('.si-panel').ownerDocument.defaultView.Date;
  const future=clock.now()+16000;
  clock.now=()=>future;
  mount(web,true);await tick();
  assert.equal(sent('detail').length,3);
});

test('uncertain reprint replaces the submit form with a read-only status query',async t=>{
  const {$,mount,click,input,submit,sent}=fixture(t,{reprint:()=>{
    throw Object.assign(Error('請核對待印工作'),{uncertain:true});
  }});
  mount(web,true);await tick();await click('reprint');
  input('confirm',true);await submit();
  assert.equal($('dialog form'),null);
  assert.match($('dialog').textContent,/核對待印工作/);
  await click('again','dialog');
  assert.equal(sent('reprint').length,1);
  assert.equal(sent('detail').length,3);
});

test('correction requires new business information, original disposition, evidence, consent and filing check',async t=>{
  const {mount,click,input,submit,sent}=fixture(t);
  mount(shopee,true);await tick();await click('correct');await submit();
  input('buyer',company.buyer);await click('lookup','dialog');
  input('paper','none');input('evidence','書面確認 001');
  input('consent',true);await submit();assert.deepEqual(sent('correct'),[]);
  input('unreported',true);await submit();
  assert.deepEqual(sent('correct'),[{...identity(shopee),...company,number:receipt.number,revision:1,
    reason:'買方需改開統編發票',evidence:'書面確認 001',unreported:true,consent:true,
    paperRecovered:false,neverDelivered:true,queueClear:true}]);
});

for(const overview of [true,false]){
  test((overview?'order overview':'shipping desk')+' offers full void separately, requires confirmation and never reissues',async t=>{
    let status={...receipt,canVoid:true,revision:overview?3:1},finish;
    const row=overview?web:shopee;
    const {w,$,desk,mount,click,input,submit,sent,calls}=fixture(t,{overview,detail:()=>status,
      voidOnly:()=>new Promise(resolve=>{finish=resolve})});
    if(overview)await desk.openOrder('42');else{mount(row,true);await tick()}
    const root=overview?'dialog':'#detail';
    assert.ok($(root+' .si-primary-actions [data-si=return]'));
    assert.equal($(root+' .si-primary-actions [data-si=voidOnly]').textContent,overview?'整張作廢':'作廢發票');
    await click('voidOnly',root);
    await submit();assert.equal(sent('voidOnly').length,0);
    input('reason','未成交誤開','dialog');await submit();assert.equal(sent('voidOnly').length,0);
    input('paperCollected',true,'dialog');w.confirm=()=>assert.fail('native popup');await submit();
    assert.equal(sent('voidOnly').length,0);
    assert.match($('.si-review').textContent,/ZZ00000008.*未成交誤開.*不重開/);
    assert.equal($('[data-si=commit]').textContent,'確認整張作廢');
    await click('edit','dialog');
    assert.equal($('[name=reason]').value,'未成交誤開');
    assert.equal(sent('voidOnly').length,0);
    await submit();
    await Promise.all([click('commit','dialog'),click('commit','dialog')]);
    assert.deepEqual(sent('voidOnly'),[{...identity(row),number:receipt.number,revision:status.revision,total:1050,
      reason:'未成交誤開',paperCollected:true,confirm:true}]);
    status={state:'voided',action:'voidOnly',message:'已作廢，未重開。'};
    finish({message:'作廢處理中'});await tick();await click('again','dialog');
    assert.match($('dialog').textContent,/已作廢/);
    assert.equal($('dialog [data-si=return],dialog [data-si=voidOnly],dialog [data-si=reprint]'),null);
    assert.ok(calls.every(x=>['detail','search','voidOnly'].includes(x.action)));
  });
}
test('packing remains status-only, a stale or offline invoice cannot open a void form',async t=>{
  const packing=fixture(t,{packingOnly:true,detail:()=>({...receipt,canVoid:true})});
  packing.mount(web,true);await tick();
  assert.equal(packing.$('[data-si=return],[data-si=voidOnly]'),null);
  await packing.desk.openOrder('42');assert.equal(packing.sent('search').length,0);
  let info={...receipt,canVoid:true};
  const {$,mount,click,sent}=fixture(t,{detail:()=>info});
  mount(web,true);await tick();
  info={...receipt,voidOffline:true};await click('voidOnly');
  assert.equal($('dialog form'),null);assert.equal(sent('voidOnly').length,0);
  assert.match($('.si-panel').textContent,/作廢服務離線/);
});
test('return shows the prorated amount and disallows excessive quantity or missing evidence',async t=>{
  const {w,$,mount,input,submit,sent,click}=fixture(t);
  w.confirm=()=>true;
  mount(web,true);await tick();await click('return');
  input('qty0','4');input('ref','R-001');input('consent',true);await submit();
  assert.deepEqual(sent('return'),[]);assert.equal($('#si-refund').textContent,'—');
  input('qty0','2');input('qty1','1');
  assert.equal($('#si-refund').textContent,'NT$717');
  await submit();assert.deepEqual(sent('return'),[]);
  input('evidence','退回物品已點收');assert.equal($('[name=consent]').checked,false);input('consent',true);await submit();
  assert.equal(sent('return').length,0);
  assert.match($('.si-review').textContent,/試用琴弦 × 2.*667.*試用琴袋 × 1.*50/);
  await click('commit','dialog');
  assert.deepEqual(sent('return'),[{...identity(web),number:receipt.number,revision:1,quantities:[2,1],
    refund:717,reason:'商品退貨',ref:'R-001',consent:true,evidence:'退回物品已點收'}]);
});
test('one first print click resolves prepaid and discounted COD reviews without a popup on either channel',async t=>{
  const token='review-11111111-2222-4333-8444-555555555555';
  const version='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  for(const channel of [web,shopee])for(const paid of [true,false]){
    const row={...channel,paidCurrency:'TWD',...(paid?{paidAmountStatus:'confirmed',paidAmount:'3384.00'}:
      {paidAmountStatus:'pending_collection',payableAmount:3384})};
    const f=fixture(t,{select:b=>b.version===token?{saved:true,version,amount:3384}:
      {review:true,saved:false,paid,amount:3384,discount:216,version:token}});
    f.w.confirm=()=>assert.fail('unexpected first-print confirmation');
    f.mount(row);
    assert.match(f.$('.si-panel').textContent,/3,384/);
    assert.match(f.$('.si-help').textContent,/二聯經買方同意免附明細時只印證明聯，三聯含明細/);
    if(!paid){
      await f.click('company');f.input('buyer',company.buyer);f.input('title',company.title);
    }
    assert.equal(f.sent('select').length,0);
    await f.desk.prepare(row);
    const choice={...identity(row),...(paid?{kind:'personal',buyer:'',title:''}:{kind:'company',...company})};
    assert.deepEqual(f.sent('select'),[choice,{...choice,version:token}]);
    await assert.rejects(f.desk.prepare({...row,paidAmount:3600,payableAmount:3600}),/金額已變動/);
    assert.deepEqual(f.sent('select').at(-1),{...choice,version});
    assert.equal(f.sent('select').length,3);
  }
});
test('a changed order, buyer or payment cannot accept a review or release a late saved result',async t=>{
  const review={review:true,saved:false,paid:false,amount:380,discount:20,version:'review-11111111-2222-4333-8444-555555555555'};
  const saved={saved:true,amount:380,version:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'};
  for(const phase of [1,2])for(const change of ['identity','payment','title','kind']){
    const row={...web,paidCurrency:'TWD',paidAmountStatus:'pending_collection',payableAmount:380};
    let resolve;
    const f=fixture(t,{select:b=>!b.version&&phase===2?review:new Promise(r=>resolve=r)});
    f.w.confirm=()=>assert.fail('unexpected first-print confirmation');
    f.mount(row);await f.click('company');f.input('buyer',company.buyer);f.input('title',company.title);
    const result=f.desk.prepare(row);await tick();
    if(change==='identity')row.orderNo='#999';
    if(change==='payment')Object.assign(row,{paidAmountStatus:'confirmed',paidAmount:380});
    if(change==='title')f.input('title','另一家公司');
    if(change==='kind')await f.click('personal');
    resolve(phase===1?review:saved);
    await assert.rejects(result,/已變動/);
    assert.equal(f.sent('select').length,phase);
  }
});
test('COD review requires matching payment and one valid final host version',async t=>{
  const row={...web,paidAmountStatus:'pending_collection',payableAmount:380};
  const review={review:true,saved:false,paid:false,amount:380,discount:60,version:'review-11111111-2222-4333-8444-555555555555'};
  for(const patch of [{paid:true},{paid:null},{discount:-1},{discount:0.5},{amount:381},{version:'review-invalid'}]){
    const f=fixture(t,{select:()=>({...review,...patch})});
    f.mount(row);f.w.confirm=()=>assert.fail('unexpected COD confirmation');
    await assert.rejects(f.desk.prepare(row),/已變動/);
    assert.equal(f.sent('select').length,1);
  }
  for(const final of [review,{...review,saved:true},{saved:true,amount:380,version:review.version},
    {saved:true,amount:380},{saved:true,amount:379,version:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}]){
    const f=fixture(t,{select:b=>b.version?final:review});
    f.mount(row);f.w.confirm=()=>assert.fail('unexpected COD confirmation');
    await assert.rejects(f.desk.prepare(row),/尚未確認|已變動/);
    assert.equal(f.sent('select').length,2);
  }
  const invalid=fixture(t,{select:()=>({saved:true,amount:380,version:review.version})});
  invalid.mount(row);
  await assert.rejects(invalid.desk.prepare(row),/尚未確認/);
  await assert.rejects(invalid.desk.prepare(row),/尚未確認/);
  assert.equal(invalid.sent('select')[1].version,undefined);
});


test('prepaid Shopee submits once on the current host and completes an older host review without a popup',async t=>{
  const row={...shopee,paidAmountStatus:'confirmed',paidAmount:3384};
  const token='review-11111111-2222-4333-8444-555555555555',version='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  for(const legacy of [true,false]){
    const f=fixture(t,{select:b=>legacy&&!b.version?{review:true,saved:false,paid:true,
      amount:3384,discount:216,version:token}:{saved:true,amount:3384,version}});
    f.mount(row);
    f.w.confirm=()=>assert.fail('unexpected prepaid confirmation');
    const accepted=[];
    await f.desk.prepare(row,v=>accepted.push(v));
    const choice={...identity(row),kind:'personal',buyer:'',title:''};
    assert.deepEqual(f.sent('select'),legacy?[choice,{...choice,version:token}]:[choice]);
    assert.deepEqual(accepted,[version]);
  }
});
test('a mismatched or repeated Shopee prepaid review cannot authorize a new selection',async t=>{
  const row={...shopee,paidAmountStatus:'confirmed',paidAmount:3384};
  const review={review:true,saved:false,paid:true,amount:3384,discount:216,version:'review-11111111-2222-4333-8444-555555555555'};
  for(const patch of [{amount:3383},{invoiceTotal:3385},{paid:false},{saved:true},{discount:-1},{version:'review-'+'1'.repeat(36)},{}]){
    const f=fixture(t,{select:()=>({...review,...patch})});
    f.mount(row);f.w.confirm=()=>assert.fail('unexpected prepaid confirmation');
    await assert.rejects(f.desk.prepare(row),/已變動|尚未確認/);
    assert.equal(f.sent('select').length,Object.keys(patch).length?1:2);
  }
});

test('overview matches the exact host key and asks before sending the full remaining allowance',async t=>{
  const {$,desk,sent,click,input,submit}=fixture(t,{overview:true});
  await desk.openOrder('42');
  assert.deepEqual(sent('search'),[{query:'YZES42'}]);
  assert.deepEqual(sent('detail'),[identity(web)]);
  assert.equal($('dialog [data-si=reprint]'),null);
  await click('return','dialog');
  await click('all','dialog');
  assert.equal($('#si-refund').textContent,'NT$1,050');
  input('ref','R-113','dialog');input('evidence','已核對','dialog');input('consent',true,'dialog');
  const w=$('dialog').ownerDocument.defaultView;
  w.confirm=()=>assert.fail('native popup');
  await submit();
  assert.equal(sent('return').length,0);
  assert.equal($('#si-title').textContent,'核對本次折讓');
  assert.equal($('[data-si=commit]').textContent,'確認送出折讓');
  assert.match($('.si-review').textContent,/R-113.*平台退款/);
  await click('edit','dialog');
  assert.equal($('[name=ref]').value,'R-113');
  assert.equal($('[name=qty0]').value,'3');
  await submit();
  await click('commit','dialog');
  assert.equal(sent('return').length,1);
  assert.deepEqual(sent('return')[0].quantities,[3,1]);
  assert.equal(sent('return')[0].refund,1050);
  assert.equal(sent('return')[0].number,receipt.number);
  assert.equal(sent('select').length,0);
});
test('overview does not substitute a different order on a missing or ambiguous match',async t=>{
  const {$,desk,sent}=fixture(t,{overview:true});
  await desk.openOrder('999');
  assert.equal(sent('detail').length,0);
  assert.equal(sent('return').length,0);
  assert.match($('dialog').textContent,/尚無可核對/);
});

const editable={...shopee,stage:'pending',paidCurrency:'TWD',paidAmountStatus:'pending_collection',payableAmount:960,
  items:[{id:'1',name:'測試琴弦',sku:'2300129',quantity:2},{id:'2',name:'測試背帶',sku:'2300130',quantity:1}]};
const source={basis:'a'.repeat(64),amount:960,discount:100,freight:60,
  items:[{id:'1',sku:'2300129',name:'測試琴弦',qty:2,unitPrice:400},{id:'2',sku:'2300130',name:'測試背帶',qty:1,unitPrice:200}]};
function change(f,selector,value){
  const el=f.$(selector);assert.ok(el,selector);
  el.value=value;el.dispatchEvent(new f.w.Event('input'));
}
async function applyPrice(f,value='350'){
  await f.click('edit');
  change(f,'[data-line="0"] [data-field=unitPrice]',value);
  await f.click('price');
  f.$('[name=agreed]').click();
  await f.click('apply');
}
test('Shopee prices load once per snapshot and ordinary selection stays unchanged',async t=>{
  let resolve;
  const f=fixture(t,{quote:()=>new Promise(r=>resolve=r),select:()=>({saved:true,amount:960,version:'v1'})});
  f.mount(editable);f.mount(structuredClone(editable));f.mount(web);resolve(source);
  await tick();
  assert.equal(f.$('.si-bill'),null);
  f.mount(structuredClone(editable));await tick();
  assert.deepEqual(f.sent('quote'),[identity(editable)]);
  assert.deepEqual(Array.from(f.w.document.querySelectorAll('.si-switch + .si-edits button'),b=>[b.textContent,b.disabled]),
    [['修改二聯發票',false],['修改三聯發票',false]]);
  await f.desk.prepare(editable);
  assert.deepEqual(f.sent('select'),[{...identity(editable),kind:'personal',buyer:'',title:''}]);
  for(const row of [{...editable,stage:'shipped'},{...editable,stale:true},{...editable,handled:true},{...editable,channel:'官網'}]){
    f.mount(row);assert.equal(f.$('.si-edits'),null);
  }
  assert.equal(f.sent('quote').length,1);
});
test('adjustment stays scoped to its order and survives refresh and invoice type changes',async t=>{
  const f=fixture(t,{quote:()=>structuredClone(source),select:()=>({saved:true,amount:960,invoiceTotal:310,version:'a'})});
  f.mount(editable);await tick();await f.click('company');
  f.input('buyer',company.buyer);f.input('title',company.title);
  assert.equal(f.$('[data-si=edit-company]').textContent,'修改三聯發票');
  await f.click('edit-company');
  change(f,'[data-line="0"] [data-field=name]','新琴弦');
  change(f,'[data-line="0"] [data-field=qty]','1');
  change(f,'[data-line="0"] [data-field=unitPrice]','350');
  await f.click('omit','[data-line="1"]');await f.click('short');
  f.mount(web);f.mount(structuredClone(editable));await f.click('personal');await f.click('company');
  assert.equal(f.$('[name=title]').value,company.title);
  assert.equal(f.$('[data-field=name]').value,'新琴弦');
  assert.equal(f.$('[data-field=unitPrice]').value,'350');
  assert.equal(f.$('[data-line="1"] [data-field=qty]').value,'0');
  assert.match(f.$('.si-balance').textContent,/原應收NT\$960.*商品合計NT\$350.*原運費＋NT\$60.*整單折扣−NT\$100.*差額−NT\$650.*最終開票NT\$310/);
  await f.click('apply');assert.match(f.$('.si-feedback').textContent,/買家/);
  await assert.rejects(f.desk.prepare(editable),/尚未套用/);
  f.$('[name=agreed]').click();await f.click('apply');f.mount(editable);
  await f.desk.prepare(editable);
  assert.equal(f.sent('quote').length,1);
  assert.deepEqual(f.sent('select'),[{...identity(editable),kind:'company',...company,adjustment:{
    basis:source.basis,items:[{id:'1',name:'新琴弦',qty:1,unitPrice:350},
      {id:'2',name:'測試背帶',qty:0,unitPrice:200}],total:310,reason:'缺貨',confirmed:true}}]);
  f.desk.submitted(editable);f.mount(editable);await tick();
  assert.equal(f.$('[data-si=restore]'),null);
});
test('both edit buttons switch type and preserve one draft while three-part invoices still require buyer and title',async t=>{
  const f=fixture(t,{quote:()=>source,select:()=>({saved:true,amount:960,invoiceTotal:860,version:'ok'})});
  f.mount(editable);await tick();
  await f.click('edit-company');
  assert.equal(f.$('[data-si=company]').getAttribute('aria-pressed'),'true');
  assert.equal(f.$('.si-bill b').textContent,'修改三聯發票');
  change(f,'[data-line="0"] [data-field=unitPrice]','350');
  await f.click('price');f.$('[name=agreed]').click();
  await f.click('edit');
  assert.equal(f.$('[data-si=personal]').getAttribute('aria-pressed'),'true');
  assert.equal(f.$('[name=buyer]'),null);
  assert.equal(f.$('.si-bill b').textContent,'修改二聯發票');
  assert.equal(f.$('[data-field=unitPrice]').value,'350');
  assert.equal(f.$('[name=adjustReason]').value,'議價');
  assert.equal(f.$('[name=agreed]').checked,true);
  await f.click('apply');await f.click('company');
  await assert.rejects(f.desk.prepare(editable),/統編/);
  f.input('buyer',company.buyer);
  await assert.rejects(f.desk.prepare(editable),/抬頭/);
  assert.equal(f.sent('select').length,0);
  f.input('title',company.title);
  await f.click('edit-company');
  assert.equal(f.$('[name=title]').value,company.title);
  assert.equal(f.$('[data-field=unitPrice]').value,'350');
  assert.equal(f.$('[name=agreed]').checked,false);
  f.$('[name=agreed]').click();await f.click('apply');
  await f.desk.prepare(editable);
  assert.equal(f.sent('select')[0].kind,'company');
  assert.equal(f.sent('select')[0].adjustment.total,860);
  assert.equal(f.sent('quote').length,1);
});
test('invalid drafts, stale consent, expired quotes and lost edits cannot fall back to original pricing',async t=>{
  let now=12345,quote=source;
  const f=fixture(t,{quote:()=>structuredClone(quote),select:()=>({saved:true,amount:960,version:'v1'})});
  f.w.Date.now=()=>now;
  f.mount(editable);await tick();await f.click('edit');
  for(const [key,value] of [['qty','3'],['qty',''],['qty','1.5'],['qty','-1'],['unitPrice','0'],['unitPrice','3.20'],['name','  '],['name','x'.repeat(101)]]){
    const field='[data-line="0"] [data-field='+key+']';
    change(f,field,value);
    assert.match(f.$('.si-final').textContent,/—/);
    change(f,field,source.items[0][key]);
  }
  await f.click('omit','[data-line="0"]');await f.click('omit','[data-line="1"]');
  assert.match(f.$('.si-feedback').textContent,/保留/);
  await f.click('omit','[data-line="0"]');
  f.$('[name=agreed]').click();
  await f.click('apply');assert.match(f.$('.si-feedback').textContent,/原因/);
  await f.click('short');assert.equal(f.$('[name=agreed]').checked,false);
  f.$('[name=agreed]').click();await f.click('apply');
  await assert.rejects(f.desk.prepare({...editable,payableAmount:961}),/已變更/);
  quote={...source,basis:'b'.repeat(64)};
  now+=300001;
  await assert.rejects(f.desk.prepare(editable),/最新原單/);
  assert.equal(f.sent('quote').length,2);
  f.mount(editable);assert.match(f.$('.si-bill').textContent,/草稿已暫停/);
  f.desk.reset();f.mount(editable);await tick();
  await assert.rejects(f.desk.prepare(editable),/未完成/);
  assert.deepEqual(f.sent('select'),[]);
  await f.click('restore');await f.desk.prepare(editable);
  assert.equal(f.sent('select')[0].adjustment,undefined);
});
test('paid check uses the original and adjusted amounts, rejects missing or wrong confirmation totals',async t=>{
  const row={...editable,paidAmountStatus:'confirmed',paidAmount:960};
  const token='review-11111111-2222-4333-8444-555555555555';
  let final;
  const f=fixture(t,{quote:()=>source,select:b=>b.version===token?
    {saved:true,amount:960,invoiceTotal:final,version:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'}:
    {review:true,saved:false,paid:true,amount:960,invoiceTotal:860,discount:100,version:token}});
  f.mount(row);await tick();await applyPrice(f);
  const prompts=[];f.w.confirm=text=>{prompts.push(text);return true};
  await assert.rejects(f.desk.prepare(row),/金額已變動/);
  final=960;await assert.rejects(f.desk.prepare(row),/金額已變動/);
  final=860;await f.desk.prepare(row);
  assert.deepEqual(prompts,[]);
  assert.deepEqual(f.sent('select')[0].adjustment,f.sent('select')[1].adjustment);
});
test('unmatched lines never receive an edit control and an explicit retry can recover',async t=>{
  let quote={...source,items:[source.items[0],source.items[0]]};
  const f=fixture(t,{quote:()=>quote});
  f.mount(editable);await tick();
  assert.equal(f.$('[data-si=edit]'),null);
  quote=source;await f.click('reload');
  assert.equal(f.$('[data-si=edit]').textContent,'修改二聯發票');
  assert.equal(f.sent('quote').length,2);
});

// Exercise the real v1 bridge request builder, with every fetch (including
// the PDF and local printer) handled by this in-memory fixture.
function localPrint(f,afterPrepare=()=>{}){
  const {w}=f,requests=[],jobs=[];
  w.document.body.insertAdjacentHTML('beforeend','<p id="printerHint"></p>');
  w.ShippingModel=require('../store-agent/shipping-ui/model.js');
  w.AbortSignal=AbortSignal;
  w.FileReader=class {
    readAsDataURL(){this.result='data:application/pdf;base64,JVBERi1URVNU';this.onload();}
  };
  w.fetch=async(url,opts)=>{
    const reply=data=>({ok:true,json:async()=>data});
    if(url==='blob:original')return {ok:true,blob:async()=>new Blob(['%PDF-TEST'])};
    if(url.endsWith('/health'))return reply({service:'youzi-shipping-print',
      packingLayouts:['packing-footer-v1'],packingSheets:['packing-sheet-v1']});
    const body=JSON.parse(opts.body);
    if(url.endsWith('/prepare')){
      requests.push(body);
      afterPrepare(requests.length);
      return reply({status:'prepared',jobId:'demo',preview:'data:image/png;base64,VEVTVA==',
        layoutVersion:'packing-footer-v1',pages:body.packingSheet?2:1,shippingPages:1,
        packingPages:1,packingSheetVersion:'packing-sheet-v1'});
    }
    assert.ok(url.endsWith('/print'));
    jobs.push(body);
    return reply({status:'submitted'});
  };
  w.eval(fs.readFileSync('shipping-local-print.js','utf8'));
  return {jobs,requests,print:(row,invoicePacking,packingSheet=true)=>
    w.YouziLocalPrint.printDocument(row,{print:'blob:original'},()=>{},{packingSheet,invoicePacking})};
}
test('the shop footer and photo sheet use the saved agreement, never the order amount or omitted lines',async t=>{
  const row=structuredClone(editable);
  row.items[0].variant='細弦';
  row.items[1].image='https://test.invalid/omitted.jpg';
  row.items.reverse();
  const original=structuredClone(row);
  const f=fixture(t,{quote:()=>source,select:()=>({saved:true,amount:960,invoiceTotal:310,version:'x'})});
  const local=localPrint(f);
  f.mount(row);await tick();await f.click('edit');
  change(f,'[data-line="0"] [data-field=name]','改訂琴弦');
  change(f,'[data-line="0"] [data-field=qty]','1');
  change(f,'[data-line="0"] [data-field=unitPrice]','350');
  await f.click('omit','[data-line="1"]');await f.click('short');
  f.$('[name=agreed]').click();await f.click('apply');
  const packing=await f.desk.prepare(row);
  const shipping={...row,tracking:'SHIP-41'};
  await local.print(shipping,packing);
  assert.deepEqual(local.jobs,[{jobId:'demo'}]);
  assert.equal(local.requests.length,2);
  for(const body of local.requests){
    assert.equal(body.tracking,'SHIP-41');
    assert.equal(body.pdfBase64,'JVBERi1URVNU');
    assert.equal(body.orderKey,row.key);
    assert.deepEqual(body.packingFooter,{version:'packing-footer-v1',orderNo:row.orderNo,
      paidAmountStatus:'confirmed',paidAmount:310,paidCurrency:'TWD',
      items:[{name:'改訂琴弦 / 細弦',sku:'230-0129',quantity:1}]});
    assert.deepEqual(body.packingSheet.items,[{name:'改訂琴弦',variant:'細弦',sku:'230-0129',quantity:1,imageBase64:''}]);
    assert.ok(!JSON.stringify(body).includes('缺貨'));
  }
  assert.deepEqual(row,original);
  f.desk.submitted(shipping);
  assert.throws(()=>packing(shipping),/尚未送印/);
  const done={...shipping,stage:'shipped',handled:true,printCount:1};
  const reprint=await f.desk.reprintPacking(done);
  assert.equal(f.sent('detail').length,0);
  await local.print(done,reprint,false);
  assert.deepEqual(local.requests.at(-1).packingFooter,local.requests[0].packingFooter);
  assert.equal(local.requests.at(-1).packingSheet,undefined);
  assert.equal(local.requests.at(-1).reprint,true);
  assert.equal(f.sent('select').length,1);
  await assert.rejects(f.desk.reprintPacking({...done,tracking:'WRONG'}),/尚未補印/);
  f.desk.reset();
  assert.throws(()=>reprint(done),/尚未補印/);
});
test('a changed order or expired approval stops the adjusted label before submission',async t=>{
  const f=fixture(t,{quote:()=>source,select:()=>({saved:true,amount:960,invoiceTotal:860,version:'x'})});
  let time=300;
  f.w.Date.now=()=>time;
  const local=localPrint(f,n=>{if(n===2)time+=900001;});
  f.mount(editable);await tick();await applyPrice(f);
  const packing=await f.desk.prepare(editable);
  for(const patch of [{key:'EasyStore:77'},{orderNo:'261200XY000070'},{stale:true},{paidCurrency:'USD'},
      {payableAmount:961},{items:editable.items.map(i=>({...i,sku:'OTHER'}))}]){
    assert.throws(()=>packing({...editable,...patch}),/尚未送印/);
  }
  await assert.rejects(local.print(editable,packing),/逾時/);
  assert.equal(local.requests.length,2);
  assert.deepEqual(local.jobs,[]);
});
test('a different station restores the agreed contents from detail only, after validating the original lines',async t=>{
  const {basis,...original}=source;
  const agreed={total:360,items:source.items.map(({sku,...i},n)=>({...i,qty:n?0:1}))};
  const done={...editable,stage:'shipped',handled:true,tracking:'TR',printCount:1};
  const f=fixture(t,{detail:()=>({state:'accepted',total:360,packingAdjustment:{original,agreed}})});
  const local=localPrint(f);
  const packing=await f.desk.reprintPacking(done);
  await local.print(done,packing);
  assert.deepEqual(local.requests[0].packingFooter.items,[{name:'測試琴弦',sku:'230-0129',quantity:1}]);
  assert.equal(local.requests[0].packingFooter.paidAmount,360);
  assert.equal(local.requests[0].packingSheet.items.length,1);
  assert.deepEqual(f.calls.map(c=>c.action),['detail']);
  for(const patch of [{payableAmount:359},{items:[editable.items[1]]},
      {items:editable.items.map(i=>({...i,sku:'OTHER'}))}]){
    await assert.rejects(f.desk.reprintPacking({...done,...patch}),/明細|金額/);
  }
  f.desk.reset();
  const bad=fixture(t,{detail:()=>({state:'accepted',total:999,packingAdjustment:{original,agreed}})});
  await assert.rejects(bad.desk.reprintPacking(done),/無法核對/);
  const pending=fixture(t,{detail:()=>({state:'pending',printed:true,total:360,packingAdjustment:{original,agreed}})});
  const issued=await pending.desk.reprintPacking(done);
  assert.equal(issued(done).total,360);
  const unverified=fixture(t,{detail:()=>({state:'pending',printed:false,total:360,packingAdjustment:{original,agreed}})});
  await assert.rejects(unverified.desk.reprintPacking(done),/無法核對/);
});
test('ordinary labels, legacy orders and inactive invoice service keep the standard printing route',async t=>{
  const done={...editable,handled:true,stage:'shipped'};
  let mode='waiting';
  const f=fixture(t,{mode:()=>mode,detail:()=>({state:'missing'}),select:()=>({saved:true,amount:960,version:'x'})});
  const local=localPrint(f);
  assert.equal(await f.desk.reprintPacking(done),undefined);
  mode='offline';
  await assert.rejects(f.desk.reprintPacking(done),/無法核對原發票品項/);
  mode='live';
  assert.equal(await f.desk.reprintPacking({...web,handled:true}),undefined);
  assert.equal(await f.desk.reprintPacking(editable),undefined);
  assert.deepEqual(f.calls,[]);
  assert.equal(await f.desk.reprintPacking(done),undefined);
  assert.equal(f.sent('detail').length,1);
  const packing=await f.desk.prepare(editable);
  assert.equal(packing,undefined);
  await local.print(editable,packing);
  assert.equal(local.requests[0].packingFooter.paidAmount,960);
  assert.equal(local.requests[0].packingSheet.items.length,2);
});

for(const overview of [false,true]){
  test((overview?'overview':'shipping desk')+' discounts NT$1,000 against NT$5,000 without returning a unit',async t=>{
    const r=overview?web:shopee;
    const detail=()=>({...receipt,total:5000,items:[{name:'木吉他',qty:1,value:5000}]});
    const {w,$,desk,mount,input,click,submit,sent}=fixture(t,{overview,detail});
    if(overview)await desk.openOrder('42');else {mount(r,true);await tick()}
    await click('return',overview?'dialog':'#detail');
    input('discount0',1000);
    assert.equal($('#si-refund').textContent,'NT$1,000');
    assert.equal($('#si-balance').textContent,'NT$4,000');
    assert.equal($('[name=reason]').value,'協議退差價');
    input('evidence','模擬合意');input('consent',true);
    assert.equal($('[name=qty0]').disabled,true);
    w.confirm=()=>assert.fail('native popup');
    await Promise.all([submit(),submit()]);
    assert.equal($('dialog').querySelectorAll('.si-review').length,1);
    assert.equal($('[name=printSlip]').checked,false);
    if(overview)input('printSlip',true);
    assert.match($('.si-review').textContent,/木吉他（退差價）.*1,000.*折讓後餘額NT\$4,000/);
    assert.equal(sent('return').length,0);
    await click('edit','dialog');
    assert.equal($('[name=discount0]').value,'1000');
    assert.equal($('[name=evidence]').value,'模擬合意');
    assert.equal($('[name=consent]').checked,true);
    await submit();
    assert.equal($('[name=printSlip]').checked,overview);
    await Promise.all([click('commit','dialog'),click('commit','dialog')]);
    assert.deepEqual(sent('return'),[{...identity(r),number:receipt.number,revision:1,
      ref:'R-'+receipt.number+'-1',quantities:[0],discounts:[1000],refund:1000,
      consent:true,evidence:'模擬合意',reason:'協議退差價',...(overview?{printSlip:true}:{})}]);
  });
}
test('multiple lines can mix a return and a discount, but not on the same line',async t=>{
  const {w,$,mount,input,click,submit,sent}=fixture(t);
  mount(web,true);await tick();await click('return');w.confirm=()=>true;
  for(const d of [1001,-1,1.5]){
    input('discount0',d);assert.equal($('#si-refund').textContent,'—');
  }
  input('qty0',1);input('discount0',45);input('evidence','模擬同意');input('consent',true);
  await submit();assert.equal(sent('return').length,0);
  input('discount0','');input('discount1',10);
  assert.equal($('#si-refund').textContent,'NT$343');
  assert.equal($('#si-balance').textContent,'NT$707');
  await click('all','dialog');
  assert.equal($('#si-refund').textContent,'NT$1,050');
  await click('clear','dialog');
  assert.equal($('#si-refund').textContent,'NT$0');
  input('qty0',1);input('discount1',10);
  assert.equal($('[name=consent]').checked,false);
  input('consent',true);await submit();
  assert.equal(sent('return').length,0);
  await click('commit','dialog');
  const [cmd]=sent('return');
  assert.deepEqual(cmd.quantities,[1,0]);assert.deepEqual(cmd.discounts,[0,10]);
  assert.equal(cmd.refund,343);
});
test('fully credited lines are excluded from the full-return shortcut',async t=>{
  const detail=()=>({...receipt,items:[{name:'已折完',qty:1,value:0},{name:'仍可退',qty:2,value:41}]});
  const {w,$,mount,input,click,submit,sent}=fixture(t,{detail});
  mount(web,true);await tick();await click('return');w.confirm=()=>true;
  assert.equal($('[name=qty0]'),null);
  await click('all','dialog');assert.equal($('#si-refund').textContent,'NT$41');
  input('evidence','模擬退貨');input('consent',true);await submit();
  await click('commit','dialog');
  assert.deepEqual(sent('return')[0].quantities,[0,2]);
});

test('order overview review can be closed or edited without sending; stale confirmations do not replay',async t=>{
  const f=fixture(t,{overview:true});
  await f.desk.openOrder('42');await f.click('return','dialog');
  f.input('qty0',1);f.input('evidence','old');f.input('consent',true);
  assert.ok(f.$('[name=discount0]').disabled);
  await f.submit();
  const stale=f.$('[data-si=commit]');
  await f.click('edit','dialog');
  f.input('qty0','');f.input('discount0',300);
  assert.equal(f.$('[name=consent]').checked,false);
  f.input('consent',true);await f.submit();
  stale.click();assert.equal(f.sent('return').length,0);
  f.input('discount0',301);await f.click('commit','dialog');
  assert.match(f.$('.si-review-buttons').textContent,/已變動/);
  assert.equal(f.sent('return').length,0);
  await f.click('close','dialog');
  assert.equal(f.sent('return').length,0);
});
test('uncertain review submission replaces the form with a read-only status action',async t=>{
  const f=fixture(t,{overview:true,return:()=>{throw Object.assign(Error('主機待核對'),{uncertain:true})}});
  await f.desk.openOrder('42');await f.click('return','dialog');
  f.input('discount0',200);f.input('evidence','合意');f.input('consent',true);
  await f.submit();
  const commit=f.$('[data-si=commit]');
  await f.click('commit','dialog');commit.click();
  assert.equal(f.sent('return').length,1);
  assert.equal(f.$('dialog form'),null);
  assert.equal(f.$('[data-si=commit]'),null);
  assert.match(f.$('dialog').textContent,/主機待核對/);
  await f.click('again','dialog');assert.equal(f.sent('return').length,1);
});
test('confirmed credit history still offers a separate print without resubmitting any invoice',async t=>{
  const f=fixture(t,{overview:true,detail:()=>({...receipt,credits:[{amount:255,number:'CR001',id:'manual-x'}]}),
    printAllowance:()=>({message:'模擬印出'})});
  f.w.confirm=()=>true;f.w.alert=()=>{};
  await f.desk.openOrder('42');
  assert.match(f.$('[data-slip]').parentElement.textContent,/255.*CR001/);
  f.$('[data-slip]').click();await tick();
  assert.deepEqual(f.sent('printAllowance'),[{scope:'manual',id:'manual-x',number:receipt.number,allowanceNumber:'CR001',copy:false}]);
  assert.equal(f.sent('return').length,0);
});

test('列印折讓單按原發票及折讓單號送出，補印再確認，包貨帳號不能操作',async t=>{
  const number='ZZ00000008',allowanceNumber='A0123456789ABCDE',id='manual-ref-%231042';
  const f=fixture(t,{overview:true,detail:()=>({...receipt,credits:[{id,number:allowanceNumber,amount:1000}]}),
    printAllowance:b=>b.copy?{message:'送出成功'}:{confirmCopy:true,message:'已送印，確認補印？'}});
  const prompts=[],alerts=[];
  f.w.confirm=s=>{prompts.push(s);return true};
  f.w.alert=s=>alerts.push(s);
  await f.desk.openOrder('42');
  assert.match(f.$('dialog [data-slip]').textContent,/列印折讓單/);
  f.$('dialog [data-slip]').click();await tick();
  assert.deepEqual(f.sent('printAllowance'),[false,true].map(copy=>({scope:'manual',id,number,allowanceNumber,copy})));
  assert.equal(prompts.length,2);
  assert.deepEqual(alerts,['送出成功']);
  assert.deepEqual(f.sent('return'),[]);
  const g=fixture(t,{packingOnly:true});
  await assert.rejects(g.desk.printAllowance('pos','sale',number,allowanceNumber));
  assert.deepEqual(g.calls,[]);
  const h=fixture(t,{printAllowance:()=>({message:'已送印'})});
  h.w.confirm=()=>false;
  await h.desk.printAllowance('pos','sale',number,allowanceNumber);
  assert.deepEqual(h.calls,[]);
  h.w.confirm=()=>true;h.w.alert=()=>{};
  await h.desk.printAllowance('pos','sale',number,allowanceNumber);
  assert.deepEqual(h.sent('printAllowance'),[{scope:'pos',id:'sale',number,allowanceNumber,copy:false}]);
});
