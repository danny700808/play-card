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
  const query=new URLSearchParams(location.search);
  window.calls=[];
  window.feedback={id:'a'.repeat(64),version:4,studentName:'小安',subjectName:'木吉他',date:'2026-12-16',
    startTime:'14:00',endTime:'15:00',eventId:'one',courseId:'c',attended:true,answer:'absent',
    status:'pending',reportedAtText:'2026/12/23 19:30',resultText:''};
  window.firebase={apps:[{}],app:()=>({functions:()=>({httpsCallable:name=>async q=>{
    if(name.startsWith('coursePortalClassClosures'))return {data:{closures:[]}};
    if(name.startsWith('coursePortalTeacherData')){
      if(q.attendanceFeedback){
        window.calls.push(q);
        if(window.fail)throw Error('fixture');
        if(q.action==='list')return {data:{enabled:true,rows:[{...window.feedback}]}};
        if(q.action==='confirm'&&q.version===4&&q.id==='a'.repeat(64)){
          await new Promise(r=>setTimeout(r,150));
          Object.assign(window.feedback,{status:'resolved',resultText:'老師已核對，確認這天有上課，保留原簽到紀錄。',version:5});
          return {data:{ok:true,row:{...window.feedback}}};
        }
        throw Error('unexpected action');
      }
      if(q.passReview)return {data:{enabled:true,readOnly:query.has('preview'),rows:[],reminders:false}};
      const lesson={id:'lesson',own:true,sourceId:'one',fixedCourseId:'c',teacherId:'t',type:'course',date:window.feedback.date,
        subjectName:'木吉他',studentIds:['s'],studentNames:['小安'],startTime:'14:00',endTime:'15:00',
        status:window.feedback.attended?'attended':'scheduled'};
      return {data:{teacher:{id:'t',name:'示範老師'},teacherPassToolsVersion:1,passReviewEnabled:!query.has('paused')&&!window.revoked,
        passReviewReadOnly:query.has('preview'),passReviewLive:!query.has('other'),weekStart:q.weekStart,
        events:window.ambiguous?[lesson,{...lesson,id:'other'}]:[lesson],rooms:[],subjects:[],roster:[],irregularCourses:[],stoppedCourses:[]}};
    }
    return {data:{}};
  }})})};
 });
 const base='https://portal.test/teacher-course-portal.html?tab=schedule&feedback='+'a'.repeat(64);
 const host=page.locator('#teacherAttendanceFeedback'),action=a=>host.locator('[data-feedback-action='+a+']');
 const snap=async label=>{
   await page.evaluate(()=>{document.getElementById('teacherAttendanceFeedback').scrollIntoView({block:'center'});});
   await page.waitForTimeout(300);
   if(process.env.SHOTS){
     const dir=path.join(process.env.SHOTS,'family2');
     fs.mkdirSync(dir,{recursive:true});
     await page.screenshot({path:path.join(dir,'teacher-'+label+'.png')});
   }
 };
 for(const mode of ['preview','paused','other']){
   await page.goto(base+'&'+mode);
   await page.locator('#weekGrid[data-week]').waitFor();
   await page.waitForTimeout(150);
   assert.equal(await page.evaluate(()=>!!window.TeacherAttendanceFeedback||!!window.calls.length),false);
   assert.equal(await host.isVisible(),false);
 }
 await page.goto(base);
 await action('locate').waitFor();
 await page.waitForFunction(()=>document.activeElement.dataset.feedbackId==='a'.repeat(64));
 await snap('pending');
 await action('ask').click();
 await action('confirm').waitFor();
 await snap('confirm');
 await action('cancel').click();
 assert.equal(await page.evaluate(()=>window.calls.filter(q=>q.action!=='list').length),0);
 await action('locate').click();
 await page.locator('[data-quick-cancel-attendance]').waitFor();
 assert.equal(await page.locator('#scheduleDate').inputValue(),'2026-12-16');
 await page.locator('#closeTeacherQuick').click();
 await action('ask').click();
 await action('confirm').evaluate(b=>{b.click();b.click();});
 await host.locator('.tf-resolved').waitFor();
 await snap('resolved');
 assert.deepEqual(await page.evaluate(()=>window.calls.filter(q=>q.action!=='list')),[{sessionToken:'fixture',attendanceFeedback:true,action:'confirm',id:'a'.repeat(64),version:4}]);
 await page.evaluate(()=>{Object.assign(window.feedback,{status:'reviewing',resultText:''});});
 await action('reload').click();
 await host.locator('.tf-reviewing').waitFor();
 assert.equal(await host.locator('article button').count(),0);
 await snap('reviewing');
 await page.evaluate(()=>{Object.assign(window.feedback,{status:'resolved',attended:false,resultText:'已更正為沒上課，這堂課的簽到已取消。'});});
 await page.locator('#todayWeek').click();
 await page.waitForFunction(()=>document.getElementById('scheduleDate').value!=='2026-12-16');
 await action('reload').click();
 await host.locator('.tf-resolved').waitFor();
 await snap('cancelled');
 await page.evaluate(()=>{Object.assign(window.feedback,{status:'pending',resultText:'',attended:false,answer:'present'});window.ambiguous=true;});
 await action('reload').click();await action('locate').click();
 await host.locator('.tf-warning').waitFor();
 assert.equal(await page.locator('#teacherQuickBackdrop').isVisible(),false);
 await page.evaluate(()=>{window.ambiguous=false;});
 await action('locate').click();
 await page.locator('[data-quick-late]').waitFor();
 await page.locator('#closeTeacherQuick').click();
 await page.evaluate(()=>{window.fail=true;});
 await action('ask').click();
 await action('confirm').click();
 await host.locator('.tf-warning').waitFor();
 assert.equal(await host.locator('article button').count(),0);
 await action('reload').click();
 await host.getByText(/回報更新失敗/).waitFor();
 await page.evaluate(()=>{window.fail=false;});
 await action('reload').click();await action('locate').waitFor();
 await page.setViewportSize({width:320,height:680});
 assert.equal(await host.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
 await page.evaluate(()=>{window.revoked=true;});
 await action('locate').click();
 await host.waitFor({state:'hidden'});
 assert.deepEqual(errors,[]);
 console.log('PASS teacher feedback mobile, deep link, read-only, cross-day, late, version, retry, revoke');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
