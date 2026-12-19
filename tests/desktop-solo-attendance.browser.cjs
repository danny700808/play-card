'use strict';
// Browser integration with the actual desktop form and a local callable fixture.
// No credentials, hosted assets or live student records are used.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const read = file => fs.readFileSync(path.join(root,file),'utf8');
const shots = process.env.SOLO_DESKTOP_SHOTS;
const names = [process.env.SOLO_MEMBER_A || '學生甲',process.env.SOLO_MEMBER_B || '學生乙'];
(async function(){
  const browser = await chromium.launch({executablePath:process.env.EDGE_TEST_PATH,headless:true});
  const errors=[];
  try{
    const page=await browser.newPage({viewport:{width:1440,height:1150},locale:'zh-TW',timezoneId:'Asia/Taipei'});
    page.setDefaultTimeout(12000);
    page.on('pageerror',error=>errors.push(error.message));
    page.on('dialog',dialog=>dialog.accept());
    await page.clock.setFixedTime(new Date('2026-12-19T16:00:00+08:00'));
    await page.route('**/*',route=>route.request().url()==='https://desktop.test/'?
      route.fulfill({contentType:'text/html; charset=utf-8',body:'<!DOCTYPE html><meta charset="utf-8"><style>'+read('course-scheduler.css')+'</style><body class="course-inline-body">'+read('operations-course-inline-template.html')+'</body>'}):route.abort());
    await page.goto('https://desktop.test/');
    for(const file of ['course-lesson-units.js','course-scheduler-data.js'])await page.addScriptTag({content:read(file)});
    await page.evaluate(names=>{
      const date='2026-12-19',ids=['first','second'],student={id:'pair',name:names.join('－'),memberIds:ids,memberNames:names};
      const event={id:'both',type:'fixed',teacherId:'teacher',roomId:'room',date,startTime:'16:00',durationMinutes:60,
        studentIds:['pair'],subjectId:'subject',status:'scheduled',tuitionPeriodId:'period'};
      const plan={id:'plan',name:'雙人班',amount:3600,lessonCount:4,splitType:'ratio',splitValue:.6,subjectId:'subject'};
      const period={id:'period',studentId:'pair',teacherId:'teacher',subjectId:'subject',planId:'plan',lessonCount:4,usedCount:3,
        periodNo:1,expectedAmount:3600,planSnapshot:plan};
      const attendance=['2026-11-28','2026-12-05','2026-12-12'].map((date,i)=>({id:'prior'+i,periodId:'period',
        studentId:'pair',teacherId:'teacher',date,status:'attended',deducted:true,lessonNo:i+1}));
      const payload={rooms:[{id:'room',name:'第一教室'}],subjects:[{id:'subject',name:'小提琴'}],teachers:[{id:'teacher',name:'示範老師',subjectIds:['subject']}],
        students:[student],tuitionPeriods:[period],attendance,events:[event],feePlans:[plan]};
      for (const name of ['第二教室','第三教室','第四教室','第五教室'])payload.rooms.push({id:name,name});
      window.__YOUZI_COURSE_SCHEDULER_TEST__=true;
      window.__YOUZI_COURSE_INLINE_MODE__=true;
      window.__YOUZI_COURSE_INLINE_BOOTSTRAP_STATE__=window.YouziCoursePreviewData.buildState(payload,date);
      window.calls=[];
      window.APP_CONFIG={FIREBASE_CONFIG:{projectId:'test'}};
      window.YouziOperationsManagerAuth={ensureManagerAuth:async()=>({ok:true})};
      window.previewEnabled=true;
      let solo=null;
      window.firebase={apps:[{}],auth:()=>({onAuthStateChanged(){}}),initializeApp(){},app:()=>({functions:region=>({httpsCallable:name=>async data=>{
        if(region!=='asia-east1'||name!=='coursePortalAdminSetAttendanceTaiwan')return {data:{ok:true}};
        window.calls.push(data);
        if(data.action==='refresh'){
          const term=solo?{...period,soloBaseExpectedAmount:3600,soloLessons:[{...solo,date}],expectedAmount:3400,usedCount:4}:period;
          const records=solo?[...attendance,{...attendance[0],id:'single',eventId:'both',lessonNo:4,date,soloLesson:solo}]:attendance;
          return {data:{ok:true,studentIds:['pair'],payrollScopes:[],tuitionPeriods:[term],attendance:records}};
        }
        const selected=data.soloLesson?{...data.soloLesson,memberName:names[ids.indexOf(data.soloLesson.memberId)],originalAmount:900}:null;
        if(data.attendancePreview)return {data:{ok:true,attendancePreview:true,soloLesson:window.previewEnabled?selected:null}};
        solo=selected;
        return {data:{ok:true,soloLesson:solo}};
      }})})};
    },names);
    await page.addScriptTag({content:read('operations-course-inline-runtime.js')});
    assert.deepEqual(errors,[]);
    const modal=page.locator('#eventModal .modal'),card=page.locator('button[data-event-id="both"]');
    const snap=async name=>{if(shots)await modal.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});};
    await card.click();
    await snap('desktop-entry');
    await modal.getByRole('button',{name:'本堂單人簽到'}).click();
    await modal.locator('input[type=radio][value=first]').check();
    await modal.locator('input[name=amount]').fill('700');
    await snap('desktop-choose');
    assert.equal(await page.evaluate(()=>calls.length),0);
    await modal.getByRole('button',{name:'確認單人簽到'}).click();
    await page.waitForFunction(()=>window.YouziCourseSchedulerTest.snapshot().tuitionPeriods[0].expectedAmount===3400);
    const calls=await page.evaluate(()=>window.calls);
    assert.equal(calls.length,3);
    assert.equal(calls[0].attendancePreview,true);
    assert.equal(calls[1].attendancePreview,false);
    assert.deepEqual(calls[1].soloLesson,{memberId:'first',amount:700});
    assert.equal(calls[2].action,'refresh');
    assert.equal(await card.locator('.event-main').textContent(),names[0]);
    assert.equal(await card.locator('.event-top b').textContent(),'✓');
    assert.match(await card.textContent(),/本堂單人.*小提琴/);
    assert.equal((await card.textContent()).includes(names[1]),false);
    if(shots){
      await page.locator('.toast').first().waitFor({state:'hidden'});
      await card.screenshot({path:path.join(shots,'desktop-card.png'),animations:'disabled'});
    }
    await card.click();
    assert.equal(await modal.locator('.solo-lesson-note').count(),1);
    assert((await modal.locator('#eventModalTitle').textContent()).includes(names[1]));
    assert((await modal.locator('.solo-lesson-note').textContent()).includes(names[0]));
    assert.match(await modal.locator('.lesson-slot.solo').textContent(),/700/);
    assert.match(await modal.locator('.solo-payment').textContent(),/3,400/);
    assert.equal(await modal.locator('[data-attendance=attended]').isVisible(),false);
    await snap('desktop-signed');
    const duration=await modal.locator('.lesson-slot').count();
    assert.equal(duration,4);
    await modal.locator('[data-attendance=scheduled]').click();
    await page.waitForFunction(()=>window.YouziCourseSchedulerTest.snapshot().tuitionPeriods[0].expectedAmount===3600);
    assert.equal((await card.textContent()).includes('單人'),false);
    await card.click();
    assert.equal(await modal.locator('.solo-lesson-note').count(),0);
    await page.evaluate(()=>{window.previewEnabled=false;});
    await modal.getByRole('button',{name:'本堂單人簽到'}).click();
    await modal.locator('input[type=radio][value=second]').check();
    await modal.locator('input[name=amount]').fill('700');
    await modal.getByRole('button',{name:'確認單人簽到'}).click();
    await page.waitForFunction(()=>document.body.innerText.includes('無法核對單人簽到'));
    assert.equal(await page.evaluate(()=>window.calls.length),6);
    assert.equal(await page.evaluate(()=>window.calls[5].attendancePreview),true);
    assert.deepEqual(errors,[]);
    console.log('Desktop solo attendance, 4th lesson charge, refreshed notes, cancellation and preview refusal passed.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
