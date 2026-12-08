'use strict';

const {createHash} = require('node:crypto');
const {bindingPatch} = require('./rentalLineBinding');
const clean = value => String(value ?? '').trim();

function createRentalReturn({db, today, nowText, timestamp, createNotificationQueue, normalizePreference}) {
  async function run(data, confirm) {
    const contractId = clean(data.contractId || data.id);
    if (!contractId || contractId.includes('/')) throw Error('請選擇有效的租賃契約。');
    const date = clean(data.returnDate);
    const parsed = new Date(date + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0,10) !== date)
      throw Error('請選擇有效的退租日期。');
    if (date > today()) throw Error('已完成退租的日期請選今天或更早。');
    if (confirm && !data.previewKey) throw Error('請先預覽退租通知，再確認退租。');

    const ref = db.collection('rentalContracts').doc(contractId);
    return db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw Error('找不到這筆租賃契約。');
      const c = snap.data(), status = clean(c.status);
      if (['已退租','returned'].includes(status)) {
        return {alreadyReturned:true, returnDate:c.actualReturnDate || '', returnedAtText:c.returnedAtText || '', queueId:c.returnLineQueueId || '', noticeReason:c.returnLineSkipReason || ''};
      }
      const open = ['租賃中','租用中','已成立','active','待配送 / 待安裝','到期提醒中','續約待確認','續約待付款','退租申請中','退租待安排','待收回'];
      if (['已取消','取消申請','cancelled','已封存','封存','archived'].includes(status) ||
          !(open.includes(status) || c.pendingRenewal?.startDate || c.returnRequest?.status))
        throw Error('這筆契約目前的狀態無法辦理退租。');

      let app;
      if (c.applicationId) app = (await tx.get(db.collection('rentalApplications').doc(c.applicationId))).data();
      const recipient = bindingPatch(c, app).customerLineUserId || '';
      const preference = normalizePreference(c.notificationPreference || c.preferredContactMethod || app?.notificationPreference, c.customerEmail);
      let noticeReason = '';
      if (preference === 'email') noticeReason = '客人選擇只收 Email，此次不傳 LINE。';
      else if (c.applicationId && !app) noticeReason = '找不到原申請單，無法核對 LINE 收件人。';
      else if (!recipient) noticeReason = '客人尚無可用的 LINE 配對。';
      const name = clean(c.customerName || c.partyAName || app?.customerName);
      const equipment = c.rentalType === 'digitalPiano' ? '電鋼琴' : c.rentalType === 'electronicDrum' ? '電子鼓' : '設備';
      const title = '【柚子樂器｜' + equipment + '退租通知】';
      const [year, month, day] = date.split('-');
      const body = (name ? name + ' ' : '') + '您好，您租用的' + equipment + '已於 ' + year + ' 年 ' + Number(month) + ' 月 ' + Number(day) + ' 日完成退租。感謝您的租用！';
      const message = title + '\n' + body;
      const previewKey = createHash('sha256').update(JSON.stringify([contractId,date,message,noticeReason,noticeReason ? '' : recipient])).digest('hex');
      if (!confirm) return {customerName:name, returnDate:date, message, noticeReason, previewKey};
      if (data.previewKey !== previewKey) throw Error('案件或收件資料已變動，請返回重新預覽。');

      const stamp = timestamp(), time = nowText();
      const queueId = noticeReason ? '' : await createNotificationQueue({
        queueId:'rental-return-line-' + contractId, source:'rental-complete-return', channel:'line',
        contractId, targetRole:'customer', targetLineUserId:recipient, targetName:name,
        title, body, lineText:message
      }, tx);
      tx.set(ref, {status:'已退租',actualReturnDate:date,returnedAt:stamp,returnedAtText:time,
        returnLineQueueId:queueId,returnLineSkipReason:noticeReason,returnSource:'admin-direct-return',
        updatedAt:stamp,updatedAtText:time}, {merge:true});
      return {returnDate:date,returnedAtText:time,queueId,noticeReason};
    });
  }

  return {preview:data=>run(data,false),complete:data=>run(data,true)};
}

module.exports = {createRentalReturn};
