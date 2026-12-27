'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), vm = require('node:vm');
const {database} = require('./helpers/security-fixtures.cjs');
const root = path.resolve(__dirname, '..'), memory = database();
const fixture = fs.readFileSync(path.join(__dirname, 'course-portal.test.js'), 'utf8');
// Firestore merge:true also preserves omitted keys of nonempty nested maps.
// The shared fixture normally merges only top-level fields.
const transaction = memory.db.runTransaction;
memory.db.runTransaction = task => transaction(tx => {
  const set = tx.set;
  tx.set = (ref,value,options) => {
    const prior = memory.rows.get(ref.path)?.payrollCalculation?.inputs;
    const incoming = value.payrollCalculation?.inputs;
    if (options?.merge && prior && incoming && Object.keys(incoming).length) {
      value = {...value,payrollCalculation:{...value.payrollCalculation,inputs:{...prior,...incoming}}};
    }
    return set(ref,value,options);
  };
  return task(tx);
});
// Resolve only a server-side lesson, never a client-provided price. The real
// attendance, period resolution, payroll and cancellation transactions use memory.
const backend = fs.readFileSync(path.join(root, 'functions/coursePortal.js'), 'utf8') + `
let current, tuitionReads;
currentTaipeiDay = () => '2026-12-27';
requireSession = async () => ({role:'teacher', teacherId:current.teacherId});
scheduleBundle = async () => {
  if (current.settingsChanged) await scheduleVersionRef().set({version:1});
  const settings = (await db.collection('coursePortalLessonSettings').get()).docs.map(doc=>doc.data());
  const [lesson] = applyLessonSettings([current],settings);
  const event = publicEvent(lesson,{students:{},teachers:{},rooms:{},subjects:{}},current.teacherId);
  return {events:[event]};
};
scheduleChangeDocsByDateRange = async () => [];
taipeiDateTimeMillis = () => 0;
mirrorRowsByDateRange = async () => [];
// The in-memory Firestore fixture supports equality and "in", but no range filters.
portalRowsByDateRange = async (name,start,end,teacherId) =>
  (await db.collection(name).get()).docs.map(doc=>doc.data()).filter(row =>
    row.date >= start && row.date <= end && (!teacherId || row.teacherId === teacherId));
mirrorRowsByField = async type => {
  if (type !== 'tuitionPeriods') return [];
  tuitionReads++;
  return (await db.collection(TUITION_PERIODS).get()).docs.map(doc=>doc.data());
};
assignNewSystemPeriodNumbers = async periods => periods;
queueCoursePortalNotice = async () => {};
queueTeacherAttendanceDecision = async () => {};
const requestFor = fn => args => fn({sourceDate:current.date,sourceEventId:current.id,sourceCourseId:current.fixedCourseId,...args});
module.exports.sponsored = {
  use:event=>{current=event; tuitionReads=0;}, reads:()=>tuitionReads,
  run:requestFor(teacherAttendance), late:requestFor(teacherLateAttendance), manager:requestFor(adminSetAttendance),
  settings:requestFor(adminSaveLessonSettings),
  cancel:requestFor(teacherAttendanceCancellationRequest), review:adminAttendanceCancellationAction,
  absence:requestFor(teacherLessonState), options:requestFor(teacherAttendanceCorrectionOptions),
  refresh:payrollWithCurrentPeriods, effective:applyPortalAttendanceToPeriods,
  monthly:teacherPayrollMonthData, visible:teacherVisiblePayroll, bundle:scheduleBundle
};`;
const context = {root,backend,Module,require,module,path};
vm.createContext(context);
vm.runInContext(fixture.slice(fixture.indexOf('function backendFixtureDocument('), fixture.indexOf('function mirrorFixture(')),context);
context.createBackendFixtureDb = () => memory.db;
const api = context.loadBackendForScheduleTests({collections:{}}).sponsored;
const rows = name => [...memory.rows].filter(([key])=>key.startsWith('coursePortal'+name+'/')).map(([,value])=>value);
const records = () => rows('AttendanceRecords');
const salaries = () => rows('TeacherAttendancePayroll');
function setup(overrides={}) {
  memory.rows.clear();
  const event = {id:'lesson',sourceId:'lesson',fixedCourseId:'course',type:'fixed',
    studentIds:['student'],teacherId:'teacher',subjectId:'guitar',date:'2026-12-27',roomId:'room',
    startTime:'14:00',endTime:'15:00',status:'scheduled',schoolSponsored:true,schoolSponsoredPay:420,
    teacherPayAdjustment:85,teacherPayAdjustmentReason:'old adjustment',...overrides};
  api.use(event);
  return event;
}
function period(overrides={}) {
  const row = {id:'p1',periodNo:1,active:true,studentId:'student',teacherId:'teacher',subjectId:'guitar',
    startDate:'2026-11-10',lessonCount:4,usedCount:0,voidedLessonCount:3,expectedAmount:2800,discount:2800,
    discountType:'amount',paidAmount:0,lessonAdjustments:[2,3,4].map(slotNo=>({slotNo,type:'void',amount:0})),
    planId:'plan',planSnapshot:{id:'plan',amount:2800,lessonCount:4,splitSource:'manager',splitType:'ratio',splitValue:0.6},
    ...overrides};
  memory.rows.set('coursePortalTuitionPeriods/'+row.id,structuredClone(row));
  return row;
}
function verify(pay) {
  assert.equal(records().length,1);
  const [attendance] = records();
  assert.equal(attendance.status,'attended');
  assert.equal(attendance.deducted,false);
  assert.equal(attendance.periodId,'');
  assert.deepEqual(attendance.periodAllocations,[]);
  assert.equal(salaries().length,1);
  const [salary] = salaries();
  assert.equal(salary.active,true);
  assert.equal(salary.teacherAmount,pay);
  assert.equal(salary.baseTeacherAmount,pay);
  assert.equal(salary.teacherPayAdjustment,0);
  assert.equal(salary.schoolShare,-pay);
  assert.equal(salary.teacherPayable,true);
  assert.equal(salary.payrollExcluded,false);
  assert.equal(salary.periodId,'');
  assert.deepEqual(salary.tuitionPeriodIds,{});
  assert.equal(salary.tuitionAmount,0);
  assert.equal(salary.lessonPrice,0);
  assert.equal(salary.collectedAmount,0);
  assert.equal(salary.payrollCalculation.outputs.teacherAmount,pay);
  const [status] = rows('ScheduleChanges');
  assert.equal(status.event.type,'fixed');
  assert.equal(status.event.specialLesson,false);
  assert.equal(status.event.tuitionPeriodId,'');
  assert.equal(status.event.attendanceLessonUnits,0);
  assert.equal(api.reads(),0);
  assert.deepEqual(rows('TuitionPaymentRequests'),[]);
  assert.deepEqual(rows('TuitionPaymentTransactions'),[]);
}

test('school covers one lesson without a period; preview, duplicate, monthly payroll and same-day re-sign',async()=>{
  const event = setup();
  assert.doesNotMatch(JSON.stringify(await api.bundle()),/schoolSponsored/);
  assert.equal((await api.run({attendancePreview:true})).ok,true);
  assert.equal(memory.rows.size,0);
  const signed = await api.run({schoolSponsored:false,schoolSponsoredPay:9000,teacherPayAdjustment:5000});
  assert.equal(signed.attendanceLessonUnits,0);
  assert.equal(signed.schoolSponsored,undefined);
  verify(420);
  await assert.rejects(api.run({}),/已經/);
  assert.equal(salaries().length,1);
  const month = await api.monthly('2026-12','teacher');
  assert.equal(month.teacherPayroll.length,1);
  assert.equal(month.teacherPayroll[0].teacherAmount,420);
  assert.doesNotMatch(JSON.stringify(api.visible(month.teacherPayroll[0])),/schoolSponsored/);
  event.status='attended';
  assert.equal((await api.cancel({})).sameDay,true);
  assert.equal(salaries()[0].active,false);
  assert.equal(records()[0].active,false);
  assert.deepEqual(rows('AttendanceCorrections'),[]);
  event.status='scheduled';
  await api.run({});
  verify(420);
  assert.deepEqual(rows('TuitionPeriods'),[]);
});

test('fully discounted period, pre-created next period and existing correction stay untouched',async()=>{
  const event = setup({schoolSponsoredPay:538,tuitionPeriodId:'p1',tuitionPeriodIds:{student:'p1'}});
  const original = period(), next = period({id:'p2',periodNo:2,discount:0,voidedLessonCount:0,lessonAdjustments:[]});
  const pending = {id:'slot',studentId:'student',teacherId:'teacher',subjectId:'guitar',status:'pending',periodId:'p1'};
  memory.rows.set('coursePortalAttendanceCorrections/slot',pending);
  assert.deepEqual((await api.options({})).corrections,[]);
  await assert.rejects(api.run({correctionIds:{student:'slot'}}));
  await assert.rejects(api.run({soloLesson:{amount:900}}));
  await assert.rejects(api.run({attendanceDurationMinutes:90}));
  await api.run({returnCorrectionChoice:true});
  verify(538);
  assert.deepEqual(rows('AttendanceCorrections'),[pending]);
  assert.deepEqual(rows('TuitionPeriods'),[original,next]);
  assert.deepEqual(api.effective([original,next],[],records()),[original,next]);
  const stale = structuredClone(salaries()[0]);
  stale.payrollCalculation.students[0].periodId='p2';
  assert.equal(api.refresh([stale],[next])[0].teacherAmount,538);
  event.status='attended';
  await api.manager({teacherId:'teacher',status:'scheduled'});
  assert.equal(records()[0].periodId,'');
  assert.deepEqual(api.effective([original,next],[],records()),[original,next]);
  assert.equal(salaries()[0].active,false);
  assert.deepEqual(rows('AttendanceCorrections'),[pending]);
});

test('manager sign-in does not touch a completed period; next regular lesson still uses the available period',async()=>{
  const event = setup({endTime:'14:30',schoolSponsoredPay:315});
  const exhausted = period({usedCount:1});
  await api.manager({teacherId:'teacher',status:'attended'});
  verify(315);
  assert.deepEqual(rows('TuitionPeriods'),[exhausted]);
  period({id:'p2',periodNo:2,discount:0,voidedLessonCount:0,lessonAdjustments:[]});
  api.use({...event,id:'other',sourceId:'other',fixedCourseId:'course2',schoolSponsored:false,
    teacherPayAdjustment:0,endTime:'15:00'});
  await api.run({schoolSponsored:true,schoolSponsoredPay:9090});
  assert.equal(records()[1].periodId,'p2');
  assert.equal(records()[1].deducted,true);
  assert.equal(salaries()[1].teacherAmount,420);
  assert.equal(salaries()[1].lessonPrice,700);
});

test('late sign-in and approved cancellation do not create a replacement slot',async()=>{
  const event = setup({date:'2026-12-26'});
  await api.late({});
  verify(420);
  assert.equal(rows('TeacherAdjustments')[0].amount,-50);
  event.status='attended';
  const request = await api.cancel({reason:'mistake'});
  assert.equal((await api.review({id:request.requestId,action:'approve'})).status,'approved');
  assert.equal(salaries()[0].active,false);
  assert.equal(records()[0].periodId,'');
  assert.deepEqual(records()[0].periodAllocations,[]);
  assert.deepEqual(rows('AttendanceCorrections'),[]);
  assert.deepEqual(rows('TuitionPeriods'),[]);
});

test('absence is unpaid, consumes no lesson and creates no payment request',async()=>{
  const event = setup();
  const result = await api.absence({state:'absent',sourceDate:event.date,sourceEventId:event.id,sourceCourseId:event.fixedCourseId});
  assert.match(result.message,/不扣堂/);
  assert.equal(records()[0].deducted,false);
  assert.equal(records()[0].periodId,'');
  assert.deepEqual(records()[0].periodAllocations,[]);
  assert.deepEqual(rows('TuitionPaymentRequests'),[]);
  assert.deepEqual(salaries(),[]);
  assert.equal(api.reads(),0);
});

test('invalid manager price, conflicting gift flags or concurrent setting change fail closed',async()=>{
  for (const overrides of [{schoolSponsoredPay:0},{schoolSponsoredPay:-10},{schoolSponsoredPay:1.5},
    {schoolSponsoredPay:undefined},{specialLesson:true},{portalAction:'teacher_gift'},{settingsChanged:true}]) {
    setup(overrides);
    await assert.rejects(api.run({schoolSponsoredPay:999}));
    assert.deepEqual(records(),[]);
    assert.deepEqual(salaries(),[]);
    assert.deepEqual(rows('TuitionPaymentRequests'),[]);
  }
});

const settings = overrides => api.settings({kind:'schoolSponsored', date:'2026-12-27',
  teacherId:'teacher', studentId:'student',...overrides});
const preview = () => settings({preview:true});
const save = ({sponsorVersion},pay) => settings({sponsorVersion,schoolSponsored:pay!==null,schoolSponsoredPay:pay});

test('manager preview uses the original split despite full discount and voids; save and teacher check-in lock the price',async()=>{
  const event = setup({schoolSponsored:false,schoolSponsoredPay:0,teacherPayAdjustment:0,tuitionPeriodId:'p1'});
  const original = period();
  const first = await preview();
  assert.equal(first.defaultPay,420);
  assert.equal(first.schoolSponsored,false);
  assert.deepEqual(rows('LessonSettings'),[]);
  await assert.rejects(save(first,0));
  await assert.rejects(save(first,45.5));
  await save(first,first.defaultPay);
  const enabled = await preview();
  assert.equal(enabled.schoolSponsored,true);
  assert.equal(enabled.schoolSponsoredPay,420);
  await assert.rejects(save(first,560),/已變更/);
  await assert.rejects(settings({kind:'teacherPay',amount:80,reason:'conflict'}));
  api.use(event);
  await api.run({});
  verify(420);
  // Even if the client and visible schedule still claim this is unsigned,
  // the atomic lesson lock must prevent changes after the teacher signs.
  await assert.rejects(save(enabled,540),/已簽到/);
  await assert.rejects(save(enabled,null),/已簽到/);
  assert.equal(rows('LessonSettings')[0].fields.schoolSponsoredPay,420);
  assert.deepEqual(rows('TuitionPeriods'),[original]);
});

test('manager can change a manual price or disable sponsorship before signing; no price is inferred without a period',async()=>{
  const event = setup({schoolSponsored:false,schoolSponsoredPay:0,teacherPayAdjustment:0});
  const first = await preview();
  assert.equal(first.defaultPay,null);
  await save(first,450);
  await save(await preview(),525);
  assert.equal((await preview()).schoolSponsoredPay,525);
  for (const other of [{date:'2026-12-28'},{teacherId:'other'},{studentIds:['other']},
    {studentIds:['student','other']},{subjectId:'other'},{type:'trial'},{specialLesson:true}]) {
    api.use({...event,...other});
    assert.notEqual((await api.bundle()).events[0].schoolSponsored,true);
  }
  api.use(event);
  await save(await preview(),null);
  const disabled = await preview();
  assert.equal(disabled.schoolSponsored,false);
  assert.equal(disabled.schoolSponsoredPay,0);
  await assert.rejects(api.run({schoolSponsored:true,schoolSponsoredPay:999}),/找不到/);
  assert.deepEqual(records(),[]);
  await save(disabled,525);
  api.use(event);
  await api.run({});
  verify(525);
  assert.deepEqual(rows('TuitionPeriods'),[]);
});

test('same-day cancellation unlocks settings; disabling then signing restores normal single deduction and salary',async()=>{
  const event = setup({schoolSponsored:false,schoolSponsoredPay:0,teacherPayAdjustment:0,tuitionPeriodId:'p1'});
  const ordinary = period({discount:0});
  await save(await preview(),565);
  await api.run({});
  assert.equal(salaries()[0].teacherAmount,565);
  event.status='attended';
  await api.cancel({});
  event.status='scheduled';
  await save(await preview(),null);
  await api.run({});
  assert.equal(records().length,1);
  assert.equal(records()[0].deducted,true);
  assert.equal(records()[0].periodId,'p1');
  assert.equal(api.effective([ordinary],[],records())[0].usedCount,1);
  assert.equal(salaries().length,1);
  assert.equal(salaries()[0].teacherAmount,420);
  assert.equal(salaries()[0].lessonPrice,700);
  assert.equal(salaries()[0].schoolSponsored,false);
  const corrected = {...ordinary,expectedAmount:3200};
  assert.equal(api.refresh(salaries(),[corrected])[0].teacherAmount,480);
});
