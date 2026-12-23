'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');
const {JSDOM}=require('jsdom');
const {campaign}=require('../functions/passReview');
const teacherId=campaign.pilotTeacherId, studentId='boundary-test', subjectId='guitar';
const person={teacherId,studentId,teacherName:'測試老師',studentName:'測試生'};
const term={id:'first',studentId,teacherId,subjectId,periodNo:1,systemPeriodNo:1,
  lessonCount:4,usedCount:0,startDate:'2026-12-17',expectedAmount:2800,paidAmount:0,transactions:[],active:true};
const transfer={id:'transfer',studentId,teacherId,subjectId,status:'pending_review',targetPeriodId:term.id,
  nextPeriodNo:1,expectedAmount:2800,active:true};

// No live SDK clients, authentication or network. Exercise the portal's real
// history reader, review service, approval store and class-card renderer.
function memoryStore(){
  const tables=new Map();
  const rows=name=>{
    if(!tables.has(name))tables.set(name,new Map());
    return tables.get(name);
  };
  const doc=(name,id)=>({name,id,get:async()=>snapshot(name,id)});
  const snapshot=(name,id)=>({id,exists:rows(name).has(id),ref:doc(name,id),data:()=>structuredClone(rows(name).get(id))});
  const query=(name,field,op,value)=>({name,async get(){
    assert.ok(['in','=='].includes(op));
    const docs=[];
    for(const [id,data] of rows(name)){
      const v=field.split('.').reduce((r,k)=>r?.[k],data);
      if(op==='in'?value.includes(v):v===value)docs.push(snapshot(name,id));
    }
    return {docs};
  }});
  return {rows,collection:name=>({doc:id=>doc(name,id),where:(...args)=>query(name,...args)}),
    async runTransaction(action){
      const writes=[];
      const set=(ref,data,opts)=>writes.push({ref,data,opts});
      const result=await action({
        get:async ref=>{assert.equal(writes.length,0,'all reads precede writes');return ref.get();},
        set,create:(ref,data)=>{assert.equal(rows(ref.name).has(ref.id),false);set(ref,data);}
      });
      for(const {ref:{name,id},data,opts} of writes){
        assert.ok(['coursePortalPassReviews','coursePortalPassReviewEvents','coursePortalTuitionPeriods','coursePortalRuntime'].includes(name),
          'Unexpected change to money, attendance, payroll or messaging: '+name);
        const value=opts?.merge?{...rows(name).get(id)}:{};
        for(const [k,v] of Object.entries(data))value[k]=v?.increment?(value[k]||0)+v.increment:v;
        rows(name).set(id,structuredClone(value));
      }
      return result;
    }};
}
function fixture(...existingDays){
  const db=memoryStore();
  const filename=path.resolve(__dirname,'../functions/coursePortal.js');
  const source=fs.readFileSync(filename,'utf8')
    .replace('const db = mobilePreviewContext.guard(admin.firestore());','let db;')
    .replace('const FieldValue = admin.firestore.FieldValue;','const FieldValue={increment:n=>({increment:n}),serverTimestamp:()=>123};');
  assert.ok(source.includes('let db;'));
  const mod=new Module(filename,module);
  mod.filename=filename;mod.paths=Module._nodeModulePaths(path.dirname(filename));
  mod._compile(source+`
    module.exports=(fake,person)=>{
      db=fake;currentTaipeiDay=()=> '2026-12-23';nowText=()=> '2026-12-23 12:00';
      passReviewRoster=async()=>[person];readCourseGroups=async()=>[];
      mirrorRowsByField=async(type,field,id)=>{
        if(type!=='tuitionPeriods'||field!=='studentId'||id!==person.studentId)throw Error('Unexpected history read');
        return structuredClone([...db.rows(TUITION_PERIODS).values()]);
      };
      mirrorRows=async type=>type==='subjects'?[{id:'guitar',name:'木吉他'}]:[];
      assignNewSystemPeriodNumbers=async rows=>rows;
      studentTemporaryCourses=async()=>[];
      historyEventsForStudent=async()=>({fixedCourses:[],temporaryCourses:[],resourceEvents:[]});
      return {service:passReviewService(),periods:TUITION_PERIODS,requests:TUITION_PAYMENT_REQUESTS,mirror:MIRROR.attendance};
    };`,filename);
  const {service,periods,requests,mirror}=mod.exports(db,person);
  db.rows(periods).set(term.id,{...term,usedCount:existingDays.length});
  db.rows(requests).set(transfer.id,{...transfer});
  const late=(date,i)=>db.rows(mirror).set('old'+i,{sourceActive:true,source:{id:'old'+i,studentId,teacherId,subjectId,
    periodId:term.id,status:'attended',deducted:true,date,late:true,attendanceRecordedAtText:'2026-12-'+(17+i)+' 13:00:00'}});
  existingDays.forEach(late);
  const teacher=(action,data={})=>service.teacher({action,studentId,...data},{role:'teacher',teacherId});
  const detail=id=>service.manager({action:'detail',teacherId,studentId,id},'manager-test');
  const approve=r=>service.manager({action:'approve',id:r.id,version:r.version,confirmed:true},'manager-test');
  async function submit(date){
    const {row,historyKey,history:{reviewFrom,reviewThrough}}=await teacher('detail');
    const result=await teacher('report',{version:row.version,historyKey,reviewFrom,reviewThrough,confirmed:true,subjectId,
      fee:{type:'same',dates:[],unknown:0},lesson:{type:'missing',dates:[date],unknown:0}});
    return result.row.requests[0];
  }
  return {teacher,detail,submit,approve,late,period:()=>db.rows(periods).get(term.id),bill:()=>db.rows(requests).get(transfer.id)};
}
function readCard(history){
  const {window}=new JSDOM('<div id="card"></div>',{runScripts:'outside-only'});
  try{
    for(const name of ['course-lesson-units.js','student-class-pass.js','pass-review-card.js'])
      window.eval(fs.readFileSync(path.resolve(__dirname,'..',name),'utf8'));
    const host=window.document.querySelector('#card');
    window.PassReviewCard.render(host,{student:{id:studentId,name:'測試生'},history});
    return {progress:host.querySelector('.yc-progress').textContent,mark:host.querySelector('.yc-mark').textContent,
      dates:Array.from(host.querySelectorAll('.yc-day'),e=>e.querySelector('time')?.dateTime||''),
      labels:Array.from(host.querySelectorAll('.yc-sig'),e=>e.textContent)};
  }finally{window.close();}
}
function checkHistory(h,restored){
  assert.ok(h,'the API must include the requested history');
  assert.equal(h.reviewFrom,'2026-06-23');
  assert.equal(h.reviewThrough,'2026-12-23');
  assert.equal(h.periods.length,1);
  const p=h.periods[0];
  assert.equal(p.id,term.id);
  assert.equal(p.subjectName,'木吉他');
  assert.equal(p.startDate,term.startDate);
  assert.equal(p.usedCount,restored?1:0);
  assert.equal(p.lessonCount,4);
  assert.equal(p.paymentState,'pending_review');
  assert.equal(p.expectedAmount,2800);
  assert.equal(p.paidAmount,0);
  assert.equal(p.outstandingAmount,2800);
  assert.deepEqual(p.transactions,[]);
  assert.deepEqual(h.lessons.map(l=>[l.periodId,l.date,l.passRestored]),restored?[[term.id,'2026-06-08',true]]:[]);
  const card=readCard(h);
  assert.deepEqual(card.dates,[restored?'2026-06-08':'','','','']);
  assert.deepEqual(card.labels,[restored?'核對補登':'','','','']);
  assert.equal(card.progress,restored?'已用 1/4 堂':'已用 0/4 堂');
  assert.equal(card.mark,'匯款待確認');
  return card;
}
test('June 8 before the review window: manager preview and both approved passes use the same slot without settling the transfer',async()=>{
  const f=fixture();
  checkHistory((await f.teacher('detail')).history,false);
  const request=await f.submit('2026-06-08');
  assert.equal(request.status,'pending');
  assert.deepEqual(request.plan.warnings,[]);
  assert.deepEqual(request.plan.changes,[]);
  assert.deepEqual(request.plan.lessons.map(p=>[p.id,p.before,p.after,p.added]),[[term.id,0,1,['2026-06-08']]]);
  const pending=await f.detail(request.id);
  checkHistory(pending.history,false);
  const preview=checkHistory(pending.previewHistory,true);
  const before=await f.teacher('detail');
  assert.equal(before.previewHistory,undefined);
  checkHistory(before.history,false);
  assert.deepEqual(f.period(),term);
  assert.deepEqual(f.bill(),transfer);
  await f.approve(request);
  for(const response of [await f.detail(request.id),await f.teacher('detail')]){
    assert.equal(response.row.status,'done');
    assert.deepEqual(checkHistory(response.history,true),preview);
  }
  assert.equal(f.period().passCardRevision.requestId,request.id);
  assert.equal(f.period().passPayment,undefined);
  assert.deepEqual(f.bill(),transfer);
  await assert.rejects(f.approve(request));
});
test('June 8 precedes two late entries on June 23 and 30 even when term one opens December 17',async()=>{
  const f=fixture('2026-06-23','2026-06-30');
  const request=await f.submit('2026-06-08');
  assert.deepEqual(request.plan.warnings,[]);
  const pending=await f.detail(request.id);
  assert.equal(pending.history.periods[0].usedCount,2);
  assert.equal(pending.previewHistory.periods[0].startDate,'2026-12-17');
  assert.equal(pending.previewHistory.reviewFrom,'2026-06-23');
  assert.deepEqual(readCard(pending.history).dates,['2026-06-23','2026-06-30','','']);
  const expected={progress:'已用 3/4 堂',mark:'匯款待確認',
    dates:['2026-06-08','2026-06-23','2026-06-30',''],labels:['核對補登','補簽到','補簽到','']};
  assert.deepEqual(readCard(pending.previewHistory),expected);
  await f.approve(request);
  for(const response of [await f.detail(request.id),await f.teacher('detail')]){
    assert.deepEqual(readCard(response.history),expected);
    assert.equal(response.history.periods[0].outstandingAmount,2800);
  }
  assert.deepEqual(f.bill(),transfer);
});
test('a real May sign-in hidden by the six-month window cannot be counted twice',async()=>{
  const date='2026-05-18',f=fixture(date);
  const before=await f.teacher('detail');
  assert.equal(before.history.periods[0].usedCount,1);
  assert.equal(before.history.lessons.length,0);
  let request;
  try{request=await f.submit(date);}
  catch(error){assert.match(error.message,/已有|重複|簽到|核對|日期/);}
  if(request){
    assert.ok(request.plan.warnings.length>0,'duplicate must block approval');
    await assert.rejects(f.approve(request));
  }
  assert.equal(f.period().passCardRevision,undefined);
  assert.equal((await f.teacher('detail')).history.periods[0].usedCount,1);
  assert.deepEqual(f.bill(),transfer);
});
test('late import of the hidden day after submission suppresses the stale preview and blocks approval',async()=>{
  const f=fixture(),request=await f.submit('2026-06-08');
  assert.ok((await f.detail(request.id)).previewHistory);
  f.late('2026-06-08',0);
  const stale=await f.detail(request.id);
  assert.equal(stale.previewHistory,undefined);
  assert.ok(stale.row.requests[0].plan.warnings.length>0);
  await assert.rejects(f.approve(request));
  assert.equal(f.period().passCardRevision,undefined);
  assert.deepEqual(f.bill(),transfer);
});
