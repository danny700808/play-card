'use strict';
const {createHash,randomUUID} = require('node:crypto');
const {HttpsError} = require('firebase-functions/v2/https');
const {recipientFields} = require('./portalNotificationPolicy');
const {isApprovedActiveBinding} = require('./courseLoginPolicy');
const clean = s => typeof s==='string' ? s.trim() : '';
const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const fail = (text,code='failed-precondition') => {throw new HttpsError(code,text);};
const changed = () => fail('綁定資料已變更，請重新讀取後再確認。');
const valid = r => r?.status==='active' && isApprovedActiveBinding(r);
const same = (a,b) => Boolean(a.lineUserId && a.lineUserId===b.lineUserId ||
  a.authAccountId && a.authAccountId===b.authAccountId);
// Ignore reminder edits and last-login timestamps. A later invitation or restoration
// of the same document must never be revoked by an earlier request.
const stamp = doc => {
  const r=doc.data();
  return hash([doc.id,r.studentId,r.authAccountId,r.lineUserId,r.emailNormalized||r.email,
    r.teacherInviteId,r.boundAt,r.approvedAt,r.relationship,r.name]);
};
function createBindingReview({db,FieldValue,maskedEmail,portalBase,checkInvitingTeacher}) {
  const requests=db.collection('coursePortalStudentBindingRequests');
  const history=db.collection('coursePortalStudentBindingHistory');
  const bindings=db.collection('coursePortalStudentBindings');
  const sessions=db.collection('coursePortalSessions');
  const notifications=db.collection('notificationQueue');
  const activeQuery=id=>bindings.where('studentId','==',id).where('status','==','active');
  const slot=(studentId,id)=>requests.doc(hash([studentId,id]));
  function account(doc) {
    const row=doc.data(), line=clean(row.lineDisplayName), mail=clean(row.email);
    return {id:doc.id, name:line || (mail && maskedEmail(mail)) || '已綁定使用者',
      nameSource:line?'LINE 名稱':mail?'Email':'帳號名稱',
      relationship:clean(row.relationship)||'本人', code:hash(doc.id).slice(0,6).toUpperCase()};
  }
  function notice(tx,id,payload) {
    tx.create(notifications.doc(id),{queueId:id,channel:'line',source:'course-portal',
      status:'待發送',createdAt:FieldValue.serverTimestamp(),...payload});
  }
  function current(row,docs) {
    return row?.status==='pending' &&
      docs.some(d=>d.id===row.applicant.id && stamp(d)===row.applicantStamp) &&
      (row.kind==='add' || docs.some(d=>d.id===row.target.id && stamp(d)===row.targetStamp));
  }

  async function student(data,owned) {
    const studentId=clean(data.studentId);
    const owners=owned.filter(r=>r.studentId===studentId);
    if(!studentId || !owners.length)fail('沒有這位學生的綁定管理權限。','permission-denied');
    const mine=d=>owners.some(r=>r.__id===d.id && same(r,d.data()));
    const action=clean(data.action)||'list';
    if(!['list','request-removal','request-add'].includes(action))fail('請由授課老師處理綁定，請重新整理頁面。');
    const reason=clean(data.reason),teacherId=clean(data.teacherId);
    const kind=action==='request-add'?'add':'remove';
    const person=clean(data.person);
    if(action!=='list') {
      if(!reason || reason.length>500)fail('請填寫 1 至 500 字的申請理由。','invalid-argument');
      if(kind==='add' && (!person || person.length>60))fail('請填寫希望新增的人及與學生的關係。');
      if(!teacherId || teacherId.length>200 || teacherId.includes('/'))fail('請選擇授課老師。');
      await checkInvitingTeacher(teacherId,studentId);
    }
    return db.runTransaction(async tx=>{
      const docs=(await tx.get(activeQuery(studentId))).docs.filter(d=>valid(d.data()));
      const applicant=docs.find(mine);
      if(!applicant)fail('此帳號已無權查看該學生。','permission-denied');
      const addKey='add:'+applicant.id;
      if(action==='list') {
        const items=await Promise.all(docs.map(async d=>{
          const req=(await tx.get(slot(studentId,d.id))).data();
          return {...account(d),mine:mine(d),pending:current(req,docs),version:stamp(d),
            rejected:req?.status==='rejected' && req.targetStamp===stamp(d) && req.applicantStamp===stamp(applicant)};
        }));
        const add=(await tx.get(slot(studentId,addKey))).data();
        const addStatus=add?.applicantStamp===stamp(applicant)?add.status:'';
        return {accounts:items,addStatus};
      }
      const target=kind==='remove'?docs.find(d=>d.id===data.bindingId):null;
      if(kind==='remove' && (!target || data.version!==stamp(target)))changed();
      const ref=slot(studentId,target?.id||addKey);
      const previous=(await tx.get(ref)).data();
      if(current(previous,docs))return {status:'pending',alreadyPending:true};
      const teachers=await tx.get(db.collection('coursePortalTeacherBindings').where('teacherId','==',teacherId));
      const active=teachers.docs.map(d=>d.data()).filter(valid);
      if(!active.length)fail('這位老師目前無法受理申請，請聯絡授課老師。');
      const recipients=new Set(active.filter(r=>r.lineFriendFlag!==false).map(r=>clean(r.lineUserId)).filter(Boolean));
      const requestId=randomUUID();
      const record={requestId,studentId,teacherId,kind,studentName:clean(applicant.data().name)||'學生',
        applicant:account(applicant),applicantStamp:stamp(applicant),
        target:target?account(target):{id:'',name:person},targetStamp:target?stamp(target):'',
        requestedAt:FieldValue.serverTimestamp(),reason,status:'pending',lineQueued:recipients.size>0};
      tx.set(ref,record);
      tx.create(history.doc(requestId),{...record,action:'binding-change-requested'});
      const title=kind==='add'?'學生帳號新增申請':'學生帳號解除申請';
      const body='請先與家長確認，再到「我的學生」點選「待處理」查看申請。\n'+
        portalBase+'/teacher-course-portal.html?tab=students';
      for(const lineId of recipients)notice(tx,'binding-review-'+requestId+'-'+hash(lineId),{
        eventCode:'student_binding_request',teacherId,targetRole:'teacher',targetLineUserId:lineId,
        title,body,text:body,message:body,emailFallbackEnabled:false
      });
      return {status:'pending',lineQueued:record.lineQueued};
    });
  }

  async function pending(teacherId) {
    const snapshot=await requests.where('teacherId','==',teacherId).where('status','==','pending').get();
    return snapshot.docs.map(doc=>{
      const {requestId,kind,studentId,applicant,target,requestedAt,reason}=doc.data();
      return {key:doc.id,requestId,kind,studentId,applicant,target,reason,requestedAt:requestedAt?.toMillis?.()||Number(requestedAt)||0};
    }).sort((a,b)=>a.requestedAt-b.requestedAt);
  }
  // Called inside the roster transaction, after checking current teaching scope and preview mode.
  async function review({tx,data,docs,teacherId,studentId,invite}) {
    if(!teacherId || !/^[a-f0-9]{64}$/.test(clean(data.key)) || !['approve','reject'].includes(data.decision) ||
       !clean(data.requestId) || data.confirmed!==true)fail('請確認申請及處理對象。','invalid-argument');
    const ref=requests.doc(data.key);
    const row=(await tx.get(ref)).data();
    if(!row || row.requestId!==data.requestId || row.status!=='pending' || row.teacherId!==teacherId ||
       row.studentId!==studentId || row.target.id!==data.bindingId || row.kind!==data.kind)changed();
    const {requestId}=row, now=FieldValue.serverTimestamp();
    function finish(status,extra={}) {
      const decision={status,reviewedAt:now,reviewedByTeacherId:teacherId};
      tx.update(ref,decision);
      tx.update(history.doc(requestId),decision);
      return {ok:true,status,...extra};
    }
    if(data.decision==='reject')return finish('rejected');
    const active=docs.filter(d=>valid(d.data()));
    if(!current(row,active))return finish('stale');
    if(row.kind==='add')return finish('approved',invite());
    const target=active.find(d=>d.id===row.target.id);
    const affected=active.filter(d=>d.id===target.id || same(d.data(),target.data()));
    await revoke({tx,affected,teacherId,studentId,requestId});
    if(row.applicant.id!==row.target.id) {
      const fields=recipientFields(target.data());
      if(fields.targetEmail || fields.targetLineUserId)notice(tx,'binding-removed-'+requestId,{
        ...fields,studentId,eventCode:'student_binding_removed',title:'學生資料存取權限異動',
        body:'授課老師已確認解除您與「'+row.studentName+'」的綁定。如有疑問，請聯絡授課老師。'
      });
    }
    return finish('approved');
  }

  async function revoke({tx,affected,teacherId,studentId,requestId=''}) {
    const now=FieldValue.serverTimestamp();
    const matches=new Map();
    for(const field of ['lineUserId','authAccountId']) {
      const values=new Set(affected.map(d=>clean(d.data()[field])).filter(Boolean));
      for(const value of values) {
        const result=await tx.get(sessions.where(field,'==',value));
        for(const doc of result.docs) {
          const s=doc.data();
          if(s.role==='student' && s.status==='active' && (!s.expiresAt || s.expiresAt.toMillis()>Date.now()))matches.set(doc.id,doc);
        }
      }
    }
    const queue=await tx.get(notifications.where('studentId','==',studentId));
    const recipients=affected.map(d=>recipientFields(d.data()));
    for(const doc of queue.docs) {
      const q=doc.data();
      if(!['待發送','pending','failed','發送失敗'].includes(q.status))continue;
      if(recipients.some(r=>r.targetLineUserId && r.targetLineUserId===q.targetLineUserId ||
         r.targetEmail && r.targetEmail.toLowerCase()===clean(q.targetEmail).toLowerCase())) {
        tx.update(doc.ref,{status:'已取消',cancelReason:'老師已確認解除學生綁定',updatedAt:now});
      }
    }
    for(const doc of matches.values())tx.update(doc.ref,{
      revokedStudentIds:FieldValue.arrayUnion(studentId),studentIds:FieldValue.arrayRemove(studentId)
    });
    for(const doc of affected)tx.update(doc.ref,{
      status:'revoked',approvalStatus:'revoked',revokedReason:'teacher-unbound',revokedAt:now,updatedAt:now,
      removalRequestId:requestId,revokedByTeacherId:teacherId
    });
    for(const doc of affected)tx.create(history.doc(),{
      action:'teacher-unbound',teacherId,studentId,bindingId:doc.id,requestId,at:now
    });
  }
  return {student,pending,review,revoke};
}
module.exports={createBindingReview};
