'use strict';
// Exercise the actual parent schedule, class pass and payment history offline.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.EDGE_TEST_PATH,headless:true});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},locale:'zh-TW',timezoneId:'Asia/Taipei',
      isMobile:true,hasTouch:true,serviceWorkers:'block'});
    const errors=[],root=path.resolve(__dirname,'..');
    page.setDefaultTimeout(6500);
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.hostname==='www.gstatic.com')return route.fulfill({contentType:'application/javascript',body:''});
      const file=path.resolve(root,'.'+url.pathname);
      if(url.hostname!=='portal.test'||route.request().method()!=='GET'||!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.abort();
      return route.fulfill({path:file});
    });
    await page.addInitScript(()=>{
      for(const store of [localStorage,sessionStorage])store.setItem('youzi.coursePortal.authStateMigration.20260805.v1','done');
      localStorage.setItem('youzi.coursePortal.student.session.v1','fixture');
      const base={studentId:'s',subjectId:'g',subjectName:'鋼琴',teacherName:'示範老師'};
      const origin={...base,studentIds:['s'],date:'2026-12-27',startTime:'14:00',endTime:'15:00'};
      const signed=location.search==='?signed',legacy=location.search==='?legacy';
      const periods=legacy?[]:[{...base,id:'p1',periodNo:1,lessonCount:1,usedCount:signed?1:0,freeTrial:true,
        expectedAmount:0,paidAmount:0,outstandingAmount:0,transactions:[]},
        {...base,id:'p2',periodNo:2,lessonCount:4,usedCount:0,expectedAmount:0,paidAmount:0,outstandingAmount:0,transactions:[]}];
      const lessons=signed?[{...base,periodId:'p1',date:origin.date,status:'attended',lessonUnits:1,deducted:true}]:[];
      const freeTrialLessons=legacy?[{...base,date:'2026-12-22',startTime:'15:00'}]:[];
      window.firebase={apps:[{}],app:()=>({functions:()=>({httpsCallable:name=>async()=>{
        if(name.startsWith('coursePortalStudentData'))return {data:{students:[{id:'s',name:'測試學生',accessStatus:'active'}],
          selectedStudentId:'s',bindings:[],upcoming:[{...origin,freeTrial:!signed&&!legacy},{...origin,date:'2027-01-03'}]}};
        if(name.startsWith('coursePortalLessonHistory'))return {data:{periods,lessons,freeTrialLessons,tuitionPayment:{checkout:[]}}};
        throw Error(name);
      }})})};
    });
    const open=async state=>{
      await page.goto('https://portal.test/student-course-portal.html?'+state);
      await page.locator('.yc-ledger').waitFor();
      await page.locator('#nextLessons summary').click();
      await page.locator('.upcoming-course-row').first().waitFor();
      assert.doesNotMatch(await page.locator('#appView').innerText(),/給薪|薪資|拆帳|教室招待/);
    };
    await open('pending');
    const rows=page.locator('.upcoming-course-row');
    assert.equal(await rows.count(),2);
    assert.match(await rows.first().innerText(),/免費體驗/);
    assert.doesNotMatch(await rows.last().innerText(),/免費體驗/);
    assert.deepEqual(await page.locator('.yc-mark').allTextContents(),['免費體驗','免繳費']);
    assert.equal(await page.locator('[data-pay-tuition]').count(),0);
    await open('signed');
    assert.equal(await rows.getByText('免費體驗',{exact:true}).count(),0);
    const trial=page.locator('[data-period-id=p1]');
    assert.equal(await trial.locator('tbody tr').count(),1);
    assert.match(await trial.innerText(),/免費體驗/);
    assert.match(await trial.locator('.yc-day').innerText(),/2026年12月27日/);
    assert.equal(await trial.locator('.yc-sig').innerText(),'簽到');
    await page.locator('.pass-actions summary').click();
    await page.locator('.fee-history').first().waitFor();
    assert.deepEqual(await page.locator('.fee-history b').allTextContents(),['免費體驗','免繳']);
    await open('legacy');
    assert.match(await page.locator('.yc-trial').innerText(),/免費體驗.*2026-12-22 15:00.*已簽到/);
    assert.equal(await page.locator('.yc-term').count(),0);
    assert.equal(await page.locator('[data-pay-tuition]').count(),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(errors,[]);
    console.log('PASS: family upcoming, signed trial, ordinary waiver, legacy trial without a tuition period, payment history');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
