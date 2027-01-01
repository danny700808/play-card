'use strict';

// A packing session can choose billing only for a shipment on the live work list.
// It cannot issue, look up history, reprint, correct, void or return an invoice.
const {isDeepStrictEqual}=require('node:util');
const {validateCommand,orderError,quoteReply}=require('./shippingInvoiceDesk');
const {findName:registry}=require('./invoiceBusinessName');
const {hash}=require('./shippingDeskAccess');
function fail(status,message){throw Object.assign(new Error(message),{status});}
function checkOrder(state,action,body,time){
  const error=orderError(state,action,body,time);
  if(error)fail(error.status,error.message);
}
function reply(row,uid,time){
  if(!row||row.uid!==uid||!['select','detail','quote'].includes(row.action))fail(404,'找不到本次出貨的發票操作。');
  if(!Number.isSafeInteger(row.expiresAtMs)||row.expiresAtMs<=time)
    return {status:'error',error:'已逾時，請先核對原訂單，勿重複送出。'};
  if(row.status==='error')return {status:'error',error:String(row.error||'請核對原訂單。').slice(0,200)};
  if(row.status!=='done')return {status:'pending'};
  if(row.action==='quote')return quoteReply(row.result);
  const allowed=row.action==='select'?['saved','review','version','amount','invoiceTotal','discount','paid']:
    ['state','kind','number','total','paper','printed','message','date'];
  const result={};
  for(const field of allowed){
    const value=row.result?.[field];
    if(['string','number','boolean'].includes(typeof value))result[field]=value;
  }
  if(row.action==='select'&&row.body?.channel==='蝦皮'&&result.saved===true&&typeof row.result?.awaitingTracking==='boolean')
    result.awaitingTracking=row.result.awaitingTracking;
  // Reprints need the final packing rows, never the buyer, author or negotiation notes.
  const edit=row.result?.packingAdjustment;
  if(row.action==='detail'&&row.body?.channel==='蝦皮'&&edit){
    const {original,agreed}=edit;
    if(!Array.isArray(original?.items)||!Array.isArray(agreed?.items)||!agreed.items.length||
       agreed.items.length!==original.items.length||agreed.total!==result.total||
       !(result.state==='accepted'||(result.state==='pending'&&result.printed===true)))
      return {status:'error',error:'原開票明細需核對，請勿重印。'};
    const fields=({id,name,qty,unitPrice})=>({id,name,qty,unitPrice});
    const {amount,discount,freight}=original;
    result.packingAdjustment={
      original:{amount,discount,freight,items:original.items.map(i=>({...fields(i),sku:i.sku}))},
      agreed:{total:agreed.total,items:agreed.items.map(fields)}
    };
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
    if(!['select','detail','result','lookup','quote'].includes(action))fail(403,'包貨工作台僅支援本次出貨的發票選擇與狀態。');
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
