'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const vm = require('node:vm'), fs = require('node:fs');
const {passBalances} = require('../functions/studentPassBalances');
const p={id:'p',studentId:'s',subjectId:'g',teacherId:'t',periodNo:6,systemPeriodNo:1,lessonCount:4,outstandingAmount:2100,usedCount:1};
const student={id:'s',name:'測試生'};
const [quote] = passBalances([p],[],student);
test('current outstanding balance before first renewal, not paid or other students',()=>{
  assert.equal(quote.nextSystemPeriodNo,1);
  assert.equal(quote.expectedAmount,2100);
  assert.equal(quote.targetPeriodId,'p');
  assert.equal(passBalances([{...p,outstandingAmount:0},{...p,studentId:'x'}],[],student).length,0);
  assert.equal(quote.id,passBalances([p],[],student)[0].id);
  for(const status of ['pending_review','payment_due','onsite_pending','needs_resubmission']) {
    const prior={...quote,id:'old',status};
    assert.deepEqual(passBalances([p],[prior],student),[prior]);
  }
});
const src = fs.readFileSync('functions/coursePortal.js','utf8');
function fixture(conflict=false){
  const writes=[],notices=[],cleaned=[];
  const ref={get:async()=>({exists:false})};
  const ctx={clean:s=>String(s||'').trim(), HttpsError:class extends Error{},requireSession:async()=>({role:'student'}),
    activeStudentBindingsForSession:async()=>[{studentId:'s'}],
    studentPaymentLedger:async()=>[p],passHistoricalPayment:require('../functions/passHistoricalPayment'),
    courseLessonHistory:async opts=>{assert(opts.studentPass);return {periods:[p],tuitionPayment:{requests:[quote]}}},
    db:{collection:()=>({doc:()=>ref,where:()=>({})}),runTransaction:async action=>action({
      get:async key=>key===ref?{exists:false}:{docs:conflict?[{id:'other',data:()=>quote}]:[]},
      create:(doc,v)=>{assert.equal(doc,ref);writes.push(v)}
    })},TUITION_PAYMENT_REQUESTS:'requests',FieldValue:{serverTimestamp:()=>1},nowText:()=>'',dateKey:x=>x,currentTaipeiDay:()=> '2026-12-17',
    parseTuitionReceipt:()=>({buffer:Buffer.from('file'),contentType:'image/png'}),randomToken:()=> 'test',
    storageRouting:{writeBucket:()=>({file:()=>({save:async()=>{}})}),deletePath:async x=>cleaned.push(x)},
    queueStudentTuitionNotice:async(row,title,body)=>notices.push({body}),queueCoursePortalNotice:async(k,p)=>notices.push(p),newSystemTuitionPeriodLabel:()=>'',PORTAL_BASE:''};
  vm.runInNewContext(src.slice(src.indexOf('async function studentSubmitTuitionPayment('),src.indexOf('async function portalAttendanceForStudents(')),ctx);
  const submit=(overrides={})=>ctx.studentSubmitTuitionPayment({studentId:'s',requestId:quote.id,expectedAmount:2100,paymentMethod:'bank_transfer',transferLast5:'12345',transferDate:'2026-12-17',...overrides});
  return {writes,notices,submit,cleaned};
}
test('only an authorized, current quote becomes a pending review, never paid',async()=>{
  const f=fixture();
  for(const args of [{studentId:'x'},{expectedAmount:1},{paymentMethod:'onsite'},{requestId:'missing'},{transferLast5:'11'}]) await assert.rejects(f.submit(args));
  assert.equal(f.writes.length,0);
  const result=await f.submit({targetPeriodId:'other',expectedAmount:2100});
  assert.equal(result.status,'pending_review');assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].targetPeriodId,'p');assert.equal(f.writes[0].confirmedAmount,0);
  assert.match(f.notices[0].body,/正在核對中/);assert.equal(f.notices[1].targetRole,'admin');
  const race=fixture(true);await assert.rejects(race.submit());assert.equal(race.writes.length,0);assert.equal(race.cleaned.length,1);
});

test('teachers see only pending flags for their own unpaid periods with no checkout fields',()=>{
  const {teacherPaymentStates}=require('../functions/studentPassBalances');
  const p={studentId:'stu',teacherId:'t',subjectId:'g',id:'current',outstandingAmount:1200,periodNo:1};
  const rows=[p,{...p,id:'other',teacherId:'s'},{...p,id:'paid',outstandingAmount:0},{...p,id:'previous',periodNo:2}];
  const req={studentId:'stu',teacherId:'t',subjectId:'g',status:'pending_review',reviewNote:'private'};
  const batch={...req,checkoutVersion:1,items:rows.slice(0,3).map(p=>({periodId:p.id}))};
  const onsite={...req,status:'onsite_pending',targetPeriodId:'previous'};
  assert.deepEqual([...teacherPaymentStates(rows,[batch,onsite],'stu','t')],[['current','pending_review'],['previous','onsite_pending']]);
  assert.equal(teacherPaymentStates(rows,[{...batch,active:false},{...onsite,studentId:'wrong'}],'stu','t').size,0);
  assert.equal(teacherPaymentStates(rows,[{...batch,teacherId:'other'}],'stu','t').size,0);
});
