const test=require('node:test'),assert=require('node:assert/strict');
const {review,preview,enqueue}=require('../functions/stoppedTuition');
const row={id:'stop1',studentId:'s',studentName:'測試',subjectId:'g',subjectName:'吉他',currentUnpaidAmount:750,balanceVerified:true,effectiveDate:'2026-11-19'};
const binding={status:'active',studentId:'s',lineUserId:'demo-only'};
const fixture={today:'2026-12-19',monthAfter:()=> '2026-12-19',bindings:[binding,binding,{...binding,lineUserId:'ignore',reminderPayment:false},{...binding,lineUserId:'disabled',status:'inactive'},{...binding,studentId:'other',lineUserId:'other'}],dates:['2026-11-18'],messages:[],payments:[],notices:[],periodIds:new Set(['p'])};
const data=x=>review(row,{...fixture,...x});
test('one calendar month must have passed and an outstanding verified balance must remain',()=>{
 assert.equal(data().info.overdue,false);
 assert.equal(data({today:'2026-12-20'}).info.overdue,true);
 assert.equal(review({...row,currentUnpaidAmount:0},{...fixture,today:'2026-12-20'}).info.overdue,false);
 assert.deepEqual(data().targets,['demo-only']);
 assert.ok(data({bindings:[]}).info.blocked);
 assert.ok(data({notices:[{stopId:row.id,day:fixture.today}]}).info.blocked);
});
test('a matched transfer or checkout pauses reminders without crediting the account',()=>{
 const m={status:'pending',studentId:'s',topic:'學費與繳款',body:'【停課繳費 '+data().code+'】'};
 assert.ok(data({messages:[m]}).info.blocked);
 assert.equal(data({messages:[{...m,studentId:'else'}]}).info.blocked,'');
 assert.ok(data({payments:[{studentId:'s',status:'pending_review',items:[{periodId:'p'}]}]}).info.blocked);
 assert.equal(row.currentUnpaidAmount,750);
});
test('dry run queues only LINE with a fixed daily id and recomputes preview on amount change',()=>{
 const draftFor=x=>preview(x,data(),{bankName:'測試銀行',bankCode:'000',accountName:'測試',accountNumber:'test',branchName:'分行'},'https://example.org',fixture.today);
 const draft=draftFor(row);
 assert.match(draft.text,/750.*未收/);
 assert.match(draft.text,/門市櫃檯/);assert.match(draft.text,/tab=messages&studentId=s&stopped=/);
 assert.notEqual(draft.version,draftFor({...row,currentUnpaidAmount:900}).version);
 const writes=[],db={collection:name=>({doc:id=>name+'/'+id})},tx={create:(key,obj)=>writes.push({key,obj}),set:()=>{}};
 for(let i=0;i<2;i++)enqueue({tx,db,stamp:0,uid:'test',today:fixture.today,row,reviewed:data(),draft});
 assert.equal(writes.length,2);assert.equal(writes[0].key,writes[1].key);
 assert.equal(writes[0].obj.channel,'line');assert.equal(writes[0].obj.emailFallbackEnabled,false);
 assert.equal(writes[0].obj.targetEmail,undefined);
});
