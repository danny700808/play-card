'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {createPassReview} = require('../functions/passReview');
const {passTransactions,protectedRequests,publicRequests} = require('../functions/passHistoricalPayment');
const {optionsFor,validateCart} = require('../functions/tuitionCheckout');
const filename = path.resolve(__dirname,'../functions/coursePortal.js');
const source = fs.readFileSync(filename,'utf8')
  .replace('const db = mobilePreviewContext.guard(admin.firestore());','let db;')
  .replace('const FieldValue = admin.firestore.FieldValue;',`const FieldValue={
    increment:n=>({increment:n}),delete:()=>({remove:true}),serverTimestamp:()=>123
  };`);
const backend = new Module(filename,module);
backend.filename = filename;
backend.paths = Module._nodeModulePaths(path.dirname(filename));
backend._compile(source+`
  module.exports={init(fake){db=fake;currentTaipeiDay=()=> '2026-12-19';readCourseGroups=async()=>[];},
    preparePassPayment,studentPaymentLedger,tuitionBasePaidAmount,tuitionOutstandingAmount,hash,
    applyPortalAttendanceToPeriods,loadReviewLedger,prepareCorrection:(tx,guard)=>require('./passCorrectionStore').prepare(tx,guard,{
      db,FieldValue,periods:TUITION_PERIODS,sourceId,versionRef:scheduleVersionRef(),assertScheduleWritable,
      loadPeriods:loadReviewLedger,preparePayment:preparePassPayment,paid:tuitionBasePaidAmount,amount:tuitionNetExpectedAmount,
      teacher:eventTeacherId,subject:eventSubjectId,capacity:tuitionLessonCount,used:p=>Number(p.usedCount||p.attendedCount||0),
      abort:()=>{throw Error('stale');}
    }),
    passReviewChanges,assignNewSystemPeriodNumbers,
    adminRecordTuitionTransaction,checkoutLedger,mergePortalTuitionRows,buildTuitionPaymentCandidates,
    periods:TUITION_PERIODS,teacherAttendance:ATTENDANCE_RECORDS,mirror:MIRROR.tuitionPeriods,
    payments:TUITION_TRANSACTIONS,receipts:TUITION_RECEIPTS,requests:TUITION_PAYMENT_REQUESTS};
`,filename);
const api = backend.exports;
const input = {action:'submit',studentId:'s',periodId:'late',subjectId:'piano',teacherId:'t',
  requestId:'case1',paidDate:'2026-09-17',amount:2800};
const student = {id:'s',name:'測試生'};
const unpaid = {id:'late',studentId:'s',subjectId:'piano',teacherId:'t',expectedAmount:3000,
  discount:200,discountType:'amount',lessonCount:4,usedCount:2,paidAmount:0,periodNo:2,
  startDate:'2026-09-18',active:true,transactions:[]};
const invoice = {id:'bill',studentId:'s',subjectId:'piano',teacherId:'t',targetPeriodId:'late',
  status:'payment_due',expectedAmount:2800,active:true,nextPeriodNo:2};
test('only the gated review can load the pre-migration month, including attendance by legacy payment ID',async()=>{
  const mod=new Module(filename,module);
  mod.filename=filename;mod.paths=backend.paths;
  mod._compile(source+`
    module.exports=async function exercise({term,docs,log,review}){
      db={collection:name=>({where:(field,op,v)=>({get:async()=>{
        if(name===MIRROR.attendance){log.push([field,op,v]);return {docs}}
        return {docs:[]}
      }})})};
      currentTaipeiDay=()=> '2026-12-19';
      readCourseGroups=async()=>[];
      mirrorRowsByField=async()=>[term];mirrorRows=async()=>[];
      assignNewSystemPeriodNumbers=async rows=>rows;
      portalAttendanceForStudents=async()=>[];studentTemporaryCourses=async()=>[];
      historyEventsForStudent=async(s,from,to)=>{log.push([s,from,to]);return {fixedCourses:[],temporaryCourses:[],resourceEvents:[]}};
      return loadPassHistory({studentId:'s',fromDate:'2026-06-19',studentPass:true},{role:'teacher',teacherId:'t'},review);
    }
  `,filename);
  const term={...unpaid,id:'legacy',startDate:'2026-05-01',sourcePaymentId:'old',paidAmount:2800,transactions:[{amount:2800,date:'2026-05-01'}]};
  const log=[],docs=['2026-06-18','2026-06-19','2026-07-04'].map((date,i)=>({id:'attendance'+i,data:()=>({
    sourceActive:i!==2,source:{studentId:'s',teacherId:'t',subjectId:'piano',sourcePaymentId:'old',date,status:'attended'}})}));
  await assert.rejects(mod.exports({term,docs,log,review:false}),/未承接/);
  const payload=await mod.exports({term,docs,log,review:true});
  const domain=require('../functions/passReview');
  const history=domain.scopeHistory(payload,term,{},domain.reviewWindow('2026-12-19'));
  assert.deepEqual(log,[['source.studentId','==','s'],['s','2026-06-19','2026-12-19']]);
  assert.deepEqual(history.lessons.map(l=>[l.periodId,l.date]),[['legacy','2026-06-19']]);
  assert.equal(history.periods[0].spansBoundary,true);
  assert.equal(history.otherLessons.length,0);
});
test('quick review reads only selected schedule changes and computes missing term numbers without writing',async()=>{
  const fields=[];
  const db={collection:name=>({where:(field,op,id)=>({get:async()=>{
    assert.equal(id,'s');
    if(name!=='coursePortalScheduleChanges')return {docs:[]};
    fields.push(field);
    return {docs:['2026-12-08','2026-10-03'].map(date=>({id:date,data:()=>({event:{date,studentIds:['s']}})}))};
  }})}),batch(){throw Error('preview must not write');}};
  api.init(db);
  const changes=await api.passReviewChanges('s','2026-12-01','2026-12-19');
  assert.deepEqual(changes.map(d=>d.id),['2026-12-08']);
  assert.deepEqual(fields,['event.studentId','event.studentIds','event.students','event.student_ids']);
  const result=await api.assignNewSystemPeriodNumbers([unpaid],{readOnly:true});
  assert.equal(result[0].systemPeriodNo,1);
});
function fixture(mirror=false) {
  const records = new Map();
  const get = (name,id)=>records.get(name+'/'+id);
  const put = (name,id,value)=>records.set(name+'/'+id,structuredClone(value));
  const snapshot = (name,id)=>({id,ref:doc(name,id),exists:get(name,id)!==undefined,data:()=>structuredClone(get(name,id))});
  const doc = (name,id)=>({name,id,get:async()=>snapshot(name,id)});
  const read = ref=>{
    if (ref.id) return snapshot(ref.name,ref.id);
    const docs = [];
    for (const [key,row] of records) {
      const [name,id]=key.split('/');
      if (name===ref.name && ref.field.split('.').reduce((r,k)=>r?.[k],row)===ref.value)
        docs.push(snapshot(name,id));
    }
    return {docs};
  };
  const db = {
    collection:name=>({doc:id=>doc(name,id),where:(field,op,value)=>({name,field,value})}),
    async runTransaction(action) {
      const writes=[];
      const set=(ref,data,opt)=>writes.push({ref,data,opt});
      const result=await action({get:async ref=>{assert.equal(writes.length,0);return read(ref);},
        set,update:(ref,data)=>set(ref,data,{merge:true}),
        create:(ref,data)=>{assert.equal(get(ref.name,ref.id),undefined);set(ref,data);}});
      for(const {ref:{name,id},data,opt} of writes) {
        const next=opt?.merge?{...get(name,id)}:{};
        for (const [key,value] of Object.entries(data)) {
          if (value?.remove) delete next[key];
          else if (value?.increment) next[key]=(next[key]||0)+value.increment;
          else next[key]=value;
        }
        put(name,id,next);
      }
      return result;
    }
  };
  api.init(db);
  if (mirror) put(api.mirror,'original',{sourceActive:true,source:unpaid});
  else put(api.periods,unpaid.id,unpaid);
  put(api.requests,'bill',invoice);
  const prepare = (overrides={})=>db.runTransaction(async tx=>{
    const payment = await api.preparePassPayment(tx,{...input,...overrides});
    payment.apply();
  });
  const approve = (overrides={})=>prepare({action:'approve',managerId:'manager',...overrides});
  const ledger = ()=>db.runTransaction(tx=>api.studentPaymentLedger(tx,'s'));
  return {db,records,get,put,prepare,approve,ledger};
}
for (const mirror of [true,false]) test((mirror?'imported':'native')+' period, review and approval never create cash, receipt, payroll or attendance rows',async()=>{
  const {prepare,approve,get,records,ledger,db}=fixture(mirror);
  await prepare();
  const [p]=await ledger();
  assert.equal(api.tuitionOutstandingAmount(p),2800);
  assert.equal(api.tuitionBasePaidAmount(p),0);
  assert.equal(p.passPayment.status,'pending');
  assert.equal(passTransactions(p).length,0);
  const blocked=protectedRequests([p]);
  assert.ok(blocked(invoice));
  assert.ok(blocked({...invoice,targetPeriodId:''}));
  assert.ok(!blocked({...invoice,studentId:'other'}));
  assert.ok(!blocked({...invoice,targetPeriodId:'different'}));
  assert.ok(!blocked({...invoice,targetPeriodId:'',nextPeriodNo:3}));
  const requests=publicRequests([p],[invoice]);
  assert.equal(requests.length,1);
  assert.equal(requests[0].status,'pending_review');
  const choices=optionsFor([{...p,outstandingAmount:2800}],requests,student);
  assert.equal(choices[0].status,'pending_review');
  assert.throws(()=>validateCart({studentId:'s',subjectId:'piano',periodIds:['late'],prepayCount:0,expectedAmount:2800},choices,()=>{throw Error('blocked')}));
  await assert.rejects(db.runTransaction(tx=>api.checkoutLedger(tx,{studentId:'s',subjectId:'piano',
    items:[{periodId:'late',number:2,amount:2800}],prepayCount:0,prepayUnit:0,expectedAmount:2800})));
  const cash = ()=>api.adminRecordTuitionTransaction({id:'second',periodId:'late',type:'payment',amount:2800,date:'2026-10-01'});
  await assert.rejects(cash(),/歷史補登/);
  await assert.rejects(prepare({requestId:'other'}));
  await assert.rejects(approve({paidDate:'2026-09-22'}));
  await approve();
  await assert.rejects(approve());
  await assert.rejects(cash(),/歷史補登/);
  const [paid]=await ledger();
  assert.equal(api.tuitionBasePaidAmount(paid),2800);
  assert.equal(api.tuitionOutstandingAmount(paid),0);
  assert.equal(paid.paidAmount,0);
  assert.deepEqual(paid.transactions,[]);
  assert.deepEqual(passTransactions(paid),[{date:'2026-09-17',type:'historical',amount:2800}]);
  assert.deepEqual(publicRequests([paid],[invoice]),[]);
  assert.equal(get(api.requests,'bill').status,'externally_settled');
  assert.equal(get(api.requests,'bill').active,false);
  for(const key of records.keys())assert.ok([api.periods,api.mirror,api.requests,'coursePortalRuntime'].includes(key.split('/')[0]));
  const [later]=api.mergePortalTuitionRows([paid],[],[{id:'imported',periodId:'late',amount:2800,type:'payment',date:'2026-09-17',status:'confirmed'}]);
  assert.equal(api.tuitionBasePaidAmount(later),2800);
  assert.equal(passTransactions(later).length,1);
});
test('correction requests keep the hold and rejection restores the original untouched bill',async()=>{
  const {prepare,get,ledger}=fixture();
  await prepare();
  await prepare({paidDate:'2026-09-18'});
  assert.equal((await ledger())[0].passPayment.paidDate,'2026-09-18');
  await assert.rejects(prepare({action:'release',requestId:'other'}));
  await prepare({action:'release'});
  assert.equal((await ledger())[0].passPayment,undefined);
  assert.deepEqual(get(api.requests,'bill'),invoice);
});
test('invalid identities, a changed fee, a partial payment, a pending transfer and a stale approval are blocked',async()=>{
  const {prepare,approve,get,put}=fixture();
  for(const changes of [{teacherId:'x'},{studentId:'x'},{periodId:'missing'},{subjectId:'other'},
      {amount:2700},{paidDate:'2026-02-30'},{paidDate:'2026-12-20'}])await assert.rejects(prepare(changes));
  for (const status of ['pending_review','onsite_pending','checkout_pending','confirmed']) {
    put(api.requests,'bill',{...invoice,status});
    await assert.rejects(prepare());
  }
  put(api.requests,'bill',{...invoice,targetPeriodId:'',status:'pending_review',checkoutVersion:1,items:[{periodId:'late'}]});
  await assert.rejects(prepare());
  put(api.requests,'bill',invoice);
  await prepare();
  for(const changes of [{paidAmount:70},{expectedAmount:3300},{teacherId:'other'},{active:false},
      {transactions:[{type:'payment',amount:2800}]}]) {
    put(api.periods,'late',{...unpaid,passPayment:get(api.periods,'late').passPayment,...changes});
    await assert.rejects(approve());
    assert.equal(get(api.periods,'late').passPayment.status,'pending');
  }
});
test('same original receipt can be linked, conflicting receipts cannot be silently overridden',async()=>{
  const {prepare,approve,get,put}=fixture();
  const receipt={id:'receipt',periodId:'late',studentId:'s',status:'issued',amount:2800,paymentDate:input.paidDate};
  put(api.receipts,'receipt',{...receipt,amount:2300});
  await assert.rejects(prepare());
  put(api.receipts,'receipt',receipt);
  await prepare();await approve();
  assert.equal(get(api.periods,'late').passPayment.receiptId,'receipt');
  assert.deepEqual(get(api.receipts,'receipt'),receipt);
});
test('real review service, proof resubmission and final approval unlock a checked pass atomically',async()=>{
  const {db,ledger}=fixture();
  const history=async()=>({lessons:[],periods:(await ledger()).map(p=>({...p,expectedAmount:2800,
    outstandingAmount:api.tuitionOutstandingAmount(p),paidAmount:api.tuitionBasePaidAmount(p),
    ...(p.passPayment?.status==='pending'?{paymentState:'pending_review',passPaymentPending:true}:{})}))});
  const service=createPassReview({db,policy:{enabled:true,start:'2026-12-19',end:'2027-01-18'},
    hash:api.hash,today:()=> '2026-12-19',nowText:()=> '2026-12-19 09:15',
    roster:async()=>[{teacherId:'t',studentId:'s',studentName:'測試生',teacherName:'測試老師'}],
    bindings:async()=>new Set(),history,preparePayment:api.preparePassPayment,
    fail:m=>{throw Error(m);},validatePhoto:async()=>true});
  const teacher=(action,data={})=>service.teacher({action,studentId:'s',...data},{role:'teacher',teacherId:'t'});
  const submit={confirmed:true,periodId:unpaid.id,paidDate:input.paidDate};
  const {row}=await teacher('submit',{...submit,version:0});
  const id=row.requests[0].id;
  const review=(action,version)=>service.manager({id,action,version,reason:'核對收費章',confirmed:true},'manager');
  const checked=await teacher('finish',{version:row.version,datesChecked:true,feesChecked:true});
  assert.equal(checked.row.canInvite,false);
  await review('photo',row.requests[0].version);
  const detail=await teacher('detail');
  assert.equal(detail.row.status,'photo');
  const resubmitted=await teacher('submit',{...submit,version:detail.row.version,photoData:'data:image/png;base64,AAAA'});
  await review('approve',resubmitted.row.requests[0].version);
  const final=await teacher('detail');
  assert.equal(final.row.canInvite,true);
  assert.equal(final.history.periods[0].outstandingAmount,0);
  assert.equal(final.history.periods[0].passPayment.paidDate,input.paidDate);
});
for (const file of ['operations-course-inline-runtime.js','course-scheduler.js']) {
  test(file+' shows a historical stamp without offering a new cash entry or receipt',()=>{
    const c = vm.createContext({state:{},esc:String,isSandbox:()=>true,subjectById:()=>({name:'鋼琴'}),
      feeById:()=>({}),periodLessonSlots:()=>'',money:n=>'$'+n,sum:rows=>rows.reduce((a,b)=>a+b,0)});
    function load(filename,names) {
      const script=fs.readFileSync(path.resolve(__dirname,'..',filename),'utf8');
      for(const name of names){
        const start=script.indexOf('  function '+name+'(');
        assert.ok(start>=0,name);
        vm.runInContext(script.slice(start,script.indexOf('\n  function ',start+1)),c);
      }
    }
    load('course-scheduler-data.js',['clean','numberOf','array','safeId','dateKey','clone','planSnapshot','normalizeTransactions','normalizePeriods']);
    load(file,['periodNetExpectedAmount','periodPaid','periodRefunded','periodBalance','isTrialPeriod','trialPeriodEditable','tuitionTableHtml']);
    const html=status=>{
      const row={...unpaid,passPayment:status?{status,amount:2800,paidDate:input.paidDate}:undefined};
      c.state.tuitionPeriods=c.normalizePeriods({tuitionPeriods:[row]},[]);
      return c.tuitionTableHtml('s');
    };
    assert.match(html(''),/data-period-pay/);
    assert.match(html('pending'),/補登待確認/);
    assert.doesNotMatch(html('pending'),/data-period-pay|data-tuition-receipt|已繳清/);
    const approved=html('approved');
    assert.match(approved,/已繳清/);
    assert.match(approved,/2026-09-17/);
    assert.doesNotMatch(approved,/data-period-pay|data-tuition-receipt|data-transaction-correct/);
  });
}

const domain = require('../functions/passReview');
const correction=require('../functions/passCorrection');
const same={type:'same',dates:[],unknown:0};
const missing=(date)=>({type:'missing',dates:date?[date]:[],unknown:date?0:1});
function liveFixture(mirror=false){
  const f=fixture(mirror);
  const {db,ledger}=f;
  const history=async()=>{
    const lessons=[];
    const periods=api.applyPortalAttendanceToPeriods(await ledger(),[],[]).map(p=>{
      const out={...p,transactions:passTransactions(p),expectedAmount:2800,outstandingAmount:api.tuitionOutstandingAmount(p),paidAmount:api.tuitionBasePaidAmount(p)};
      correction.applyCard(out,lessons,p.passCardRevision);return out;
    });
    return {periods,lessons};
  };
  const service=createPassReview({db,policy:{...domain.campaign,pilotTeacherId:'t'},
    hash:api.hash,today:()=> '2026-12-19',nowText:()=> '2026-12-19 09:15',
    roster:async()=>[{teacherId:'t',studentId:'s',studentName:'測試生',teacherName:'測試老師'}],
    bindings:async()=>new Set(),history,prepareCorrection:api.prepareCorrection,
    fail:m=>{throw Error(m);}});
  const teacher=(action,data={},preview=false)=>service.teacher({action,studentId:'s',...data},{role:'teacher',teacherId:'t'},preview);
  const proposal=async(fee=same,lesson=same)=>{
    const {historyKey,history:{reviewFrom,reviewThrough},row}=await teacher('detail');
    return {fee,lesson,confirmed:true,version:row.version,reviewFrom,reviewThrough,subjectId:'piano',historyKey};
  };
  const decide=(r,action='approve')=>service.manager({id:r.id,version:r.version,action,reason:'請再次核對',confirmed:true},'manager');
  return {...f,teacher,proposal,decide};
}
for(const mirror of [false,true])test('live rollout: report, approval, corrected pass and permission only after approval, imported='+mirror,async()=>{
  const f=liveFixture(mirror);
  const details=await f.proposal(missing('2026-11-25'),missing('2026-12-16'));
  await assert.rejects(f.teacher('report',details,true));
  await assert.rejects(f.teacher('report',{...details,historyKey:'wrong'}));
  await assert.rejects(f.teacher('report',{...details,subjectId:'other'}));
  await assert.rejects(f.teacher('report',{...details,lesson:missing('2026-02-29')}));
  const {row}=await f.teacher('report',details),r=row.requests[0];
  assert.equal(row.status,'pending');assert.equal(row.canInvite,false);
  assert.equal((await f.ledger())[0].passPayment,undefined);
  await assert.rejects(f.teacher('report',details));
  await assert.rejects(f.teacher('finish',{version:row.version,datesChecked:true,feesChecked:true}));
  await assert.rejects(f.teacher('forgot',{version:row.version}));
  await f.decide(r);
  const result=await f.teacher('detail');
  assert.equal(result.row.status,'done');assert.ok(result.row.canInvite);
  assert.equal(result.history.periods[0].usedCount,3);assert.equal(result.history.lessons[0].date,'2026-12-16');
  assert.equal(result.history.periods[0].outstandingAmount,0);assert.equal(result.history.periods[0].transactions[0].date,'2026-11-25');
  assert.equal(f.get(api.requests,'bill').status,'externally_settled');
  assert.ok([...f.records.keys()].every(k=>![api.teacherAttendance,api.payments,api.receipts].includes(k.split('/')[0])));
  await assert.rejects(f.decide(r));
});
test('pilot cannot bypass an unchanged report or a rejection and supervisors cannot approve a stale version',async()=>{
  const f=liveFixture();
  const r=(await f.teacher('report',await f.proposal())).row.requests[0];
  await f.decide(r,'reject');
  const {row}=await f.teacher('detail');assert.equal(row.status,'returned');assert.equal(row.canInvite,false);
  const next=(await f.teacher('report',await f.proposal())).row.requests[0];
  await assert.rejects(f.decide(r));await f.decide(next);
  assert.ok((await f.teacher('detail')).row.canInvite);
  assert.equal((await f.ledger())[0].passPayment,undefined);
});
test('stale data, existing transfers and receipts block all writes and leave binding closed',async()=>{
  for(const mode of ['transfer','receipt','fee']){
    const f=liveFixture();
    const r=(await f.teacher('report',await f.proposal(missing(),missing()))).row.requests[0];
    if(mode==='transfer')f.put(api.requests,'bill',{...invoice,status:'pending_review'});
    if(mode==='receipt')f.put(api.receipts,'receipt',{periodId:'late',studentId:'s',status:'issued',amount:2800,paymentDate:'2026-11-01'});
    if(mode==='fee')f.put(api.periods,'late',{...unpaid,paidAmount:123});
    await assert.rejects(f.decide(r));
    assert.equal((await f.ledger())[0].passCardRevision,undefined);
    assert.equal((await f.teacher('detail')).row.canInvite,false);
  }
});
test('unknown dates never become clock-ins or invented receipts',async()=>{
  const f=liveFixture();
  await f.decide((await f.teacher('report',await f.proposal(missing(),missing()))).row.requests[0]);
  const {history}=await f.teacher('detail');
  assert.equal(history.lessons.length,0);assert.equal(history.periods[0].passEarlierLessons,1);
  assert.ok(history.periods[0].passEarlierPayment);assert.equal(history.periods[0].usedCount,3);
  assert.equal(history.periods[0].paidAmount,2800);assert.equal(history.periods[0].transactions.length,0);
});
test('date insertion moves stamps, keeps each original price and respects the family cutoff',()=>{
  const periods=['2026-09-23','2026-11-24',''].map((date,i)=>({id:'p'+i,subjectId:'s',periodNo:i+1,expectedAmount:i?3000:2800,
    paidAmount:date?(i?3000:2800):0,outstandingAmount:date?0:3000,transactions:date?[{date,amount:i?3000:2800}]:[]}));
  const data={subjectId:'s',fee:missing('2026-10-25'),lesson:same,confirmed:true};
  const h={reviewThrough:'2026-12-23',periods,lessons:[]};
  const plan=correction.report(data,h,assert.fail).plan;
  assert.deepEqual(plan.changes.map(c=>[c.amount,c.after]),[[3000,'2026-10-25'],[3000,'2026-11-24']]);
  const extra=correction.report({...data,fee:{type:'extra',dates:['2026-09-23'],unknown:0}},h,assert.fail);
  assert.deepEqual(extra.plan.changes.map(c=>c.after),['2026-11-24','未繳']);
  assert.ok(correction.familyVisible(periods[0],h.reviewThrough));
  assert.ok(!correction.familyVisible(periods[0],'2026-12-24'));
  assert.ok(correction.familyVisible(periods[2],'2027-06-01'));
});
