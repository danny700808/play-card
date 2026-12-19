'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {setup}=require('./teacher-applications-fixture.cjs');
const admin={rawRequest:'manager'};
const request={action:'submit',requestId:'example-request-1',type:'reward',studentId:'s1',studentName:'wrong',description:'課本',photoData:'data:image/jpeg;base64,/9j/2Q==',deferAmount:true};
test('pending reward requires a manager amount before booking and can post only once',async()=>{
 const {api,requests,payroll}=setup();
 const {id}=await api.teacher({...request,amount:777});
 assert.equal((await api.teacher(request)).id,id);
 assert.equal(requests.size,1);
 await assert.rejects(api.teacher({...request,description:'不同'}),/已變更/);
 const [r]=(await api.inbox({},admin)).requests;
 assert.equal(r.requestedAmount,null);assert.equal(r.studentName,'學生甲');assert.equal(r.teacherName,'王老師');
 assert(!('photoData' in r));assert.equal((await api.inbox({action:'photo',id},admin)).photoData,request.photoData);
 for(const amount of [undefined,null,'',false,true,'0',-1,'2.5','3e3','NaN','1000001',Infinity])
   await assert.rejects(api.review({id,action:'approve',amount},admin),/整數/);
 assert.equal(requests.get(id).status,'pending');assert.equal(payroll.size,0);
 const approve={id,action:'approve',amount:'30',teacherId:'t2',type:'deduction'};
 await api.review(approve,admin);
 await assert.rejects(api.review(approve,admin),/已處理/);
 await assert.rejects(api.review({id,action:'reject'},admin),/已處理/);
 const row=payroll.get('bonus-'+id);
 assert.equal(row.teacherId,'t1');assert.equal(row.amount,30);assert.equal(row.type,'teacher_bonus');
 assert.equal(row.month,'2026-12');assert.equal(row.date,'2026-12-17');assert.equal(payroll.size,1);
 const [result]=(await api.teacher({action:'history'})).requests;
 assert.equal(result.approvedAmount,30);assert.equal(result.status,'approved');assert.equal(requests.get(id).reviewedBy,'admin');
});
test('deduction contains no student data or photo and cannot defer the amount',async()=>{
 const {api,requests,payroll}=setup();
 const d={requestId:'example-deduction-1',action:'submit',type:'deduction',description:'自購教材',amount:200};
 for(const extra of [{studentId:'s1'},{photoData:'foo'},{studentName:'X'},{deferAmount:true},{amount:0}])await assert.rejects(api.teacher({...d,...extra}));
 const {id}=await api.teacher(d);assert.equal(requests.get(id).requestedAmount,200);
 await api.review({action:'approve',id,amount:200},admin);
 const entry=payroll.get('bonus-'+id);assert.equal(entry.type,'deduction');assert.equal(entry.amount,200);
 for(const obj of [entry,requests.get(id)])for(const k of ['studentId','studentName','photoData'])assert(!Object.hasOwn(obj,k));
});
test('manager rejection and isolated teacher history',async()=>{
 const {api,payroll}=setup();
 const {id}=await api.teacher({...request,deferAmount:false,amount:99});
 assert.equal((await api.inbox({},admin)).requests[0].requestedAmount,99);
 await api.review({id,action:'reject',returnReason:'編號不清楚'},admin);
 assert.equal((await api.teacher({action:'history'})).requests[0].returnReason,'編號不清楚');
 assert.equal((await api.teacher({action:'history',sessionToken:'t2',teacherId:'t1'})).requests.length,0);
 await assert.rejects(api.review({id,action:'approve',amount:75},admin));
 assert.equal(payroll.size,0);
});
test('refuses access outside the active teacher roster or manager identity',async()=>{
 const {api}=setup();
 for(const other of [{studentId:'s2'},{role:'student'},{photoData:''},{photoData:'javascript:example'},{deferAmount:false},{type:'invalid'}])await assert.rejects(api.teacher({...request,...other}));
 await assert.rejects(api.inbox({},{rawRequest:'student'}),/管理者/);
 await assert.rejects(api.review({action:'approve',amount:100,id:'abc'},{}),/管理者/);
});
test('old applications remain reviewable and more than 30 records are accessible',async()=>{
 const {api,requests,payroll}=setup();
 for(let i=0;i<32;i++)requests.set('old'+i,{teacherId:'t1',studentName:'學生乙',description:'移調夾',status:'pending'});
 const a=await api.inbox({},admin),b=await api.inbox({cursor:a.cursor},admin);
 assert.equal(a.requests.length,30);assert.equal(b.requests.length,2);assert.equal(b.cursor,'');
 await api.review({id:'old0',action:'approve',amount:100},admin);assert.equal(payroll.get('bonus-old0').type,'teacher_bonus');
});

test('teacher sees the selected salary direction in the switch, guidance and submit label, including after a retry', async()=>{
 const {JSDOM}=require('jsdom'),fs=require('node:fs');
 const dom=new JSDOM(fs.readFileSync('teacher-course-portal.html','utf8'),{runScripts:'outside-only',url:'https://example.test/'});
 const w=dom.window,doc=w.document,find=s=>doc.querySelector('#bonusRequestModal '+s);
 doc.getElementById('bonusRequestModal').showModal=()=>{};
 w.eval(fs.readFileSync('teacher-applications.js','utf8'));
 let session='t1';
 const calls=[];
 const ui=w.TeacherApplications.teacher({session:()=>session,invoke:async(name,q)=>{
   calls.push(q);throw Error('請稍後再試');
 }});
 ui.open({id:'s1',name:'學生甲'});
 const verify=(type,kind,impact)=>{
   assert.equal(find('form').dataset.eduType,type);
   assert.equal(find('.edu-switch [aria-pressed=true]').dataset.kind,type);
   assert.equal(doc.querySelectorAll('.edu-switch [aria-pressed=true]').length,1);
   assert.match(find('.edu-effect').textContent,impact);
   assert.equal(find('#eduSubmit').textContent,'送出'+kind+'申請');
   assert.equal(find('#eduAmountLabel').textContent,kind+'金額');
 };
 verify('reward','獎勵',/加計當月薪資/);
 assert.equal(find('#bonusStudentName').textContent,'學生甲');
 find('[data-kind=deduction]').click();
 verify('deduction','扣款',/從當月薪資扣除/);
 assert.equal(find('#eduPerson').hidden,true);
 assert.equal(find('#eduReward').hidden,true);
 assert.equal(find('#eduDescLabel').textContent,'扣款事由');
 find('[name=description]').value='自購教材';find('[name=amount]').value='150';
 find('#eduSubmit').click();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls.length,1);assert.equal(calls[0].type,'deduction');
 assert.equal(calls[0].amount,150);assert.equal(calls[0].studentId,undefined);
 verify('deduction','扣款',/從當月薪資扣除/);
 find('[data-kind=reward]').click();
 verify('reward','獎勵',/加計當月薪資/);
 session='readonly-preview';ui.open({id:'s1',name:'學生甲'});
 find('[data-kind=deduction]').click();
 assert.ok(find('#eduSubmit').disabled);
 assert.equal(calls.length,1);
 dom.window.close();
});
