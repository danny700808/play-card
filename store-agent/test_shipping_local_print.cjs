const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const model=require('./shipping-ui/model.js');

function harness({rowChanges={},carrier='7-11店到店',shippingMethod,prepareStatus='prepared',prepareError='',printError='',documentOk=true,
  layouts=['packing-footer-v1'],replyLayout='packing-footer-v1',channel='MOMO',profiles=['momo-cvs-v1'],replyProfile='momo-cvs-v1',replyPages=1,replyBarcodes=1,printLink=true,
  packing=false,sheets=['packing-sheet-v1'],omitBundle=false,direct=false,replyPaper=[100,150]}={}){
  const elements=new Map(),calls=[],statuses=[];
  function el(){return {style:{},children:[],open:true,disabled:false,textContent:'',setAttribute(){},
    append(...nodes){this.children.push(...nodes);},prepend(node){this.children.unshift(node);elements.set(node.id,node);},
    remove(){elements.delete(this.id);}};}
  for(const id of ['documentControls','documentDialog','printerHint','documentPreviewImage','zoomDocumentPreview','documentPlaceholder','previewCaption'])elements.set(id,el());
  let printed=0;
  const window={confirm:()=>{throw Error('No extra confirmations');},ShippingModel:model};
  const context=vm.createContext({window,document:{getElementById:id=>elements.get(id),createElement:el},
    AbortSignal,FileReader:class{readAsDataURL(){this.result='data:application/pdf;base64,JVBERi0=';this.onload();}},
    fetch:async(url,options)=>{
      const body=options.body?JSON.parse(options.body):undefined;
      calls.push({url,body});
      if(url==='https://example.test/label.pdf')return {ok:documentOk,blob:async()=>new Blob(['%PDF-1.7\nlabel'])};
      if(url.endsWith('/health'))return {ok:true,json:async()=>({service:'youzi-shipping-print',printProfiles:profiles,packingLayouts:layouts,packingSheets:sheets})};
      if(url.endsWith('/prepare'))return {ok:!prepareError,json:async()=>prepareError?{error:prepareError}:{jobId:'job-1',status:body.reprint?'prepared':prepareStatus,alreadySubmitted:prepareStatus==='preview',layoutVersion:replyLayout,preview:'data:image/png;base64,cHJldmlldw==',pages:replyPages,barcodeCount:replyBarcodes,printProfile:replyProfile,paperMm:replyPaper,
        ...(body.packingSheet&&!omitBundle?{packingSheetVersion:'packing-sheet-v1',packingPages:Math.ceil(body.packingSheet.items.length/3),shippingPages:replyPages,pages:replyPages+Math.ceil(body.packingSheet.items.length/3)}:{})}};
      if(url.endsWith('/print'))return {ok:!printError,json:async()=>printError?{error:printError}:{status:'submitted'}};
      throw Error('Unexpected endpoint');
    }});
  vm.runInContext(fs.readFileSync(__dirname+'/../shipping-local-print.js','utf8'),context);
  if(direct)return {api:window.YouziLocalPrint,calls,elements};
  window.YouziLocalPrint.attach({channel,items:[{name:'測試商品',variant:'藍色',sku:'2044749-17',quantity:2}],paidAmount:'2070',paidAmountStatus:'confirmed',paidCurrency:'TWD',orderNo:'TEST-ORDER',key:'MOMO:TEST',tracking:'TRACK-TEST',carrier,shippingMethod,...rowChanges},
    printLink?{print:'https://example.test/label.pdf'}:{label:'https://example.test/label.pdf'},async()=>{printed++;},undefined,{packingSheet:packing,onStatus:(message,step)=>statuses.push({message,step})});
  const box=elements.get('localPrintControls');
  return {button:box.children[0],status:box.children[1],elements,calls,statuses,printed:()=>printed};
}

test('progress reports actual download, layout, submission and receipt boundaries in order',async()=>{
  const h=harness({packing:true});await h.button.onclick();
  const phases=h.statuses.filter(s=>s.step).map(s=>s.step);
  assert.deepEqual([...new Set(phases)],[3,4,5,6]);
  assert.match(h.statuses.find(s=>s.step===5).message,/送交印表機/);
  assert.match(h.statuses.find(s=>s.step===6).message,/更新處理紀錄/);
  assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,1);
});

test('failed local preparation never announces submission or receipt progress',async()=>{
  const h=harness({prepareError:'測試轉換失敗'});await h.button.onclick();
  assert.equal(h.statuses.some(s=>s.step>=5),false);assert.equal(h.printed(),0);
});

test('packing sheets use remaining quantities, formatted SKU, and one combined local print',async()=>{
  const items=Array.from({length:4},(_,i)=>({name:'商品'+i,variant:'規格'+i,sku:'2044749-'+i,quantity:8,remaining:i+1}));
  const h=harness({packing:true,rowChanges:{stage:'partial',items}});
  await h.button.onclick();assert.equal(h.printed(),1);
  assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,1);
  const sheet=h.calls.find(c=>c.url.endsWith('/prepare')).body.packingSheet;
  assert.equal(sheet.items.length,4);assert.equal(sheet.items[0].quantity,1);assert.equal(sheet.items[0].sku,'204-4749-0');
  assert.equal(sheet.recipient,'');assert.equal(sheet.orderNo,'TEST-ORDER');
});
test('old helper or missing combined pages never silently prints only the shipping label',async()=>{
  for(const changes of [{sheets:[]},{omitBundle:true}]){
    const h=harness({packing:true,...changes});await h.button.onclick();
    assert.equal(h.printed(),0);assert.equal(h.calls.some(c=>c.url.endsWith('/print')),false);
  }
});
test('missing product photo stops the whole bundle before any paper is submitted',async()=>{
  const h=harness({packing:true,rowChanges:{items:[{name:'商品',sku:'123',quantity:1,image:'https://example.test/unavailable.jpg'}]}});
  await h.button.onclick();assert.equal(h.printed(),0);assert.match(h.status.textContent,/照片尚未讀取完成/);
  assert.equal(h.calls.some(c=>c.url.endsWith('/print')),false);
});

test('MOMO CVS uses a single-label caption and reports prepare errors without printing',async()=>{
  const h=harness({prepareError:'尚不支援此 PDF 版型'});
  await new Promise(setImmediate);
  assert.equal(h.button.textContent,'列印貨運單');
  assert.match(h.elements.get('printerHint').textContent,/單張原單/);
  await h.button.onclick();
  assert.match(h.status.textContent,/TEST-ORDER · 副機準備標籤：尚不支援此 PDF 版型/);
  assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,0);
  assert.equal(h.printed(),0);
  assert.equal(h.button.disabled,false);
});

test('MOMO home-delivery keeps the existing two-label setting',async()=>{
  const h=harness({carrier:'第三方物流-新竹貨運'});
  await new Promise(setImmediate);
  assert.equal(h.button.textContent,'列印貨運單');
  assert.match(h.elements.get('printerHint').textContent,/左右雙聯/);
  await h.button.onclick();
  assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,1);
  assert.equal(h.printed(),1);
});

test('a submitted document is identified before clicking; one explicit reprint submits once',async()=>{
  const h=harness({prepareStatus:'submitted'});
  await new Promise(setImmediate);
  assert.equal(h.button.textContent,'再次列印貨運單');
  assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,0);
  await h.button.onclick();
  assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,1);
  assert.equal(h.printed(),1);
  assert.equal(h.calls.filter(c=>c.url.endsWith('/prepare')).at(-1).body.reprint,true);
});

test('print failure remains distinct from document preparation and never records success',async()=>{
  const h=harness({printError:'印表機佇列不可用'});
  await h.button.onclick();
  assert.match(h.status.textContent,/副機送交印表機：印表機佇列不可用/);
  assert.equal(h.printed(),0);
});

test('an expired document URL never reaches the packing-PC print service',async()=>{
  const h=harness({documentOk:false});
  await h.button.onclick();
  assert.match(h.status.textContent,/副機準備標籤：原單連結已失效/);
  assert.equal(h.calls.filter(c=>c.body).length,0);
  assert.equal(h.printed(),0);
});

for(const [carrier,shippingMethod] of [['全家店到店','family'],['7-11店到店','seven']])
test(carrier+' transmits the exact single-label profile on every preparation',async()=>{
  const h=harness({carrier,shippingMethod,prepareStatus:'submitted'});
  await new Promise(setImmediate);
  assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,0);
  await h.button.onclick();
  const requests=h.calls.filter(c=>c.url.endsWith('/prepare'));
  assert(requests.length>=2);
  for(const {body} of requests){
    assert.equal(body.printProfile,'momo-cvs-v1');assert.equal(body.shippingMethod,shippingMethod);
    assert.equal(body.orderKey,'MOMO:TEST');assert.equal(body.tracking,'TRACK-TEST');
  }
  assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,1);
});

for(const options of [{profiles:[]},{replyProfile:'old'},{replyPages:2},{printLink:false},
  {carrier:'全家店到店',shippingMethod:'seven'}])
test('unsafe or outdated CVS preparation cannot reach /print: '+JSON.stringify(options),async()=>{
  const h=harness(options);await h.button.onclick();
  assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,0);
  assert.equal(h.printed(),0);assert.match(h.status.textContent,/尚未送印|不一致/);
});

for(const channel of ['蝦皮','MOMO','酷澎','官網'])
test(channel+' uses the final label pixels for preview and sends all footer details without printing',async()=>{
 const h=harness({channel,prepareStatus:'preview'});await new Promise(setImmediate);
 const requests=h.calls.filter(c=>c.url.endsWith('/prepare'));
 assert.equal(requests.length,1);
 assert.equal(requests[0].body.packingFooter.items[0].name,'測試商品 / 藍色');
 assert.equal(requests[0].body.packingFooter.items[0].sku,'204-4749-17');
 assert.equal(requests[0].body.packingFooter.paidAmount,'2070');
 assert.equal(h.button.textContent,'再次列印貨運單');
 assert.equal(h.elements.get('documentPreviewImage').src,'data:image/png;base64,cHJldmlldw==');
 assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,0);
 await h.button.onclick();
 assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,1);
 assert.equal(h.calls.filter(c=>c.url.endsWith('/prepare')).at(-1).body.reprint,true);
});
for(const option of [{layouts:[]},{replyLayout:'old'}])
test('cannot silently print an old cached layout: '+JSON.stringify(option),async()=>{
 const h=harness(option);await h.button.onclick();
 assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,0);
});

test('MOMO items without SKU reach preparation and explicit print with full name and quantity',async()=>{
 const h=harness({rowChanges:{items:[{name:'木箱鼓',variant:'P02',sku:'134-0106',quantity:1},
  {name:'木箱鼓專用袋',variant:'P02專用袋',sku:null,quantity:1}]}});
 await new Promise(setImmediate);
 assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,0);
 assert.equal(h.calls.filter(c=>c.url.endsWith('/prepare')).length,1);
 await h.button.onclick();
 for(const {body} of h.calls.filter(c=>c.url.endsWith('/prepare'))){
  assert.equal(body.packingFooter.items.length,2);
  assert.deepEqual(body.packingFooter.items[1],{name:'木箱鼓專用袋 / P02專用袋',sku:'',quantity:1});
 }
 assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,1);
});

test('unpaid Shopee 425 reaches both preview and reprint footer with the existing helper contract',async()=>{
 const h=harness({channel:'蝦皮',prepareStatus:'preview',rowChanges:{
  paidAmount:null,paidAmountStatus:'pending_collection',payableAmount:'425'}});
 await new Promise(setImmediate);
 assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,0);
 assert.equal(h.calls.filter(c=>c.url.endsWith('/prepare')).length,1);
 await h.button.onclick();
 for(const {body} of h.calls.filter(c=>c.url.endsWith('/prepare'))){
  assert.equal(body.packingFooter.paidAmount,'425');
  assert.equal(body.packingFooter.paidAmountStatus,'confirmed');
  assert.equal(body.packingFooter.paidCurrency,'TWD');
 }
 assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,1);
});
for (const channel of ['官網','LINE']) test(channel+' postal labels require the explicit barcode-free profile', async()=>{
 const config={channel,carrier:'自訂物流',shippingMethod:'postal',profiles:['postal-address-v1'],replyProfile:'postal-address-v1',replyLayout:'postal-address-v1',replyBarcodes:0,rowChanges:{key:'EasyStore:123',tracking:'',documentType:'postal-address-v1'}};
 const h=harness(config);await new Promise(setImmediate);await h.button.onclick();
 assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,1);
 const body=h.calls.find(c=>c.url.endsWith('/prepare')).body;
 assert.equal(body.printProfile,'postal-address-v1');assert.equal(body.tracking,'');
 for(const changes of [{profiles:[]},{replyLayout:'packing-footer-v1'},{replyBarcodes:1}]){
  const bad=harness({...config,...changes});await new Promise(setImmediate);await bad.button.onclick();
  assert.equal(bad.calls.filter(c=>c.url.endsWith('/print')).length,0);
 }
});

const sellerProfile='shopee-address-v1';
const sellerConfig={direct:true,profiles:[sellerProfile],replyProfile:sellerProfile,replyLayout:sellerProfile,replyBarcodes:0};
const contact={recipient:'測試收件人',phone:'0900000000',address:'測試市範例區測試路零號'};
const sellerOrder={channel:'蝦皮',platform:'EasyStore',key:'EasyStore:123456',orderNo:'261201TEST1234',
  carrier:'大型超重物品運送',tracking:'',shippingMethod:'seller-home',documentType:sellerProfile,recipient:contact.recipient,
  items:[{name:'測試商品',sku:'1234567',quantity:1}]};

test('seller home uses only local structured data, keeping packing sheets, receipts and reprints',async()=>{
  for(const packingSheet of [false,true])for(const reprint of [false,true]){
    const h=harness(sellerConfig),statuses=[];
    assert.equal(await h.api.supportsSellerAddress(),true);
    let receipts=0;
    await h.api.printDocument({...sellerOrder,printCount:Number(reprint)},{sellerAddress:{...contact,extra:'omit'}},
      async()=>{assert.equal(h.calls.at(-1).url.endsWith('/print'),true);receipts++;},
      {packingSheet,onStatus:message=>statuses.push(message)});
    assert.equal(receipts,1);
    assert.deepEqual(h.calls.map(c=>c.url),['health','health','prepare','prepare','print'].map(p=>'http://127.0.0.1:18182/'+p));
    assert.equal(h.calls.at(-2).body.reprint,reprint);
    assert.deepEqual(h.calls.at(-1).body,{jobId:'job-1'});
    for(const {body} of h.calls.filter(c=>c.url.endsWith('/prepare'))){
      assert.equal('pdfBase64' in body,false);
      assert.equal(body.orderKey,sellerOrder.key);assert.equal(body.orderNo,sellerOrder.orderNo);
      assert.equal(body.tracking,'');assert.equal(body.channel,'蝦皮');assert.equal(body.shippingMethod,'seller-home');
      assert.equal(body.printProfile,sellerProfile);assert.deepEqual(body.sellerAddress,contact);
      assert.equal(body.packingFooter.orderNo,sellerOrder.orderNo);
      assert.equal(!!body.packingSheet,packingSheet);
      if(packingSheet)assert.equal(body.packingSheet.recipient,contact.recipient);
    }
    assert.match(h.elements.get('printerHint').textContent,/賣家宅配/);
    assert.doesNotMatch(statuses.join(' '),/條碼|PDF/);
  }
});

test('seller home accepts an omitted or empty phone without changing the recipient, address or packing sheet',async()=>{
  const {recipient,address}=contact;
  for(const sellerAddress of [{recipient,address},{recipient,address,phone:''}]){
    const h=harness(sellerConfig);
    let receipts=0;
    await h.api.printDocument(sellerOrder,{sellerAddress},async()=>{receipts++;},{packingSheet:true});
    assert.equal(receipts,1);
    assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,1);
    for(const {body} of h.calls.filter(c=>c.url.endsWith('/prepare'))){
      assert.deepEqual(body.sellerAddress,{recipient,address,phone:''});
      assert.equal(body.packingSheet.recipient,recipient);
      assert.equal('pdfBase64' in body,false);
    }
  }
});

test('seller home rejects an ambiguous order, masked contact or conflicting document without fetching an original',async()=>{
  for(const [changes,links={sellerAddress:contact}] of [
    [{channel:'官網'}],[{platform:'MOMO'}],[{key:'EasyStore:ABC'}],[{orderNo:'ABC'}],[{stage:'cancelled'}],
    [{tracking:'ABC'}],[{shippingMethod:'family'}],[{documentType:'postal-address-v1'}],
    [{},{}],[{},{sellerAddress:{...contact,phone:'09**'}}],[{},{sellerAddress:{...contact,address:' '}}],
    [{},{sellerAddress:contact,label:'https://example.test/label.pdf'}],
  ]){
    const h=harness(sellerConfig);
    await assert.rejects(h.api.printDocument({...sellerOrder,...changes},links,()=>assert.fail()),/賣家宅配/);
    assert.equal(h.calls.length,0);
  }
});

test('seller home stops on an unsupported helper, wrong pages, profile, size, existing order checks or failed submission',async()=>{
  for(const config of [{profiles:[]},{profiles:sellerProfile},{replyProfile:'postal-address-v1'},{replyLayout:'packing-footer-v1'},
    {replyPaper:[150,100]},{replyPages:2},{replyBarcodes:1},{omitBundle:true},{prepareError:'資料不符'},{printError:'送印未確認'},
    {rowChanges:{stale:true}},{rowChanges:{handlingChanged:true}},{rowChanges:{items:[]}}]){
    const h=harness({...sellerConfig,...config});
    assert.equal(await h.api.supportsSellerAddress(),!config.profiles);
    let receipts=0;
    await assert.rejects(h.api.printDocument({...sellerOrder,...config.rowChanges},{sellerAddress:contact},
      async()=>{receipts++;},{packingSheet:true}),/訂單/);
    assert.equal(receipts,0);
    assert.equal(h.calls.filter(c=>c.url.endsWith('/print')).length,config.printError?1:0);
    if(config.profiles)assert.equal(h.calls.some(c=>c.url.endsWith('/prepare')),false);
  }
});


