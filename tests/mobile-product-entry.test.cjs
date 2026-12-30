'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const script=fs.readFileSync(path.join(__dirname,'../mobile-product-entry.js'),'utf8');

function fixture(mode) {
  const nodes={},calls=[],items=[],messages=[];
  const el=id=>nodes[id]??={hidden:false,disabled:false,value:'',focus(){},
    classList:{add(){},remove(){}},addEventListener(){},click(){}};
  const window={APP_CONFIG:{FIREBASE_CONFIG:{projectId:'test'}}};
  let offered=false,interrupted=true;
  window.createInventoryPasskeyUI=()=>({
    busy(){}, isBusy:()=>false, offer:()=>{offered=true;return true;}
  });
  const fetch=async(url,request)=>{
    const body=JSON.parse(request.body);
    calls.push(body.action);
    if(body.action==='passkeyPin'){
      assert.equal(body.manualEnrollment,true);
      return {ok:true,json:async()=>({token:'session'})};
    }
    assert.equal(body.token,'session');
    if(interrupted){interrupted=false;throw Error('Fetch is aborted');}
    return {ok:true,json:async()=>({products:[{id:'P1'}]})};
  };
  vm.runInNewContext(script,{window,document:{getElementById:el},fetch,AbortController,setTimeout,clearTimeout});
  const entry=window.setupMobileProductEntry({mode,operator:'測試',message:m=>messages.push(m),
    setProducts:list=>items.push(...list)});
  return {entry,el,calls,items,messages,offered:()=>offered};
}
for (const mode of ['mobile-count','mobile-media']) {
  test(mode+' enables manual setup, coalesces reads and recovers without a new PIN',async()=>{
    const t=fixture(mode);
    t.el('pinInput').value='mock';
    await t.el('pinButton').onclick();
    assert.deepEqual(t.calls,['passkeyPin']);
    assert.ok(t.offered());
    assert.equal(t.el('pinInput').value,'');
    const read=t.entry.loadCountProducts();
    assert.equal(read,t.entry.loadCountProducts());
    await assert.rejects(read,/讀取中斷/);
    assert.equal(t.el('retryProducts').hidden,false);
    t.el('retryProducts').onclick();
    await t.entry.loadCountProducts();
    assert.equal(t.el('productLoading').hidden,true);
    assert.deepEqual(t.items,[{id:'P1'}]);
    await t.entry.loadCountProducts();
    assert.deepEqual(t.calls,['passkeyPin',mode,mode]);
    await t.entry.loadCountProducts(true);
    assert.deepEqual(t.calls,['passkeyPin',mode,mode,mode]);
  });
}
test('an interrupted save never offers a catalog retry or sends another write',async()=>{
  const t=fixture('mobile-count');
  t.el('pinInput').value='mock';
  await t.el('pinButton').onclick();
  await assert.rejects(t.entry.countCall('inventoryCountSaveHttp',{action:'save'}),/核對儲存結果/);
  assert.equal(t.el('retryProducts').onclick,undefined);
  assert.deepEqual(t.calls,['passkeyPin','save']);
});
