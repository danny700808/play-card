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
      const payload={rooms:[{id:'r0',name:'第一教室'}],subjects:[{id:'music',name:'爵士鼓'},{id:'piano',name:'鋼琴'}],
        teachers:[{id:'t',name:'示範老師',subjectIds:['music','piano']}],
        students:[{id:'s1',name:'測試學生甲',active:true},{id:'s2',name:'測試學生乙',active:true}],
        events:[lesson('drums','14:00','s1'),{...lesson('legacy','15:00','s2'),schoolSponsored:true,schoolSponsoredPay:500},lesson('attended','16:00','s2','attended')],
        attendance:[{id:'past',studentId:'s1',periodId:'used',date:'2026-12-02',teacherId:'t',status:'attended',deducted:true},{id:'a1',eventId:'attended',sourceCourseId:'series-attended',date,studentId:'s2',teacherId:'t',status:'attended'}],
        tuitionPeriods:[{id:'p1',periodNo:1,studentId:'s1',subjectId:'music',teacherId:'t',planId:'plan',startDate:date,
          expectedAmount:2800,discount:0,lessonCount:4,usedCount:0,transactions:[]},
          ...['charged','voided','used'].map((id,index)=>({id,periodNo:index+2,studentId:'s1',subjectId:'music',teacherId:'t',
            planId:'plan',startDate:'2026-12-01',expectedAmount:2800,discount:0,lessonCount:4,
            transactions:id==='charged'?[{id:'paid',amount:2800,type:'payment'}]:[],
            lessonAdjustments:id==='voided'?[{slotNo:2,type:'void'}]:[],voidedLessonCount:id==='voided'?1:0,
            usedCount:id==='used'?1:0}))],
        feePlans:[{id:'plan',name:'爵士鼓四堂',amount:2800,lessonCount:4,subjectId:'music',splitType:'ratio',splitValue:.6}]};
      window.__YOUZI_COURSE_SCHEDULER_TEST__=true;
      window.__YOUZI_COURSE_INLINE_MODE__=true;
      window.__YOUZI_COURSE_INLINE_BOOTSTRAP_STATE__=window.YouziCoursePreviewData.buildState(structuredClone(payload),date);
      window.APP_CONFIG={FIREBASE_CONFIG:{projectId:'test'}};
      window.YouziOperationsManagerAuth={ensureManagerAuth:async()=>({ok:true})};
      window.calls=[];window.unexpected=[];
      window.firebase={apps:[{}],initializeApp(){},auth:()=>({onAuthStateChanged(){}}),app:()=>({functions:region=>({httpsCallable:name=>async data=>{
        if(name==='coursePortalAdminSaveTuitionPeriodsTaiwan'){
          window.calls.push(structuredClone(data));return {data:{ok:true}};
        }
        if(data.scope==='student-directory')return {data:{ok:true,total:2,students:payload.students}};
        window.unexpected.push(name);
        throw Error('Unexpected callable: '+name);
      }})})};
    },{template:source('operations-course-inline-template.html'),style:source('course-scheduler.css')+'\n'+source('operations-mobile-admin.css')});
    await page.addScriptTag({content:source('operations-course-inline-runtime.js')});
    const event=page.locator('#eventModal.open'),modal=page.locator('#tuitionModal.open');
    const plan=page.locator('#tuitionPlan'),pay=page.locator('#tuitionTrialPay'),save=page.locator('#tuitionSubmitBtn');
    const start=page.locator('#tuitionStartDate'),ordinaryPayment=page.locator('#tuitionPaymentAmount');
    const open=async id=>{await page.locator('button[data-event-id="'+id+'"]').click();await event.waitFor();};
    const newPeriod=async()=>{await event.locator('[data-event-new-period]').first().click();await modal.waitFor();};
    const snapshot=()=>page.evaluate(()=>YouziCourseSchedulerTest.snapshot());
    const calls=()=>page.evaluate(()=>window.calls);
    const close=()=>modal.locator('.modal-close').click();
    const assertTrialFirst=async subjectId=>{
      const choices=await plan.evaluate(el=>Array.from(el.options).filter(o=>!o.hidden).map(o=>[o.value,o.label,o.disabled]));
      assert.deepEqual(choices[0],['trial-one-'+subjectId,'免費體驗（1 堂・老師有薪）',false]);
      assert.equal(choices.filter(([id])=>id.startsWith('trial-one-')).length,1);
    };
    const saveForm=async()=>{await save.click();await modal.waitFor({state:'hidden'});};
    await open('drums');
    assert.equal(await page.locator('[data-school-sponsored],#schoolSponsoredModal').count(),0);
    const initial=await snapshot();
    for(const id of ['charged','voided','used','p1']){
      await event.locator('[data-period-edit="'+id+'"]').first().click();
      assert.equal(await plan.locator('option[value="trial-one-music"]').count(),id==='p1'?1:0);
      await close();await open('drums');
    }
    await newPeriod();
    assert.equal(await plan.inputValue(),'plan');
    await assertTrialFirst('music');
    await ordinaryPayment.fill('1800');
    await page.locator('#tuitionPurchasePeriods').fill('2');
    await plan.selectOption('trial-one-music');
    assert.match(await plan.locator('option:checked').textContent(),/免費體驗（1 堂・老師有薪）/);
    assert.equal(await pay.inputValue(),'');
    assert.equal(await start.inputValue(),'2026-12-26');
    assert.equal(await page.locator('#tuitionTeacher').inputValue(),'t');
    for(const id of ['tuitionPaymentAmount','tuitionDiscount','tuitionAmount','tuitionLessonCount','tuitionPurchasePeriods','tuitionCollectNow']){
      assert.equal(await page.locator('#'+id).isVisible(),false,id+' hidden');
      assert.equal(await page.locator('#'+id).isDisabled(),true,id+' locked');
    }
    for(const invalid of ['','0','-4','12.5','1000001']){await pay.fill(invalid);await save.click();}
    assert.equal((await calls()).length,0);
    await plan.selectOption('plan');
    assert.equal(await pay.isVisible(),false);assert.equal(await start.isVisible(),false);
    assert.equal(await ordinaryPayment.isVisible(),true);assert.equal(await ordinaryPayment.inputValue(),'0');
    assert.equal(await page.locator('#tuitionAmount').inputValue(),'2800');
    await page.locator('#tuitionSubject').selectOption('piano');
    await assertTrialFirst('piano');
    assert.equal(await plan.inputValue(),'','a subject without paid plans still requires an explicit choice');
    await plan.selectOption('trial-one-piano');
    assert.equal(await pay.isVisible(),true);
    await page.locator('#tuitionSubject').selectOption('music');
    await assertTrialFirst('music');
    await plan.selectOption('trial-one-music');
    await pay.fill('420');
    await saveForm();
    const [first]=await calls(),period=first.periods[0];
    assert.equal(first.edit,false);assert.equal(first.periods.length,1);
    assert.deepEqual([period.studentId,period.subjectId,period.teacherId,period.planId,period.startDate,period.lessonCount,period.expectedAmount,period.discount,period.expiryDate],
      ['s1','music','t','trial-one-music','2026-12-26',1,0,0,'']);
    assert.deepEqual(period.planSnapshot,{id:'trial-one-music',subjectId:'music',name:'免費體驗',amount:0,
      lessonCount:1,splitType:'fixed',splitValue:420,splitSource:'manager',leaveNoDeduct:true,expiryDays:0});
    assert.deepEqual(period.transactions,[]);
    const state=await snapshot();
    assert.deepEqual(state.feePlans,initial.feePlans);
    assert.deepEqual(state.tuitionPeriods[0],initial.tuitionPeriods[0]);
    assert.deepEqual(state.attendance,initial.attendance);
    await open('drums');
    const trialRow=event.locator('tr').filter({hasText:'免費體驗'});
    assert.equal(await trialRow.locator('[data-period-pay]').count(),0);
    assert.doesNotMatch(await trialRow.innerText(),/未繳|收費／退款/);
    await trialRow.locator('[data-lesson-slot="1"]').click();
    assert.equal(await page.locator('[data-lesson-action="refund"]').isVisible(),false);
    await page.locator('#lessonActionModal .modal-close').click();
    await trialRow.locator('[data-period-edit]').first().click();
    assert.equal(await pay.inputValue(),'420');
    await pay.fill('550');await saveForm();
    const second=(await calls())[1];
    assert.equal(second.edit,true);assert.equal(second.periods[0].planSnapshot.splitValue,550);
    await open('drums');await newPeriod();
    assert.equal(await plan.inputValue(),'plan');
    assert.equal(await pay.inputValue(),'');
    assert.equal(await ordinaryPayment.isVisible(),true);
    await close();
    await open('legacy');
    assert.match(await event.innerText(),/免費體驗・老師有薪/);
    assert.match(await event.innerText(),/老師實領 \$500/);
    assert.doesNotMatch(await event.innerText(),/教室招待/);
    await newPeriod();await plan.selectOption('trial-one-music');
    assert.equal(await save.isDisabled(),true);assert.equal(await page.locator('#tuitionTrialConflict').isVisible(),true);
    await start.fill('2026-12-27');await start.blur();
    assert.equal(await save.isDisabled(),false);await pay.fill('610');await saveForm();
    assert.equal((await calls())[2].periods[0].startDate,'2026-12-27');
    await open('legacy');await newPeriod();
    await assertTrialFirst('music');
    assert.equal(await plan.inputValue(),'');assert.equal(await pay.inputValue(),'');
    assert.deepEqual(await page.evaluate(()=>window.unexpected),[]);
    assert.deepEqual(errors,[]);
    console.log('PASS: one trial per period, subject choices, manual salary, locked charges, edit, no renewal, legacy date guard');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
