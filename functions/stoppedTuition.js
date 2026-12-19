'use strict';
const {isApprovedActiveBinding}=require('./courseLoginPolicy');
const {createHash}=require('node:crypto');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const codeFor=id=>digest(['stopped',id]).slice(0,14);
const clean=x=>String(x||'').trim();

function review(row, {today, monthAfter, bindings, messages, payments, notices, periodIds, dates}) {
  const code=codeFor(row.id);
  const targets=new Set();
  for (const binding of bindings) {
    if (binding.studentId!==row.studentId || binding.status!=='active' ||
        !isApprovedActiveBinding(binding) || binding.reminderPayment===false) continue;
    const line=clean(binding.lineUserId);
    if (line) targets.add(line);
  }
  const report=messages.filter(m=>m.studentId===row.studentId && m.status==='pending' &&
    m.topic==='學費與繳款' && clean(m.body).startsWith('【停課繳費 '+code+'】'))
    .sort((a,b)=>Number(b.sentAt)-Number(a.sentAt))[0];
  const pending=payments.some(p=>p.studentId===row.studentId && p.active!==false &&
    ['pending_review','onsite_pending'].includes(p.status) &&
    (periodIds.has(p.targetPeriodId) || (p.items||[]).some(item=>periodIds.has(item.periodId)) ||
     (!p.targetPeriodId && !p.items?.length && (!p.subjectId || p.subjectId===row.subjectId))));
  const last=notices.find(n=>n.stopId===row.id);
  const start=clean(row.effectiveDate||row.stopDate).slice(0,10);
  const cutoff=monthAfter(start);
  const owing=row.balanceVerified && row.currentUnpaidAmount>0;
  const blocked=!owing?'無可提醒款項':!cutoff||start>today?'請先核對停課日期':
    row.paymentStatus==='settled'?'已註記繳清，請核對':report||pending?'付款待核對':
    !targets.size?'無可通知的 LINE':last?.day===today?'今日已排程':'';
  const info={overdue:Boolean(owing&&cutoff&&today>cutoff),lineCount:targets.size,
    report:report?clean(report.body).slice(0,1000):'',pending,lastDay:last?.day||'',blocked,
    dates:[...new Set(dates.filter(Boolean))].sort().slice(-6)};
  return {info, targets:[...targets].sort(), code};
}

function preview(row,reviewed,bank,base,today) {
  const {info,targets,code}=reviewed;
  const amount=Number(row.currentUnpaidAmount).toLocaleString('zh-TW',{maximumFractionDigits:2});
  const url=base+'/student-course-portal.html?tab=messages&studentId='+encodeURIComponent(row.studentId)+'&stopped='+code;
  const text=[
    '【柚子樂器｜停課學費提醒】',
    (clean(row.studentName)||'同學')+'及家長您好，',
    (clean(row.subjectName)||'課程')+'於 '+clean(row.effectiveDate||row.stopDate)+' 停課，已上課的學費尚有 NT$'+amount+' 未收，未上的課不計入。',
    info.dates.length?'近期上課日期（供核對） '+info.dates.join('、'):'',
    '可到門市櫃檯告知學生姓名及科目繳費，或轉帳至以下學費帳戶。',
    bank.bankName+'（'+bank.bankCode+'）'+bank.branchName,
    '戶名 '+bank.accountName+'｜帳號 '+bank.accountNumber,
    '轉帳後請登入學生入口，填寫轉帳日期、金額與帳號末五碼送出回報。',
    url,
    '如已繳費或資料有疑問，請先聯絡門市核對，請勿重複付款。謝謝您！'
  ].filter(Boolean).join('\n');
  return {text,count:targets.length,version:digest([row.id,today,text,targets])};
}

function enqueue({tx,db,stamp,uid,today,row,reviewed,draft}) {
  const id=reviewed.code;
  reviewed.targets.forEach(line=>{
    const queueId='stopped-tuition-'+digest([row.id,today,line]);
    tx.create(db.collection('notificationQueue').doc(queueId),{
      queueId,channel:'line',targetLineUserId:line,emailFallbackEnabled:false,
      status:'待發送',createdAt:stamp,source:'course-portal',eventCode:'stopped_tuition_reminder',
      studentId:row.studentId,stopId:row.id,title:'停課學費提醒',body:draft.text,text:draft.text
    });
  });
  tx.set(db.collection('courseStoppedTuitionNotices').doc(id),{
    studentId:row.studentId,stopId:row.id,day:today,count:draft.count,amount:row.currentUnpaidAmount,
    requestedBy:uid,createdAt:stamp
  });
}
module.exports={review,preview,enqueue};
