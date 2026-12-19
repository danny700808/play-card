'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {policy,handle,classify,days}=require('../functions/teacherInactivity');
const enabled={...policy,prompts:true,automaticStops:true,tuitionPrompts:true};
const c={id:'mode1',stopId:'stop1',teacherId:'t',studentId:'a',subjectId:'p',effectiveDate:'2026-10-10',revision:'v1',stopped:false};
const h={teacherId:'t',studentIds:['a'],subjectId:'p',date:'2026-11-07',status:'attended'};
function fixture(patch={}){
 const decisions=new Map(),changes=[];
 const state={today:'2026-12-19',teacherId:'t',courses:[c],history:[h],decisions,...patch};
 const service={key:JSON.stringify,load:async()=>state,remember:async x=>decisions.set(x.key,x),
   stop:async row=>{changes.push(row.studentId);return true;},fee:async()=>750};
 return {state,service,changes,query:(input={},rules=enabled)=>handle(input,service,rules)};
}
test('production switches are locked off including direct requests and stale decisions',async()=>{
 assert.equal(policy.prompts,false);assert.equal(policy.automaticStops,false);assert.equal(policy.tuitionPrompts,false);
 assert.ok(Object.isFrozen(policy));
 for(const action of ['review','keep','acknowledge','stop']){
   const result=await handle({action,enabled:true,automaticStops:true},new Proxy({},{get(){throw Error('must not read or write')}}));
   assert.deepEqual(result,{enabled:false,rows:[]});
 }
 const source=fs.readFileSync('functions/coursePortal.js','utf8');
 const ctx={require:()=>require('../functions/teacherInactivity')};
 vm.runInNewContext(source.slice(source.indexOf('async function teacherInactivityReview('),source.indexOf('async function teacherPortalData(')),ctx);
 assert.equal((await ctx.teacherInactivityReview({action:'review'},{teacherId:'t'})).enabled,false);
 const client=fs.readFileSync('teacher-course-portal-v8.js','utf8');
 const browser={data:{},invoke:assert.fail,showQuick:assert.fail};
 vm.runInNewContext(client.slice(client.indexOf("let inactivityChecked="),client.indexOf("function renderAll()")),browser);
 await browser.checkInactivity();
});
test('21 days, seven-day follow-ups and 42 days are measured by Taipei calendar date',()=>{
 const at=(today,decision)=>classify({today,last:h.date,decision},enabled);
 assert.equal(at('2026-11-27'),null);assert.equal(at('2026-11-28'),'irregular');
 const keep={day:'2026-11-28',choice:'keep'};
 assert.equal(at('2026-12-04',keep),null);assert.equal(at('2026-12-05',keep),'irregular');
 assert.equal(at('2026-12-18',keep),'irregular');assert.equal(at('2026-12-19',keep),'stop');
 assert.equal(at('2026-12-19'),'review');
 assert.equal(days('2026-12-11','2027-01-01'),21);
 assert.equal(days('2026-02-30','2026-12-19'),null);
});
test('other subjects, teachers and absences never reset the clock; real attendance and reinstatement do',async()=>{
 const {state,query,changes}=fixture({history:[h,...[{teacherId:'x'},{subjectId:'b'},{status:'leave'},{status:'absent'},{status:'cancelled'},{active:false}].map(p=>({...h,date:'2026-12-18',...p}))]});
 const item=(await query()).rows[0];assert.equal(item.days,42);
 assert.equal((await query({action:'keep',key:'forged'})).ok,false);
 assert.equal((await query({action:'keep',key:item.key})).ok,true);
 for(const change of [{booked:true},{resuming:true},{teacherId:'other'},{effectiveDate:'2027-01-01'}]){
   state.courses=[{...c,...change}];assert.equal((await query()).rows.length,0);
 }
 state.courses=[{...c,revision:'reinstated'}];assert.equal((await query()).rows[0].stage,'review');
 state.courses=[c];state.history.push({...h,date:'2026-12-17',deducted:false});
 assert.equal((await query()).rows.length,0);
 state.history=[];assert.equal((await query()).rows.length,0);assert.deepEqual(changes,[]);
});
test('confirmed keep then six weeks affects only that student and requires the automatic switch',async()=>{
 const {query,state,changes}=fixture({today:'2026-11-28',courses:[c,{...c,studentId:'b'}],history:[{...h,studentIds:['a','b']}]});
 const first=await query();assert.equal(first.rows.length,2);
 await query({action:'keep',key:first.rows[0].key});state.today='2026-12-19';
 await query({},{...enabled,automaticStops:false});assert.deepEqual(changes,[]);
 const result=await query();assert.deepEqual(changes,['a']);
 assert.equal(result.rows[0].stage,'autoStopped');assert.equal(result.rows[0].id,'stop1');
 assert.equal(result.rows[1].stage,'review');
});
test('existing stops never auto-stop again or show unapproved tuition',async()=>{
 const {query,service,changes}=fixture({courses:[{...c,stopped:true}]});
 service.fee=assert.fail;
 const reminder=await query({},{...enabled,tuitionPrompts:false});
 assert.equal(reminder.rows[0].fee,null);
 service.fee=async()=>0;assert.equal((await query()).rows.length,0);
 service.fee=async()=>750;const row=(await query()).rows[0];
 assert.equal(row.fee,750);await query({action:'acknowledge',key:row.key});
 assert.equal((await query()).rows.length,0);assert.deepEqual(changes,[]);
});
