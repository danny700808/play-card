'use strict';

const {createHash}=require('node:crypto');
const rewardLine=require('./teacherRewardLine');
const {HttpsError}=require('firebase-functions/v2/https');
const clean=value=>typeof value==='string'?value.trim():'';
const digest=value=>createHash('sha256').update(value).digest('hex');
const fail=(message,code='invalid-argument')=>{throw new HttpsError(code,message);};
const PHOTO=/^data:image\/(?:jpeg|png|webp);base64,[a-zA-Z0-9+/]+={0,2}$/;
function amount(value){
  const n=Number(value);
  if(!['number','string'].includes(typeof value)||!/^[0-9]+$/.test(String(value))||!Number.isSafeInteger(n)||n<1||n>1000000)
    fail('請填寫 1 至 1,000,000 元的整數。');
  return n;
}
function requestId(value){
  if(!/^[a-zA-Z0-9_-]{1,120}$/.test(clean(value)))fail('找不到這筆申請。');
  return clean(value);
}
function createTeacherApplications({db,FieldValue,requireSession,requireManager,studentFor,teacherNames,today,nowText,notifyReward=rewardLine.notify}){
  const requests=()=>db.collection('coursePortalTeacherBonusRequests');
  const timestamp=()=>FieldValue.serverTimestamp();

  // Keep old bonus applications reviewable. Do not return attachments with a list.
  async function list(data,teacherId){
    const status=clean(data.status)||'pending';
    if(!['pending','approved','rejected'].includes(status))fail('請選擇申請狀態。');
    const query=teacherId?requests().where('teacherId','==',teacherId):requests().where('status','==',status);
    const snap=await query.select('teacherId','type','description','studentName','status','requestedAmount','hasPhoto',
      'createdAt','createdAtText','approvedAmount','approvedAtText','reviewedAtText','returnReason','version').get();
    const docs=snap.docs.filter(d=>!teacherId||d.data().teacherId===teacherId)
      .sort((a,b)=>(b.data().createdAt?.toMillis()||0)-(a.data().createdAt?.toMillis()||0)||b.id.localeCompare(a.id));
    const offset=clean(data.cursor)?docs.findIndex(d=>d.id===data.cursor)+1:0;
    const page=docs.slice(offset,offset+30);
    const names=teacherId||!page.length?{}:await teacherNames();
    const rows=page.map(d=>{
      const r=d.data(),deduction=r.type==='deduction';
      return {id:d.id,type:deduction?'deduction':'reward',description:r.description,
        studentName:deduction?'':clean(r.studentName),status:r.status,requestedAmount:r.requestedAmount||null,
        approvedAmount:r.status==='approved'?r.approvedAmount:null,createdAtText:r.createdAtText,
        reviewedAtText:r.reviewedAtText||r.approvedAtText||'',returnReason:r.returnReason||'',
        ...(!teacherId?{teacherName:clean(names[r.teacherId]?.name)||r.teacherId,hasPhoto:!deduction&&(r.hasPhoto||!r.version)}:{})};
    });
    return {ok:true,requests:rows,total:docs.length,cursor:offset+rows.length<docs.length?rows.at(-1).id:''};
  }
  async function teacher(data){
    const session=await requireSession(data,['teacher']);
    const teacherId=clean(session.teacherId);
    if(!teacherId||session.role!=='teacher')fail('請使用老師帳號登入。','permission-denied');
    if(data.action==='history')return list(data,teacherId);
    if(data.action!=='submit'||!['reward','deduction'].includes(data.type))fail('請重新整理，再選擇獎勵或扣款。');
    const key=clean(data.requestId);
    if(!/^[a-zA-Z0-9_-]{12,100}$/.test(key))fail('請重新開啟申請表。');
    const description=clean(data.description);
    if(!description||description.length>200)fail('請填寫 1 至 200 字的商品名稱或事件。');
    const deduction=data.type==='deduction',defer=data.deferAmount===true;
    if(deduction&&(defer||data.studentId||data.studentName||data.photoData))fail('扣款只需填寫事件及金額。');
    const requestedAmount=defer?null:amount(data.amount);
    const row={version:2,teacherId,type:data.type,description,requestedAmount,deferAmount:defer,status:'pending'};
    if(!deduction){
      const photo=clean(data.photoData);
      if(photo.length>900000||!PHOTO.test(photo))fail('請上傳清楚的商品編號照片。');
      const studentId=clean(data.studentId);
      if(!studentId)fail('請選擇學生。');
      const student=await studentFor(teacherId,studentId);
      if(!student?.name)fail('僅能為自己授課的學生申請獎勵。','permission-denied');
      Object.assign(row,{studentId,studentName:student.name,hasPhoto:true,photoData:photo});
    }
    const ref=requests().doc('app-'+digest(JSON.stringify([teacherId,key])).slice(0,40));
    const signature=digest(JSON.stringify(row));
    await db.runTransaction(async tx=>{
      const existing=await tx.get(ref);
      if(existing.exists){
        if(existing.data().signature!==signature)fail('申請內容已變更，請先查看申請紀錄。','already-exists');
        return;
      }
      tx.set(ref,{...row,id:ref.id,signature,createdAt:timestamp(),createdAtText:nowText()});
    });
    return {ok:true,id:ref.id,message:'申請已送出，等待主管審核。'};
  }
  async function manager(request){
    try{
      const claims=await requireManager(request.rawRequest);
      if(claims?.uid)return claims.uid;
    }catch(_){ /* An invalid or inactive manager cannot review applications. */ }
    fail('請使用有效的管理者帳號登入。','permission-denied');
  }
  async function inbox(data,request){
    await manager(request);
    if(data.action==='photo'){
      const snap=await requests().doc(requestId(data.id)).get();
      const photo=clean(snap.data()?.photoData);
      return {ok:true,photoData:photo.length<=900000&&PHOTO.test(photo)?photo:''};
    }
    return list(data);
  }
  async function review(data,request){
    const reviewer=await manager(request);
    const id=requestId(data.id),approve=data.action==='approve';
    if(!approve&&data.action!=='reject')fail('請選擇核准或退回。');
    const value=approve?amount(data.amount):null;
    const reason=clean(data.returnReason);
    if(!approve&&reason.length>200)fail('退回原因請勿超過 200 字。');
    const ref=requests().doc(id),entry=db.collection('coursePortalTeacherAdjustments').doc('bonus-'+id);
    // A directory outage should not block payroll approval.
    const names=approve?await teacherNames().catch(()=>({})):{};
    const approvedTeacher=await db.runTransaction(async tx=>{
      const snap=await tx.get(ref);
      if(!snap.exists)fail('找不到申請。','not-found');
      const r=snap.data();
      if(r.status!=='pending'||(await tx.get(entry)).exists)fail('這筆申請已處理，請重新整理。','already-exists');
      if(!clean(r.teacherId)||!['reward','deduction'].includes(r.type||'reward'))fail('申請資料不完整。');
      const text=nowText(),deduction=r.type==='deduction';
      const patch={status:approve?'approved':'rejected',reviewedBy:reviewer,reviewedAt:timestamp(),reviewedAtText:text};
      if(approve){
        const date=today();
        Object.assign(patch,{approvedAmount:value,approvedAt:timestamp(),approvedAtText:text,adjustmentId:entry.id});
        // Use one positive magnitude. Both payroll readers apply the deduction sign.
        tx.set(entry,{id:entry.id,teacherId:r.teacherId,month:date.slice(0,7),date,type:deduction?'deduction':'teacher_bonus',
          ...(!deduction?{studentId:clean(r.studentId),studentName:clean(r.studentName),
            teacherName:clean(names[r.teacherId]?.name),rewardLineStatus:'pending'}:{}),
          amount:value,note:clean(r.description),source:'teacher-bonus-request',requestId:id,active:true,
          createdAt:timestamp(),createdAtText:text,updatedBy:reviewer});
      }else patch.returnReason=reason;
      tx.set(ref,patch,{merge:true});
      return approve&&!deduction?r.teacherId:'';
    });
    if(approvedTeacher){
      const lineStatus=await notifyReward({db,FieldValue,ref:entry,teacherId:approvedTeacher});
      return {ok:true,lineStatus,message:'已核准並計入老師當月薪資。'+rewardLine.label(lineStatus)+'。'};
    }
    return {ok:true,message:approve?'已核准並計入老師當月薪資。':'已退回申請，未計入薪資。'};
  }
  return {teacher,inbox,review};
}
module.exports={createTeacherApplications};
