'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const model=require('../personal-workspace-model'),scope=require('../personnel-approval-scope'),pending=require('../management-pending-counts');
const user={employeeId:'e1',identityType:'parttime'};
test('approval badges match subject identity, deduplicate requests, omit leave-owned clocks and expose read failures',()=>{
 const sources={leave:[{requestId:'l1',employeeId:'e1',status:'待審核'}],clock:[{requestId:'c1',employeeId:'e1',managedByLeaveApproval:true}],temporary:[{requestId:'t1',employeeId:'e1'},{requestId:'t1',employeeId:'e1'}],profile:[{requestId:'p1',teacherId:'teacher',status:'待審核'},{requestId:'p2',status:'待審核'}],registration:[],contract:[]};
 const counts=pending.countsFor(sources,[user],scope);assert.equal(counts['parttime-clock'],0);assert.equal(counts['parttime-temporary'],1);assert.equal(counts.parttime,2);assert.equal(counts.external,1);assert.equal(counts['approval-unclassified'],1);assert.equal(counts.people,4);assert.equal(counts.approvals,4);
 const failed=pending.countsFor({...sources,leave:null},[user],scope);assert.equal(failed.people,null);assert.equal(failed['parttime-leave-review'],null);assert.equal(failed['parttime-temporary'],1);
});
test('roles add tabs without granting unrelated features',()=>{assert.deepEqual(model.tabs({attendance:true}).map(t=>t[0]),['attendance','salary','extras','more']);assert.deepEqual(model.tabs({attendance:true,teacher:true,renter:true}).map(t=>t[0]),['schedule','attendance','salary','extras','rental','more']);});
test('teacher attendance entry stays hidden unless the protected service confirms an employee role',async()=>{
 const {JSDOM}=require('jsdom');
 for(const employee of [null,{identityType:'parttime'}]){
  const dom=new JSDOM('<nav><button id="teacherEmployeeEntry" hidden style="display:none">出勤</button></nav><a id="teacherMobilePreview" hidden style="display:none"></a>',{url:'https://example.test/teacher-course-portal.html',runScripts:'outside-only'}),w=dom.window;let calls=[];
  w.firebase={apps:[{}],auth:()=>({currentUser:null})};w.CoursePortal={getSession:()=> 'verified-session',call:async(name,data)=>{calls.push([name,data.action]);return {employee};}};
  w.eval(fs.readFileSync('teacher-personal-entry.js','utf8'));await new Promise(r=>setTimeout(r,10));
  assert.equal(w.document.getElementById('teacherEmployeeEntry').hidden,!employee);assert.deepEqual(calls,[['personalWorkspace','portal-capabilities']]);assert.equal(w.document.getElementById('teacherMobilePreview').hidden,true);dom.window.close();
 }
});
test('manager can view a real employee snapshot and all edit buttons remain read-only',async()=>{
 const {JSDOM}=require('jsdom');const dom=new JSDOM(fs.readFileSync('dashboard.html','utf8'),{url:'https://example.test/dashboard.html?preview=employee',runScripts:'outside-only'}),w=dom.window;let writes=0;const calls=[];
 const current={uid:'manager-auth',getIdToken:async()=> 'test-token',getIdTokenResult:async()=>({claims:{employee:true,manager:true,employeeId:'manager'}})};
 w.APP_CONFIG={FIREBASE_CONFIG:{projectId:'test'}};w.firebase={apps:[{}],auth:()=>({currentUser:current})};w.getUser=()=>({id:'manager',role:'admin'});w.isManager=()=>true;w.ensureHrSession=async()=>{};w.saveUser=()=>{writes++;};
 const person={id:'e1',employeeId:'e1',name:'測試員工甲',identityType:'parttime',identityLabel:'工讀生',email:'test@example.test'};
 w.fetch=async(url,options)=>{const data=JSON.parse(options.body).data;calls.push(data.action);assert.equal(data.expectedEmployeeId,'manager');const result=data.action==='preview-roster'?{rows:[person]}:data.action==='preview'?{user:person,profile:{mobilePhone:'0912345678'},missingFields:['address'],capabilities:{attendance:true},profilePending:false,readOnly:true}:data.action==='preview-extras'?{rows:[{date:'2026-10-30',type:'reward',note:'課本',amount:500},{date:'2026-10-30',type:'deduction',note:'<b>代購</b>',amount:100}]}:data.action==='preview-month'?{hasData:data.month==='2026-10',rate:196,gross:784,deduction:84,net:700,insurance:{labor:84,health:0,retirement:0},lateDeduction:0,rows:[{date:'2026-10-30',hours:4,grossPay:784}]}:null;assert(result,'preview may only call protected reads');return {ok:true,json:async()=>({result})};};
 w.api=async(action,payload)=>{calls.push(action);assert.equal(payload.userId,'e1');if(action==='getTodaySchedule')return {ok:true,schedules:[{startTime:'10:00',endTime:'14:00'}]};if(action==='getClockHistoryRange')return {ok:true,rows:[{date:'2026-10-30',actionName:'上班打卡',time:'10:03'}]};if(action==='getMySalaryInfo')return {ok:true,info:{mainAmountText:'$196 / 小時'}};if(action==='getParttimeHistory')return {ok:true,rows:[{date:'2026-10-30',hours:4,grossPay:784}]};throw Error('write API forbidden');};
 w.eval(fs.readFileSync('employee-attendance-view.js','utf8'));w.eval(fs.readFileSync('personal-workspace-model.js','utf8'));w.eval(fs.readFileSync('personal-workspace.js','utf8'));await new Promise(r=>setTimeout(r,40));
 assert.equal(w.document.getElementById('personalName').textContent,'測試員工甲');assert.match(w.document.getElementById('previewLabel').textContent,/模擬/);assert.match(w.document.getElementById('recentAttendance').textContent,/10:03/);
 const third=w.document.querySelectorAll('[data-tab]')[2];assert.match(third.textContent,/增減/);third.click();await new Promise(r=>setTimeout(r,15));
 assert.match(w.document.getElementById('extrasSummary').textContent,/400/);assert.match(w.document.getElementById('extrasList').textContent,/<b>代購<\/b>/);assert.equal(w.document.querySelectorAll('#extrasList b').length,0);
 w.document.querySelector('[data-tab=salary]').click();await new Promise(r=>setTimeout(r,15));w.document.getElementById('salaryMonth').value='2026-10';w.document.getElementById('salaryMonth').dispatchEvent(new w.Event('change'));await new Promise(r=>setTimeout(r,15));assert.match(w.document.getElementById('salaryInfo').textContent,/196/);assert.match(w.document.getElementById('salaryHours').textContent,/784/);
 w.document.querySelector('[data-tab=more]').click();w.document.querySelector('[data-action=profile]').click();assert.equal(w.document.querySelector('[name=mobilePhone]').value,'0912345678');w.document.getElementById('personalProfileForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
 assert.equal(w.document.querySelector('#personalProfileForm button[type=submit]').disabled,true);w.document.getElementById('paymentMethod').value='cash';w.document.getElementById('paymentMethod').dispatchEvent(new w.Event('change'));assert.equal(w.document.getElementById('bankFields').hidden,true);assert.equal(writes,0);assert.equal(w.document.querySelectorAll('iframe').length,0);assert(!calls.includes('profile-submit'));assert(calls.includes('preview-month'));assert.equal(w.document.getElementById('previewRole'),null);assert.equal(model.sample,undefined);
 w.PersonalPreviewFrame={close(){},async open(options){assert.equal(options.page,'parttime.html');assert.equal(options.role,'employee');options.container.innerHTML='<iframe title=readonly-preview></iframe>';}};const delayed=[];w.api=()=>new Promise(resolve=>delayed.push(resolve));w.document.querySelector('[data-tab=attendance]').click();await new Promise(r=>setTimeout(r,5));w.document.querySelector('[data-action=hours]').click();delayed.forEach(resolve=>resolve({ok:true,rows:[],schedules:[]}));await new Promise(r=>setTimeout(r,10));assert(w.document.querySelector('iframe'),'late attendance reads must not replace the actual isolated page');
 // Exercise the real preview toolbar for every attendance entry.
 const protectedFetch=w.fetch;
 w.fetch=async(url,options)=>options?.body?protectedFetch(url,options):{ok:true,text:async()=>'<html><head></head><body><h1>出勤表單</h1></body></html>'};
 w.api=async()=>({ok:true,rows:[],schedules:[]});
 w.eval(fs.readFileSync('personal-preview-frame.js','utf8'));
 w.document.querySelector('[data-tab=attendance]').click();await new Promise(r=>setTimeout(r,5));
 assert.equal(w.document.getElementById('attendanceMonth'),null);
 for(const key of ['temporary','hours','leave','clock','history','schedule-own']){
  w.document.querySelector('[data-action="'+key+'"]').click();await new Promise(r=>setTimeout(r,15));
  assert(w.document.querySelector('iframe'),key+' should open its form');
  w.document.querySelector('.personal-frame-head button').click();await new Promise(r=>setTimeout(r,10));
  assert.equal(w.document.querySelectorAll('iframe').length,0,key+' return must leave the form');
  assert(w.document.getElementById('todaySchedule'),key+' return must restore attendance home');
  assert.equal(w.document.querySelector('[data-tab=attendance]').getAttribute('aria-current'),'page');
  assert.equal(w.document.getElementById('attendanceMonth'),null,'home shows current month without a month selector');
 }
 assert.equal(writes,0);
 dom.window.close();
});
