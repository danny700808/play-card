'use strict';
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');

// Isolate the full parent portal, including transfer submission, from every live service.
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.EDGE_TEST_PATH,headless:true});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors=[];
    page.setDefaultTimeout(6500);
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if (url.hostname==='www.gstatic.com') return route.fulfill({contentType:'application/javascript',body:''});
      const file=path.resolve('.'+url.pathname);
      if (url.hostname!=='portal.test' || route.request().method()!=='GET' ||
          !file.startsWith(process.cwd()+path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({path:file});
    });
    const names=process.env.SOLO_DEMO_NAMES ? JSON.parse(process.env.SOLO_DEMO_NAMES) : ['小晴','小傑'];
    await page.addInitScript(names=>{
      for(const store of [localStorage,sessionStorage]) store.setItem('youzi.coursePortal.authStateMigration.20260805.v1','done');
      localStorage.setItem('youzi.coursePortal.student.session.v1','fixture');
      const state=location.search.slice(1);
      const base={studentId:'pair',studentName:names.join('＋'),subjectId:'g',subjectName:'小提琴',teacherName:'示範老師'};
      const soloLesson={memberId:'a',memberName:state==='escape'?'<img src=x>':names[0],amount:state==='topup'?1100:700,originalAmount:900};
      const lessons=['11-28','12-05','12-12','12-19'].map((day,i)=>({
        periodId:'p1',status:'attended',date:'2026-'+day,startTime:'16:00',durationMinutes:60,...(i===3?{soloLesson}:{})
      }));
      if(state==='multiple') lessons[1].soloLesson={...soloLesson,memberId:'b',memberName:names[1],amount:800};
      const paidAmount=['unpaid','multiple'].includes(state)?0:3600;
      const expectedAmount=lessons.reduce((sum,row)=>sum+(row.soloLesson?.amount||900),0);
      const outstandingAmount=Math.max(0,expectedAmount-paidAmount);
      const soloCredit=Math.max(0,paidAmount-expectedAmount);
      const period={...base,id:'p1',periodNo:1,lessonCount:4,usedCount:4,expectedAmount,paidAmount,
        outstandingAmount,soloCredit,soloBaseNetAmount:3600,soloLessons:lessons.filter(r=>r.soloLesson).map(r=>({...r.soloLesson,date:r.date})),
        transactions:paidAmount?[{date:'2026-11-24',type:'payment',amount:paidAmount}]:[]};
      const checkout=[{...base,id:'advance',prepaySourceId:'p1',status:'payment_due',
        expectedAmount:3600,soloCreditApplied:soloCredit,remainingAmount:3600-soloCredit}];
      if(outstandingAmount) checkout.push({...base,id:'pay',targetPeriodId:'p1',status:'payment_due',remainingAmount:outstandingAmount});
      const periods=[period];
      if(state==='applied') {
        period.soloCreditForwarded=true;
        periods.push({...base,id:'p2',periodNo:2,lessonCount:4,usedCount:0,expectedAmount:3400,
          paidAmount:0,outstandingAmount:3400,soloBaseNetAmount:3600,soloCreditApplied:200});
        checkout[0]={...checkout[0],prepaySourceId:'p2',soloCreditApplied:0,remainingAmount:3600};
        checkout.push({...base,id:'pay2',targetPeriodId:'p2',status:'payment_due',remainingAmount:3400,soloCreditApplied:200});
      }
      window.reports=[];
      window.firebase={apps:[{}],app:()=>({functions:()=>({httpsCallable:name=>async query=>{
        if(name.startsWith('coursePortalStudentData')) return {data:{
          students:[{id:'pair',name:base.studentName,accessStatus:'active'}],selectedStudentId:'pair',bindings:[],
          upcoming:[{...base,studentIds:['pair'],date:'2026-12-19',startTime:'16:00',endTime:'17:00',soloLesson}]
        }};
        if(name.startsWith('coursePortalLessonHistory')) return {data:{periods,lessons,tuitionPayment:{checkout}}};
        if(name.startsWith('coursePortalStudentSubmitTuitionPayment')) {
          window.reports.push(query);
          return {data:{ok:true}};
        }
        throw Error(name);
      }})})};
    },names);
    async function open(state) {
      await page.goto('https://portal.test/student-course-portal.html?'+state);
      await page.waitForSelector('.yc-solo');
    }
    async function capture(name) {
      if (process.env.PAYMENT_SCREEN_DIR) await page.screenshot({path:path.join(process.env.PAYMENT_SCREEN_DIR,'student-solo-'+name+'.png')});
    }
    const total=()=>page.innerText('#tuitionPaymentSummary');
    await open('unpaid');
    assert.equal(await page.locator('.yc-term tbody tr').count(),4);
    assert.equal(await page.locator('.yc-solo').count(),1);
    assert.deepEqual(await page.locator('.yc-solo>*').allTextContents(),['4','2026年12月19日僅'+names[0]+'上課','簽到']);
    assert.equal(await page.textContent('.yc-day .yc-solo-note'),'僅'+names[0]+'上課');
    assert.equal(await page.locator('.yc-sig').first().textContent(),'簽到');
    assert.match(await page.innerText('.yc-progress'),/4\/4/);
    assert.deepEqual(await page.locator('tfoot .yc-solo-details>div').allTextContents(),['第 4 堂單人上課，學費 700 元。','本期合計 3,400 元']);
    await capture('pass');
    await page.click('#nextLessons summary');
    const title='12 月 19 日單人上課，學費 700 元';
    assert((await page.innerText('#upcomingCourseList')).includes('僅'+names[0]+'上課'));
    await page.click('#nextLessons summary');
    await page.click('.pass-actions summary');
    assert((await page.innerText('.fee-history')).includes(title));
    await capture('history');
    await page.click('.yc-pay-now');
    assert.match(await total(),/3,400/);
    assert.equal(await page.textContent('#soloPaymentDetails'),title);
    await capture('payment');
    await page.click('#unpaidTerms input');
    assert(!(await page.isVisible('#soloPaymentDetails')));
    await page.click('#unpaidTerms input');
    await page.click('#moreAdvance');
    assert.match(await total(),/7,000/);
    for (const width of [320,360,390,430,768]) {
      await page.setViewportSize({width,height:740});
      const overflow=await page.evaluate(()=>[...document.querySelectorAll('.yc-term,.yc-solo>*,.yc-solo-details,.payment-sheet')]
        .some(node=>node.scrollWidth>node.clientWidth+1 || node.getBoundingClientRect().right>innerWidth+1));
      assert(!overflow,'overflow at '+width+'px');
    }
    await page.setViewportSize({width:390,height:844});
    await open('multiple');
    assert.deepEqual(await page.locator('tfoot .yc-solo-details>div').allTextContents(),[
      '第 2 堂單人上課，學費 800 元。','第 4 堂單人上課，學費 700 元。','本期合計 3,300 元'
    ]);
    await page.click('.yc-pay-now');
    assert.deepEqual(await page.locator('#soloPaymentDetails .yc-solo-details>div').allTextContents(),['12 月 5 日單人上課，學費 800 元',title]);
    await open('topup');
    assert.match(await page.textContent('tfoot'),/3,800 元.*補繳 200 元/);
    await page.click('.yc-pay-now');
    assert.match(await total(),/NT\$200/);
    await capture('topup');
    await open('applied');
    assert.match(await page.textContent('[data-period-id="p1"] tfoot'),/多繳 200 元，已轉至下期折抵/);
    assert.doesNotMatch(await page.textContent('[data-period-id="p1"] tfoot'),/可折抵下期/);
    assert.match(await page.textContent('[data-period-id="p2"] tfoot'),/已折抵前期 200 元.*本期合計 3,400 元/);
    await page.click('.yc-pay-now');
    assert.match(await total(),/3,400/);
    await page.click('#moreAdvance');
    assert.match(await total(),/7,000/);
    await open('credit');
    assert.match(await page.textContent('tfoot'),/3,400 元.*多繳 200 元，可折抵下期/);
    assert.match(await page.textContent('.yc-solo-prepay'),/折抵後 NT\$3,400/);
    assert.equal(await page.locator('.yc-pay-now').count(),0);
    await capture('credit');
    await page.click('[data-pay-tuition]');
    assert.match(await total(),/3,400/);
    await capture('renewal');
    await page.click('#moreAdvance');
    assert.match(await total(),/7,000/);
    assert.equal(await page.innerText('#soloPaymentDetails'),'已折抵前期 200 元');
    await capture('prepay');
    await page.click('[aria-controls="bankTransferPanel"]');
    await page.click('#reportTransfer');
    await page.fill('#transferLast5','01234');
    await page.setInputFiles('#tuitionReceiptFile','student-fee-mark.png');
    await page.waitForSelector('#tuitionReceiptPreview:visible');
    await page.click('#submitTuitionPayment');
    await page.waitForFunction(()=>window.reports.length===1);
    assert.deepEqual(await page.evaluate(()=>window.reports.map(r=>[r.expectedAmount,r.prepayCount,r.periodIds])),[[7000,2,[]]]);
    await open('escape');
    assert.equal(await page.locator('.yc-solo img,#upcomingCourseList img').count(),0);
    assert.match(await page.textContent('.yc-solo'),/<img src=x>/);
    assert.deepEqual(errors,[]);
    console.log('Parent solo lesson, four shared slots, history, credit, top-up, transfer and mobile layout OK');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
