'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), vm = require('node:vm');
const {database} = require('./helpers/security-fixtures.cjs');
const root = path.resolve(__dirname,'..'), memory = database();
const fixture = fs.readFileSync(path.join(__dirname,'course-portal.test.js'),'utf8');
// The in-memory database supports equality and "in"; emulate Firestore projection.
const collection = memory.db.collection;
memory.db.collection = name => {
  const base = collection(name);
  const where = base.where;
  base.where = (...args) => {
    const query = where(...args);
    query.select = () => query;
    return query;
  };
  return base;
};
// Only the timetable, auth and external reads are fixtures. Exercise the production
// selector, attendance transaction, billing, payroll, labels and cancellation code.
const backend = fs.readFileSync(path.join(root,'functions/coursePortal.js'),'utf8') + `
let lessons = [];
currentTaipeiDay = () => '2026-12-27';
requireSession = async () => ({role:'teacher',teacherId:'t'});
taipeiDateTimeMillis = () => 0;
scheduleChangeDocsByDateRange = async () => [];
scheduleBundle = async (from,to,teacherId) => {
  const maps={students:{s:{id:'s',name:'測試'}},teachers:{t:{id:'t',name:'老師'}},rooms:{},subjects:{}};
  const events=lessons.filter(row=>row.date>=from&&row.date<=to).map(row=>publicEvent(row,maps,teacherId));
  return {events,maps,rooms:[],subjects:[],irregularModes:[],fixedCourses:[],temporaryCourses:[],suspensions:[],scheduleChanges:[]};
};
mirrorRowsByDateRange = async () => [];
mirrorRowsByField = async (name,field,value) => name === 'tuitionPeriods'
  ? (await db.collection(TUITION_PERIODS).where(field,'==',value).get()).docs.map(doc=>doc.data()) : [];
portalRowsByDateRange = async (name,start,end,teacherId) =>
  (await db.collection(name).get()).docs.map(doc=>doc.data()).filter(row =>
    row.date>=start && row.date<=end && (!teacherId||row.teacherId===teacherId));
assignNewSystemPeriodNumbers = async rows => rows;
module.exports.trialTest = {
  use:rows=>lessons=rows, teacher:teacherAttendance, manager:adminSetAttendance, cancel:teacherAttendanceCancellationRequest,
  state:teacherLessonState, labels:teacherLessonPlanLabels, schedule:teacherPortalData, payroll:teacherPayrollMonthData,
  candidate:attendancePeriodCandidate, renewal:buildAttendanceTuitionRollover, reminders:buildTuitionPaymentCandidates,
  calculate:attendancePayrollCalculation, effective:applyPortalAttendanceToPeriods, identify:isPaidTrialPeriod,
  ledger:row=>db.runTransaction(tx=>checkoutLedger(tx,row))
};`;
const context = {root,backend,Module,require,module,path};
vm.createContext(context);
vm.runInContext(fixture.slice(fixture.indexOf('function backendFixtureDocument('),fixture.indexOf('function mirrorFixture(')),context);
context.createBackendFixtureDb = () => memory.db;
const api = context.loadBackendForScheduleTests({collections:{}}).trialTest;
const today='2026-12-27', later='2027-01-03', label='體驗・有給薪';
const entries = name => [...memory.rows].filter(([key])=>key.startsWith('coursePortal'+name+'/')).map(([,value])=>value);
const records = () => entries('AttendanceRecords');
const salaries = () => entries('TeacherAttendancePayroll');
const ordinary = overrides => ({
  id:'regular',studentId:'s',teacherId:'t',subjectId:'guitar',startDate:'2026-12-01',active:true,
  periodNo:1,systemPeriodNo:1,lessonCount:4,usedCount:0,expectedAmount:2800,paidAmount:2800,discount:0,
  planId:'normal',planSnapshot:{id:'normal',amount:2800,lessonCount:4,splitType:'ratio',splitValue:0.6,splitSource:'manager'},
  ...overrides
});
const trial = overrides => ordinary({
  id:'one',periodNo:2,systemPeriodNo:2,startDate:today,usedCount:0,lessonCount:1,expectedAmount:0,paidAmount:0,
  planId:'trial-one-guitar',planSnapshot:{id:'trial-one-guitar',name:'免費體驗',amount:0,lessonCount:1,splitType:'fixed',splitValue:537,splitSource:'manager'},
  ...overrides
});
const lesson = overrides => ({
  id:'first',sourceId:'first',fixedCourseId:'course',type:'fixed',roomId:'room',status:'scheduled',
  studentIds:['s'],teacherId:'t',subjectId:'guitar',date:today,startTime:'14:00',endTime:'15:00',
  tuitionPeriodId:'regular',teacherPayAdjustment:95,teacherPayAdjustmentReason:'other pricing',...overrides
});
function setup(periods,events) {
  memory.rows.clear();
  for (const p of periods) memory.rows.set('coursePortalTuitionPeriods/'+p.id,structuredClone(p));
  api.use(events);
}
const request = e => ({teacherId:e.teacherId,sourceDate:e.date,sourceEventId:e.id,sourceCourseId:e.fixedCourseId});
const visible = async date => (await api.schedule({refreshDates:[date],includeIntroTrialLabels:true})).events;

for (const [minutes,endTime] of [[30,'14:30'],[60,'15:00'],[90,'15:30']]) {
  test(minutes+' min: choose one trial over an earlier regular period, pay once in full and resume regular pricing',async()=>{
    const first=lesson({endTime}), next=lesson({id:'second',sourceId:'second',fixedCourseId:'other',startTime:'17:00',endTime:'18:00',teacherPayAdjustment:0});
    const periods=[ordinary(),trial()];
    setup(periods,[first,next]);
    const before=await visible(today);
    assert.equal(before[0].lessonPlanLabel,label);
    assert.notEqual(before[1].lessonPlanLabel,label);
    const preview=await api.teacher({...request(first),attendancePreview:true});
    assert.equal(preview.halfHourPlan,false);
    assert.deepEqual(records(),[]);
    const result=await api.teacher({...request(first),teacherPayAdjustment:999,schoolSponsoredPay:999});
    assert.equal(result.attendanceLessonUnits,1);
    assert.equal(result.attendanceDurationMinutes,minutes);
    assert.equal(records()[0].periodId,'one');
    assert.equal(records()[0].deducted,true);
    assert.deepEqual(records()[0].periodAllocations,[{periodId:'one',lessonUnits:1}]);
    assert.deepEqual(api.effective(periods,[],records()).map(row=>row.usedCount),[0,1]);
    const [pay] = salaries();
    assert.equal(pay.teacherAmount,537);
    assert.equal(pay.teacherPayAdjustment,0);
    assert.equal(pay.teacherPayAdjustmentReason,'');
    assert.equal(pay.lessonPrice,0);
    assert.equal(pay.collectedAmount,0);
    assert.equal(pay.payrollExcluded,false);
    assert.equal(pay.schoolShare,-537);
    assert.equal((await api.payroll('2026-12','t')).teacherPayroll[0].teacherAmount,537);
    await assert.rejects(api.teacher(request(first)),/已經/);
    assert.equal(salaries().length,1);
    first.status='attended';
    const after=await visible(today);
    assert.equal(after[0].lessonPlanLabel,label);
    assert.notEqual(after[1].lessonPlanLabel,label);
    await api.manager({...request(next),status:'attended'});
    assert.equal(records()[1].periodId,'regular');
    assert.equal(salaries()[1].teacherAmount,420);
    assert.deepEqual(entries('TuitionPaymentRequests'),[]);
    assert.deepEqual(entries('TuitionPaymentTransactions'),[]);
  });
}

test('a future week does not reoffer the pending trial; a dated sponsorship is paid independently',async()=>{
  const first=lesson(), next=lesson({date:later,id:'later',sourceId:'later'});
  setup([trial()],[first,next]);
  assert.equal((await visible(today))[0].lessonPlanLabel,label);
  assert.notEqual((await visible(later))[0].lessonPlanLabel,label);
  assert.equal((await api.schedule({weekStart:today,includeIntroTrialLabels:true})).events[0].lessonPlanLabel,label);
  first.schoolSponsored=true;first.schoolSponsoredPay=420;
  assert.equal((await visible(today))[0].lessonPlanLabel,label);
  assert.equal((await visible(later))[0].lessonPlanLabel,label);
  await api.teacher(request(first));
  assert.equal(salaries()[0].teacherAmount,420);
  assert.equal(records()[0].deducted,false);
  first.status='attended';
  assert.equal((await visible(today))[0].lessonPlanLabel,label);
  assert.equal((await visible(later))[0].lessonPlanLabel,label);
  setup([],[first]);
  assert.equal((await visible(today))[0].lessonPlanLabel,label);
});

test('teacher, student, subject and inclusive dates must match, gifts and special lessons never consume trial',()=>{
  const p=trial(), e=lesson(), pick=(row,event=e)=>api.candidate([row],event,'s',event.date);
  assert.equal(pick(p).id,p.id);
  assert.equal(api.identify({planSnapshot:p.planSnapshot}),true);
  for(const change of [{teacherId:''},{subjectId:''},{studentId:'other'},{teacherId:'other'},{subjectId:'piano'},
    {active:false},{voidedLessonCount:1},{usedCount:1},{startDate:later},{expiryDate:'2026-12-26'}]) {
    assert.equal(pick({...p,...change}),null);
  }
  for(const change of [{schoolSponsored:true},{specialLesson:true},{portalAction:'teacher_gift'},{type:'teacher_gift'}]) {
    assert.equal(pick(p,{...e,...change}),null);
  }
  const gift=lesson({specialLesson:true,portalAction:'teacher_gift'});
  const free=trial({planId:'intro-gift-guitar',planSnapshot:{amount:0,splitType:'none',splitValue:0}});
  assert.equal(api.calculate(gift,[],today).teacherAmount,0);
  assert.equal(api.calculate(e,[{studentId:'s',period:free}],today).baseTeacherAmount,0);
  assert.equal(api.labels([e],{s:{periods:[free],attendance:[]}})[0].lessonPlanLabel,'免費試上');
});

test('malformed trial salary cannot silently use zero, a historical split or an ordinary period',async()=>{
  for(const values of [{splitValue:0},{splitValue:undefined},{splitValue:0.5},{splitValue:1000001},{splitType:'none'},{splitType:'ratio'},{amount:499}]) {
    const p=trial(), e=lesson();
    Object.assign(p.planSnapshot,values);
    setup([ordinary(),p],[e]);
    await assert.rejects(api.teacher(request(e)),/老師本堂實領/);
    assert.deepEqual(records(),[]);
    assert.deepEqual(salaries(),[]);
  }
});

test('trial alone never renews or sends a payment reminder, same-day cancellation restores its single use',async()=>{
  const first=lesson(), next=lesson({id:'other',sourceId:'other',fixedCourseId:'other',startTime:'17:00',endTime:'18:00'});
  const p=trial();
  setup([p],[first,next]);
  await api.teacher(request(first));
  const periods=api.effective([p],[],records());
  assert.equal(api.renewal({periods,event:next,studentId:'s',sourceDate:today}),null);
  assert.deepEqual(api.reminders({periods}),[]);
  await assert.rejects(api.teacher(request(next)),/不會自動續期/);
  assert.equal(entries('TuitionPeriods').length,1);
  assert.deepEqual(entries('TuitionPaymentRequests'),[]);
  first.status='attended';
  await api.cancel(request(first));
  assert.equal(api.effective([p],[],records())[0].usedCount,0);
  assert.equal(salaries()[0].active,false);
  first.status='scheduled';
  await api.teacher(request(first));
  assert.equal(salaries().length,1);
  assert.equal(salaries()[0].teacherAmount,537);
});

test('only a regular plan can be renewed or prepaid after the trial, without reusing its period number',async()=>{
  const periods=[ordinary({usedCount:4}),trial({usedCount:1})];
  setup(periods,[]);
  assert.deepEqual(api.reminders({periods}),[]);
  const {period,paymentRequest}=api.renewal({periods,event:lesson(),studentId:'s',sourceDate:today});
  assert.equal(period.planId,'normal');
  assert.equal(period.periodNo,3);
  assert.equal(period.systemPeriodNo,3);
  assert.equal(paymentRequest.expectedAmount,2800);
  const advance={studentId:'s',subjectId:'guitar',teacherId:'t',items:[],prepayCount:1,prepayUnit:2800,expectedAmount:2800,prepaySourceId:'regular'};
  assert.equal((await api.ledger(advance)).source.id,'regular');
  await assert.rejects(api.ledger({...advance,prepaySourceId:'one'}));
});

test('absence before attendance does not consume the one-time trial or start billing',async()=>{
  const first=lesson(), p=trial();
  setup([p],[first]);
  await api.state({...request(first),state:'absent'});
  assert.equal(records()[0].deducted,false);
  assert.equal(api.effective([p],[],records())[0].usedCount,0);
  assert.deepEqual(salaries(),[]);
  assert.deepEqual(entries('TuitionPaymentRequests'),[]);
});
