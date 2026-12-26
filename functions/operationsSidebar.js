'use strict';

// The Functions upload excludes the site root. The rule snapshots in sidebar-rules
// must be identical except for newline formatting to their browser counterparts (enforced by the nav test).
const rules=require('./sidebar-rules/management-pending-records');
const {countsFor}=require('./sidebar-rules/management-pending-counts');
const shipping=require('./sidebar-rules/model');
const clean=v=>String(v??'').trim();
const state=r=>clean(r.status||r['狀態']||r.reviewStatus||r.approvalStatus).toLowerCase();
const awaiting=r=>['','pending','待審核','待主管審核','審核中','待簽核'].includes(state(r));
const statusFields=['status','狀態','reviewStatus','approvalStatus','deleted','archived','requestId','applicationId','assignmentId'];
const teacherFields=['contractId','currentContractId','latestExternalContractId','contractStatus','profileStatus','progressStatus',
  'latestExternalContractStatus','latestExternalContractProgress','externalContractRenewalStatus','assignmentStatus'];
const rentalFields=['contractId','linkedContractId','caseKey','endDate','pendingRenewal.startDate','pendingRenewal.periods',
  'paperSignedConfirmedAt','paperSignedPdfUrl','paperSignedDocuments','customerSubmittedFormalAt','customerSignedAt',
  'customerSignatureDataUrl','signatureDataUrl','customerSignatureUrl','signatureUrl','customerIdImageWatermarkedDataUrl',
  'idImageWatermarkedDataUrl','customerIdImageUrl','idImageUrl','signUrl','signLinkNoticeQueueCreated','signLinkLineQueueCreated',
  'signLinkEmailQueueCreated','signLinkNoticeQueueCreatedAt','signLinkNoticeQueueIds','formalDataLinkSentAt','formalNoticeSentAt'];

async function rows(query,fields) {
  const result=await query.select(...fields).get();
  return result.docs.map(d=>({...d.data(),id:d.id,__id:d.id}));
}
const total=async query=>(await query.count().get()).data().count;
function summary(data) {
  const leave=data.leave?.filter(r=>awaiting(r)&&!r.attendanceSupersededByLeave);
  const linked=new Set(leave?.map(r=>clean(r.requestId||r.id)));
  const clock=data.clock?.filter(r=>awaiting(r)&&!linked.has(clean(r.relatedLeaveRequestId)));
  const registration=data.registration?.filter(r=>clean(r.accountStatus||r['帳號狀態']).toLowerCase()==='pending');
  const contract=data.contracts&&data.profiles&&data.assignments?
    rules.mergeExternalTeacherRows(data.contracts,data.profiles).concat(data.assignments.map(r=>({
      assignmentId:r.assignmentId||r.id,status:clean(r.status||r.assignmentStatus||r.contractStatus).toLowerCase(),progressStatus:r.progressStatus
    }))):null;
  const rental=data.applications&&data.rentals?data.applications.map(r=>({...r,kind:'application'}))
    .concat(data.rentals.map(r=>({...r,kind:'contract'}))):null;
  // We only need the root, not a breakdown by staff role. Never read the personnel roster.
  const counts=countsFor({...data,leave,clock,registration,contract,rental,application:[]},[],
    {indexEmployees:()=>null,classify:()=>'unknown'});
  return {management:counts.root,enrollment:counts.enrollment,rentals:counts.rental};
}
function shippingCount(snapshot,now) {
  if(!Array.isArray(snapshot?.orders))return null;
  return snapshot.orders.filter(row=>shipping.visibleInQueue(row,now)&&!shipping.deadlineExpired(row,now)&&!shipping.isHandled(row)).length;
}
function stopCount(stops,today) {
  const unique=new Map();
  for(const s of stops)if(s.status==='active'&&(!s.effectiveDate||s.effectiveDate<=today))
    unique.set(JSON.stringify([s.studentId,s.subjectId,s.teacherId]),s);
  return [...unique.values()].filter(s=>s.balanceVerified!==true||Number(s.currentUnpaidAmount)>0).length;
}
async function groups(tasks) {
  const results=await Promise.allSettled(Object.values(tasks));
  return Object.fromEntries(Object.keys(tasks).map((key,i)=>{
    if(results[i].status==='fulfilled')return [key,results[i].value];
    console.warn('sidebar count unavailable',key,results[i].reason?.code||'read-error');
    return [key,null];
  }));
}
async function management(db) {
  const read=(name,fields=[])=>rows(db.collection(name),[...statusFields,...fields]);
  const data=await groups({
    leave:read('leaveRequests',['attendanceSupersededByLeave']),clock:read('clockCorrections',['relatedLeaveRequestId']),
    temporary:read('temporaryAttendanceRequests'),profile:read('profileChangeRequests'),
    registration:rows(db.collection('employees'),['accountStatus','帳號狀態']),
    contracts:read('externalTeacherContracts',teacherFields),profiles:read('externalTeacherProfiles',teacherFields),
    assignments:read('teacherContractAssignments',teacherFields),certificate:read('certificateApplications',['certificateType']),
    goods:read('teacherGoodsInquiry',['replyStatus','inquiryId']),
    applications:read('rentalApplications',rentalFields),rentals:read('rentalContracts',rentalFields),
    enrollment:rows(db.collection('onlineEnrollmentSubmissions').where('status','in',['received','contacted','admitted']),['status'])
  });
  return summary(data);
}
function cache(read,ms) {
  let expires=0,stored;
  return ()=>{
    if(!stored||Date.now()>=expires){
      expires=Date.now()+ms;
      stored=Promise.resolve().then(read).catch(e=>{stored=null;throw e;});
    }
    return stored;
  };
}
function makeReader(db,calendar) {
  const col=n=>db.collection(n);
  const invoiceCount=q=>total(q.where('posInvoice.state','in',['pending','review','failed']));
  const people=cache(()=>management(db),60000);
  const stops=cache(async()=>{
    const data=await calendar();
    if(data.balanceBasis!=='attended')return null;
    return stopCount(data.followupStops,new Date(Date.now()+28800000).toISOString().slice(0,10));
  },180000);
  const read=cache(async()=>{
    const results=await groups({
      management:people(),stopped:stops(),
      messages:total(col('coursePortalStudentMessages').where('inboxOrder','>=','pending:').where('inboxOrder','<','pending:~')),
      applications:total(col('coursePortalTeacherBonusRequests').where('status','==','pending')),
      passes:rows(col('coursePortalPassReviews'),['requests']).then(data=>data.reduce((n,r)=>n+(r.requests||[]).filter(x=>x.status==='pending').length,0)),
      shipping:col('shippingDeskPrivate').doc('state').get().then(doc=>shippingCount(doc.data()?.snapshot,Date.now())),
      manual:invoiceCount(col('opsSettings').doc('posInvoiceTransport').collection('manualInvoices')),
      sales:invoiceCount(col('opsStoreSales')),
      receivables:rows(col('opsReceivables'),['status','totalAmount','receivedAmount','outstandingAmount']).then(data=>data.filter(r=>
        clean(r.status)!=='paid'&&Number(r.outstandingAmount??(Number(r.totalAmount||0)-Number(r.receivedAmount||0)))>0).length)
    });
    const {management:tree,...other}=results;
    return {...other,...(tree||{management:null,rentals:null,enrollment:null})};
  },10000);
  return read;
}
function register(target) {
  const admin=require('firebase-admin'),db=admin.firestore();
  const {onCall,HttpsError}=require('firebase-functions/v2/https');
  const manager=require('./managerAccess').createManagerAccess(admin.auth(),db);
  const read=makeReader(db,require('./coursePortal').managerCalendarFollowup);
  target.operationsSidebarCounts=onCall({region:'asia-east1',timeoutSeconds:60,memory:'512MiB',maxInstances:3,
    cors:['https://danny700808.github.io']},async req=>{
    try {await manager(req.rawRequest);}catch(_){throw new HttpsError('permission-denied','請使用已登入的管理者帳號。');}
    return read();
  });
}
module.exports={register,makeReader,summary,shippingCount,stopCount};
