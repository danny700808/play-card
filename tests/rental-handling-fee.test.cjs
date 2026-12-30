'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
const source = name => fs.readFileSync(name, 'utf8');
const admin = source('rental-admin.html');
const sign = source('rental-sign.html');
const base = {contractId:'RC-test',status:'待客人補資料',rentalType:'digitalPiano',
  periods:1,shippingMethod:'到府安裝',rentFee:6000,depositFee:0,shippingFee:400,
  floorNote:'無電梯 3樓｜加收 200 元',floorExtraFee:200};
function fixture(t) {
  const {window:w} = new JSDOM(admin, {url:'https://example.test/rental-admin.html',runScripts:'outside-only'});
  t.after(()=>w.close());
  w.matchMedia=()=>({matches:false});
  w.eval(source('rental-common.js'));
  const script=[...w.document.scripts].find(s=>s.textContent.includes('function collect()')).textContent;
  w.eval(script+'\nwindow.edit = c => { selected=c; renderContract(c); }; window.read=collect;');
  w.eval('const R=window.YZRental,contractId="RC-test";\n'+sign.slice(sign.indexOf('    function moneyText('),sign.indexOf('    function currentPaymentInfoText('))+'\nwindow.notice=buildPaymentInfoText;');
  const field=id=>w.document.getElementById(id);
  const change=(id,v)=>{const el=field(id);el.value=v;assert.equal(el.value,String(v));el.oninput();};
  const preview=()=>field('contractPreview').textContent.replace(/\s+/g,' ');
  w.edit({...base});
  return {w,R:w.YZRental,field,change,preview};
}
test('三樓只收一次，四至五樓即時重算，切到自取或免收樓層時清除加價',t=>{
  const {w,R,field,change,preview}=fixture(t);
  assert.match(preview(),/運費：400 元。樓層搬運費：無電梯三樓加收 200 元。首次應付合計：6,600 元/);
  const third=w.read();
  assert.equal(third.shippingFee,'400');
  assert.equal(third.floorExtraFee,200);
  assert.equal(R.rentalFees(third).income,6600);
  assert.match(w.notice(third),/應付款總額：6,600 元/);
  assert.equal((w.notice(third).match(/6,600 元/g)||[]).length,3);
  w.edit(third);
  assert.equal(R.rentalFees(w.read()).total,6600);
  change('floorNote','無電梯 4～5樓｜加收 400 元');
  assert.match(preview(),/無電梯四至五樓加收 400 元。首次應付合計：6,800 元/);
  change('shippingMethod','自取自運');
  assert.equal(w.read().floorExtraFee,0);
  assert.equal(w.read().floorNote,'');
  change('shippingMethod','到府安裝');
  for(const value of ['無電梯 1～2樓｜不加收樓層搬運費','有電梯｜不加收樓層搬運費']){
    change('floorNote',value);
    assert.equal(R.rentalFees(w.read()).total,6400);
    assert.doesNotMatch(preview(),/加收 [24]00 元/);
  }
});
test('特殊搬運空白、負數及小數均不可收款；明填零有效，存檔後可重開',t=>{
  const {w,R,field,change,preview}=fixture(t);
  change('floorNote','其他特殊情況｜另行確認');
  assert.equal(field('specialHandlingField').hidden,false);
  for(const val of ['','-10','12.5']){
    change('specialHandlingFee',val);
    assert.equal(R.rentalFees(w.read()).total,null);
    assert.match(preview(),/特殊搬運費：另行確認/);
    assert.doesNotMatch(w.notice(w.read()),/請轉帳/);
    assert.equal(R.requireHandlingPrice(w.read()),false);
  }
  change('specialHandlingFee',0);
  assert.equal(R.rentalFees(w.read()).total,6400);
  w.edit(w.read());
  assert.equal(field('specialHandlingFee').value,'0');
  change('specialHandlingFee',750);
  change('depositFee',1000);
  const saved=w.read();
  assert.equal(saved.floorExtraFee,750);
  assert.equal(saved.specialHandlingFee,750);
  assert.equal(R.rentalFees(saved).income,7150);
  w.edit(saved);
  assert.equal(field('specialHandlingFee').value,'750');
  assert.match(preview(),/特殊搬運費：750 元。首次應付合計：8,150 元/);
  assert.match(w.notice(w.read()),/應付款總額：8,150 元/);
  change('floorNote',base.floorNote);
  assert.equal(field('specialHandlingField').hidden,true);
  assert.equal(w.read().specialHandlingFee,null);
  assert.equal(R.rentalFees(w.read()).extra,200);
});
test('舊簽約維持原金額，待簽件在線上簽名後、正式契約與續租保持首次費用',t=>{
  const {R,w}=fixture(t);
  const signed={...base,status:'租賃中',customerSignedAt:'2026-11-01'};
  assert.equal(R.rentalFees(signed).extra,0);
  w.edit(signed);
  assert.equal(R.rentalFees(w.read()).extra,0);
  const fresh={...signed,formalReceivedNoticeText:w.notice(base)};
  assert.equal(R.rentalFees(fresh).total,6600);
  const renewed={...signed,floorFeeIncluded:true,renewalEntries:[{rentFee:3200,periods:1}]};
  const html=R.renderContractHtml(renewed,{officialView:true});
  assert.equal((html.match(/無電梯三樓加收 200 元/g)||[]).length,1);
  assert.match(html,/首次應付合計：6,600 元/);
  assert.equal(R.rentalFees({...base,shippingMethodType:'其他'}).extra,0);
});
