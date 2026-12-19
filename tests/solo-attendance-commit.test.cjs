'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict'), fs=require('fs'), path=require('path'), Module=require('module'), vm=require('vm');
const {database}=require('./helpers/security-fixtures.cjs');
const root=path.resolve(__dirname,'..'),memory=database();
const fixture=fs.readFileSync(path.join(__dirname,'course-portal.test.js'),'utf8');
const backend=fs.readFileSync(path.join(root,'functions/coursePortal.js'),'utf8')+`
let example;
currentTaipeiDay=()=> example.date;
requireSession=async()=>({role:'teacher',teacherId:example.teacherId});
teacherAttendanceEvent=async()=>({event:example,sourceDate:example.date,sourceEventId:example.id,sourceCourseId:example.fixedCourseId});
mirrorRowsByDateRange=async()=>[];
mirrorRowsByField=async(type)=>type==='tuitionPeriods'?await db.runTransaction(tx=>studentPaymentLedger(tx,'a')):[];
assignNewSystemPeriodNumbers=async periods=>periods;
module.exports.soloTest={use:e=>example=e,run:applyTeacherAttendance,manager:adminSetAttendance,
 cancel:async()=>cancelTeacherAttendanceSameDay({teacherId:'t'},await teacherAttendanceEvent(),'test'),
 price:soloPeriodPrice,plan:attendancePeriodPayroll,read:applyPortalAttendanceToPeriods,
 lesson:publicEvent,quote:buildTuitionPaymentCandidates,ledger:row=>db.runTransaction(tx=>checkoutLedger(tx,row)),
 advance:buildAttendanceTuitionRollover,fields:solo.publicFields,checkout};
`;
const context={root,backend,Module,require,module,path};
vm.createContext(context);
vm.runInContext(fixture.slice(fixture.indexOf('function backendFixtureDocument('),fixture.indexOf('function mirrorFixture(')),context);
context.createBackendFixtureDb=()=>memory.db;
const api=context.loadBackendForScheduleTests({collections:{}}).soloTest;
const pp='coursePortalTuitionPeriods/', ar='coursePortalAttendanceRecords/', pr='coursePortalTeacherAttendancePayroll/';
const entries=prefix=>[...memory.rows].filter(([k])=>k.startsWith(prefix)).map(([,v])=>v);
const group={id:'a',memberIds:['a','b'],memberNames:['甲','乙'],startDate:'2026-10-01',active:true};
const data={soloLesson:{memberId:'b',amount:700,memberName:'不可信',originalAmount:1}};
test('existing and future shared pairs across subjects expose both choices only on their own lessons',()=>{
  const {projectCourseGroups}=require('../functions/courseGroups');
  for(const [subjectId,date,studentIds] of [
    ['violin','2026-12-19',['a','b']],['piano','2026-12-19',['a']],['guitar','2027-02-01',['a']]
  ]){
    const pair={...group,name:'甲乙',startDate:date==='2027-02-01'?date:group.startDate};
    const people=[{id:'a',name:'甲'},{id:'b',name:'乙'},{id:'c',name:'丙'}];
    const raw={id:'e',date,type:'fixed',teacherId:'t',subjectId,studentIds,startTime:'16:00',endTime:'17:00'};
    const lesson=(groups,event=raw)=>{
      const students=Object.fromEntries(projectCourseGroups('students',people,groups).map(s=>[s.id,s]));
      const [projected]=projectCourseGroups('events',[event],groups);
      return api.lesson(projected,{students,rooms:{},teachers:{},subjects:{}},'t');
    };
    assert.deepEqual(lesson([pair]).soloMembers,[{id:'a',name:'甲'},{id:'b',name:'乙'}]);
    assert.equal(lesson([]).soloMembers,undefined);
    assert.equal(lesson([{...pair,active:false}]).soloMembers,undefined);
    assert.equal(lesson([pair],{...raw,studentIds:['a','c']}).soloMembers,undefined);
    assert.equal(lesson([{...pair,memberIds:['a','b','c'],memberNames:['甲','乙','丙']}]).soloMembers,undefined);
  }
});
function setup(paid=0) {
  memory.rows.clear();
  memory.rows.set('coursePortalStudentGroups/a',group);
  const period={id:'p',studentId:'a',teacherId:'t',subjectId:'s',active:true,periodNo:1,systemPeriodNo:1,
    startDate:'2026-11-01',lessonCount:4,usedCount:3,expectedAmount:3600,paidAmount:paid,discount:0,
    planId:'normal',planSnapshot:{id:'normal',name:'雙人',lessonCount:4,amount:3600,splitType:'ratio',splitValue:60}};
  memory.rows.set(pp+'p',period);
  const raw={id:'e',date:'2026-12-19',fixedCourseId:'class',type:'fixed',teacherId:'t',subjectId:'s',studentIds:['a'],
    startTime:'16:00',endTime:'17:00',roomId:'1',tuitionPeriodId:'p',status:'scheduled'};
  const maps={students:{a:{...group,name:'甲－乙'}},rooms:{},teachers:{},subjects:{}};
  const event=api.lesson(raw,maps,'t');
  assert.equal(event.soloMembers.length,2);
  assert.equal(api.lesson(raw,maps,'other').soloMembers,undefined);
  api.use(event);
  return {period,event};
}
function checkAmount(amount) {
  const p=memory.rows.get(pp+'p');
  assert.equal(p.expectedAmount,amount);
  assert.equal(p.soloBaseExpectedAmount,3600);
  return p;
}
test('one shared lesson, authoritative student, atomic price, payroll, payment and next plan',async()=>{
  const {event}=setup();
  const preview=await api.run({...data,attendancePreview:true},false);
  assert.deepEqual(preview.soloLesson,{memberName:'乙',memberId:'b',originalAmount:900,amount:700});
  assert.equal(memory.rows.size,2);
  const result=await api.run(data,false);
  assert.equal(result.soloLesson.memberName,'乙');
  const p=checkAmount(3400);
  const records=entries(ar);
  assert.equal(records.length,1);assert.equal(records[0].studentId,'a');
  assert.equal(records[0].lessonUnits,1);assert.equal(records[0].soloLesson.amount,700);
  const [effective]=api.read([p],[],records);
  assert.equal(effective.usedCount,4);
  assert.equal(entries(pr)[0].teacherAmount,420);
  assert.equal(api.plan('a',p,1).outputs.teacherAmount,540);
  assert.equal(entries('coursePortalScheduleChanges/')[0].event.soloLesson.amount,700);
  const options=api.checkout.optionsFor([{...effective,...api.fields(p),outstandingAmount:3400}],[],{id:'a'});
  assert.equal(options[0].remainingAmount,3400);assert.equal(options[1].expectedAmount,3600);
  const next=api.advance({periods:[effective],studentId:'a',event,sourceDate:'2026-12-26'});
  assert.equal(next.period.expectedAmount,3600);
  assert.equal(api.quote({periods:[effective],studentIds:['a']})[0].expectedAmount,3600);
  await assert.rejects(api.manager({...data,teacherId:'t',status:'attended'}));
  assert.equal(entries(ar).length,1);
  await api.manager({teacherId:'t',status:'scheduled'});
  assert.equal(checkAmount(3600).soloLessons.length,0);
  assert.equal(entries(pr)[0].active,false);
  await api.manager({teacherId:'t',status:'attended'});
  assert.equal(entries(pr)[0].teacherAmount,540);
  assert.equal(entries(ar)[0].soloLesson,null);
  assert.equal(entries('coursePortalScheduleChanges/')[0].event.soloLesson,null);
});
test('prepaid 3600 keeps receipts and deducts 200 only once even when paying two periods',async()=>{
  const {event}=setup(3600);
  await api.manager({...data,teacherId:'t',status:'attended'});
  const p=checkAmount(3400);assert.equal(p.paidAmount,3600);assert.equal(p.soloCredit,200);
  const options=api.checkout.optionsFor([{...p,outstandingAmount:0}],[],{id:'a',name:'甲乙'});
  assert.equal(options[0].expectedAmount,3600);assert.equal(options[0].remainingAmount,3400);
  const input={periodIds:[],prepayCount:2,studentId:'a',subjectId:'s',expectedAmount:7000,prepaySourceId:'p'};
  const cart=api.checkout.validateCart(input,options,()=>assert.fail('quote'));
  assert.equal(cart.soloCreditApplied,200);await api.ledger(cart);
  await assert.rejects(api.ledger({...cart,soloCreditApplied:400,expectedAmount:6800}));
  const next=api.advance({periods:[{...p,usedCount:4}],studentId:'a',event,sourceDate:'2026-12-26'});
  assert.equal(next.period.expectedAmount,3400);assert.equal(next.paymentRequest.expectedAmount,3400);
  assert.equal(api.plan('a',next.period).outputs.teacherAmount,540);
  api.use({...event,status:'attended',soloLesson:entries(ar)[0].soloLesson});
  await api.cancel();
  assert.equal(checkAmount(3600).soloCredit,0);
  assert.equal(entries(ar)[0].active,false);
});
test('existing next period gets credit and reverses on manager cancellation',async()=>{
  const {period}=setup(3600);
  memory.rows.set(pp+'p2',{...period,id:'p2',periodNo:2,systemPeriodNo:2,usedCount:0,paidAmount:0,startDate:'2026-12-26'});
  await api.run(data,false);
  assert.equal(checkAmount(3400).soloCreditForwarded,true);
  assert.equal(memory.rows.get(pp+'p2').expectedAmount,3400);
  await api.manager({status:'scheduled',teacherId:'t'});
  assert.equal(memory.rows.get(pp+'p2').expectedAmount,3600);
});
test('reject changed group, bad amount, wrong person, pending payments without partial writes',async()=>{
  setup();
  for(const invalid of [{memberId:'x',amount:700},...['700',0,-700,1.2,1000000].map(amount=>({memberId:'a',amount}))])
    await assert.rejects(api.run({soloLesson:invalid},false));
  memory.rows.set('coursePortalStudentGroups/a',{...group,active:false});
  await assert.rejects(api.run(data,false));
  setup();
  memory.rows.set('coursePortalTuitionPaymentRequests/r',{studentId:'a',subjectId:'s',targetPeriodId:'p',status:'pending_review'});
  await assert.rejects(api.run(data,false),/待確認/);
  assert.equal(memory.rows.get(pp+'p').expectedAmount,3600);
  assert.equal(entries(ar).length,0);assert.equal(entries(pr).length,0);
});

test('three ordinary check-ins, one solo, then a new full-price four-lesson period',async()=>{
  const {period,event}=setup();period.usedCount=0;
  const dates=['2026-11-28','2026-12-05','2026-12-12','2026-12-19','2026-12-26'];
  for(const [i,date] of dates.entries()){
    api.use({...event,date});
    await api.run(i===3?data:{},false);
  }
  const periods=entries(pp), records=entries(ar), pay=entries(pr);
  assert.deepEqual(pay.map(p=>p.lessonPrice),[900,900,900,700,900]);
  assert.deepEqual(pay.map(p=>p.teacherAmount),[540,540,540,420,540]);
  const [p1,p2]=api.read(periods,[],records);
  assert.equal(p1.expectedAmount,3400);assert.equal(p1.usedCount,4);
  assert.equal(p2.expectedAmount,3600);assert.equal(p2.usedCount,1);
  assert.equal(p2.soloLessons,undefined);
  assert.equal(records.filter(r=>r.soloLesson).length,1);
  assert.equal(entries('coursePortalAttendanceCorrections/').length,0);
});
test('teacher and manager clicking concurrently cannot make a second record',async()=>{
  setup();
  const results=await Promise.allSettled([api.run(data,false),api.manager({...data,status:'attended',teacherId:'t'})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(checkAmount(3400).soloLessons.length,1);
  assert.equal(entries(ar).length,1);assert.equal(entries(pr).length,1);
});
test('two exceptions in one period and reversal after a larger payment keep cash separate',async()=>{
  const {period,event}=setup(0);period.usedCount=2;
  api.use({...event,date:'2026-12-12'});
  await api.run({soloLesson:{memberId:'a',amount:1100}},false);
  checkAmount(3800).paidAmount=3800;
  api.use(event);
  await api.manager({...data,status:'attended',teacherId:'t'});
  const p=checkAmount(3600);assert.equal(p.soloLessons.length,2);assert.equal(p.soloCredit,200);
  await api.manager({status:'scheduled',teacherId:'t'});
  assert.equal(checkAmount(3800).soloCredit,0);
  api.use({...event,date:'2026-12-12'});
  await api.manager({status:'scheduled',teacherId:'t'});
  assert.equal(checkAmount(3600).soloCredit,200);
});
