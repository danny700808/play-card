'use strict';

const clean = value => String(value == null ? '' : value).trim();
function recipientFields(row = {}) {
  const line = clean(row.targetLineUserId || row.lineUserId);
  const email = clean(row.targetEmail || row.email || row.emailNormalized);
  return { channel: line ? 'line' : 'email', targetLineUserId: line,
    targetEmail: email, emailFallbackEnabled: Boolean(line && email) };
}
function notificationRecipientKey(row = {}) {
  const fields = recipientFields(row);
  return fields.targetLineUserId || fields.targetEmail.toLowerCase();
}
function fallbackEmail(row, error) {
  // A network timeout is an uncertain result: do not duplicate it by email.
  if (!row.emailFallbackEnabled || !clean(row.targetEmail) || !error || !error.lineRejected) return null;
  const body = clean(row.body || row.message || row.text);
  const image = clean(row.lineImageUrl);
  return { ...row, channel: 'email', emailFallbackEnabled: false,
    body: ['本次 LINE 通知未能成功送達，因此改以 Email 通知您。此變更僅適用於本次通知，後續仍會優先使用 LINE。', body, image ? `收據：${image}` : ''].filter(Boolean).join('\n\n'),
    text: '', message: '', lineText: '', lineMessage: '', lineBody: '', htmlBody: '', html: '', status: '待發送' };
}
// Only a teacher invitation explicitly redeemed with both channels opts into
// simultaneous delivery. Legacy LINE accounts retain their fallback policy.
async function prepareStudentDelivery(db,row,queueId,stamp) {
  if (row.source==='course-portal' && row.pilotReceiptBindingId) {
    const [ref,receipt]=await Promise.all([
      db.collection('coursePortalStudentBindings').doc(row.pilotReceiptBindingId).get(),
      db.collection('coursePortalTuitionReceipts').doc(row.tuitionReceiptId).get()
    ]);
    const b=ref.data(), r=receipt.data();
    if(!r?.active || r.status!=='issued' || r.renderStatus!=='ready' || r.studentId!==row.studentId ||
       !r.imageUrl || r.imageUrl!==row.lineImageUrl || b?.status!=='active' || b.studentId!==row.studentId ||
       b.approvalStatus && b.approvalStatus!=='approved' ||
       row.targetLineUserId && row.targetLineUserId!==b.lineUserId ||
       row.targetEmail && clean(b.email||b.emailNormalized).toLowerCase()!==row.targetEmail.toLowerCase())return null;
  }
  // A retry may run after the lesson was corrected or the account unbound.
  if (row.source==='course-portal' && row.lessonFeedbackId) {
    const teacher=row.targetRole==='teacher';
    const [ticketSnap,bindingSnap]=await Promise.all([
      db.collection('coursePortalLessonFeedback').doc(row.lessonFeedbackId).get(),
      db.collection(teacher?'coursePortalTeacherBindings':'coursePortalStudentBindings').doc(row.lessonBindingId).get()
    ]);
    const ticket=ticketSnap.data(),b=bindingSnap.data();
    if(!ticket || ticket.version!==row.lessonFeedbackVersion || b?.status!=='active' ||
       b.approvalStatus && b.approvalStatus!=='approved' ||
       (teacher ? b.teacherId!==row.teacherId || ticket.teacherId!==row.teacherId :
        b.studentId!==row.studentId || ticket.studentId!==row.studentId) ||
       row.targetLineUserId && row.targetLineUserId!==b.lineUserId ||
       row.targetEmail && clean(b.email||b.emailNormalized).toLowerCase()!==row.targetEmail.toLowerCase())return null;
  }
  if (row.source !== 'course-portal' || !row.studentId || !row.targetEmail) return row;
  const isCopy = row.channel === 'email' && row.dualBindingId;
  if (!isCopy && (row.channel !== 'line' || !row.targetLineUserId)) return row;
  const hash = require('node:crypto').createHash('sha256');
  const bindingId = isCopy ? row.dualBindingId : hash.update(row.studentId+'|'+row.targetLineUserId).digest('hex');
  if (!/^[a-f0-9]{64}$/.test(bindingId)) return isCopy ? null : row;
  const binding = (await db.collection('coursePortalStudentBindings').doc(bindingId).get()).data();
  const eligible = binding?.inviteMode === 'both' && binding.status === 'active' &&
    binding.approvalStatus === 'approved' && binding.studentId === row.studentId &&
    binding.emailVerified && binding.emailNormalized === clean(row.targetEmail).toLowerCase() &&
    (isCopy ? binding.teacherInviteId === row.dualInvitationId : binding.lineUserId === row.targetLineUserId);
  if (isCopy) return eligible ? row : null;
  if (!eligible) return row;
  const id = queueId+'-student-email';
  try {
    await db.collection('notificationQueue').doc(id).create({
      ...row,queueId:id,channel:'email',targetLineUserId:'',emailFallbackEnabled:false,
      dualBindingId:bindingId,dualInvitationId:binding.teacherInviteId,
      status:'待發送',createdAt:stamp,attemptCount:0
    });
  } catch (error) {
    if (String(error.code)!=='6' && error.code!=='already-exists') throw error;
  }
  return {...row,emailFallbackEnabled:false};
}
module.exports = { recipientFields, notificationRecipientKey, fallbackEmail, prepareStudentDelivery };
