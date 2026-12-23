'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {JSDOM} = require('jsdom'), fs = require('node:fs');
const day = '2026-12-19';
const tick = () => new Promise(r => setImmediate(r));
const row = {teacherId:'teacher',studentId:'s',studentName:'王同學',status:'open',version:0,bound:false,
  checked:false,canInvite:false,requests:[]};
const period = {id:'p',periodNo:2,studentId:'s',teacherId:'teacher',subjectId:'piano',subjectName:'鋼琴',
  lessonCount:4,usedCount:1,paidAmount:0,outstandingAmount:2800,expectedAmount:2800};
const stamp = {periodId:'p',paidDate:'2026-11-01',periodNo:2,subjectName:'鋼琴',status:'pending'};
function fixture(init = row, periods = [period]) {
  const dom = new JSDOM('<section id="rosterList"><article><strong>王同學</strong><button data-student-action="s"></button></article></section>',
    {url:'https://example.test/teacher.html',runScripts:'outside-only'});
  const win = dom.window;
  for (const name of ['course-lesson-units','student-class-pass','teacher-pass-review']) {
    win.eval(fs.readFileSync(name+'.js','utf8'));
  }
  win.HTMLDialogElement.prototype.showModal = function(){this.setAttribute('open','');};
  win.HTMLDialogElement.prototype.close = function(){this.removeAttribute('open');};
  const state = {current:{...init}, calls:[], bound:[], changes:[], account:'teacher'};
  const history = {reviewFrom:'2026-06-19',reviewThrough:day,standardFrom:'2026-07-21',periods,
    lessons:[{periodId:'p',status:'attended',date:'2026-12-12',startTime:'17:30'}]};
  state.api = async data => {
    state.calls.push(data);
    if (data.action === 'list') return {enabled:true,today:day,rows:[state.current]};
    if (data.action === 'detail') return {row:data.studentId==='next'?{...row,studentId:'next',studentName:'李同學'}:state.current,today:day,history};
    const current = {...state.current, version:state.current.version+1};
    if (data.action === 'submit') Object.assign(current,{status:'pending',requests:[stamp]});
    if (data.action === 'forgot') Object.assign(current,{status:'forgot',forgotDate:day});
    if (data.action === 'finish') {
      const done = current.status !== 'pending';
      Object.assign(current,{checked:true,status:done?'done':'pending',canInvite:done});
    }
    state.current = current;
    return {row:current,today:day};
  };
  const review = win.TeacherPassReview.create({api:payload=>state.api(payload),account:()=>state.account,today:()=>day,
    openBinding:s=>state.bound.push(s.id),onChange:s=>state.changes.push(s)});
  const find = selector => win.document.querySelector(selector);
  const click = action => find('[data-pr="'+action+'"]').click();
  const check = () => {find('[data-pr=unpaid]')?.click();};
  return {win,state,review,find,click,check};
}

test('message examples use the invitation template with no student reads, writes, or reminder acknowledgement', () => {
  const {win,review,state,find}=fixture();
  win.eval(fs.readFileSync('teacher-roster-bindings.js','utf8'));
  review.previewMessages();
  const body=find('.pr-dialog[open]').textContent;
  for(const expected of ['今日核對課表提醒','待核對','待綁定','未帶證','已完成綁定','等待教室審核','專屬邀請連結','學生全名'])
    assert.ok(body.includes(expected),expected);
  assert.doesNotMatch(body,/https?:|王同學/);
  assert.equal(find('[data-pr-student]'),null);
  assert.equal(win.localStorage.length,0);
  assert.deepEqual(state.calls,[]);
  assert.deepEqual(state.bound,[]);
  review.close();
  assert.equal(review.remind([row]),true);
  assert.match(find('[data-pr-student]').textContent,/王同學/);
  review.close();
  win.close();
});
test('daily list follows actual class day and status; one row per student in chronological order', () => {
  const {win} = fixture();
  const {scheduled, task} = win.TeacherPassReview;
  const rows = [row,{...row,studentId:'b',status:'done',canInvite:true},{...row,studentId:'c',status:'pending',checked:true}];
  const event = {own:true,studentIds:['s','c'],date:day,status:'scheduled',startTime:'15:00'};
  const events = [event,{...event,studentIds:['b'],startTime:'13:00'},{...event,startTime:'17:00'}];
  assert.deepEqual(Array.from(scheduled(rows, events, day), s=>s.studentId), ['b','s']);
  assert.equal(scheduled(rows,events,day,true).length,0);
  for (const patch of [{own:false},{active:false},{date:'2026-12-18'},{status:'absent'},{status:'leave'},
    {status:'cancelled'},{status:'pending_conflict'},{type:'rental'}]) {
    assert.equal(scheduled(rows,[{...event,...patch}],day).length,0);
  }
  assert.equal(task({...row,bound:true},day),'review');
  assert.equal(task({...rows[1],bound:true},day),'');
  assert.equal(task({...row,status:'pending',checked:false},day),'review');
  assert.equal(task({...row,status:'photo',checked:true},day),'review');
  assert.equal(task({...row,status:'forgot',forgotDate:day},day),'');
  assert.equal(task({...row,status:'forgot',forgotDate:'2026-12-18'},day),'review');
});

test('a teacher can submit a dated stamp, then finish other checks only once and wait for approval', async () => {
  const {review,find,click,state,check} = fixture();
  await review.refresh();
  assert.equal(find('[data-pass-review]').nextElementSibling.dataset.studentAction,'s');
  find('[data-pass-review]').click(); await tick();
  assert.match(find('.pr-period').textContent,/12\/12/);
  assert.equal(find('.pr-full').open,false);
  assert.ok(find('[data-pr=finish]').disabled);
  click('apply');
  find('.pr-request button[type=submit]').click();
  assert.equal(state.calls.length,2);
  assert.equal(find('[name=stamp]'),null);
  find('[name=paidDate]').value='2026-12-20';
  find('.pr-request button[type=submit]').click();
  assert.equal(state.calls.length,2);
  find('[name=paidDate]').value='2026-11-01';
  find('.pr-request button[type=submit]').click(); await tick();
  const submit=state.calls.at(-1);
  assert.equal(submit.action,'submit');assert.equal(submit.confirmed,true);
  assert.equal(submit.periodId,'p');assert.equal(submit.studentId,'s');
  assert.equal(submit.paidDate,'2026-11-01');assert.equal(submit.version,0);
  assert.equal(find('[data-pr=apply]'),null);
  check();find('.pr-checks button').click();await tick();
  const finish=state.calls.at(-1);
  assert.equal(finish.action,'finish');assert.equal(finish.version,1);
  assert.ok(finish.datesChecked && finish.feesChecked);
  assert.equal(find('[data-pr=invite]'),null);
  review.close();
  assert.equal(review.remind([state.current]),false);
  state.current={...state.current,status:'done',canInvite:true};
  const list=await review.refresh();
  assert.ok(review.remind(list.rows));
  assert.equal(find('.pr-review'),null);
  find('[data-pr-student]').click();
  assert.deepEqual(state.bound,['s']);
  assert.equal(review.remind([{...state.current,bound:true}]),false);
});

test('forgotten card is deferred, previously bound users only need the paper check', async () => {
  const {review,find,click,state,check} = fixture({...row,bound:true});
  assert.ok(review.remind([state.current]));
  find('[data-pr-student]').click();await tick();click('forgot');await tick();
  assert.equal(state.calls.at(-1).action,'forgot');
  click('queue');
  assert.ok(!find('dialog').open);
  await review.open(row);
  check();find('.pr-checks button').click();await tick();
  assert.equal(state.current.status,'done');
  assert.equal(find('[data-pr=invite]'),null);
});

test('a requested photo can be resubmitted during a payment hold; an unseen subject cannot be checked off',async()=>{
  const f = fixture({...row,checked:true,status:'photo',requests:[{...stamp,status:'photo',reason:'請補照片'}]},
    [{...period,paymentState:'pending_review',passPaymentPending:true}]);
  await f.review.open(row);
  assert.ok(f.find('[data-pr=finish]').disabled);
  f.click('apply');
  assert.ok(f.find('input[type=file]').required);
  assert.equal(f.find('[name=paidDate]').value,stamp.paidDate);
  const g = fixture(row,[period,{...period,id:'g',subjectId:'g',subjectName:'吉他'}]);
  await g.review.open(row);g.check();
  assert.equal(g.find('.pr-checks button').disabled,true);
  g.find('[data-pr-index="1"] [data-pr=unpaid]').click();
  assert.equal(g.find('.pr-checks button').disabled,false);
  g.click('finish');await tick();
  assert.deepEqual(Array.from(g.state.calls.at(-1).unpaidPeriodIds),['p','g']);
});

test('a returned stamp requires an explicit teacher decision and a partial payment cannot be claimed', async()=>{
  const f=fixture({...row,checked:true,status:'returned',requests:[{...stamp,status:'returned',reason:'<img src="unsafe">'}]});
  await f.review.open(row);
  assert.equal(f.find('.pr-period img'),null);
  assert.ok(f.find('.pr-checks button').disabled);
  f.check();f.click('finish');await tick();
  assert.equal(f.state.calls.at(-1).dismissReturned,true);
  const g=fixture(row,[{...period,paidAmount:1000,outstandingAmount:1800}]);
  await g.review.open(row);assert.equal(g.find('[data-pr=apply]'),null);
});

test('regular teacher trial puts a read-only pass immediately between the name and binding',async()=>{
  const f=fixture();
  const read=f.state.api;
  f.state.api=async payload=>({...await read(payload),readOnly:true,reminders:false});
  await f.review.refresh();
  const button=f.find('[data-pass-review]');
  assert.equal(button.previousElementSibling.tagName,'STRONG');
  assert.equal(button.nextElementSibling.dataset.studentAction,'s');
  assert.match(button.textContent,/核對課表唯讀試用/);
  assert.equal(f.review.remind([row]),false);
  button.click();await tick();
  assert.ok(f.find('[data-pr=finish]').disabled);
  assert.equal(f.find('[data-pr=invite]'),null);
  assert.deepEqual(f.state.calls.map(r=>r.action),['list','detail']);
});

test('the manager phone preview can open the real pass and fee form with only list and detail reads', async()=>{
  const f=fixture();
  f.state.account='readonly-preview';
  await f.review.refresh();
  assert.equal(f.review.remind([row]),false);
  assert.match(f.find('[data-pass-review]').textContent,/核對課表/);
  f.find('[data-pass-review]').click();await tick();
  assert.equal(f.find('[data-pr=unpaid]').disabled,true);
  const full=f.find('.pr-full');full.open=true;
  full.dispatchEvent(new f.win.Event('toggle'));
  assert.match(f.find('.yc-term').textContent,/簽到/);
  const history=f.find('.pass-records');history.open=true;
  history.dispatchEvent(new f.win.Event('toggle'));await tick();
  assert.match(history.textContent,/學費/);
  assert.ok(f.find('.pr-checks button').disabled);
  assert.equal(f.find('[data-pr=forgot]'),null);
  f.click('apply');
  assert.ok(f.find('[name=paidDate]').disabled);
  assert.ok(f.find('[name=photo]').disabled);
  assert.ok(f.find('.pr-request button[type=submit]').disabled);
  f.find('.pr-request').dispatchEvent(new f.win.Event('submit',{cancelable:true}));
  await tick();
  assert.deepEqual(f.state.calls.map(r=>r.action),['list','detail']);
});

test('look up a date without hiding other unpaid terms or triggering a write',async()=>{
  const f=fixture(row,[period,{...period,id:'other',periodNo:2,transactions:[{date:'2026-07-01'}]}]);
  await f.review.open(row);
  const date=f.find('.pr-lookup input'),note=f.find('.pr-lookup [role=status]');
  assert.equal(date.min,'2026-06-19');assert.equal(date.max,day);
  date.value='2026-12-12';date.onchange();assert.match(note.textContent,/17:30 已簽到/);
  date.value='2026-07-01';date.onchange();assert.match(note.textContent,/第 2 期.*已繳費/);
  date.value='2026-06-19';date.onchange();assert.match(note.textContent,/當天查無/);
  date.value='2026-06-18';date.onchange();assert.match(note.textContent,/期間內/);
  assert.equal(f.find('[data-pr=finish]').disabled,true);
  assert.deepEqual(f.state.calls.map(x=>x.action),['detail']);
});
test('a successful empty response permits the online fallback, a failed fetch never does',async()=>{
  const f=fixture(row,[]);
  await f.review.open(row);
  assert.match(f.find('[data-pr=finish]').textContent,/線上課表為準/);
  f.click('finish');await tick();
  assert.equal(f.state.calls.at(-1).useOnlineRecord,true);
  assert.equal(f.state.calls.at(-1).reviewFrom,'2026-06-19');
  f.review.close();f.state.api=async()=>{throw Error('連線中斷')};
  await f.review.open(row);
  assert.equal(f.find('[data-pr=finish]'),null);
  assert.ok(f.find('[data-pr=reload]'));
});
test('one click confirms paid periods, excludes payments in progress and opens the next student', async()=>{
  const pending={...period,paymentState:'pending_review',id:'pending',periodNo:3};
  const paid={...period,paidAmount:2800,outstandingAmount:0,transactions:[{date:'2026-11-30'}]};
  const f=fixture(row,[paid,pending]);
  f.review.paint([row,{...row,studentId:'next',studentName:'李同學'}]);
  await f.review.open(row);
  assert.match(f.find('.pr-period').textContent,/第 3 期.*匯款待確認/);
  assert.match(f.find('.pr-periods').textContent,/已繳 11\/30/);
  assert.equal(f.find('[data-pr=unpaid]'),null);
  assert.equal(f.find('[data-pr=finish]').disabled,false);
  f.click('finish');await tick();
  assert.deepEqual(Array.from(f.state.calls.find(x=>x.action==='finish').unpaidPeriodIds),[]);
  assert.match(f.find('[data-pr=next]').textContent,/李同學/);
  f.click('next');await tick();assert.equal(f.state.calls.at(-1).studentId,'next');
  assert.equal(f.state.calls.filter(x=>x.action==='detail'&&x.studentId==='next').length,1);
  assert.match(f.find('#pr-title').textContent,/李同學/);
  f.win.close();
});

test('locked access keeps revocation and removal approvals, hides invitations and additions', async()=>{
  const {win,find}=fixture();
  win.eval(fs.readFileSync('teacher-roster-bindings.js','utf8'));
  const view=win.document.createElement('div');win.document.body.append(view);
  const requests=['add','remove'].map(kind=>({kind,key:kind,target:{name:'家長'},applicant:{name:'學生'},requestedAt:1}));
  let ctx;
  const detail={count:1,limit:3,canInvite:false,accounts:[{key:'one',label:'LINE',relation:'家長'}],requests,invites:[{key:'unused',expires:1000}]};
  const service=win.createRosterBindings({invoke:async()=>detail,session:()=> 'teacher',week:()=>day,
    showQuick:(t,s,html,c)=>{view.innerHTML=html;ctx=c;},current:()=>ctx,openReview:()=>{},escapeHtml:String});
  await service.open({id:'s',name:'學生'});
  for (const action of ['ask-remove','ask-cancel','review-pass']) assert.ok(find('[data-binding="'+action+'"]'));
  for (const action of ['invite','ask-replace','reopen']) assert.equal(find('[data-binding="'+action+'"]'),null);
  assert.ok(find('[data-binding=review-approve][data-key=remove]'));
  assert.equal(find('[data-binding=review-approve][data-key=add]'),null);
});
