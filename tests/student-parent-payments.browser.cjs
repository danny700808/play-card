const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const {webkit,chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root=process.cwd();
const screenshots=process.env.PAYMENT_SCREEN_DIR || path.join(root,'..');
(async()=>{
 const browser=process.env.EDGE_TEST_PATH?await chromium.launch({headless:true,executablePath:process.env.EDGE_TEST_PATH}):await webkit.launch({headless:true});
 const page=await browser.newPage({viewport:{width:390,height:844}});const errors=[];
 await page.clock.install();
 page.setDefaultTimeout(5000);
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());const file=path.join(root,u.pathname.slice(1));
  if(u.hostname!=='portal.test'||!fs.existsSync(file))return route.abort();
  let body=fs.readFileSync(file);if(file.endsWith('.html'))body=Buffer.from(body.toString().replace(/<script\b[^>]*src=[^>]*>[\s\S]*?<\/script>/gi,''));
  return route.fulfill({body,contentType:file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'text/javascript'});
 });
 await page.addInitScript(()=>{
  window.calls=[];window.historyResolvers=[];window.savedReminders={};window.pending=new Set();
  window.CoursePortal={escapeHtml:s=>String(s||''),money:n=>'$'+n,installAuth(){},exchangeAccess:async()=> 'mock',isSessionAuthError:()=>false,toast(){},setSession(){},loading(){},
   call:async(name,input)=>{
    window.calls.push({name,...input});
    if(name==='coursePortalUpdateStudentReminder'){window.savedReminders={studentId:input.studentId,hideRental:input.hideRental,reminderContactBook:input.reminderContactBook,reminderPayment:input.reminderPayment};return {ok:true};}
    if(name==='coursePortalStudentBindingAccounts'){
      if(input.action==='request-add')return {status:'pending',lineQueued:false};
      if(input.action==='request-removal') {window.pending.add(input.bindingId);return {status:'pending',lineQueued:true};}
      return {accounts:[{id:'own',name:'測試 LINE 名稱',nameSource:'LINE 名稱',relationship:'本人',mine:true},
        {id:'peer',name:'p***@example.com',nameSource:'Email',relationship:'其他監護人',mine:false}]
        .map(row=>({...row,version:'v',pending:window.pending.has(row.id)}))};
    }
    if(name==='coursePortalLessonHistory')return new Promise(resolve=>window.historyResolvers.push(resolve));
    if(input.section==='contact')return {fromDate:'2026-08-01',contactBook:[{studentId:input.studentId,id:'post',date:'2026-09-10',text:'練習內容',images:[]}]};
    if(input.section==='overview')return {selectedStudentId:input.studentId||'a',students:[{id:'a',name:'測試甲',accessStatus:'active'},{id:'b',name:'測試乙',accessStatus:'active'}],bindings:[window.savedReminders],teachers:[{teacherId:'t',teacherName:'測試甲'},...(input.studentId==='b'?[]:[{teacherId:'other',teacherName:'測試乙'}])],upcoming:[{date:'2026-09-12',startTime:'12:00',endTime:'13:00',studentIds:[input.studentId||'a'],teacherName:'老師',subjectName:'鋼琴'}],periods:[],attendance:[],contactBook:[],tuitionPayment:{requests:[]}};
    throw new Error(name);
   }};
 });
 // Shared view must exist before the inline boot code.
 await page.addInitScript({content:['course-lesson-units.js','student-class-pass.js'].map(f=>fs.readFileSync(path.join(root,f),'utf8')).join('\n')});
 await page.goto('http://portal.test/student-course-portal.html');
 await page.locator('#appView').waitFor({state:'visible'});
 assert.equal(await page.getByRole('button',{name:/增加另一位學生/}).count(),0);
 assert.equal(await page.locator('#studentSelect').isVisible(),true);
 assert.deepEqual(await page.locator('#studentSelect option').allTextContents(),['測試甲','測試乙']);
 assert.match(await page.locator('#upcomingCourseList').textContent(),/2026-09-12/);
 assert.equal(await page.evaluate(()=>calls.filter(x=>x.section==='contact').length),0);
 assert.equal(await page.evaluate(()=>historyResolvers.length),1);
 await page.evaluate(()=>historyResolvers.shift()({subjects:[{id:'p',name:'鋼琴'}],periods:[{id:'period',subjectId:'p',subjectName:'鋼琴',teacherName:'測試老師甲',periodNo:3,lessonCount:4,usedCount:1,expectedAmount:3000,paidAmount:0,outstandingAmount:3000,transactions:[]}],lessons:[{periodId:'period',date:'2026-09-01',status:'attended'}],tuitionPayment:{requests:[{id:'due',studentId:'a',subjectId:'p',targetPeriodId:'period',status:'payment_due',active:true,expectedAmount:3000}]}}));
 await page.locator('.yc-term').waitFor();
 assert.equal(await page.locator('.yc-term tbody tr').count(),4);
 assert.equal(await page.locator('.yc-sig').first().textContent(),'簽到');
 assert.equal(await page.locator('.yc-day').first().textContent(),'2026年9月1日');
 assert.equal(await page.locator('.yc-sig').last().textContent(),'');
 assert.equal(await page.locator('.yc-day').last().textContent(),'');
 assert.match(await page.locator('.yc-mark').textContent(),/馬上繳費/);
 assert.equal(await page.locator('.yc-paid').textContent(),'');
 await page.getByText('繳費紀錄',{exact:true}).click();
 await page.waitForFunction(()=>historyResolvers.length===1);
 await page.evaluate(()=>{
   const r={studentId:'a',subjectId:'p',expectedAmount:3000};
   historyResolvers.shift()({periods:[
     {...r,id:'1',periodNo:1,paidAmount:3000,outstandingAmount:0,transactions:[
       {type:'payment',status:'confirmed',date:'2026-09-12'},{type:'refund',date:'2026-09-13'}]},
     {...r,id:'2',periodNo:2,paidAmount:0,outstandingAmount:3000},
     {...r,id:'3',periodNo:3,paidAmount:2000,outstandingAmount:1000,transactions:[{date:'2026-10-03',status:'confirmed'}]},
     {...r,id:'4',periodNo:4,studentId:'b',paidAmount:0,outstandingAmount:3000}
   ]});
 });
 const historyRows=page.locator('.fee-history');
 await historyRows.first().waitFor();
 assert.equal(await historyRows.count(),3);
 assert.deepEqual(await historyRows.locator('b').allTextContents(),['已繳清','未繳','未繳清']);
 assert.match(await historyRows.first().textContent(),/第 1 期.*學費 NT\$3,000/);
 assert.equal(await historyRows.first().locator('time').getAttribute('datetime'),'2026-09-12');
 assert.match(await historyRows.nth(1).textContent(),/繳費日期\s+—/);
 assert.match(await historyRows.last().textContent(),/最近繳費日期\s+2026年10月3日/);
 assert.doesNotMatch((await historyRows.allTextContents()).join(''),/尚欠|應繳/);
 await page.getByText('繳費紀錄',{exact:true}).click();
 await page.screenshot({path:path.join(screenshots,'mobile-pass.png')});
 assert.equal(await page.locator('#studentTeacherContact').count(),0);
 assert.equal(await page.locator('#sessionLoading p').count(),0);
 assert((await page.locator('.student-bottom-tabs .btn').first().boundingBox()).height>=54);
 assert.match(await page.locator('.student-bottom-tabs a').getAttribute('href'),/studentId=a/);
 assert.equal(await page.locator('[data-pay-tuition]').count(),1);
 await page.locator('[data-pay-tuition]').click();
 await page.locator('#tuitionPaymentModal').waitFor({state:'visible'});
 assert.equal(await page.locator('[value=onsite]').count(),0);
 assert.equal(await page.locator('#bankTransferPanel').isVisible(),false);
 await page.locator('[aria-controls=onsitePaymentPanel]').click();
 assert.equal(await page.locator('#onsitePaymentPanel').isVisible(),true);
 assert.equal(await page.locator('#reportTransfer').isVisible(),false);
 await page.locator('[aria-controls=bankTransferPanel]').click();
 assert.equal(await page.locator('#onsitePaymentPanel').isVisible(),false);
 assert.equal(await page.locator('.tuition-payment-qr img').isVisible(),false);
 await page.locator('#showCheckoutQR').click();
 await page.locator('.tuition-payment-qr img').waitFor({state:'visible'});
 await page.locator('#checkoutBack').click();
 await page.locator('#bankTransferPanel').screenshot({path:path.join(screenshots,'parent-payment-bank.png')});
 await page.locator('#reportTransfer').click();
 const readsBeforeReturn=await page.evaluate(()=>calls.length);
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 assert.equal(await page.evaluate(()=>calls.length),readsBeforeReturn);
 assert((await page.locator('#transferDate').boundingBox()).height>=52);
 assert((await page.locator('#submitTuitionPayment').boundingBox()).height>=44);
 await page.locator('#transferDate').scrollIntoViewIfNeeded();
 await page.screenshot({path:path.join(screenshots,'parent-payment-fields.png')});
 await page.setViewportSize({width:390,height:650});
 await page.locator('#submitTuitionPayment').scrollIntoViewIfNeeded();
 const paymentSubmit=await page.locator('#submitTuitionPayment').boundingBox();
 const paymentNav=await page.locator('.student-bottom-tabs').boundingBox();
 assert(paymentSubmit.y+paymentSubmit.height<=paymentNav.y);
 assert.equal(await page.getByText('開啟收款帳戶圖片',{exact:true}).count(),0);
 await page.screenshot({path:path.join(screenshots,'payment-persistent-navigation.png')});
 await page.locator('[data-tab=reminders]').click();
 assert.equal(await page.locator('#tuitionPaymentModal').isVisible(),false);
 assert.equal(await page.locator('#reminderForm').isVisible(),true);
 const tabs=['課程與學費','課堂聯絡簿','租用教室','提醒與綁定','留言給柚子'];
 assert.deepEqual(await page.locator('.student-bottom-tabs .btn span').allTextContents(),tabs);
 assert.deepEqual(await page.locator('[data-panel=reminders] .student-setting h2').allTextContents(),['LINE 提醒','綁定申請']);
 assert.equal(await page.locator('#reminderForm #manageBindings').count(),0);
 assert.equal(await page.locator('#bindingAccounts').isVisible(),false);
 assert.equal(await page.evaluate(()=>calls.some(x=>x.name==='coursePortalStudentBindingAccounts')),false);
 for(const [width,height] of [[320,610],[360,660],[375,667],[390,844],[430,860],[768,900]]){
   await page.setViewportSize({width,height});
   const navState=await page.locator('.student-bottom-tabs').evaluate(nav=>({
     columns:getComputedStyle(nav).gridTemplateColumns.split(' ').length,
     clipped:Array.from(nav.children).some(link=>link.scrollWidth>link.clientWidth+1),
     overflow:document.documentElement.scrollWidth>innerWidth
   }));
   assert.deepEqual(navState,{columns:5,clipped:false,overflow:false});
   if(process.env.PAYMENT_SCREEN_DIR)await page.screenshot({path:path.join(process.env.PAYMENT_SCREEN_DIR,'combined-'+width+'.png')});
 }
 await page.setViewportSize({width:390,height:650});
 await page.locator('[data-tab=courses]').click();
 await page.locator('[data-pay-tuition]').click();
 await page.locator('[aria-controls=onsitePaymentPanel]').click();
 assert.equal(await page.locator('#onsitePaymentPanel button,#onsitePaymentPanel input').count(),0);
 assert.equal(await page.locator('#tuitionPaymentForm').isVisible(),false);
 await page.evaluate(()=>document.getElementById('tuitionPaymentForm').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 assert.equal(await page.evaluate(()=>calls.filter(x=>x.name==='coursePortalStudentSubmitTuitionPayment').length),0);
 await page.locator('[data-close-tuition-payment]').click();
 await page.locator('[data-tab=reminders]').click();
 assert.equal(await page.locator('[name=reminderContactBook]').isChecked(),true);
 assert.equal(await page.locator('[name=reminderPayment]').isChecked(),true);
 assert.equal(await page.locator('#reminderForm .switch-row small').first().isVisible(),true);
 await page.locator('[name=reminderContactBook]').uncheck();
 await page.locator('[name=hideRental]').check();
 await page.locator('#reminderForm button[type=submit]').click();
 await page.waitForFunction(()=>calls.some(x=>x.name==='coursePortalUpdateStudentReminder'));
 assert.deepEqual(await page.evaluate(()=>savedReminders),{studentId:'a',hideRental:true,reminderContactBook:false,reminderPayment:true});
 await page.waitForFunction(()=>historyResolvers.length===1);
 assert.equal(await page.locator('[name=reminderContactBook]').isChecked(),false);
 assert.equal(await page.locator('.student-bottom-tabs .btn:visible').count(),4);
 assert.equal(await page.locator('.student-bottom-tabs').evaluate(n=>getComputedStyle(n).gridTemplateColumns.split(' ').length),4);
 assert.equal(await page.locator('.student-bottom-tabs a').isVisible(),false);
 await page.setViewportSize({width:390,height:650});
 await page.locator('#reminderForm button[type=submit]').scrollIntoViewIfNeeded();
 const saveBox=await page.locator('#reminderForm button[type=submit]').boundingBox();
 const navBox=await page.locator('.student-bottom-tabs').boundingBox();
 assert(saveBox.y+saveBox.height<=navBox.y);
 await page.screenshot({path:path.join(screenshots,'compact-reminders.png')});
 await page.locator('#manageBindings').click();
 await page.getByText('測試 LINE 名稱',{exact:true}).waitFor();
 if(process.env.PAYMENT_SCREEN_DIR)await page.screenshot({path:path.join(process.env.PAYMENT_SCREEN_DIR,'accounts.png')});
 assert.equal(await page.locator('#bindingAccounts').getByText('Email',{exact:true}).isVisible(),true);
 assert.equal(await page.locator('[data-remove-binding]').count(),0);
 await page.locator('[data-request-index="1"]').click();
 await page.locator('[name=teacherId]').selectOption('other');
 await page.locator('[name=reason]').fill('   ');
 await page.locator('.account-request [type=submit]').click();
 assert.equal(await page.evaluate(()=>calls.some(x=>x.action==='request-removal')),false);
 await page.locator('[name=reason]').fill('已更換帳號');
 await page.screenshot({path:path.join(screenshots,'family-request-form.png'),fullPage:true});
 await page.locator('.account-request [type=submit]').click();
 await page.getByText('待老師審核',{exact:true}).waitFor();
 const req=await page.evaluate(()=>calls.find(x=>x.action==='request-removal'));
 assert.deepEqual([req.studentId,req.bindingId,req.version,req.reason,req.teacherId],['a','peer','v','已更換帳號','other']);
 assert.equal(await page.locator('.binding-account').count(),2);
 assert.deepEqual(errors,[]);
 const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
 assert.equal(overflow,false);
 await page.screenshot({path:path.join(screenshots,'portal-loading-mobile.png'),fullPage:true});
 console.log(JSON.stringify({engine:browser.browserType().name(),largeControls:true,onsiteNeverSubmits:true,defaultReminders:true,savedOptOutPreserved:true,accountSources:true,reviewSubmitted:true,overflow,errors}));
 await page.locator('#studentSelect').selectOption('b');
 await page.locator('#reminderForm').waitFor({state:'visible'});
 assert.equal(await page.evaluate(()=>calls.filter(x=>x.section==='overview').at(-1).studentId),'b');
 assert.equal(await page.locator('#studentSelect').inputValue(),'b');
 assert.equal(await page.locator('.student-bottom-tabs .btn:visible').count(),5);
 assert.equal(await page.locator('#bindingAccounts').isVisible(),false);
 assert.equal(await page.locator('#bindingAccounts').textContent(),'');
 assert.equal(await page.locator('[name=reminderContactBook]').isChecked(),true);
 assert.match(await page.locator('.student-bottom-tabs a').getAttribute('href'),/studentId=b/);
 await page.goto('http://portal.test/room-booking.html?from=student&studentId=b');
 const rentalSource=fs.readFileSync(path.join(root,'room-booking-v2.js'),'utf8');
 const navFunction=rentalSource.slice(rentalSource.indexOf('  function updateStudentRentalNavigation()'),rentalSource.indexOf('  function showBooking('));
 await page.evaluate(source=>{window.role='student';window.selectedStudentId='b';window.eval(source);window.updateStudentRentalNavigation();},navFunction);
 assert.deepEqual(await page.locator('#studentRentalNav a span').allTextContents(),tabs);
 assert.equal(await page.locator('#studentRentalNav').evaluate(n=>getComputedStyle(n).gridTemplateColumns.split(' ').length),5);
 await page.evaluate(()=>{window.studentOptions=[{id:'b',hideRental:true}];updateStudentRentalNavigation()});
 assert.equal(await page.locator('#studentRentalNav a:visible').count(),4);
 await page.evaluate(()=>{window.studentOptions=[];updateStudentRentalNavigation()});
 assert((await page.locator('#studentRentalNav a').first().boundingBox()).height>=54);
 for(const link of await page.locator('#studentRentalNav a').all()) assert.match(await link.getAttribute('href'),/studentId=b/);
 assert.equal(await page.locator('#teacherRentalNav').isVisible(),false);
 await page.evaluate(()=>{role='teacher';updateStudentRentalNavigation();});
 assert.equal(await page.locator('#studentRentalNav').isVisible(),false);
 await page.evaluate(()=>{role='student';updateStudentRentalNavigation();});
 await page.locator('#studentRentalNav [data-student-tab=reminders]').click();
 await page.locator('#reminderForm').waitFor({state:'visible'});
 assert.match(page.url(),/studentId=b/);
 assert.equal(await page.evaluate(()=>calls.find(x=>x.section==='overview').studentId),'b');
 assert.deepEqual(errors,[]);
 await page.locator('#manageBindings').click();
 await page.locator('[data-request-index="add"]').click();
 await page.locator('[name=person]').fill('母親');
 await page.locator('[name=reason]').fill('協助查看學費');
 await page.locator('.account-request [type=submit]').click();
 await page.getByText(/老師目前未連結/).waitFor();
 assert.equal(await page.evaluate(()=>calls.find(x=>x.action==='request-add').teacherId),'t');
 await page.locator('[data-request-index="0"]').click();
 await page.locator('[name=reason]').fill('我要更換自己的帳號');
 await page.locator('.account-request [type=submit]').click();
 await page.getByText('待老師審核',{exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>calls.find(x=>x.action==='request-removal').bindingId),'own');
 assert.equal(await page.evaluate(()=>calls.some(x=>['remove','remove-self'].includes(x.action))),false);
 assert.equal(await page.locator('#logoutBtn').count(),0);
 await page.goto('http://portal.test/student-course-portal.html?action=unbind&studentId=b');
 await page.locator('#bindingAccounts').waitFor({state:'visible'});
 assert.equal(await page.locator('#studentSelect').inputValue(),'b');
 assert.equal(await page.locator('#manageBindings').getAttribute('aria-expanded'),'true');
 assert.equal(await page.locator('[data-tab=reminders]').getAttribute('aria-current'),'page');
 assert.equal(await page.evaluate(()=>calls.some(x=>x.action)),false);
 console.log('Student rental navigation, teacher isolation, selected-student return and teacher-only reviews passed');
 await page.goto('http://portal.test/student-course-portal.html');
 const lessons=page.locator('#upcomingCourseList');
 await page.locator('#nextLessons summary').waitFor();
 await page.evaluate(()=>{
   const call=CoursePortal.call;
   const slot={date:'2026-12-25',startTime:'14:30',endTime:'15:30',studentIds:['a'],teacherName:'測試老師',subjectName:'木吉他'};
   window.schedule=[slot,{...slot,date:'2026-12-31',startTime:'12:30',endTime:'13:30'}];
   CoursePortal.call=async(name,input)=>{
     const result=await call(name,input);
     if(input.section!=='overview'||input.studentId!=='a')return result;
     if(window.failOnce){window.failOnce=false;throw Error('offline');}
     if(window.hold)await new Promise(resolve=>window.release=resolve);
     return {...result,upcoming:window.schedule};
   };
 });
 await page.locator('#nextLessons summary').click();
 await lessons.getByText(/2026-12-25.*14:30～15:30/).waitFor();
 assert.match(await page.innerText('.lesson-sync-note'),/老師調課.*自動更新/);
 assert.match(await page.innerText('#lessonSyncStatus'),/課表已更新/);
 assert.doesNotMatch(await lessons.innerText(),/2026-09-12/);
 await page.locator('#nextLessons').screenshot({path:path.join(screenshots,'upcoming.png')});
 await page.evaluate(()=>window.schedule.shift());
 await page.clock.fastForward(60000);
 await page.waitForFunction(()=>document.querySelectorAll('.upcoming-course-row').length===1);
 assert.doesNotMatch(await lessons.innerText(),/2026-12-25/);
 await page.evaluate(()=>{window.failOnce=true;document.dispatchEvent(new Event('visibilitychange'));});
 await page.locator('#lessonSyncStatus button').waitFor();
 assert.match(await lessons.innerText(),/2026-12-31/);
 await page.evaluate(()=>window.schedule=[]);
 await page.locator('#lessonSyncStatus button').click();
 await lessons.getByText(/目前沒有排定/).waitFor();
 await page.locator('[data-tab=reminders]').click();
 const overviewCount=()=>page.evaluate(()=>calls.filter(x=>x.section==='overview').length);
 const count=await overviewCount();
 await page.clock.fastForward(60000);
 assert.equal(await overviewCount(),count);
 await page.evaluate(()=>window.schedule=[{date:'2027-01-03',startTime:'15:00',endTime:'16:00',studentIds:['a'],teacherName:'新老師',subjectName:'鋼琴'}]);
 await page.locator('[data-tab=courses]').click();
 await lessons.getByText(/2027-01-03.*15:00/).waitFor();
 assert.equal(await page.evaluate(()=>historyResolvers.length),1);
 await page.evaluate(()=>{window.hold=true;window.dispatchEvent(new Event('online'));});
 await page.waitForFunction(()=>!!window.release);
 await page.locator('#studentSelect').selectOption('b');
 await lessons.getByText(/2026-09-12/).waitFor();
 await page.evaluate(()=>window.release());
 assert.match(await lessons.innerText(),/2026-09-12/);
 assert.doesNotMatch(await lessons.innerText(),/2027-01-03/);
 assert.deepEqual(errors,[]);
 console.log('Upcoming lessons: expand, timer, failure, retry, empty schedule, return and stale response isolation passed');
 await browser.close();
})().catch(error=>{console.error(error);process.exit(1);});
