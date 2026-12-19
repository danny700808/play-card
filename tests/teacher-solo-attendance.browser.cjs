'use strict';
// Run with Playwright, optional EDGE_TEST_PATH and SHOTS. All network requests are intercepted.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
  const browser = await chromium.launch({executablePath:process.env.EDGE_TEST_PATH, headless:true});
  try {
    const page = await browser.newPage({viewport:{width:390,height:780}, deviceScaleFactor:2, isMobile:true, hasTouch:true, timezoneId:'Asia/Taipei'});
    const errors = [], prompts = [];
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { prompts.push(dialog.message()); return dialog.dismiss(); });
    await page.clock.setFixedTime(new Date('2026-12-19T16:15:00+08:00'));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'portal.test' && /^\/[\w.-]+\.(html|js|css)$/.test(url.pathname)) {
        const file = path.resolve(__dirname, '..', url.pathname.slice(1));
        if (fs.existsSync(file)) return route.fulfill({path:file});
      }
      if (url.hostname === 'www.gstatic.com') return route.fulfill({contentType:'application/javascript',body:''});
      return route.abort();
    });
    const names = process.env.SOLO_DEMO_NAMES ? JSON.parse(process.env.SOLO_DEMO_NAMES) : ['小晴', '小傑'];
    await page.addInitScript(names => {
      for (const store of [localStorage,sessionStorage]) store.setItem('youzi.coursePortal.authStateMigration.20260805.v1','done');
      localStorage.setItem('youzi.coursePortal.teacher.session.v1','fixture');
      const members = names.map((name,i) => ({id:'m'+i,name}));
      const row = {id:'slot',teacherId:'fixture',sourceId:'source',fixedCourseId:'fixed',date:'2026-12-19',
        startTime:'16:00',endTime:'17:00',status:'scheduled',type:'fixed',studentIds:['shared'],studentNames:[names.join('＋')],
        subjectName:'小提琴',roomName:'一號教室',soloMembers:members,own:true};
      const other = {...row,id:'other',fixedCourseId:'other',studentIds:['other'],startTime:'17:00',endTime:'18:00',studentNames:['小安'],soloMembers:[]};
      window.calls = [];
      window.firebase={apps:[{}],app:()=>({functions:()=>({httpsCallable:name=>async q=>{
        if (name.startsWith('coursePortalTeacherAttendanceV2')) {
          window.calls.push(q);
          const soloLesson={...q.soloLesson, memberName:members.find(m=>m.id===q.soloLesson.memberId).name, originalAmount:1000, lessonNo:4};
          if (q.attendancePreview) return {data:{attendancePreview:true,lateFee:0,soloLesson}};
          Object.assign(row,{status:'attended',soloLesson});
          return {data:{ok:true,soloLesson,message:'已完成簽到。'}};
        }
        if (name.startsWith('coursePortalTeacherData')) {
          if (q.refreshDates) window.refreshed = true;
          return {data:{teacher:{id:'fixture',name:'示範老師'},hours:{start:10,end:21},
            events:[row,other],roster:[],subjects:[],rooms:[],weekStart:q.weekStart,refreshDates:q.refreshDates,
            payroll:q.payrollOnly ? [{date:row.date,studentName:row.studentNames[0],soloLesson:row.soloLesson,
              lessonPrice:700,allotRate:.6,teacherAmount:420}] : []}};
        }
        return {data:{}};
      }})})};
    }, names);
    const shot = async name => {
      if (!process.env.SHOTS) return;
      fs.mkdirSync(process.env.SHOTS,{recursive:true});
      await page.screenshot({path:path.join(process.env.SHOTS,name+'.png'),animations:'disabled'});
    };
    await page.goto('https://portal.test/teacher-course-portal.html');
    const slot = page.locator('[data-event="slot"]');
    const actions = page.locator('#teacherQuickActions');
    await page.locator('[data-event="other"]').click();
    assert.equal(await actions.locator('[data-quick-solo]').count(),0);
    await page.locator('#closeTeacherQuick').click();
    await slot.click();
    assert.equal(await actions.locator('[data-quick-attendance]').innerText(),'雙人簽到');
    assert.equal(await actions.locator('[data-quick-state="leave"]').count(),1);
    await shot('01-actions');
    await actions.getByText('本堂單人簽到',{exact:true}).click();
    const form = actions.locator('.teacher-solo-form');
    assert.equal(await form.locator('button').count(),1);
    assert.equal(await form.locator('input:checked').count(),0);
    await shot('02-select');
    const button = form.getByRole('button',{name:'確認簽到'});
    await button.click();
    assert.equal(await form.getByRole('alert').count(),0);
    assert.equal(await form.locator('input[type=radio]').first().evaluate(el=>el===document.activeElement),true);
    await form.locator('input[type=radio]').first().check();
    const amount = form.locator('[name=amount]');
    assert.equal(await amount.inputValue(),'');
    assert.equal(await amount.getAttribute('placeholder'),null);
    assert.equal(await form.locator('.teacher-solo-price').innerText().then(s=>s.replace(/\s/g,'')),'本堂應收學費NT$元');
    for (const value of ['', '  ', '-1', '0', '1000000', '88.5', '1e3']) {
      await amount.fill(value);
      await button.click();
      assert.equal(await form.getByRole('alert').count(),0);
      assert.equal(await amount.evaluate(el=>el===document.activeElement),true);
      if (!value) {
        await amount.press('Enter');
        if (process.env.SHOTS) await form.screenshot({path:path.join(process.env.SHOTS,'blank-fee-check.png'),animations:'disabled'});
      }
    }
    assert.equal(await page.evaluate(()=>window.calls.length),0);
    await page.locator('#closeTeacherQuick').click();
    await slot.click();
    await actions.locator('[data-quick-solo]').click();
    await form.locator('input[type=radio]').first().check();
    await amount.fill('700');
    await amount.blur();
    for (const width of [320,360,430,390]) {
      await page.setViewportSize({width,height:780});
      assert.equal(await form.evaluate(f=>f.scrollWidth<=f.clientWidth+1),true,'overflow at '+width);
    }
    await shot('03-filled');
    await button.click();
    await page.waitForFunction(()=>window.refreshed);
    await slot.getByText('本堂單人',{exact:true}).waitFor();
    const calls = await page.evaluate(()=>window.calls);
    assert.deepEqual(calls.map(q=>q.attendancePreview),[true,false]);
    for(const q of calls) {
      assert.deepEqual(q.soloLesson,{memberId:'m0',amount:700});
      assert.equal(q.sourceCourseId,'fixed');
      assert.equal(q.sourceDate,'2026-12-19');
    }
    assert.deepEqual(prompts,[]);
    assert.equal(await slot.locator('strong').innerText(),names[0]+'・小提琴');
    assert.equal((await slot.innerText()).split(names[0]).length,2);
    assert.ok(!(await slot.innerText()).includes(names[1]));
    assert.ok(await slot.locator('em').evaluate(el=>parseFloat(getComputedStyle(el).fontSize)>=11));
    assert.match(await slot.innerText(),/已簽到/);
    assert.doesNotMatch(await page.locator('[data-panel=schedule]').innerText(),/700/);
    if (process.env.SHOTS) {
      await page.locator('.week-scroll').evaluate(el=>el.scrollTop=el.scrollHeight);
      await page.locator('#portalToast.show').waitFor({state:'hidden'});
      await shot('04-calendar');
    }
    await slot.click();
    const status = await actions.locator('.teacher-solo-status').innerText();
    assert.ok(status.includes(names[0]) && status.includes('700'));
    assert.equal(await actions.locator('[data-quick-solo]').count(),0);
    await shot('04-signed');
    await page.locator('#closeTeacherQuick').click();
    await page.locator('[data-tab=payroll]').click();
    await page.locator('#payrollList .payroll-lines').first().waitFor();
    const payroll = await page.locator('#payrollList').innerText();
    assert.ok(payroll.includes('僅'+names[0]+'上課') && payroll.includes('420'));
    await shot('05-payroll');
    for (const fee of [2000, 2001]) {
      await page.reload();
      await slot.click();
      await actions.locator('[data-quick-solo]').click();
      await form.locator('input[type=radio]').last().check();
      assert.equal(await amount.inputValue(),'');
      await amount.fill(String(fee));
      assert.equal(await page.evaluate(()=>window.calls.length),0);
      await button.click();
      await page.waitForFunction(()=>window.refreshed);
      const submitted=await page.evaluate(()=>window.calls);
      assert.deepEqual(submitted.map(q=>q.attendancePreview),[true,false]);
      assert.deepEqual(submitted[1].soloLesson,{memberId:'m1',amount:fee});
    }
    assert.deepEqual(prompts,[]);
    assert.deepEqual(errors,[]);
    console.log('Solo teacher attendance passed on mobile with mock-only sign-in and payroll.');
  } finally {
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
