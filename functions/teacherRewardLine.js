'use strict';

const {randomUUID, createHash} = require('node:crypto');
const {push} = require('./employeeExtraLine');
const clean = value => String(value ?? '').trim();
const RETRY_WINDOW = 23 * 60 * 60 * 1000;
const CLAIM_MS = 60 * 1000;

function message(row) {
  let note = clean(row.note), student = clean(row.studentName);
  // The existing desktop form stores the selected name before a full-width separator.
  if (row.source === 'admin-manual') {
    const split = note.indexOf('｜');
    if (split > 0 && split < note.length - 1) {
      student = note.slice(0, split).trim();
      note = note.slice(split + 1).trim();
    }
  }
  const name = clean(row.teacherName).replace(/老師$/, '');
  return [
    '🍊 柚子樂器｜獎勵通知', '', name + '老師您好！', '',
    '感謝您的用心教學與支持，本次為您新增一筆獎勵。', '',
    '📅 日期　' + row.date.replaceAll('-', '/'),
    ...(student ? ['👤 學生　' + student] : []),
    '📝 事由　' + note,
    '💰 獎勵　＋' + row.amount.toLocaleString('zh-TW') + ' 元', '',
    '本筆獎勵已計入您 ' + Number(row.date.slice(5, 7)) + ' 月份的薪資。', '',
    '您可至「老師課務入口 → 薪資 → 額外獎金」查看詳細紀錄。', '',
    '感謝您的付出，辛苦了！😊', '', '柚子樂器'
  ].join('\n');
}

function eligible(row, id, teacherId) {
  if (!teacherId || row.teacherId !== teacherId || !row.active || row.id !== id ||
      !Number.isSafeInteger(row.amount) || row.amount <= 0 || !row.rewardLineStatus ||
      !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || row.month !== row.date.slice(0, 7)) return false;
  return (row.type === 'reward' && row.source === 'admin-manual' && id.startsWith('manual-')) ||
    (row.type === 'teacher_bonus' && row.source === 'teacher-bonus-request' && id === 'bonus-' + row.requestId);
}

async function recipient(db, tx, teacherId) {
  const bindings = db.collection('coursePortalTeacherBindings');
  const snap = await tx.get(bindings.where('teacherId', '==', teacherId));
  const active = snap.docs.map(d => d.data()).filter(r => r.status === 'active' && r.lineUserId);
  const targets = new Set(active.map(r => clean(r.lineUserId)));
  if (targets.size > 1) return {status:'conflict'};
  const [to] = targets;
  if (!/^U[0-9a-f]{32}$/i.test(to) || active.some(r => r.active === false ||
      /^(0|false|no|否|disabled|inactive)$/i.test(clean(r.lineNotifyEnabled)) ||
      /^(unbound|revoked|disabled|inactive|pending|已解除|已停用)$/i.test(clean(r.lineBindStatus))))
    return {status:'unbound'};
  const linked = await tx.get(bindings.where('lineUserId', '==', to));
  if (!linked.docs.some(d => d.data().status === 'active' && d.data().teacherId === teacherId) ||
      linked.docs.some(d => d.data().status === 'active' && d.data().teacherId !== teacherId))
    return {status:'conflict'};
  return {to};
}

// Only a committed reward can reach LINE. Keep retry keys and recipient fingerprints
// outside the payroll data returned by the teacher and manager portals.
async function deliver({db, FieldValue, ref, teacherId, send = push}) {
  const trace = db.collection('teacherRewardLineDeliveries').doc(ref.id);
  const stamp = () => FieldValue.serverTimestamp();
  const claim = await db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    if (!row || !eligible(row, ref.id, teacherId)) return {status:'ineligible'};
    const previous = (await tx.get(trace)).data() || {};
    const now = Date.now();
    if (row.rewardLineStatus === 'sent' || previous.status === 'sent') return {status:'sent'};
    if (previous.status === 'sending' && now - previous.started < CLAIM_MS) return {status:'sending'};
    const save = (status, fields = {}) => {
      tx.set(trace, {...previous, ...fields, status, updatedAt:stamp()});
      tx.update(ref, {rewardLineStatus:status});
      return {status};
    };
    if (previous.firstAttempt && now - previous.firstAttempt >= RETRY_WINDOW) return save('review');
    if (row.type === 'teacher_bonus') {
      const approved = (await tx.get(db.collection('coursePortalTeacherBonusRequests').doc(row.requestId))).data();
      if (!approved || approved.status !== 'approved' || approved.teacherId !== teacherId ||
          approved.adjustmentId !== ref.id || approved.approvedAmount !== row.amount) return save('conflict');
    }
    const target = await recipient(db, tx, teacherId);
    if (target.status) return save(target.status);
    const text = message(row);
    const fingerprint = createHash('sha256').update(JSON.stringify([target.to, text])).digest('hex');
    if (previous.fingerprint && previous.fingerprint !== fingerprint) return save('conflict');
    const key = previous.key || randomUUID(), attempt = (previous.attempt || 0) + 1;
    save('sending', {key, fingerprint, attempt, firstAttempt:previous.firstAttempt || now, started:now});
    return {key, attempt, to:target.to, text};
  });
  if (claim.status) return claim.status;
  let status = 'uncertain';
  try {
    const result = await send(claim.to, claim.text, claim.key);
    if (result === 'sent' || result === 'failed') status = result;
  } catch { /* An interrupted push can still have reached LINE. */ }
  return db.runTransaction(async tx => {
    const previous = (await tx.get(trace)).data();
    if (!previous || previous.key !== claim.key) return 'uncertain';
    if (previous.status === 'sent' || (previous.attempt !== claim.attempt && status !== 'sent')) return previous.status;
    tx.update(trace, {status, updatedAt:stamp(), ...(status === 'sent' ? {sentAt:stamp()} : {})});
    tx.update(ref, {rewardLineStatus:status});
    return status;
  });
}

async function notify(options) {
  try { return await deliver(options); }
  catch { return 'uncertain'; } // A delivery outage must never undo or repeat payroll.
}

function label(status) {
  return ({sent:'LINE 已送出', unbound:'老師尚未綁定或未啟用 LINE', conflict:'LINE 綁定或獎勵資料需核對',
    failed:'LINE 未送出', review:'請先向老師確認是否收到，避免重複通知', sending:'LINE 傳送中',
    ineligible:'此筆無法補發', uncertain:'LINE 發送結果待確認'})[status] || 'LINE 待確認';
}

module.exports = {message, notify, label};
