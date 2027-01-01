'use strict';

// A packing session can choose billing only for a shipment on the live work list.
// It cannot issue, look up history, reprint, correct, void or return an invoice.
const {isDeepStrictEqual}=require('node:util');
const {validateCommand}=require('./shippingInvoiceDesk');
const {findName:registry}=require('./invoiceBusinessName');
const {hash}=require('./shippingDeskAccess');
function fail(status,message){throw Object.assign(new Error(message),{status});}
function checkOrder(state,action,body,time){
  if(!Number.isFinite(state?.agentSeenAt)||time-state.agentSeenAt>=90000)
    fail(503,'出貨主機未連線，請稍後再試。');
  const rows=(state.snapshot?.orders||[]).filter(r=>r.key===body.key);
  const row=rows[0];
  if(rows.length!==1||row.platform!=='EasyStore'||row.orderNo!==body.orderNo||
     row.channel!==body.channel||row.stale||row.handlingChanged||['cancelled','review'].includes(row.stage))
    fail(409,'這筆訂單已變更，請重新讀取出貨清單。');
  const done=!!row.handled||Number(row.printCount)>0||row.recentWebsitePrint||
    ['printed','print_requested','processed','shipped'].includes(row.handlingAction);
  if(action==='detail'){
    if(!done)fail(409,'只可查詢清單內已處理訂單的開票結果。');
  }else if(done||row.stage!=='pending'){
    fail(409,'這筆訂單已處理或狀態改變，請先查看最新紀錄，勿重複送印。');
  }
}
function reply(row,uid,time){
  if(!row||row.uid!==uid||!['select','detail'].includes(row.action))fail(404,'找不到本次出貨的發票操作。');
  if(!Number.isSafeInteger(row.expiresAtMs)||row.expiresAtMs<=time)
    return {status:'error',error:'已逾時，請先核對原訂單，勿重複送出。'};
  if(row.status==='error')return {status:'error',error:String(row.error||'請核對原訂單。').slice(0,200)};
  if(row.status!=='done')return {status:'pending'};
  const allowed=row.action==='select'?['saved','review','version','amount','discount','paid']:
    ['state','kind','number','total','paper','printed','message','date'];
  const result={};
  for(const field of allowed){
    const value=row.result?.[field];
    if(['string','number','boolean'].includes(typeof value))result[field]=value;
  }
  return {status:'done',result};
}
function createPackingInvoice({db,access,now=Date.now,findName=registry}){
  const state=db.collection('shippingDeskPrivate').doc('state');
  const config=db.collection('opsSettings').doc('posInvoiceTransport');
  const queue=db.collection('shippingInvoiceDeskRequests');
  return async (token,cmd)=>{
    const owner=await access.session(token);
    if(owner.scope!=='packing'||owner.desktop!==true||owner.source==='system')
      fail(403,'請重新登入電腦版包貨工作台。');
    const {action,requestId,body}=cmd||{};
    if(!['select','detail','result','lookup'].includes(action))fail(403,'包貨工作台僅支援本次出貨的發票選擇與狀態。');
    if(action==='lookup'){
      if(!/^(?!00000000)\d{8}$/.test(cmd.ban)||typeof cmd.ban!=='string')fail(400,'請核對 8 碼統編。');
      if(!body||typeof body!=='object'||!['蝦皮','官網'].includes(body.channel)||!/^EasyStore:\d{1,30}$/.test(body.key)||!body.orderNo)
        fail(400,'請先選擇出貨訂單。');
      checkOrder((await state.get()).data(),action,body,now());
      const found=await findName(cmd.ban);
      if(!found)fail(404,'查無資料，請確認統編或輸入抬頭。');
      return {ban:found.ban,name:found.name};
    }
    try{validateCommand(cmd);}catch(e){fail(400,e.message);}
    if(body&&(body.number!==undefined||body.revision!==undefined||
       (action!=='select'&&body.version!==undefined)))fail(400,'請核對出貨資料。');
    const uid='packing-'+hash('shipping-invoice:'+owner.id);
    const doc=queue.doc(requestId.toLowerCase());
    if(action==='result')return reply((await doc.get()).data(),uid,now());
    return db.runTransaction(async tx=>{
      const old=(await tx.get(doc)).data();
      if(old){
        const result=reply(old,uid,now());
        if(old.action!==action||!isDeepStrictEqual(old.body,body))fail(409,'同一次出貨不可變更發票選擇。');
        return result;
      }
      const [host,settings]=await Promise.all([tx.get(state),tx.get(config)]);
      const createdAtMs=now(),cfg=settings.data();
      checkOrder(host.data(),action,body,createdAtMs);
      if(cfg?.shippingDeskEnabled!==true||!Number.isSafeInteger(cfg.shippingDeskAvailableUntil)||
         cfg.shippingDeskAvailableUntil<=createdAtMs)fail(503,'開票主機未連線，尚未取單或送印。');
      tx.create(doc,{requestId:doc.id,action,body,uid,operator:'包貨工作台-'+uid.slice(8,28),
        status:'pending',createdAtMs,expiresAtMs:createdAtMs+120000});
      return {status:'pending'};
    });
  };
}
module.exports={createPackingInvoice};
