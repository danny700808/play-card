'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const tick=()=>new Promise(resolve=>setTimeout(resolve,15));
async function workspace(role='parttime'){
 const dom=new JSDOM(fs.readFileSync('dashboard.html','utf8'),{url:'https://example.test/dashboard.html',runScripts:'outside-only'});
 const w=dom.window,d=w.document;
 const person={id:'ptest',employeeId:'ptest',name:'測試人員',identityType:role};
 const auth={currentUser:{uid:'1',getIdTokenResult:async()=>({claims:{employee:true,employeeId:person.id}})}};
 w.APP_CONFIG={FIREBASE_CONFIG:{projectId:'test'}};w.firebase={apps:[{}],auth:()=>auth};
 w.getUser=()=>person;w.saveUser=()=>{};w.isManager=()=>false;
 w.api=async()=>({ok:true,rows:[],schedules:[]});
 const calls=[];
 w.YZProtectedData={call:async(name,{action,month,expectedEmployeeId})=>{
  calls.push([action,month,expectedEmployeeId]);
  if(action==='overview')return {user:person,capabilities:{attendance:true,renter:true},profile:{}};
  if(action==='payroll-month')return {month,hasData:month!=='2026-11',rate:220,gross:13200,deduction:300,net:month==='2026-10'?null:12900,insurance:{labor:300,health:0,retirement:0},lateDeduction:0,hours:60,rows:month==='2026-11'?[]:Array.from({length:15},(_,i)=>({date:month+'-'+String(17-i).padStart(2,'0'),hours:4,grossPay:880}))};
  if(action==='extras-month'){
   if(month==='2026-09')throw Error('offline');
   if(month==='2026-08')await new Promise(r=>setTimeout(r,100));
   return {rows:[{type:'reward',note:'課本獎勵',date:month+'-13',amount:1500},{type:'deduction',note:'琴弦',date:month+'-12',amount:100}]};
  }
  throw Error(action);
 }};
 for(const script of ['employee-attendance-view','personal-workspace-model','personal-workspace'])w.eval(fs.readFileSync(script+'.js','utf8'));
 await tick();
 const choose=async m=>{const select=d.getElementById('salaryMonth');select.value=m;select.dispatchEvent(new w.Event('change'));await tick();};
 return {dom,d,choose,calls};
}
test('employee salary combines only the displayed totals and preserves source records',async t=>{
 const {dom,d,choose,calls}=await workspace();t.after(()=>dom.window.close());
 assert.deepEqual(Array.from(d.querySelectorAll('[data-tab]'),el=>el.dataset.tab),['attendance','salary','rental','more']);
 d.querySelector('[data-tab=salary]').click();await tick();await choose('2026-12');
 assert.equal(d.querySelector('.pt-total strong').textContent,'$14,300');
 assert.equal(d.querySelectorAll('.pt-item[open]').length,0);
 assert.deepEqual(Array.from(d.querySelectorAll('.pt-item>summary span'),s=>s.textContent),['工時薪資','薪資扣款','獎金','額外扣款']);
 assert.deepEqual(Array.from(d.querySelectorAll('.pt-item>summary strong'),s=>s.textContent),['$13,200','−$300','+$1,500','−$100']);
 for(const item of d.querySelectorAll('.pt-item')){item.querySelector('summary').click();assert.equal(item.open,true);}
 assert.equal(d.querySelectorAll('#salaryHours .personal-row').length,15);
 assert.match(d.querySelector('#salaryHours').textContent,/時薪 \$220，本月共 60 小時/);
 assert.match(d.querySelector('.pt-plus').textContent,/課本獎勵/);
 assert.doesNotMatch(d.querySelector('.pt-salary').textContent,/同期|增減/);
 d.querySelector('#payNext').click();await tick();assert.equal(d.querySelector('#salaryMonth').value,'2027-01');
 assert.equal(d.querySelectorAll('.pt-item[open]').length,0);
 d.querySelector('#payPrev').click();await tick();assert.equal(d.querySelector('#salaryMonth').value,'2026-12');
 assert.ok(calls.every(([action,month,id])=>id==='ptest'&&['overview','payroll-month','extras-month'].includes(action)));
});
test('no shifts, unknown net, read failures and rapid month change are distinct',async t=>{
 const {dom,d,choose}=await workspace();t.after(()=>dom.window.close());
 d.querySelector('[data-tab=salary]').click();await tick();
 const total=()=>d.querySelector('.pt-total strong').textContent;
 await choose('2026-11');assert.equal(total(),'$1,400');assert.match(d.querySelector('.pt-total').textContent,/僅計額外項目/);
 await choose('2026-10');assert.equal(total(),'待確認');assert.match(d.querySelector('.pt-plus').textContent,/課本獎勵/);
 await choose('2026-09');assert.equal(total(),'待確認');assert.ok(d.querySelector('#reloadSalary'));
 await choose('2026-08');await choose('2026-11');await new Promise(r=>setTimeout(r,120));
 assert.equal(total(),'$1,400');assert.equal(d.querySelector('time').dateTime,'2026-11-13');
});
test('full time employees keep separate salary and extras pages',async t=>{
 const {dom,d,calls}=await workspace('staff');t.after(()=>dom.window.close());
 d.querySelector('[data-tab=salary]').click();await tick();
 assert.ok(d.getElementById('salaryInfo'));assert.equal(d.querySelector('.pt-total'),null);
 assert.ok(!calls.some(([a])=>a==='extras-month'));
 d.querySelector('[data-tab=extras]').click();await tick();
 assert.match(d.querySelector('#extrasSummary').textContent,/1,400/);
});
