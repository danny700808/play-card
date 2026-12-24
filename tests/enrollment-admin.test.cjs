'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM,VirtualConsole}=require('jsdom');
test('admin schedules from the inbox with filtered choices, conflict recovery, explicit agreement and a final summary',async()=>{
 const errors=[],calls=[],vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e.message));
 const dom=new JSDOM(fs.readFileSync('enrollment-admin.html','utf8'),{url:'https://danny700808.github.io/play-card/enrollment-admin.html?enrollment=enr-fixture',runScripts:'outside-only',virtualConsole:vc});
 const w=dom.window,d=w.document,$=id=>d.getElementById(id);let authorized=0,schedule=null,attempts=0,notification=null;
 const plan={id:'plan',subjectId:'piano',name:'外聘 6/4',amount:2800,lessonCount:4,splitType:'ratio',splitValue:.6};
 const catalog={subjects:[{id:'piano',name:'鋼琴'},{id:'guitar',name:'木吉他'}],teachers:[{id:'teacher',name:'測試老師',subjectIds:['piano']},{id:'wrong-teacher',name:'另一位老師',subjectIds:['guitar']}],rooms:[{id:'room',name:'平台鋼琴教室',subjectIds:['piano']},{id:'wrong-room',name:'吉他教室',subjectIds:['guitar']}],feePlans:[plan]};
 const row=()=>({id:'enr-fixture',version:schedule?2:1,status:schedule?'scheduled':'received',createdAt:Date.now(),form:{name:'<img src=x onerror=alert(1)>',secondName:'',subjectId:'piano',courseName:'鋼琴',optionName:'單人班',phone:'0912345678',email:'test@example.invalid',price:'2800～3000',lessons:4,date:'2026-11-21',time:'13:00',note:'<script>bad</script>',preferFreeTrial:true,willingToDiscussPaidTrial:true},line:{lineUserId:'U'+'a'.repeat(32),lineDisplayName:'測試 LINE',lineFriendFlag:true},messages:[],managerNote:'',studentIds:schedule?['new-student']:[],...(schedule?{schedule,confirmationNotification:notification}:{})});
 w.YZManagerAuth={requireManager:async options=>{assert.equal(options.next,'enrollment-admin.html?enrollment=enr-fixture');authorized++;}};
 w.firebase={app:()=>({functions:region=>{assert.equal(region,'asia-east1');return {httpsCallable:name=>{assert.equal(name,'enrollmentAdmin');return async data=>{calls.push(data);let result;
  if(data.action==='list')result={records:[row()],nextCursor:''};
  else if(data.action==='detail')result={record:row(),matches:[]};
  else if(data.action==='scheduleOptions')result={catalog};
  else if(data.action==='scheduleAvailability')result={days:[{date:'2099-11-28',slots:['13:00','14:00','14:30','15:00'].map(time=>({time,endTime:(Number(time.slice(0,2))+1)+time.slice(2),roomIds:['room'],parallelByRoom:time==='15:00'?{room:{firstDate:'2099-11-28',count:1,key:'approved-slot'}}:undefined}))}]};
  else if(data.action==='confirmSchedule'){assert.deepEqual(Array.from(data.draft.studentIds),['new']);assert.equal(data.confirmedWithStudent,true);assert.equal(data.expectedPlan.amount,2800);assert.equal(data.expectedPlan.splitValue,.6);assert.equal(data.draft.frequency,'weekly');assert.equal(data.expectedMessage,$('confirmationPreview').textContent);assert(!/60%|40%|6\/4|內部用/.test(data.expectedMessage));if(++attempts===1)throw Error('2026-12-05 的老師已被占用。');schedule={subjectName:'鋼琴',teacherName:'測試老師',roomName:'平台鋼琴教室',date:data.draft.date,time:data.draft.time,endTime:'16:00',frequency:'weekly',plan};notification={body:data.expectedMessage,status:'待發送'};result={ok:true,schedule};}
  else throw Error('Unexpected operation '+data.action);
  return {data:result};
 };}};}})};
 w.confirm=()=>{throw Error('The reviewed primary action must not ask for another confirmation');};w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const settled=async()=>{for(let n=0;n<10;n++)await new Promise(r=>setImmediate(r));};
 w.eval(fs.readFileSync('enrollment-confirmation-message.js','utf8'));w.eval(fs.readFileSync('enrollment-scheduling-ui.js','utf8'));w.eval(fs.readFileSync('enrollment-admin.js','utf8'));await settled();assert.match($('notice').textContent,/1 份/);assert.equal($('records').querySelectorAll('img').length,0);
 assert.equal($('registrationUrl').value,'https://danny700808.github.io/play-card/enrollment.html');assert.equal($('openRegistration').href,$('registrationUrl').value);assert.equal($('createInvite'),null);assert(!calls.some(c=>['invites','createInvite'].includes(c.action)));
 assert($('detailDialog').open,'notification deep link opens the requested record');assert.match($('detailContent').textContent,/待你確認排課後/);assert.match($('detailContent').textContent,/管理者 LINE 通知/);assert.equal($('detailContent').querySelectorAll('script,img').length,0);assert.match($('detailContent').textContent,/2800～3000/);
 assert.match($('records').querySelector('.trial-tag').textContent,/優先安排免費試上（待確認）/);assert.match($('trialReminder').textContent,/告知一堂試上的費用並確認意願.*未取得同意，不要正式排課或收費/);assert.match($('records').textContent,/可先討論付費試上一堂/);assert.match($('detailContent').textContent,/尚未同意費用/);assert.match($('detailContent').textContent,/正式課程參考學費/);assert(!calls.some(c=>c.action==='confirmSchedule'));
 assert.equal($('scheduleSubject').value,'piano');assert.equal($('scheduleFrequency').value,'weekly');assert.equal($('scheduleTeacher').querySelector('[value="wrong-teacher"]'),null);assert.equal($('scheduleRoom').querySelector('[value="wrong-room"]'),null);assert($('confirmSchedule').disabled);
 const input=(id,value)=>{$(id).value=value;$(id).dispatchEvent(new w.Event('input'));};
 input('availabilityFrom','2099-11-28');input('scheduleTeacher','teacher');await settled();input('scheduleDate','2099-11-28');input('scheduleTime','14:00');input('scheduleRoom','room');input('schedulePlan','plan');
 assert.match($('schedulePlan').textContent,/2,800.*老師 60%.*教室 40%/);assert.match($('confirmationPreview').textContent,/2099\/11\/28（星期六） 14:00–15:00/);input('scheduleNote','內部用');input('studentMessageNote','請帶筆記本');assert.match($('confirmationPreview').textContent,/請帶筆記本/);assert(!$('extraContact').open);assert.equal($('confirmSchedule').textContent,'確認排課並傳送 LINE');$('scheduleAgreement').click();assert($('confirmSchedule').disabled);$('trialAgreed').click();$('scheduleAgreement').click();assert(!$('confirmSchedule').disabled);input('scheduleTime','14:30');assert(!$('scheduleAgreement').checked);assert($('confirmSchedule').disabled);
 $('trialAgreed').click();$('scheduleAgreement').click();$('confirmSchedule').click();await settled();assert.match($('scheduleError').textContent,/2026-12-05/);assert.equal($('scheduleTime').value,'14:30');assert.equal(schedule,null);
 assert($('parallelWarning').hidden);
 input('scheduleTime','15:00');assert(!$('parallelWarning').hidden);assert.match($('scheduleTime').selectedOptions[0].textContent,/已有課程/);
 assert.match($('scheduleRoom').selectedOptions[0].textContent,/並排/);
 assert.match($('teacherPreview').textContent,/請老師確認並協調後續上課安排/);assert.doesNotMatch($('confirmationPreview').textContent,/重疊|並排|自行協調/);
 $('trialAgreed').click();$('scheduleAgreement').click();
 w.confirm=text=>{assert.match(text,/老師已同意/);return false;};$('confirmSchedule').click();await settled();assert.equal(attempts,1);assert.equal(schedule,null);
 w.confirm=()=>true;$('confirmSchedule').click();await settled();assert.equal(calls.filter(c=>c.action==='confirmSchedule').at(-1).parallelApproval,'approved-slot');assert(schedule);assert.equal($('confirmSchedule'),null);assert.match($('detailNotice').textContent,/排課已完成/);assert.match($('scheduleHost').textContent,/LINE：待發送/);assert.match($('scheduleHost').textContent,/15:00–16:00/);assert.match($('records').textContent,/正式：2099-11-28 15:00/);assert.match($('records').textContent,/原偏好：優先安排免費試上/);assert.equal($('trialReminder'),null);assert.equal(authorized,calls.length);assert(!calls.some(c=>['message','admit'].includes(c.action)));assert.deepEqual(errors,[]);w.close();
});
test('room recommendation respects subject, teacher changes, drafts and manual overrides; gift requires an explicit selection',async()=>{
 const dom=new JSDOM('<div id="host"></div>',{runScripts:'outside-only'}),w=dom.window;
 for(const script of ['enrollment-confirmation-message.js','enrollment-scheduling-ui.js'])w.eval(fs.readFileSync(script,'utf8'));
 const get=id=>w.document.getElementById(id);
 const change=(id,value)=>{get(id).value=value;get(id).dispatchEvent(new w.Event('input'));};
 const room=id=>({id,name:id,subjectIds:['guitar']});
 const plans=require('../functions/enrollmentIntroOffer').introOfferPlans('guitar',[]);
 const catalog={subjects:[{id:'guitar',name:'木吉他'}],teachers:['A','B','C'].map(id=>({id,name:id,subjectIds:['guitar']})),rooms:[room('前室'),room('後室'),{...room('鼓室'),subjectIds:['drums']}],
  roomUsage:[['A','guitar','後室',18],['A','guitar','前室',2],['A','drums','前室',50],['A','guitar','鼓室',80],['B','bass','前室',6]].map(([teacherId,subjectId,roomId,count])=>({teacherId,subjectId,roomId,count})),
  feePlans:[{...plans[0],subjectId:'guitar',periods:plans}]};
 const row={form:{name:'學生',subjectId:'guitar',preferFreeTrial:true},scheduleDraft:{teacherId:'A',roomId:'前室',date:'2099-12-15',time:'14:00'}};
 w.EnrollmentSchedulingUI.mount({host:get('host'),row,candidates:[],catalog,call:async()=>({days:[{date:'2099-12-15',slots:[{time:'14:00',endTime:'15:00',roomIds:['前室','後室']},{time:'15:00',endTime:'16:00',roomIds:['前室']}]}]}),act:()=>{}});
 const settle=()=>new Promise(r=>setImmediate(r));await settle();
 assert.equal(get('scheduleRoom').value,'前室');
 assert.equal(get('schedulePlan').value,'');
 change('scheduleTeacher','B');await settle();assert.equal(get('scheduleRoom').value,'前室');assert.match(get('roomRecommendation').textContent,/各科目/);
 change('scheduleTeacher','C');await settle();assert.equal(get('scheduleRoom').value,'');
 change('scheduleTeacher','A');await settle();assert.equal(get('scheduleRoom').value,'後室');assert.match(get('roomRecommendation').textContent,/18 堂/);
 change('scheduleRoom','前室');change('scheduleTime','14:00');assert.equal(get('scheduleRoom').value,'前室');
 change('scheduleTime','15:00');assert.equal(get('scheduleRoom').querySelector('[value="後室"]'),null);change('schedulePlan',plans[0].id);await settle();assert.match(get('offerReview').textContent,/老師 70%.*老師 60%/);
 assert.match(get('confirmationPreview').textContent,/第一期（首堂贈課）0 元／1 堂\n第二期起，每期 2,800 元／4 堂/);
 assert.doesNotMatch(get('confirmationPreview').textContent,/第[三3]期|七三|六四|教室將另約時間/);
 assert.match(get('confirmationPreview').textContent,/請直接聯繫授課老師/);
 assert.match(get('teacherPreview').textContent,/請直接與學生或家長協調/);
 assert.doesNotMatch(get('confirmationPreview').textContent,/70%|60%/);assert(get('confirmSchedule').disabled);w.close();
});

test('native form loads all course image assets from its own asset directory and private data collections are not client allowlisted',()=>{
 const html=fs.readFileSync('enrollment.html','utf8'),js=fs.readFileSync('enrollment-assets/app.js','utf8');
 assert.match(html,/src="enrollment-assets\/app.js\?v=20261221-course-link-1"/);assert.match(js,/document.currentScript/);assert(!html.includes('lineDialog'));assert.match(html,/id="accessPanel"/);
 for(let n=1;n<=23;n++)assert(fs.existsSync('enrollment-assets/assets/course-'+String(n).padStart(2,'0')+'.jpg'));
 const rules=fs.readFileSync('firestore.rules','utf8');assert(!/onlineEnrollment/.test(rules));assert.match(rules,/match \/\{document=\*\*\} \{\s+allow read, write: if false;/);
 const routes=require('../internal-workspace-routes');assert.deepEqual(routes.pageContext('/enrollment-admin.html','','').map(n=>n.id),['root','enrollment','online-enrollment']);
});


test('completion distinguishes verified LINE identity from formal enrollment for friends and non-friends',async()=>{
 for(const friend of [true,false]){
  const dom=new JSDOM(fs.readFileSync('enrollment.html','utf8'),{url:'https://danny700808.github.io/play-card/enrollment.html#enrollmentTicket='+ 'g'.repeat(43),runScripts:'outside-only'}),w=dom.window,d=w.document;
  w.scrollTo=()=>{};w.HTMLElement.prototype.scrollIntoView=()=>{};
  w.sessionStorage.setItem('youzi.enrollment.pending.v1',JSON.stringify({verifier:'v'.repeat(43),expiresAt:Date.now()+600000}));
  const {webcrypto,createHash}=require('node:crypto'),hash=v=>createHash('sha256').update(v).digest('hex');
  w.TextEncoder=TextEncoder;Object.defineProperty(w.crypto,'subtle',{value:webcrypto.subtle});
  w.fetch=async(url,options)=>{
   const {action,ticket}=JSON.parse(options.body);assert.equal(ticket,'g'.repeat(43));
   if(action==='returnInfo')return {ok:true,json:async()=>({ok:true,returnKey:hash('enrollment-return-v1|'+hash('v'.repeat(43))),expiresAt:Date.now()+600000,code:'12345678',used:false})};
   assert.equal(action,'redeem');return {ok:true,json:async()=>({ok:true,receiptId:'enr-test',courseName:'鋼琴',optionName:'單人班',price:2800,lessons:4,date:'2026-11-26',time:'13:30',name:'測試',lineFriendFlag:friend,preferFreeTrial:friend,...(friend?{willingToDiscussPaidTrial:true}:{})})};};
  w.eval(fs.readFileSync('enrollment-assets/app.js','utf8'));assert.equal(await w.catalogReady,true);
  assert.doesNotMatch(d.getElementById('step4').textContent,/報名編號|enr-test/);assert.equal(d.getElementById('step4').hidden,false);assert.match(d.querySelector('.success-badge').textContent,/LINE 身分已確認/);assert(!d.querySelector('.success-badge').textContent.includes('已綁定'));
  assert.match(d.getElementById('successMessage').textContent,/課程尚未排定/);if(!friend)assert.match(d.getElementById('successMessage').textContent,/加入官方 LINE/);
  assert.equal(d.getElementById('addOfficialFriend').hidden,friend);
  const chat=new URL(d.getElementById('officialLine').href);
  assert.equal(decodeURIComponent(chat.pathname),'/R/oaMessage/@046xzcpz/');
  const lineDraft=decodeURIComponent(chat.search.slice(1));assert.match(lineDraft,/測試.*鋼琴.*希望上課時間.*13:30/);assert.equal(/免費試上/.test(lineDraft),friend);
  const summary=d.getElementById('successSummary').textContent;
  assert.equal(/優先安排免費試上（待確認）/.test(summary),friend);assert.equal(/可先討論付費試上一堂；尚未同意費用/.test(summary),friend);assert.equal(/正式課程參考學費：NT\$ 2,800.*是否有費用/.test(summary),friend);assert.equal(d.getElementById('preferFreeTrial').checked,false);w.close();
 }
});


test('browser preview uses the same formatter as the server and loads it before the scheduling controls',()=>{
 assert.equal(fs.readFileSync('enrollment-confirmation-message.js','utf8').replace(/\r\n/g,'\n'),fs.readFileSync('functions/enrollmentConfirmationMessage.js','utf8').replace(/\r\n/g,'\n'));
 const html=fs.readFileSync('enrollment-admin.html','utf8');assert(html.indexOf('enrollment-confirmation-message.js')<html.indexOf('enrollment-scheduling-ui.js'));
});

test('duo registration keeps multiple dates, requires each phone, and clears companion data on return to solo',async()=>{
 const dom=new JSDOM(fs.readFileSync('enrollment.html','utf8'),{url:'https://danny700808.github.io/play-card/enrollment.html',runScripts:'outside-only'});
 const w=dom.window,d=w.document,$=id=>d.getElementById(id);
 w.scrollTo=()=>{};w.HTMLElement.prototype.scrollIntoView=()=>{};
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const options=[{id:'solo',name:'單人班',price:2800,lessons:4},{id:'duo',name:'雙人班',price:3600,lessons:4}];
 w.fetch=async()=>({ok:true,json:async()=>({ok:true,courses:[{id:1,subjectId:'piano',name:'流行鋼琴',image:'piano.jpg',options}]})});
 w.eval(fs.readFileSync('enrollment-assets/app.js','utf8'));assert(await w.catalogReady);
 d.querySelector('[data-course]').click();d.querySelector('[value="duo"]').click();
 assert(!$('classHint').hidden);assert($('classHint').compareDocumentPosition($('classOptions'))&4);$('chooseCourse').click();
 const api=w.YouziEnrollment,dates=[];
 for(let i=1;dates.length<2;i++){const key=api.addDays(api.todayKey(),i);if(api.slotsFor(key).includes('13:00'))dates.push(key);}
 function pickDate(date){const [y,m,day]=date.split('-').map(Number);for(const [key,v] of [['dateYear',y],['dateMonth',m],['dateDay',day]]){$(key).value=String(v);$(key).dispatchEvent(new w.Event('change'));}}
 const slot=t=>d.querySelector('[data-time="'+t+'"]');
 pickDate(dates[0]);slot('13:00').click();slot('15:00').click();
 assert(!$('addDate').hidden);$('addDate').click();assert.equal($('dateDay').value,'');assert.equal(d.activeElement,$('dateDay'));
 assert.equal(api.state.times.length,2);assert.match($('chosenTimes').textContent,/已選 1 天，共 2 個時段/);
 pickDate(dates[1]);slot('13:00').click();
 assert.equal($('chosenTimes').querySelectorAll('li').length,2);assert.match($('chosenTimes').textContent,/已選 2 天，共 3 個時段/);
 assert.match($('phoneLabel').textContent,/第一位上課人行動電話/);assert.match($('secondPhoneField').textContent,/第二位上課人行動電話/);
 pickDate(dates[0]);assert.equal(slot('13:00').getAttribute('aria-pressed'),'true');slot('13:00').click();
 assert.deepEqual(Array.from(api.state.times),[dates[0]+' 15:00',dates[1]+' 13:00']);
 $('studentName').value='甲';$('phone').value='0911111111';$('secondName').value='乙';$('email').value='test@example.invalid';
 assert($('secondPhone').required);$('nextButton').click();assert.equal(api.state.step,2);
 $('secondPhone').value='0922222222';$('nextButton').click();assert.equal(api.state.step,3);assert.match($('review').textContent,/乙 · 0922222222/);
 $('editDetails').click();$('changeCourse').click();d.querySelector('[data-course]').click();d.querySelector('[value="solo"]').click();$('chooseCourse').click();
 assert($('secondPhoneField').hidden);assert.equal($('secondPhone').value,'');$('nextButton').click();assert.equal(api.state.step,3);assert.doesNotMatch($('review').textContent,/乙|0922222222/);
 w.close();
});

test('optional trial starts unchecked, survives date edits and LINE cancellation, and may be turned off',async()=>{
 const {webcrypto}=require('node:crypto');
 const dom=new JSDOM(fs.readFileSync('enrollment.html','utf8'),{url:'https://danny700808.github.io/play-card/enrollment.html',runScripts:'outside-only'});
 const w=dom.window,d=w.document,$=id=>d.getElementById(id),requests=[];
 w.scrollTo=()=>{};w.HTMLElement.prototype.scrollIntoView=()=>{};
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 Object.defineProperty(w.crypto,'subtle',{value:webcrypto.subtle});w.TextEncoder=TextEncoder;
 const options=[{id:'solo',name:'單人班',price:2800,lessons:4}];
 w.fetch=async(url,params)=>{const data=JSON.parse(params.body);requests.push(data);return {ok:true,json:async()=>({ok:true,freeTrialEligibleCourses:[{courseId:1,subjectId:'piano'}],courses:[{id:1,subjectId:'piano',name:'古典鋼琴',image:'piano.jpg',options},{id:6,subjectId:'fingerstyle',name:'民謠吉他 Fingerstyle',image:'guitar.jpg',options}],authorizationUrl:'https://access.line.me/oauth2/v2.1/authorize'})};};
 w.eval(fs.readFileSync('enrollment-assets/app.js','utf8'));assert(await w.catalogReady);
 const api=w.YouziEnrollment,context='youzi.enrollment.pending.v1',preference=$('preferFreeTrial');
 assert(!preference.checked);assert($('trialPreference').hidden);assert(!preference.required);assert($('paidTrialPreference').hidden);assert.match(d.querySelector('[data-course="1"] .trial-badge').textContent,/可洽詢免費試上/);assert.equal(d.querySelector('[data-course="6"] .trial-badge'),null);
 d.querySelector('[data-course]').click();$('chooseCourse').click();
 let day;for(let i=1;!day;i++){const candidate=api.addDays(api.todayKey(),i);if(api.slotsFor(candidate).includes('13:00'))day=candidate;}
 const [y,m,n]=day.split('-').map(Number);
 for(const [id,value] of [['dateYear',y],['dateMonth',m],['dateDay',n]]){$(id).value=String(value);$(id).dispatchEvent(new w.Event('change'));}
 assert($('trialPreference').hidden);
 d.querySelector('[data-time="13:00"]').click();assert(!$('trialPreference').hidden);assert(!preference.disabled);assert.match($('trialHelp').textContent,/雙方確認前不會安排試上或收費/);assert($('paidTrialPreference').hidden);
 $('studentName').value='測試學生';$('phone').value='0911111111';$('email').value='test@example.invalid';
 $('nextButton').click();assert.match($('review').textContent,/未要求優先安排免費試上/);
 $('consent').click();assert(await api.prepareLine());const first=requests.at(-1);assert.equal(first.form.preferFreeTrial,false);assert(!Object.hasOwn(first.form,'willingToDiscussPaidTrial'));
 // A saved old browser draft omits the field; retrying it unchecked keeps its submission identity.
 const old=JSON.parse(w.sessionStorage.getItem(context));delete old.form.preferFreeTrial;w.sessionStorage.setItem(context,JSON.stringify(old));
 w.history.replaceState(null,'','#enrollmentError=cancelled');assert(await api.boot());assert(!preference.checked);assert.equal(api.state.step,3);assert.match($('submitError').textContent,/已取消 LINE/);
 $('consent').click();assert(await api.prepareLine());assert.equal(requests.at(-1).submissionKey,first.submissionKey);
 $('editDetails').click();preference.click();assert(!$('paidTrialPreference').hidden);const paid=$('willingToDiscussPaidTrial');assert(!paid.checked);assert.match($('paidTrialHelp').textContent,/若無法安排免費試上，教室會先告知單堂費用，確認後再安排/);paid.click();$('addDate').click();assert(preference.checked);assert(paid.checked);$('nextButton').click();assert.match($('lineSummary').textContent,/優先安排免費試上（待確認）/);
 assert.match($('lineSummary').textContent,/正式課程參考學費：NT\$ 2,800.*是否有費用，將由教室先和你確認/);
 assert.equal(await api.prepareLine(),null,'preference does not accept LINE consent');
 $('consent').click();assert(await api.prepareLine());const checked=requests.at(-1);assert.equal(checked.form.preferFreeTrial,true);assert.equal(checked.form.willingToDiscussPaidTrial,true);assert.notEqual(checked.submissionKey,first.submissionKey);
 w.history.replaceState(null,'','#enrollmentError=cancelled');assert(await api.boot());assert(preference.checked);assert(paid.checked);assert.match($('review').textContent,/優先安排免費試上（待確認）/);assert.match($('review').textContent,/尚未同意費用/);
 $('editDetails').click();preference.click();assert(!paid.checked);assert($('paidTrialPreference').hidden);$('nextButton').click();assert.doesNotMatch($('lineSummary').textContent,/免費試上/);$('consent').click();assert(await api.prepareLine());assert.equal(requests.at(-1).form.preferFreeTrial,false);assert(!Object.hasOwn(requests.at(-1).form,'willingToDiscussPaidTrial'));
 $('editDetails').click();preference.click();paid.click();$('changeCourse').click();d.querySelector('[data-course="6"]').click();$('chooseCourse').click();assert($('trialPreference').hidden);assert($('paidTrialPreference').hidden);$('nextButton').click();assert.doesNotMatch($('review').textContent,/試上偏好/);$('consent').click();assert(await api.prepareLine());assert.equal(requests.at(-1).form.courseId,6);assert.equal(requests.at(-1).form.preferFreeTrial,false);assert(!Object.hasOwn(requests.at(-1).form,'willingToDiscussPaidTrial'));
 w.close();
});

test('inbox distinguishes unchecked and legacy trial preferences even on closed records',async()=>{
 const dom=new JSDOM(fs.readFileSync('enrollment-admin.html','utf8'),{url:'https://danny700808.github.io/play-card/enrollment-admin.html',runScripts:'outside-only'});
 const w=dom.window,d=w.document,$=id=>d.getElementById(id);
 const form={name:'測試學生',courseName:'鋼琴',optionName:'單人班',price:'2800',lessons:4,date:'2026-11-28',time:'15:00',phone:'0912345678',email:'fixture@example.invalid'};
 const records=['enr-off','enr-legacy'].map((id,index)=>({id,form:{...form,...(index===0?{preferFreeTrial:false}:{})},line:{lineDisplayName:'測試 LINE'},status:'closed',createdAt:Date.now()}));
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.EnrollmentSchedulingUI={mount:()=>null};w.YZManagerAuth={requireManager:async()=>{}};
 w.firebase={app:()=>({functions:()=>({httpsCallable:()=>async({action,id})=>{
  if(action==='list')return {data:{records,nextCursor:''}};
  if(action==='detail')return {data:{record:records.find(r=>r.id===id)}};
  if(action==='scheduleOptions')return {data:{catalog:{}}};
  throw Error('Unexpected operation '+action);
 }})})};
 const settle=async()=>{for(let n=0;n<5;n++)await new Promise(r=>setImmediate(r));};
 w.eval(fs.readFileSync('enrollment-admin.js','utf8'));await settle();
 assert.equal($('records').querySelector('.trial-tag'),null);
 for(const [id,label] of [['enr-off',/未勾選優先安排；不代表同意付費/],['enr-legacy',/舊版報名未記錄試上偏好/]]){
  d.querySelector('[data-open="'+id+'"]').click();await settle();assert.match($('detailContent').textContent,label);assert.equal($('trialReminder'),null);
 }
 w.close();
});

test('ignore and restore remove and return the draft in the pending inbox',async()=>{
 const dom=new JSDOM(fs.readFileSync('enrollment-admin.html','utf8'),{url:'https://example.test/enrollment-admin.html?filter=pending',runScripts:'outside-only'});
 const w=dom.window,$=id=>w.document.getElementById(id);
 const row={id:'enr-fixture',version:1,status:'received',createdAt:Date.now(),form:{name:'測試',courseName:'鋼琴',optionName:'單人班'},line:{lineDisplayName:'測試',lineFriendFlag:true}};
 const calls=[];
 w.YZManagerAuth={requireManager:async()=>{}};
 w.firebase={app:()=>({functions:()=>({httpsCallable:()=>async data=>{
  calls.push(data);
  if(data.action==='list')return {data:{records:[row],nextCursor:''}};
  if(data.action==='detail')return {data:{record:{...row},matches:[]}};
  if(data.action==='scheduleOptions')return {data:{catalog:{}}};
  assert.equal(data.version,row.version++);
  assert.equal(data.id,row.id);
  row.status=data.action==='ignore'?'ignored':'received';
  return {data:{ok:true}};
 }})})};
 w.EnrollmentSchedulingUI={mount:()=>({sync(){}})};
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 w.eval(fs.readFileSync('management-pending-records.js','utf8'));
 w.eval(fs.readFileSync('enrollment-admin.js','utf8'));await settle();
 $('records').querySelector('[data-open]').click();await settle();
 $('ignoreRecord').click();await settle();
 assert(!$('detailDialog').open);assert.equal($('records').querySelector('[data-open]'),null);
 $('statusFilter').value='ignored';$('statusFilter').dispatchEvent(new w.Event('change'));await settle();
 $('records').querySelector('[data-open]').click();await settle();
 assert.equal($('sendMessage'),null);assert.equal($('scheduleHost'),null);
 $('restoreRecord').click();await settle();
 $('statusFilter').value='pending';$('statusFilter').dispatchEvent(new w.Event('change'));await settle();
 assert($('records').querySelector('[data-open]'));assert(!calls.some(c=>['message','confirmSchedule'].includes(c.action)));w.close();
});

test('a LINE return to a new tab matches only its own proof, survives an interrupted response and removes the proof',async()=>{
 const {webcrypto,createHash}=require('node:crypto'),hash=v=>createHash('sha256').update(v).digest('hex');
 const verifier='p'.repeat(43),ticket='q'.repeat(43),returnKey=hash('enrollment-return-v1|'+hash(verifier));
 const prefix='youzi.enrollment.proof.v1.',url='https://danny700808.github.io/play-card/enrollment.html#enrollmentTicket='+ticket;
 for(const mode of ['same-browser','isolated','already-used']){
  const w=new JSDOM(fs.readFileSync('enrollment.html','utf8'),{url,runScripts:'outside-only'}).window;
  try{
   const d=w.document,expiresAt=Date.now()+590000,actions=[];
   w.scrollTo=()=>{};w.TextEncoder=TextEncoder;Object.defineProperty(w.crypto,'subtle',{value:webcrypto.subtle});
   w.localStorage.setItem(prefix+'other',JSON.stringify({verifier:'z'.repeat(43),expiresAt}));
   if(mode==='same-browser')w.localStorage.setItem(prefix+returnKey,JSON.stringify({verifier,expiresAt}));
   let offline=true;
   w.fetch=async(url,options)=>{
    const args=JSON.parse(options.body);actions.push(args.action);
    assert.equal(args.ticket,ticket);
    if(args.action==='returnInfo')return {ok:true,json:async()=>({ok:true,returnKey,expiresAt,code:'03710582',used:mode==='already-used'})};
    assert.equal(args.action,'redeem');assert.equal(args.verifier,verifier);
    if(offline){offline=false;throw Error('network error');}
    return {ok:true,json:async()=>({ok:true,receiptId:'enr-fixture',courseName:'鋼琴',name:'範例',optionName:'單人班',date:'2026-12-29',time:'14:00',lessons:4,price:2800,lineFriendFlag:true})};
   };
   w.eval(fs.readFileSync('enrollment-assets/app.js','utf8'));await w.catalogReady;
   assert.equal(w.location.hash,'');
   if(mode==='same-browser'){
    assert.equal(d.getElementById('retryAccess').hidden,false);
    d.getElementById('retryAccess').click();assert(await w.catalogReady);
    assert.equal(d.getElementById('step4').hidden,false);
    assert.deepEqual(actions,['returnInfo','redeem','returnInfo','redeem']);
    assert.equal(w.localStorage.getItem(prefix+returnKey),null);
   }else{
    assert.deepEqual(actions,['returnInfo']);
    assert.equal(d.getElementById('returnCode').textContent,mode==='isolated'?'03710582':'');
    if(mode==='already-used')assert.equal(d.getElementById('accessHeading').textContent,'報名已送出');
    assert.equal(d.getElementById('step4').hidden,true);
   }
   assert(w.localStorage.getItem(prefix+'other'));
  }finally{w.close();}
 }
});

require('node:test').describe('course links on the public enrollment form',()=>{
 const page='https://danny700808.github.io/play-card/enrollment.html';
 const context='youzi.enrollment.pending.v1';
 const html=fs.readFileSync('enrollment.html','utf8');
 const script=fs.readFileSync('enrollment-assets/app.js','utf8');
 const courses=[
  {id:23,subjectId:'band',name:'樂團教學',image:'assets/course-23.jpg',options:[{id:'band',name:'團體班',price:'1000',lessons:1}]},
  {id:1,subjectId:'piano',name:'古典鋼琴',image:'assets/course-01.jpg',options:[
   {id:'single',name:'單人班',price:'2800～3000',lessons:4},{id:'duo',name:'雙人班',price:'3600～3800',lessons:4}]}
 ];
 function setup(t,query,{pending,catalog=()=>courses,status=()=>({})}={}){
  const dom=new JSDOM(html,{url:page+query,runScripts:'outside-only'});
  const w=dom.window,$=id=>w.document.getElementById(id),calls=[];
  t.after(()=>w.close());
  w.scrollTo=()=>{};
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  if(pending)w.sessionStorage.setItem(context,JSON.stringify({...pending,expiresAt:Date.now()+600000}));
  w.fetch=async(url,opts)=>{
   const action=JSON.parse(opts.body).action||'catalog';
   calls.push(action);
   let result;
   if(action==='catalog')result={courses:await catalog()};
   else if(action==='status')result=await status();
   else if(action==='returnInfo')result={code:'12345678',returnKey:'other',used:false,expiresAt:Date.now()+600000};
   else throw Error('Unexpected request '+action);
   return {ok:true,json:async()=>({ok:true,...result})};
  };
  w.eval(script);
  return {w,$,calls,state:w.YouziEnrollment.state};
 }

 test('a single current plan opens time selection with the catalog fee and no implicit submission',async t=>{
  const {w,$,calls,state}=setup(t,'?courseId=23&ref=fees&optionId=single&price=1');
  assert.equal(await w.catalogReady,true);
  assert.equal(state.step,2);
  assert.equal(state.plan.id,'band');
  assert.match($('selectedCourse').textContent,/樂團教學.*團體班.*1,000／1 堂/);
  assert.equal(state.times.length,0);
  assert.equal($('nextButton').disabled,true);
  assert.equal($('consent').checked,false);
  assert.equal($('courseDialog').open,false);
  assert.deepEqual(calls,['status','catalog']);
  assert.equal(w.sessionStorage.length,0);
  assert.equal(w.location.search,'?ref=fees&optionId=single&price=1');
  $('changeCourse').click();
  assert.equal(state.step,1);
  w.document.querySelector('[data-course="1"]').click();
  assert.equal($('dialogTitle').textContent,'古典鋼琴');
 });

 test('a course with several plans opens the existing chooser and can be dismissed without replay',async t=>{
  const {w,$,state}=setup(t,'?courseId=1&optionId=duo');
  await w.catalogReady;
  assert.equal($('courseDialog').open,true);
  assert.equal($('dialogTitle').textContent,'古典鋼琴');
  assert.equal(state.course,null);
  assert.equal($('classOptions').querySelectorAll('input').length,2);
  assert.match($('priceNote').textContent,/2,800.*3,000/);
  $('courseDialog').close();
  await w.YouziEnrollment.boot();
  assert.equal($('courseDialog').open,false);
  w.document.querySelector('[data-course="1"]').click();
  $('classOptions').querySelector('[value="duo"]').click();
  $('chooseCourse').click();
  assert.equal(state.step,2);
  assert.equal(state.plan.id,'duo');
  assert.equal($('secondPhone').required,true);
  $('studentName').value='測試學員';
  $('secondName').value='第二位';
  $('changeCourse').click();
  w.document.querySelector('[data-course="23"]').click();
  $('chooseCourse').click();
  assert.equal($('studentName').value,'測試學員');
  assert.equal($('secondName').value,'');
  assert.equal($('secondPhone').disabled,true);
 });

 test('missing, malformed, duplicate, unavailable or ambiguous course IDs stay on the course list',async t=>{
  for(const query of ['','?courseId=','?courseId=0','?courseId=-1','?courseId=01','?courseId=1.0','?courseId=1e0',
   '?courseId=+1','?courseId=1x','?courseId=9007199254740992','?courseId=1&courseId=1','?courseId=1&courseId=23','?courseId=99','?courseId=23']){
   const {w,$,state}=setup(t,query,{catalog:()=>[...courses,courses[0]]});
   assert.equal(await w.catalogReady,true,query);
   assert.equal(state.step,1,query);
   assert.equal(state.course,null,query);
   assert.equal($('courseDialog').open,false,query);
   assert.equal($('step1').hidden,false,query);
   assert.equal(w.location.search,'',query);
  }
 });

 test('a failed catalog fetch can retry the original link once',async t=>{
  let count=0;
  const {w,$,state}=setup(t,'?courseId=23',{catalog:()=>++count===1?[]:courses});
  assert.equal(await w.catalogReady,false);
  assert.equal(w.location.search,'?courseId=23');
  $('retryCatalog').click();
  assert.equal(await w.catalogReady,true);
  assert.equal(state.step,2);
  assert.equal(w.location.search,'');
 });

 test('an existing form takes priority, even if LINE was cancelled',async t=>{
  const form={courseId:23,optionId:'band',date:'2000-01-01',time:'13:00',name:'測試學員',note:'留下備註'};
  for(const suffix of ['','#enrollmentError=cancelled']){
   const {w,$,state}=setup(t,'?courseId=1'+suffix,{pending:{form}});
   await w.catalogReady;
   assert.equal(state.course.id,23);
   assert.equal($('studentName').value,form.name);
   assert.equal($('note').value,form.note);
   assert.equal($('courseDialog').open,false);
   assert.equal(w.location.href,page);
   assert.equal($('consent').checked,false);
  }
 });

 test('LINE ticket and cancellation screens take priority and discard the course intent',async t=>{
  const ticket=setup(t,'?courseId=23#enrollmentTicket='+'a'.repeat(43));
  await ticket.w.catalogReady;
  assert.deepEqual(ticket.calls,['returnInfo']);
  assert.equal(ticket.$('returnCode').textContent,'12345678');
  assert.equal(ticket.w.location.href,page);
  const {w,$,state}=setup(t,'?courseId=1#enrollmentError=cancelled');
  await w.catalogReady;
  assert.equal($('accessPanel').hidden,false);
  $('returnToForm').click();
  await w.catalogReady;
  assert.equal(state.step,1);
  assert.equal($('courseDialog').open,false);
 });

 test('a delayed initial load cannot reopen the course link over a newer LINE return',async t=>{
  let release;
  const {w,$}=setup(t,'?courseId=1',{status:()=>new Promise(resolve=>{release=resolve;})});
  const initial=w.catalogReady;
  w.history.replaceState(null,'',w.location.href+'#enrollmentTicket='+'b'.repeat(43));
  w.dispatchEvent(new w.HashChangeEvent('hashchange'));
  await w.catalogReady;
  release({});
  await initial;
  assert.equal($('courseDialog').open,false);
  assert.equal($('accessPanel').hidden,false);
  assert.equal($('returnPanel').hidden,false);
  assert.equal($('returnCode').textContent,'12345678');
 });
});
