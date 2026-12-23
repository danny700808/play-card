'use strict';

// A stamp on an old paper pass is evidence for a manager, never a new sale.
// Only persist a decision on the original period. Do not create a transaction,
// receipt, attendance record, payment notification, or payroll adjustment.
const {cents} = require('./courseTuitionLedger');
const {matches} = require('./tuitionCheckout');
function fail(message) {
  const {HttpsError} = require('firebase-functions/v2/https');
  throw new HttpsError('failed-precondition', message);
}
const dateOK = (date, today) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  date >= '1900-01-01' && date <= today && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date;
const active = row => row && row.active !== false;
const normalized = p => ({...p,id:p.id || p.sourceId || p._id || p.__id,periodNo:Number(p.periodNo || p.period || 0)});
function linked(r, p) {
  if (r.studentId !== p.studentId) return false;
  if (r.formalPeriodId === p.id || r.items?.some(i => i.periodId === p.id)) return true;
  if (r.checkoutVersion === 1) return false;
  if (!r.targetPeriodId && r.teacherId && p.teacherId && r.teacherId!==p.teacherId) return false;
  return matches(r,p);
}
function protectedRequests(periods) {
  const protectedByStudent = new Map();
  for (const p of periods) if (p.passPayment) {
    if (!protectedByStudent.has(p.studentId)) protectedByStudent.set(p.studentId,[]);
    protectedByStudent.get(p.studentId).push(normalized(p));
  }
  return r => protectedByStudent.get(r.studentId)?.some(p => linked(r,p)) ?? false;
}

// A pending review must remain visibly unsettled, with no actionable
// bank-transfer or checkout button, even if there was never a renewal bill.
function publicRequests(periods, requests) {
  const blocked = protectedRequests(periods);
  const rows = requests.filter(r => !blocked(r));
  for (const period of periods) {
    if (period.passPayment?.status !== 'pending') continue;
    const p = normalized(period);
    rows.push({
      id:'pass-review-'+p.id,active:true,status:'pending_review',targetPeriodId:p.id,
      studentId:p.studentId,subjectId:p.subjectId,teacherId:p.teacherId,subjectName:p.subjectName || '',
      nextPeriodNo:p.periodNo,nextSystemPeriodNo:p.systemPeriodNo || p.periodNo,
      expectedAmount:p.passPayment.amount,remainingAmount:p.passPayment.amount
    });
  }
  return rows;
}

// For the read-only student / teacher pass only. The money ledger and the
// receipt generator continue to see just the original financial transactions.
function passTransactions(period) {
  const rows = (period.transactions || []).filter(t => active(t) && (!t.status || t.status === 'confirmed'));
  const mark = period.passPayment;
  if (mark?.status === 'approved' && !rows.some(t => t.type !== 'refund' && Number(t.amount)>0)) {
    return [...rows,{date:mark.paidDate,type:'historical',amount:mark.amount}];
  }
  return rows;
}

async function prepare(tx, input, services) {
  const {db,FieldValue,today,versionRef,assertScheduleWritable,studentPaymentLedger,sourceId,
    eventTeacherId,eventSubjectId,tuitionNetExpectedAmount,tuitionBasePaidAmount,tuitionPeriodUsableIdentity,
    periods,requests,receipts,resolveTeacher} = services;
  const {action,teacherId,studentId,periodId,subjectId,requestId,amount,paidDate,managerId} = input;
  // A reviewed report already has its own pending record and manager decision.
  const restore=action==='restore'&&!!managerId;
  if ((!restore&&!['submit','approve','release'].includes(action)) ||
      [teacherId,studentId,periodId,requestId].some(v=>typeof v!=='string'||!v.trim()||v.includes('/')||v.length>200))
    fail('請重新選擇學生與期別。');
  const periodRef = db.collection(periods).doc(periodId);
  const version = await tx.get(versionRef);
  assertScheduleWritable(version);
  const current = await tx.get(periodRef);
  const prior = current.data()?.passPayment;
  if ((current.exists && current.data().studentId!==studentId) ||
      (prior && (prior.requestId!==requestId || prior.teacherId!==teacherId || prior.status!=='pending')) ||
      (restore?!!prior:action!=='submit' && !prior)) fail('本期補登申請已變動，請重新整理。');

  // Returning an application must remain possible if the source changed
  // after submission. Never release another application's hold.
  const bumpVersion = () => tx.set(versionRef,{version:FieldValue.increment(1),
    updatedAt:FieldValue.serverTimestamp(),updatedBy:'pass-reconciliation'},{merge:true});
  if (action==='release') return {amount:prior.amount,subjectId:prior.subjectId,apply(){
    tx.update(periodRef,{passPayment:FieldValue.delete()});
    bumpVersion();
  }};
  if (!(restore&&input.unknown===true&&paidDate==='')&&!dateOK(paidDate,today)) fail('請填寫正確的原繳費日期，不能晚於今天。');
  const ledger = await studentPaymentLedger(tx,studentId);
  const period = ledger.find(p=>sourceId(p)===periodId);
  const group = (await tx.get(db.collection('coursePortalStudentGroups').doc(studentId))).data();
  if (!period || !tuitionPeriodUsableIdentity(period) ||
      (group && group.active!==false && group.hiddenPeriodIds?.includes(periodId)) ||
      !subjectId || eventSubjectId(period)!==subjectId ||
      (eventTeacherId(period) || await resolveTeacher(tx,period))!==teacherId)
    fail('原期別、學生或授課老師不符，請重新核對。');
  const net = tuitionNetExpectedAmount(period);
  if (!(net>0) || !Number.isFinite(amount) || cents(net)!==cents(amount) ||
      (prior && (prior.subjectId!==subjectId || prior.amount!==amount)) ||
      (action==='approve' && (prior.paidDate!==paidDate || !managerId)))
    fail('本期金額或原繳費日期已變更，請重新核對。');
  if (tuitionBasePaidAmount(period)!==0 ||
      (period.transactions || []).some(t=>active(t) && (!t.status || t.status==='confirmed') && Number(t.amount || t.paidAmount || t.receivedAmount)>0))
    fail('本期已有繳費或退款紀錄，請先核對帳務。');
  const bills = await tx.get(db.collection(requests).where('studentId','==',studentId));
  const related = bills.docs.filter(d=>active(d.data()) && linked(d.data(),normalized(period)));
  if (related.some(d=>['pending_review','onsite_pending','checkout_pending','confirmed','externally_settled'].includes(d.data().status) ||
      Number(d.data().confirmedAmount)>0))
    fail('本期已有繳費或匯款待確認，請先處理原繳費資料。');
  const issued = (await tx.get(db.collection(receipts).where('periodId','==',periodId))).docs
    .filter(d=>active(d.data()) && d.data().status==='issued');
  const receipt = issued[0]?.data();
  if (issued.length>1 || (receipt && (receipt.studentId!==studentId || receipt.paymentDate!==paidDate || cents(receipt.amount)!==cents(amount))))
    fail('原收據和補登資料不符，請先查核。');
  const approved = action==='approve'||restore;
  const stamp = FieldValue.serverTimestamp();
  const mark = {requestId,teacherId,subjectId,amount,paidDate,status:approved?'approved':'pending',
    ...(approved?{managerId,approvedAt:stamp}:{}),receiptId:issued[0]?.id || ''};
  return {amount,subjectId,apply(){
    tx.set(periodRef,{id:periodId,studentId,passPayment:mark,
      ...(!current.exists?{passMirrorOverlay:true}:{})},{merge:true});
    if (approved) {
      for (const d of related) {
        if (['payment_due','needs_resubmission'].includes(d.data().status) && !d.data().checkoutVersion)
          tx.update(d.ref,{active:false,status:'externally_settled',settledByPassRequest:requestId,updatedAt:stamp});
      }
    }
    bumpVersion();
  }};
}
module.exports={prepare,protectedRequests,publicRequests,passTransactions};
