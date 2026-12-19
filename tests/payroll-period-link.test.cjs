'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),Module=require('module'),vm=require('vm');
const root=path.resolve(__dirname,'..');
const fixture=fs.readFileSync(path.join(__dirname,'course-portal.test.js'),'utf8');
const source=fs.readFileSync(path.join(root,'functions/coursePortal.js'),'utf8');
const backend=source+'\nmodule.exports.linked={payrollWithCurrentPeriods,attendancePayrollCalculation,refreshPayrollPeriodLinks};';
const context={root,backend,Module,require,module,path};vm.createContext(context);
vm.runInContext(fixture.slice(fixture.indexOf('function backendFixtureDocument('),fixture.indexOf('function mirrorFixture(')),context);
const api=context.loadBackendForScheduleTests({collections:{}}).linked;
const period=(id='period_p',studentId='s',amount=2800)=>({id,studentId,subjectId:'guitar',lessonCount:4,expectedAmount:amount,discount:0,planSnapshot:{name:'外聘(6/4)'+amount,amount,splitType:'ratio',splitValue:.6,splitSource:'manager'}});
const row={id:'r',studentId:'s',teacherId:'t',subjectId:'guitar',date:'2026-09-04',sourcePaymentId:'p',lessonPrice:700,teacherAmount:0,splitType:'none',splitValue:0};
test('all teachers and both legacy/new records follow only the corrected period, without mutating audit records',()=>{
 for(const teacherId of ['t','other']){let r={...row,teacherId};let changed=api.payrollWithCurrentPeriods([r],[period()])[0];assert.equal(changed.teacherAmount,420);assert.equal(changed.allotRate,.6);assert.equal(changed.planSnapshot.name,'外聘(6/4)2800');assert.equal(r.teacherAmount,0);assert.equal(api.payrollWithCurrentPeriods([r],[period('different')])[0].teacherAmount,0);assert.equal(api.payrollWithCurrentPeriods([r],[period('period_p','other')])[0].teacherAmount,0);assert.equal(api.payrollWithCurrentPeriods([changed],[period('period_p','s',3200)])[0].teacherAmount,480);}
});
test('group and cross-period allocations preserve untouched plans, half lessons, cash and special adjustments',()=>{
 const old=period();old.planSnapshot.splitType='none';old.planSnapshot.splitValue=0;
 const other=period('p2','s2');other.planSnapshot.splitType='fixed';other.planSnapshot.splitValue=500;
 const event={studentIds:['s','s2'],teacherId:'t',date:'2026-09-04',teacherPayAdjustment:50};
 const initial={...event,...api.attendancePayrollCalculation(event,[{studentId:'s',period:old,lessonUnits:.5},{studentId:'s2',period:other,lessonUnits:1}],event.date),collectedAmount:800};
 const changed=api.payrollWithCurrentPeriods([initial],[period()])[0];assert.equal(changed.teacherAmount,760);assert.equal(changed.collectedAmount,800);assert.equal(changed.teacherPayAdjustment,50);
 const crossEvent={studentIds:['s'],teacherId:'t',date:'2026-09-04'};const next=period('next');next.planSnapshot.splitValue=.7;
 const cross={...crossEvent,...api.attendancePayrollCalculation(crossEvent,[{studentId:'s',period:old,lessonUnits:.5},{studentId:'s',period:next,lessonUnits:.5}],crossEvent.date)};
 assert.equal(api.payrollWithCurrentPeriods([cross],[period()])[0].teacherAmount,455);
});
test('cancelled, uncorrected free classes and teacher gifts are preserved; manual adjustment is never doubled',()=>{
 const free={...row,lessonPrice:0,teacherAmount:420,teacherPayAdjustment:420,teacherPayAdjustmentReason:'教室贈課程'};
 const freePeriod=period();freePeriod.planSnapshot.splitSource='unresolved';freePeriod.expectedAmount=0;
 assert.equal(api.payrollWithCurrentPeriods([free],[freePeriod])[0].teacherAmount,420);
 assert.equal(api.payrollWithCurrentPeriods([{...row,active:false}],[period()])[0].teacherAmount,0);
 assert.equal(api.payrollWithCurrentPeriods([{...row,specialLesson:true}],[period()])[0].teacherAmount,0);
 const adjusted=api.payrollWithCurrentPeriods([{...row,teacherPayAdjustment:50,teacherAmount:50}],[period()])[0];assert.equal(adjusted.teacherAmount,470);assert.equal(api.payrollWithCurrentPeriods([adjusted],[period()])[0].teacherAmount,470);
});
test('invalid revised plans keep prior amount and expose a diagnostic instead of silently showing zero',()=>{
 const invalid=period();invalid.lessonCount=0;const output=api.payrollWithCurrentPeriods([{...row,teacherAmount:420}],[invalid])[0];assert.equal(output.teacherAmount,420);assert.ok(output.payrollPeriodError);
});
test('desktop and mobile payroll show student names without schedule times and retain adjustment reasons',()=>{
 for(const file of ['course-scheduler.js','operations-course-inline-runtime.js']){const text=fs.readFileSync(path.join(root,file),'utf8');const render=text.slice(text.indexOf('  function renderTeacherPayroll('),text.indexOf('  function openTeacherAdjustment('));assert.doesNotMatch(render,/row.startTime|row.endTime|row.durationMinutes/);assert.match(render,/teacherPayAdjustmentReason/);}
});
test('explicitly revised zero-tuition plans retain fixed teacher pay and single-lesson additions',()=>{
 const free=period();free.expectedAmount=free.planSnapshot.amount=0;free.planSnapshot.splitType='fixed';free.planSnapshot.splitValue=420;
 assert.equal(api.payrollWithCurrentPeriods([row],[free])[0].teacherAmount,420);
 free.planSnapshot.splitType='none';free.planSnapshot.splitValue=0;
 assert.equal(api.payrollWithCurrentPeriods([{...row,teacherPayAdjustment:420}],[free])[0].teacherAmount,420);
});

const group = {teacherId:'teacher', studentIds:['pair'], subjectId:'guitar', date:'2026-12-19'};
const soloLesson = {memberId:'one', memberName:'甲同學', amount:700, originalAmount:900};
function payForLesson(course, single = null, extra = {}) {
  const event = {...group, soloLesson:single, ...extra};
  const payroll = api.attendancePayrollCalculation(event, [{studentId:'pair', period:course, lessonUnits:1}], group.date);
  return {...group, ...payroll};
}
test('one shared four-lesson period has three regular payroll entries and one final solo price, including on recalculation', () => {
  const course = period('term','pair',3600);
  const attendance = [payForLesson(course), payForLesson(course), payForLesson(course), payForLesson(course, soloLesson)];
  const updated = {...course, expectedAmount:3400, soloBaseExpectedAmount:3600, soloLessons:[soloLesson]};
  for (const rows of [attendance, api.payrollWithCurrentPeriods(attendance,[updated])]) {
    assert.deepEqual(rows.map(r => r.lessonPrice), [900,900,900,700]);
    assert.deepEqual(rows.map(r => r.teacherAmount), [540,540,540,420]);
    assert.equal(rows.reduce((sum,r) => sum + r.schoolShare,0),1360);
    assert.equal(rows.reduce((sum,r) => sum + r.collectedAmount,0),0);
    assert.equal(rows[3].soloLesson.memberName,'甲同學');
    assert.equal(rows[3].payrollCalculation.inputs.soloLesson.amount,700);
    assert.equal(rows[3].payrollCalculation.students.length,1);
    assert.equal(rows[3].payrollCalculation.students[0].outputs.teacherPayLessonPrice,700);
  }
  // A normal sign-in after cancellation must clear the prior solo flag in merge writes.
  const normal = payForLesson(updated);
  assert.equal(normal.soloLesson,null);
  assert.equal(normal.payrollCalculation.inputs.soloLesson,null);
  assert.equal(normal.teacherAmount,540);
  const changed = {...updated,planSnapshot:{...updated.planSnapshot,splitValue:70}};
  const archived = {...attendance[3],soloLesson:undefined};
  assert.equal(api.payrollWithCurrentPeriods([archived],[changed])[0].teacherAmount,490);
});
test('single-lesson final price skips repeat discounts and respects fixed pay, no-pay plans and manual adjustments', () => {
  const course = {...period('term','pair',4000),discountType:'ratio',discount:.1,payByDiscount:true};
  assert.equal(payForLesson(course).teacherAmount,540);
  const adjusted = {...course, expectedAmount:3400, discount:0, discountType:'amount',
    soloBaseExpectedAmount:4000, soloBaseDiscount:.1, soloBaseDiscountType:'ratio'};
  assert.equal(payForLesson(adjusted).teacherAmount,540);
  assert.equal(payForLesson({...adjusted,soloCreditApplied:200}).lessonPrice,900);
  const entry = payForLesson(course,soloLesson,{teacherPayAdjustment:50});
  assert.equal(entry.baseTeacherAmount,420);
  assert.equal(entry.teacherAmount,470);
  assert.equal(entry.schoolShare,230);
  assert.equal(api.payrollWithCurrentPeriods([entry],[course])[0].teacherAmount,470);
  for(const [splitType,splitValue] of [['fixed',450],['none',0]]) {
    const plan = {...course,planSnapshot:{...course.planSnapshot,splitType,splitValue}};
    const result = payForLesson(plan,soloLesson);
    assert.equal(result.teacherAmount,splitValue);
    assert.equal(result.lessonPrice,700);
  }
});
test('a solo lesson cannot multiply one charge over several students, units or allocations', () => {
  const course = period('term','pair',3600);
  const event = {...group, soloLesson};
  const part = {studentId:'pair',period:course,lessonUnits:1};
  for (const amount of [-1,0,1.5,NaN,Infinity]) assert.throws(()=>payForLesson(course,{...soloLesson,amount}));
  assert.throws(()=>api.attendancePayrollCalculation(event,[part,part],group.date));
  assert.throws(()=>api.attendancePayrollCalculation(event,[{...part,lessonUnits:2}],group.date));
  assert.throws(()=>payForLesson(course,soloLesson,{type:'teacher_gift'}));
});
