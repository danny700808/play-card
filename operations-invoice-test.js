/* Loaded only by the loopback test counter. All POS reads/writes use the local emulator. */
(function () {
  'use strict';
  if (location.origin !== 'http://127.0.0.1:18791') return;
  const app = firebase.initializeApp({ projectId:'demo-youzi-pos-invoice', apiKey:'demo', appId:'1:1:web:test' }, 'invoice-test');
  const db = app.firestore();
  db.useEmulator('127.0.0.1',18792,{mockUserToken:{sub:'test-counter'}});
  function buyer(value) {
    const id = String(value || '').trim();
    if (id && !/^\d{8}$/.test(id)) throw Error('測試買方統編須為八碼');
    return id || '0000000000';
  }
  function initial(value,total,name,carrier,donation) {
    if (!Number.isSafeInteger(total) || total <= 0) throw Error('測試開票金額必須是正整數');
    return {invoiceTestPending:true,testInvoice:{revision:1,action:'issue',state:'pending',buyer:buyer(value),buyerName:name||(value?"測試買受人":"測試消費者"),...window.YouziPosInvoice.delivery(carrier,donation,value),history:[]}};
  }
  function available(sale) {
    if (!sale.testInvoice || sale.testInvoice.state!=='accepted' || sale.invoiceTestPending)
      throw Error('請先確認原發票已收到平台成功回覆');
  }
  function allowance(sale,items,refund,returnId) {
    available(sale);
    if (!Number.isSafeInteger(refund) || refund<=0) throw Error('請核對實退金額後再開折讓');
    return {invoiceTestPending:true,testInvoice:{...sale.testInvoice,revision:sale.testInvoice.revision+1,
      action:'allowance',state:'pending',returnId,items,refund}};
  }
  async function correct(id,revision,value,reason) {
    if (!reason.trim()) throw Error('請填重開原因');
    const ref=db.collection('opsStoreSales').doc(id);
    await db.runTransaction(async tx=>{
      const sale=(await tx.get(ref)).data();
      available(sale);
      if (sale.testInvoice.revision!==revision || sale.returnedAmount>0) throw Error('單據已有異動，請重新查看');
      tx.update(ref,{invoiceTestPending:true,testInvoice:{...sale.testInvoice,revision:revision+1,action:'cancel',
        state:'pending',reason:reason.trim(),newBuyer:buyer(value)}});
    });
  }
  window.YouziInvoiceTest={db,initial,allowance,correct};
})();
