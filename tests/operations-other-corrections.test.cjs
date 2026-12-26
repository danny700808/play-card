const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const {JSDOM}=require('jsdom');
const read=file=>fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');
const code=read('operations-other-invoices.js'),ctx=vm.createContext({window:{},HTMLElement:class{}});
vm.runInContext(read('operations-invoice-live.js'),ctx);
vm.runInContext(code.replace('global.YouziOtherInvoices={mount}', 'global.api={unpack,makeCredit}'),ctx);
const {unpack,makeCredit}=ctx.window.api;
const original='ZZ00000401',replacement='ZZ00000402',date='20261226';
const sale=()=>({
  source:'manual',sourceRef:'#1234',orderKey:'manual-ref-%231234',method:0,requestId:'qa',total:950,
  items:[{name:'琴弦',lineId:'1',qty:2,unitPrice:475,lineTotal:950}],invoicePending:false,
  posInvoice:{environment:'production',state:'accepted',action:'reissue',number:replacement,date,revision:3,
    buyer:'04595257',buyerName:'模擬企業社',printFormats:['thermal'],history:[
      {action:'issue',number:original,date,receipt:'demo1',code:'00000'},
      {action:'cancel',number:original,date,receipt:'demo2',code:'00000',
        change:{kind:'buyer',number:original,date,sourceRef:'#1234',revision:1,originalTotal:950,
                newBuyer:'04595257',newBuyerName:'模擬企業社'}},
      {action:'reissue',number:replacement,date,receipt:'demo3',code:'00000'}]}
});
const form={requestId:'qa',number:replacement,revision:3,kind:'return',inputs:[1],ref:'R1',
            reason:'退回商品',evidence:'同意書編號1',consent:true};

function unfinished(stage,state){
  const s=sale(),job=s.posInvoice;
  const revision=stage==='cancel'?2:3;
  job.history.length=revision-1;
  Object.assign(job,{number:original,buyer:'0000000000',buyerName:'',action:stage,revision,state});
  s.invoicePending=state==='pending';
  return s;
}

test('corrected invoice keeps both receipts and only the replacement supports subsequent credits',()=>{
  const s=sale();
  const d=unpack(s);
  assert.equal(d.confirmed,true);assert.equal(d.cancelled,original);assert.equal(d.blocked,false);
  assert.throws(()=>makeCredit(s,{...form,number:original},'op'));
  Object.assign(s,makeCredit(s,form,'op'));
  const job=s.posInvoice;
  assert.equal(job.revision,4);assert.equal(job.change.number,replacement);
  job.history.push({action:'allowance',number:'A001',date,receipt:'demo4',code:'00000',change:job.change});
  job.state='accepted';s.invoicePending=false;
  assert.equal(unpack(s).credits[0].refund,475);
  assert.throws(()=>makeCredit(s,{...form,revision:4},'op'));
  assert.equal(makeCredit(s,{...form,revision:4,ref:'R2'},'op').posInvoice.refund,475);
  job.history.at(-1).change.number=original;
  assert.throws(()=>unpack(s));
});

test('forged or incomplete cancellation/replacement chains cannot unlock returns',()=>{
  for(const alter of [
    j=>j.history[1].number=replacement,j=>j.history[1].code='10000',
    j=>j.history[1].change.originalTotal++,j=>j.history[1].change.newBuyer='12345675',
    j=>j.history[2].number=original,j=>j.history[2].receipt='',j=>j.history[2].action='issue'
  ]){
    const s=sale();alter(s.posInvoice);
    assert.throws(()=>makeCredit(s,form,'op'));
  }
});

async function desk(t,rows){
  const dom=new JSDOM('<main></main>',{url:'https://example.test/',runScripts:'outside-only'});
  const w=dom.window;t.after(()=>w.close());
  w.HTMLDialogElement.prototype.close=function(){this.open=false};
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
  const docs=rows.map(r=>({id:r.orderKey,exists:true,data:()=>r}));
  const group={orderBy:()=>({limit:()=>({get:async()=>({docs,size:docs.length})})}),
               doc:id=>({id,get:async()=>docs.find(d=>d.id===id)})};
  const main={onSnapshot:()=>()=>{},collection:()=>group};
  const db={collection:()=>({doc:()=>main})},proofs=[];
  w.eval(read('operations-invoice-live.js'));w.eval(code);
  w.YouziOtherInvoices.mount(w.document.querySelector('main'),{operator:'test',db,proof:(...args)=>proofs.push(args)});
  const root=w.document.querySelector('youzi-other-invoices').shadowRoot;
  const $=s=>root.querySelector(s);
  const act=async action=>{$('[data-act="'+action+'"]').click();await new Promise(resolve=>setImmediate(resolve))};
  await act('history');
  return {$,act,proofs};
}

test('cancel/reissue pending and failed states never offer print or credit even with stale printFormats',async t=>{
  for(const stage of ['cancel','reissue'])for(const state of ['pending','failed']){
    const s=unfinished(stage,state);
    assert.throws(()=>makeCredit(s,{...form,revision:s.posInvoice.revision,number:original},'op'));
    const {$,act}=await desk(t,[s]);
    await act('detail');
    assert.match($('#modal').textContent,stage==='cancel'?/尚未取得作廢成功回執/:/原二聯 ZZ00000401 已作廢/);
    assert.equal($('[data-act="proof"]'),null);assert.equal($('[data-act="return"]'),null);
  }
});

test('a malformed order does not obscure valid orders, old number leads to verified new proof',async t=>{
  const bad=sale();bad.orderKey='invalid';bad.posInvoice.history[1].receipt='';
  const {$,act,proofs}=await desk(t,[bad,sale()]);
  assert.match($('#history').textContent,/待人工核對/);
  assert.match($('#history').textContent,/已改開三聯/);
  const input=$('#search');input.value=original;
  input.dispatchEvent(new input.ownerDocument.defaultView.Event('input',{bubbles:true}));
  await act('detail');await act('proof');
  assert.equal(proofs.length,1);assert.equal(proofs[0][2].number,replacement);
  assert.equal(proofs[0][2].revision,3);assert.equal(proofs[0][2].requestId,'qa');
});

test('opening a stale proof cannot consume a newer invoice original',async()=>{
  const src=read('operations-phase1.js'),actual=sale();
  let closed=0,reads=0;
  const context=vm.createContext({global:{open:()=>({close(){closed++}})},state:{db:{
    runTransaction:fn=>fn({get:async()=>{reads++;return {data:()=>actual}}})}}});
  vm.runInContext(src.slice(src.indexOf('  async function openInvoiceProof('),src.indexOf('  async function refreshInvoiceDetail(')),context);
  for(const expected of [{number:original,revision:3,requestId:'qa'},{number:replacement,revision:2,requestId:'qa'},
                          {number:replacement,revision:3,requestId:'stale'}])
    await assert.rejects(context.openInvoiceProof('qa','thermal',{},expected),/已異動/);
  assert.equal(closed,3);assert.equal(reads,3);
});
