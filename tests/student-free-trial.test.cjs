'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), Module=require('node:module');
const student='s', date='2026-12-27';
const trial={id:'trial',studentId:student,teacherId:'t',subjectId:'g',lessonCount:1,usedCount:0,startDate:date,periodNo:2,
  expectedAmount:0,planId:'trial-one-g',planSnapshot:{id:'trial-one-g',name:'免費體驗',splitType:'fixed',splitValue:681}};
const event=(day,fields={})=>({id:'course',teacherId:'t',subjectId:'g',studentIds:[student],date:day,status:'scheduled',
  startTime:'14:00',endTime:'15:30',type:'fixed',...fields});
const signed={...event(date),id:'a',studentId:student,status:'attended',periodId:'trial',lessonUnits:1,deducted:true};
const legacy={...signed,id:'old',date:'2026-12-23',schoolSponsored:true,schoolSponsoredPay:681,periodId:'',deducted:false};
const assertPrivate=value=>assert.doesNotMatch(JSON.stringify(value),/schoolSponsored|teacherPay|split(Type|Value)|planSnapshot|trial-one-|681|有給薪|拆帳/);

// Load the production family handlers with all persistence and identity lookups replaced by local data.
function fixture({terms=[trial],events=[],entries=[]}={}){
  const file=path.resolve(__dirname,'../functions/coursePortal.js');
  const m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));
  const source=fs.readFileSync(file,'utf8').replace('const db = mobilePreviewContext.guard(admin.firestore());','let db;');
  m._compile(source+`
    module.exports=({terms,events,entries})=>{
      const projections=[];
      db={collection:name=>({where:(field,op,id)=>({
        select:(...fields)=>{projections.push({name,field,op,id,fields});return {get:async()=>({docs:terms.map(p=>({id:p.id,data:()=>p}))})};},
        get:async()=>({docs:[]}),where:()=>({get:async()=>({docs:[]})})
      })})};
      currentTaipeiDay=()=> '2026-12-27';
      readCourseGroups=async()=>[];requireSession=async()=>({role:'student'});
      activeStudentBindingsForSession=async()=>[{studentId:'s'}];
      mirrorRowsByField=async type=>type==='tuitionPeriods'?terms:[];
      mirrorRowsIncludingInactive=async()=>[{id:'s',name:'示範學生'}];
      mirrorRows=async type=>type==='subjects'?[{id:'g',name:'鋼琴'}]:[];
      reconcileStudentSuspensionsForNewSchedules=async()=>[];
      activeLearningStudentIds=()=>new Set(['s']);
      assignNewSystemPeriodNumbers=async rows=>rows;
      ensureTuitionPaymentRequests=async()=>{};tuitionPaymentRequestsForStudents=async()=>[];
      portalAttendanceForStudents=async()=>entries;
      historyAttendanceForPeriods=async()=>[];studentTemporaryCourses=async()=>[];
      const bundle={fixedCourses:[],temporaryCourses:[],resourceEvents:events,maps:{teachers:{t:{name:'老師'}},subjects:{g:{name:'鋼琴'}}}};
      historyEventsForStudent=async()=>bundle;
      scheduleBundle=async(start,end,t,options)=>{if(!options.familySchedule)throw Error('missing family flags');return {...bundle,
        resourceEvents:events.filter(e=>eventDate(e)>=start&&eventDate(e)<=end)};};
      return {projections,labels:familyTrialLabels,full:()=>studentPortalData({studentId:'s'}),overview:()=>studentPortalData({section:'overview',studentId:'s'}),
        history:()=>loadPassHistory({studentPass:true,studentId:'s'},{role:'student'})};
    };
  `,file);
  return m.exports({terms,events,entries});
}

test('first eligible occurrence only, accounting for unknown, cancelled, gifted, sponsored and already used periods',()=>{
  const {labels}=fixture();
  const list=[event('2026-12-26'),event(date,{teacherId:'other'}),event(date,{subjectId:'other'}),
    event(date,{studentIds:['other']}),event(date,{specialLesson:true}),event(date,{portalAction:'teacher_gift'}),
    event(date,{status:'leave'}),event(date,{status:'cancelled'}),event(date,{type:'rental'}),event(date,{status:'attended'}),
    event(date,{schoolSponsored:true,schoolSponsoredPay:681}),event(date),event('2027-01-03')];
  const marked=labels(list,new Set(['s']),[trial,{...trial,id:'normal',planId:'ordinary'}]);
  assert.deepEqual([...marked.keys()],[list[10],list[11]]);
  assert.equal(trial.usedCount,0);
  assertPrivate([...marked.values()]);
  for(const change of [{active:false},{usedCount:1},{voidedLessonCount:1},{startDate:'2027-02-01'},{status:'cancelled'},
    {planId:'free-g'},{planId:'normal',discount:2800}])assert.equal(labels([event(date)],new Set(['s']),[{...trial,...change}]).size,0);
  const shared=event(date,{studentIds:['s','s2']});
  assert.deepEqual(labels([shared],new Set(['s','s2']),[{...trial,planId:''}]).get(shared),{freeTrialStudentIds:['s']});
});

test('overview requests scoped eligibility only, keeps the rest ordinary, hides pay and stops after sign-in',async()=>{
  const events=[event('2027-01-03'),event('2027-01-10')],oldNow=Date.now;
  Date.now=()=>Date.parse('2026-12-27T09:00:00+08:00');
  try {
    const api=fixture({events});
    const summary=await api.overview();
    assert.deepEqual(summary.upcoming.map(e=>!!e.freeTrial),[true,false]);
    assert.equal(api.projections.length,1);
    assert.equal(api.projections[0].id,'s');assert.equal(api.projections[0].field,'studentId');
    assertPrivate(api.projections[0].fields.filter(s=>s!=='planSnapshot.id'));
    assertPrivate(summary);
    const done=await fixture({events,entries:[signed]}).overview();
    assert.deepEqual(done.upcoming.map(e=>!!e.freeTrial),[false,false]);
    const sponsored=await fixture({events:[{...events[0],schoolSponsored:true,schoolSponsoredPay:681},events[1]]}).overview();
    assert.deepEqual(sponsored.upcoming.map(e=>!!e.freeTrial),[true,true]);
    assertPrivate(sponsored);
  } finally {Date.now=oldNow;}
});

test('family pass keeps the actual signed date and legacy sign-in without creating another tuition term',async()=>{
  const result=await fixture({entries:[signed,legacy,{...legacy,id:'old2',date:'2026-12-21',active:false},
    {...legacy,id:'absent',date:'2026-12-20',status:'absent'},{...legacy,id:'prior',date:'2026-07-20'}]}).history();
  assertPrivate(result);
  assert.deepEqual(result.periods.map(p=>[p.id,p.freeTrial,p.usedCount,p.expectedAmount]),[['trial',true,1,0]]);
  assert.deepEqual(result.lessons.map(l=>[l.periodId,l.date]),[['trial',date]]);
  assert.deepEqual(result.freeTrialLessons,[{studentId:'s',subjectId:'g',subjectName:'鋼琴',date:'2026-12-23',startTime:'14:00'}]);
});

test('legacy student endpoint also projects only family-safe attendance and trial data',async()=>{
  const events=[event('2027-01-03',{schoolSponsored:true,schoolSponsoredPay:681}),event('2027-01-10')];
  const terms=[{...trial,transactions:[{amount:0,type:'payment',date,splitValue:681}]}];
  const entries=[{...signed,periodAllocations:[{periodId:'trial',lessonUnits:1,teacherPay:681}]},legacy];
  const oldNow=Date.now;
  Date.now=()=>Date.parse('2026-12-27T09:00:00+08:00');
  try{
    const data=await fixture({terms,entries,events}).full();
    assertPrivate(data);
    assert.deepEqual(data.upcoming.map(row=>!!row.freeTrial),[true,false]);
    assert.equal(data.periods[0].freeTrial,true);
    assert.deepEqual(data.attendance.map(row=>row.freeTrial),[true,true]);
  }finally{Date.now=oldNow;}
});
