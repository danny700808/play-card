'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),vm=require('node:vm');
const {database}=require('./helpers/security-fixtures.cjs');
const pass=require('../functions/passReview');
const {CASES}=require('../functions/attendanceFeedback');
const root=path.resolve(__dirname,'..'),memory=database();
const fixture=fs.readFileSync(path.join(__dirname,'course-portal.test.js'),'utf8');
// Use the real portal transactions with an isolated in-memory Firestore, a
// deterministic lesson and no credentials, delivery workers or network calls.
const backend=fs.readFileSync(path.join(root,'functions/coursePortal.js'),'utf8')+`
let example;
currentTaipeiDay=()=> '2026-12-23';
requireSession=async()=>({role:'teacher',teacherId:example.teacherId});
teacherAttendanceEvent=async()=>({event:example,sourceDate:example.date,sourceEventId:example.id,sourceCourseId:example.fixedCourseId});
mirrorRowsByDateRange=async()=>[];
mirrorRowsByField=async type=>type==='tuitionPeriods'?await db.runTransaction(tx=>studentPaymentLedger(tx,'student')):[];
assignNewSystemPeriodNumbers=async periods=>periods;
module.exports.pilotTest={
  use:event=>example=event,hash,run:applyTeacherAttendance,late:teacherLateAttendance,
  cancel:teacherAttendanceCancellationRequest,review:adminAttendanceCancellationAction
};`;
const context={root,backend,Module,require,module,path};
vm.createContext(context);
vm.runInContext(fixture.slice(fixture.indexOf('function backendFixtureDocument('),fixture.indexOf('function mirrorFixture(')),context);
context.createBackendFixtureDb=()=>memory.db;
const api=context.loadBackendForScheduleTests({collections:{}}).pilotTest;
const collection=memory.db.collection,transaction=memory.db.runTransaction;
let failQueue=false;
// The shared fixture lacks direct doc.create for the manager notice.
memory.db.collection=name=>{
  const query=collection(name);
  if(name!=='notificationQueue')return query;
  const doc=query.doc;
  query.doc=id=>{
    const ref=doc(id);
    ref.create=value=>transaction(tx=>tx.create(ref,value));
    return ref;
  };
  return query;
};
memory.db.runTransaction=callback=>transaction(tx=>{
  let writes=false;
  const get=tx.get;
  tx.get=ref=>{assert.equal(writes,false,'Firestore transaction read after write');return get(ref);};
  for(const method of ['create','set','delete','update']){
    const write=tx[method];
    tx[method]=(ref,...args)=>{
      writes=true;
      if(failQueue&&ref.path.startsWith('notificationQueue/'))throw Error('test queue unavailable');
      return write(ref,...args);
    };
  }
  return callback(tx);
});
const records=name=>[...memory.rows].filter(([key])=>key.startsWith(name+'/')).map(([,row])=>row);
const notices=()=>records('notificationQueue').filter(r=>r.targetRole==='student');
const attendance=()=>records('coursePortalAttendanceRecords');
const payroll=()=>records('coursePortalTeacherAttendancePayroll');
const pilot=pass.campaign.pilotTeacherId;
function setup({teacherId=pilot,date='2026-12-23',approved=true,bound=true}={}){
  memory.rows.clear();failQueue=false;
  const event={id:'lesson',sourceId:'lesson',type:'fixed',fixedCourseId:'course',studentIds:['student'],studentNames:['小安'],
    teacherId,subjectId:'guitar',subjectName:'木吉他',date,startTime:'14:00',endTime:'15:00',status:'scheduled',tuitionPeriodId:'period',roomId:'room'};
  api.use(event);
  memory.rows.set('coursePortalTuitionPeriods/period',{id:'period',studentId:'student',teacherId,subjectId:'guitar',
    active:true,periodNo:2,systemPeriodNo:2,startDate:'2026-11-25',lessonCount:4,usedCount:0,expectedAmount:2800,paidAmount:2800,
    discount:0,planId:'normal',planSnapshot:{id:'normal',name:'木吉他',lessonCount:4,amount:2800,splitType:'ratio',splitValue:60}});
  memory.rows.set(pass.CASES+'/'+pass.keyOf(api.hash,teacherId,'student'),{studentId:'student',teacherId,checked:true,
    requests:[{kind:'report',status:approved?'approved':'pending',reviewerId:approved?'tester':''}]});
  memory.rows.set('coursePortalStudentBindings/parent',{studentId:'student',lineUserId:'mock-parent',status:bound?'active':'removed',approvalStatus:'approved'});
  memory.rows.set('coursePortalStudentBindings/other',{studentId:'unrelated',lineUserId:'other',status:'active'});
  return event;
}
test('teacher check-in commits one linked attendance notification, duplicate and preview are silent',async()=>{
  setup();
  const before=structuredClone(memory.rows);
  assert.equal((await api.run({attendancePreview:true},false)).ok,true);
  assert.deepEqual(memory.rows,before);
  assert.equal((await api.run({},false)).ok,true);
  assert.equal(attendance().length,1);
  assert.equal(payroll().length,1);
  assert.equal(records(CASES).length,1);
  const [ticket]=records(CASES);
  assert.equal(ticket.id,attendance()[0].id);
  assert.equal(ticket.operationId,attendance()[0].operationId);
  assert.equal(ticket.attended,true);
  assert.equal(ticket.status,'signed');
  assert.equal(notices().length,1);
  const [notice]=notices();
  assert.equal(notice.lessonFeedbackId,ticket.id);
  assert.equal(notice.lessonFeedbackVersion,ticket.version);
  assert.equal(notice.eventCode,'lesson_feedback_signed');
  assert.equal(notice.targetLineUserId,'mock-parent');
  assert.equal(notice.status,'待發送');
  assert.ok(notice.body.includes('feedback='+ticket.id));
  await assert.rejects(api.run({},false),/已經完成簽到|已經記錄/);
  assert.equal(notices().length,1);
  assert.equal(records(CASES)[0].version,1);
});
test('same-day cancellation and reinstatement each update the same ticket once',async()=>{
  const event=setup();
  await api.run({},false);
  api.use({...event,status:'attended'});
  const result=await api.cancel({reason:'測試取消'});
  assert.equal(result.sameDay,true);
  assert.equal(attendance()[0].status,'cancelled');
  assert.equal(payroll()[0].active,false);
  assert.equal(records(CASES)[0].attended,false);
  assert.equal(records(CASES)[0].status,'resolved');
  assert.match(notices()[1].body,/簽到已取消/);
  await api.cancel({reason:'測試重複'});
  assert.equal(notices().length,2);
  api.use(event);
  await api.run({},false);
  assert.equal(records(CASES).length,1);
  assert.equal(records(CASES)[0].attended,true);
  assert.deepEqual(notices().map(n=>n.lessonFeedbackVersion),[1,2,3]);
  assert.deepEqual(notices().map(n=>n.eventCode),['lesson_feedback_signed','lesson_feedback_corrected','lesson_feedback_corrected']);
});
test('late check-in uses original date, later cancellation stays silent for the family until approval',async()=>{
  const event=setup({date:'2026-12-16'});
  await assert.rejects(api.run({},false),/超過當天/);
  assert.equal(notices().length,0);
  await api.late({});
  assert.equal(attendance()[0].source,'teacher-late-attendance');
  assert.equal(records(CASES)[0].date,event.date);
  assert.equal(notices().length,1);
  assert.match(notices()[0].body,/12 月 16 日/);
  api.use({...event,status:'attended'});
  const pending=await api.cancel({reason:'紙本核對'});
  assert.equal(pending.status,'pending');
  assert.equal(notices().length,1);
  assert.equal(records(CASES)[0].attended,true);
  const approved=await api.review({id:pending.requestId,action:'approve'});
  assert.equal(approved.status,'approved');
  assert.equal(records(CASES)[0].attended,false);
  assert.equal(attendance()[0].status,'cancelled');
  assert.equal(notices().length,2);
  assert.equal(notices()[1].eventCode,'lesson_feedback_corrected');
});
test('failure to enqueue rolls back the attendance and cancellation transactions',async()=>{
  const event=setup();
  const before=structuredClone(memory.rows);
  failQueue=true;
  await assert.rejects(api.run({},false),/test queue unavailable/);
  assert.deepEqual(memory.rows,before);
  failQueue=false;
  await api.run({},false);
  const signed=structuredClone(memory.rows);
  api.use({...event,status:'attended'});
  failQueue=true;
  await assert.rejects(api.cancel({reason:'測試取消'}),/test queue unavailable/);
  assert.deepEqual(memory.rows,signed);
});
test('other teachers, pending reviews and removed bindings keep attendance without family notifications',async()=>{
  for(const args of [{teacherId:'other'},{approved:false},{bound:false}]){
    setup(args);
    await api.run({},false);
    assert.equal(attendance().length,1);
    assert.equal(payroll().length,1);
    assert.equal(records(CASES).length,0);
    assert.equal(notices().length,0);
  }
});
