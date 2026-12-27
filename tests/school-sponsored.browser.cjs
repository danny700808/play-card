'use strict';
// Use an isolated page and mock the course backend. No deployed site or user profile is used.
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const source=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.EDGE_TEST_PATH,headless:true});
  const errors=[];
  try{
    const page=await browser.newPage({viewport:{width:1430,height:1000},locale:'zh-TW',timezoneId:'Asia/Taipei',serviceWorkers:'block'});
    page.setDefaultTimeout(4500);
    page.on('pageerror',error=>errors.push(error.message));
    page.on('dialog',async dialog=>{
      if(dialog.type()==='confirm'&&dialog.message().includes('招待'))return dialog.accept();
      errors.push('Unexpected prompt: '+dialog.message());await dialog.dismiss();
    });
    await page.clock.setFixedTime(new Date('2026-12-26T14:00:00+08:00'));
    await page.route('**/*',route=>route.request().url()==='https://desktop.test/'?
      route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><meta name="viewport" content="width=device-width"><body><div id="host"></div></body>'}):route.abort());
    await page.goto('https://desktop.test/');
    for(const file of ['course-lesson-units.js','course-scheduler-data.js'])await page.addScriptTag({content:source(file)});
    const loader=source('operations-course-inline.js');
    await page.addScriptTag({content:'(function(global){'+loader.slice(loader.indexOf('  function createDocumentFacade('),loader.indexOf('  function showLoading('))+
      loader.slice(loader.indexOf('  function inlineOverrides('),loader.indexOf('  async function loadTemplate('))+'window.makeFacade=createDocumentFacade;window.styleOverrides=inlineOverrides;})(window);'});
    await page.evaluate(({template,style})=>{
      const root=document.querySelector('#host').attachShadow({mode:'open'});
      root.innerHTML='<style>'+style+window.styleOverrides()+'</style><div class="course-inline-body">'+template+'</div>';
      window.__YOUZI_COURSE_INLINE_DOCUMENT__=window.makeFacade(root,root.querySelector('.course-inline-body'));
      const date='2026-12-26';
      const lesson=(id,startTime,studentId,status='scheduled')=>({
        id,sourceId:id,sourceCourseId:'series-'+id,type:'fixed',teacherId:'t',roomId:'r0',date,startTime,durationMinutes:60,
        studentIds:[studentId],subjectId:'music',status,tuitionPeriodId:studentId==='s1'?'p1':''
      });
      const payload={rooms:[{id:'r0',name:'第一教室'}],subjects:[{id:'music',name:'爵士鼓'}],
        teachers:[{id:'t',name:'示範老師',subjectIds:['music']}],
        students:[{id:'s1',name:'測試學生甲',active:true},{id:'s2',name:'測試學生乙',active:true}],
        events:[lesson('drums','14:00','s1'),lesson('manual','15:00','s2'),lesson('attended','16:00','s2','attended')],
        attendance:[{id:'a1',eventId:'attended',sourceCourseId:'series-attended',date,studentId:'s2',teacherId:'t',status:'attended'}],
        tuitionPeriods:[{id:'p1',periodNo:1,studentId:'s1',subjectId:'music',teacherId:'t',planId:'plan',startDate:date,
          expectedAmount:2800,discount:0,lessonCount:4,usedCount:0,transactions:[]}],
        feePlans:[{id:'plan',name:'爵士鼓四堂',amount:2800,lessonCount:4,subjectId:'music',splitType:'ratio',splitValue:.6}]};
      window.__YOUZI_COURSE_SCHEDULER_TEST__=true;
      window.__YOUZI_COURSE_INLINE_MODE__=true;
      window.__YOUZI_COURSE_INLINE_BOOTSTRAP_STATE__=window.YouziCoursePreviewData.buildState(structuredClone(payload),date);
      window.APP_CONFIG={FIREBASE_CONFIG:{projectId:'test'}};
      window.YouziOperationsManagerAuth={ensureManagerAuth:async()=>({ok:true})};
      window.calls=[];window.unexpected=[];
      const settings={},versions={};
      window.firebase={apps:[{}],initializeApp(){},auth:()=>({onAuthStateChanged(){}}),app:()=>({functions:region=>({httpsCallable:name=>async data=>{
        if(name==='coursePortalAdminSaveLessonSettingsTaiwan'){
          window.calls.push({region,...structuredClone(data)});
          const id=data.sourceEventId;
          if(data.preview===true){
            if(window.failPreview)throw Error('預覽失敗');
            versions[id]='version-'+window.calls.length;
            return {data:{ok:true,defaultPay:id==='manual'?null:420,schoolSponsored:false,schoolSponsoredPay:0,
              ...settings[id],sponsorVersion:versions[id]}};
          }
          if(!versions[id]||data.sponsorVersion!==versions[id])throw Error('缺少最新預覽');
          if(window.failWrite)throw Error('課程已變動');
          const fields={schoolSponsored:data.schoolSponsored,schoolSponsoredPay:data.schoolSponsoredPay};
          if(window.mismatch)return {data:{ok:true,fields:{...fields,schoolSponsoredPay:1}}};
          settings[id]=fields;
          return {data:{ok:true,fields}};
        }
        if(data.scope==='student-directory')return {data:{ok:true,total:2,students:payload.students}};
        window.unexpected.push(name);
        throw Error('Unexpected callable: '+name);
      }})})};
    },{template:source('operations-course-inline-template.html'),style:source('course-scheduler.css')+'\n'+source('operations-mobile-admin.css')});
    await page.addScriptTag({content:source('operations-course-inline-runtime.js')});
    const event=page.locator('#eventModal.open'),entry=event.locator('[data-school-sponsored]');
    const modal=page.locator('#schoolSponsoredModal'),amount=modal.locator('#schoolSponsoredAmount');
    const save=modal.locator('#schoolSponsoredSave'),cancel=modal.locator('#schoolSponsoredCancel'),error=modal.locator('#schoolSponsoredError');
    const open=async id=>{await page.locator('button[data-event-id="'+id+'"]').click();await event.waitFor();};
    const close=()=>event.locator('.modal-close').first().click();
    const calls=()=>page.evaluate(()=>window.calls);
    const snapshot=()=>page.evaluate(()=>YouziCourseSchedulerTest.snapshot());
    const preview=async value=>{
      await entry.click();
      await modal.locator('#schoolSponsoredAmount:enabled').waitFor();
      assert.equal(await amount.inputValue(),value);
    };
    const check=async (id,pay)=>{
      await modal.waitFor({state:'hidden'});
      await entry.waitFor();
      assert.match(await entry.innerText(),pay?new RegExp('教室招待.*\\$'+pay):/^教室招待$/);
      if(pay)assert.match(await event.innerText(),/學生免費.*不扣堂/);
      const state=await snapshot(),row=state.events.find(e=>e.id===id);
      assert.equal(!!row.schoolSponsored,pay>0);
      assert.equal(row.schoolSponsoredPay||0,pay);
      assert.deepEqual(state.attendance,initial.attendance);
      assert.deepEqual(state.tuitionPeriods,initial.tuitionPeriods);
    };
    const initial=await snapshot();
    await open('drums');
    await preview('420');
    const [first]=await calls();
    assert.deepEqual([first.region,first.kind,first.date,first.teacherId,first.studentId,first.sourceEventId,first.sourceCourseId,first.preview],
      ['asia-east1','schoolSponsored','2026-12-26','t','s1','drums','series-drums',true]);
    assert.equal((await calls()).length,1);
    assert.equal(await cancel.isVisible(),false);
    await save.evaluate(button=>{button.click();button.click();});
    await check('drums',420);
    await preview('420');
    await amount.fill('580');
    await page.evaluate(()=>window.failWrite=true);
    await save.click();
    await error.waitFor();
    assert.equal((await snapshot()).events.find(e=>e.id==='drums').schoolSponsoredPay,420);
    await modal.locator('.modal-close').click();
    await check('drums',420);
    await page.evaluate(()=>{window.failWrite=false;window.mismatch=true;});
    await preview('420');
    await amount.fill('630');
    await save.click();
    await error.waitFor();
    await modal.locator('.modal-close').click();
    await check('drums',420);
    await page.evaluate(()=>window.mismatch=false);
    await preview('420');
    await amount.fill('580');
    await save.click();
    await check('drums',580);
    await preview('580');
    await cancel.click();
    await check('drums',0);
    await close();
    await open('manual');
    await page.evaluate(()=>window.failPreview=true);
    await entry.click();
    await error.waitFor();
    assert.equal(await save.isEnabled(),false);
    await modal.locator('.modal-close').click();
    await check('manual',0);
    await page.evaluate(()=>window.failPreview=false);
    await preview('');
    for(const invalid of ['','0','-1','2.5']){
      await amount.fill(invalid);
      await save.click();
      await error.waitFor();
      assert.ok(await modal.isVisible());
    }
    await amount.fill('510');
    await save.click();
    await check('manual',510);
    await close();
    await open('attended');
    assert.equal(await entry.isVisible(),false);
    await close();
    // A dialog already open when the viewport narrows must not be able to save.
    await open('drums');
    await preview('420');
    const beforeResize=(await calls()).length;
    await page.setViewportSize({width:390,height:844});
    await save.evaluate(button=>button.click());
    await page.locator('#operationProgress').waitFor({state:'hidden'});
    assert.equal((await calls()).length,beforeResize);
    if(await modal.isVisible())await modal.locator('.modal-close').click();
    if(await event.isVisible())await close();
    await open('drums');
    assert.equal(await entry.isVisible(),false);
    const writes=(await calls()).filter(c=>!c.preview);
    assert.deepEqual(writes.map(c=>[c.sourceEventId,c.schoolSponsored,c.schoolSponsoredPay]),[
      ['drums',true,420],['drums',true,580],['drums',true,630],['drums',true,580],['drums',false,0],['manual',true,510]
    ]);
    assert.deepEqual(await page.evaluate(()=>window.unexpected),[]);
    assert.deepEqual(errors,[]);
    console.log('PASS: desktop preview, default/manual pay, duplicate submit, invalid amounts, failed save/preview, mismatched reply, edit/cancel, attended/mobile guards');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
