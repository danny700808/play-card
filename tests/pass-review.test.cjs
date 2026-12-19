'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const domain=require('../functions/passReview');
const {makeFixture}=require('./pass-review-fixture.cjs');
const setup=opts=>makeFixture(domain,opts);
const submit={action:'submit',studentId:'s1',periodId:'s1-p2',version:0,paidDate:'2026-11-07',confirmed:true};
const decision=(req,action='approve')=>({action,id:req.id,version:req.version,confirmed:true,reason:'請核對日期'});
const get=async (f,s='s1')=>(await f.teacher({action:'detail',studentId:s})).row;
test('manager mobile preview reads only teacher scope before release and cannot send or bind',async()=>{
 const f=setup({policy:domain.campaign});
 const read=d=>f.api.teacher(d,{role:'teacher',teacherId:'t1'},true);
 const data=await read({action:'list'});
 assert.equal(data.readOnly,true);assert.equal(data.enabled,true);assert.equal(data.reminders,false);
 assert.ok(data.rows.length&&data.rows.every(r=>!r.canInvite));
 const detail=await read({action:'detail',studentId:'s1'});
 assert.equal(detail.history.periods.length,3);
 await assert.rejects(read({action:'detail',studentId:'other'}));
 for(const action of ['submit','finish','forgot'])await assert.rejects(read({...submit,action}),/唯讀/);
 assert.equal(f.tables.get(domain.CASES).size,0);
});
test('rollout is staged, preview and forged IDs cannot change records',async()=>{
 const f=setup({policy:domain.campaign});
 assert.equal(domain.campaign.enabled,false);
 assert.deepEqual((await f.teacher({action:'list'})).rows,[]);
 await assert.rejects(f.teacher(submit),/尚未開放/);
 const w=setup();
 await assert.rejects(w.api.teacher(submit,{role:'teacher',teacherId:'wrong'}));
 await assert.rejects(w.api.teacher(submit,{role:'teacher',teacherId:'t1'},true));
 await assert.rejects(w.api.manager({action:'list'},''));
 await assert.rejects(w.teacher({...submit,studentId:'s2'}));
 assert.equal(w.tables.get(domain.CASES).size,0);
});
test('Taipei inclusive month only limits daily prompts, not existing cases',async()=>{
 const f=setup({initialDay:'2026-12-18'}),list=()=>f.teacher({action:'list'});
 assert.equal((await list()).reminders,false);
 for(const d of ['2026-12-19','2026-12-31','2027-01-18']){f.setDay(d);assert.equal((await list()).reminders,true);}
 await f.finish('s2');f.setDay('2027-01-19');assert.equal((await list()).reminders,false);
 assert.equal((await get(f,'s2')).canInvite,true);
});
test('teacher can defer, complete once, then actual binding determines the remaining prompt',async()=>{
 const f=setup();
 const a=await f.teacher({action:'forgot',studentId:'s2',version:0});
 assert.equal(a.row.forgotDate,'2026-12-19');assert.equal(a.row.canInvite,false);
 await assert.rejects(f.teacher({action:'finish',studentId:'s2',version:1,datesChecked:true}));
 await f.finish('s2',1);await assert.rejects(f.finish('s2',2));
 assert.equal((await get(f,'s2')).canInvite,true);
 f.linked.add('s2');assert.equal((await get(f,'s2')).bound,true);
 assert.equal((await get(f,'s5')).bound,true);assert.equal((await get(f,'s5')).canInvite,false);
});
test('a single confirmation cannot skip unpaid terms and confirming unpaid never posts a payment',async()=>{
 const f=setup();
 await assert.rejects(f.finish('s1'),/逐期/);
 const data={action:'finish',studentId:'s1',version:0,datesChecked:true,feesChecked:true};
 await assert.rejects(f.teacher({...data,unpaidPeriodIds:['s2-p2']}),/逐期/);
 const {row}=await f.teacher({...data,unpaidPeriodIds:['s1-p2']});
 assert.equal(row.status,'done');assert.equal((await f.deps.history('t1','s1')).periods[1].outstandingAmount,2800);
 assert.equal(f.tables.get('fixturePayments').size,0);
});
test('approval uses original date and amount and unlocks only after both checks; stale requests fail',async()=>{
 const f=setup();const r=(await f.teacher({...submit,amount:1,teacherId:'someone'})).row;
 assert.equal(r.requests[0].amount,2800);assert.equal(r.teacherId,'t1');
 await assert.rejects(f.teacher(submit));await assert.rejects(f.teacher({...submit,version:1}));
 const wait=await f.finish('s1',1);assert.equal(wait.row.status,'pending');assert.equal(wait.row.canInvite,false);
 const approve=decision(r.requests[0]);await f.manager(approve);await assert.rejects(f.manager(approve));
 const {row,history}=await f.teacher({action:'detail',studentId:'s1'});
 assert.equal(row.status,'done');assert.equal(row.canInvite,true);
 assert.equal(history.periods[1].transactions[0].date,submit.paidDate);
 assert.equal(history.periods[1].outstandingAmount,0);assert.equal(f.tables.get('coursePortalPassReviewEvents').size,3);
});
test('a desk decision without teacher confirmation does not release binding',async()=>{
 const f=setup(),r=(await f.teacher(submit)).row;
 await f.manager(decision(r.requests[0]));
 assert.equal((await get(f)).canInvite,false);assert.equal((await f.finish('s1',2)).row.canInvite,true);
});
test('invalid, future, partial, paid, and conflicting transfer periods are rejected',async()=>{
 const f=setup();
 for(const d of ['2026-12-20','2026-02-29','2026-1-09','',null])await assert.rejects(f.teacher({...submit,paidDate:d}));
 await assert.rejects(f.teacher({...submit,periodId:'s1-p1'}));
 const p=f.histories.get('s1').periods[1];p.paidAmount=10;await assert.rejects(f.teacher(submit));
 p.paidAmount=0;p.paymentState='pending_review';await assert.rejects(f.teacher(submit));
});
test('request a photo, resubmit against hold, scoped detail only, old approval rejected',async()=>{
 const f=setup();await f.seed();
 const r=(await get(f,'s3')).requests[0];
 await f.manager(decision(r,'photo'));
 assert.equal((await get(f,'s3')).status,'photo');
 const again={...submit,studentId:'s3',periodId:'s3-p2',version:3};
 await assert.rejects(f.teacher(again),/照片/);
 const photoData='data:image/jpeg;base64,YWJj';
 const next=(await f.teacher({...again,photoData})).row;
 await assert.rejects(f.manager(decision(r)));
 const list=await f.manager({action:'list'});
 assert.ok(!JSON.stringify(list).includes(photoData));
 assert.equal((await f.manager({action:'detail',teacherId:'t1',studentId:'s3',id:r.id})).photoData,photoData);
 await f.manager(decision(next.requests[0]));
 assert.equal((await get(f,'s3')).status,'done');
});
test('rejection requires explicit resolution before invitation',async()=>{
 const f=setup();await f.seed();
 await f.manager(decision((await get(f,'s3')).requests[0],'reject'));
 const row=await get(f,'s3');
 assert.equal(row.status,'returned');assert.equal(row.checked,false);
 await assert.rejects(f.finish('s3',row.version));
 const next=await f.teacher({...submit,studentId:'s3',periodId:'s3-p2',version:row.version,paidDate:'2026-11-06'});
 assert.equal(next.row.status,'pending');
});
test('two unpaid terms must both be approved, without duplicate teacher check',async()=>{
 const f=setup(),p=f.histories.get('s1').periods[0];
 Object.assign(p,{paidAmount:0,outstandingAmount:2800,transactions:[]});
 await f.teacher(submit);await f.teacher({...submit,periodId:p.id,version:1});
 const {row}=await f.finish('s1',2);
 await f.manager(decision(row.requests[1]));assert.equal((await get(f)).canInvite,false);
 await f.manager(decision(row.requests[0]));assert.equal((await get(f)).canInvite,true);
});
test('the same transaction that issues a new invite must see a completed check',async()=>{
 const {rosterBindings}=require('../functions/studentRosterBindings');
 const f=setup();
 const args={db:f.db,FieldValue:{serverTimestamp:()=>1},Timestamp:{fromMillis:x=>x},roster:[{id:'s2',name:'乙',subjectIds:['x']}],
  groups:[],session:{teacherId:'t1'},data:{studentId:'s2',action:'invite',confirmed:true},
  passGate:async(t,s,tx)=>{const ref=f.db.collection(domain.CASES).doc(domain.keyOf(f.deps.hash,t,s));
    return domain.statusOf((await tx.get(ref)).data()||{})==='done';}};
 await assert.rejects(rosterBindings(args),/完成上課證核對/);
 await f.finish('s2');assert.ok((await rosterBindings(args)).raw);
});
