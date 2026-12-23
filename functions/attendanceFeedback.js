'use strict';

// A ticket represents a single signed lesson for a single student, never a class
// group. The attendance document is authoritative. A report cannot mutate it.
const {liveTeacher,campaign} = require('./passReview');
const {recipientFields,notificationRecipientKey} = require('./portalNotificationPolicy');
const RECORDS='coursePortalAttendanceRecords', CASES='coursePortalLessonFeedback';
const STUDENTS='coursePortalStudentBindings', TEACHERS='coursePortalTeacherBindings';
const CANCEL='coursePortalAttendanceCancellationRequests';
const text=v=>typeof v==='string'?v.trim():'';
const answerLabel=a=>a==='absent'?'這天沒上課':'這天有上課';
const dateLabel=d=>Number(d.slice(5,7))+' 月 '+Number(d.slice(8))+' 日';
const available=r=>r.status==='active'&&(!r.approvalStatus||r.approvalStatus==='approved');
const linked=(row,session)=>available(row)&&!!((session.lineUserId&&row.lineUserId===session.lineUserId)||
  (session.authAccountId&&row.authAccountId===session.authAccountId));
function message(r,kind,base){
  const who=r.studentName||'學生', day=dateLabel(r.date), lesson=r.subjectName||'課程';
  const url=base+'/student-course-portal.html?studentId='+encodeURIComponent(r.studentId)+'&feedback='+r.id;
  if(kind==='report')return ['【柚子樂器｜家長回報】',who+'・'+lesson+'・'+day+' '+r.startTime,
    '家長回報「'+answerLabel(r.answer)+'」。系統目前記錄為「'+(r.attended?'已簽到':'已取消簽到')+'」。',
    '請核對這堂課的紀錄。',base+'/teacher-course-portal.html?tab=schedule&feedback='+r.id].join('\n');
  if(kind==='signed')return ['【柚子樂器｜上課紀錄】',who+' '+day+'有上'+(lesson.endsWith('課')||lesson==='課程'?lesson:lesson+'課')+'，老師已簽到。',
    '請核對上課日期，如有疑問，請點下方連結回報老師。',url].join('\n');
  return ['【柚子樂器｜上課紀錄核對結果】',who+'・'+lesson+'・'+day,r.resultText,'查看紀錄或回報疑問',url].join('\n');
}
// Keep the authenticated link in the email / plain-text fallback. In LINE
// only show a labelled button instead of the long student and lesson IDs.
function lineCard(row){
  if(row.source!=='course-portal'||!row.lessonFeedbackId)return null;
  const lines=text(row.lineText).split('\n'),uri=lines.pop();
  const kind=row.eventCode;
  const label=kind==='lesson_feedback_report'?'前往核對':kind==='lesson_feedback_signed'?'有疑問，回報老師':'查看上課紀錄';
  if(!uri?.startsWith('https://')||lines.length<3||!uri.endsWith('feedback='+row.lessonFeedbackId))return null;
  const title=lines.shift().replace(/[【】]/g,'');
  return {type:'flex',altText:[title,...lines].join(' ').slice(0,390),contents:{
    type:'bubble',body:{type:'box',layout:'vertical',spacing:'md',contents:[
      {type:'text',text:title,weight:'bold',size:'sm',color:'#08634D',wrap:true},
      ...lines.map((line,i)=>({type:'text',text:line,wrap:true,size:i===0?'md':'sm',color:i===0?'#183B31':'#45645B'})),
      {type:'button',style:'primary',color:'#08634D',margin:'lg',action:{type:'uri',label,uri}}
    ]}}};
}
function present(row,reviewing=false,teacher=false){
  const {id,version,studentName,subjectName,date,startTime,endTime,attended,status,answer,reportedAtText,resultText}=row;
  return {id,version,studentName,subjectName,date,startTime,endTime,attended,
    status:reviewing&&status!=='resolved'?'reviewing':status,answer,reportedAtText,resultText,
    ...(teacher?{eventId:row.eventId,courseId:row.courseId}:{})};
}
function create({db,hash,base,nowText,today=()=>nowText().slice(0,10).replaceAll('/','-'),stamp,allowed,fail}){
  function visibleToParent(r){
    // A late sign-in remains actionable. Completed older notices must not
    // reintroduce historical records through a different tab.
    return r.status==='pending'||(r.updatedDay||r.date)>=require('./passCorrection').familyCutoff(today());
  }
  const tickets=db.collection(CASES);
  const parents=s=>db.collection(STUDENTS).where('studentId','==',s);
  const teachers=t=>db.collection(TEACHERS).where('teacherId','==',t);
  const request=r=>db.collection(CANCEL).doc(hash('attendance-cancellation|'+r.operationId));
  function write(tx,r,kind,docs){
    tx.set(tickets.doc(r.id),r);
    tx.create(db.collection('coursePortalLessonFeedbackEvents').doc(r.id+'-'+r.version),
      {ticketId:r.id,teacherId:r.teacherId,studentId:r.studentId,kind,version:r.version,status:r.status,
       date:r.date,attended:r.attended,answer:r.answer,at:stamp()});
    const body=message(r,kind,base),isTeacher=kind==='report';
    const sent=new Set();
    for(const doc of docs){
      const b=doc.data(),key=notificationRecipientKey(b);
      if(!available(b)||!key||sent.has(key)||(isTeacher?b.teacherId!==r.teacherId:b.studentId!==r.studentId))continue;
      sent.add(key);
      const id='lesson-'+r.id+'-'+r.version+'-'+hash(key);
      tx.create(db.collection('notificationQueue').doc(id),{
        queueId:id,source:'course-portal',status:'待發送',eventCode:'lesson_feedback_'+kind,
        createdAt:stamp(),createdAtText:nowText(),...recipientFields(b),
        ...(isTeacher?{teacherId:r.teacherId}:{studentId:r.studentId}),targetRole:isTeacher?'teacher':'student',
        lessonFeedbackId:r.id,lessonFeedbackVersion:r.version,lessonBindingId:doc.id,
        title:isTeacher?'家長回報上課紀錄':kind==='signed'?'上課紀錄':'上課紀錄核對結果',
        body,lineText:body
      });
    }
  }
  // Read before the first attendance write. Enqueue alongside the actual change,
  // so previews, failed commits, duplicate taps and transaction retries are silent.
  async function prepare(tx,{teacherId,operationId,date,event,students,attended,manager=false}){
    if(!liveTeacher(teacherId))return null;
    const work=[];
    for(const studentId of new Set(students)){
      if(!studentId||!await allowed(teacherId,studentId,tx))continue;
      const id=hash(operationId+'|'+studentId);
      const old=(await tx.get(tickets.doc(id))).data();
      if(!old&&(!attended||manager))continue;
      if(old&&(old.teacherId!==teacherId||old.studentId!==studentId||old.operationId!==operationId||old.attended===attended))continue;
      const targets=(await tx.get(parents(studentId))).docs.filter(doc=>available(doc.data()));
      if(!old&&!targets.length)continue;
      const idx=(event.studentIds||[]).indexOf(studentId);
      const row=old||{id,operationId,studentId,teacherId,date,studentName:text(event.studentNames?.[idx])||text(targets[0]?.data().name)||'學生',
        subjectName:text(event.subjectName)||'課程',startTime:text(event.startTime),endTime:text(event.endTime),
        eventId:text(event.sourceId||event.eventId||event.id),courseId:text(event.fixedCourseId||event.courseId),
        version:0,answer:'',reportedAtText:''};
      const next={...row,attended,version:row.version+1,updatedAt:stamp(),updatedDay:today(),status:old?'resolved':'signed',
        resultText:!old?'':attended?'已更正為有上課，已完成簽到。':'已更正為沒上課，這堂課的簽到已取消。'};
      work.push(()=>write(tx,next,old?'corrected':'signed',targets));
    }
    return ()=>work.forEach(fn=>fn());
  }
  async function run(data,session,bindings=[]){
    const teacher=session.role==='teacher';
    const teacherId=teacher?session.teacherId:campaign.pilotTeacherId;
    const studentId=text(data.studentId);
    const deny=()=>fail('無法查看這筆上課紀錄，請確認登入的帳號。','permission-denied');
    if(!liveTeacher(teacherId)||(!teacher&&(session.role!=='student'||!studentId||studentId.includes('/')||
      !bindings.some(b=>b.studentId===studentId&&linked(b,session)))))return deny();
    const id=text(data.id);
    if(id&&!/^[a-f0-9]{64}$/.test(id))return deny();
    if(data.action==='list'){
      if(!teacher&&!await allowed(teacherId,studentId))return {enabled:false,rows:[]};
      const docs=(await tickets.where(teacher?'teacherId':'studentId','==',teacher?teacherId:studentId).get()).docs;
      const rows=docs.map(d=>d.data()).filter(r=>r.teacherId===teacherId&&
        (teacher?!!r.answer:r.studentId===studentId&&visibleToParent(r))).sort((a,b)=>b.date.localeCompare(a.date)||b.startTime.localeCompare(a.startTime));
      const visible=rows.filter(r=>r.status==='pending'||r.id===id);
      for(const r of rows){if(visible.length>=12)break;if(!visible.includes(r))visible.push(r);}
      return {enabled:true,rows:await Promise.all(visible.map(async r=>present(r,
        r.status==='pending'&&(await request(r).get()).data()?.status==='pending',teacher)))};
    }
    if(!id||data.action!==(teacher?'confirm':'report')||(!teacher&&!['present','absent'].includes(data.answer)))return deny();
    return db.runTransaction(async tx=>{
      const row=(await tx.get(tickets.doc(id))).data();
      if(!row||row.teacherId!==teacherId||(!teacher&&(row.studentId!==studentId||!visibleToParent(row)))||
          !await allowed(teacherId,row.studentId,tx))return deny();
      const family=(await tx.get(parents(row.studentId))).docs;
      if(!teacher&&!family.some(doc=>linked(doc.data(),session)))return deny();
      if(row.version!==data.version||row.status==='pending'&&!teacher||row.status!=='pending'&&teacher)
        return fail('紀錄已有更新，請重新查看。','aborted');
      const current=(await tx.get(db.collection(RECORDS).doc(id))).data();
      if(!current||current.teacherId!==teacherId||current.studentId!==row.studentId||current.date!==row.date||
        current.operationId!==row.operationId||current.status!==(row.attended?'attended':'cancelled')||
        (current.active!==false)!==row.attended)return fail('簽到紀錄已變更，請重新查看。','failed-precondition');
      const reviewing=(await tx.get(request(row))).data()?.status==='pending';
      if(reviewing&&teacher)return fail('取消簽到正在等候主管審核。','failed-precondition');
      const next={...row,version:row.version+1,updatedAt:stamp(),updatedDay:today(),...(teacher?
        {status:'resolved',resultText:row.attended?'老師已核對，確認這天有上課，保留原簽到紀錄。':'老師已核對，確認這天沒上課，維持取消簽到。'}:
        {status:'pending',answer:data.answer,reportedAtText:nowText(),resultText:''})};
      write(tx,next,teacher?'confirmed':'report',teacher?family:(await tx.get(teachers(teacherId))).docs);
      return {ok:true,row:present(next,reviewing,teacher)};
    });
  }
  return {run,prepare};
}
module.exports={create,message,lineCard,CASES,RECORDS};
