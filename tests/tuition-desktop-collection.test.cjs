'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
for(const file of ['course-scheduler.js','operations-course-inline-runtime.js']){
 const source=fs.readFileSync(file,'utf8');
 function extract(name){const start=source.indexOf('  function '+name+'(');assert(start>=0);return source.slice(start,source.indexOf('\n  function ',start+1));}
 function setup(desktop){
  const fields={}, state={tuitionPeriods:[]}, saved=[];let pending;
  const $=id=>fields[id]||(fields[id]={value:'',checked:false,dataset:{},classList:{set:new Set(),toggle(k,on){on?this.set.add(k):this.set.delete(k);},contains(k){return this.set.has(k);}},reset(){}});
  const c={$,state,window:{matchMedia:()=>({matches:desktop}),YouziCoursePreviewData:{saveTuitionPeriods:async p=>saved.push(p)}},writable:()=>true,refreshFormOptions(){},selectTuitionStudent(id){$('tuitionStudent').value=id;},todayKey:()=> '2026-12-11',periodById:id=>state.tuitionPeriods.find(p=>p.id===id)||{},latestPeriod:()=>({}),updateTuitionForm(){},updateTuitionPurchaseSummary(){ $('tuitionPaymentAmount').value=0; },openModal(){},calendarPartial:()=>false,numberOf:v=>Number(v)||0,feeById:()=>({id:'plan',lessonCount:4}),tuitionPurchaseCount:()=>2,clone:v=>structuredClone(v),uid:()=> 'op',runUiOperation:(_m,_b,fn)=>pending=fn(),storedMigrationPin:()=>'',save(){},studentById:()=>({name:'測試'}),scheduleDraftAfterTuition:null,closeModal(){},currentView:'calendar',currentStudentId:'',toast(){},money:v=>'$'+v};
  vm.createContext(c);vm.runInContext(['openTuition','regularTuitionPeriod','pendingSoloCredit','renderTuitionReduction','updateTuitionCollectionFields','submitTuition'].map(extract).join('\n'),c);
  c.openTuition('test-student');
  for(const [id,value] of Object.entries({tuitionPlan:'plan',tuitionAmount:'2800',tuitionDiscount:'0',tuitionLessonCount:'4',tuitionSubject:'guitar'}))$(id).value=value;
  return {c,$,saved,async submit(){c.submitTuition({preventDefault(){}});await pending;}};
 }
 test(file+': desktop opens payment fields immediately with today and no checkbox',()=>{
  const {c,$}=setup(true);assert.equal($('tuitionPaymentDate').value,'2026-12-11');assert.equal($('tuitionCollectNow').checked,true);assert.equal($('tuitionCollectField').classList.contains('hidden'),true);
  for(const id of ['tuitionPaymentDateField','tuitionPaymentAmountField','tuitionPaymentMethodField']){assert.equal($(id).classList.contains('hidden'),false);assert.equal($(id).classList.contains('tuition-payment-highlight'),true);}
  $('tuitionId').value='existing';c.updateTuitionCollectionFields();assert.equal($('tuitionPaymentDateField').classList.contains('hidden'),true);
 });
 test(file+': first renewal uses the previous solo credit once and still sends the original plan price',async()=>{
  const h=setup(true),previous={id:'prior',periodNo:4,studentId:'test-student',subjectId:'guitar',soloCredit:200,
    soloBaseExpectedAmount:3600,soloBaseDiscount:0,soloBaseDiscountType:'amount',expectedAmount:3400,lessonCount:4,planId:'plan'};
  h.c.state.tuitionPeriods.push(previous);
  h.c.latestPeriod=()=>previous;
  h.c.tuitionReductionAmount=()=>0;
  h.c.openTuition('test-student');
  assert.equal(h.$('tuitionAmount').value,3600);
  h.c.renderTuitionReduction();
  assert.match(h.$('tuitionReductionSummary').textContent,/首期應收 \$3400.*共 2 期應收 \$7000/);
  h.$('tuitionPaymentAmount').value=7000;
  let refreshId;
  h.c.refreshSavedWorkspace=async options=>{refreshId=options.studentIds[0];};
  await h.submit();
  assert.equal(refreshId,'test-student');
  const [first,second]=h.saved[0].periods;
  assert.equal(first.expectedAmount,3600);assert.equal(second.expectedAmount,3600);
  assert.equal(first.transactions[0].amount,3400);assert.equal(second.transactions[0].amount,3600);
  previous.soloCreditForwarded=true;
  assert.equal(h.c.pendingSoloCredit('test-student','guitar'),0);
 });
 test(file+': mobile keeps optional collection',()=>{
  const {c,$}=setup(false);assert.equal($('tuitionCollectNow').checked,false);assert.equal($('tuitionCollectField').classList.contains('hidden'),false);assert.equal($('tuitionPaymentDateField').classList.contains('hidden'),true);
  $('tuitionCollectNow').checked=true;c.updateTuitionCollectionFields();assert.equal($('tuitionPaymentDateField').classList.contains('hidden'),false);assert.equal($('tuitionPaymentDateField').classList.contains('tuition-payment-highlight'),false);
 });
 for(const amount of ['',0,3500])test(file+': desktop saves actual collection '+JSON.stringify(amount)+' without extra checkbox',async()=>{
  const h=setup(true);h.$('tuitionPaymentAmount').value=amount;h.$('tuitionPaymentMethod').value='轉帳';await h.submit();const periods=h.saved[0].periods;
  assert.equal(periods.length,2);assert.equal(periods.flatMap(p=>p.transactions).reduce((n,t)=>n+t.amount,0),Number(amount)||0);
  if(Number(amount)>0){assert.equal(periods[0].transactions[0].amount,2800);assert.equal(periods[1].transactions[0].amount,700);assert.equal(periods[0].transactions[0].date,'2026-12-11');assert.equal(periods[0].transactions[0].method,'轉帳');}else assert.equal(periods.flatMap(p=>p.transactions).length,0);
 });
}
