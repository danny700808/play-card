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
    page.on('dialog',async dialog=>{errors.push('unexpected native prompt');await dialog.dismiss();});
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
        expectedAmount:2800,usedCount:1,lessonCount:4,
        transactions:[{id:'t'+i,date:'2026-12-20',type:'payment',amount:2800,method:'現金',note:'試登'}]}));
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
        if(name==='coursePortalAdminRecordTuitionTransactionTaiwan'){
          const item=periods.find(p=>p.id===data.periodId);
          item.transactions.push(data);return {data:{ok:true,transaction:data}};
        }
        if(data.scope==='student-directory')return {data:{ok:true,total:2,students:payload.students}};
        if(name==='coursePortalAdminSaveTuitionPeriodsTaiwan'){
          window.calls.push({region,...data});
          if(window.fail)throw Error('資料已變動，請重新載入。');
          const item=periods.find(p=>p.id===data.periodId);
          if(data.action==='cancel-transaction')item.transactions.splice(data.transactionIndex,1);
          else for(const k of ['date','amount','method','note'])item.transactions[data.transactionIndex][k]=data[k];
        }
        if(name==='coursePortalAdminWorkspaceSliceTaiwan')return {data:{ok:true,studentIds:data.studentIds,tuitionPeriods:periods.filter(p=>data.studentIds.includes(p.studentId)),attendance:[],payrollScopes:[]}};
        return {data:{ok:true}};
      }})})};
    },{template:source('operations-course-inline-template.html'),style:source('course-scheduler.css')+'\n'+source('operations-mobile-admin.css')});
    await page.addScriptTag({content:source('operations-course-inline-runtime.js')});
    const panel=page.locator('#tuitionCorrectionDialog'),click=name=>panel.getByRole('button',{name,exact:true}).click();
    const shot=async file=>{if(shots)await panel.screenshot({path:path.join(shots,file+'.png'),animations:'disabled'});};
    await page.locator('button[data-event-id="drums"]').click();
    const fee=page.locator('#eventModal [data-transaction-correct="p1"]');
    await fee.click();await panel.waitFor();
    assert.match(await panel.textContent(),/測試學生甲/);
    await shot('payment-editor');
    await click('不儲存');await fee.click();
    await panel.locator('[name=paymentDate]').fill('2026-12-23');
    await panel.locator('[name=amount]').fill('2500');
    await panel.locator('[name=paymentMethod]').selectOption('轉帳');
    await panel.locator('[name=note]').fill('已核對');
    await click('取消這次收費');
    assert.match(await panel.locator('#tuitionCorrectionOriginal').textContent(),/2026-12-20.*2,800.*現金/);
    await click('返回修改');
    assert.equal(await panel.locator('[name=amount]').inputValue(),'2500');
    assert.equal(await page.evaluate(()=>calls.length),0);
    await click('確認修改');
    await page.locator('#eventModal').getByText('未繳 $300',{exact:true}).first().waitFor();
    const entry=await page.evaluate(()=>calls[0]);
    assert.deepEqual([entry.region,entry.action,entry.studentId,entry.date,entry.amount,entry.method,entry.note],
      ['asia-east1','correct-transaction','s1','2026-12-23',2500,'轉帳','已核對']);
    await page.locator('#eventModal [data-close-modal="eventModal"]').first().click();
    await page.evaluate(()=>window.postMessage({type:'youzi-course-view',view:'students'},location.origin));
    await page.locator('#studentSearch').fill('乙');
    await page.locator('#studentRows [data-student-id="s2"]').first().click();
    const fee2=page.locator('#studentModal [data-transaction-correct="p2"]');
    await fee2.click();await panel.waitFor();
    assert.match(await panel.textContent(),/測試學生乙/);
    await page.setViewportSize({width:360,height:740});
    await shot('payment-narrow');
    await click('取消這次收費');await shot('payment-revoke');
    await page.keyboard.press('Escape');await panel.locator('[data-revoke]').waitFor();
    await click('取消這次收費');await page.evaluate(()=>{window.fail=true;});
    await click('確認取消收費');
    await panel.locator('[role=alert]').waitFor();
    assert.equal(await fee2.count(),1);
    await page.evaluate(()=>{window.fail=false;});
    await panel.locator('[data-confirm-revoke]').evaluate(b=>{b.click();b.click();});
    await panel.waitFor({state:'hidden'});await fee2.waitFor({state:'detached'});
    assert.match(await page.locator('#studentModalBody').textContent(),/未繳 \$2,800/);
    const calls=await page.evaluate(()=>window.calls);
    assert.equal(calls.length,3);
    assert.deepEqual([calls[2].action,calls[2].periodId,calls[2].studentId,calls[2].expected.id],['cancel-transaction','p2','s2','t1']);
    assert.equal((await page.evaluate(()=>YouziCourseSchedulerTest.snapshot().tuitionPeriods.find(p=>p.id==='p1'))).transactions[0].amount,2500);
    await page.setViewportSize({width:1280,height:900});
    await page.locator('#studentModal [data-period-pay="p2"]').click();
    await page.locator('#transactionAmount').fill('2800');
    await page.locator('#transactionMethod').selectOption('線上轉帳');
    await page.locator('#transactionForm [type=submit]').click();
    await fee2.waitFor();
    assert.match(await page.locator('#studentModalBody').textContent(),/已繳清/);
    await fee2.click();await panel.waitFor();
    assert.equal(await panel.locator('[name=paymentMethod]').inputValue(),'線上轉帳');
    await page.keyboard.press('Escape');await panel.waitFor({state:'hidden'});
    assert.deepEqual(errors,[]);
    console.log('PASS: calendar, students, edit, reset, cancel/back, error/retry, double submit, scoped reload');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
