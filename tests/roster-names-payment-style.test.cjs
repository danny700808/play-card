const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const read=p=>fs.readFileSync(p,'utf8');
const code=read('teacher-course-portal-v8.js');
function render(query='') {
  const nodes={rosterList:{},rosterBadge:{}};
  const c={data:{
    roster:[{id:'a',name:'王小明'},{id:'b',name:'王小明'},{id:'c',name:'黃小安－高小妤'},{id:'d',name:'Anne-Marie'},{id:'e',name:'張小惠、李小芳'}],
    irregularCourses:[
      {studentIds:['a','c'],effectiveDate:'2026-12-16'},
      {studentIds:['c']},{studentIds:['b'],resumedFrom:'2026-12-16'},
      {studentIds:['d'],effectiveDate:'2026-12-17'},{studentIds:['e'],enabled:false}
    ]},
    document:{getElementById:id=>nodes[id]},rosterQuery:query,todayKey:()=> '2026-12-16',studentBindings:()=>null};
  const extract=(start,end)=>code.slice(code.indexOf('  function '+start+'('),code.indexOf('  function '+end+'('));
  vm.runInNewContext(extract('clean','inferredEquipmentLabel')+code.slice(code.indexOf('  function escapeHtml('),code.indexOf('\n  }',code.indexOf('  function escapeHtml('))+4)+
    extract('currentIrregularStudents','rosterStudent')+'\nrenderRoster()',c);
  return nodes.rosterList.innerHTML.split('</article>').filter(Boolean);
}
test('mark only active irregular IDs once and keep two names above the status',()=>{
  const rows=render();
  assert.equal(rows.length,5);
  assert.match(rows[0],/王小明<\/span><small class="roster-irregular">（不定時）/);
  for(const i of [1,3,4])assert.doesNotMatch(rows[i],/不定時/);
  assert.match(rows[2],/>黃小安<\/span><span class="roster-person">高小妤<\/span><small class="roster-irregular">（不定時）<\/small><\/strong>/);
  assert.match(rows[3],/>Anne-Marie<\/span>/);
  assert.equal((rows[4].match(/class="roster-person"/g)||[]).length,2);
});
test('second name search keeps the original shared record and its actions',()=>{
  const rows=render('小妤');
  assert.equal(rows.length,1);
  assert.doesNotMatch(rows[0], /data-(student-action|view-history|pass-review)|綁定權限|課程紀錄|核對課表/);
  for (const attr of ['edit-student','bonus-student']) {
    assert.equal(rows[0].split('data-'+attr+'="c"').length,2);
  }
});
test('transaction and tuition share amount, date and method colors without touching refund slots',()=>{
  const markup=read('operations-course-inline-template.html').split('<form id="transactionForm">')[1].split('</form>')[0];
  assert.equal((markup.match(/tuition-payment-highlight/g)||[]).length,3);
  for(const field of ['Amount','Date','Method'])assert.ok(markup.includes('tuition-payment-highlight"><label for="transaction'+field+'"'));
  assert.ok(markup.includes('id="refundLessonField"'));
  assert.match(read('course-scheduler.css'),/:is\(#tuitionForm,#transactionForm\) \.tuition-payment-highlight\{[^}]+#b7791f[^}]+#fff8e8/);
});
