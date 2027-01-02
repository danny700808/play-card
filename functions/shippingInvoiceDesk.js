'use strict';

// Manager calls and restricted desktop packing sessions use separate entry points.
// Their queue is outside opsSettings/**, which is writable by legacy manager clients.
const { isDeepStrictEqual } = require('node:util');
const { HttpsError, onCall } = require('firebase-functions/v2/https');
const { createManagerAccess } = require('./managerAccess');
const TTL_MS = 120000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fields = {
  detail: [], quote: [], select: ['kind','buyer','title','adjustment'], reprint: ['confirm'], retry: ['confirm'],
  correct: ['buyer','title','reason','evidence','paperRecovered','neverDelivered','queueClear','consent','unreported'],
  voidOnly: ['reason','paperCollected','confirm','total'],
  return: ['quantities','discounts','ref','reason','evidence','consent','refund','printSlip'],
};
const invalid = message => {throw new HttpsError('invalid-argument',message||'請核對發票操作資料。');};
function keys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).some(k => !allowed.includes(k))) invalid();
}
function text(value, max, pattern) {
  if (typeof value !== 'string' || value.length>max || !value.trim() || value!==value.trim() ||
      /[\x00-\x1f\x7f\ufffe\uffff]/.test(value) || (pattern && !pattern.test(value))) invalid();
}
const bounded=(n,min=1)=>Number.isSafeInteger(n)&&n>=min&&n<=999999999;
const validBasis=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
// Count Unicode code points, as the invoicing host does, including non-BMP names.
const invoiceText=(v,max)=>typeof v==='string'&&v.length>0&&v.trim()===v&&[...v].length<=max&&
  !/[\x00-\x1f\x7f\ufffe\uffff\ud800-\udfff]/u.test(v);
function validLines(items,quote){
  if(!Array.isArray(items)||!items.length||items.length>999)return false;
  const ids=new Set();
  let included=false;
  for(const item of items){
    if(!quote)keys(item,['id','name','qty','unitPrice']);
    if(typeof item?.id!=='string'||!/^\d{1,30}$/.test(item.id)||ids.has(item.id)||
       !invoiceText(item.name,100)||!bounded(item.qty,quote?1:0)||!bounded(item.unitPrice)||
       (quote&&typeof item.sku!=='string'))return false;
    ids.add(item.id);
    if(item.qty>0)included=true;
  }
  return included;
}
function validateAdjustment(a){
  keys(a,['basis','items','total','reason','confirmed']);
  // The host checks every original line ID and quantity, then recomputes the total
  // using the original freight and order discount. Neither comes from the client.
  if(!validBasis(a.basis)||!bounded(a.total)||!invoiceText(a.reason,80)||a.confirmed!==true||
     !validLines(a.items,false))invalid('請核對發票明細、金額及調整原因，並確認調整。');
}
function quoteReply(value){
  if(!validBasis(value?.basis)||!bounded(value.amount)||!bounded(value.discount,0)||
     !bounded(value.freight,0)||!validLines(value.items,true))
    return {status:'error',error:'無法核對發票明細，請重新讀取訂單。'};
  const {basis,amount,discount,freight,items}=value;
  return {status:'done',result:{basis,amount,discount,freight,
    items:items.map(({id,sku,name,qty,unitPrice})=>({id,sku,name,qty,unitPrice}))}};
}
// Both entry points check the same live snapshot before asking the host to
// quote or change a shipment. The host checks the live order and event log again.
function orderError(state,action,body,time){
  if(!Number.isFinite(state?.agentSeenAt)||time-state.agentSeenAt>=90000)
    return {status:503,message:'出貨主機未連線，請稍後再試。'};
  const rows=(state.snapshot?.orders||[]).filter(r=>r.key===body.key);
  const row=rows[0];
  if(rows.length!==1||row.platform!=='EasyStore'||row.orderNo!==body.orderNo||
     row.channel!==body.channel||row.stale||row.handlingChanged||['cancelled','review'].includes(row.stage))
    return {status:409,message:'這筆訂單已變更，請重新讀取出貨清單。'};
  const done=!!row.handled||Number(row.printCount)>0||row.recentWebsitePrint||
    ['printed','print_requested','processed','shipped'].includes(row.handlingAction);
  if(action==='detail'){
    if(!done)return {status:409,message:'只可查詢清單內已處理訂單的開票結果。'};
  }else if(done||row.stage!=='pending'||((action==='quote'||body.adjustment)&&
           (row.handlingAction||row.platformPrinted||row.platformAcquired))){
    return {status:409,message:'這筆訂單已處理或狀態改變，請先查看最新紀錄，勿重複送印。'};
  }
}
function validateCommand(data) {
  keys(data,['requestId','action','body']);
  if (Buffer.byteLength(JSON.stringify(data),'utf8')>16384) invalid('資料過大，請核對後再送出。');
  text(data.requestId,36,UUID);
  const {action,body}=data;
  if (action==='result') {
    if (body!==undefined) keys(body,[]);
    return;
  }
  // Manager-only reprints use immutable G0401 identifiers. No caller-supplied
  // amount, recipient, printer, printable bytes or database path.
  if (action==='printAllowance') {
    keys(body,['scope','id','number','allowanceNumber','copy']);
    if(!['pos','manual'].includes(body.scope)||typeof body.copy!=='boolean')invalid();
    text(body.id,512,/^[^/\\]+$/);
    if(['.','..'].includes(body.id)||body.id.startsWith('manual-')!==(body.scope==='manual'))invalid();
    text(body.number,10,/^[A-Z]{2}\d{8}$/);
    text(body.allowanceNumber,16,/^A[A-F0-9]{15}$/);
    return;
  }
  if (action==='search') {
    keys(body,['query']);
    text(body.query,100);
    const query=body.query.normalize('NFKC').toUpperCase().replace(/[- ]/g,'');
    if (!/^(?:[A-Z0-9]{3,30}|#\d{1,30})$/.test(query)) invalid('請輸入至少 3 碼單號、官網 #單號或發票號碼。');
    return;
  }
  if (typeof action!=='string' || !Object.hasOwn(fields,action)) invalid('不支援此發票操作。');
  const extra=action==='quote'?[]:action==='select'?['version']:['number','revision','version'];
  keys(body,['key','orderNo','channel',...extra,...fields[action]]);
  text(body.key,40,/^EasyStore:\d{1,30}$/);
  if (!['蝦皮','官網'].includes(body.channel)) invalid('僅適用蝦皮或官網訂單。');
  text(body.orderNo,31,body.channel==='蝦皮'?/^[0-9A-Z]{14}$/:/^#\d{1,30}$/);
  if((action==='quote'||Object.hasOwn(body,'adjustment'))&&body.channel!=='蝦皮')
    invalid('僅限調整未處理的蝦皮訂單發票。');
  if (body.version!==undefined) text(body.version,160);
  if (body.number!==undefined) text(body.number,10,/^[A-Z]{2}\d{8}$/);
  if (body.revision!==undefined && (!Number.isSafeInteger(body.revision)||body.revision<1)) invalid();
  if (['return','correct','voidOnly','retry','reprint'].includes(action) && (!body.number || !body.revision))
    invalid('請先更新原發票號碼與狀態。');
  if (action==='voidOnly' && (body.confirm!==true || typeof body.paperCollected!=='boolean' ||
      !bounded(body.total) || ![1,3].includes(body.revision) || body.version!==undefined ||
      !['誤開發票','未成交誤開','重複開立','統編或抬頭錯誤','品項或金額錯誤'].includes(body.reason)))
    invalid('請核對原發票、作廢原因與紙本收回狀態。');
  if (action==='select') {
    if(Object.hasOwn(body,'adjustment'))validateAdjustment(body.adjustment);
    if (!['personal','company'].includes(body.kind)) invalid();
    if (body.kind==='personal' && ![body.buyer,body.title].every(v=>v===undefined||v===''))
      invalid('二聯發票請移除統編及抬頭。');
  }
  if (action==='correct' || body.kind==='company') {
    text(body.buyer,8,/^(?!00000000)\d{8}$/);
    text(body.title,60);
    if (/^(?:\d{8}|消費者|測試消費者|測試買方|測試買受人)$/.test(body.title)) invalid('請核對公司抬頭。');
  }
  if (action==='reprint'||action==='retry') {
    if (body.confirm!==true) invalid('請先確認要進行的列印操作。');
  }
  if (action==='correct'||action==='return') {
    text(body.reason,action==='correct'?20:80);
    text(body.evidence,80);
    if (body.consent!==true) invalid('請先確認買方同意。');
  }
  if (action==='correct' && (body.unreported!==true ||
      ![body.paperRecovered,body.neverDelivered,body.queueClear].every(v=>typeof v==='boolean') ||
      body.paperRecovered===body.neverDelivered || (body.neverDelivered&&!body.queueClear)))
    invalid('請核對原發票收回、送印及申報狀態。');
  if (action==='return') {
    text(body.ref,80);
    if (Object.hasOwn(body,'printSlip') && typeof body.printSlip!=='boolean') invalid('請核對列印選擇。');
    // Existing quantity-only clients remain valid. Never interpret a price
    // reduction as a returned item, even if the two totals happen to match.
    const {quantities,discounts,refund}=body;
    if (!Array.isArray(quantities) || !quantities.length || quantities.length>999 ||
        !quantities.every(n=>bounded(n,0)) || !bounded(refund))
      invalid('請核對退貨數量與金額。');
    const hasItems=quantities.some(n=>n>0);
    if (discounts!==undefined) {
      if (!Array.isArray(discounts) || discounts.length!==quantities.length ||
          !discounts.every((n,i)=>bounded(n,0)&&(!n||!quantities[i])))
        invalid('同一品項只能填退貨數量或折讓金額。');
      const sum=discounts.reduce((a,n)=>a+n,0);
      if (hasItems ? sum>=refund : sum!==refund) invalid('請核對折讓金額。');
    } else if (!hasItems) invalid('請填退貨數量或折讓金額。');
  }
}
function answer(row,uid,now) {
  if (!row || row.uid!==uid) throw new HttpsError('not-found','找不到本次發票操作。');
  if (!Number.isSafeInteger(row.expiresAtMs)||row.expiresAtMs<=now)
    return {status:'error',error:'本次查詢已逾時，請重新查詢發票狀態，請勿重複送出。'};
  if (row.status==='done') return row.action==='quote'?quoteReply(row.result):{status:'done',result:row.result??null};
  if (row.status==='error') return {status:'error',error:
    typeof row.error==='string'&&row.error?row.error.slice(0,300):'主機無法完成操作，請核對原發票。'};
  return {status:'pending'};
}

function createDesk({db,auth,now=Date.now}) {
  const manager=createManagerAccess(auth,db);
  const config=db.collection('opsSettings').doc('posInvoiceTransport');
  const queue=db.collection('shippingInvoiceDeskRequests');
  return async req=>{
    let claims;
    try { claims=await manager(req.rawRequest); }
    catch { throw new HttpsError('permission-denied','請以管理者帳號登入營運中心。'); }
    const uid=claims.uid;
    if (!uid || uid!==req.auth?.uid)
      throw new HttpsError('permission-denied','請重新登入管理者帳號。');
    validateCommand(req.data);
    const {action,body,requestId}=req.data;
    const doc=queue.doc(requestId.toLowerCase());
    if (action==='result') return answer((await doc.get()).data(),uid,now());
    const operator=String(claims.name||claims.email||uid).replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,180)||uid;
    return db.runTransaction(async tx=>{
      const old=(await tx.get(doc)).data(),createdAtMs=now();
      if (old) {
        const previous=answer(old,uid,createdAtMs);
        if (old.action!==action || !isDeepStrictEqual(old.body,body))
          throw new HttpsError('already-exists','同一次請求不能改變發票操作內容。');
        return previous;
      }
      const status=(await tx.get(config)).data();
      if (status?.shippingDeskEnabled!==true || !Number.isSafeInteger(status.shippingDeskAvailableUntil) ||
          status.shippingDeskAvailableUntil<=createdAtMs)
        return {status:'error',error:'出貨發票服務尚未啟用或主機未連線，未送出本次發票操作。'};
      if (action==='voidOnly' && (status.manualVoidProtocol!==1 || !Number.isSafeInteger(status.manualVoidUntil) ||
          status.manualVoidUntil<=createdAtMs))
        return {status:'error',error:'作廢服務未連線，未送出作廢。'};
      if(action==='quote'||body?.adjustment){
        const state=await tx.get(db.collection('shippingDeskPrivate').doc('state'));
        const error=orderError(state.data(),action,body,createdAtMs);
        if(error)return {status:'error',error:error.message};
      }
      tx.create(doc,{requestId:doc.id,action,body,uid,operator,status:'pending',createdAtMs,
        expiresAtMs:createdAtMs+TTL_MS});
      return {status:'pending'};
    });
  };
}
function register(target) {
  const admin=require('firebase-admin');
  target.shippingInvoiceDesk=onCall({region:'asia-east1',cors:['https://danny700808.github.io'],
    timeoutSeconds:20,maxInstances:3},createDesk({db:admin.firestore(),auth:admin.auth()}));
}
module.exports={register,createDesk,validateCommand,orderError,quoteReply};
