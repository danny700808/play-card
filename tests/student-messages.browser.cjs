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
  const photo=(p,name,fullPage=false)=>out&&p.screenshot({timeout:15000,fullPage,path:path.join(out,name+'.png')});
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
    let missed=true,failedUpload=false,pendingUpload=null,started,release;
    const waiting=new Promise(resolve=>{started=resolve;});
    const uploads=[],sends=[];
    await ctx.exposeFunction('messageFixture',async data=>{
      if(['inbox','reply','detail'].includes(data.action)||data.action==='image'&&data.admin===true)return f.manager(data);
      if(data.action==='upload'){
        assert.match(data.image,/^data:image\/jpeg;base64,/);
        assert.ok(Buffer.from(data.image.split(',')[1],'base64').length<=1800000);
        uploads.push(data.uploadId);
        if(pendingUpload){started();await pendingUpload;}
        if(!failedUpload&&uploads.length===2){failedUpload=true;throw Error('照片上傳中斷');}
      }
      if(data.action==='send')sends.push(data);
      const response=await f.user(data);
      if(data.action==='send'&&missed){missed=false;throw Error('連線中斷');}
      return response;
    });
    await ctx.addInitScript(()=>{
      if (!location.protocol.startsWith('http'))return;
      for(const storage of [localStorage,sessionStorage])storage.setItem('youzi.coursePortal.authStateMigration.20260805.v1','done');
      localStorage.setItem('youzi.coursePortal.student.session.v1','parent');
      window.YZManagerAuth={requireManager:async opt=>{window.loginNext=opt.next;return {manager:true};}};
      window.firebase={apps:[{}],app:()=>({functions:region=>({httpsCallable:name=>async q=>{
        if(region!=='asia-east1')throw Error('wrong region');
        if(name==='coursePortalStudentDataTaiwan'&&q.section==='overview')return {data:{
          students:[{id:'a',name:'測試甲',accessStatus:'active'},{id:'b',name:'測試乙',accessStatus:'inactive'}],
          selectedStudentId:q.studentId||'a',bindings:[],upcoming:[]}};
        if(name==='coursePortalLessonHistoryTaiwan')return {data:{periods:[],subjects:[],lessons:[]}};
        if(name==='coursePortalStudentMessages'){
          const data=await window.messageFixture(q);
          if(q.action==='upload')window.lastUpload=q.uploadId;
          return {data};
        }
        throw Error('unexpected '+name);
      }})})};
    });
    const p=await ctx.newPage();
    await p.goto(origin+'student-course-portal.html?messages=1217');
    await p.locator('[data-tab=messages]').click();
    await p.getByText(/留言人.*測試媽媽/).waitFor();
    assert.equal(await p.locator('.student-bottom-tabs .btn:last-child span').textContent(),'留言給柚子');
    const input=p.locator('#messageText'),submit=p.locator('#messageForm [type=submit]');
    assert.equal(await p.locator('.msg-topics,[name=topic]').count(),0);
    assert.equal(await p.locator('#messageFiles').getAttribute('multiple'),'');
    await photo(p,'empty-390');
    await input.fill('    ');await submit.click();
    assert.equal(f.records().length,0);
    await input.fill(send.body);
    const sample=await p.evaluate(()=>{
      const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
      canvas.width=440;canvas.height=480;
      return ['課堂聯絡簿','上課日期','LINE 通知','提醒與綁定','課務設定','時間'].map((label,i)=>{
        ctx.fillStyle=i%2?'#f4faf5':'#f5f9fd';ctx.fillRect(0,0,440,480);
        ctx.fillStyle=i%2?'#196047':'#235985';ctx.fillRect(0,0,440,104);
        ctx.fillStyle='white';ctx.font='bold 46px sans-serif';ctx.fillText(label,28,70);
        ctx.fillStyle='#305b50';ctx.font='bold 38px sans-serif';ctx.fillText('示範畫面 '+(i+1),30,192);
        ctx.fillStyle='#c6ded0';
        for(let j=0;j<4;j++)ctx.fillRect(30,252+52*j,350-(j%2)*110,17);
        return canvas.toDataURL('image/png').split(',')[1];
      });
    });
    const add=async ids=>p.locator('#messageFiles').setInputFiles(ids.map(i=>({
      name:'截圖'+i+'.png',mimeType:'image/png',buffer:Buffer.from(sample[i],'base64')
    })));
    await p.locator('#messageFiles').setInputFiles({name:'broken.jpg',mimeType:'image/jpeg',buffer:Buffer.from('not a photo')});
    await p.getByText('請移除無法讀取的圖片').waitFor();
    assert.equal(await submit.isDisabled(),true);
    await p.locator('.msg-remove').click();
    await add([0,1,2]);
    await add([3,4]);
    await p.evaluate(bytes=>{
      const transfer=new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob(bytes),s=>s.charCodeAt(0))],'貼上.png',{type:'image/png'}));
      document.querySelector('#messageText').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:transfer}));
    },sample[5]);
    await p.locator('#messagePreviews img').nth(5).waitFor();
    await p.locator('.msg-remove').nth(4).click();
    await p.locator('#messagePreviews .msg-photo').first().click();
    await p.locator('dialog[open] img').waitFor();
    await p.locator('dialog button').click();
    assert.equal(await p.locator('#messagePreviews img').count(),5);
    await p.locator('#messageForm h2').click();
    const check=async page=>{
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    };
    for(const width of [320,375,390,430,768]){
      await p.setViewportSize({width,height:width===320?610:844});
      await check(p);
      await p.evaluate(()=>window.scrollTo(0,0));
      await photo(p,'compose-'+width);
    }
    await p.setViewportSize(viewport);
    await submit.click();
    await p.getByText(/留言內容已保留/).waitFor();
    assert.equal(await input.inputValue(),send.body);
    await submit.click();
    await p.getByText(/留言內容已保留/).waitFor();
    assert.equal(await p.locator('#messagePreviews img').count(),5);
    await submit.click();
    await p.getByText('待回覆',{exact:true}).waitFor();
    assert.equal(uploads[1],uploads[2]);
    assert.equal(uploads.length,6);
    assert.deepEqual(sends[0],sends[1]);assert.equal(sends[0].topic,'留言');
    assert.equal(new Set(sends[0].imageIds).size,5);
    assert.equal(await p.locator('#messagePreviews img').count(),0);
    await p.locator('.msg-history').scrollIntoViewIfNeeded();
    await p.locator('.msg-history img').nth(4).waitFor();
    assert.equal(f.records().length,1);
    assert.equal(f.queue().length,1);
    await p.locator('#studentSelect').selectOption('b');
    await p.getByText('目前還沒有留言。',{exact:true}).waitFor();
    assert.equal(await p.locator('.msg-body').count(),0);
    assert.equal(await input.inputValue(),'');
    await p.goto(origin+'student-course-portal.html?tab=messages&studentId=a');
    await p.getByText('待回覆',{exact:true}).waitFor();
    const a=await ctx.newPage();
    const id=(await f.manager({action:'inbox'})).items[0].id;
    const deep='student-messages-admin.html?id='+id;
    await a.goto(origin+deep);
    await a.getByText(/留言人.*測試媽媽/).waitFor();
    assert.equal(await a.locator('.msg-body').innerText(),send.body);
    assert.equal(await a.evaluate(()=>window.loginNext),deep);
    await a.locator('.msg-grid img').nth(4).waitFor();
    await a.locator('.msg-photo').first().click();
    await a.locator('dialog[open] img').waitFor();await a.locator('dialog button').click();
    await a.locator('textarea').fill('您好，請從「提醒與綁定」開啟聯絡簿提醒，再按「儲存設定」。');
    await a.locator('h1').click();
    for(const width of [320,390,960]){
      await a.setViewportSize({width,height:844});await check(a);await photo(a,'inbox-'+width,true);
    }
    await a.locator('.msg-response button').click();
    await a.locator('.msg-answer').waitFor();
    assert.equal(await a.locator('.msg-response').count(),0);
    await a.locator('[data-status=pending]').click();
    assert.equal(new URL(a.url()).search,'');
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
    f.later();
    await add([1]);await p.locator('#messagePreviews img').waitFor();
    await submit.click();
    await p.getByText('待回覆',{exact:true}).waitFor();
    assert.equal(f.records().at(-1).body,'');
    assert.equal(f.records().at(-1).imageIds.length,1);
    await add([2,3]);await p.locator('#messagePreviews img').nth(1).waitFor();
    pendingUpload=new Promise(resolve=>{release=resolve;});
    const prevCount=sends.length,prevUploads=uploads.length;
    await submit.click();
    await waiting;
    await p.locator('#studentSelect').selectOption('b');
    await p.getByText('目前還沒有留言。',{exact:true}).waitFor();
    release();
    await p.waitForFunction(id=>window.lastUpload===id,uploads.at(-1));
    assert.equal(uploads.length,prevUploads+1);
    assert.equal(sends.length,prevCount);
    assert.equal(await p.locator('.msg-grid img').count(),0);
    assert.equal(await input.inputValue(),'');
    f.later();
    await p.goto(origin+'student-course-portal.html?tab=messages&studentId=a&stopped=1234567890abcd');
    await p.getByText(/留言人.*測試媽媽/).waitFor();
    await submit.click();await p.getByText(/請確認轉帳日期/).waitFor();
    await input.fill('【停課繳費 1234567890abcd】\n轉帳日期與時間：12/23 下午\n金額：3000\n轉出帳號末五碼：12345');
    await submit.click();await p.getByText(/已送出留言/).waitFor();
    assert.equal(f.records().at(-1).topic,'學費與繳款');
    assert.deepEqual(errors,[]);
    console.log(browser.browserType().name(),{live,sent:f.records().length,noticesInMemory:f.queue().length,errors});
  } catch(e){console.log('Page errors',errors);for(const [i,p] of ctx.pages().entries())await photo(p,'error-'+i);throw e;}
  finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
