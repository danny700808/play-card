'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),Module=require('module'),vm=require('vm');
const root=path.resolve(__dirname,'..');let fixture=fs.readFileSync(path.join(__dirname,'course-portal.test.js'),'utf8').replace(/\r\n/g,'\n');
fixture=fixture.replace('async get() {\n      const rows', 'async get() {\n      (state.queries||(state.queries=[])).push({name:this.name,filters:this.filters});\n      const rows');
const backend=fs.readFileSync(path.join(root,'functions/coursePortal.js'),'utf8');const context={root,backend,Module,require,module,path};vm.createContext(context);vm.runInContext(fixture.slice(fixture.indexOf('function backendFixtureDocument('),fixture.indexOf('function mirrorFixture(')),context);
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const doc=(id,data)=>({id,data});const mirror=(id,source)=>doc(id,{sourceActive:true,source});
const period=(id,studentId,startDate)=>({id,studentId,startDate,lessonCount:4,usedCount:0,expectedAmount:2800,periodNo:1,subjectId:'guitar',teacherId:'teacher',planSnapshot:{name:'外聘',amount:2800,lessonCount:4,splitType:'ratio',splitValue:.6}});
test('recent students include recent lessons and new periods but omit inactive history, without global ledger/payroll reads',async()=>{
 const data={collections:{opsEducationMirrorAttendance:[mirror('a',{id:'a',studentId:'recent',periodId:'p1',date:today,status:'attended',deducted:true}),mirror('old-a',{id:'old-a',studentId:'old',date:'2020-01-01',status:'attended'})],opsEducationMirrorTuitionPeriods:[mirror('p1',period('p1','recent','2020-01-01')),mirror('p-old',period('p-old','old','2020-01-01'))],coursePortalTuitionPeriods:[doc('p2',period('p2','new',today))],opsEducationMirrorStudents:[mirror('recent',{id:'recent',name:'最近有上課'}),mirror('new',{id:'new',name:'剛新增期別'}),mirror('old',{id:'old',name:'舊學生'})]}};
 const result=await context.loadBackendForScheduleTests(data).managerRecentStudents();
 assert.deepEqual(result.students.map(x=>x.id).sort(),['new','recent']);assert.equal(result.tuitionPeriods.length,2);assert.equal(result.attendance.length,1);assert.ok(result.rangeStart<today);
 assert.ok(!data.queries.some(q=>/Payroll|Rental|Schedule/.test(q.name)));
 for(const q of data.queries.filter(q=>/Tuition|Attendance/.test(q.name)))assert.ok(q.filters.length>0,'must not scan all '+q.name);
});
test('combined followup reads only stopped students ledgers and uses current payments',async()=>{
 const stop=(id,studentId)=>doc(id,{status:'active',studentId,teacherId:'teacher',subjectId:'guitar',effectiveDate:'2026-09-01',receivablePeriodsAtStop:[{id:'p-'+studentId,outstandingAmount:2800}]});
 const data={collections:{coursePortalStudentSuspensions:[stop('s1','owing'),stop('s2','paid')],opsEducationMirrorTuitionPeriods:[mirror('p-owing',period('p-owing','owing','2026-08-01')),mirror('p-paid',period('p-paid','paid','2026-08-01')),mirror('p-unrelated',period('p-unrelated','old','2020-01-01'))],coursePortalTuitionPaymentTransactions:[doc('tx1',{studentId:'owing',periodId:'p-owing',status:'confirmed',type:'payment',amount:1000}),doc('tx2',{studentId:'paid',periodId:'p-paid',status:'confirmed',type:'payment',amount:2800})]}};
 // The whole period is owed only when all four lessons were taken.
 data.collections.opsEducationMirrorTuitionPeriods[0].data.source.usedCount=4;
 const result=await context.loadBackendForScheduleTests(data).managerCalendarFollowup();
 assert.equal(result.followupStops.find(r=>r.studentId==='owing').currentUnpaidAmount,1800);assert.equal(result.followupStops.find(r=>r.studentId==='paid').currentUnpaidAmount,0);assert.equal(result.followupStops.length,2);
 for(const q of data.queries.filter(q=>/Tuition/.test(q.name)))assert.ok(q.filters.length>0,'must not scan all '+q.name);
});

test('stopped balances compare attended tuition with receipts across periods of the same course only',async()=>{
 const cases=[
   ['unused',0,0,0],['covered',2,1400,0],['prepaid',2,2800,0],['partial',2,700,700],
   ['discount',2,700,0,{discount:0.5}],['fraction',1.5,700,350],
   ['void',2,700,700,{voidedLessonCount:1,expectedAmount:2100}],
   ['refund',2,2100,0,{transactions:[{type:'refund',amount:700}]}],
   ['legacy',1,undefined,0,{transactions:[{type:'payment',amount:1400},{type:'refund',amount:700}]}],
   ['carry',2,0,700],['unknown',undefined,0,0]
 ];
 const make=(id,s,usedCount,paidAmount,extra)=>mirror(id,{...period(id,s,today),usedCount,paidAmount,...extra});
 const state={collections:{
   coursePortalStudentSuspensions:cases.map(([s])=>doc(s,{studentId:s,subjectId:'guitar',teacherId:'teacher',status:'active'})),
   opsEducationMirrorTuitionPeriods:cases.map(([s,u,p,,extra])=>make(s,s,u,p,extra)).concat([
     make('previous','carry',3,2800),make('other','carry',0,2800,{subjectId:'piano'}),
     make('elsewhere','carry',0,2800,{teacherId:'other'})]),
   coursePortalTuitionPaymentTransactions:[doc('extra',{studentId:'legacy',periodId:'legacy',type:'payment',amount:100,status:'confirmed'})]
 }};
 const api=context.loadBackendForScheduleTests(state);
 const counts=await api.managerCalendarFollowup({countsOnly:true});
 assert.equal(counts.followupStops.length,cases.length);
 assert.ok(!state.queries.some(q=>/Tuition|Attendance/.test(q.name)));
 const res=await api.managerCalendarFollowup();
 for(const [s,,,expected] of cases){
   const row=res.followupStops.find(r=>r.studentId===s);
   assert.equal(row.currentUnpaidAmount,expected,s);
   assert.equal(row.balanceVerified,s!=='unknown',s);
 }
});

test('stopped list deduplicates sign-ins and excludes cancelled, absent, free and leave records',async()=>{
 const base={studentId:'s',teacherId:'teacher',periodId:'p',status:'attended',date:today,deducted:true};
 const state={collections:{
   coursePortalStudentSuspensions:[doc('s',{...base,status:'active',subjectId:'guitar'})],
   opsEducationMirrorTuitionPeriods:[mirror('p',{...period('p','s',today),usedCount:4})],
   opsEducationMirrorAttendance:['once','cancel'].map(eventId=>mirror(eventId,{...base,eventId})),
   coursePortalAttendanceRecords:[
     doc('a',{...base,eventId:'once'}),doc('b',{...base,eventId:'cancel',status:'cancelled'}),
     doc('c',{...base,eventId:'leave',status:'leave'}),doc('d',{...base,eventId:'free',deducted:false}),
     doc('e',{...base,eventId:'absent',status:'absent'}),doc('f',{...base,eventId:'new',lessonUnits:0.5})
   ]
 }};
 const result=await context.loadBackendForScheduleTests(state).managerCalendarFollowup();
 assert.equal(result.followupStops[0].currentUnpaidAmount,1050);
 for(const q of state.queries.filter(q=>/Attendance/.test(q.name)))assert.ok(q.filters.length);
});

 test('directory returns current counts and one-character matches without loading ledgers',async()=>{
 const data={collections:{opsEducationMirrorStudents:[mirror('a',{id:'a',name:'王甲',active:true}),mirror('b',{id:'b',name:'王乙',active:false}),mirror('c',{id:'c',name:'李丙',active:true})],coursePortalIrregularCourses:[doc('i',{enabled:true,studentIds:['a','b'],teacherId:'t',subjectId:'s'}),doc('duplicate',{enabled:true,studentIds:['a'],teacherId:'t',subjectId:'s'}),doc('future',{enabled:true,studentIds:['c'],effectiveDate:'2999-01-01'})]}};
 const api=context.loadBackendForScheduleTests(data);

 const result=await api.managerStudentDirectory({query:'王',searchOnly:true});
 assert.deepEqual(result.students.map(row=>row.id).sort(),['a','b']);assert.equal(result.activeCount,undefined);
 assert.ok(!data.queries.some(q=>/Tuition|Attendance|Payroll|Rental|Schedule/.test(q.name)));
 });

test('enrollment splits resolved timetable and irregular students into disjoint student-subject sets',()=>{
 const api=context.loadBackendForScheduleTests({collections:{}});
 const event=(id,ids,extra={})=>({id,teacherId:'teacher',studentIds:ids,roomId:'normal',status:'scheduled',...extra});
 const bundle={rooms:[{id:'normal',name:'鋼琴教室'},{id:'holding',name:'不定時'}],resourceEvents:[event('a',['a']),event('repeat',['a'],{teacherId:'another',subjectId:'other'}),event('group',['group']),event('cancel',['cancel'],{status:'cancelled'}),event('rental',['rental'],{type:'rental'}),event('holding',['hold','a'],{roomId:'holding'}),event('leave',['leave'],{status:'leave'})],irregularModes:[{studentIds:['a','i','i'],teacherId:'teacher',enabled:true},{studentIds:['i'],teacherId:'other',enabled:true},{studentIds:['stopped'],teacherId:'teacher',enabled:true},{studentIds:['future'],enabled:true,effectiveDate:'2999-01-01'},{studentIds:['resumed'],enabled:true,resumedFrom:'2000-01-01'}],suspensions:[{studentId:'stopped',teacherId:'teacher',effectiveDate:'2000-01-01'}]};
 const result=api.studentEnrollmentCounts(bundle,today,[{id:'group',memberIds:['m1','m2'],active:true}]);
 assert.deepEqual(result,{activeCount:5,irregularCount:3,totalCount:8});
});
test('empty calendar does not count profiles marked active; summary returns no student list',async()=>{
 const data={collections:{opsEducationMirrorStudents:[mirror('old',{id:'old',name:'只有舊標記',active:true})]}};
 const result=await context.loadBackendForScheduleTests(data).managerStudentDirectory();
 assert.equal(result.activeCount,0);assert.equal(result.irregularCount,0);assert.equal(result.students.length,0);
 assert.ok(!data.queries.some(q=>/Tuition|Attendance|Payroll/.test(q.name)));
});

test('same names and extra lessons within one subject count once; stopped profiles never count',()=>{
 const api=context.loadBackendForScheduleTests({collections:{}});
 const events=[{studentIds:['a'],teacherId:'t'},{studentIds:['alias'],teacherId:'other',portalAction:'extra_lesson'},{studentIds:['a'],teacherId:'t'},{studentIds:['stopped'],teacherId:'t'}];
 const result=api.studentEnrollmentCounts({resourceEvents:events,irregularModes:[{enabled:true,studentIds:['third'],teacherId:'t'},{enabled:true,studentIds:['i'],teacherId:'t'}]},today,[],[{id:'a',name:'王小明'},{id:'alias',name:' 王 小明 '},{id:'third',name:'王小明'},{id:'i',name:'李小華'},{id:'stopped',name:'已停課',active:false}]);
 assert.deepEqual(result,{activeCount:1,irregularCount:1,totalCount:2});
});
test('future enrollment has no 4-week or 3-month cutoff and covers resumed courses',()=>{
 const api=context.loadBackendForScheduleTests({collections:{}});
 const snapshot={events:[{date:'2030-01-01'}],temporary:[],fixed:[{date:'2026-01-01',frequencyWeeks:2}],changes:[],modes:{docs:[{data:()=>({resumedFrom:'2031-01-01'})}]},settings:{docs:[]}};
 assert.equal(api.enrollmentProofEnd('2026-11-06',snapshot),'2031-01-15');
});

test('group members and aliases deduplicate per subject, including irregular courses',()=>{
 const api=context.loadBackendForScheduleTests({collections:{}});
 const lesson=(studentId,subjectId)=>({studentIds:[studentId],subjectId,teacherId:'t'});
 const profiles=[{id:'pair',name:'王小明 李小華'},{id:'alias',name:'王小明'},{id:'joined',name:'陳甲林乙',memberNames:['陳甲','林乙']},{id:'ordinary',name:'歐陽小明'},{id:'foreign',name:'巴西-台灣'}];
 const result=api.studentEnrollmentCounts({resourceEvents:[lesson('pair','piano'),lesson('pair','piano'),lesson('alias','piano'),lesson('alias','guitar'),lesson('joined','drums'),lesson('ordinary','piano'),lesson('foreign','piano')],irregularModes:[{...lesson('alias','piano'),enabled:true},{...lesson('alias','drums'),enabled:true}]},today,[],profiles);
 assert.deepEqual(result,{activeCount:7,irregularCount:1,totalCount:8});
});

test('roster reconciles exactly to counts, keeps a group on one row and lists different subjects separately',()=>{
 const api=context.loadBackendForScheduleTests({collections:{}});
 const lesson=(id,subjectId)=>({studentIds:[id],subjectId,teacherId:'teacher'});
 const profiles=[{id:'g',name:'王甲',phone:'0900000000'},{id:'b',name:'李乙'},{id:'alias',name:'王甲'}],groups=[{id:'g',memberIds:['g','b'],memberNames:['王甲','李乙'],active:true}];
 const bundle={resourceEvents:[lesson('alias','drums'),lesson('g','drums'),lesson('g','drums'),lesson('alias','piano')],irregularModes:[{...lesson('g','drums'),enabled:true},{...lesson('alias','theory'),enabled:true}]};
 const regular=api.studentEnrollmentCounts(bundle,today,groups,profiles,'active'),irregular=api.studentEnrollmentCounts(bundle,today,groups,profiles,'irregular');
 assert.equal(regular.activeCount,3);assert.equal(regular.students.length,2);assert.equal(regular.students.reduce((n,r)=>n+r.personCount,0),3);
 const group=regular.students.find(r=>r.subjectId==='drums');assert.equal(group.id,'g');assert.deepEqual(group.memberNames,['王甲','李乙']);assert.equal(group.personCount,2);
 assert.equal(irregular.irregularCount,1);assert.equal(irregular.students.length,1);assert.equal(irregular.students[0].subjectId,'theory');
});

test('payroll roster includes all current students for one teacher across days and course types',()=>{
 const api=context.loadBackendForScheduleTests({collections:{}});
 const event=(id,teacherId,date)=>({studentIds:[id],subjectId:'guitar',teacherId,date});
 const profiles=['A','B','C','D','E','F'].map(id=>({id,name:'學生'+id,active:id!=='E'}));
 const bundle={resourceEvents:[event('A','t','2026-12-01'),event('A','t','2026-12-08'),event('B','t','2026-12-04'),event('C','other','2026-12-04'),event('D','other','2026-12-05'),event('E','t','2026-12-07'),{...event('F','t','2026-12-07'),status:'cancelled'}],
   irregularModes:[{studentIds:['C'],teacherId:'t',subjectId:'guitar',enabled:true}]};
 assert.deepEqual(api.studentEnrollmentCounts(bundle,today,[],profiles,'teacher-roster','t').studentNames,['學生A','學生B','學生C']);
});
