'use strict';
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {setup}=require('./teacher-applications-fixture.cjs');
(async()=>{
 const {api,payroll,requests}=setup(),errors=[],calls=[];
 const browser=await chromium.launch({executablePath:process.env.EDGE_TEST_PATH,headless:true});
 try {
  const ctx=await browser.newContext({viewport:{width:390,height:780},isMobile:true,hasTouch:true});
  const shot=async(page,name)=>{if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,name+'.png')});};
  await ctx.route('**/*',r=>{
   const url=new URL(r.request().url());
   if(url.hostname==='portal.test'){
    if(url.pathname==='/manager-auth.js')return r.fulfill({contentType:'application/javascript',body:'window.YZManagerAuth={requireManager:async()=>({})}'});
    const file=path.join(process.cwd(),url.pathname.slice(1));
    if(fs.existsSync(file))return r.fulfill({path:file});
   }
   if(url.hostname==='www.gstatic.com')return r.fulfill({contentType:'application/javascript',body:'/* offline */'});
   return r.abort();
  });
  await ctx.exposeFunction('mockCall',async(region,name,q)=>{
    calls.push({region,name,q});
    if(region!=='asia-east1')throw Error('wrong region');
    if(name==='coursePortalTeacherBonusRequestTaiwan')return api.teacher(q);
    if(name==='coursePortalAdminBonusRequests')return api.inbox(q,{rawRequest:'manager'});
    if(name==='coursePortalAdminApproveBonus')return api.review(q,{rawRequest:'manager'});
    if(q.studentBindings)return {limit:3,counts:[{id:'s1',count:1}]};
    if(name.startsWith('coursePortalTeacherData')){
     if(q.payrollOnly)return {payroll:[],adjustments:[...payroll.values()].map(({createdAt,...r})=>r)};
     return {teacher:{id:'t1',name:'王老師'},roster:[{id:'s1',name:'學生甲',subjectIds:['g']}],lessons:[],events:[],irregularCourses:[],stoppedCourses:[],subjects:[],rooms:[],weekStart:q.weekStart};
    }
    return {};
  });
  await ctx.addInitScript(()=>{
   for(const store of [localStorage,sessionStorage])store.setItem('youzi.coursePortal.authStateMigration.20260805.v1','done');
   localStorage.setItem('youzi.coursePortal.teacher.session.v1','t1');
   window.firebase={apps:[{}],app:()=>({functions:region=>({httpsCallable:name=>async q=>({data:await window.mockCall(region,name,q)})})})};
  });
  ctx.setDefaultTimeout(6500);
  const t=await ctx.newPage(),m=await ctx.newPage();
  for(const page of [t,m])page.on('pageerror',e=>errors.push(e.message));
  const width=async(page,w)=>{await page.setViewportSize({width:w,height:760});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));};
  const teacherPage='https://portal.test/teacher-course-portal.html?tab=students';
  await t.goto(teacherPage);
  await t.click('[data-bonus-student]');
  const modal=t.locator('#bonusRequestModal');
  await modal.waitFor();
  for(const w of [320,360,390,430,768]){
    await width(t,w);
    assert(await modal.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
    if(w===320||w===390)await shot(t,'reward-'+w);
  }
  await width(t,390);
  const $=s=>t.locator('#bonusRequestForm '+s);
  await $('[name=description]').fill('鋼琴課本');
  assert.match(await $('#eduExample').innerText(),/200 × 0.15 ＝ 30/);
  await $('[name=amount]').fill('20');
  await $('[name=deferAmount]').check();
  assert(await $('[name=amount]').isDisabled());
  assert(await $('#eduExample').isHidden());
  assert(await $('#eduDeferred').isVisible());
  assert.equal(await $('[name=amount]').inputValue(),'');
  const photo=await t.evaluate(()=>{
   const canvas=document.createElement('canvas');canvas.width=2800;canvas.height=1200;
   const c=canvas.getContext('2d');c.fillStyle='#eee';c.fillRect(0,0,2800,1200);c.fillStyle='#123';c.font='150px sans-serif';c.fillText('TEST-016',350,550);return canvas.toDataURL().split(',')[1];
  });
  const upload=()=>$('#bonusPhoto').setInputFiles({name:'test.png',mimeType:'image/png',buffer:Buffer.from(photo,'base64')});
  await upload();
  await shot(t,'deferred');
  await $('#eduSubmit').click();
  await t.locator('.edu-record.pending, .edu-record .pending').first().waitFor();
  assert.equal(requests.size,1);assert.equal([...requests.values()][0].requestedAmount,null);
  await t.click('#eduHistory');
  await $('[data-kind=deduction]').click();
  assert(!await $('#eduPerson').isVisible());assert(!await $('#eduReward').isVisible());
  await $('[name=description]').fill('自購教材');await $('[name=amount]').fill('200');
  assert(await $('#eduChoice').isHidden());
  assert(await $('#eduAmountHelp').isHidden());
  await shot(t,'deduction');
  await $('#eduSubmit').click();
  await t.getByText('自購教材',{exact:true}).waitFor();
  const deduction=calls.find(x=>x.q.type==='deduction').q;
  assert(!('studentId' in deduction||'studentName' in deduction||'photoData' in deduction));
  await t.click('#eduHistory');
  await $('[data-kind=reward]').click();
  await $('[name=description]').fill('移調夾');await $('[name=amount]').fill('100');await upload();
  await $('#eduSubmit').click();
  await t.getByText('移調夾',{exact:true}).waitFor();
  assert.equal(requests.size,3);
  await m.goto('https://portal.test/teacher-applications-admin.html');
  const open=async desc=>m.locator('.edu-record').filter({hasText:desc}).locator('button').click();
  await m.locator('.edu-record').first().waitFor();
  for(const w of [320,390,1000])await width(m,w);
  await shot(m,'manager-inbox');
  await width(m,390);
  await open('鋼琴課本');
  const amount=m.locator('[name=amount]'),approve=m.locator('#eduApprove');
  assert.equal(await amount.inputValue(),'');assert(await approve.isDisabled());
  await shot(m,'manager-blank');
  await m.click('summary');await m.locator('#eduImage').waitFor();
  await m.waitForFunction(()=>document.getElementById('eduImage').naturalWidth>0);
  assert.equal(await m.locator('#eduImage').evaluate(e=>e.naturalWidth),1600);
  for(const n of ['0','-1','1.5','1e3','']){await amount.fill(n);assert(await approve.isDisabled());}
  await amount.fill('30');assert(await approve.isEnabled());
  await shot(m,'manager-entered');
  await approve.click();
  await m.getByText('已核准並計入老師當月薪資。',{exact:true}).waitFor();
  assert.equal(payroll.size,1);
  await open('自購教材');assert.equal(await amount.inputValue(),'200');
  assert(!await m.locator('summary').isVisible());
  await approve.click();
  await m.getByText('已核准並計入老師當月薪資。',{exact:true}).waitFor();
  await open('移調夾');
  await m.click('#eduReturn');await m.fill('[name=reason]','請補拍編號');await m.click('#eduReject');
  await m.getByText('已退回申請，未計入薪資。',{exact:true}).waitFor();
  assert.equal(payroll.size,2);
  await m.click('[data-status=approved]');await m.getByText('核定 NT$30',{exact:true}).waitFor();
  await t.click('#closeBonusRequest');
  await t.click('[data-tab=payroll]');
  await t.click('#eduPayrollHistory');
  await t.getByText('退回原因　請補拍編號',{exact:true}).waitFor();
  await shot(t,'history');
  await t.click('#closeBonusRequest');
  await t.locator('#payrollList').getByText('鋼琴課本',{exact:false}).first().waitFor({state:'attached'});
  const salary=await t.locator('#payrollList').textContent();
  assert(salary.includes('自購教材')&&salary.includes('170')&&!salary.includes('移調夾'));
  assert.deepEqual(errors,[]);
  console.log('Teacher → manager → salary passed. 3 submitted, 2 posted, 1 returned.');
 }catch(e){console.error(e,errors,calls.map(x=>x.name).slice(-7));process.exitCode=1;}
 finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
