'use strict';
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const live=process.env.PAYMENT_PUBLIC_TEST==='1';
const origin=live?'https://danny700808.github.io/play-card/':'https://portal.test/';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.EDGE_TEST_PATH,headless:true});
 try {
  const p=await browser.newPage({viewport:{width:390,height:746},deviceScaleFactor:1,isMobile:true,hasTouch:true});
  p.setDefaultTimeout(7000);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',r=>{
    const url=new URL(r.request().url());
    if(url.hostname==='www.gstatic.com')return r.fulfill({contentType:'application/javascript',body:'/* isolated */'});
    if(!url.href.startsWith(origin)||r.request().method()!=='GET')return r.abort();
    if(live)return r.continue();
    const file=path.resolve('.'+url.pathname);
    if(!file.startsWith(process.cwd()+path.sep)||!fs.existsSync(file))return r.abort();
    return r.fulfill({path:file});
  });
  await p.addInitScript(()=>{
    for(const storage of [localStorage,sessionStorage])storage.setItem('youzi.coursePortal.authStateMigration.20260805.v1','done');
    localStorage.setItem('youzi.coursePortal.student.session.v1','fixture');
    window.reports=[];
    window.firebase={apps:[{}],app:()=>({functions:region=>({httpsCallable:name=>async q=>{
      if(region!=='asia-east1')throw Error('wrong region');
      if(name==='coursePortalStudentDataTaiwan'&&q.section==='overview')return {data:{students:[{id:'a',name:'王小明',accessStatus:'active'}],selectedStudentId:'a',bindings:[],upcoming:[]}};
      if(name==='coursePortalLessonHistoryTaiwan'){
        const base={studentId:'a',subjectId:'g',subjectName:'木吉他',expectedAmount:2800,studentName:'王小明'};
        const pending=window.reports.length>0;
        const n=location.search.includes('one')?1:5, paid=location.search.includes('paid');
        const periods=Array.from({length:n},(_,i)=>({...base,id:'p'+i,periodNo:21+i,systemPeriodNo:i+1,
          lessonCount:4,usedCount:i===0?1:0,outstandingAmount:paid?0:2800,paidAmount:paid?2800:0}));
        const checkout=paid?[]:periods.map((r,i)=>({...base,id:'term-'+i,targetPeriodId:r.id,nextPeriodNo:r.periodNo,
          nextSystemPeriodNo:i+1,status:pending&&i===0?'pending_review':'payment_due',remainingAmount:2800}));
        if(location.search.includes('other'))checkout.push({...base,subjectId:'b',id:'other-debt',targetPeriodId:'t2',status:'payment_due',remainingAmount:2800});
        if(location.search.includes('waiting'))checkout[2].status='pending_review';
        checkout.push({...base,id:'advance',prepaySourceId:'p'+(n-1),prepayCount:pending?2:1,status:pending?'pending_review':'payment_due'});
        return {data:{periods,lessons:[{periodId:'p0',status:'attended',date:'2026-12-17'}],tuitionPayment:{checkout}}};
      }
      if(name==='coursePortalStudentSubmitTuitionPayment'){
        window.reports.push(q);return {data:{ok:true,message:'已收到匯款資料，核對完成後會再通知您。'}};
      }
      throw Error('unexpected '+name);
    }})})};
  });
  const go=async query=>{await p.goto(origin+'student-course-portal.html?checkout=1217&'+query);await p.waitForSelector('.yc-term');};
  const capture=async name=>{if(process.env.PAYMENT_SCREEN_DIR)await p.screenshot({path:path.join(process.env.PAYMENT_SCREEN_DIR,name+'.png')});};
  const total=()=>p.locator('#tuitionPaymentSummary').innerText();
  const bank=p.getByRole('button',{name:/1\s*轉帳繳款/});
  const onsite=p.getByRole('button',{name:/2\s*現場繳款/});
  const compact=async selector=>{
    const button=await p.locator(selector).boundingBox();
    assert(button.height>=44 && button.height<52 && button.width<180,selector+' is compact and tappable');
  };
  await go('one');
  await p.locator('.yc-pay-now').click();
  assert.match(await total(),/2,800/);
  assert.equal(await p.locator('#onsitePaymentPanel input,#onsitePaymentPanel button,[value=onsite]').count(),0);
  assert(await bank.isVisible() && await onsite.isVisible());
  assert(!await p.isVisible('#bankTransferPanel') && !await p.isVisible('#onsitePaymentPanel'));
  await capture('single');
  await onsite.click();
  assert.equal(await onsite.getAttribute('aria-expanded'),'true');
  assert.match(await p.innerText('#onsitePaymentPanel'),/櫃檯.*無需回報匯款/);
  assert(!await p.isVisible('#reportTransfer') && !await p.isVisible('#tuitionPaymentForm'));
  await capture('onsite');
  await bank.click();
  assert.equal(await onsite.getAttribute('aria-expanded'),'false');
  assert.equal(await bank.getAttribute('aria-expanded'),'true');
  assert(!await p.isVisible('#onsitePaymentPanel') && await p.isVisible('#copyTuitionAccount'));
  await compact('#reportTransfer');
  await capture('transfer');
  await p.click('[data-close-tuition-payment]');
  await p.locator('.yc-pay-now').click();
  assert.equal(await p.locator('.pay-methods button[aria-expanded=true]').count(),0);
  assert.deepEqual(await p.evaluate(()=>window.reports),[]);
  await go('many');
  await p.locator('.yc-pay-now').first().click();
  const locked=async expected=>{
    assert.equal(await p.isDisabled('#addAdvance'),expected);
    assert.equal(await p.isDisabled('#moreAdvance'),expected);
    if(expected){
      assert(await p.isDisabled('#lessAdvance'));
      assert(!await p.isChecked('#addAdvance'));
      assert.match(await total(),/預繳 0 期/);
    }
  };
  await locked(true);await capture('locked');
  await p.click('#paySelectAll');assert.match(await total(),/14,000/);await locked(false);
  await p.click('#moreAdvance');await p.click('#moreAdvance');
  assert.match(await total(),/19,600/);
  await p.locator('#unpaidTerms label').nth(1).click();
  await locked(true);assert.match(await total(),/11,200/);
  assert(!await p.isDisabled('#reportTransfer'));
  await p.locator('#unpaidTerms label').nth(1).click();
  await locked(false);assert.match(await total(),/14,000/);
  await p.click('#paySelectAll');assert(await p.isDisabled('#reportTransfer'));
  await locked(true);await p.click('#paySelectAll');await locked(false);
  await p.click('#addAdvance');await p.click('#moreAdvance');
  assert.match(await total(),/19,600/);
  for(const [width,height] of [[320,610],[360,660],[375,667],[390,746],[430,790],[768,900]]){
    await p.setViewportSize({width,height});
    for(const option of [onsite,bank]){
      await option.click();
      const boxes=await p.locator('.pay-methods button').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect()));
      assert.equal(boxes[0].y,boxes[1].y);
      assert.equal(boxes[0].width,boxes[1].width);
      assert(boxes[0].height>=44 && boxes[1].right<=width);
      assert(await p.locator('.payment-sheet').evaluate(e=>e.scrollWidth===e.clientWidth));
      assert.match(await total(),/19,600/);
    }
    const metrics=await p.locator('.payment-sheet').evaluate(e=>[e.scrollWidth-e.clientWidth,e.scrollHeight-e.clientHeight,e.getBoundingClientRect().bottom,document.querySelector('.student-bottom-tabs').getBoundingClientRect().top]);
    console.log(width,metrics);
    assert(metrics[0]===0&&metrics[2]<=metrics[3]+1);
    const report = await p.locator('#reportTransfer').boundingBox();
    assert(report.y+report.height<=metrics[2]);
    assert((await p.locator('[data-close-tuition-payment]').boundingBox()).y>=0);
    await capture('multi-'+width);
  }
  await p.setViewportSize({width:390,height:746});
  await p.click('#showCheckoutQR');
  await p.waitForFunction(()=>document.querySelector('.payment-qr-frame img').naturalWidth>0);
  await compact('#qrReport');
  assert(!await p.isVisible('#chooseFees'));await capture('qr');
  await p.click('#qrReport');
  assert.equal(await p.inputValue('[name=payerName]'),'王小明');
  assert(await p.inputValue('#transferDate'));assert(await p.inputValue('[name=transferTime]'));
  await p.fill('#transferLast5','01234');
  await compact('#submitTuitionPayment');
  await capture('report');
  await p.click('#checkoutBack');assert.match(await total(),/19,600/);
  await p.click('#reportTransfer');await p.fill('[name=payerName]','測試家長');
  await p.setInputFiles('#tuitionReceiptFile','student-fee-mark.png');
  await p.waitForSelector('#tuitionReceiptPreview:visible');await p.click('#submitTuitionPayment');
  await p.waitForSelector('.yc-pending');
  const reports=await p.evaluate(()=>window.reports);
  assert.equal(reports.length,1);
  const r=reports[0];
  assert.equal(r.expectedAmount,19600);assert.equal(r.prepayCount,2);assert.equal(r.prepaySourceId,'p4');
  assert.equal(r.transferLast5,'01234');assert.equal(r.payerName,'測試家長');assert.deepEqual(r.periodIds,['p0','p1','p2','p3','p4']);
  assert.match(r.receiptDataUrl,/^data:image/);assert.equal(r.checkoutVersion,1);assert.equal(r.paymentMethod,'bank_transfer');
  for(const state of ['waiting','other']){
    await go(state);await p.locator('.yc-pay-now').first().click();await p.click('#paySelectAll');
    await locked(true);assert(!await p.isDisabled('#reportTransfer'));
  }
  await go('paid');await p.locator('[data-pay-tuition]').click();
  assert.match(await total(),/2,800/);assert(!await p.isVisible('#unpaidGroup'));await locked(false);
  assert.deepEqual(errors,[]); console.log(live?'Published UI / isolated billing OK':'Local checkout OK');
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
