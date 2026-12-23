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
  window.actions=[];
  const single=new URLSearchParams(location.search).has('single');
  window.state={status:'open',version:0,canInvite:false,bound:single,requests:[]};
  const teacher={id:'t',name:'測試老師'},student={id:'student',name:single?'測試生':'小安',subjectIds:['g']};
  const row=()=>({teacherId:teacher.id,studentId:student.id,studentName:student.name,...window.state});
  const history=()=>{
    const done=window.state.status==='done';
    return {
      subjects:[{id:'g',name:'木吉他'}],reviewFrom:'2026-06-23',reviewThrough:'2026-12-23',
      periods:[{id:'p',studentId:student.id,teacherId:teacher.id,subjectId:'g',subjectName:'木吉他',
        expectedAmount:2800,paidAmount:single?0:2800,outstandingAmount:single?2800:0,paymentState:single?'pending_review':'',
        lessonCount:4,usedCount:(single?0:2)+(done?1:0),
        periodNo:1,startDate:'2026-06-01',transactions:single?[]:[{date:'2026-06-23',amount:2800}]}],
      lessons:[...(single?[]:['2026-06-23','2026-06-30']),...(done?['2026-06-08']:[])].map(date=>({
        status:'attended',date,periodId:'p',passRestored:date==='2026-06-08'}))
    };
  };
  window.approve=()=>{
    window.state.requests[0].status='approved';
    Object.assign(window.state,{status:'done',version:2,canInvite:true});
    window.dispatchEvent(new Event('focus'));
  };
  window.firebase={apps:[{}],app:()=>({functions:()=>({httpsCallable:name=>async q=>{
    if(name.startsWith('coursePortalClassClosures'))return {data:{closures:[]}};
    if(name.startsWith('coursePortalLessonHistory')){
      window.actions.push('history');
      return {data:history()};
    }
    if(name.startsWith('coursePortalTeacherData')){
      if(q.attendanceFeedback)return {data:{enabled:true,rows:[]}};
      if(q.studentBindings){
        if(q.action)window.actions.push('binding:'+q.action);
        return {data:{limit:3,counts:[{id:'student',pending:false,count:0}]}};
      }
      if(q.passReview){
        const meta={today:'2026-12-23',enabled:true,reminders:false,readOnly:false};
        window.actions.push(q.action);
        if(q.action==='list')return {data:{...meta,rows:[row()]}};
        if(q.action==='detail')return {data:{...meta,row:row(),history:history(),historyKey:'h'}};
        if(q.action==='report'){
          Object.assign(window.state,{status:'pending',version:1,checked:true,
            requests:[{kind:'report',subjectName:'木吉他',status:'pending',fee:q.fee,lesson:q.lesson,note:q.note}]});
          return {data:{...meta,row:row()}};
        }
        throw Error('unexpected write');
      }
      return {data:{teacher,teacherPassToolsVersion:1,passReviewEnabled:true,passReviewLive:true,
        passReviewReadOnly:false,roster:[student],weekStart:q.weekStart,events:[],rooms:[],subjects:[],irregularCourses:[],stoppedCourses:[]}};
    }
    return {data:{}};
  }})})};
 });
 const dialog=page.locator('dialog.pr-dialog[open]'),roster=page.locator('[data-pass-review]');
 const passDate='.yc-day time[datetime="2026-06-08"]';
 const shot=async label=>{
   if(!process.env.SHOTS)return;
   const dir=path.join(process.env.SHOTS,'june8');
   fs.mkdirSync(dir,{recursive:true});
   await page.screenshot({path:path.join(dir,'teacher-'+label+'.png')});
 };
 const submit=async(single=false)=>{
   await page.goto('https://portal.test/teacher-course-portal.html?tab=students'+(single?'&single=1':''));
   await roster.click();
   await dialog.locator('[data-issue]').click();
   for(const [key,val] of [['lesson','missing'],['lessonMonth1','06'],['lessonDay1','08']])
     await dialog.locator('[name='+key+']').selectOption(val);
   if(!single)await dialog.locator('textarea').fill('實體證有蓋章');
   await dialog.locator('[type=submit]').click();
   await dialog.locator('[data-pr=reload]').waitFor();
   assert.match(await dialog.innerText(),/尚未寫入/);
   assert.match(await dialog.innerText(),/少記 1 堂（6\/8）/);
   assert.equal(await dialog.locator(passDate+',[data-pr=invite],[data-ok],[type=submit]').count(),0);
   assert.match(await dialog.locator('.yc-progress').innerText(),single?/0\/4/:/2\/4/);
 };
 await page.setViewportSize({width:360,height:780});
 await submit();
 await shot('pending');
 await page.evaluate(()=>window.approve());
 await dialog.locator('[data-pr=invite]').waitFor();
 assert.match(await dialog.innerText(),/核對已通過/);
 assert.doesNotMatch(await dialog.innerText(),/少記|送審|實體證有蓋章|尚未寫入/);
 const dates=host=>host.locator('.yc-day time').evaluateAll(nodes=>nodes.map(t=>t.dateTime));
 const expected=['2026-06-08','2026-06-23','2026-06-30'];
 assert.deepEqual(await dates(dialog),expected);
 assert.equal(await dialog.locator('.yc-sig').first().innerText(),'核對補登');
 assert.match(await dialog.locator('.yc-progress').innerText(),/3\/4/);
 assert.equal(await dialog.locator('.pr-sent,form,details').count(),0);
 await shot('approved');
 await page.setViewportSize({width:320,height:730});
 assert.deepEqual(await dialog.evaluate(d=>[d,...d.querySelectorAll('.yc-term,.yc-sig,.yc-day,.yc-paid,.prb-card')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className)),[]);
 await shot('approved-320');
 await dialog.locator('.pr-close').click();
 await page.locator('.pr-results:visible').getByText('查看上課證').click();
 await dialog.locator(passDate).waitFor();
 assert.equal(await page.evaluate(()=>window.actions.includes('binding:invite')),false);
 await dialog.locator('.pr-close').click();
 await submit();
 await dialog.locator('.pr-close').click();
 await page.locator('[data-view-history]').click();
 const history=page.locator('#teacherHistoryPanel');
 await history.locator('.yc-term').waitFor();
 assert.equal(await history.locator(passDate).count(),0);
 await page.evaluate(()=>window.approve());
 await history.locator(passDate).waitFor();
 assert.deepEqual(await dates(history),expected);
 assert.match(await history.locator('.yc-progress').innerText(),/3\/4/);
 assert.equal(await page.evaluate(()=>window.actions.filter(x=>x==='report').length),1);
 await page.setViewportSize({width:390,height:844});
 await submit(true);
 assert.match(await dialog.innerText(),/匯款待確認/);
 await shot('june8-pending');
 await page.evaluate(()=>window.approve());
 await dialog.locator(passDate).waitFor();
 assert.equal(await dialog.locator('[data-pr=invite],.pr-sent').count(),0);
 assert.match(await dialog.innerText(),/核對已通過 · 已綁定/);
 assert.match(await dialog.innerText(),/匯款待確認/);
 assert.match(await dialog.locator('.yc-progress').innerText(),/1\/4/);
 assert.deepEqual(await dates(dialog),['2026-06-08']);
 await shot('june8-approved');
 await page.setViewportSize({width:320,height:730});
 await shot('june8-approved-320');
 assert.deepEqual(errors,[]);
 console.log('PASS on-screen approval, refreshed history, pending ledger unchanged, no automatic invite, 6/8 shown once at 320 and 360px');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
