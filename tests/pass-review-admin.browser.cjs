'use strict';
// Runs the same entry page and manager UI as production. All network requests are intercepted.
const {chromium} = require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const root=path.resolve(__dirname,'..');
const request={id:'c02',amount:2800,subjectName:'鋼琴',periodId:'p2',periodNo:2,paidDate:'2026-10-06',
  status:'pending',version:8,createdAtText:'2026-12-19 09:30',note:'<img src=x onerror="window.unexpected=true">',hasPhoto:true};
const first={studentName:'王小明',studentId:'s1',teacherId:'t1',teacherName:'陳老師',status:'pending',
  checked:true,bound:false,canInvite:false,requests:[request]};
const row2={...first,studentName:'陳思妤',studentId:'s2',teacherId:'t2',teacherName:'張老師',status:'done',canInvite:true,requests:[]};
const rows=[first,row2,{...row2,studentName:'林子樂',studentId:'s3',bound:true},
  {...row2,studentId:'s4',studentName:'許佳恩',status:'forgot',canInvite:false,checked:false}];
const history={periods:[1,2,3].map(i=>({id:'p'+i,subjectName:'鋼琴',subjectId:'music',
  studentId:'s1',teacherId:'t1',expectedAmount:2800,paidAmount:i===2?0:2800,outstandingAmount:i===2?2800:0,
  periodNo:i,usedCount:1,lessonCount:4,paymentState:i===2?'pending_review':'',passPaymentPending:i===2,
  transactions:i===2?[]:[{date:i===1?'2026-09-01':'2026-11-02',amount:2800}]})),
  lessons:[{date:'2026-10-06',status:'attended',periodId:'p2'}]};
const photoData='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRjEAAAAASUVORK5CYII=';
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.EDGE_TEST_PATH});
  const errors=[], writes=[];
  try {
    const page=await browser.newPage({viewport:{width:390,height:800},isMobile:true});
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(4500);
    let timeout=false,delay=false;
    await page.exposeFunction('mockReview',async(name,data)=>{
      assert.equal(name,'coursePortalPassReviewAdmin');
      if (data.action==='list') return {enabled:true,start:'2026-12-19',end:'2027-01-18',today:'2026-12-19',rows};
      if (data.action==='detail') {
        if (delay) await new Promise(r=>setTimeout(r,300));
        const row=rows.find(r=>r.studentId===data.studentId && r.teacherId===data.teacherId);
        assert(row);
        if (row.studentId==='demo') {
          const approved=row.status==='done';
          const periods=[1,2].map(i=>({id:'g'+i,subjectName:'木吉他',subjectId:'g',
            studentId:'demo',teacherId:'t1',expectedAmount:2800,paidAmount:i===1||approved?2800:0,
            outstandingAmount:i===1||approved?0:2800,periodNo:i,usedCount:i===1?2:approved?1:0,lessonCount:4,
            transactions:i===1||approved?[{date:i===1?'2026-09-23':'2026-11-25',amount:2800}]:[]}));
          const lessons=['2026-10-01','2026-11-06'].map((date,i)=>({date,periodId:'g1',status:'attended',late:!i}));
          if(approved) lessons.push({date:'2026-12-16',status:'attended',periodId:'g2'});
          return {row,history:{periods,lessons,reviewFrom:'2026-06-23',reviewThrough:'2026-12-23'}};
        }
        return {row,history,photoData:data.id?photoData:''};
      }
      writes.push(data);
      await new Promise(r=>setTimeout(r,120));
      if(timeout) throw Error('無法確認結果');
      if (data.id==='delta') {
        const row=rows.find(r=>r.studentId==='demo'),q=row.requests[0];
        assert.equal(q.status,'pending');
        assert.equal(data.version,q.version);
        assert.equal(data.confirmed,true);
        assert(['approve','reject'].includes(data.action));
        q.status=data.action==='approve'?'approved':'returned';
        q.reason=data.reason;
        q.version++;
        row.canInvite=q.status==='approved';
        row.status=row.canInvite?'done':'returned';
        return {ok:true};
      }
      request.status={approve:'approved',photo:'photo',reject:'returned'}[data.action];
      first.status=request.status==='approved'?'done':request.status;
      return {ok:true};
    });
    await page.route('**/*',r=>{
      const url=new URL(r.request().url());
      if(url.hostname==='review.test'){
        if(url.pathname==='/manager-auth.js')return r.fulfill({contentType:'application/javascript',body:
          `window.YZManagerAuth={requireManagerSession:async()=>({auth:{currentUser:{uid:'a'},onAuthStateChanged:callback=>{window.setManager=callback;return ()=>{};}},user:{uid:'a'}})};`});
        if(url.pathname==='/course-portal-common.js')return r.fulfill({contentType:'application/javascript',
          body:'window.CoursePortal={call:window.mockReview};'});
        if(url.pathname==='/config.js')return r.fulfill({contentType:'application/javascript',body:'/* offline */'});
        const file=path.join(root,path.basename(url.pathname));
        if(fs.existsSync(file))return r.fulfill({path:file});
      }
      if(url.hostname==='www.gstatic.com')return r.fulfill({contentType:'application/javascript',body:'/* offline */'});
      return r.abort();
    });
    await page.goto('https://review.test/pass-review-admin.html');
    const dialog=page.locator('dialog'),open=()=>page.locator('[data-open]').first().click();
    const close=()=>page.click('[aria-label="關閉明細"]');
    const refresh=async()=>{first.status=request.status='pending';await page.click('.pra-refresh');await page.waitForSelector('[data-open]');};
    const screenshot=async name=>{if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,name+'.png')});};
    const fits=async()=>assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
      [...document.querySelectorAll('dialog[open],.pra-panel,.pra-entry,.pra-detail')].every(e=>e.scrollWidth<=e.clientWidth+1)));
    const width=async w=>{await page.setViewportSize({width:w,height:830});await fits();};
    await page.waitForSelector('[data-open]');
    for(const w of [320,390,700,1120]){await width(w);if(w===390||w===1120)await screenshot('admin-list-'+w);}
    await width(390);
    await open();
    const approve=dialog.getByRole('button',{name:'確認補登'});
    await approve.waitFor();
    assert(await approve.isDisabled());
    assert.equal(await dialog.locator('.pra-note img').count(),0);
    assert.match(await dialog.innerText(),/2026\/09\/01/);
    assert.match(await dialog.innerText(),/2026\/11\/02/);
    await screenshot('admin-dialog');
    await dialog.locator('.pra-attachment summary').click();
    await page.waitForFunction(()=>document.querySelector('.pra-attachment img').naturalWidth>0);
    await dialog.locator('.pra-history summary').first().click();
    await dialog.locator('.yc-info').waitFor();
    assert.equal(await dialog.locator('[data-pay-tuition]').count(),0);
    for(const w of [320,390,700,1120])await width(w);
    await width(390);
    await dialog.locator('[name=confirmed]').check();
    await approve.evaluate(b=>{b.click();b.click();});
    await page.getByText('已依原繳費日補登。',{exact:true}).waitFor();
    assert.deepEqual(writes,[{action:'approve',id:'c02',version:8,reason:'',confirmed:true}]);
    assert.equal(await dialog.locator('img').count(),0);
    await page.selectOption('.pra-filter','approved');
    await open();
    await dialog.locator('.pra-ticket').waitFor();
    assert.equal(await dialog.locator('form').count(),0);
    await close();
    await page.selectOption('.pra-filter','pending');
    await refresh();
    await open();
    await dialog.locator('[data-mode=reject]').click();
    const submit=dialog.locator('.pra-comment [type=submit]');
    await dialog.locator('textarea').fill('  ');
    assert(await submit.isDisabled());
    await dialog.locator('textarea').fill('請確認原收據');
    await submit.click();
    await page.getByText('已退回申請。',{exact:true}).waitFor();
    assert.equal(writes.at(-1).reason,'請確認原收據');
    await refresh();
    await open();
    await dialog.locator('[data-mode=photo]').click();
    await submit.click();
    await page.getByText('已請老師補充上課證照片。',{exact:true}).waitFor();
    assert.equal(writes.at(-1).action,'photo');
    assert(writes.at(-1).reason);
    history.periods[1].passPaymentPending=false;
    await refresh();
    await open();
    await dialog.locator('.pra-error').waitFor();
    assert.equal(await approve.count(),0);
    await close();
    history.periods[1].passPaymentPending=true;
    timeout=true;
    await open();
    await dialog.locator('[name=confirmed]').check();
    await approve.click();
    await dialog.locator('.pra-error').waitFor();
    assert(await approve.isDisabled());
    await dialog.getByRole('button',{name:'關閉並重新整理'}).click();
    await page.waitForSelector('[data-open]');
    delay=true;
    await open();await close();
    await page.click('[data-go=invite]');
    await open();
    await dialog.getByText('陳思妤',{exact:true}).first().waitFor();
    assert.equal(await dialog.locator('.pra-ticket').count(),0);
    await close();
    await page.click('[data-go=bound]');
    assert.match(await page.locator('.pra-list').innerText(),/林子樂/);
    await page.selectOption('.pra-filter','all');
    await page.fill('.pra-find input','許佳');
    assert.equal(await page.locator('[data-open]').count(),1);
    await page.fill('.pra-find input','');
    await page.selectOption('.pra-teachers','t1');
    assert.equal(await page.locator('[data-open]').count(),1);
    // Formal teacher pilot. A manager should see what will change without
    // receiving a payment, touching a schedule or sending an invitation here.
    delay=timeout=false;
    const delta={kind:'report',id:'delta',version:1,status:'pending',subjectName:'木吉他',subjectId:'g',
      createdAtText:'2026-12-23 19:30',fee:{type:'missing',dates:['2026-11-25'],unknown:0},
      lesson:{type:'missing',dates:['2026-12-16'],unknown:0},
      plan:{warnings:[],changes:[{id:'g2',number:2,amount:2800,before:'未繳',after:'2026-11-25'}],
        lessons:[{id:'g2',number:2,before:0,after:1,capacity:4,added:['2026-12-16'],removed:[]}]}};
    const live={...first,studentId:'demo',teacherName:'黃銘廷',studentName:'測試生',
      reviewFrom:'2026-06-23',reviewThrough:'2026-12-23',requests:[delta],status:'pending'};
    rows.splice(0,rows.length,live);
    await page.click('[data-go=pending]');
    await page.click('.pra-refresh');
    await page.getByText('測試生',{exact:true}).waitFor();
    await width(390);await screenshot('admin-pilot-list');await open();
    await dialog.locator('.pra-change').waitFor();
    assert.match(await dialog.innerText(),/繳費少記 1 次/);
    assert.match(await dialog.innerText(),/上課少記 1 堂/);
    assert.match(await dialog.innerText(),/未繳 → 2026\/11\/25/);
    assert.match(await dialog.innerText(),/0 → 1 堂/);
    assert.equal(await dialog.locator('[data-mode=photo]').count(),0);
    const check=dialog.locator('[name=confirmed]'),confirm=dialog.locator('.pra-decide button[type=submit]');
    assert.ok(await confirm.isDisabled());
    for(const w of [320,390,700,1120])await width(w);
    await width(390);
    await check.check();
    await screenshot('admin-pilot-review');
    const previous=writes.length;
    await confirm.evaluate(b=>{b.click();b.click()});
    await dialog.locator('.pra-next').waitFor();
    assert.equal(writes.length,previous+1);
    assert.deepEqual(writes.at(-1),{action:'approve',id:'delta',version:1,reason:'',confirmed:true});
    assert.match(await dialog.innerText(),/邀請家長綁定/);
    assert.match(await dialog.locator('.pra-pass').innerText(),/11月25日/);
    assert.match(await dialog.locator('.pra-pass').innerText(),/12月16日/);
    assert.equal(await dialog.locator('form,[data-pay-tuition]').count(),0);
    await screenshot('admin-pilot-result');
    await width(320);await width(390);await close();
    async function resubmit(){
      live.status=delta.status='pending';live.canInvite=false;
      delta.version++;
      await page.click('.pra-refresh');
      await page.locator('[data-open]').waitFor();
      await open();await dialog.locator('.pra-report').waitFor();
    }
    delta.fee=delta.lesson={type:'same',dates:[],unknown:0};
    delta.plan={changes:[],lessons:[],warnings:[]};
    await resubmit();
    assert.match(await dialog.innerText(),/核對無誤/);
    assert.match(await dialog.innerText(),/沒有線上繳費或堂數異動/);
    assert.equal(await check.count(),1);
    await close();
    delta.fee={type:'extra',unknown:1,dates:[]};
    delta.plan.warnings=['需核對 <img src=x>'];
    await resubmit();
    assert.match(await dialog.innerText(),/待教室核帳/);
    assert.match(await dialog.innerText(),/找不到日期/);
    assert.equal(await dialog.locator('.pra-error img').count(),0);
    assert.equal(await confirm.count(),0);
    await dialog.locator('[data-mode=reject]').click();
    await dialog.locator('textarea').fill('請核實原收費章');
    await submit.click();
    await page.getByText('已退回，老師可依原因修正後重送。',{exact:true}).waitFor();
    assert.equal(writes.at(-1).reason,'請核實原收費章');
    await page.selectOption('.pra-filter','returned');
    await open();await dialog.locator('.pra-report').waitFor();
    assert.match(await dialog.innerText(),/請核實原收費章/);
    assert.equal(await dialog.locator('form').count(),0);
    await page.evaluate(()=>window.setManager(null));
    assert.equal(await page.locator('.pra-entry').count(),0);
    assert(!await page.evaluate(()=>window.unexpected));
    assert.deepEqual(errors,[]);
    console.log('Manager offline tests passed: width, ledger, photo, approve, reject, supplement, conflicting payment, timeout, stale detail, filters, sign-out.');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
