'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('../operations-shopee-compare.js'),'utf8');
const ctx={window:{}};
// The production API exposes only compare and generate.
vm.runInNewContext(source.replace('Object.freeze({compare,generate})','Object.freeze({compare,generate,matchRows,checkedSelection})'),ctx);
const {matchRows,checkedSelection}=ctx.window.YouziShopeeCompare;
const entry=(fields={})=>({sku:'S-1',name:'Demo',shopeeId:'501',modelId:'601',price:320,stock:5,...fields});
const product=(fields={})=>entry({price:300,stock:0,...fields});
test('only exact SKU plus every available platform ID can match',()=>{
  for(const input of [{sku:'s-1'},{modelId:'602'},{shopeeId:'502'},{modelId:' 0 '},{shopeeId:Number.MAX_SAFE_INTEGER+1}]){
    assert.equal(matchRows([entry()],[product(input)]).matched,0);
  }
  const r=matchRows([entry()],[product({shopeeId:'',modelId:''})]);
  assert.equal(r.matched,1);
  assert.equal(r.rows[0].newStock,0);
  assert.equal(r.rows[0].priceChanged,true);
  assert.equal(r.rows[0].stockChanged,true);
});
test('duplicate SKUs, conflicting IDs, uncertain parent variants and packs are skipped',()=>{
  for(const [input,master] of [
    [[entry(),entry({modelId:'602'})],[product()]],
    [[entry(),entry({sku:'other'})],[product()]],
    [[entry()],[product(),product({modelId:'602'})]],
    [[entry()],[product(),product({sku:'other'})]],
    [[entry({parentOnly:true,option:'L'})],[product()]],
    [[entry({parentOnly:true}),entry({sku:'other',modelId:'602'})],[product()]],
    [[entry({sku:'S-2P'})],[product({sku:'S-2P'})]],
    [[entry()],[product({packSize:2})]]
  ]){
    const report=matchRows(input,master);
    assert.equal(report.matched,0);
    assert.equal(report.skipped,input.length);
  }
});
test('blank or unsafe targets never turn into price or stock changes',()=>{
  for(const v of [null,undefined,'','-1','5.9',false,true,Infinity,Number.MAX_SAFE_INTEGER+1]){
    const o=matchRows([entry()],[product({price:v,stock:v})]).rows[0];
    assert.equal(o.newPrice,null);assert.equal(o.newStock,null);
    assert.equal(o.priceChanged,false);assert.equal(o.stockChanged,false);
  }
  for(const price of [0,500000]){
    assert.equal(matchRows([entry()],[product({price})]).rows[0].newPrice,null);
  }
});
test('checked-only export rejects stale, duplicate, unknown or unchecked targets',()=>{
  const rows=matchRows([entry()],[product({price:null})]).rows;
  const pick={sku:'S-1',stock:true};
  for(const entries of [[],[{sku:'S-1',stock:false}],[{sku:'S-1',price:true}],[{sku:'S-1',stock:'true'}],[pick,pick],[{sku:'unknown',price:true}]]){
    assert.throws(()=>checkedSelection(rows,entries));
  }
  assert.equal(checkedSelection(rows,[pick]).get('S-1').I,0);
  assert.equal(checkedSelection(rows,[pick]).get('S-1').G,null);
});

// Optional local integration test. Run with xlsx@0.18.5 and @xmldom/xmldom on NODE_PATH.
// Only the synthetic file below is used. Never load seller exports into repository fixtures.
let libraries;
try{
  const {DOMParser,XMLSerializer}=require('@xmldom/xmldom');
  const browser={};
  vm.runInNewContext(fs.readFileSync(require.resolve('xlsx/dist/xlsx.full.min.js'),'utf8'),browser);
  libraries={DOMParser,XMLSerializer,window:{XLSX:browser.XLSX},TextDecoder,TextEncoder,Uint8Array,DataView};
}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
function workbook(XLSX,extra=''){
  const headers=['et_title_product_id','et_title_product_name','et_title_variation_id','et_title_variation_name','et_title_parent_sku','et_title_variation_sku','et_title_variation_price','ps_gtin_code','et_title_variation_stock','ps_minimum_purchase_quantity','et_title_reason'];
  const rows=[headers,['sales_info','test-template','0','9001','{}'],['商品ID','名稱','規格','','','','價格','','庫存'],['','','','','','','必填'],[''],['','','','','','','規則'],
    ['501','Demo','601','A','WRONG','S-1','320','0123','5','1'],
    ['502','NEVER_EXPORT','602','A','','private','500','','3'],
    ['503','Single','603','','S-3','','220','','6']];
  const strings=[];
  const cells=rows.map((r,i)=>'<row r="'+(i+1)+'" '+(i<2?'hidden="true"':'')+'>'+r.map((v,j)=>{
    const id=strings.push(v)-1;
    return '<c r="'+String.fromCharCode(j+65)+(i+1)+'" t="s"><v>'+id+'</v></c>';
  }).join('')+'</row>').join('');
  const archive=XLSX.CFB.utils.cfb_new();
  const add=(key,part)=>XLSX.CFB.utils.cfb_add(archive,key,new TextEncoder().encode(part));
  add('xl/workbook.xml','<workbook><sheets><sheet name="Sheet1"/></sheets></workbook>');
  add('xl/worksheets/sheet1.xml','<worksheet><dimension ref="A1"/><sheetViews><sheetView><pane activePane="bottom_left"/></sheetView></sheetViews><sheetData>'+cells+'</sheetData>'+extra+'<sheetProtection sheet="true"/></worksheet>');
  add('xl/sharedStrings.xml','<sst>'+strings.map(s=>'<si><t>'+s+'</t></si>').join('')+'</sst>');
  return new Uint8Array(XLSX.CFB.write(archive,{fileType:'zip',type:'array',compression:true}));
}
test('browser CFB round trip keeps headers and IDs, drops unselected rows and strings, never changes unselected fields',{skip:!libraries},async()=>{
  vm.runInNewContext(source,libraries);
  const {XLSX,YouziShopeeCompare:api}=libraries.window;
  const catalog=[product(),product({sku:'S-3',shopeeId:'503',modelId:'603',price:null,stock:2})];
  const original=workbook(XLSX);
  const result=await api.compare(original.buffer,catalog);
  assert.equal(result.matched,2);assert.equal(result.skipped,1);
  result.rows[0].newPrice=1;
  const out=await api.generate(result,[{sku:'S-3',stock:true},{sku:'S-1',price:true}]);
  const cfb=XLSX.CFB.read(out,{type:'array'});
  const xml=path=>new TextDecoder().decode(XLSX.CFB.find(cfb,'/xl/'+path+'.xml').content);
  assert.match(xml('worksheets/sheet1'),/A1:K8/);
  assert.match(xml('worksheets/sheet1'),/sheetProtection/);
  assert.match(xml('worksheets/sheet1'),/activePane="bottomLeft"/);
  assert.match(xml('sharedStrings'),/test-template/);
  assert.match(xml('sharedStrings'),/0123/);
  assert.doesNotMatch(xml('sharedStrings'),/NEVER_EXPORT|private/);
  const reread=await api.compare(out,catalog);
  assert.equal(reread.total,2);
  assert.equal(reread.rows[0].price,300);
  assert.equal(reread.rows[0].stock,5);
  assert.equal(reread.rows[1].price,220);
  assert.equal(reread.rows[1].stock,2);
  const second=await api.generate(result,[{sku:'S-1',stock:true}]);
  const check=await api.compare(second,catalog);
  assert.equal(check.total,1);assert.equal(check.rows[0].price,320);assert.equal(check.rows[0].stock,0);
  assert.throws(()=>api.generate({...result},[{sku:'S-1',price:true}]));
  assert.throws(()=>api.compare(workbook(XLSX,'<f>1+2</f>'),catalog));
  assert.throws(()=>api.compare(new Uint8Array(8),catalog));
});
