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
    const lookup=$('.prt-lookup input');
    await lookup.fill('2026-03-01');assert.match(await $('.prt-records [role=status]').innerText(),/有繳費紀錄/);
    await lookup.fill('2026-03-25');assert.match(await $('.prt-records [role=status]').innerText(),/查無/);
    await $('input[name=lesson][value=same]').check();
    await $('input[name=fee][value=missing]').check();
    await $('[name=feeDay1]').fill('2026-03-25');
    await $('textarea').fill('已核對實體上課證，3 月 25 日有蓋收費章。');
    for(const w of [320,390,700,1120])await fit(w);
    await fit(390);await shot('stamp');
    await btn('模擬送出核對結果').click();
    await $('[data-simulate]').waitFor();
    const diff=await $('.prt-diff').innerText();
    assert.match(diff,/2026\/04\/01 → 2026\/03\/25/);
    assert.match(diff,/未繳 → 2026\/04\/01/);
    assert.equal(await $('.prt-summary img').count(),0);
    await shot('proposal');await fit(320);
    await $('[data-simulate]').click();
    await btn('返回修改').click();
    assert.equal(await $('[name=feeDay1]').inputValue(),'2026-03-25');
    await $('textarea').fill('<img src=x onerror=alert(1)>');
    await $('[name=fee][value=older]').check();
    assert(await $('[name=feeDay1]').isHidden());
    await $('[type=submit]').click();
    await $('[data-simulate]').waitFor();
    assert.match(await $('.prt-review').innerText(),/已繳・日期不詳/);
    await btn('返回修改').click();
    assert.equal(await $('.prt-summary img').count(),0);
    await $('[name=fee][value=missing]').check();
    await $('[name=feeUnknown1]').check();
    await $('[name=lesson][value=extra]').check();
    await $('[name=lessonCount]').selectOption('2');
    await $('[name=lessonUnknown1]').check();
    await $('[name=lessonDay2]').fill('2026-03-01');
    await $('[type=submit]').click();
    await $('[data-simulate]').waitFor();
    assert.match(await $('.prt-review').innerText(),/已繳・日期不詳/);
    assert.match(await $('.prt-review').innerText(),/減少 2 堂/);
    await fit(320);
    await btn('返回修改').click();
    await $('[name=feeCount]').selectOption('2');
    await $('[name=feeUnknown2]').check();
    await $('[type=submit]').click();
    await $('.prt-warn').waitFor();
    assert.equal(await $('[data-simulate]').count(),0);
    await btn('結束試用').click();
    assert.equal(await $('textarea').count(),0);
    assert.equal(calls.length,2);
    await $('.prt-filters input').fill('學生2');
    assert.equal(await $('[data-row]').count(),1);
    await $('[data-row]').click();
    await btn('鋼琴 · 1 期').click();
    assert.match(await $('.prt-scroll').innerText(),/12\/16/);
    assert.doesNotMatch(await $('.prt-scroll').innerText(),/12\/18/);
    await $('[data-forgot]').click();await btn('返回修改').click();
    await $('[name=lesson][value=paper]').check();
    await $('[name=fee][value=same]').check();
    await $('[type=submit]').click();
    await btn('模擬完成核對').click();
    assert.equal(calls.length,3);
    await page.evaluate(()=>window.setManager(null));
    assert.equal(await $('dialog,.prt-rows').count(),0);
    owner=false;
    await page.goto(base+'?mode=teacher-preview');
    await page.getByText('請使用店主的管理者帳號進入試用。').waitFor();
    assert.equal(calls.length,3);
    assert.deepEqual(errors,[]);
    console.log('Passed: owner, closed reminders, sample date shift, unknown dates, manual review, teacher scope, mobile, auth change, zero writes.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
