'use strict';
// Exercise the production template, Shadow DOM facade and scheduler using only local fixtures.
const assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const source=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const shots=process.env.CORRECTION_SHOTS;
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.EDGE_TEST_PATH,headless:true});
  const errors=[];
  try{
    const page=await browser.newPage({viewport:{width:1430,height:1000},locale:'zh-TW',timezoneId:'Asia/Taipei'});
    page.setDefaultTimeout(4500);
    page.on('pageerror',error=>{errors.push(error.message);console.log(error.message);});
    page.on('dialog',async dialog=>{if(dialog.type()==='confirm'){await dialog.accept();}else {errors.push(dialog.message());await dialog.dismiss();}});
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
      const date='2026-12-26',periods=['s1','s2'].map((studentId,i)=>({
        id:'p'+(i+1),periodNo:i+1,studentId,subjectId:'music',teacherId:'t',planId:'plan',startDate:date,
        expectedAmount:2800,discount:2800,usedCount:0,lessonCount:4,voidedLessonCount:0,lessonAdjustments:[],
        transactions:[]}));
      const payload={rooms:['第一教室','第二教室','第三教室','第四教室','第五教室'].map((name,i)=>({id:'r'+i,name})),
        subjects:[{id:'music',name:'爵士鼓'}],teachers:[{id:'t',name:'示範老師',subjectIds:['music']}],
        students:[{id:'s1',name:'測試學生甲',active:true},{id:'s2',name:'測試學生乙',active:true}],
        events:[{id:'drums',type:'fixed',teacherId:'t',roomId:'r0',date,startTime:'14:00',durationMinutes:60,studentIds:['s1'],subjectId:'music',status:'scheduled',tuitionPeriodId:'p1'}],
        attendance:[],tuitionPeriods:periods,feePlans:[{id:'plan',name:'爵士鼓四堂',amount:2800,lessonCount:4,subjectId:'music',splitType:'ratio',splitValue:.6}]};
      window.__YOUZI_COURSE_SCHEDULER_TEST__=true;
      window.__YOUZI_COURSE_INLINE_MODE__=true;
      window.__YOUZI_COURSE_INLINE_BOOTSTRAP_STATE__=window.YouziCoursePreviewData.buildState(payload,date);
      window.APP_CONFIG={FIREBASE_CONFIG:{projectId:'test'}};
      window.YouziOperationsManagerAuth={ensureManagerAuth:async()=>({ok:true})};
      window.calls=[];
      window.firebase={apps:[{}],initializeApp(){},auth:()=>({onAuthStateChanged(){}}),app:()=>({functions:region=>({httpsCallable:name=>async data=>{
        if(name==='coursePortalAdminVoidLessonSlotTaiwan'){
          window.calls.push({region,...data});
          if(window.rejectVoid)return {data:{ok:false}};
          if(window.pauseWrite)await new Promise(resolve=>{window.releaseWrite=resolve;});
          if(window.fail)throw Error('已有簽到');
          const p=periods.find(p=>p.id===data.periodId);
          p.lessonAdjustments.push({slotNo:data.slotNo,type:window.refunded?'refund':'void',date,amount:0});
          p.voidedLessonCount++;
          return {data:{ok:true,duplicate:!!window.refunded}};
        }
        if(data.scope==='student-directory')return {data:{ok:true,total:2,students:payload.students}};
        if(name==='coursePortalAdminWorkspaceSliceTaiwan'&&window.failRefresh)throw Error('讀取中斷');
        if(name==='coursePortalAdminWorkspaceSliceTaiwan')return {data:{ok:true,studentIds:data.studentIds,tuitionPeriods:structuredClone(periods.filter(p=>data.studentIds.includes(p.studentId))),attendance:[],payrollScopes:[]}};
        return {data:{ok:true}};
      }})})};
    },{template:source('operations-course-inline-template.html'),style:source('course-scheduler.css')+'\n'+source('operations-mobile-admin.css')});
    await page.addScriptTag({content:source('operations-course-inline-runtime.js')});

    const slot=(root,id,n)=>page.locator('#'+root+'Modal [data-lesson-period="'+id+'"][data-lesson-slot="'+n+'"]');
    const btn=page.locator('[data-lesson-action=void]');
    async function run(root,id,no) {
      const target=slot(root,id,no);
      await target.click();
      await btn.evaluate(b=>{b.click();b.click();});
      await target.getByText('已作廢',{exact:true}).waitFor();
      assert.match(await target.getAttribute('class'),/voided/);
      await target.click();
      assert.match(await page.locator('#lessonActionBody').textContent(),/已作廢/);
      assert.equal(await btn.isVisible(),false);
      await page.locator('#lessonActionModal .modal-close').click();
    }
    await page.locator('button[data-event-id="drums"]').click();
    await page.evaluate(()=>window.fail=true);
    await slot('event','p1',2).click();
    await btn.click();
    await page.getByText('已有簽到',{exact:true}).first().waitFor();
    assert.match(await slot('event','p1',2).textContent(),/尚未上課/);
    await page.locator('#lessonActionModal .modal-close').click();
    await page.evaluate(()=>window.fail=false);
    for (let i=2;i<=4;i++)await run('event','p1',i);
    assert.match(await slot('event','p1',1).textContent(),/尚未上課/);
    assert.equal(await page.locator('#eventModal .lesson-slot.voided').count(),3);
    assert.equal(await page.locator('#eventModal .tuition-paid').count()>0,true);
    const p1=(await page.evaluate(()=>YouziCourseSchedulerTest.snapshot().tuitionPeriods.find(p=>p.id==='p1')));
    assert.equal(p1.discount,2800);assert.equal(p1.expectedAmount,2800);assert.equal(p1.voidedLessonCount,3);
    assert.equal(p1.transactions.length,0);
    assert.equal(p1.usedCount,0);
    await page.evaluate(()=>window.rejectVoid=true);
    await slot('event','p1',1).click();
    await btn.click();
    await page.getByText('尚未確認堂數作廢，請重新載入後核對。',{exact:true}).first().waitFor();
    assert.match(await slot('event','p1',1).textContent(),/尚未上課/);
    await page.locator('#lessonActionModal .modal-close').click();
    await page.evaluate(()=>window.rejectVoid=false);
    await page.locator('#eventModal [data-close-modal="eventModal"]').first().click();
    await page.evaluate(()=>window.postMessage({type:'youzi-course-view',view:'students'},location.origin));
    await page.locator('#studentSearch').fill('乙');
    await page.locator('#studentRows [data-student-id="s2"]').first().click();
    await page.setViewportSize({width:360,height:740});
    await run('student','p2',2);
    assert.match(await page.locator('#studentModalBody').textContent(),/剩 3／4 堂/);
    assert.equal(await page.locator('#eventModal').isVisible(),false);
    // Failed read after a committed write must offer a read-only retry.
    await page.evaluate(()=>window.failRefresh=true);
    await slot('student','p2',3).click();
    await btn.click();
    const retry=page.locator('#workspaceRefreshNotice button');
    await retry.waitFor({state:'attached'});
    assert.match(await slot('student','p2',3).textContent(),/尚未上課/);
    await page.evaluate(()=>window.failRefresh=false);
    await retry.evaluate(button=>button.click());
    await slot('student','p2',3).getByText('已作廢',{exact:true}).waitFor();
    // A concurrent refund is also a duplicate at the server. Display the actual adjustment.
    await page.evaluate(()=>window.refunded=true);
    await slot('student','p2',4).click();
    await btn.click();
    await slot('student','p2',4).getByText('已退費',{exact:true}).waitFor();
    // A slow acknowledgement must not close a different lesson opened meanwhile.
    await page.evaluate(()=>{window.refunded=false;window.pauseWrite=true;});
    await slot('student','p2',1).click();
    await btn.click();
    await page.waitForFunction(()=>!!window.releaseWrite);
    assert.equal(await btn.isDisabled(),true);
    await page.locator('#lessonActionModal .modal-close').click();
    await slot('student','p2',4).click();
    await page.evaluate(()=>window.releaseWrite());
    await slot('student','p2',1).getByText('已作廢',{exact:true}).waitFor();
    assert.equal(await page.locator('#lessonActionModal').isVisible(),true);
    assert.match(await page.locator('#lessonActionBody').textContent(),/已退費/);
    assert.deepEqual(await page.evaluate(()=>window.calls.map(c=>[c.periodId,c.slotNo])),[
      ['p1',2],['p1',2],['p1',3],['p1',4],['p1',1],['p2',2],['p2',3],['p2',4],['p2',1]
    ]);
    assert.deepEqual(errors,[]);
    console.log('PASS: lesson void, full discount, repeated clicks, cloud errors, read retry, refund and modal changes');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
