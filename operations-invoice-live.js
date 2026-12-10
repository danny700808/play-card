/* Production POS adapter. Uses the signed-in operations database and the original sale. */
(function (global) {
  'use strict';
  const readyDocument = db => db.collection('opsSettings').doc('posInvoiceTransport');
  function ready(config) {
    return config?.environment === 'production' && config.enabled === true &&
      Number(config.availableUntil) > Date.now();
  }
  function buyerFields(id, name) {
    id = String(id || '').trim();
    name = String(name || '').trim();
    if (id && !/^\d{8}$/.test(id)) throw Error('買方統編須為八碼');
    if (id && (!name || name.length > 60)) throw Error('請填寫買方完整名稱（最多 60 字）');
    return {buyer:id || '0000000000', buyerName:id ? name : '消費者'};
  }
  function delivery(carrier, donation, buyer) {
    carrier=String(carrier||'').trim().toUpperCase();
    donation=String(donation||'').trim();
    if(carrier&&!/^(?:\/[A-Z0-9.+-]{7}|[A-Z]{2}[0-9]{14})$/.test(carrier))throw Error('請核對手機條碼或自然人憑證條碼');
    if(donation&&(buyer&&buyer!=='0000000000'||!/^\d{3,8}$/.test(donation)))throw Error('請核對買方身分與捐贈碼');
    return {carrier,donation};
  }
  function initial(id, name, amount, carrier, donation) {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw Error('請核對發票金額');
    return {invoicePending:true, posInvoice:{...buyerFields(id,name), ...delivery(carrier,donation,id), environment:'production',
      action:'issue', state:'pending', revision:1, history:[]}};
  }
  function accepted(sale) {
    const inv = sale.posInvoice;
    if (!inv || inv.environment !== 'production' || inv.state !== 'accepted' || sale.invoicePending)
      throw Error('請先核對原單的財政部回執');
    return inv;
  }
  function correction(sale, revision, id, name, reason) {
    const inv = accepted(sale);
    if (inv.revision !== revision || sale.returnedAmount > 0) throw Error('原單已有異動，請重新開啟');
    const next = buyerFields(id,name);
    delivery(inv.carrier,inv.donation,id);
    if (!String(reason || '').trim()) throw Error('請填寫更正原因');
    return {invoicePending:true, posInvoice:{...inv, action:'cancel',state:'pending',
      revision:revision+1,newBuyer:next.buyer,newBuyerName:next.buyerName,reason:reason.trim()}};
  }
  function allowance(sale, items, refund, returnId) {
    const inv = accepted(sale);
    if (!Number.isSafeInteger(refund) || refund <= 0) throw Error('請核對實退金額');
    return {invoicePending:true, posInvoice:{...inv, action:'allowance',state:'pending',
      revision:inv.revision+1,items,refund,returnId}};
  }
  async function requireReady(transaction,db) {
    const status = await transaction.get(readyDocument(db));
    if (!status.exists || !ready(status.data())) throw Error('正式開票服務尚未啟用或已離線，這次結帳未送出。');
  }
  global.YouziPosInvoice = {delivery,readyDocument,ready,initial,accepted,correction,allowance,requireReady};
})(window);
