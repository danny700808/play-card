'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const {createEnrollmentService}=require('../functions/enrollment');
const confirmationMessage=require('../functions/enrollmentConfirmationMessage');
const source=fs.readFileSync(require('path').join(__dirname,'../functions/coursePortal.js'),'utf8');
function harness({pair=false,blockers=[]}={}){
 const row={form:{name:'測試甲',secondName:pair?'測試乙':'',secondPhone:pair?'0922222222':'',subjectId:'piano',courseName:'古典鋼琴',optionName:pair?'雙人班':'單人班',phone:'0912345678',email:'test@example.invalid',date:'2026-11-21',time:'13:00'},line:{lineUserId:'U'+'a'.repeat(32),lineDisplayName:'已驗證測試',lineFriendFlag:true},consent:{verifiedAt:1},version:1,status:'received',studentIds:[],messages:[]};
 const docs=new Map([['runtime/version',{version:1}],['onlineEnrollmentSubmissions/enr-test',row]]);let serial=Promise.resolve();
 const at=(obj,key)=>key.split('.').reduce((v,k)=>v?.[k],obj);
 const snap=p=>({id:p.split('/').at(-1),exists:docs.has(p),ref:ref(p),data:()=>structuredClone(docs.get(p))});
 const ref=p=>({path:p,id:p.split('/').at(-1),get:async()=>snap(p)});
 const query=(name,filters=[])=>({name,filters,query:true,doc:id=>ref(name+'/'+id),where:(f,op,v)=>query(name,[...filters,{f,op,v}]),get:async()=>querySnap({name,filters})});
 const querySnap=q=>({docs:[...docs.keys()].filter(p=>p.split('/')[0]===q.name&&q.filters.every(({f,op,v})=>op==='array-contains'?(at(docs.get(p),f)||[]).includes(v):at(docs.get(p),f)===v)).map(snap)});
 const db={collection:query,runTransaction:fn=>{const p=serial.then(async()=>{let writing=false;const staged=structuredClone(docs);const result=await fn({get:async r=>{assert(!writing,'all reads precede writes');return r.query?querySnap(r):snap(r.path);},set:(r,v)=>{writing=true;staged.set(r.path,{...staged.get(r.path),...structuredClone(v)});},update:(r,v)=>{writing=true;assert(staged.has(r.path));staged.set(r.path,{...staged.get(r.path),...structuredClone(v)});},create:(r,v)=>{writing=true;assert(!staged.has(r.path));staged.set(r.path,structuredClone(v));}});docs.clear();for(const pair of staged)docs.set(...pair);return result;});serial=p.catch(()=>{});return p;}};
 const plans=[{id:'plan',subjectId:'piano',name:'外聘 6/4 2800',amount:2800,lessonCount:4,splitType:'ratio',splitValue:0.6,active:true}];
 const catalog={subjects:[{id:'piano',name:'鋼琴'}],teachers:[{id:'teacher',name:'測試老師',subjectIds:['piano']}],rooms:[{id:'room',name:'鋼琴教室',subjectIds:['piano']}],feePlans:plans};
 const minutes=t=>Number(t?.slice(0,2))*60+Number(t?.slice(3,5)),groups=()=>[...docs.entries()].filter(([p])=>p.startsWith('coursePortalStudentGroups/')).map(([,v])=>v);
 const c={db,require:()=>require('../functions/classDateAccess'),jsonValue:v=>v,TUITION_PERIODS:'coursePortalTuitionPeriods',MIRROR:{tuitionPeriods:'mirrorPeriods'},clean:v=>String(v??'').trim(),dateKey:v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'')?v:'',timeMinutes:minutes,normalizePhone:v=>v,
  addDays:(d,n)=>new Date(Date.parse(d+'T12:00:00Z')+n*86400000).toISOString().slice(0,10),assertPortalInterval:(a,b)=>{assert(minutes(b)>minutes(a));},HttpsError:require('node:module').createRequire(require.resolve('../functions/enrollment'))('firebase-functions/v2/https').HttpsError,
  readCourseGroups:async()=>groups(),canonicalStudentId:require('../functions/courseGroups').canonicalStudentId,readScheduleVersion:async()=>docs.get('runtime/version').version,mirrorRows:async()=>structuredClone(plans),
  scheduleBundle:async()=>({resourceEvents:blockers,rooms:[{id:'room',name:'鋼琴教室',active:true}],maps:{teachers:{teacher:{active:true,subjectIds:['piano']}},subjects:{piano:{name:'鋼琴'}},students:Object.fromEntries([...docs.entries()].filter(([p])=>p.startsWith('coursePortalStudentProfiles/')).map(([p,v])=>[p.split('/').at(-1),v]))}}),
  rentalPolicySettings:async()=>({}),businessWindow:()=>({closed:false,startMinutes:600,endMinutes:1260}),roomPolicyForSlot:()=>({}),sourceId:r=>r.id,sourceActive:r=>r.active!==false,firstArray:(r,keys)=>r[keys[0]]||[],requestedSubjectResourceIds:()=>[],roomSupportsSubject:()=>true,roomAllowsInterval:()=>true,eventBlocksResource:r=>r.status!=='leave',overlaps:(a,b,c,d)=>minutes(a)<minutes(d)&&minutes(c)<minutes(b),sharedResourceConflict:()=>false,isRoomRentalEvent:r=>r.type==='rental',
  hash:v=>crypto.createHash('sha256').update(v).digest('hex'),cents:v=>{assert(Number.isFinite(v)&&v>=0);},nowText:()=>'',FieldValue:{serverTimestamp:()=>1},scheduleVersionRef:()=>ref('runtime/version'),assertScheduleWritable:s=>{if(s.data().writesBlocked)throw Error('blocked');},normalizeScheduleStatus:v=>v,attendanceLineage:e=>e.fixedCourseId||e.id};
 c.withPortalReads=fn=>fn;c.roomKind=()=>'';c.taipeiDateTimeMillis=()=>Date.now()+86400000;
 c.introOfferPlans=require('../functions/enrollmentIntroOffer').introOfferPlans;vm.createContext(c);const hoursStart=source.indexOf('function roomWithinOpeningHours(');vm.runInContext(source.slice(hoursStart,source.indexOf('\n}',hoursStart)+2),c);for(const name of ['function enrollmentSlotConflict(','function enrollmentParallelSummary(','async function enrollmentAvailableSlots(','function mergePortalTuitionRows(','async function adminSaveSchedule(']){const start=source.indexOf(name);vm.runInContext(source.slice(start,source.indexOf('\n}',start)+2),c);}
 const scheduler={availability:(d,ids)=>c.enrollmentAvailableSlots(d,ids),context:async()=>({...structuredClone(catalog),groups:structuredClone(groups())}),commit:(data,integration)=>c.adminSaveSchedule(data,integration)};
 const service=createEnrollmentService({db,catalog:async()=>({courses:[]}),scheduler,now:()=>Date.parse('2026-11-16T01:00:00Z'),stamp:()=>1});
 const call=data=>service.adminApi({auth:{uid:'manager',token:{role:'admin'}},data:{id:'enr-test',...data}});
 const review=r=>{const d=r.draft,n=minutes(d.time)+d.duration;const endTime=String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');const preview={...d,parallel:r.parallel,studentNames:[row.form.name,row.form.secondName].filter(Boolean),subjectName:catalog.subjects.find(x=>x.id===d.subjectId)?.name,teacherName:catalog.teachers.find(x=>x.id===d.teacherId)?.name,roomName:catalog.rooms.find(x=>x.id===d.roomId)?.name,endTime,plan:r.expectedPlan};r.expectedMessage=confirmationMessage(preview,row.form);r.expectedTeacherMessage=confirmationMessage(preview,row.form,'teacher','enr-test');return r;};
 const request=()=>review({action:'confirmSchedule',version:docs.get('onlineEnrollmentSubmissions/enr-test').version,confirmedWithStudent:true,expectedPlan:structuredClone(plans[0]),draft:{subjectId:'piano',teacherId:'teacher',roomId:'room',planId:'plan',date:'2026-11-28',time:'14:00',duration:60,frequency:'weekly',studentIds:pair?['new','new']:['new'],note:'已與學生確認'}});
 const count=name=>[...docs.keys()].filter(p=>p.startsWith(name+'/')).length;
 return {docs,c,plans,db,catalog,scheduler,service,call,request,count,review,row:()=>docs.get('onlineEnrollmentSubmissions/enr-test')};
}
test('schedule options and confirmation remain manager-only',async()=>{const h=harness();await assert.rejects(h.service.adminApi({data:{action:'scheduleOptions',id:'enr-test'}}),/管理者/);await assert.rejects(h.service.adminApi({auth:{uid:'student',token:{role:'student'}},data:{...h.request(),id:'enr-test'}}),/管理者/);assert.equal(h.docs.size,2);});
test('draft changes persist separately from original request without scheduling or tuition',async()=>{const h=harness(),original=structuredClone(h.row().form);await h.call({action:'saveScheduleDraft',version:1,draft:h.request().draft});assert.deepEqual(h.row().form,original);assert.equal(h.row().scheduleDraft.date,'2026-11-28');assert.equal(h.row().version,2);assert.equal(h.docs.size,2);await assert.rejects(h.call({action:'saveScheduleDraft',version:1,draft:{}}),/資料已更新/);});
test('one confirmation atomically commits recurring class, unpaid tuition, student, verified LINE and admission status',async()=>{
 const h=harness(),original=structuredClone(h.row().form),r=await h.call(h.request());assert.equal(r.ok,true);assert.deepEqual(h.row().form,original);assert.equal(h.row().status,'scheduled');assert.equal(h.row().schedule.date,'2026-11-28');
 assert.equal(h.count('coursePortalStudentProfiles'),1);assert.equal(h.count('coursePortalStudentBindings'),1);assert.equal(h.count('coursePortalTuitionPeriods'),1);assert.equal(h.count('coursePortalFixedCourses'),1);assert.equal(h.count('notificationQueue'),1);
 const notice=h.docs.get('notificationQueue/'+h.row().confirmationNotification.queueId).body;
 assert.match(notice,/學費：NT\$ 2,800／4 堂/);assert.doesNotMatch(notice,/贈課|第[一二三123]期/);
 assert.equal(notice.split('2,800').length,2);
 const course=h.docs.get('coursePortalFixedCourses/'+r.schedule.courseId),period=h.docs.get('coursePortalTuitionPeriods/'+r.schedule.tuitionPeriodId);assert.equal(course.frequencyWeeks,1);assert.equal(course.startDate,'2026-11-28');assert.equal(course.status,'scheduled');assert.equal(period.expectedAmount,2800);assert.equal(period.paidAmount,0);assert.equal(period.planSnapshot.splitValue,.6);assert.equal(period.lessonCount,4);assert.equal(period.periodNo,1);
 assert.equal((await h.call(h.request())).duplicate,true);assert.equal(h.count('coursePortalFixedCourses'),1);
});
test('concurrent confirmations cannot duplicate courses or tuition',async()=>{const h=harness(),r=h.request();await Promise.all([h.call(r),h.call(r)]);assert.equal(h.count('coursePortalFixedCourses'),1);assert.equal(h.count('coursePortalTuitionPeriods'),1);assert.equal(h.count('coursePortalStudentBindings'),1);assert.equal(h.count('notificationQueue'),1);});
test('future weekly collision leaves registration, bindings, student and tuition untouched',async()=>{const h=harness({blockers:[{id:'busy',date:'2026-12-05',startTime:'14:00',endTime:'15:00',roomId:'room',status:'scheduled'}]});await assert.rejects(h.call(h.request()),/2026-12-05/);assert.equal(h.docs.size,2);assert.equal(h.row().status,'received');});
test('explicit student agreement, valid time, eligible teacher, and reviewed plan are mandatory',async()=>{
 for(const change of [r=>r.confirmedWithStudent=false,r=>r.draft.date='2026-02-30',r=>r.draft.time='14:15',r=>r.draft.date='2026-11-14',r=>r.draft.teacherId='not-teacher',r=>r.expectedPlan.amount=1,r=>r.draft.frequency='once',r=>r.draft.duration=30]){const h=harness(),r=h.request();change(r);await assert.rejects(h.call(r));assert.equal(h.docs.size,2);}
});
test('catalog price changing inside native scheduler aborts before any write',async()=>{const h=harness();h.c.mirrorRows=async()=>[{...h.plans[0],amount:3000}];await assert.rejects(h.call(h.request()),/收費方案剛剛/);assert.equal(h.docs.size,2);});
test('stale admission version prevents all native scheduler writes',async()=>{const h=harness(),r=h.request();h.row().version=2;await assert.rejects(h.call(r),/報名資料已更新/);assert.equal(h.docs.size,2);});
test('revoked LINE binding prevents the entire scheduling transaction',async()=>{const h=harness(),sid='online-enr-test-1',key=crypto.createHash('sha256').update('enrollment|'+sid+'|'+h.row().line.lineUserId).digest('hex');h.docs.set('coursePortalStudentBindings/'+key,{status:'revoked'});await assert.rejects(h.call(h.request()),/綁定曾停用/);assert.equal(h.count('coursePortalFixedCourses'),0);assert.equal(h.count('coursePortalTuitionPeriods'),0);assert.equal(h.count('coursePortalStudentProfiles'),0);});
test('new two-person class retains two students and LINE bindings but creates one shared fee period',async()=>{const h=harness({pair:true}),r=await h.call(h.request());assert.equal(h.count('coursePortalStudentProfiles'),2);assert.equal(h.count('coursePortalStudentBindings'),2);assert.equal(h.count('coursePortalStudentGroups'),1);assert.equal(h.count('coursePortalTuitionPeriods'),1);assert.equal(h.docs.get('coursePortalFixedCourses/'+r.schedule.courseId).studentIds.length,1);assert.equal(r.schedule.studentIds.length,2);const phones=['0912345678','0922222222'];assert.deepEqual(h.docs.get('coursePortalStudentGroups/'+r.schedule.scheduleStudentId).memberPhones,phones);assert.deepEqual(r.schedule.studentIds.map(id=>h.docs.get('coursePortalStudentProfiles/'+id).phone),phones);const bindings=[...h.docs].filter(([k])=>k.startsWith('coursePortalStudentBindings/')).map(([,v])=>v);assert.deepEqual(r.schedule.studentIds.map(id=>bindings.find(b=>b.studentId===id).phone),phones);});
test('existing student choice preserves contact data and continues fee period sequence',async()=>{
 const h=harness();h.docs.set('coursePortalStudentProfiles/existing',{id:'existing',name:'測試甲',phone:'0912345678',email:'unchanged@example.invalid',active:true});h.docs.set('coursePortalTuitionPeriods/prior',{id:'prior',studentId:'existing',periodNo:3,active:true});const r=h.request();r.draft.studentIds=['existing'];h.review(r);assert.doesNotMatch(r.expectedTeacherMessage,/親自到一樓|新生接待/);const result=await h.call(r);assert.equal(h.count('coursePortalStudentProfiles'),1);assert.equal(h.docs.get('coursePortalStudentProfiles/existing').email,'unchanged@example.invalid');assert.equal(h.docs.get('coursePortalTuitionPeriods/'+result.schedule.tuitionPeriodId).periodNo,4);
});
test('already admitted student is reused and cannot be swapped during confirmation',async()=>{
 const h=harness();h.docs.set('coursePortalStudentProfiles/owned',{id:'owned',name:'測試甲',phone:'0912345678',active:true,enrollmentId:'enr-test'});h.row().studentIds=['owned'];h.row().status='admitted';await assert.rejects(h.call(h.request()),/已建檔學生/);const r=h.request();r.draft.studentIds=['owned'];h.review(r);await h.call(r);assert.equal(h.count('coursePortalStudentProfiles'),1);
});
test('existing pair membership cannot be silently regrouped',async()=>{const h=harness();h.docs.set('coursePortalStudentProfiles/existing',{id:'existing',name:'測試甲',phone:'0912345678',active:true});h.docs.set('coursePortalStudentGroups/group',{id:'group',memberIds:['existing','another'],active:true});const r=h.request();r.draft.studentIds=['existing'];await assert.rejects(h.call(r),/分組/);assert.equal(h.count('coursePortalFixedCourses'),0);});
test('native scheduler rechecks missing teaching subjects before applying admission hook',async()=>{const h=harness(),base=h.c.scheduleBundle;h.c.scheduleBundle=async()=>{const b=await base();b.maps.teachers.teacher.subjectIds=[];return b;};await assert.rejects(h.call(h.request()),/授課科目剛剛/);assert.equal(h.docs.size,2);});


test('confirmed schedule queues exactly the reviewed message to the verified applicant, never internal payroll notes',async()=>{
 const h=harness(),r=h.request();r.draft.studentMessageNote='請提早 10 分鐘到教室';r.draft.note='內部專用：分成 6/4';h.review(r);
 await h.call({...r,targetLineUserId:'forged'});
 const saved=h.row().confirmationNotification,q=h.docs.get('notificationQueue/'+saved.queueId);
 assert.equal(q.body,r.expectedMessage);assert.equal(saved.body,q.body);assert.equal(q.targetLineUserId,h.row().line.lineUserId);assert.equal(q.eventCode,'online_enrollment_confirmed');assert.equal(q.emailFallbackEnabled,false);
 assert.match(q.body,/2026\/11\/28（星期六） 14:00–15:00/);assert.match(q.body,/原則上每週六 14:00–15:00 上課/);assert.doesNotMatch(q.body,/固定上課/);assert.match(q.body,/互加 LINE/);assert.match(q.body,/【溫馨提醒】/);assert.match(q.body,/以老師確認後的時段為準/);assert.match(q.body,/首次上課前如需改期/);assert.match(q.body,/2,800／4 堂/);assert.match(q.body,/請提早 10 分鐘/);assert(!/6\/4|分成|內部專用/.test(q.body));
 q.status='發送失敗';q.lastError='LINE unavailable';const result=await h.call({action:'detail'});assert.equal(result.record.confirmationNotification.status,'發送失敗');assert.equal(result.record.confirmationNotification.error,'LINE unavailable');assert.equal(h.count('coursePortalFixedCourses'),1);
 await h.call(r);assert.equal(h.count('notificationQueue'),1);assert.equal(q.status,'發送失敗');
});

test('changed notification preview or missing message approval cannot partially create class, tuition or notification',async()=>{
 for(const update of [r=>delete r.expectedMessage,r=>r.expectedMessage+='changed',r=>r.draft.time='15:00',r=>r.draft.studentMessageNote='not reviewed']){
  const h=harness(),r=h.request();update(r);await assert.rejects(h.call(r),/訊息預覽/);assert.equal(h.docs.size,2);
 }
});

test('public message note can be saved without contacting anyone and is limited in length',async()=>{
 const h=harness(),draft={...h.request().draft,studentMessageNote:'帶筆記本'};await h.call({action:'saveScheduleDraft',version:1,draft});assert.equal(h.row().scheduleDraft.studentMessageNote,'帶筆記本');assert.equal(h.count('notificationQueue'),0);
 await assert.rejects(h.call({action:'saveScheduleDraft',version:2,draft:{...draft,studentMessageNote:'a'.repeat(501)}}),/格式/);
});


test('the existing LINE delivery service sends the exact preview without an extra header',async()=>{
 const h=harness(),r=h.request();await h.call(r);const q=h.docs.get('notificationQueue/'+h.row().confirmationNotification.queueId);let pushed;
 const delivery=fs.readFileSync(require('path').join(__dirname,'../functions/index.js'),'utf8');
 const context={clean:v=>String(v||'').trim(),queueTargetLineUserId:r=>r.targetLineUserId,isValidLinePushTargetId:()=>true,getLineAccessToken:async()=> 'fixture-token',queueTitle:r=>r.title,queueBody:r=>r.body,lineImageUrlFromQueue:()=>'',...require('../functions/trialNotificationNotice'),fetch:async(url,options)=>{assert.equal(url,'https://api.line.me/v2/bot/message/push');pushed=JSON.parse(options.body);return {ok:true,status:200,text:async()=>'{}'};}};
 vm.createContext(context);const start=delivery.indexOf('async function sendLinePush(');vm.runInContext(delivery.slice(start,delivery.indexOf('\n}',start)+2),context);await context.sendLinePush(q);
 assert.equal(pushed.to,h.row().line.lineUserId);assert.equal(pushed.messages.length,1);assert.equal(pushed.messages[0].text,r.expectedMessage);
});

test('approved intro offer creates three reviewed periods exactly once and preserves the original preference',async()=>{
 const h=harness(),r=h.request(),periods=h.c.introOfferPlans('piano',h.plans),offer={...periods[0],subjectId:'piano',periods};
 h.catalog.feePlans=[...h.plans,offer];h.row().form.preferFreeTrial=false;
 r.draft.planId=offer.id;r.expectedPlan=offer;h.review(r);
 const changed=structuredClone(r);changed.expectedPlan.periods[2].splitValue=0.9;
 await assert.rejects(h.call(changed),/三期贈課方案/);assert.equal(h.docs.size,2);
 h.docs.set('coursePortalTeacherBindings/valid',{teacherId:'teacher',status:'active',lineUserId:'U'+'d'.repeat(32)});
 const saved=await h.call(r);assert.equal(h.row().form.preferFreeTrial,false);
 const teacher=h.docs.get('notificationQueue/'+h.row().teacherNotification.queueId);
 assert.match(teacher.body,/首堂為免費試上（0 元）/);
 assert.match(teacher.body,/後續如需調課，請直接與學生或家長協調，並同步更新課表/);
 assert.doesNotMatch(teacher.body,/教室將另行聯絡|教室將另約時間/);
 assert.equal(teacher.targetLineUserId,'U'+'d'.repeat(32));
 assert.deepEqual(saved.schedule.plan.periods.map(p=>[p.amount,p.lessonCount,p.splitValue]),[[0,1,0],[2800,4,0.7],[2800,4,0.6]]);
 assert.equal(saved.schedule.tuitionPeriodIds.length,3);assert.equal(h.row().confirmationNotification.body,r.expectedMessage);
 const applicant=h.docs.get('notificationQueue/'+h.row().confirmationNotification.queueId);
 assert.equal(applicant.body,r.expectedMessage);
 assert.match(applicant.body,/【學費】\n第一期（首堂贈課）0 元／1 堂\n第二期起，每期 2,800 元／4 堂\n/);
 assert.doesNotMatch(applicant.body,/第[三3]期|七三|六四|70%|60%/);
 assert.equal(applicant.body.split('2,800').length,2);
 assert.match(applicant.body,/請直接聯繫授課老師/);
 assert.doesNotMatch(applicant.body,/教室將另行聯絡|教室將另約時間/);
 await h.call(r);assert.equal(h.count('coursePortalTuitionPeriods'),3);assert.equal(h.count('notificationQueue'),2);
});

test('student fee wording respects the selected plan and preserves ordinary fees',()=>{
 const gift={amount:0,lessonCount:1},paid={amount:3200,lessonCount:4};
 const message=plan=>confirmationMessage({plan},{name:'測試學生'});
 assert.match(message({periods:[gift,paid,paid]}),/第二期起，每期 3,200 元／4 堂/);
 assert.doesNotMatch(message({periods:[gift]}),/第二期|第三期/);
 assert.match(message(paid),/學費：NT\$ 3,200／4 堂/);
 assert.doesNotMatch(message(paid),/贈課|第二期|第三期/);
 assert.match(message(paid),/請直接聯繫授課老師/);
 assert.equal(message(paid).split('3,200').length,2);
});

test('room counts use resolved teaching slots only and return no student records',async()=>{
 const event={teacherId:'A',roomId:'R',subjectId:'S',date:'2026-11-29',startTime:'12:00',status:'attended',studentIds:['private']};
 const resourceEvents=[event,event,{...event,startTime:'13:00',status:'scheduled'},...['leave','absent','cancelled','pending_conflict'].map((status,i)=>({...event,startTime:'0'+i+':00',status})),{...event,startTime:'17:00',type:'rental'}];
 const c={currentTaipeiDay:()=> '2026-12-07',addDays:(d,n)=>new Date(Date.parse(d)+n*864e5).toISOString().slice(0,10),scheduleBundle:async(from,to,t,options)=>{assert.deepEqual([from,to,options.occupancyOnly],['2026-11-09','2026-12-06',true]);return {resourceEvents};},isRoomRentalEvent:e=>e.type==='rental',normalizeScheduleStatus:s=>s};
 vm.createContext(c);const start=source.indexOf('async function enrollmentTeacherRoomUsage(');vm.runInContext(source.slice(start,source.indexOf('\n}',start)+2),c);
 assert.deepEqual(JSON.parse(JSON.stringify(await c.enrollmentTeacherRoomUsage())),[{teacherId:'A',roomId:'R',subjectId:'S',count:2}]);
});

test('after a trial inquiry the agreed paid or free arrangement is explicitly confirmed; both LINE notices are atomic and private',async()=>{
 const h=harness(),line='U'+'b'.repeat(32);h.row().form.preferFreeTrial=true;
 h.docs.set('coursePortalTeacherBindings/verified',{teacherId:'teacher',status:'active',lineUserId:line});
 const r=h.request();await assert.rejects(h.call(r),/勾選免費試上/);assert.equal(h.count('notificationQueue'),0);
 r.trialArrangementAgreed=true;await assert.rejects(h.call({...r,expectedTeacherMessage:'other'}),/核對老師/);
 await h.call(r);await h.call(r);
 const q=h.docs.get('notificationQueue/'+h.row().teacherNotification.queueId);
 assert.equal(q.targetLineUserId,line);assert.equal(q.body,r.expectedTeacherMessage);assert.equal(h.count('notificationQueue'),2);
 assert.doesNotMatch(q.body,/免費試上|NT\$|0912345678/);assert(h.row().schedule.trialArrangementConfirmedAt);
});
test('an unbound teacher can be notified once after binding without scheduling or contacting the student again',async()=>{
 const h=harness();await h.call(h.request());assert.equal(h.row().teacherNotification.status,'待補送');
 await assert.rejects(h.call({action:'retryTeacherNotice'}),/尚未綁定/);
 h.docs.set('coursePortalTeacherBindings/new',{teacherId:'teacher',status:'active',lineUserId:'U'+'c'.repeat(32)});
 await h.call({action:'retryTeacherNotice'});await h.call({action:'retryTeacherNotice'});
 assert.equal(h.count('notificationQueue'),2);assert.equal(h.count('coursePortalTuitionPeriods'),1);
});

test('available starts enforce half hours, room and teacher occupancy, and weekly recurrence; a first-lesson offer checks its first occurrence',async()=>{
 const from='2099-06-02';
 const addDays=(d,n)=>new Date(Date.parse(d)+n*864e5).toISOString().slice(0,10);
 const busy=(date,time,end,teacherId,roomId)=>({date,startTime:time,endTime:end,teacherId,roomId,studentIds:[]});
 const bundle={maps:{teachers:{t:{id:'t',subjectIds:['g']}},subjects:{g:{id:'g'}}},rooms:[{id:'A'},{id:'B'},{id:'X'}],
  resourceEvents:[busy(from,'13:00','13:30','other','A'),busy(from,'14:00','14:30','t','X'),busy(addDays(from,7),'12:30','13:00','t','X')]};
 const closure={id:addDays(from,2),data:()=>({reason:'停課'})},snap={docs:[closure]};
 const c={addDays,withPortalReads:fn=>fn,scheduleBundle:async()=>bundle,rentalPolicySettings:async()=>({}),
  db:{collection:()=>({get:async()=>({docs:[]}),where:()=>({get:async()=>snap})})},readCourseGroups:async()=>[],
  firstArray:(t,[k])=>t[k],sourceActive:()=>true,sourceId:o=>o.id,roomKind:()=>'',roomSupportsSubject:r=>r.id!=='X',clean:v=>v||'',
  canonicalStudentId:v=>v,requestedSubjectResourceIds:()=>[],eventBlocksResource:()=>true,sharedResourceConflict:()=>false,
  timeMinutes:s=>Number(s.slice(0,2))*60+Number(s.slice(3)),businessWindow:()=>({startMinutes:750,endMinutes:930}),
  roomPolicyForSlot:()=>({}),roomAllowsInterval:()=>true,taipeiDateTimeMillis:(d,s)=>Date.parse(d+'T'+s+':00+08:00')};
 vm.createContext(c);
 for(const name of ['function enrollmentSlotConflict(','function enrollmentParallelSummary(','function roomWithinOpeningHours(','async function enrollmentAvailableSlots(']){
  const i=source.indexOf(name);vm.runInContext(source.slice(i,source.indexOf('\n}',i)+2),c);
 }
 const d={date:from,duration:60,teacherId:'t',subjectId:'g',frequency:'weekly',planId:'p'};
 const result=plan=>c.enrollmentAvailableSlots({...d,planId:plan},[]);
 const regular=await result('paid'),first=await result('intro-gift-g');
 assert.equal(regular.days.length,7);
 assert.deepEqual(Array.from(regular.days[0].slots,s=>s.time),['13:00','14:30']);
 assert.deepEqual(Array.from(regular.days[0].slots[0].roomIds),['B']);
 assert.deepEqual(Array.from(first.days[0].slots,s=>s.time),['12:30','13:00','14:30']);
 assert.equal(first.days[0].slots[0].endTime,'13:30');
 assert.equal(first.days[2].slots.length,0);assert.match(first.days[2].reason,/停課/);
});

const busyLesson=(opts={})=>({id:'prior',teacherId:'teacher',roomId:'room',studentIds:['earlier'],subjectId:'piano',
 date:'2026-12-30',startTime:'17:00',endTime:'18:00',status:'scheduled',type:'fixed',...opts});
async function previewOverlap(h){
 const r=h.request();Object.assign(r.draft,{date:'2026-12-30',time:'17:00'});
 const {days}=await h.call({action:'scheduleAvailability',draft:r.draft});
 const slot=days[0].slots.find(s=>s.time==='17:00'),parallel=slot?.parallelByRoom?.room;
 r.parallel=parallel;r.parallelApproval=parallel?.key;
 return {slot,r:h.review(r)};
}
test('approved overlap keeps two independent scheduled lessons and warns only the teacher',async()=>{
 const prior=busyLesson(),h=harness({blockers:[prior,busyLesson({date:'2027-01-06'})]});
 const {slot,r}=await previewOverlap(h);
 assert.equal(r.parallel.firstDate,'2026-12-30');assert.equal(r.parallel.count,2);
 assert(!JSON.stringify(slot).includes('earlier'));assert.match(r.expectedTeacherMessage,/此時段已有其他課程/);
 assert.doesNotMatch(r.expectedMessage,/重疊|已有其他課程|並排|earlier/);
 await assert.rejects(h.call({...r,parallelApproval:''}),/重新確認/);assert.equal(h.docs.size,2);
 const result=await h.call(r),course=h.docs.get('coursePortalFixedCourses/'+result.schedule.courseId);
 assert.equal(course.status,'scheduled');assert.equal(course.roomId,prior.roomId);
 assert.notEqual(course.studentIds[0],prior.studentIds[0]);assert.deepEqual(prior,busyLesson());
 assert.equal(h.count('coursePortalStudentGroups'),0);assert.equal(h.count('coursePortalTuitionPeriods'),1);
 assert.equal(result.schedule.parallel.key,r.parallelApproval);
 assert.equal((await h.call(r)).duplicate,true);
});
test('a later, partially overlapping permanent change stays scheduled and a stale approval cannot replace a peer',async()=>{
 const later=busyLesson({date:'2027-01-06',startTime:'17:30',endTime:'18:30',portalAction:'permanent_move',portalChangeId:'move-a'});
 const h=harness({blockers:[later]}),{r}=await previewOverlap(h);
 assert.equal(r.parallel.firstDate,'2027-01-06');assert.match(r.expectedTeacherMessage,/2027\/01\/06/);
 later.studentIds=['replaced'];await assert.rejects(h.call(r),/重新確認/);assert.equal(h.docs.size,2);
 const res=await h.call((await previewOverlap(h)).r);
 assert.deepEqual(h.docs.get('coursePortalFixedCourses/'+res.schedule.courseId).parallelPermanentIds,['move-a']);
});
test('a rental, other room or teacher, identical student, a third class, or a pair never qualifies',async()=>{
 for(const [blockers,pair] of [[[busyLesson({type:'rental'})]],[[busyLesson({teacherId:'someone'})]],
  [[busyLesson({roomId:'elsewhere'})]],[[busyLesson(),busyLesson({id:'another',studentIds:['third']})]],
  [[busyLesson()],true],[[busyLesson({status:'attended'})]],[[busyLesson({studentIds:['a','b']})]]]){
  const h=harness({blockers,pair}),{slot,r}=await previewOverlap(h);
  assert(!slot);await assert.rejects(h.call({...r,parallelApproval:'fake'}),/已被占用/);assert.equal(h.docs.size,2);
 }
 const h=harness({blockers:[busyLesson({studentIds:['online-enr-test-1']})]});
 await assert.rejects(h.call((await previewOverlap(h)).r),/已被占用/);assert.equal(h.docs.size,2);
});
test('normal free slot, adjacent lessons and leave need no parallel confirmation',async()=>{
 const h=harness({blockers:[busyLesson({status:'leave'}),busyLesson({startTime:'16:00',endTime:'17:00'})]});
 const {slot,r}=await previewOverlap(h);assert(slot);assert(!r.parallel);
 assert.doesNotMatch(r.expectedTeacherMessage,/已有其他課程/);assert.equal((await h.call(r)).ok,true);
});

test('new-student reception is teacher-only, at the first start time and scoped to this enrollment',async()=>{
 const h=harness(),r=h.request();
 r.draft.time='14:30';r.draft.frequency='biweekly';h.review(r);
 assert.match(r.expectedTeacherMessage,/隔週星期六 14:30–15:30/);
 assert.match(r.expectedTeacherMessage,/無論前一個時段是否有課.*（14:30）親自到一樓迎接新同學/);
 assert.doesNotMatch(r.expectedMessage,/一樓|接待小提醒/);
 assert.doesNotMatch(r.expectedTeacherMessage,/免費試上|課表提醒|老師老師/);
 await h.call(r);
 assert.equal(h.row().teacherNotification.body,r.expectedTeacherMessage);
 const make=ids=>confirmationMessage({...h.row().schedule,studentIds:ids},{},'teacher','enr-test');
 assert.match(make(['online-enr-test-1']),/到一樓/);
 assert.doesNotMatch(make(['online-earlier-1']),/到一樓/);
 const pair=harness({pair:true}).request();
 assert.match(pair.expectedTeacherMessage,/兩位新同學/);
 assert.equal(pair.expectedTeacherMessage.split('到一樓').length,2);
 assert.equal(fs.readFileSync(require.resolve('../enrollment-confirmation-message.js'),'utf8').replaceAll('\r',''),fs.readFileSync(require.resolve('../functions/enrollmentConfirmationMessage.js'),'utf8').replaceAll('\r',''));
});
