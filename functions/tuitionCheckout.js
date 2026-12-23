'use strict';

const {recipientFields, notificationRecipientKey} = require('./portalNotificationPolicy');
const pending = r => r.active !== false && ['pending_review','onsite_pending'].includes(r.status);
const money = n => 'NT$' + Number(n).toLocaleString('zh-TW');
const periodLabel = item => '第 ' + item.number + ' 期';
function description(row, detail=false) {
  const parts = row.items.map(i => periodLabel(i) + (detail ? ' ' + money(i.amount) : ''));
  if (row.prepayCount) parts.push('預繳 ' + row.prepayCount + ' 期' + (detail ? ' ' + money(row.prepayCount*row.prepayUnit-(row.soloCreditApplied||0)) : ''));
  if (row.soloCreditApplied) parts.push('已折抵 '+money(row.soloCreditApplied));
  return parts.join('、');
}
function matches(r,p) {
  if (r.checkoutVersion === 1) return r.items.some(i=>i.periodId===p.id);
  return r.targetPeriodId ? r.targetPeriodId===p.id : r.subjectId===p.subjectId && +r.nextPeriodNo===+p.periodNo;
}
function optionsFor(periods, requests, student) {
  const own = requests.filter(r=>r.studentId===student.id && r.active!==false);
  const result = [];
  for (const subjectId of new Set(periods.map(p=>p.subjectId).filter(Boolean))) {
    const group = periods.filter(p=>p.studentId===student.id && p.subjectId===subjectId)
      .sort((a,b)=>a.periodNo-b.periodNo || a.id.localeCompare(b.id));
    const source = group.at(-1);
    if (!source) continue;
    const base = {studentId:student.id,studentName:student.name,subjectId,subjectName:source.subjectName,teacherName:source.teacherName,teacherId:source.teacherId};
    const open = own.filter(r=>r.subjectId===subjectId && pending(r));
    for (const p of group.filter(p=>p.outstandingAmount>0)) {
      const current = open.find(r=>matches(r,p));
      const retry = own.find(r=>r.status==='needs_resubmission' && matches(r,p));
      result.push({...base,id:'term-'+p.id,targetPeriodId:p.id,nextPeriodNo:p.periodNo,
        nextSystemPeriodNo:p.systemPeriodNo||p.periodNo,remainingAmount:p.outstandingAmount,
        expectedAmount:p.outstandingAmount,status:current?.status||retry?.status||'payment_due',
        reviewNote:retry?.reviewNote||''});
    }
    const renewing = r=>r.checkoutVersion ? r.prepayCount>0 : !r.targetPeriodId && !group.some(p=>matches(r,p));
    const hold = open.find(renewing);
    const retry = own.find(r=>r.subjectId===subjectId && r.status==='needs_resubmission' && renewing(r));
    if (source.expectedAmount>0 || hold) result.push({...base,id:'advance-'+source.id,prepaySourceId:source.id,
      expectedAmount:source.soloBaseNetAmount ?? source.expectedAmount,
      remainingAmount:(source.soloBaseNetAmount ?? source.expectedAmount)-(source.soloCreditForwarded?0:source.soloCredit||0),
      ...(source.soloCredit && !source.soloCreditForwarded ? {soloCreditApplied:source.soloCredit} : {}),
      prepayCount:hold?.prepayCount||retry?.prepayCount||1,
      status:hold?.status||retry?.status||'payment_due',reviewNote:retry?.reviewNote||''});
  }
  return result;
}

function validateCart(input, choices, fail) {
  const {periodIds,prepayCount,studentId,subjectId,expectedAmount}=input;
  if (!Array.isArray(periodIds) || new Set(periodIds).size!==periodIds.length ||
      !Number.isSafeInteger(prepayCount) || prepayCount<0 || !Number.isSafeInteger(expectedAmount) ||
      expectedAmount<=0 || periodIds.length+prepayCount>100 || periodIds.length+prepayCount===0) fail();
  // Pending transfers are still balances until approved. A different subject
  // must be settled separately, since a checkout covers one course only.
  if (prepayCount && choices.some(r=>r.studentId===studentId && r.targetPeriodId &&
      (r.subjectId!==subjectId || pending(r) || !periodIds.includes(r.targetPeriodId)))) fail();
  const available=choices.filter(r=>r.studentId===studentId && r.subjectId===subjectId &&
    ['payment_due','needs_resubmission'].includes(r.status));
  const items=periodIds.map(id=>{
    const r=available.find(o=>o.targetPeriodId===id && id);
    if (!r) fail();
    return {periodId:id,number:r.nextSystemPeriodNo,amount:r.remainingAmount};
  });
  const plan=available.find(o=>o.prepaySourceId);
  if (prepayCount && (!plan || plan.prepaySourceId!==input.prepaySourceId)) fail();
  const prepayUnit=prepayCount ? plan.expectedAmount : 0;
  const credit=prepayCount ? plan.soloCreditApplied||0 : 0;
  if (items.reduce((s,i)=>s+i.amount,0)+prepayUnit*prepayCount-credit!==expectedAmount) fail();
  const {studentName,subjectName,teacherId,teacherName}=plan||available[0];
  return {studentId,subjectId,studentName,subjectName,teacherId,teacherName,items,expectedAmount,prepayCount,
    ...(credit ? {soloCreditApplied:credit} : {}),
    prepayUnit,prepaySourceId:prepayCount?plan.prepaySourceId:''};
}

function receiptMessage(studentName, receiptDate) {
  const [,month,day]=receiptDate.split('-').map(Number);
  return ['【柚子樂器｜學費收據】','已收到'+studentName+' '+month+' 月 '+day+' 日繳交的學費。','收據如附圖，請留存。'].join('\n');
}
function receiptRecipient(target,studentId) {
  return target.studentId===studentId && target.status==='active' &&
    (!target.approvalStatus || target.approvalStatus==='approved') &&
    !!notificationRecipientKey(target);
}

function message(row, state, base, stamp, note) {
  const name=(row.studentName||'您')+'您好，';
  const course=(row.subjectName||'課程')+'｜'+description(row);
  const url=base+'/student-course-portal.html?studentId='+encodeURIComponent(row.studentId);
  const lines=state==='submitted'
    ? [name+'已收到您的匯款資料，正在核對中。',course,'回報金額 '+money(row.expectedAmount),'確認入帳後，會再通知您並附上收據。']
    : state==='confirmed'
      ? [name+'您的學費已確認入帳。',course,'入帳金額 '+money(row.expectedAmount)+'（銀行轉帳）','確認時間 '+stamp,'收據如附圖，請留存。']
      : [name+'您的匯款資料需要重新確認。',course,'原因：'+note,'請重新回報匯款資料。'];
  return lines.concat('查看數位上課證',url).join('\n');
}

// Persist the payment decision and all notices together, even on transaction retries.
function enqueue(tx, db, bindings, row, state, base, stamp, time, receipt={}, note='') {
  const brief=state==='confirmed' && receipt.pilot;
  const body=brief?receiptMessage(row.studentName,receipt.paymentDate):message(row,state,base,stamp,note);
  const seen=new Set();
  const title=brief?'學費收據':{submitted:'匯款資料已收到',confirmed:'學費已確認入帳',rejected:'請重新回報匯款'}[state];
  function add(id,fields) {
    tx.create(db.collection('notificationQueue').doc(id),{queueId:id,source:'course-portal',status:'待發送',
      channel:'line',createdAt:time,createdAtText:stamp,studentId:row.studentId,
      ...(receipt.desk?{tuitionTransactionId:receipt.transactionId}:{tuitionPaymentRequestId:row.id}),...fields});
  }
  for (const doc of bindings) {
    const target=doc.data();
    const key=notificationRecipientKey(target);
    if (brief && (!receipt.imageUrl || !receiptRecipient(target,row.studentId))) continue;
    if (target.studentId!==row.studentId || target.status!=='active' || !key || seen.has(key)) continue;
    seen.add(key);
    add('course-tuition-'+(receipt.queueKey||row.id)+'-'+state+'-'+doc.id,{...recipientFields(target),
      ...(brief?{pilotReceiptBindingId:doc.id}:{}),
      eventCode:receipt.desk?'tuition_desk_confirmed':'tuition_transfer_'+state,targetName:row.studentName,title,body,text:body,message:body,lineText:body,
      tuitionReceiptId:receipt.id||'',lineImageUrl:receipt.imageUrl||'',linePreviewImageUrl:receipt.imageUrl||''});
  }
  if (state==='submitted') {
    const adminBody=[row.studentName+' · '+row.subjectName,description(row,true),'合計 '+money(row.expectedAmount),
      '匯款 '+row.transferDate+' '+row.transferTime+' · '+row.payerName+' · 末五碼 '+row.transferLast5,
      base+'/course-portal-admin.html'].join('\n');
    add('course-tuition-manager-'+row.id,{eventCode:'tuition_payment_submitted',target:'admin',targetRole:'admin',
      targetEmployeeId:'PRIMARY_MANAGER_LINE',targetName:'柚子樂器主管',title:'學生學費待確認',
      body:adminBody,text:adminBody,message:adminBody});
  }
  return seen.size;
}

module.exports={optionsFor,validateCart,description,matches,pending,enqueue,message,receiptMessage,receiptRecipient};
