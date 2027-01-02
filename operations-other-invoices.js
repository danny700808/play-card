/* Other invoices use the POS transport and receipts, never the sales/stock/payment collections. */
(function (global) {
'use strict';
const pos=global.YouziPosInvoice;
const methods=['紙本發票','載具條碼','自然人憑證','捐贈'];
const deliveryHelp=[
  '',
  '掃描或輸入載具條碼。',
  '掃描條碼即可，不用插卡。',
  ''
];
const row=()=>({name:'',qty:'1',price:''});
const blank=()=>({company:false,vat:'',title:'',method:0,code:'',ref:'',items:[row()]});
const trim=s=>String(s??'').trim();
const sum=xs=>xs.reduce((a,x)=>a+x,0);
const net=n=>Math.round(n*100/105);
const numeric=x=>/^\d+$/.test(String(x))&&Number.isSafeInteger(+x)&&+x>0;
const amount=r=>numeric(r.qty)&&numeric(r.price)&&Number.isSafeInteger(r.qty*r.price)?r.qty*r.price:0;
const total=d=>sum(d.items.map(amount));
const used=d=>sum((d.credits||[]).map(c=>c.refund));
const norm=s=>trim(s).normalize('NFKC').toUpperCase();
function validText(s,n){return trim(s)&&trim(s).length<=n&&!/[\u0000-\u001f\ufffe\uffff]/.test(s)}
function validate(d){
  if(d.company){
    if(!/^[0-9]{8}$/.test(d.vat)||d.vat==='00000000')return ['vat','請輸入 8 碼公司統編。'];
    if(!validText(d.title,60)||/^(?:\d{8}|消費者|測試消費者|測試買方|測試買受人)$/.test(trim(d.title)))return ['title','請填寫完整的公司稅籍登記名稱。'];
  }else if(d.method){
    const rules=[null,/^\/[A-Z0-9.+-]{7}$/, /^[A-Z]{2}[0-9]{14}$/, /^\d{3,8}$/];
    if(!rules[d.method]?.test(trim(d.code).toUpperCase()))return ['code','請核對'+(d.method===3?'捐贈碼':methods[d.method])+'格式。'];
  }
  if(d.ref&&trim(d.ref)&&!validText(norm(d.ref),48))return ['ref','請核對來源單號。'];
  if(!d.items.length||d.items.length>999)return ['','請填寫 1 到 999 項明細。'];
  for(const [i,r] of d.items.entries()){
    if(!validText(r.name,100))return ['name'+i,'請填寫第 '+(i+1)+' 項名稱（最多 100 字）。'];
    if(!numeric(r.qty))return ['qty'+i,'數量請填正整數。'];
    if(!numeric(r.price)||!amount(r))return ['price'+i,'含稅單價請填正整數，並核對金額。'];
  }
  if(!Number.isSafeInteger(total(d))||total(d)>999999999)return ['','請核對發票總額。'];
  return null;
}
function ready(config){return pos.ready(config)&&config.manualProtocol===1&&config.manualInvoicesEnabled===true&&Number(config.manualAvailableUntil)>Date.now()}
function reference(db){return pos.readyDocument(db).collection('manualInvoices')}
function jobId(d,key){return trim(d.ref)?'manual-ref-'+encodeURIComponent(norm(d.ref)):'manual-id-'+key}
function makeIssue(d,operator,key){
  const err=validate(d);if(err)throw Error(err[1]);
  const code=trim(d.code).toUpperCase(),method=d.company?0:d.method;
  const inv=pos.initial(d.company?d.vat:'',d.company?d.title:'',total(d),
    method===1||method===2?code:'',method===3?code:'');
  const items=d.items.map((r,i)=>({lineId:String(i+1),name:trim(r.name),qty:+r.qty,unitPrice:+r.price,lineTotal:amount(r)}));
  return {...inv,items,total:total(d),source:'manual',sourceRef:norm(d.ref),method,operator,requestId:key,orderKey:jobId(d,key)};
}
function unpack(s){
  const inv=s?.posInvoice;
  if(s?.source!=='manual'||!inv||inv.environment!=='production'||!Array.isArray(inv.history))throw Error('無法核對原單的發票資料。');
  const d={id:s.orderKey,requestId:s.requestId,shipping:s.shippingOrigin||null,ref:s.sourceRef,method:s.method,company:inv.buyer!=='0000000000',
    vat:inv.buyer,title:inv.buyerName,code:inv.carrier||inv.donation||'',time:s.createdAt?.toDate?.()||null,inv,
    items:s.items.map(i=>({...i,price:i.unitPrice})),credits:[]};
  if(total(d)!==s.total||d.items.some((r,i)=>r.lineId!==String(i+1)||!amount(r)||amount(r)!==r.lineTotal))throw Error('原單金額或明細有異動，請核對原始發票。');
  const history=inv.history,[first,cancel,replacement]=history;
  if(history.some(h=>h?.code!=='00000'||!h.receipt||!h.number||!h.date))throw Error('缺少成功回執，請交由管理者核對。');
  if(first&&first.action!=='issue')throw Error('找不到原開立回執。');
  const current=h=>h&&h.number===inv.number&&h.date===inv.date;
  if(cancel?.action==='cancel'){
    const c=cancel.change;
    if(cancel.number!==first.number||c?.kind!=='buyer'||c.number!==first.number||c.date!==first.date||
       c.revision!==1||c.originalTotal!==s.total||c.sourceRef!==d.ref||d.method!==0||
       !/^[0-9]{8}$/.test(c.newBuyer)||c.newBuyer==='00000000'||!validText(c.newBuyerName,60))
      throw Error('作廢回執與原發票不符，請核對原單。');
    d.cancelled=first.number;
    if(replacement){
      if(replacement.action!=='reissue'||replacement.number===first.number||!current(replacement)||
         c.newBuyer!==inv.buyer||c.newBuyerName!==inv.buyerName)
        throw Error('重開回執、統編或抬頭不符，請核對新發票。');
      d.confirmed=true;
    }else if(inv.action!=='reissue'||!current(first)||inv.state==='accepted'){
      throw Error('原二聯已作廢，尚無可用的新發票。');
    }
  }else if(first){
    if(!current(first))throw Error('原發票號碼或日期與開立回執不符。');
    d.confirmed=true;
  }
  const offset=d.cancelled?3:1;
  if(inv.action==='voidOnly'){
    const last=history[offset];
    if(!d.confirmed||inv.revision!==offset+1||inv.voidProtocol!==1||inv.cancelSale!==false||
       s.invoicePending!==false||history.length!==offset+(inv.state==='voided'?1:0)||
       inv.state==='voided'&&(s.posVoidPending!==false||last?.action!=='voidOnly'||last.number!==inv.number))
      throw Error('作廢紀錄與原發票不符。');
    d.voided=inv.state==='voided';
    d.pending=inv.state==='pending'&&s.posVoidPending===true;
    d.blocked=!d.pending&&!d.voided;
    return d;
  }
  const refs=new Set();
  for(let i=offset;i<history.length;i++){
    const h=history[i];
    const c=h.change;
    if(!d.confirmed||h.action!=='allowance'||!current(c)||c.revision!==i||!Array.isArray(c.lines)||
       !validText(c.ref,80)||refs.has(norm(c.ref)))throw Error('折讓與原單不符。');
    refs.add(norm(c.ref));
    const inputs={};
    for(const l of c.lines)inputs[+l.lineId-1]=c.kind==='mixed'?
      {qty:l.returnedQty,price:l.returnedQty?0:l.lineAmount}:c.kind==='return'?l.qty:l.lineAmount;
    const expected=quote(d,c.kind,inputs);
    if(!expected.refund||expected.kind!==c.kind||expected.refund!==c.refund||expected.lines.length!==c.lines.length||
       expected.lines.some((l,i)=>Object.keys(l).some(k=>l[k]!==c.lines[i][k])))throw Error('折讓明細金額不符。');
    d.credits.push({...c,allowanceNumber:h.number});
  }
  d.pending=!!s.posVoidPending||!!s.invoicePending||inv.state==='pending';
  d.blocked=!d.pending&&(inv.state!=='accepted'||!d.confirmed||inv.revision!==history.length||
    inv.action!==history.at(-1)?.action||s.invoicePending!==false);
  return d;
}
function balance(d,i){
  const entries=d.credits.map(c=>c.lines.find(l=>l.lineId===d.items[i].lineId)).filter(Boolean);
  return {qty:Number(d.items[i].qty)-sum(entries.map(l=>l.returnedQty)),value:amount(d.items[i])-sum(entries.map(l=>l.lineAmount))};
}
function quote(d,kind,inputs){
  if(d.voided||d.inv.action==='voidOnly')throw Error('作廢中的發票或已作廢的發票無法折讓。');
  if(!d.confirmed||d.pending||d.blocked)throw Error('原單尚未取得成功回執，請先更新回執。');
  if(!['return','price','mixed'].includes(kind))throw Error('請核對處理方式。');
  const lines=[],modes=new Set();
  const filled=n=>n!=null&&n!==''&&n!==0&&n!=='0';
  d.items.forEach((r,i)=>{
    const {qty,value}=balance(d,i);
    const entry=inputs[i];
    const count=kind==='mixed'?entry?.qty:kind==='return'?entry:null;
    const price=kind==='mixed'?entry?.price:kind==='price'?entry:null;
    if(filled(count)&&filled(price))throw Error('第 '+(i+1)+' 項請擇一填寫退貨數量或折讓金額。');
    const returning=filled(count),n=returning?count:price;
    if(!filled(n))return;
    if(!numeric(n)||+n>(returning?qty:value)||value<=0)throw Error('第 '+(i+1)+' 項超過可退範圍，請輸入剩餘範圍內的整數。');
    const lineAmount=returning?Number((2n*BigInt(value)*BigInt(n)+BigInt(qty))/(2n*BigInt(qty))):+n;
    if(!lineAmount)throw Error('單項折讓須大於 0 元，請核對剩餘數量。');
    // Price adjustments apply to all remaining units, without returning units.
    modes.add(returning?'return':'price');
    lines.push({lineId:r.lineId,name:r.name,qty:returning?+n:qty,returnedQty:returning?+n:0,lineAmount});
  });
  const refund=sum(lines.map(l=>l.lineAmount));
  if(refund>total(d)-used(d))throw Error('可折讓餘額不足。');
  return {kind:modes.size===1?[...modes][0]:kind,lines,refund};
}
function makeCredit(s,form,operator){
  const d=unpack(s),inv=d.inv;
  if(inv.number!==form.number||inv.revision!==form.revision||s.requestId!==form.requestId)throw Error('原單已異動，請重新選取退貨品項。');
  const q=quote(d,form.kind,form.inputs),ref=norm(form.ref);
  if(!q.refund)throw Error('請填寫要退的數量或金額。');
  if(!validText(ref,80)||d.credits.some(c=>norm(c.ref)===ref))throw Error('退貨或退款單號未填寫或已辦理。');
  if(!form.consent||!validText(form.reason,80)||!validText(form.evidence,80))throw Error('請填寫原因、合意佐證位置，並確認雙方同意。');
  const update=pos.allowance(s,q.lines,q.refund,ref);
  update.posInvoice.change={...q,number:inv.number,date:inv.date,ref,reason:trim(form.reason),evidence:trim(form.evidence),printSlip:form.printSlip===true,
    operator,revision:inv.revision,at:new Date().toISOString()};
  return update;
}
const reasons=['誤開發票','統編或抬頭錯誤','品項或金額錯誤','重複開立','未成交誤開'];
function activeInvoice(d){
  return d.confirmed&&!d.pending&&!d.blocked&&!d.voided&&d.inv.action!=='voidOnly';
}
function currentPeriod(day){
  const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10).replace(/-/g,'');
  const period=s=>s.slice(0,4)+Math.ceil(Number(s.slice(4,6))/2);
  return /^\d{8}$/.test(day)&&day<=today&&period(day)===period(today);
}
function canVoid(d){
  return activeInvoice(d)&&!used(d)&&['issue','reissue'].includes(d.inv.action)&&
    !d.inv.donation&&d.method!==3&&!d.inv.reported&&currentPeriod(d.inv.date);
}
function voidReady(config){
  return ready(config)&&config.manualVoidProtocol===1&&Number.isSafeInteger(config.manualVoidUntil)&&config.manualVoidUntil>Date.now();
}
function makeVoid(s,seen,form,operator){
  const d=unpack(s),j=d.inv;
  const fields=r=>[r.id,r.requestId,r.ref,r.shipping,r.method,r.code,r.vat,r.title,r.inv.number,r.inv.date,r.inv.revision,
    r.items.map(x=>[x.lineId,x.name,x.qty,x.unitPrice,x.lineTotal])];
  if(!canVoid(d)||!canVoid(seen)||s.reported||s.returnedAmount||s.returnRevision||s.status==='voided'||
    JSON.stringify(fields(d))!==JSON.stringify(fields(seen))||['change','refund','returnId','allowanceNumber','newBuyer','newBuyerName'].some(k=>k in j))
    throw Error('原發票已變更或無法作廢，請重新查看。');
  if(!reasons.includes(form.reason)||form.confirm!==true||!validText(operator,180))throw Error('請確認作廢原因及買方同意。');
  if(!j.carrier&&form.paperCollected!==true)throw Error('請先確認已收回紙本發票。');
  return {invoicePending:false,posVoidPending:true,posInvoice:{...j,action:'voidOnly',state:'pending',
    revision:j.revision+1,voidProtocol:1,voidConfirmed:true,voidBy:operator,voidRequestedAt:new Date().toISOString(),
    reason:form.reason,paperCollected:!j.carrier&&form.paperCollected===true,stockChoices:[],cancelSale:false}};
}
async function submitVoid(ctx,d,form){
  const doc=reference(ctx.db).doc(d.id);
  await send(ctx,doc,(prev,status)=>{
    if(!voidReady(status))throw Error('作廢服務尚未連線，未送出。');
    if(!prev)throw Error('找不到原發票。');
    return makeVoid(prev,d,form,ctx.operator);
  });
}
async function send(ctx,doc,build){
  const {db,stamp}=ctx;
  return db.runTransaction(async tx=>{
    const status=await tx.get(pos.readyDocument(db));
    if(!status.exists||!ready(status.data()))throw Error('正式開票服務未就緒，未送出。');
    const prev=await tx.get(doc);
    const update=build(prev.exists?prev.data():null,status.data());
    if(!update)return;
    if(prev.exists)tx.update(doc,{...update,updatedAt:stamp()});
    else tx.set(doc,{...update,createdAt:stamp(),updatedAt:stamp()});
  });
}
async function submitIssue(ctx,d,key){
  const data=makeIssue(d,ctx.operator,key),doc=reference(ctx.db).doc(data.orderKey);
  await send(ctx,doc,prev=>{
    if(prev?.requestId===key){
      if(JSON.stringify(prev.items.map(i=>[i.name,i.qty,i.unitPrice]))!==JSON.stringify(data.items.map(i=>[i.name,i.qty,i.unitPrice]))||
        ['buyer','carrier','donation'].some(k=>prev.posInvoice[k]!==data.posInvoice[k])||
        (d.company&&data.posInvoice.buyerName!==prev.posInvoice.buyerName))throw Error('上次送出已建立紀錄，請先核對開立紀錄。');
      return null;
    }
    if(prev)throw Error('來源單號已使用，請查閱開立紀錄，不要重複開票。');
    return data;
  });
  return doc;
}
async function submitCredit(ctx,d,form){
  const doc=reference(ctx.db).doc(d.id);
  const reviewed=quote(d,form.kind,form.inputs);
  await send(ctx,doc,prev=>{
    if(!prev||prev.orderKey!==d.id)throw Error('找不到原發票。');
    const update=makeCredit(prev,form,ctx.operator),change=update.posInvoice.change;
    if(change.refund!==reviewed.refund||change.kind!==reviewed.kind||JSON.stringify(change.lines)!==JSON.stringify(reviewed.lines)||
       prev.total!==total(d)||prev.posInvoice.date!==d.inv.date||prev.posInvoice.buyer!==d.vat||prev.posInvoice.buyerName!==d.title)
      throw Error('原發票的金額、買方或明細已變更，請重新核對。');
    return update;
  });
}

const nameOf=d=>d.inv.number||d.delivery?.number||d.ref||(d.invalid?'待核對':'單號 · '+d.requestId.slice(0,8));
const safeError=e=>e.code==='permission-denied'?'請以管理者身分登入後再試。':e.message||'請先重新整理開立紀錄。';
class InvoiceDesk extends HTMLElement{
  connectedCallback(){this.start?.()}
  disconnectedCallback(){this.stop?.()}
}
function setup(host,ctx){
  const root=host.attachShadow({mode:'open'}),$=id=>root.getElementById(id);
  root.innerHTML=`<link rel="stylesheet" href="operations-other-invoices.css?v=20270102-credit1">
    <div class="wrap"><div id="transport" class="banner amber" role="status"></div>
    <div id="page"></div><dialog id="modal" aria-labelledby="modalTitle"></dialog><div role="status" id="notice"></div></div>`;
  const modal=$('modal');
  let draft=blank(),view='new',query='',timer,focusDoc,credit,docs=[],cursor=null,more=false,epoch=0,busy=false,online=false;
  let opKey=null,stopReady,expiry,voidExpiry,transport,stopDetail,lookupVersion=0;
  const opStore='other-invoice-v1:'+ctx.operator;
  function recover(){
    try{opKey=sessionStorage.getItem(opStore)}catch{}
  }
  recover();
  function markPending(key){
    try{if(key)sessionStorage.setItem(opStore,key);else sessionStorage.removeItem(opStore)}
    catch{throw Error('請先允許分頁儲存，避免送出中斷後重複開票。')}
    opKey=key;
  }
  function paintStatus(){
    const el=$('transport');
    el.textContent=online?'':'開票主機尚未連線，目前無法送出。';
    const submit=root.querySelector('[data-void]');
    if(submit){
      const connected=online&&voidReady(transport);
      submit.disabled=!connected||busy;
      submit.textContent=connected?'確認整張作廢':'作廢服務未連線';
    }
    root.querySelectorAll('[data-live]').forEach(el=>el.disabled=!online||busy);
  }
  function watch(){
    stopReady=pos.readyDocument(ctx.db).onSnapshot({includeMetadataChanges:true},snap=>{
      clearTimeout(expiry);clearTimeout(voidExpiry);
      const data=transport=snap.data()||{};
      if(voidReady(data))voidExpiry=setTimeout(paintStatus,data.manualVoidUntil-Date.now()+1);
      online=!snap.metadata.fromCache&&ready(data);paintStatus();
      if(online)expiry=setTimeout(()=>{online=false;paintStatus()},Math.max(0,Math.min(data.manualAvailableUntil,data.availableUntil)-Date.now()+1));
    },()=>{online=false;paintStatus()});
  }
  host.stop=()=>{epoch++;stopDetail?.();stopReady?.();clearTimeout(voidExpiry);clearTimeout(expiry);clearTimeout(timer);modal.close()};
const esc=str=>String(str??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number(n).toLocaleString('en-US');
const money=n=>'NT$ '+fmt(n);
const stamp=date=>!date?'待同步':[date.getMonth()+1,date.getDate()].map(a=>String(a).padStart(2,'0')).join('/')+' '+date.toTimeString().slice(0,5);
const bold=n=>`<strong class="big"><small>NT$</small>${fmt(n)}</strong>`;

const paths={
 grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
 calendar:'M4 5h16v16H4z M4 10h16 M8 3v4 M16 3v4 M8 14h1 M13 14h1 M8 17h1',
 cart:'M2 4h3l3 12h11l3-9H6 M9 20a1 1 0 1 0 .1 0 M18 20a1 1 0 1 0 .1 0',
 file:'M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2z M9 9h6 M9 13h4',
 orders:'M4 8h16l1 13H3z M9 10V6a3 3 0 0 1 6 0v4',
 box:'M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5',
 coins:'M3 7h18v13H3z M3 7l15-4v4 M21 11h-6a2 2 0 0 0 0 4h6',
 person:'M12 3a4 4 0 1 1 0 8 4 4 0 1 1 0-8M4 21v-2a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v2',
 company:'M3 21h18 M5 21V3h10v18M15 9h5v12M8 7h.5M11.5 7h.2M8 11h.5M11.5 11h.2M9 21v-5h2v5',
 note:'M9 17V5l11-2v12 M9 17a3.5 3 0 1 1-7 1 3.5 3 0 1 1 7-1 M20 15a3.5 3 0 1 1-7 1 3.5 3 0 1 1 7-1',
 right:'M9 6l6 6-6 6',arrow:'M3 12h17m-6-6 6 6-6 6',plus:'M5 12h14M12 5v14',
 pen:'M4 16 16 4a2.8 2.8 0 1 1 4 4L8 20l-5 1z M14 6l4 4',
 history:'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l4 2',
 list:'M9 5h12 M9 12h12 M9 19h12 M3 5h1 M3 12h1 M3 19h1',
 trash:'M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
 info:'M12 2a10 10 0 1 1 0 20 10 10 0 1 1 0-20M12 11v6M12 7v.5',
 search:'M10 3a7 7 0 1 1 0 14 7 7 0 0 1 0-14 M15 15l6 6',
 close:'M5 5l14 14 M5 19 19 5',check:'M4 13l5 5L20 6',
 copy:'M8 8h13v13H8z M4 16H3V3h13v1',
 home:'M3 10l9-7 9 7v11h-6v-7H9v7H3z',
 undo:'M9 4 3 10l6 6M3 10h12a6 6 0 1 1 0 12',
 id:'M2 4h20v16H2z M9 8a2 2 0 1 1 0 4 2 2 0 1 1 0-4M5 17q4-6 8 0 M15 10h4 M15 14h4'
};
const ic=n=>`<svg viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[n]}"/></svg>`;
const btn=(a,t,cl='',data='')=>`<button type="button" data-act="${a}" class="${cl}" ${data}>${t}</button>`;
const pill=(s,cls='good')=>`<span class="pill ${cls}">${s}</span>`;
const hint=(s,amber=false)=>`<div class="banner ${amber?'amber':''}">${ic('info')}<div>${s}</div></div>`;
const title=(icon,t)=>`<div class="title">${ic(icon)}<h2>${t}</h2></div>`;
const options=(labels,v)=>labels.map((s,i)=>`<option value="${i}" ${i===v?'selected':''}>${s}</option>`).join('');
const rowsum=(name,val,cl='')=>`<div class="between ${cl}"><span>${name}</span><b>${val}</b></div>`;
const type=d=>d.company?'三聯發票（電子）':'二聯發票';
const channel=d=>d.company?'紙本發票':methods[d.method];
const buyer=d=>esc(d.company?d.title+' · '+d.vat:'個人 · '+channel(d));
function notify(s){$('notice').textContent=s;clearTimeout(timer);timer=setTimeout(()=>$('notice').textContent='',3800)}

function go(v){
  modal.close();epoch++;view=v;
  const top=`<div class="desk-tabs" role="group" aria-label="其他發票">
    ${btn('new',ic('pen')+'新增發票','','aria-pressed="'+(v==='new')+'"')}
    ${btn('history',ic('history')+'開立紀錄','','aria-pressed="'+(v==='history')+'"')}</div>`;
  $('page').innerHTML=top+(v==='new'?`<div class="layout"><div class="stack">
      <section class="card"><div class="between lefthead">${title('id','發票資料')}${btn('reset',ic('undo')+'重填','ghost')}</div><div id="identity"></div></section>
      <section class="card"><div class="between lefthead">${title('list','發票品項')}</div>
      <div class="grid cols"><span></span><span>品項名稱</span><span>數量</span><span>含稅單價</span><span>小計</span><span></span></div>
      <div id="lines"></div>${btn('add',ic('plus')+'新增品項','add')}
      </section></div>
      <div><section class="summary"><div class="between lefthead">${title('file','發票預覽')}${pill('尚未開立','faint')}</div>
        <div class="slot"></div><div class="paperWrap"><div class="paper" id="paper"></div></div>
        <div id="editError" class="error" role="alert"></div>
        ${btn('confirmIssue','核對並開立'+ic('arrow'),'primary wide')}
      </section></div>
    </div>`:`<section class="card"><div class="between searchrow lefthead">
      <label class="search">${ic('search')}<input id="search" aria-label="搜尋發票" placeholder="發票號碼、品名、統編或抬頭" type="search" value="${esc(query)}"></label>
      ${btn('refresh','更新紀錄','ghost')}</div>
      <div class="history" id="history" aria-live="polite"></div></section>`);
  if(v==='new'){identity();lines()}else loadHistory();
  paintStatus();
}
function identity(){
  const d=draft;
  lookupVersion++;
  const field=(key,label,pl,attrs='',cl='')=>`<label class="${cl}">${label}<input id="${key}" data-field="${key}" value="${esc(d[key])}" autocomplete="off" placeholder="${pl}" ${attrs}></label>`;
  $('identity').innerHTML=`<div class="chooser" role="group" aria-label="發票類型">${[false,true].map(co=>btn(co?'company':'personal',ic(co?'company':'person')+(co?'三聯發票':'二聯發票'),co===d.company?'chosen':'','aria-pressed="'+(co===d.company)+'"')).join('')}</div>
    <div class="fields">${d.company?`
      <div class="vat-fields span">
        ${field('vat','買方統編','8 碼統一編號','inputmode="numeric" maxlength="8" required')}
        ${btn('lookupName',ic('search')+'依統編查詢','lookup-name','aria-controls="title lookupStatus"')}
        ${field('title','公司抬頭','查詢或手動填寫','maxlength="60" required','company-name')}
      </div>
      <div class="field-help span" id="lookupStatus" role="status"></div>`:`<label class="${d.method?'':'span'}">發票交付方式<select id="method">${options(methods,d.method)}</select></label>${d.method?field('code',d.method===3?'捐贈碼':d.method===2?'自然人憑證條碼':'手機載具條碼',['','/ 加 7 碼英數或符號','2 個英文字母加 14 碼數字','3 至 8 碼數字'][d.method],'maxlength="'+[0,8,16,8][d.method]+'"'):''}`}
    ${!d.company&&d.method?'<div class="field-help span" role="status">'+deliveryHelp[d.method]+(d.method===3?' <a href="https://www.einvoice.nat.gov.tw/portal/btc/btc603w/search" target="_blank" rel="noopener noreferrer">查詢受贈團體</a>':'')+'</div>':''}
    </div>`;
}
function useName(name){
  draft.title=name;
  $('title').value=name;
  $('title').removeAttribute('aria-invalid');
  $('lookupStatus').textContent='已帶入稅籍名稱';
  preview();
}
async function lookupName(button){
  const ban=draft.vat,info=$('lookupStatus'),version=++lookupVersion;
  if(!/^[0-9]{8}$/.test(ban)||ban==='00000000'){
    info.textContent='請先輸入 8 碼買方統編。';
    $('vat').setAttribute('aria-invalid','true');$('vat').focus();return;
  }
  const current=()=>host.isConnected&&button.isConnected&&draft.company&&draft.vat===ban&&version===lookupVersion;
  info.textContent='正在查詢財政部營業稅籍…';
  button.disabled=true;
  try{
    const queryName=global.firebase.app().functions('asia-east1').httpsCallable('invoiceBusinessName',{timeout:16000});
    const {data}=await queryName({ban});
    if(!current())return;
    if(data?.ban!==ban||typeof data.name!=='string'||!validText(data.name,60)||/^\d{8}$/.test(trim(data.name)))throw Error();
    const name=trim(data.name);
    if(!trim(draft.title)||trim(draft.title)===name){useName(name);return}
    info.textContent='稅籍名稱為「'+name+'」，與已填抬頭不同。';
    const apply=document.createElement('button');
    apply.type='button';apply.className='text';apply.textContent='改用稅籍名稱';
    apply.onclick=()=>{if(current())useName(name)};
    info.append(apply);
  }catch(err){
    if(!current())return;
    info.textContent=err.code==='functions/not-found'?'查無營業稅籍。請核對統編，或向客人確認完整抬頭後手動填寫。':
      err.code==='functions/permission-denied'?'請以管理者身分登入後查詢。':'暫時無法核對稅籍，請重試或手動填寫抬頭。';
  }finally{if(current())button.disabled=false}
}
function lines(){
  $('lines').innerHTML=draft.items.map((r,i)=>{
    const field=(key,label)=>`<input aria-label="第 ${i+1} 項${label}" id="${key}${i}" data-index="${i}" data-key="${key}" value="${esc(r[key])}" autocomplete="off" ${key==='name'?'placeholder="商品或服務名稱" maxlength="100"':'inputmode="numeric" placeholder="0" maxlength="9"'}>`;
    return `<div class="grid line"><small>${i+1}</small>${field('name','名稱')}${field('qty','數量')}${field('price','含稅單價')}<b id="sub${i}"></b>
    ${btn('remove',ic('trash'),'icon remove',`data-index="${i}" aria-label="刪除第 ${i+1} 項"`)}<label for="qty${i}">數量</label><label for="price${i}">含稅單價</label><label>小計</label></div>`
  }).join('');
  preview();
}
function preview(){
  const d=draft,n=total(d);
  const valid=n<=999999999;
  $('editError').textContent=opKey?'上次開立尚未核對，請先到開立紀錄確認。':'';
  const parts=d.items.map((r,i)=>{
    const a=amount(r);$('sub'+i).textContent=a?fmt(a):'—';
    return `<div class="between product"><span>${esc(r.name.trim()||'未填品項')}<small>× ${esc(r.qty||'—')}</small></span><b>${a?fmt(a):'—'}</b></div>`;
  }).join('');
  $('paper').innerHTML=`<div class="receiptTitle">尚品樂器行</div><div class="center muted">${type(d)} · ${channel(d)}</div>
  ${d.company?rowsum('抬頭',esc(d.title||'待填'),'buyer')+rowsum('統編',esc(d.vat||'待填')):''}${d.ref.trim()?rowsum('單號',esc(d.ref),'buyer'):''}
  <div class="dash"></div>${parts}<div class="dash"></div>
  ${rowsum('未稅銷售額',valid?fmt(net(n)):'—','muted')}${rowsum('營業稅（5%）',valid?fmt(n-net(n)):'—','muted')}
  <div class="between total"><b>含稅總計</b>${valid?bold(n):'超出上限'}</div>`;
}

function status(d){
  if(d.voided)return pill('已作廢','faint');
  if(d.inv.action==='voidOnly')return pill(d.pending?'作廢處理中':'作廢待核對','');
  if(d.cancelled&&!d.confirmed)return pill(d.pending?'已作廢，重開中':'已作廢，重開待核對','');
  if(d.inv.action==='cancel')return pill(d.pending?'作廢待回執':'作廢待核對','');
  if(d.inv.action==='reissue'&&!d.pending&&!d.blocked)return pill('已改開三聯');
  return d.pending?pill(d.inv.action==='issue'?d.delivery?.label||'開立中':'折讓待回執',''):d.blocked?pill(d.inv.state==='failed'?'檢核失敗':'待人工核對',''):used(d)===total(d)?pill('全額折讓','faint'):used(d)?pill('部分折讓'):pill('平台已確認');
}
function historyList(){
  const list=docs.filter(d=>[nameOf(d),d.cancelled,d.ref,d.title,d.vat,...d.items.map(i=>i.name),...d.credits.map(c=>c.ref)].join(' ').toLowerCase().includes(query.toLowerCase().trim()));
  $('history').innerHTML=list.map(d=>d.invalid?`<article class="rec"><b>${esc(nameOf(d))}</b><div class="product">${esc(d.ref)}<small>${esc(d.invalid)}</small></div>${pill('待人工核對','')}</article>`:
    `<article class="rec"><div><b>${esc(nameOf(d))}</b>${d.company?'<small class="company-invoice">三聯發票 · <span>統編 '+esc(d.vat)+'</span></small>':''}<small>${d.time?.getFullYear()||''} ${stamp(d.time)}</small></div>
    <div class="product">${d.items.map(r=>esc(r.name)+' × '+esc(r.qty)).join('、')}<small>${d.company?esc(d.title):buyer(d)} ${esc(d.ref)}</small>${d.cancelled&&d.confirmed?'<small>原二聯 '+esc(d.cancelled)+' 已作廢</small>':''}</div><div class="sum"><b>${money(total(d))}</b>${used(d)?'<small>已折讓 '+fmt(used(d))+'</small>':''}</div>
  ${status(d)}${btn('detail',!activeInvoice(d)||used(d)===total(d)?'查看明細':'發票與退貨','','data-id="'+esc(d.id)+'"')}</article>`).join('')||'<div class="blank">'+(more?'已載入的紀錄中沒有符合的發票。':'沒有符合的開立紀錄。')+'</div>';
  if(more)$('history').innerHTML+=`<div class="between"><span>已搜尋最近 ${docs.length} 筆</span>${btn('more','載入更早的紀錄','text')}</div>`;
}
async function loadHistory(append=false){
  const token=++epoch;
  if(!append){docs=[];cursor=null;more=false}
  $('history').textContent='正在核對開立紀錄…';
  try{
    let q=reference(ctx.db).orderBy('createdAt','desc');
    if(append&&cursor)q=q.startAfter(cursor);
    const snap=await q.limit(51).get({source:'server'});
    if(token!==epoch||!host.isConnected)return;
    const batch=snap.docs.slice(0,50);
    const rows=batch.map(s=>{
      const raw=s.data();
      try{if(raw.orderKey!==s.id)throw Error('原單識別不符');return unpack(raw)}
      catch(e){
        // Keep unrelated invoices usable when one receipt chain cannot be verified.
        return {invalid:safeError(e),id:s.id,ref:raw.sourceRef,inv:{number:raw.posInvoice?.number},items:[],credits:[]};
      }
    });
    docs.push(...rows);more=snap.size>50;cursor=batch.at(-1);
    historyList();
  }catch(e){if(token===epoch)$('history').innerHTML=hint(esc(safeError(e)),true)+btn('refresh','重試')}
}
const dialogError=msg=>{$('dialogError').textContent=msg};
function show(name,body,foot){
  modal.innerHTML=`<div class="dhead between"><h2 id="modalTitle">${name}</h2>${btn('close',ic('close'),'icon','aria-label="關閉"')}</div><div class="dbody">${body}</div><div class="dfoot"><div id="dialogError" class="error" role="alert"></div>${foot}</div>`;
  paintStatus();if(!modal.open)modal.showModal();
  modal.querySelector('.dbody').scrollTop=0;
  modal.querySelector('.icon').focus({preventScroll:true});
}
function describe(d,balances=false){
  return `<div class="box"><div class="between"><b>${buyer(d)}</b>${d.id?status(d):pill('待確認','')}</div>
    ${d.ref?'<div class="muted">來源單號　'+esc(d.ref)+'</div>':''}
    ${!d.company&&d.method?'<div class="muted">'+(d.method===3?'捐贈碼':'載具')+'　'+esc(d.code.toUpperCase())+'</div>':''}</div>
    <div>${d.items.map((r,i)=>`<div class="between item"><div>${esc(r.name)}<small>${fmt(r.price)} 元 × ${esc(r.qty)}${balances&&used(d)?' ・ 剩餘可折 '+fmt(balance(d,i).value)+' 元':''}</small></div><b>${money(amount(r))}</b></div>`).join('')}</div>
    <div class="dialogTotal">${rowsum(d.id?'原發票總額':'本次開票金額',money(total(d)))}${used(d)?rowsum('已折讓','− '+money(used(d)))+rowsum('尚可折讓',money(total(d)-used(d))):''}</div>`;
}

const liveBtn=(a,s)=>btn(a,s,'primary','data-live');

function issuePrompt(){
  const err=validate(draft);
  if(err){$('editError').textContent=err[1];$(err[0])?.setAttribute('aria-invalid','true');$(err[0])?.focus();notify(err[1]);return}
  show('核對發票資料',describe(draft)+hint(online?'確認後即正式開立。':'開票主機未連線，未送出。',true)+
    '<label class="check"><input id="checked" type="checkbox">我已核對金額、買方及交付方式，確認此筆交易尚未開票。</label>',
    btn('close','返回修改')+liveBtn('issue','確認送出開立'));
}
function voidPrompt(){
  const d=focusDoc;
  if(!canVoid(d))throw Error('這張發票目前無法作廢，請重新核對原單。');
  show('確認整張作廢？',`<div class="box void-summary">${rowsum('發票號碼',esc(d.inv.number))}
    ${rowsum('買受人',buyer(d))}${rowsum('發票總額',money(total(d)))}</div>
    <label class="field">作廢原因<select id="voidReason" required>${reasons.map(s=>'<option>'+s+'</option>').join('')}</select></label>
    ${d.method===0?'<label class="check"><input type="checkbox" id="voidPaper" required>已收回紙本發票</label>':''}
    <label class="check"><input type="checkbox" id="voidConfirmed" required>已與買方確認整張作廢，不重新開立</label>`,
    btn('back','回原單')+btn('submitVoid','確認整張作廢','void-confirm','data-void disabled'));
}
function detail(d){
  stopDetail?.();stopDetail=null;
  focusDoc=d;
  const pending=d.pending,available=total(d)-used(d),inv=d.inv;
  const intro=pending?(inv.action==='issue'?'':hint('處理中，請勿重複送出。',true)):
    d.blocked?hint(esc(inv.action==='issue'&&!/勿重開/.test(inv.error)?
      (inv.error?inv.error+' ':'')+'請核對回執，勿重開或重印。':inv.error||'原單狀態未確認，請聯絡管理者。'),true):'';
  const actions=activeInvoice(d)&&available?`<div class="invoice-actions">
    ${btn('return',ic('undo')+'部分退貨／折讓','credit-action')}
    ${canVoid(d)?btn('voidOnly',ic('close')+'整張作廢','void-action'):''}
    </div>`:'';
  const log=d.credits.map((c,i)=>`<div class="log"><b>第 ${i+1} 次${c.kind==='return'?'退貨':c.kind==='price'?'折價':'退貨及折讓'}　− ${money(c.refund)}</b><small>${c.lines.map(l=>esc(l.name)+(l.returnedQty?' × '+esc(l.returnedQty):' 退差價')+'（'+fmt(l.lineAmount)+' 元）').join('、')}</small><small>折讓單 ${esc(c.allowanceNumber)} · ${esc(c.ref)} · ${esc(c.reason)}</small>${activeInvoice(d)?btn('printAllowance','列印折讓單','','data-index="'+i+'"'):''}</div>`).join('');
  const proofs=activeInvoice(d)&&!d.method?(inv.printFormats||[]).filter(f=>['thermal','a4'].includes(f)).map(f=>btn('proof',f==='thermal'?'感熱證明聯':'A4 公司證明聯','',`data-format="${f}"`)).join(''):'';
  const steps={issue:'開立',cancel:'作廢',voidOnly:'作廢',reissue:'重開',allowance:'折讓'};
  const records=inv.history.map(h=>`<p>${steps[h.action]} · ${esc(h.date)} · ${esc(h.number)} · ${esc(h.code)}<br>${esc(h.receipt)}</p>`).join('');
  const correction=d.inv.action==='voidOnly'?'':d.cancelled?hint('原二聯 '+esc(d.cancelled)+' 已作廢。'+
    (d.confirmed?'列印及退貨請使用新三聯 '+esc(inv.number)+'。':'尚未確認新三聯，請勿補印、退貨或重複開立。'),!d.confirmed):
    inv.action==='cancel'?hint('尚未取得作廢成功回執，請先核對原單，勿另開三聯。',true):'';
  show('發票明細 · '+esc(nameOf(d)),actions+correction+intro+describe(d,true)+log+(inv.action==='allowance'&&(pending||d.blocked)?rowsum('尚未確認的折讓',money(inv.refund)):'')+
    (!d.voided&&inv.printError?hint(esc(inv.printError),true):'')+(proofs?'<div class="flex">'+proofs+'</div>':'')+
    (records?'<details><summary>處理紀錄</summary>'+records+'</details>':''),
    btn('close','關閉')+(!d.voided&&(pending||d.blocked)?btn('receipt','更新狀態'):''));
  if(!pending)return;
  const ref=reference(ctx.db).doc(d.id);
  const current=()=>host.isConnected&&modal.open&&focusDoc===d;
  const updateList=next=>{
    docs=docs.map(item=>item.id===d.id&&item.requestId===d.requestId?next:item);
    if(view==='history')historyList();
  };
  const stopReceipt=ref.onSnapshot?.(snap=>{
    if(!current()||snap.metadata.fromCache||snap.metadata.hasPendingWrites||!snap.exists)return;
    try{
      const s=snap.data();
      if(s.orderKey!==d.id||s.requestId!==d.requestId)return;
      const next=unpack(s);
      if(next.pending)return;
      updateList(next);
      detail(next);
    }catch(err){dialogError(safeError(err))}
  },()=>{if(current())dialogError('連線中斷，請更新狀態。')});
  const stopDelivery=d.method===0&&ctx.watchIssueDelivery?.(ref,inv,delivery=>{
    if(!current())return;
    d.delivery=delivery;
    $('modalTitle').textContent='發票明細 · '+nameOf(d);
    modal.querySelector('.box .pill').textContent=delivery?.label||'開立中';
    updateList(d);
  });
  stopDetail=()=>{stopReceipt?.();if(stopDelivery)stopDelivery()};
}
async function fresh(id){
  const snap=await reference(ctx.db).doc(id).get({source:'server'});
  if(!snap.exists||snap.data().orderKey!==id)throw Error('找不到對應的原發票。');
  const d=unpack(snap.data());
  if(!host.isConnected)return;
  docs=docs.map(item=>item.id===id?d:item);
  if(view==='history')historyList();
  detail(d);
}
function creditStart(){
  const d=focusDoc;
  if(!activeInvoice(d)||used(d)>=total(d))throw Error('原單目前無法折讓，請重新核對。');
  // Keep one reference across edits and retries. The transaction rechecks the invoice revision.
  credit={number:d.inv.number,revision:d.inv.revision,requestId:d.requestId,kind:'mixed',inputs:d.items.map(()=>({qty:'',price:''})),
    ref:'R-'+global.crypto.randomUUID().toUpperCase(),evidence:'',reason:'',consent:false,printSlip:true};
  creditEdit();
}
function creditEdit(){
  const d=focusDoc,q=credit;
  const getLine=(r,i)=>{
    const b=balance(d,i),v=q.inputs[i];
    const field=(key,label,id,max,locked)=>`<label class="field">${label}<input aria-label="第 ${i+1} 項${label}" id="${id}${i}" data-return="${i}" data-credit="${key}"
      value="${esc(v[key])}" type="number" min="0" max="${max}" step="1" placeholder="0" inputmode="numeric" ${locked?'disabled':''}></label>`;
    return `<div class="entry credit-line"><div><b>${esc(r.name)}</b><small>${b.value?`可退 ${b.qty} 件 · ${fmt(b.value)} 元`:'已全額折讓'}</small></div>
      ${b.value?`<div class="credit-amounts">${field('qty','退貨數量（件）','r',b.qty,+v.price>0)}<span>或</span>${field('price','折讓金額（元）','p',b.value,+v.qty>0)}</div>`:''}</div>`;
  };
  show('退貨／折讓 · '+esc(d.inv.number),`<div><div class="between"><b>可折讓 ${money(total(d)-used(d))}</b><div class="flex">${btn('clearCredit','清空','text')}${btn('all','全部退貨','text')}</div></div>${d.items.map(getLine).join('')}</div>
    <div class="dialogTotal" id="calc" aria-live="polite"></div>
    <div class="credit-fields"><label class="field">退貨／折讓原因<input id="reason" maxlength="80" value="${esc(q.reason)}" required></label>
    <label class="field">買方同意紀錄<input id="evidence" maxlength="80" placeholder="簽收單編號或訊息日期" value="${esc(q.evidence)}" required></label></div>
    <label class="check"><input type="checkbox" id="agree" ${q.consent?'checked':''}>已與買方確認內容與金額</label>`,btn('back','回原單')+btn('checkCredit','核對折讓'+ic('arrow'),'primary'));
  calc();
}
function calc(){
  dialogError('');
  try{
    const c=quote(focusDoc,credit.kind,credit.inputs);
    if(!credit.reasonEdited)credit.reason=$('reason').value=c.refund?({price:'退還差價',return:'商品退貨',mixed:'商品退貨及退還差價'})[c.kind]:'';
    $('calc').innerHTML=`<div class="between"><b>本次折讓金額</b>${bold(c.refund)}</div>${rowsum('折讓後餘額',money(total(focusDoc)-used(focusDoc)-c.refund))}`;
  }
  catch(e){$('calc').textContent=e.message}
}
function confirmCredit(){
  const d=focusDoc,q=credit,c=quote(d,q.kind,q.inputs);
  if(!c.refund)throw Error('請選擇退貨數量或填寫折價金額。');
  if(!validText(norm(q.ref),80)||d.credits.some(x=>x.ref===norm(q.ref)))throw Error('退貨或退款單號未填寫或已辦理。');
  if(!q.consent||!validText(q.reason,80)||!validText(q.evidence,80))throw Error('請填寫原因、合意佐證位置，並確認雙方同意。');
  show('核對本次折讓',`<div><b>原單　${esc(d.inv.number)}</b> · ${buyer(d)}</div>
    <div>${c.lines.map(l=>rowsum(esc(l.name)+(l.returnedQty?' × '+l.returnedQty:'（退差價）'),'− '+money(l.lineAmount),'item')).join('')}</div>
    <div class="box">${rowsum('原單可折金額',money(total(d)-used(d)))}${rowsum('本次折讓',money(c.refund))}${rowsum('折讓後餘額',money(total(d)-used(d)-c.refund))}</div>
    <div>${esc(q.reason)}<div class="muted">買方同意紀錄　${esc(q.evidence)}</div></div>
    <label class="check"><input type="checkbox" id="printSlip" ${q.printSlip?'checked':''}>列印折讓單</label>
    ${hint(online?'只送出折讓，退款與回庫另行辦理。':'傳輸尚未就緒，無法送出折讓。',true)}`,btn('creditEdit','返回修改')+liveBtn('submitCredit','確認送出折讓'));
}

root.addEventListener('input',e=>{
  const el=e.target,k=el.dataset;
  el.removeAttribute('aria-invalid');
  if(k.key){draft.items[k.index][k.key]=el.value;preview()}
  else if(k.field){
    if(k.field==='vat'||k.field==='title'){
      lookupVersion++;
      root.querySelector('[data-act="lookupName"]').disabled=false;
      const changed=k.field==='vat'&&draft.vat!==el.value;
      if(changed&&draft.vat.length===8&&draft.title){
        draft.title='';$('title').value='';
        $('lookupStatus').textContent='統編已變更，請重新查詢或輸入對應的抬頭。';
      }else $('lookupStatus').textContent='';
    }
    draft[k.field]=el.value;preview()
  }
  else if(el.id==='search'){query=el.value;historyList()}
  else if(k.return!==undefined){
    credit.inputs[k.return][k.credit]=el.validity.badInput?'?':el.value;
    $((k.credit==='qty'?'p':'r')+k.return).disabled=+el.value>0;
    credit.consent=false;$('agree').checked=false;calc();
  }
  else if(['reason','evidence'].includes(el.id)){if(el.id==='reason')credit.reasonEdited=true;credit[el.id]=el.value;credit.consent=false;$('agree').checked=false;dialogError('')}
  else if(el.id==='agree'){credit.consent=el.checked;dialogError('')}
  else if(el.id==='printSlip')credit.printSlip=el.checked;
});
root.addEventListener('change',e=>{
  const el=e.target;
  if(el.id==='method'){draft.method=+el.value;draft.code='';identity();preview();$('code')?.focus()}
});
function add(){draft.items.push(row());lines();$('name'+(draft.items.length-1)).focus()}
root.addEventListener('keydown',e=>{
  if(e.isComposing||e.key!=='Enter'||!e.target.dataset.key)return;
  e.preventDefault();const i=+e.target.dataset.index;
  if(i===draft.items.length-1)add();else $('name'+(i+1)).focus();
});
modal.addEventListener('close',()=>{if(!modal.open){stopDetail?.();stopDetail=null}});
modal.addEventListener('cancel',e=>{if(busy)e.preventDefault()});
root.addEventListener('click',async e=>{
  const b=e.target.closest('button[data-act]');
  if(!b||b.disabled||busy||!b.isConnected)return;
  const a=b.dataset.act;
  try{
    if(['issue','submitCredit','submitVoid','detail','receipt','proof','printAllowance'].includes(a)){
      busy=true;paintStatus();
    }
    switch(a){
      case 'new':case 'history':go(a);break;
      case 'refresh':await loadHistory();break;
      case 'more':await loadHistory(true);break;
      case 'lookupName':return lookupName(b);
      case 'personal':case 'company':draft.company=a==='company';identity();preview();if(draft.company)$('vat').focus();break;
      case 'reset':show('重新填寫','<p>是否清除未送出的草稿？已建立的發票不受影響。</p>',btn('close','保留')+btn('clear','清空草稿','primary'));break;
      case 'clear':draft=blank();go('new');$('name0').focus();break;
      case 'remove':draft.items.splice(+b.dataset.index,1);if(!draft.items.length)draft.items.push(row());lines();break;
      case 'add':add();break;
      case 'confirmIssue':issuePrompt();break;
      case 'issue':{
        if(!online||!$('checked').checked)throw Error('請確認正式連線與開票資料。');
        if(opKey){
          const prev=await reference(ctx.db).where('requestId','==',opKey).limit(1).get({source:'server'});
          if(!prev.empty){markPending(null);draft=blank();query='';go('history');await fresh(prev.docs[0].id);return}
        }
        const key=opKey||global.crypto.randomUUID();
        markPending(key);
        const doc=await submitIssue(ctx,draft,key);
        markPending(null);draft=blank();
        if(!host.isConnected)return;
        query='';go('history');await fresh(doc.id);break;
      }
      case 'close':modal.close();break;
      case 'detail':await fresh(b.dataset.id);break;
      case 'printAllowance':{
        const desk=global.YouziShippingInvoice,c=focusDoc?.credits?.[Number(b.dataset.index)];
        if(!desk?.printAllowance||!c||!activeInvoice(focusDoc))throw Error('請確認主機連線與折讓回執。');
        await desk.printAllowance('manual',focusDoc.id,focusDoc.inv.number,c.allowanceNumber);break;
      }
      case 'proof':
        if(!focusDoc||!activeInvoice(focusDoc)||focusDoc.method)throw Error('請先核對發票回執。');
        await ctx.proof(reference(ctx.db).doc(focusDoc.id),b.dataset.format,
          {number:focusDoc.inv.number,revision:focusDoc.inv.revision,requestId:focusDoc.requestId});break;
      case 'back':detail(focusDoc);break;
      case 'receipt':await fresh(focusDoc.id);break;
      case 'return':creditStart();break;
      case 'voidOnly':voidPrompt();break;
      case 'submitVoid':
        if(!online||!voidReady(transport))throw Error('作廢服務尚未連線。');
        await submitVoid(ctx,focusDoc,{reason:$('voidReason').value,paperCollected:!!$('voidPaper')?.checked,confirm:$('voidConfirmed').checked});
        modal.close();await fresh(focusDoc.id);break;
      case 'creditEdit':creditEdit();break;
      case 'all':case 'clearCredit':{
        credit.inputs=focusDoc.items.map((r,i)=>{
          const b=balance(focusDoc,i);
          return {qty:a==='all'&&b.value?b.qty:'',price:''};
        });
        credit.consent=false;creditEdit();break;
      }
      case 'checkCredit':confirmCredit();break;
      case 'submitCredit':
        if(!online)throw Error('傳輸尚未就緒。');
        credit.printSlip=$('printSlip').checked;
        await submitCredit(ctx,focusDoc,credit);modal.close();await fresh(focusDoc.id);break;
    }
  }catch(err){if(modal.open)dialogError(safeError(err));else notify(safeError(err))}
  finally{busy=false;paintStatus()}
});
host.start=()=>{go(view);watch()};
}
function mount(container,ctx){
  if(container.querySelector('youzi-other-invoices'))return;
  if(!customElements.get('youzi-other-invoices'))customElements.define('youzi-other-invoices',InvoiceDesk);
  const host=document.createElement('youzi-other-invoices');
  setup(host,ctx);container.replaceChildren(host);
}
global.YouziOtherInvoices={mount};
})(window);
