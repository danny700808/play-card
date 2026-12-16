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
  const calls=[];
  let ctx, count=1;
  const student={id:'s',name:'甲'};
  const invoke=async(name,payload)=>{
    assert.equal(name,'coursePortalTeacherData');
    assert.ok(payload.studentBindings);
    calls.push(payload);
    if (!payload.action) return {limit:3,counts:[{id:'s',count}]};
    if (payload.action==='detail') return {limit:3,count,accounts:count?[{label:'LINE · 乙',relation:'母親',key:'x'}]:[],invites:[],readOnly:preview};
    if (payload.action==='remove') {assert.ok(payload.confirmed);count=0;return {ok:true};}
    if (payload.action==='invite') return {ok:true,raw:'a'.repeat(64),expires:Date.now()+12345};
    throw Error('Unexpected write');
  };
  const api=w.createRosterBindings({session:()=>preview?'readonly-preview':'test',week:()=> '2026-12-16',
    roster:()=>[student],invoke,showQuick:(title,subtitle,html,context)=>{modal.innerHTML=html;ctx=context;},
    current:()=>ctx,escapeHtml:v=>String(v),toast:()=>{}});
  const click=action=>api.click({target:modal.querySelector('[data-binding="'+action+'"]')},ctx);
  return {api,click,calls,modal,student,btn:w.document.querySelector('[data-student-action]')};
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
