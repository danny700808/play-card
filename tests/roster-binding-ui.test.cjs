const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync('teacher-roster-bindings.js','utf8');
function ui(preview=false, requests=[], inviteHours) {
  const dom=new JSDOM('<div id="bindingInbox"></div><div id="rosterList"><article><strong>甲</strong><button data-student-action="s"></button></article></div><div id="modal"></div>',
    {url:'https://example.org/play-card/teacher-course-portal.html',runScripts:'outside-only'});
  const w=dom.window;
  w.eval(source);
  const modal=w.document.getElementById('modal');
  const calls=[],invites=[];
  let ctx, count=1;
  const student={id:'s',name:'甲'};
  const invoke=async(name,payload)=>{
    assert.equal(name,'coursePortalTeacherData');
    assert.ok(payload.studentBindings);
    calls.push(payload);
    if (!payload.action) return {limit:3,counts:[{id:'s',count,pending:!preview&&requests.length>0}]};
    if (payload.action==='review') return payload.kind==='add'&&payload.decision==='approve'
      ? {ok:true,raw:'c'.repeat(64),expires:Date.now()+10000} : {ok:true};
    if (payload.action==='detail') return {requests,inviteHours,limit:3,count,accounts:count?[{label:'LINE · 乙',relation:'母親',key:'x'}]:[],invites,readOnly:preview};
    if (payload.action==='remove') {assert.ok(payload.confirmed);count=0;return {ok:true};}
    if (payload.action==='invite') return {ok:true,raw:'a'.repeat(64),inviteHours,expires:Date.now()+(inviteHours?inviteHours*3600000:12345)};
    if (payload.action==='replace') return {ok:true,raw:'b'.repeat(64),inviteHours,expires:Date.now()+(inviteHours?inviteHours*3600000:12345)};
    throw Error('Unexpected write');
  };
  const api=w.createRosterBindings({session:()=>preview?'readonly-preview':'test',week:()=> '2026-12-16',
    roster:()=>[student],invoke,showQuick:(title,subtitle,html,context)=>{modal.dataset.title=title;modal.innerHTML=html;ctx=context;},
    current:()=>ctx,escapeHtml:v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'),toast:()=>{}});
  const click=action=>api.click({target:modal.querySelector('[data-binding="'+action+'"]')},ctx);
  return {w,api,click,calls,modal,student,invites,nav:w.navigator,btn:w.document.querySelector('[data-student-action]')};
}
for(const [kind,decision] of [['remove','approve'],['add','approve'],['remove','reject']]){
  test('teacher must confirm family request '+kind+' '+decision,async()=>{
    const row={key:'slot',requestId:'request',kind,target:{id:kind==='add'?'':'peer',name:'王爸爸'},
      applicant:{name:'王媽媽'},reason:'理由 <script>bad</script>',requestedAt:Date.now()};
    const {w,api,click,calls,modal,student}=ui(false,[row]);
    await api.load();
    assert.match(w.document.getElementById('bindingInbox').textContent,/待處理.*甲/);
    await api.open(student);
    assert.equal(modal.querySelector('script'),null);
    assert.match(modal.textContent,/理由 <script>/);
    w.confirm=()=>false;
    await click('review-'+decision);
    assert.ok(!calls.some(r=>r.action==='review'));
    let prompt;
    w.confirm=msg=>{prompt=msg;return true;};
    await click('review-'+decision);
    assert.match(prompt,/甲[\s\S]*王媽媽[\s\S]*王爸爸/);
    const writes=calls.filter(r=>r.action==='review');
    assert.equal(writes.length,1);
    const result=writes[0];
    assert.equal(result.key,row.key);
    assert.equal(result.confirmed,true);
    assert.equal(result.requestId,row.requestId);
    assert.equal(result.bindingId,row.target.id);
    assert.equal(result.decision,decision);
    assert.equal(result.kind,kind);
    if(kind==='add')assert.equal(new URL(modal.querySelector('input').value).hash,'#'+'c'.repeat(64));
  });
}
test('teacher has to confirm removing precisely one account before generating an invitation',async()=>{
  const {api,click,calls,modal,student,btn}=ui();
  await api.load();assert.equal(btn.textContent,'綁定權限已綁定 1/3 ›');
  await api.open(student);await click('ask-remove');
  assert.match(modal.textContent,/無法再進入/);
  assert.match(modal.textContent,/母親 · LINE · 乙/);
  await click('reload');
  assert.equal(calls.some(row=>row.action==='remove'),false);
  await click('ask-remove');
  assert.equal(calls.length,3);
  await click('remove');
  assert.equal(calls.filter(r=>r.action==='remove').length,1);
  assert.equal(btn.textContent,'綁定權限未綁定 0/3 ›');
  assert.equal(btn.getAttribute('aria-label'),'甲，綁定權限，未綁定 0/3');
  assert.equal(btn.querySelector('.teacher-binding-count').textContent.trim(),'0/3');
  await click('invite');
  const url=new URL(modal.querySelector('input').value);
  assert.equal(url.pathname,'/play-card/student-binding-invite.html');
  assert.equal(url.search,'');assert.equal(url.hash,'#'+'a'.repeat(64));
});
test('only a pilot invitation shows its 48-hour lifetime and shows the same actual deadline in the sheet and message',async()=>{
  for(const hours of [undefined,24,48]){
    const {api,click,modal,student,nav}=ui(false,[],hours);
    const copies=[];
    nav.clipboard={writeText:async text=>copies.push(text)};
    await api.open(student);
    assert.equal(modal.textContent.includes('48 小時'),hours===48);
    await click('invite');
    await click('copy');
    const note=copies[0].split('\n')[2];
    assert.equal(note.includes('48 小時'),hours===48);
    assert.match(note,/請於 .+ 前完成綁定。限用一次，請勿轉傳/);
    assert.ok(modal.textContent.includes(note));
  }
});
test('copy and share never include the name, even on replacement. Teacher keeps the name in the sheet',async()=>{
  const {api,click,modal,calls,student,nav,invites}=ui();
  const copies=[],shares=[];
  nav.clipboard={writeText:async text=>copies.push(text)};
  nav.share=async payload=>shares.push(payload);
  student.name='王小明';
  await api.open(student);
  await click('invite');
  assert.equal(copies.length+shares.length,0);
  assert.match(modal.dataset.title,/王小明/);
  assert.equal(modal.querySelector('strong').textContent,'【柚子樂器｜數位上課證綁定邀請】');
  await click('copy');
  await click('share');
  assert.equal(shares[0].text,copies[0]);
  assert.equal(shares[0].url,undefined);
  assert.doesNotMatch(copies[0],/王小明/);
  const [title,instructions,note,url]=copies[0].split('\n');
  assert.match(instructions,/學生全名/);
  assert.equal(title,modal.querySelector('strong').textContent);
  assert.match(note,/限用一次，請勿轉傳/);
  assert.equal(url,'https://example.org/play-card/student-binding-invite.html#'+'a'.repeat(64));
  invites.push({key:'previous',expires:Date.now()+12345});
  await api.open({id:'s2',name:'林小華'});
  await click('ask-replace');
  await click('replace');
  assert.equal(calls.at(-1).studentId,'s2');
  assert.equal(calls.at(-1).key,'previous');
  await click('share');
  await click('copy');
  assert.match(modal.dataset.title,/林小華/);
  assert.doesNotMatch(shares[1].text,/王小明|林小華/);
  assert.equal(copies[1],shares[1].text);
  assert.ok(copies[1].endsWith('#'+'b'.repeat(64)));
});
test('manual copy selects the full labelled invitation when clipboard is unavailable',async()=>{
  const {api,click,modal,student}=ui();
  student.name='王小明\n<em>甲</em>';
  await api.open(student);
  await click('invite');
  assert.equal(modal.querySelector('em'),null);
  await click('copy');
  const text=modal.querySelector('textarea');
  assert.doesNotMatch(text.value,/王小明|<em>/);
  assert.ok(text.value.endsWith('#'+'a'.repeat(64)));
  assert.equal(text.selectionStart,0);
  assert.equal(text.selectionEnd,text.value.length);
});
test('manager preview can inspect counts without changing accounts',async()=>{
  const {api,student,modal}=ui(true);
  await api.open(student);
  assert.match(modal.textContent,/唯讀/);
  assert.equal(modal.querySelectorAll('button').length,0);
});
test('opening a link sends no login request or notification on its own',()=>{
  for(const hash of ['#broken','#'+'a'.repeat(64)]){
    const dom=new JSDOM(fs.readFileSync('student-binding-invite.html','utf8'),{url:'https://example.org/invite'+hash,runScripts:'outside-only'});
    const w=dom.window;let calls=0;
    w.CoursePortal={call:()=>{calls++;return new Promise(()=>{});}};
    w.eval([...w.document.scripts].at(-1).textContent);
    assert.equal(calls,0);
    w.document.getElementById('accept').click();
    assert.equal(calls,hash.length===65?1:0);
    w.close();
  }
});

const settle=()=>new Promise(resolve=>setImmediate(resolve));
const inviteHtml=fs.readFileSync('student-binding-invite.html','utf8');
function screen(hash) {
  const dom=new JSDOM(inviteHtml,{url:'https://example.org/play-card/student-binding-invite.html#'+hash,runScripts:'outside-only'});
  const w=dom.window,$=id=>w.document.getElementById(id),calls=[],saved=[];
  w.CoursePortal={
    setSession:(role,token)=>saved.push({role,token}),
    call:async (endpoint,payload)=>{
      calls.push({endpoint,payload});
      if(endpoint==='coursePortalStartLineLogin')return new Promise(()=>{});
      if(payload.action==='send')return {challengeToken:'verify-1',maskedEmail:'t**@example.org'};
      return {role:'student',sessionToken:'session'};
    }
  };
  w.eval([...w.document.scripts].at(-1).textContent);
  return {w,$,calls,saved};
}
test('one invite shows three choices without personal data and passes the correct LINE mode',async()=>{
  for(const mode of ['line','both']){
    const {w,$,calls}=screen('a'.repeat(64));
    assert.equal($('choices').hidden,false);
    assert.equal($('choices').querySelectorAll('[data-mode]').length,3);
    assert.equal($('choices').querySelector('[data-mode=both] small').textContent,'LINE 和 Email 都能登入，也都會收到通知');
    assert.equal(calls.length,0);
    assert.equal(w.document.querySelector('[name=phone]'),null);
    $('choices').querySelector('[data-mode='+mode+'] strong').click();
    $('accept').click();
    assert.equal(calls.length,1);assert.equal(calls[0].payload.inviteMode,mode);
    assert.equal(calls[0].payload.studentInvite,'a'.repeat(64));
    w.close();
  }
});
for(const mode of ['line','email','both']){
  test('mobile invitation '+mode+' submits only the requested credentials and finishes with a student session',async()=>{
    const {w,$,calls,saved}=screen(mode==='email'?'f'.repeat(64):mode+'='+'Z'.repeat(48));
    try {
      if(mode==='email')$('choices').querySelector('[data-mode=email]').click();
      assert.equal($('info').hidden,false);assert.equal(calls.length,0);
      const el=$('info').elements;
      assert.equal(el.name.value,'');assert.equal(el.email.disabled,mode==='line');
      assert.equal($('mailField').hidden,mode==='line');
      el.name.value='王妤';el.relationship.value='母親';
      if (mode!=='line')el.email.value='test@example.org';
      $('submitInfo').click();await settle();
      assert.equal(calls[0].endpoint,'coursePortalStudentInvite');
      const p=calls[0].payload;
      assert.equal(p.name,'王妤');assert.equal(p.mode,mode);assert.equal(p.phone,undefined);
      assert.equal(p.invite,mode==='email'?'f'.repeat(64):undefined);
      assert.equal(p.setupToken,mode!=='email'?'Z'.repeat(48):undefined);
      if(mode==='line'){
        assert.equal(p.action,'confirm');assert.equal(p.email,undefined);assert.equal(calls.length,1);
      } else {
        assert.equal(p.action,'send');assert.equal(p.email,'test@example.org');assert.equal(saved.length,0);
        assert.equal($('verify').hidden,false);assert.equal($('resend').disabled,true);
        $('code').value='0456';$('verify').querySelector('[type=submit]').click();await settle();
        assert.equal(calls[1].payload.action,'verify');assert.equal(calls[1].payload.code,'0456');
        assert.equal(calls[1].payload.challengeToken,'verify-1');
      }
      assert.equal(w.location.hash,'');assert.equal($('success').hidden,false);
      assert.deepEqual(saved,[{role:'student',token:'session'}]);
    }finally{w.close();}
  });
}
test('returning students log in via verified email alone; other roles retain existing forms',async()=>{
  const html=fs.readFileSync('course-portal.html','utf8');
  for (const role of ['student','teacher','renter']) {
    const dom=new JSDOM(html,{url:'https://example.org/course-portal.html?method=email&role='+role,runScripts:'outside-only'});
    const w=dom.window,requests=[];
    w.CoursePortal={loading:()=>{},call:async(fn,payload)=>{requests.push(payload);return new Promise(()=>{});}};
    try {
      await w.eval([...w.document.scripts].at(-1).textContent);
      const form=w.document.getElementById('emailForm');
      assert.equal(Boolean(form.elements.phone),role!=='student');
      if(role==='student'){
        form.elements.email.value='test@example.org';form.querySelector('[type=submit]').click();await settle();
        assert.equal(requests[0].purpose,'login');assert.equal(requests[0].phone,undefined);
        assert.equal(requests[0].type,'student');
      }
    }finally{w.close();}
  }
});

test('one active account and one pending link leave one more independent invitation',async()=>{
  const {api,student,invites,modal,click,calls}=ui();
  invites.push({key:'previous',expires:Date.now()+12345});
  await api.open(student);
  assert.equal(modal.querySelector('.binding-row strong').textContent,'母親 · LINE');
  assert.equal(modal.querySelector('.binding-row small'),null);
  assert.match(modal.querySelector('[data-binding="invite"]').textContent,/新增 1 人/);
  assert.equal(modal.querySelector('details').open,false);
  modal.querySelector('summary').click();
  assert.equal(modal.querySelector('details').open,true);
  assert.equal(modal.querySelector('[data-binding="reopen"]'),null);
  await click('ask-cancel');
  assert.match(modal.textContent,/其他連結和已綁定的帳號不受影響/);
  await click('reload');
  await click('invite');
  assert.deepEqual(calls.map(q=>q.action),['detail','detail','invite']);
});
