'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const {familyWindow}=require('../functions/passCorrection');
const pilot=require('../functions/passReview').campaign.pilotTeacherId;
const day='2026-12-23';
function period(n,date,paidAmount=2800){
  return {id:'p'+n,studentId:'s',subjectId:'g',teacherId:pilot,lessonCount:4,usedCount:1,
    periodNo:n,expectedAmount:2800,paidAmount,outstandingAmount:2800-paidAmount,startDate:date,
    transactions:paidAmount?[{date,amount:paidAmount,type:'payment'}]:[]};
}
const ids=terms=>terms.map(t=>t.id);
const lesson=(n,date)=>({periodId:'p'+n,studentId:'s',subjectId:'g',teacherId:pilot,status:'attended',date});
test('an unpaid or partially paid old term keeps every following term, even after numbering restarts',()=>{
  for(const paid of [0,900]){
    const original=[period(7,'2026-05-01'),period(8,'2026-06-01',paid),period(9,'2026-07-01'),
      {...period(10,'2026-08-05'),systemPeriodNo:1},{...period(11,'2026-09-22'),systemPeriodNo:2},period(12,'2026-11-20')];
    const other=period(15,'2026-08-22');
    const displayed=familyWindow([...original].reverse().concat([{...other,subjectId:'other'},{...other,teacherId:'other'},{...other,studentId:'other'}]),[],day);
    assert.deepEqual(ids(displayed),['p8','p9','p10','p11','p12']);
    assert.equal(displayed[0].outstandingAmount,2800-paid);
    assert.equal(original[1].familyOrder,undefined);
  }
});
test('recent payments before the unpaid term and recent lessons are retained, and settle back to three months',()=>{
  const terms=[period(1,'2026-07-01'),period(2,'2026-09-22'),period(3,'2026-09-23'),period(4,'2026-10-01',0),period(5,'2026-11-05')];
  const lessons=[lesson(1,'2026-09-23'),lesson(2,'2026-09-22'),{...lesson(2,day),status:'leave'},lesson(2,'2026-12-24')];
  assert.deepEqual(ids(familyWindow(terms,lessons,day)),['p1','p3','p4','p5']);
  terms[3]=period(4,'2026-10-01');
  assert.deepEqual(ids(familyWindow(terms,lessons,day)),['p1','p3','p4','p5']);
  // The 12/24 lesson becomes visible exactly when the two 9/23 records age out.
  assert.deepEqual(ids(familyWindow(terms,lessons,'2026-12-24')),['p2','p4','p5']);
  assert.deepEqual(ids(familyWindow(terms,lessons,'2027-04-01')),[]);
});
test('calendar cutoff includes the last valid February day and ignores refunds and inactive payments',()=>{
  for(const [y,d] of [[2027,28],[2028,29]]){
    const older=period(1,y+'-02-'+(d-1)),edge=period(2,y+'-02-'+d);
    older.transactions.push({type:'refund',date:y+'-05-01'},{date:y+'-05-02',active:false});
    assert.deepEqual(ids(familyWindow([older,edge],[],y+'-05-31')),['p2']);
  }
});
// Exercise the real scoped handler with no Firestore access or credentials.
function reader(){
  const filename=path.resolve(__dirname,'../functions/coursePortal.js');
  const mod=new Module(filename,module);
  mod.filename=filename;mod.paths=Module._nodeModulePaths(path.dirname(filename));
  const source=fs.readFileSync(filename,'utf8').replace('const db = mobilePreviewContext.guard(admin.firestore());','let db;');
  mod._compile(source+`
    module.exports=async ({terms,entries,approved,full})=>{
      db={collection:()=>({
        where:()=>({get:async()=>({docs:[]})}),
        doc:()=>({get:async()=>({data:()=>({checked:true,requests:[{kind:'report',status:approved?'approved':'pending',reviewerId:'m'}]})})})
      })};
      currentTaipeiDay=()=> '2026-12-23';readCourseGroups=async()=>[];
      activeStudentBindingsForSession=async()=>[{studentId:'s'}];
      mirrorRowsByField=async()=>terms;mirrorRows=async()=>[];
      assignNewSystemPeriodNumbers=async rows=>rows;
      portalAttendanceForStudents=async()=>[];studentTemporaryCourses=async()=>[];
      reviewAttendanceForStudent=async()=>entries;historyAttendanceForPeriods=async()=>entries;
      historyEventsForStudent=async()=>({fixedCourses:[],temporaryCourses:[],resourceEvents:[]});
      const payload=full?{fromDate:'2026-07-21'}:{studentPass:true};
      return loadPassHistory({studentId:'s',...payload},{role:'student'});
    }
  `,filename);
  return mod.exports;
}
test('approved pass and expanded fees share the same scope, complete legacy attendance, no other teacher expansion',async()=>{
  const read=reader();
  const terms=[period(4,'2026-08-01'),{...period(2,'2026-06-01',1200),sourcePaymentId:'legacy'},
    period(3,'2026-07-01'),period(1,'2026-05-01'),period(5,'2026-11-01'),
    {...period(6,'2026-06-01'),teacherId:'other',usedCount:4,endDate:'2026-06-29'}];
  const entries=[{...lesson(2,'2026-06-08'),periodId:'',sourcePaymentId:'legacy',id:'a'},
    {...lesson(3,'2026-07-08'),id:'b'},{...lesson(1,'2026-05-05'),id:'c'}];
  for(const full of [false,true]){
    const history=await read({terms,entries,full,approved:true});
    assert.deepEqual(ids(history.periods),['p2','p3','p4','p5']);
    assert.deepEqual(history.lessons.map(l=>l.date),['2026-06-08','2026-07-08']);
    const pending=await read({terms,entries,full,approved:false});
    assert.ok(pending.periods.every(p=>!p.familyOrder));
    assert.ok(!ids(pending.periods).includes('p2'));
  }
});
test('mobile pass displays the partial stamp, subsequent settled date and full payment list in ledger order',async()=>{
  const {JSDOM}=require('jsdom');
  const {window}=new JSDOM('<div id="pass"></div>',{runScripts:'outside-only'});
  for(const name of ['course-lesson-units.js','student-class-pass.js'])window.eval(fs.readFileSync(path.resolve(__dirname,'..',name),'utf8'));
  const periods=familyWindow([period(7,'2026-06-01',1400),{...period(8,'2026-07-01'),systemPeriodNo:1}],[],day);
  const host=window.document.getElementById('pass');
  window.StudentClassPass.render(host,{student:{id:'s',name:'測試生'},payload:{periods,lessons:[lesson(8,'2026-07-08')]},
    onAll:async()=>({periods:periods.slice().reverse()})});
  const cells=query=>Array.from(host.querySelectorAll(query),e=>e.textContent);
  assert.deepEqual(cells('.yc-paid'),['2026年6月1日','2026年7月1日']);
  assert.equal(cells('.yc-mark')[0],'部分繳費');
  assert.equal(cells('.yc-day time')[0],'2026年7月8日');
  host.querySelector('details').open=true;
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(cells('.fee-history b'),['未繳清','已繳清']);
  assert.deepEqual(cells('.fee-history time'),['2026年6月1日','2026年7月1日']);
  window.close();
});
