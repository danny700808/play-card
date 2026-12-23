'use strict';
// Exercises the actual manager entry point with an offline, read-only portal.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const base='https://review.test/pass-review-admin.html';
const rows=[1,2,3].map(i=>({studentName:'測試學生'+i,teacherName:'測試老師'+i,teacherId:'t'+i,studentId:'s'+i,requests:[]}));
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.EDGE_TEST_PATH});
  const calls=[],errors=[];
  let owner=true;
  try{
    const page=await browser.newPage({viewport:{width:390,height:820},isMobile:true});
    page.setDefaultTimeout(5500);
    page.on('pageerror',e=>{errors.push(e.message);console.log(e.message);});
    await page.exposeFunction('mockReview',async(name,body)=>{
      calls.push([name,body]);
      assert.equal(name,'coursePortalPassReviewAdmin');
      if(body.action==='list')return {enabled:true,reminders:false,today:'2026-12-23',start:'2026-12-19',end:'2027-01-18',rows};
      assert.equal(body.action,'detail');
      assert.deepEqual(Object.keys(body).sort(),['action','studentId','teacherId']);
      const row=rows.find(r=>r.studentId===body.studentId && r.teacherId===body.teacherId);
      const periods=['鋼琴','小提琴'].map((subjectName,i)=>({...row,subjectName,subjectId:'course'+i,id:'p'+i,
        periodNo:1,usedCount:1,lessonCount:4,expectedAmount:3000,paidAmount:0,outstandingAmount:3000,transactions:[]}));
      if(row.studentId==='s3'){
        periods[0].paymentState='pending_review';
        Object.assign(periods[1],{usedCount:2,paidAmount:3000,outstandingAmount:0,transactions:[{date:'2026-09-23'}]});
        return {row,history:{periods,reviewFrom:'2026-06-23',reviewThrough:'2026-12-23',lessons:[
          {periodId:'p1',status:'attended',late:true,date:'2026-10-01'},
          {periodId:'p1',status:'leave',date:'2026-10-08'},
          {periodId:'p1',status:'attended',date:'2026-11-06'}
        ]}};
      }
      return {row,history:{periods,reviewFrom:'2026-06-23',reviewThrough:'2026-12-23',
        lessons:[{periodId:'p0',status:'attended',date:'2026-12-16'},{periodId:'p1',status:'attended',date:'2026-12-18'}]}};
    });
    await page.route('**/*',r=>{
      const url=new URL(r.request().url()),js=body=>r.fulfill({contentType:'application/javascript',body});
      if(url.hostname==='www.gstatic.com')return js('');
      assert.equal(url.hostname,'review.test');
      if(url.pathname==='/manager-auth.js')return js('window.YZManagerAuth={requireManagerSession:async()=>({claims:{owner:'+owner+'},auth:{currentUser:{uid:"a"},onAuthStateChanged:cb=>{window.setManager=cb;return ()=>{};}},user:{uid:"a"}})};');
      if(url.pathname==='/course-portal-common.js')return js('window.CoursePortal={call:window.mockReview};');
      if(url.pathname==='/config.js')return js('');
      const file=path.join(__dirname,'..',path.basename(url.pathname));
      return fs.existsSync(file)?r.fulfill({path:file}):r.abort();
    });
    const $=s=>page.locator(s), btn=name=>page.getByRole('button',{name,exact:true});
    const shot=async name=>{if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,'trial-'+name+'.png')});};
    const fit=async w=>{
      await page.setViewportSize({width:w,height:820});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
        [...document.querySelectorAll('dialog[open],.prt-body,.prt-roster,fieldset,.prt-edit,.prt-review,.prt-extra')]
          .every(e=>e.scrollWidth<=e.clientWidth+1)), 'overflow '+w);
    };
    await page.goto(base);
    await $('.prt-entry').waitFor();
    assert.match(await $('.pra-period').innerText(),/老師提醒已關閉/);
    await $('.prt-entry').click();
    await $('[data-demo]').waitFor();
    assert.equal(await $('.pra-choices,.pra-panel,.pra-decide').count(),0);
    for(const w of [1120,320,390]){await fit(w);if(w>320)await shot(w);}
    await $('[data-demo]').click();
    await $('#prt-title').waitFor();
    await shot('form');
    await $('[data-ok]').scrollIntoViewIfNeeded();await shot('options');
    assert.equal(await $('.prt-lookup,.prt-records,.prt-scroll,.prb-card details,.prb-card select').count(),0);
    assert.equal(await $('.yc-term').count(),3);
    assert.equal(await $('.yc-day time').count(),10);
    assert.equal(await $('.yc-img').count(),2);
    assert.match(await $('.prb-card').innerText(),/未繳費/);
    assert(await $('form').isHidden());
    for(const w of [320,390,700,1120])await fit(w);
    await fit(390);
    await $('[data-issue]').click();
    await $('[name=fee]').selectOption('missing');
    assert.equal(await $('.prb input[type=date]').count(),0);
    assert.equal(await $('[name=feeYear1]').inputValue(),'2026');
    assert.ok(await $('[name=feeYear1]').isDisabled());
    assert.equal(await $('[name=feeMonth1] option').count(),6);
    await $('[name=feeMonth1]').selectOption('05');
    assert.equal(await $('[name=feeDay1] option').count(),4);
    await $('[name=feeMonth1]').selectOption('03');
    await $('[name=feeDay1]').selectOption('25');
    await $('textarea').fill('已核對實體上課證，3 月 25 日有蓋收費章。');
    for(const w of [320,390,700,1120])await fit(w);
    await fit(390);await shot('stamp');
    await btn('模擬送交教室核對').click();
    await $('[data-simulate]').waitFor();
    const diff=await $('.prt-diff').innerText();
    assert.match(diff,/2026\/04\/01 → 2026\/03\/25/);
    assert.match(diff,/未繳 → 2026\/04\/01/);
    assert.equal(await $('.prt-summary img').count(),0);
    await shot('proposal');await fit(320);
    await $('[data-simulate]').click();
    await btn('返回修改').click();
    assert.equal(await $('[name=feeMonth1]').inputValue(),'03');
    assert.equal(await $('[name=feeDay1]').inputValue(),'25');
    await $('textarea').fill('<img src=x onerror=alert(1)>');
    await $('[name=feeUnknown1]').check();
    await $('[name=lesson]').selectOption('extra');
    await $('[name=lessonCount]').selectOption('2');
    await $('[name=lessonUnknown1]').check();
    await $('[name=lessonMonth2]').selectOption('03');
    await $('[name=lessonDay2]').selectOption('01');
    await $('[type=submit]').click();
    await $('[data-simulate]').waitFor();
    assert.match(await $('.prt-review').innerText(),/補列於近半年紀錄前/);
    assert.match(await $('.prt-review').innerText(),/線上累計少記 1 次/);
    assert.match(await $('.prt-review').innerText(),/線上累計多記 2 堂/);
    assert.match(await $('.prt-review').innerText(),/另有 1 堂已核對近半年/);
    assert.match(await $('.prt-review').innerText(),/2026\/03\/01/);
    assert.doesNotMatch(await $('.prt-review').innerText(),/日期不詳|2026\/03\/25/);
    assert.match(await $('.prt-review').innerText(),/減少 2 堂/);
    assert.equal(await $('.prt-summary img').count(),0);
    await fit(320);
    await btn('返回修改').click();
    await $('[name=feeCount]').selectOption('2');
    await $('[name=feeUnknown2]').check();
    await $('[type=submit]').click();
    await $('.prt-warn').waitFor();
    assert.match(await $('.prt-review').innerText(),/線上累計少記 2 次/);
    assert.equal(await $('[data-simulate]').count(),0);
    await btn('結束試用').click();
    assert.equal(await $('textarea').count(),0);
    assert.equal(calls.length,2);
    await $('.prt-filters input').fill('學生2');
    assert.equal(await $('[data-row]').count(),1);
    await $('[data-row]').click();
    await $('.yc-ledger').first().waitFor();
    assert.equal(await $('.yc-ledger').count(),2);
    assert.match(await $('.yc-ledger').first().innerText(),/12月16日/);
    assert.match(await $('.yc-ledger').last().innerText(),/12月18日/);
    assert.equal(await $('.prb-card [data-pay-tuition]').count(),0);
    await $('[data-forgot]').click();await btn('返回修改').click();
    await $('[data-ok]').click();
    await btn('返回修改').click();
    await $('[data-issue]').click();
    await $('[name=course]').selectOption('1');
    await $('[name=lesson]').selectOption('paper');
    await $('[type=submit]').click();
    assert.match(await $('.prt-review').innerText(),/小提琴/);
    await btn('模擬完成核對').click();
    assert.equal(calls.length,3);
    await btn('結束試用').click();
    await $('.prt-filters input').fill('學生3');await $('[data-row]').click();
    await $('.yc-mark').first().waitFor();
    assert.match(await $('.yc-mark').first().innerText(),/待確認/);
    assert.equal(await $('.yc-mark').first().locator('img').count(),0);
    assert.equal(await $('.yc-mark').last().locator('img').count(),1);
    assert.match(await $('.yc-term').last().innerText(),/9月23日/);
    assert.match(await $('.yc-term').last().innerText(),/補簽到/);
    assert.doesNotMatch(await $('.yc-term').last().innerText(),/10月8日/);
    assert.equal(await $('.yc-term').last().locator('tbody tr').count(),4);
    await page.evaluate(()=>window.setManager(null));
    assert.equal(await $('dialog,.prt-rows').count(),0);
    owner=false;
    await page.goto(base+'?mode=teacher-preview');
    await page.getByText('請使用店主的管理者帳號進入試用。').waitFor();
    assert.equal(calls.length,4);
    assert.deepEqual(errors,[]);
    console.log('Passed: owner, closed reminders, sample date shift, unknown dates, manual review, teacher scope, mobile, auth change, zero writes.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
