'use strict';
// The real UI and handler talk only to the in-memory fixture, even on published pages.
const {chromium,webkit}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {fixture,send}=require('./helpers/student-messages.cjs');
const live=process.env.MESSAGE_PUBLIC_TEST==='1';
const origin=live?'https://danny700808.github.io/play-card/':'https://portal.test/';
(async()=>{
  const f=fixture();
  const browser=process.env.EDGE_TEST_PATH?await chromium.launch({executablePath:process.env.EDGE_TEST_PATH,headless:true}):await webkit.launch();
  const out=process.env.MSG_TEMP&&path.join(process.env.MSG_TEMP,(live?'public-':'local-')+browser.browserType().name());
  if(out)fs.mkdirSync(out,{recursive:true});
  const photo=(p,name)=>out&&p.screenshot({timeout:15000,path:path.join(out,name+'.png')});
  const viewport={width:390,height:844},errors=[];
  const ctx=await browser.newContext({viewport,isMobile:true,hasTouch:true,serviceWorkers:'block'});
  try {
    ctx.setDefaultTimeout(live?16000:6500);
    ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
    await ctx.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.hostname==='www.gstatic.com')return r.fulfill({contentType:'application/javascript',body:'/* isolated */'});
      if(!u.href.startsWith(origin)||r.request().method()!=='GET')return r.abort();
      if(live)return r.continue();
      const file=path.resolve('.'+u.pathname);
      if(!file.startsWith(process.cwd()+path.sep)||!fs.existsSync(file))return r.abort();
      return r.fulfill({path:file});
    });
    let missed=true;
    await ctx.exposeFunction('messageFixture',async data=>{
      if(['inbox','reply'].includes(data.action))return f.manager(data);
      const response=await f.user(data);
      if(data.action==='send'&&missed){missed=false;throw Error('連線中斷');}
      return response;
    });
    await ctx.addInitScript(()=>{
      if (!location.protocol.startsWith('http'))return;
      for(const storage of [localStorage,sessionStorage])storage.setItem('youzi.coursePortal.authStateMigration.20260805.v1','done');
      localStorage.setItem('youzi.coursePortal.student.session.v1','parent');
      window.YZManagerAuth={requireManager:async()=>({manager:true})};
      window.firebase={apps:[{}],app:()=>({functions:region=>({httpsCallable:name=>async q=>{
        if(region!=='asia-east1')throw Error('wrong region');
        if(name==='coursePortalStudentDataTaiwan'&&q.section==='overview')return {data:{
          students:[{id:'a',name:'測試甲',accessStatus:'active'},{id:'b',name:'測試乙',accessStatus:'inactive'}],
          selectedStudentId:q.studentId||'a',bindings:[],upcoming:[]}};
        if(name==='coursePortalLessonHistoryTaiwan')return {data:{periods:[],subjects:[],lessons:[]}};
        if(name==='coursePortalStudentMessages')return {data:await window.messageFixture(q)};
        throw Error('unexpected '+name);
      }})})};
    });
    const p=await ctx.newPage();
    await p.goto(origin+'student-course-portal.html?messages=1217');
    await p.locator('[data-tab=messages]').click();
    await p.getByText(/留言人.*測試媽媽/).waitFor();
    assert.equal(await p.locator('.student-bottom-tabs .btn:last-child span').textContent(),'留言給柚子');
    const input=p.locator('#messageText'),submit=p.locator('#messageForm [type=submit]');
    await p.getByText('沒收到通知',{exact:true}).click();
    await input.fill('    ');await submit.click();
    assert.equal(f.records().length,0);
    await input.fill(send.body);
    await p.locator('#messageForm h2').click();
    const check=async page=>{
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    };
    for(const width of [320,375,390,430,768]){
      await p.setViewportSize({width,height:width===320?610:844});
      await check(p);
      assert.equal(await p.locator('.msg-topics span').evaluateAll(els=>els.some(x=>x.clientWidth<x.scrollWidth-1)),false);
      await photo(p,'compose-'+width);
    }
    await p.setViewportSize(viewport);
    await submit.click();
    await p.getByText(/留言內容已保留/).waitFor();
    assert.equal(await input.inputValue(),send.body);
    await submit.click();
    await p.getByText('待回覆',{exact:true}).waitFor();
    assert.equal(f.records().length,1);
    assert.equal(f.queue().length,1);
    await p.locator('#studentSelect').selectOption('b');
    await p.getByText('目前還沒有留言。',{exact:true}).waitFor();
    assert.equal(await p.locator('.msg-body').count(),0);
    assert.equal(await input.inputValue(),'');
    await p.goto(origin+'student-course-portal.html?tab=messages&studentId=a');
    await p.getByText('待回覆',{exact:true}).waitFor();
    const a=await ctx.newPage();
    await a.goto(origin+'student-messages-admin.html?messages=1217');
    await a.getByText(/留言人.*測試媽媽/).waitFor();
    assert.equal(await a.locator('.msg-body').innerText(),send.body);
    await a.locator('textarea').fill('您好，請從「提醒與綁定」開啟聯絡簿提醒，再按「儲存設定」。');
    await a.locator('h1').click();
    for(const width of [320,390,960]){
      await a.setViewportSize({width,height:844});await check(a);await photo(a,'inbox-'+width);
    }
    await a.locator('.msg-response button').click();
    await a.getByText('目前沒有待回覆的留言。',{exact:true}).waitFor();
    assert.equal(f.queue().length,2);assert.equal(f.queue()[1].targetLineUserId,'line1');
    await a.locator('[data-status=answered]').click();
    await a.locator('.msg-answer').waitFor();
    await p.bringToFront();
    await p.locator('.msg-refresh').click();
    await p.locator('.msg-answer').waitFor();
    await p.locator('#messageJump').click();
    await photo(p,'reply');
    assert.match(await p.locator('.msg-answer').innerText(),/開啟聯絡簿提醒/);
    assert.deepEqual(errors,[]);
    console.log(browser.browserType().name(),{live,sent:f.records().length,noticesInMemory:f.queue().length,errors});
  } catch(e){console.log('Page errors',errors);for(const [i,p] of ctx.pages().entries())await photo(p,'error-'+i);throw e;}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
