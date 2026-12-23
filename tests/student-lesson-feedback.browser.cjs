'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const dir=process.env.LESSON_DEMO_DIR;
const id='a'.repeat(64),base='https://portal.test';
const mock={id,version:1,studentName:'小安',subjectName:'木吉他',startTime:'14:00',endTime:'15:00',
  date:'2026-12-16',attended:true,answer:'',status:'signed',resultText:''};
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.EDGE_TEST_PATH||undefined});
 try{
 const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:2,hasTouch:true,isMobile:true,locale:'zh-TW',timezoneId:'Asia/Taipei',serviceWorkers:'block'});
 page.setDefaultTimeout(4500);
 const errors=[],sent=[];let row={...mock};
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>{
   const u=new URL(route.request().url()),name=path.basename(u.pathname);
   if(['config.js','course-portal-common.js','firebase-app-compat.js','firebase-functions-compat.js'].includes(name))return route.fulfill({body:'/* offline */',contentType:'text/javascript'});
   const file=path.join(process.cwd(),name);
   if(u.origin!==base||!fs.existsSync(file)||route.request().method()!=='GET')return route.abort();
   return route.fulfill({path:file});
 });
 await page.exposeFunction('fake',async(name,input)=>{
   if(name==='coursePortalStudentData'&&input.section==='overview')return {selectedStudentId:input.studentId||'s',students:[{id:'s',name:'小安',accessStatus:'active'},{id:'z',name:'小樂',accessStatus:'active'}],
     bindings:[{studentId:'s',hideRental:false}],teachers:[{teacherId:'t',teacherName:'黃銘廷'}],upcoming:[],periods:[],attendance:[],contactBook:[],tuitionPayment:{requests:[]}};
   if(name==='coursePortalStudentData'&&input.section==='attendanceFeedback'){
     assert.equal(input.studentId,'s');
     if(input.action==='list')return {enabled:true,rows:[row]};
     assert.equal(input.action,'report');assert.equal(input.id,id);assert.equal(input.version,row.version);
     sent.push(input.answer);row={...row,status:'pending',version:row.version+1,answer:input.answer};
     return {ok:true,row};
   }
   if(name==='coursePortalLessonHistory')return {
     lessonFeedback:input.studentId==='s',subjects:[{id:'g',name:'木吉他'}],
     periods:[{studentId:input.studentId,teacherId:'t',subjectId:'g',subjectName:'木吉他',teacherName:'黃銘廷',id:'p',periodNo:1,startDate:'2026-12-16',lessonCount:4,usedCount:row.attended?1:0,expectedAmount:2800,paidAmount:2800,outstandingAmount:0,transactions:[{type:'payment',date:'2026-12-16',amount:2800}]}],
     lessons:row.attended?[{date:'2026-12-16',periodId:'p',status:'attended'}]:[],tuitionPayment:{requests:[]}};
   throw Error('unexpected call '+name);
 });
 await page.addInitScript(()=>{window.CoursePortal={escapeHtml:s=>String(s||''),money:n=>'$'+n,installAuth(){},exchangeAccess:async()=> 'local-test',isSessionAuthError:()=>false,toast(){},setSession(){},loading(){},call:(name,query)=>window.fake(name,query)};});
 const host=page.locator('#studentLessonFeedback');
 const shot=async name=>{
    await page.evaluate(()=>document.fonts.ready);
    await host.evaluate(e=>e.scrollIntoView({block:'center'}));
    await page.waitForTimeout(220);
    assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
    if(dir)await page.screenshot({animations:'disabled',path:path.join(dir,'parent-'+name+'.png')});
 };
 const address=base+'/student-course-portal.html?studentId=s&feedback='+id;
 await page.goto(address);
 const send=host.getByRole('button',{name:'送出給授課老師'});
 await send.waitFor();assert(await send.isDisabled());
 assert.equal(await host.locator('[aria-pressed]').count(),2);
 await shot('choices');
 await host.getByText('這天沒上課').click();assert(await send.isEnabled());await shot('chosen');
 await send.click();await host.getByText('已回報給授課老師').waitFor();assert.deepEqual(sent,['absent']);
 await shot('pending');
 row={...row,status:'reviewing'};
 await host.getByText('查看最新進度').click();await host.getByText('已送交教室審核').waitFor();await shot('reviewing');
 row={...row,version:3,status:'resolved',resultText:'已更正為沒上課，這堂課的簽到已取消。',attended:false};
 await host.getByText('查看最新進度').click();await host.getByText(row.resultText).waitFor();
 await shot('cancelled');assert.equal(await page.locator('.yc-day time').count(),0);
 await host.getByText('這天有上課').click();await send.click();
 await host.getByText('已回報給授課老師').waitFor();assert.deepEqual(sent,['absent','present']);
 row={...row,status:'resolved',version:5,resultText:'已更正為有上課，已完成簽到。',attended:true};
 await page.goto(address);await host.getByText(row.resultText).waitFor();await shot('restored');
 row={...row,resultText:'老師已核對，確認這天有上課，保留原簽到紀錄。'};
 await page.goto(address);await host.getByText(row.resultText).waitFor();await shot('confirmed');
 await page.setViewportSize({width:320,height:690});
 assert(await page.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
 await page.selectOption('#studentSelect','z');await page.locator('#studentCourseHistory .yc-term').first().waitFor();
 assert(await host.isHidden());assert.equal(await host.innerText(),'');
 assert.deepEqual(errors,[]);
 console.log('2 choices, report, pending, supervisor review, correction, restoration, confirmation, narrow viewport, account switch OK');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
