'use strict';
const {onCall, HttpsError} = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const {normalizeUser, accountStatus} = require('./employeeAuth');

function pickingList(state) {
  const snapshot = state?.snapshot;
  if (!Array.isArray(snapshot?.orders)) throw new HttpsError('unavailable','出貨主機還沒有提供清單。');
  const orders = [], deskOrders = [];
  let review = 0;
  for (const row of snapshot.orders) {
    if (['shipped','cancelled'].includes(row.stage)) continue;
    const summary = {};
    for (const key of ['orderNo','channel','platform','stage','date','handled','handledAt','handlingAction','handlingChanged','stale','shippingDeadlineAt','shippingDeadlineText','shippingDeadlinePrecision','shippingDeadlineSource','shippingDeadlineVerifiedAt','shippingDeadlineNote','deliveryMethod','carrier','carrierCode']) {
      if (['string','boolean','number'].includes(typeof row[key])) summary[key] = row[key];
    }
    summary.items = (row.items || []).map(item => {
      const raw = row.stage === 'partial' ? item.remaining : item.quantity;
      const quantity = raw != null && /^\d+$/.test(String(raw)) ? Number(raw) : null;
      return {name:String(item.name || '品名待核對'), variant:String(item.variant || ''), sku:String(item.sku || ''), quantity,
        held:Number(item.heldQuantity)>0, image:/^https:\/\//i.test(item.image || '') ? item.image : ''};
    });
    deskOrders.push(summary);
    if (
        (row.handled && !['acquired','arranged'].includes(row.handlingAction))) continue;
    const items = [];
    let uncertain = row.stale || row.handlingChanged || row.stage === 'review';
    for (const item of row.items || []) {
      const raw = row.stage === 'partial' ? item.remaining : item.quantity;
      if (raw == null || !/^\d+$/.test(String(raw)) || Number(item.heldQuantity) > 0 || !item.name) {
        uncertain = true;
        continue;
      }
      if (!Number(raw)) continue;
      items.push({name: String(item.name), variant: String(item.variant || ''), sku: String(item.sku || ''), quantity: Number(raw),
        image: /^https:\/\//i.test(item.image || '') ? item.image : ''});
    }
    if (uncertain || !items.length) { review++; continue; }
    orders.push({number:String(row.orderNo || ''), channel:String(row.channel || row.platform || ''), items});
  }
  return {orders,deskOrders,review,updated:snapshot.updated || null,online: Date.now()-Number(state.agentSeenAt)<90000,
    incomplete:Object.values(snapshot.errors || {}).some(Boolean)};
}
exports.shippingPickingList = onCall({region:'asia-east1', maxInstances:3}, async request => {
  const claims = request.auth?.token;
  if (!claims) throw new HttpsError('unauthenticated','請登入員工帳號。');
  const deny = () => { throw new HttpsError('permission-denied','限已啟用的門市員工及工讀生查看。'); };
  if (claims.employee !== true || !claims.employeeId || !['employees','admins'].includes(claims.sourceCollection) ||
      typeof claims.sourceDocId !== 'string' || !claims.sourceDocId || claims.sourceDocId.includes('/')) deny();
  const db = admin.firestore();
  const record = await db.collection(claims.sourceCollection).doc(claims.sourceDocId).get();
  if (!record.exists) deny();
  const account = {collection:claims.sourceCollection,id:record.id,data:record.data()};
  const user = normalizeUser(account);
  if (!['active','enabled','啟用','是'].includes(accountStatus(account.data)) ||
      user.employeeId !== claims.employeeId || !['parttime','staff','admin'].includes(user.identityType)) deny();
  const [settings,state] = await Promise.all(['config','state'].map(id=>db.doc('shippingDeskPrivate/'+id).get()));
  if (settings.data()?.enabled !== true) throw new HttpsError('unavailable','出貨工作台尚未開放。');
  return pickingList(state.data());
});
exports.pickingList = pickingList;


