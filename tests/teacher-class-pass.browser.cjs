const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright'), assert=require('node:assert/strict');
(async()=>{
 const fs=require('fs'),path=require('path');
 const browser=await chromium.launch({executablePath:process.env.EDGE_TEST_PATH,headless:true});
 try{
 const page=await browser.newPage({viewport:{width:390,height:780},isMobile:true,hasTouch:true});
 const errors=[];page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>{
   let host=new URL(r.request().url()).hostname;
   if(host==='portal.test'&&r.request().method()==='GET'){
     const file=path.join(process.cwd(),new URL(r.request().url()).pathname.slice(1));
     if(fs.existsSync(file))return r.fulfill({path:file});
   }
   if(host==='www.gstatic.com')return r.fulfill({contentType:'application/javascript',body:'/* mock Firebase */'});
   return r.abort();
 });
 await page.addInitScript(()=>{
  for(const store of [localStorage,sessionStorage])store.setItem('youzi.coursePortal.authStateMigration.20260805.v1','done');
  localStorage.setItem('youzi.coursePortal.teacher.session.v1','fixture');
  window.passCalls=[];window.reviewActions=[];
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(new Date());
  const params=new URLSearchParams(location.search),pilot=params.has('pilot'),live=params.has('live'),preview=params.has('preview');
  window.reviewState={status:'open',version:0,canInvite:false,bound:false,requests:[]};
  window.reports=[];
  const lesson={id:'fixture',own:true,type:'course',date:today,status:'scheduled',studentIds:['student'],
    studentNames:['測試生'],startTime:'14:00',endTime:'15:00',subjectName:'鋼琴',teacherId:'t'};
  window.firebase={apps:[{}],app:()=>({functions:region=>({httpsCallable:name=>async q=>{
    if(name.startsWith('coursePortalClassClosures'))return {data:{closures:[]}};
    if(q.passReview||q.studentBindings||name.startsWith('coursePortalLessonHistory'))window.passCalls.push(name);
    if(name.startsWith('coursePortalLessonHistory')){
      window.lastHistory=q;
      const p={id:'current',studentId:'student',teacherId:'t',subjectId:'g',subjectName:'木吉他',periodNo:2,
        lessonCount:4,usedCount:1,outstandingAmount:2800,expectedAmount:2800,paidAmount:0,paymentState:'pending_review'};
      return {data:{subjects:[{id:'g',name:'木吉他'},{id:'p',name:'鋼琴'}],
        periods:[{...p,id:'paid',periodNo:1,paidAmount:2800,outstandingAmount:0,paymentState:'',transactions:[{date:'2026-12-11'}]},p,
          {...p,id:'other',subjectId:'p',subjectName:'鋼琴',paymentState:''}],
        lessons:[{periodId:'current',date:'2026-12-17',status:'attended'}],
        tuitionPayment:{requests:[{id:'must-ignore',studentId:'student',subjectId:'p',status:'payment_due',targetPeriodId:'other'}]}}};
    }
    if(q.studentBindings){
      if(live && !q.action)return {data:{limit:3,counts:[{id:'student',pending:false,count:0}]}};
      if(live && q.action==='detail')return {data:{inviteHours:48,limit:3,count:0,accounts:[],invites:window.invites||[],
        readOnly:false,canInvite:window.reviewState.canInvite,requests:[]}};
      if(live && !window.reviewState.canInvite)throw Error('binding before approval');
      if(!q.action)return {data:{limit:3,counts:[{id:'student',pending:false,count:window.removed?2:3}]}};
      if(q.action==='detail')return {data:{limit:3,count:window.removed?2:3,accounts:['LINE','Email','LINE＋Email'].slice(0,window.removed?2:3).map((method,i)=>({label:method+' · 王＊＊',relation:'家長',code:'BA120'+i,method,key:'id'+i})),invites:window.invites||[],readOnly:false,requests:[]}};
      if(q.action==='remove'){window.removed=q;return {data:{ok:true}};}
      if(q.action==='invite'||q.action==='replace'){
        const key=q.action==='invite'?'a':'b',inviteHours=live?48:24,expires=Date.now()+inviteHours*3600000;
        window.invites=[{key,expires}];
        return {data:{ok:true,key,raw:key.repeat(64),expires,inviteHours}};
      }
      if(q.action==='cancel'){window.cancelled=q;window.invites=[];return {data:{ok:true}};}
      throw Error('unexpected write');
    }
    if(q.passReview){
      window.reviewActions.push(q.action);
      const row={teacherId:'t',teacherName:'示範老師',studentId:'student',studentName:'測試生',status:'open',canInvite:false,bound:true,version:0,requests:[]};
      if(live)Object.assign(row,window.reviewState);
      const read={enabled:true,readOnly:preview,reminders:!preview,today};
      if(live&&!preview&&['report','forgot'].includes(q.action)){
        if(q.version!==row.version||!['open','returned','forgot'].includes(row.status))throw Error('stale');
        if(q.action==='forgot')Object.assign(window.reviewState,{status:'forgot',version:row.version+1,forgotDate:today});
        else{
          window.reports.push(q);
          Object.assign(window.reviewState,{status:'pending',version:row.version+1,checked:true,
            requests:[{kind:'report',...q,status:'pending'}]});
        }
        return {data:{...read,row:{...row,...window.reviewState}}};
      }
      if(q.action==='list')return {data:{...read,rows:[row]}};
      if(q.action==='detail'){
        const term={teacherId:'t',studentId:'student',subjectId:'g',subjectName:'木吉他',expectedAmount:2800,lessonCount:4};
        const periods=[{...term,id:'first',periodNo:1,paidAmount:2800,outstandingAmount:0,usedCount:2,
          startDate:'2026-09-23',transactions:[{date:'2026-09-23',amount:2800}]},
          {...term,id:'second',periodNo:2,paidAmount:0,outstandingAmount:2800,usedCount:0,startDate:'2026-11-25',transactions:[]}];
        const lessons=['2026-10-01','2026-11-06'].map((date,i)=>({periodId:'first',status:'attended',date,late:i===0}));
        if(live&&row.status==='done'){
          Object.assign(periods[1],{paidAmount:2800,outstandingAmount:0,usedCount:1,transactions:[{date:'2026-11-25',amount:2800}]});
          lessons.push({periodId:'second',status:'attended',date:'2026-12-16'});
        }
        return {data:{...read,row,historyKey:'fixture-key',history:{reviewFrom:'2026-06-23',reviewThrough:'2026-12-23',periods,lessons}}};
      }
      throw Error('unexpected review write');
    }
    if(name.startsWith('coursePortalTeacherData')) return {data:{teacher:{id:'t',name:'示範老師'},
      teacherPassToolsVersion:pilot?1:undefined,passReviewEnabled:true,passReviewReadOnly:preview,passReviewLive:live,
      roster:[{id:'student',name:'測試生',subjectIds:['s']}],lessons:[],events:pilot&&!live?[lesson]:[],
      irregularCourses:[{studentIds:['student']}],stoppedCourses:[],subjects:[],rooms:[],weekStart:q.weekStart}};
    return {data:{}};
  }})})};
 });
 await page.goto('https://portal.test/teacher-course-portal.html?tab=students');
 await page.locator('.teacher-roster-row').first().waitFor();
 {
   assert.equal(await page.locator('#passMessagePreview:visible').count(),0);
   assert.equal(await page.evaluate(()=>Boolean(window.PassReviewTrial||window.CourseHistoryView||window.StudentClassPass||window.createRosterBindings)),false);
   for(const width of [320,390,768,1200]){
     await page.setViewportSize({width,height:760});
     assert.equal(await page.locator('[data-view-history],[data-student-action],[data-pass-review],[data-binding]').count(),0);
     assert.equal(await page.locator('[data-edit-student]:visible,[data-bonus-student]:visible').count(),2);
     assert.equal(await page.locator('#bindingInbox:visible,#teacherHistoryPanel:visible').count(),0);
     assert.doesNotMatch(await page.locator('body').innerText(),/課程紀錄|核對課表|邀請家長|綁定權限/);
   }
   await page.locator('[data-tab=schedule]').first().click();
   await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
   await page.waitForTimeout(750);
   await page.locator('[data-tab=students]').first().click();
   await page.waitForTimeout(500);
   assert.deepEqual(await page.evaluate(()=>window.passCalls),[]);
   assert.deepEqual(errors,[]);
   console.log('Teacher rollout paused: no pass reminder, history or invite with stale enabled data.');
 }
 await page.goto('https://portal.test/teacher-course-portal.html?tab=students&pilot=1');
 await page.setViewportSize({width:390,height:800});
 await page.locator('#passMessagePreview:visible').waitFor();
 await page.locator('[data-pass-review][data-status="open"]').waitFor();
 await page.locator('#passMessagePreview').click();
 const example=page.locator('.pr-dialog[open]');
 assert.match(await example.innerText(),/今日核對課表提醒/);
 assert.equal(await example.locator('[data-pr-student]').count(),0);
 assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.includes('.passReview.'))),false);
 if(process.env.SHOTS) await page.screenshot({path:path.join(process.env.SHOTS,'messages.png')});
 await example.getByText('核對後，老師會看到什麼？').click();
 await example.getByText('家長綁定邀請範例').click();
 assert.match(await example.innerText(),/專屬邀請連結/);
 if(process.env.SHOTS)await example.screenshot({path:path.join(process.env.SHOTS,'message-detail.png')});
 await example.getByText('關閉預覽').click();
 await page.locator('[data-tab=schedule]').first().click();
 await example.locator('[data-pr-student]').waitFor();
 assert.match(await example.innerText(),/測試生/);
 assert.doesNotMatch(await example.innerText(),/範例學生/);
 if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,'daily.png')});
 await example.getByText('稍後處理').click();
 assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.includes('.passReview.'))),true);
 await page.locator('[data-tab=students]').first().click();
 const binding=page.locator('[data-student-action]');
 await binding.getByText('3/3',{exact:false}).waitFor();
 const widths=[320,360,375,390,393,400,430,459,460,520,521,620,621,768,1200];
 const shot=async name=>{if(process.env.SHOTS) await page.screenshot({path:path.join(process.env.SHOTS,name+'.png')})};
 for(const width of widths){
   await page.setViewportSize({width,height:760});
   const overflow=await page.evaluate(()=>[...document.querySelectorAll('.teacher-roster-row,.teacher-roster-row .btn')].filter(n=>n.scrollWidth>n.clientWidth+1||n.getBoundingClientRect().right>innerWidth).map(n=>n.innerText));
   if([320,390,400].includes(width))await shot('list-'+width);
   assert.deepEqual(overflow,[],String(width));
   const rects=await page.locator('.teacher-roster-row').evaluate(r=>
     ['.roster-person','.roster-irregular','[data-pass-review]','[data-student-action]','.teacher-roster-actions']
       .map(s=>{const n=r.querySelector(s),{left,right,top,bottom}=n.getBoundingClientRect();return {left,right,top,bottom,end:left+n.scrollWidth};}));
   const [name,note,review,access,others]=rects;
   assert.ok(name.end<=review.left && note.end<=review.left && review.right<=access.left && access.right<=others.left,
     'name / review / binding overlap '+width+' '+JSON.stringify(rects));
   assert.ok(Math.max(name.top,review.top,access.top,others.top)<Math.min(name.bottom,review.bottom,access.bottom,others.bottom),
     'review and binding must stay beside the name at '+width);
 }
 await page.setViewportSize({width:360,height:740});
 await page.locator('[data-pass-review]').click();
 await example.locator('.yc-term').first().waitFor();
 assert.equal(await example.locator('.yc-term:visible').count(),2);
 assert.equal(await example.locator('.pr-lookup,.pr-full,[data-pr=finish],form:visible').count(),0);
 assert.match(await example.innerText(),/試用.*不會送出/);
 for(const text of ['木吉他','2026年9月23日','2026年10月1日','2026年11月6日','補簽到','未繳']){
   assert.ok((await example.innerText()).includes(text),text);
 }
 for(const width of [320,390]){
   await page.setViewportSize({width,height:800});
   assert.deepEqual(await example.evaluate(d=>[d,...d.querySelectorAll('.yc-term,.yc-day,.yc-paid,.prb')].filter(x=>x.scrollWidth>x.clientWidth+1).map(x=>x.className)),[]);
   await shot('review-'+width);
 }
 await example.locator('[data-issue]').click();
 await example.locator('select[name=fee]').selectOption('missing');
 const field=name=>example.locator('select[name='+name+']');
 const options=select=>select.evaluate(el=>Array.from(el.options,o=>o.value).filter(Boolean));
 const numbers=n=>Array.from({length:n},(_,i)=>String(i+1).padStart(2,'0'));
 const feeYear=field('feeYear1'),feeMonth=field('feeMonth1'),feeDay=field('feeDay1');
 const feeDate=async()=>(await Promise.all([feeYear,feeMonth,feeDay].map(el=>el.inputValue()))).join('-');
 const earlier=example.locator('[name=feeUnknown1]');
 const feeBox=example.locator('[data-kind=fee]'),lessonBox=example.locator('[data-kind=lesson]');
 assert.equal(await example.locator('input[type=date]').count(),0);
 assert.deepEqual(await options(feeYear),['2026']);
 assert.ok(await feeYear.isVisible() && await feeYear.isDisabled());
 assert.deepEqual(await options(feeMonth),numbers(12));
 assert.equal(await feeDate(),'2026--');
 assert.doesNotMatch(await feeBox.innerText(),/日期不詳|繳費日 1|累計仍差/);
 assert.match(await feeBox.innerText(),/少記幾次？/);
 assert.match(await feeBox.innerText(),/少記的是哪一天？/);
 assert.match(await feeBox.innerText(),/線上累計少記 1 次/);
 assert.match(await feeBox.innerText(),/找不到/);
 for(const width of [320,390]){
   await page.setViewportSize({width,height:800});
   await feeBox.evaluate(e=>e.scrollIntoView({block:'center'}));
   await shot('earlier-'+width);
   assert.deepEqual(await example.evaluate(d=>[d,...d.querySelectorAll('.prb-extra,.prb-undated,.prb-date')].filter(x=>x.scrollWidth>x.clientWidth+1).map(x=>x.className)),[]);
 }
 // No calendar pop-up or silently changed date when switching month.
 await feeMonth.selectOption('01');
 await feeDay.selectOption('31');
 await feeMonth.selectOption('02');
 assert.deepEqual(await options(feeDay),numbers(28));
 assert.equal(await feeDay.inputValue(),'');
 await feeMonth.selectOption('12');
 assert.deepEqual(await options(feeDay),numbers(23));
 await feeDay.selectOption('05');
 assert.equal(await feeDate(),'2026-12-05');
 await earlier.check();
 await feeBox.evaluate(e=>e.scrollIntoView({block:'center'}));
 await shot('earlier-checked');
 for(const select of [feeYear,feeMonth,feeDay])assert.ok(await select.isHidden() && await select.isDisabled());
 await example.locator('[type=submit]').click();
 assert.match(await example.innerText(),/線上累計少記 1 次/);
 assert.doesNotMatch(await example.innerText(),/日期不詳|2026.12.05/);
 await example.locator('[data-back]').click();
 await earlier.uncheck();
 assert.ok(await feeDay.isVisible() && await feeDay.isEnabled());
 assert.equal(await feeDay.evaluate(e=>e.required),true);
 assert.equal(await feeDate(),'2026-12-05');
 await field('fee').selectOption('extra');
 assert.match(await feeBox.innerText(),/多記幾次？/);
 assert.match(await feeBox.innerText(),/多記的是哪一天？/);
 assert.match(await feeBox.innerText(),/線上累計多記 1 次/);
 assert.doesNotMatch(await feeBox.innerText(),/線上累計少記/);
 await field('fee').selectOption('same');
 await field('lesson').selectOption('missing');
 assert.match(await lessonBox.innerText(),/少記幾堂/);
 assert.match(await lessonBox.innerText(),/線上累計少記 1 堂/);
 await field('lesson').selectOption('extra');
 await field('lessonCount').selectOption('2');
 assert.match(await lessonBox.innerText(),/多記幾堂課？/);
 assert.match(await lessonBox.innerText(),/線上累計多記 2 堂/);
 assert.doesNotMatch(await lessonBox.innerText(),/線上累計少記/);
 await field('lessonMonth1').selectOption('10');
 await field('lessonDay1').selectOption('01');
 await example.locator('[name=lessonUnknown2]').check();
 await lessonBox.evaluate(e=>e.scrollIntoView({block:'center'}));
 await shot('extra-two-lessons-390');
 await example.locator('[type=submit]').click();
 assert.match(await example.innerText(),/線上累計多記 2 堂/);
 assert.match(await example.innerText(),/2026.10.01/);
 assert.doesNotMatch(await example.innerText(),/2026.12.05/);
 await example.locator('[data-back]').click();
 await field('lesson').selectOption('same');
 await field('fee').selectOption('missing');
 await field('feeCount').selectOption('2');
 const pairLabels=await feeBox.locator('.prb-undated:visible').allInnerTexts();
 assert.equal(pairLabels.length,2);
 for(const label of pairLabels){
   assert.match(label,/線上累計少記 2 次/);
   assert.match(label,/找不到/);
 }
 await feeMonth.selectOption('11');
 assert.deepEqual(await options(feeDay),numbers(30));
 await feeDay.selectOption('25');
 await example.locator('[name=feeUnknown2]').check();
 await feeBox.evaluate(e=>e.scrollIntoView({block:'center'}));
 await shot('earlier-pair');
 assert.ok(await feeDay.isVisible() && await example.locator('[name=feeDay2]').isHidden());
 assert.doesNotMatch(await feeBox.innerText(),/日期不詳|第 1 次|第 2 次/);
 await example.locator('[name=feeCount]').selectOption('1');
 assert.equal(await feeDate(),'2026-11-25');
 await example.locator('textarea').fill('實體證已蓋章');
 await shot('report-390');
 await example.locator('[type=submit]').click();
 assert.match(await example.innerText(),/學費順移試算/);
 assert.match(await example.innerText(),/2026.11.25/);
 await example.locator('[data-simulate]').click();
 assert.match(await example.innerText(),/模擬核准完成/);
 await example.locator('[data-back]').click();
 assert.equal(await feeDate(),'2026-11-25');
 await example.locator('[data-cancel]').click();
 await example.locator('[data-forgot]').click();
 assert.match(await example.innerText(),/暫緩核對/);
 await example.locator('[data-end]').click();
 await page.locator('[data-pass-review]').click();
 await example.locator('[data-ok]').click();
 assert.match(await example.innerText(),/模擬完成/);
 await example.locator('[data-end]').click();
 assert.deepEqual(await page.evaluate(()=>[...new Set(window.reviewActions)].sort()),['detail','list']);
 await page.setViewportSize({width:360,height:740});
 await binding.click();
 await page.locator('.binding-row').first().waitFor();
 assert.equal(await page.locator('.binding-row').count(),3);
 await shot('access');
 await page.locator('[data-binding="ask-remove"]').last().click();
 await page.locator('[data-binding="remove"]').waitFor();
 assert.match(await page.locator('.binding-sheet').innerText(),/BA1202/);
 assert.equal(await page.evaluate(()=>window.removed),undefined);
 await shot('remove');
 await page.locator('[data-binding="remove"]').click();
 await binding.getByText('2/3',{exact:false}).waitFor({state:'attached'});
 assert.equal(await page.evaluate(()=>window.removed.key),'id2');
 const action=name=>page.locator('[data-binding="'+name+'"]');
 const act=async name=>action(name).click();
 await action('invite').waitFor();
 assert.equal(await page.locator('.binding-row small').count(),0);
 await page.waitForFunction(()=>document.getElementById('portalToast').getBoundingClientRect().bottom < document.querySelector('.binding-sheet').getBoundingClientRect().top);
 await shot('add');
 await act('invite');
 const original=await page.locator('#bindingLink').inputValue();
 assert.ok(original.endsWith('#'+'a'.repeat(64)));
 await shot('link');
 await act('reload');
 await action('reopen').waitFor();
 assert.equal(await action('invite').count(),0);
 await shot('pending');
 await act('reopen');
 assert.equal(await page.locator('#bindingLink').inputValue(),original);
 await act('reload');
 await act('ask-replace');
 assert.match(await page.locator('.binding-sheet').innerText(),/舊連結將立即失效/);
 await shot('swap');
 await act('replace');
 assert.ok((await page.locator('#bindingLink').inputValue()).endsWith('#'+'b'.repeat(64)));
 await act('reload');
 await act('ask-cancel');
 assert.match(await page.locator('.binding-sheet').innerText(),/只有這條連結會失效/);
 assert.equal(await page.evaluate(()=>window.cancelled),undefined);
 await act('cancel');
 await action('invite').waitFor();
 assert.equal(await page.evaluate(()=>window.cancelled.key),'b');
 assert.equal(await page.locator('.binding-row').count(),2);
 await page.reload();
 await page.locator('[data-view-history]').click();
 await page.locator('.yc-term').first().waitFor();
 assert.equal(await page.locator('.yc-term').count(),2);
 assert.match(await page.locator('.yc-term').last().innerText(),/簽到/);
 assert.equal(await page.locator('.yc-sig').allTextContents().then(v=>v.filter(t=>t==='簽到').length),1);
 assert.match(await page.locator('.yc-progress').last().innerText(),/1\/4/);
 assert.equal(await page.locator('.yc-paid time').getAttribute('datetime'),'2026-12-11');
 assert.match(await page.locator('.yc-pending').innerText(),/待確認/);
 const query=await page.evaluate(()=>window.lastHistory);
 assert.equal(query.studentPass,true);assert.equal(query.includeTuitionPayment,false);
 assert.equal(await page.locator('[data-pay-tuition]').count(),0);
 await shot('pass');
 await page.locator('.pass-records summary').click();
 await page.locator('.fee-history').first().waitFor();
 assert.equal(await page.locator('.fee-history').count(),2);
 await page.locator('[data-history-subject]').selectOption('p');
 assert.match(await page.locator('.yc-mark').innerText(),/未繳費/);
 assert.equal(await page.locator('[data-pay-tuition]').count(),0);
 await page.locator('[data-history-toggle]').click();
 await page.locator('[data-history-form] input').fill('2026-08-03');
 await page.locator('[data-history-form] button').click();
 await page.waitForFunction(()=>lastHistory.fromDate==='2026-08-03');
 await page.locator('#backToRoster').click();
 await binding.waitFor();
 assert.equal(await page.locator('.yc-term').count(),0);
 assert.deepEqual(errors,[]);
 const liveURL='https://portal.test/teacher-course-portal.html?tab=students&pilot=1&live=1';
 const reviewButton=page.locator('[data-pass-review]');
 await page.goto(liveURL+'&preview=1');
 await reviewButton.click();
 await example.getByText('核對無誤，模擬送出').click();
 await example.locator('[data-end]').click();
 assert.deepEqual(await page.evaluate(()=>window.reports),[]);
 await page.goto(liveURL);
 await page.setViewportSize({width:390,height:840});
 await reviewButton.click();
 await example.locator('[data-issue]').click();
 await field('fee').selectOption('missing');
 await field('feeMonth1').selectOption('11');
 await field('feeDay1').selectOption('25');
 await field('lesson').selectOption('missing');
 await field('lessonMonth1').selectOption('12');
 await field('lessonDay1').selectOption('16');
 await shot('live-submit');
 const send=()=>example.locator('[type=submit]').click();
 await send();
 await example.getByText('等待教室審核').waitFor();
 await shot('live-pending');
 assert.equal(await example.locator('[data-pr=invite]').count(),0);
 const [report]=await page.evaluate(()=>window.reports);
 assert.equal(report.studentId,'student');
 assert.equal(report.historyKey,'fixture-key');
 assert.equal(report.subjectId,'g');
 assert.equal(report.confirmed,true);
 assert.deepEqual(report.fee,{type:'missing',dates:['2026-11-25'],unknown:0});
 assert.deepEqual(report.lesson,{type:'missing',dates:['2026-12-16'],unknown:0});
 const closeReview=()=>example.locator('.pr-close').click();
 await closeReview();
 await reviewButton.click();
 await example.locator('[data-pr=reload]').waitFor();
 assert.equal(await example.locator('[data-ok],[type=submit]').count(),0);
 await closeReview();
 await page.locator('[data-tab=schedule]').first().click();
 await page.evaluate(()=>{
   Object.assign(window.reviewState,{status:'done',version:2,canInvite:true});
   window.reviewState.requests[0].status='approved';
   document.dispatchEvent(new Event('visibilitychange'));
 });
 const notice=page.locator('.pr-results:visible');
 await notice.getByText('邀請家長綁定').waitFor();
 assert.match(await notice.innerText(),/核對已通過/);
 await page.locator('[data-tab=students]').first().click();
 await notice.getByText('邀請家長綁定').waitFor();
 await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
 await shot('live-approved');
 await reviewButton.click();
 await example.locator('[data-pr=invite]').waitFor();
 assert.match(await example.innerText(),/2026年11月25日/);
 assert.match(await example.innerText(),/2026年12月16日/);
 await shot('live-after');
 await closeReview();
 await notice.getByText('邀請家長綁定').click();
 await action('invite').waitFor();
 assert.equal(await page.evaluate(()=>window.invites),undefined);
 assert.match(await page.locator('.binding-sheet').innerText(),/48 小時/);
 await shot('live-binding');
 await act('invite');
 await page.locator('#bindingLink').waitFor();
 assert.match(await page.locator('.binding-sheet').innerText(),/48 小時.*限用一次/);
 assert.match(await page.locator('#bindingLink').inputValue(),/student-binding-invite/);
 await page.goto(liveURL);
 await reviewButton.click();
 await example.locator('[data-forgot]').click();
 await example.getByText('已記錄未帶證').waitFor();
 await closeReview();
 await reviewButton.click();
 await example.locator('[data-ok]').click();
 await example.getByText('等待教室審核').waitFor();
 const [same]=await page.evaluate(()=>window.reports);
 assert.equal(same.subjectId,'');
 assert.equal(same.fee.type,'same');
 assert.equal(same.lesson.type,'same');
 await closeReview();
 await page.evaluate(()=>{
   Object.assign(window.reviewState,{status:'returned',version:3});
   Object.assign(window.reviewState.requests[0],{status:'returned',reason:'請再核對實體章'});
   window.dispatchEvent(new Event('focus'));
 });
 await notice.getByText('查看退回原因').click();
 await example.getByText('請再核對實體章').waitFor();
 await example.locator('[data-issue]').click();
 await field('fee').selectOption('missing');
 await earlier.check();
 await send();
 await example.getByText('等待教室審核').waitFor();
 const revised=await page.evaluate(()=>window.reports[1]);
 assert.deepEqual(revised.fee,{type:'missing',dates:[],unknown:1});
 assert.equal(revised.version,3);
 assert.deepEqual(errors,[]);
 console.log('Live fixture: no preview writes, pending until reviewed, returned, corrected, approved, in-app notification, approved binding.');
 console.log('Teacher mobile: inline roster fits '+widths.length+' widths, 3 distinct accounts, confirmation, shared read-only tuition and attendance, subject, date and return passed.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
