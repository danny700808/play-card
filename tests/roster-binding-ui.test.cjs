const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync('teacher-roster-bindings.js','utf8');
function ui(preview=false) {
  const dom=new JSDOM('<div id="rosterList"><article><strong>甲</strong><button data-student-action="s"></button></article></div><div id="modal"></div>',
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
    if (!payload.action) return {limit:3,counts:[{id:'s',count}]};
    if (payload.action==='detail') return {limit:3,count,accounts:count?[{label:'LINE · 乙',relation:'母親',key:'x'}]:[],invites,readOnly:preview};
    if (payload.action==='remove') {assert.ok(payload.confirmed);count=0;return {ok:true};}
    if (payload.action==='invite') return {ok:true,raw:'a'.repeat(64),expires:Date.now()+12345};
    if (payload.action==='replace') return {ok:true,raw:'b'.repeat(64),expires:Date.now()+12345};
    throw Error('Unexpected write');
  };
  const api=w.createRosterBindings({session:()=>preview?'readonly-preview':'test',week:()=> '2026-12-16',
    roster:()=>[student],invoke,showQuick:(title,subtitle,html,context)=>{modal.innerHTML=html;ctx=context;},
    current:()=>ctx,escapeHtml:v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'),toast:()=>{}});
  const click=action=>api.click({target:modal.querySelector('[data-binding="'+action+'"]')},ctx);
  return {api,click,calls,modal,student,invites,nav:w.navigator,btn:w.document.querySelector('[data-student-action]')};
}
test('teacher has to confirm removing precisely one account before generating an invitation',async()=>{
  const {api,click,calls,modal,student,btn}=ui();
  await api.load();assert.equal(btn.textContent,'已綁定 1/3 ›');
  await api.open(student);await click('ask-remove');
  assert.match(modal.textContent,/無法再進入/);
  assert.equal(calls.length,2);
  await click('remove');
  assert.equal(calls.filter(r=>r.action==='remove').length,1);
  assert.equal(btn.textContent,'未綁定 0/3 ›');
  assert.equal(btn.getAttribute('aria-label'),'甲，未綁定 0/3，管理綁定');
  assert.equal(btn.querySelector('.teacher-binding-count').textContent.trim(),'0/3');
  await click('invite');
  const url=new URL(modal.querySelector('input').value);
  assert.equal(url.pathname,'/play-card/student-binding-invite.html');
  assert.equal(url.search,'');assert.equal(url.hash,'#'+'a'.repeat(64));
});
test('copy and share keep the selected name and one-time URL together, including replacement invitations',async()=>{
  const {api,click,modal,calls,student,nav,invites}=ui();
  const copies=[],shares=[];
  nav.clipboard={writeText:async text=>copies.push(text)};
  nav.share=async payload=>shares.push(payload);
  student.name='王小明';
  await api.open(student);
  await click('invite');
  assert.equal(copies.length+shares.length,0);
  assert.equal(modal.querySelector('strong').textContent,'【柚子樂器】王小明的綁定邀請');
  await click('copy');
  await click('share');
  assert.equal(shares[0].text,copies[0]);
  assert.equal(shares[0].url,undefined);
  const [title,note,url]=copies[0].split('\n');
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
  assert.match(shares[1].text,/林小華的綁定邀請/);
  assert.doesNotMatch(shares[1].text,/王小明/);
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
  assert.match(text.value,/^【柚子樂器】王小明 <em>甲<\/em>的綁定邀請\n/);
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
