'use strict';

const {createHash} = require('node:crypto');

// Existing periods can be unpaid before the first renewal. Offer a quote only.
// A view must never issue a bill, change the period, or create a payment.
function passBalances(periods, requests, student) {
  const result = requests.slice();
  if (!student?.id) return result;
  const open = new Set(['pending_review', 'onsite_pending', 'needs_resubmission', 'payment_due']);
  for (const period of periods) {
    const {id, studentId, subjectId, teacherId, outstandingAmount, periodNo, systemPeriodNo} = period;
    if (!id || studentId !== student.id || !subjectId || !Number.isFinite(outstandingAmount) || outstandingAmount <= 0) continue;
    if (requests.some(r => r.studentId === studentId && open.has(r.status) && (
      r.targetPeriodId === id || (!r.targetPeriodId && r.subjectId === subjectId && r.nextPeriodNo === periodNo)
    ))) continue;
    const key = createHash('sha256').update(JSON.stringify([studentId, id])).digest('hex');
    const requestId = 'balance-' + key;
    if (requests.some(r=>r.id===requestId)) continue;
    result.push({
      id:requestId, studentId, studentName:student.name || '', subjectId, subjectName:period.subjectName || '',
      teacherId:teacherId || '', teacherName:period.teacherName || '', targetPeriodId:id,
      nextPeriodNo:periodNo, nextSystemPeriodNo:systemPeriodNo || periodNo,
      expectedAmount:outstandingAmount, remainingAmount:outstandingAmount, confirmedAmount:0,
      lessonCount:period.lessonCount, status:'payment_due', active:true, trigger:'existing-period'
    });
  }
  return result;
}
function teacherPaymentStates(periods, requests, studentId, teacherId) {
  const own=periods.filter(p=>p.studentId===studentId && p.teacherId===teacherId && p.outstandingAmount>0);
  const active=requests.filter(r=>r.studentId===studentId && (!r.teacherId || r.teacherId===teacherId) &&
    r.active!==false && ['pending_review','onsite_pending'].includes(r.status));
  return new Map(require('./tuitionCheckout').optionsFor(own,active,{id:studentId})
    .filter(row=>row.targetPeriodId && ['pending_review','onsite_pending'].includes(row.status))
    .map(row=>[row.targetPeriodId,row.status]));
}
module.exports={passBalances,teacherPaymentStates};
