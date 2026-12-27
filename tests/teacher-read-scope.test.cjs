'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm');
const backend=fs.readFileSync('functions/coursePortal.js','utf8');
function extract(source,name){const start=source.indexOf('async function '+name+'(');const end=source.slice(start+1).search(/\n {0,2}(?:async )?function /);return source.slice(start,end<0?undefined:start+1+end);}
const helpers={clean:v=>String(v||'').trim(),sourceId:r=>r.id||r.__id,jsonValue:v=>v,memoPortalRead:(_,fn)=>fn(),readCourseGroups:async()=>[],projectCourseGroups:(_,rows)=>rows};
test('teacher identity reads are scoped and retain profile overrides without a collection scan',async()=>{
 const reads=[];const rows={'students/s1':{sourceActive:true,source:{id:'s1',name:'Old'}},'profiles/s1':{name:'New',phone:'0912345678'},'profiles/s2':{managerCreated:true,name:'Created',phone:''}};
 const doc=path=>({id:path.split('/').at(-1),exists:!!rows[path],data:()=>rows[path]});
 const db={collection:name=>({doc:id=>({get:async()=>{reads.push(name+'/'+id);return doc(name+'/'+id)}}),where:(field,op,ids)=>({get:async()=>{reads.push([name,field,op,Array.from(ids)]);return {docs:[]}}}),get:()=>{throw Error('full collection read')}})};
 const c={...helpers,db,MIRROR:{students:'students'},normalizePhone:v=>v||'',TEACHER_SUBJECT_ASSIGNMENTS_COLLECTION:'assignments'};
 // Match production profile collection name in the fixture.
 c.db.collection=(original=>name=>original(name==='coursePortalStudentProfiles'?'profiles':name))(c.db.collection);
 vm.createContext(c);vm.runInContext(extract(backend,'mergeStudentProfileOverrides')+'\n'+extract(backend,'mirrorProfilesByIds'),c);
 const result=await c.mirrorProfilesByIds('students',['s1','s2','s1']);
 assert.deepEqual(Array.from(result,r=>[r.id,r.name]),[['s1','New'],['s2','Created']]);
 assert(!JSON.stringify(reads).includes('unrelated'));
 assert.equal(reads.filter(x=>x==='students/s1').length,1);
});
test('teacher homepage opts into scoped profiles and returns only own lessons',async()=>{
 let options;
 const chain={where(){return this},get:async()=>({docs:[]})};
 const bundle={maps:{teachers:{t:{name:'Teacher'}},students:{s:{name:'Student'}}},events:[{id:'own',teacherId:'t',studentIds:['s']},{id:'other',teacherId:'other',studentIds:['private']}],fixedCourses:[],temporaryCourses:[],suspensions:[],rooms:[],subjects:[],irregularModes:[]};
 const c={...helpers,requireSession:async()=>({teacherId:'t'}),dateKey:v=>v,addDays:(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10),currentTaipeiDay:()=> '2026-09-10',db:{collection:()=>chain},ATTENDANCE_CANCELLATIONS:'cancel',TEACHER_PAYROLL_MIN_MONTH:'2026-07',scheduleBundle:async(a,b,id,opt)=>{options=opt;return bundle},eventTeacherId:r=>r.teacherId,eventStudentIds:r=>r.studentIds||[],eventSubjectId:r=>r.subjectId,sourcePhone:r=>r.phone,normalizePhone:v=>v||'',sourceActive:()=>true,firstArray:(r,keys)=>r[keys[0]]||[]};
 vm.createContext(c);vm.runInContext(
   backend.slice(backend.indexOf('function withPrivateSponsorship('),backend.indexOf('function publicEvent('))+
   backend.slice(backend.indexOf('function teacherVisiblePayroll('),backend.indexOf('async function teacherOwnsStudent('))+
   backend.slice(backend.indexOf('function teacherFollowupSnapshot('),backend.indexOf('async function teacherPortalData('))+extract(backend,'teacherPortalData'),c);
 // Plan labels have their own tests; this fixture checks authorized schedule scope.
 c.require=require('node:module').createRequire(require.resolve('../functions/coursePortal.js'));
 c.mobilePreviewContext={current:()=>null};
 c.withTeacherLessonPlanLabels=async()=>{throw Error('Teacher entry must not project historical tuition periods');};
 const result=await c.teacherPortalData({weekStart:'2026-09-07',scheduleDays:1});
 bundle.events[0]=c.withPrivateSponsorship(bundle.events[0],{schoolSponsored:true,schoolSponsoredPay:420});
 const sponsored=await c.teacherPortalData({weekStart:'2026-09-07',scheduleDays:1});
 assert.deepEqual(JSON.parse(JSON.stringify(sponsored.events)),JSON.parse(JSON.stringify(result.events)));
 assert.doesNotMatch(JSON.stringify(sponsored),/schoolSponsor|教室招待/);
 assert.equal(result.inactivityEnabled,undefined,'dormant tracking must not request a popup');
 assert.equal(result.passReviewEnabled,false);
 assert.equal(result.passReviewReadOnly,true);
 c.HttpsError=class extends Error{constructor(code,message){super(message);this.code=code}};
 c.currentTaipeiDay=()=> '2026-12-19';
 const loadModule=c.require,review=loadModule('./passReview');
 // Simulate a later manual launch separately from the actual release policy below.
 c.require=name=>name==='./passReview'?{...review,campaign:{...review.campaign,teacherPaused:false}}:loadModule(name);
 const fixture=require('./pass-review-fixture.cjs').makeFixture(review);
 c.passReviewService=()=>assert.fail('weekly schedule must not fetch pass review data');
 for(const preview of [null,{role:'teacher'}]){
   c.mobilePreviewContext.current=()=>preview;
   const week=await c.teacherPortalData({weekStart:'2026-12-19',scheduleDays:1});
   assert.equal(week.passReviewEnabled,true);
   assert.equal(week.passReviewReadOnly,Boolean(preview));
 }
 c.passReviewService=()=>fixture.api;
 c.requireSession=async()=>({role:'teacher',teacherId:'t1'});
 const db=c.db;
 c.db=fixture.db;c.hash=fixture.deps.hash;
 const listArgs={passReview:true,action:'list',readOnly:false,reminders:true};
 const previewList=await c.teacherPortalData(listArgs);
 assert.equal(previewList.readOnly,true);
 assert.equal(previewList.reminders,false);
 assert.ok(previewList.rows.length&&previewList.rows.every(row=>!row.canInvite));
 const finish={passReview:true,action:'finish',studentId:'s2',datesChecked:true,feesChecked:true,version:0,readOnly:false};
 await assert.rejects(c.teacherPortalData(finish),/唯讀/);
 c.mobilePreviewContext.current=()=>null;
 const manual=await c.teacherPortalData(listArgs);
 assert.equal(manual.enabled,true);assert.equal(manual.reminders,false);assert.equal(manual.rows.length,5);
 assert.equal(await c.passInviteAllowed('t1','s2'),false);
 assert.equal((await c.teacherPortalData(finish)).reminders,false);
 assert.equal(await c.passInviteAllowed('t1','s2'),true);
 assert.equal(await c.passInviteAllowed('other','s2'),false);
 vm.runInContext(extract(backend,'courseLessonHistory'),c);
 c.loadPassHistory=async (data,s)=>s.role;
 assert.equal(await c.courseLessonHistory({studentId:'s2',studentPass:true}),'teacher');
 c.db=db;c.requireSession=async()=>({role:'teacher',teacherId:'t'});
 // Only the server-authenticated pilot sees the new version marker.
 c.require=loadModule;
 const pilot=review.campaign.pilotTeacherId;
 bundle.maps.teachers[pilot]={name:'Pilot'};
 c.requireSession=async()=>({role:'teacher',teacherId:pilot});
 const live=await c.teacherPortalData({teacherId:'t',weekStart:'2026-12-19',scheduleDays:1});
 assert.equal(live.passReviewEnabled,true);assert.equal(live.passReviewReadOnly,false);
 assert.equal(live.teacherPassToolsVersion,1);
 assert.equal(await c.courseLessonHistory({studentId:'s',studentPass:true}),'teacher');
 c.requireSession=async()=>({role:'teacher',teacherId:'t'});
 const denied=await c.teacherPortalData({teacherId:pilot,weekStart:'2026-12-19',scheduleDays:1});
 assert.equal(denied.teacherPassToolsVersion,undefined);
 assert.equal(denied.passReviewEnabled,false);
 await assert.rejects(c.teacherPortalData({teacherId:pilot,studentBindings:true,action:'invite'}),/尚未開放/);
 await assert.rejects(c.teacherPortalData({teacherId:pilot,passReview:true,action:'detail'}),/尚未開放/);
 await assert.rejects(c.courseLessonHistory({teacherId:pilot,studentId:'s'}),/尚未開放/);
 c.passReviewService=()=>assert.fail('paused requests must not load the review service');
 for (const preview of [null,{role:'teacher'}]) {
   c.mobilePreviewContext.current=()=>preview;
   const week=await c.teacherPortalData({weekStart:'2026-12-19',scheduleDays:1});
   assert.equal(week.passReviewEnabled,false);
   assert.equal(week.passReviewReadOnly,true);
   const list=await c.teacherPortalData({passReview:true,action:'list'});
   assert.equal(list.enabled,false);assert.equal(list.reminders,false);assert.equal(list.rows.length,0);
   assert.equal((await c.teacherPortalData({studentBindings:true})).counts.length,0);
   for(const action of ['detail','finish','submit','forgot'])await assert.rejects(c.teacherPortalData({passReview:true,action,readOnly:false}),/尚未開放/);
   for(const action of ['detail','review','invite','replace'])await assert.rejects(c.teacherPortalData({studentBindings:true,action,confirmed:true}),/尚未開放/);
   assert.equal(await c.passInviteAllowed('t','s'),false);
 }
 c.mobilePreviewContext.current=()=>null;
 await assert.rejects(c.courseLessonHistory({studentId:'s',studentPass:true}),/尚未開放/);
 c.requireSession=async()=>({role:'student'});
 assert.equal(await c.courseLessonHistory({studentId:'s',studentPass:true}),'student');
 c.require=loadModule;
 c.requireSession=async()=>({role:'teacher',teacherId:'t'});
 assert.equal(result.week.end,'2026-09-07');
 const five=await c.teacherPortalData({weekStart:"2026-09-07",scheduleDays:5});
 assert.equal(five.week.end,"2026-09-11");
 const legacy=await c.teacherPortalData({weekStart:'2026-09-07'});
 assert.equal(legacy.week.end,'2026-09-13');
 assert.equal(options.teacherHome,true);assert.deepEqual(Array.from(result.events,r=>r.id),['own']);assert.deepEqual(Array.from(result.roster,r=>r.id),['s']);
});
test('candidate lookup uses nearby fourteen days and retains server conflict checks',()=>{
 const source=extract(backend,'teacherSlotOptions');
 assert(source.includes('addDays(targetDate, -7)'));assert(source.includes('addDays(candidateStart, 13)'));
 assert(source.includes('scheduleBundle(candidateStart, candidateEnd, session.teacherId, {teacherHome:true})'));
 assert(source.includes('eventBlocksResource(event)'));assert(source.includes('sharedResourceConflict(blockers'));
 assert(source.includes('data.weekly === true ? 8 : 1'));
});
test('cached teacher data appears immediately then refreshes, with a visible stale-data notice',async()=>{
 const source=fs.readFileSync('teacher-course-portal-v8.js','utf8');let resolve;const messages=[],renders=[];
 const c={viewCache:{revision:()=>0},prefetchNeighborWeeks:()=>{},teacherOperations:{version:()=>0,hasPending:()=>false},dataRequestVersion:0,activeTab:'schedule',token:'session',weekStart:'2026-09-07',payrollMonth:'2026-09',data:{},readCache:()=>({events:[{id:'cached'}]}),mergeData:r=>{c.data=r},renderAll:()=>renders.push(c.data.events[0].id),showDataFreshness:t=>messages.push(t),invoke:()=>new Promise(r=>resolve=r),writeCache:()=>{},PortalAuth:null};
 c.isRecentlyVerifiedWeek=()=>false;c.requestTeacherWeek=()=>c.invoke();vm.createContext(c);vm.runInContext(extract(source,'fetchData'),c);await c.fetchData(false);assert.deepEqual(renders,['cached']);assert(messages.at(-1).includes('上次'));
 resolve({events:[{id:'fresh'}]});await new Promise(r=>setImmediate(r));assert.deepEqual(renders,['cached','fresh']);assert.equal(messages.at(-1),'');
});
