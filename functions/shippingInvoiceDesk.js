'use strict';

// A packing PIN grants no fiscal access. This top-level queue is deliberately
// outside opsSettings/**, which is writable by legacy manager clients.
const { isDeepStrictEqual } = require('node:util');
const { HttpsError, onCall } = require('firebase-functions/v2/https');
const { createManagerAccess } = require('./managerAccess');
const TTL_MS = 120000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fields = {
  detail: [], select: ['kind','buyer','title'], reprint: ['confirm'], retry: ['confirm'],
  correct: ['buyer','title','reason','evidence','paperRecovered','neverDelivered','queueClear','consent','unreported'],
  return: ['quantities','ref','reason','evidence','consent','refund'],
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
function validateCommand(data) {
  keys(data,['requestId','action','body']);
  if (Buffer.byteLength(JSON.stringify(data),'utf8')>16384) invalid('資料過大，請核對後再送出。');
  text(data.requestId,36,UUID);
  const {action,body}=data;
  if (action==='result') {
    if (body!==undefined) keys(body,[]);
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
  keys(body,['key','orderNo','channel','number','revision','version',...fields[action]]);
  text(body.key,40,/^EasyStore:\d{1,30}$/);
  if (!['蝦皮','官網'].includes(body.channel)) invalid('僅適用蝦皮或官網訂單。');
  text(body.orderNo,31,body.channel==='蝦皮'?/^[0-9A-Z]{14}$/:/^#\d{1,30}$/);
  if (body.version!==undefined) text(body.version,160);
  if (body.number!==undefined) text(body.number,10,/^[A-Z]{2}\d{8}$/);
  if (body.revision!==undefined && (!Number.isSafeInteger(body.revision)||body.revision<1)) invalid();
  if (['return','correct','retry','reprint'].includes(action) && (!body.number || !body.revision))
    invalid('請先更新原發票號碼與狀態。');
  if (action==='select') {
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
    if (!Array.isArray(body.quantities) || body.quantities.length>999 ||
        !body.quantities.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=999999999) ||
        !body.quantities.some(n=>n>0) || !Number.isSafeInteger(body.refund) ||
        body.refund<1 || body.refund>999999999) invalid('請核對退貨數量與金額。');
  }
}
function answer(row,uid,now) {
  if (!row || row.uid!==uid) throw new HttpsError('not-found','找不到本次發票操作。');
  if (!Number.isSafeInteger(row.expiresAtMs)||row.expiresAtMs<=now)
    return {status:'error',error:'本次查詢已逾時，請重新查詢發票狀態，請勿重複送出。'};
  if (row.status==='done') return {status:'done',result:row.result??null};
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
module.exports={register,createDesk,validateCommand};
