'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {database}=require('./helpers/security-fixtures.cjs');
const {createPersonalWorkspace}=require('../functions/personalWorkspace');
const {rewards}=require('../functions/employeeExtras');
const month='2026-12',date=month+'-20';
const req=(id,manager=false)=>({auth:{token:{employee:true,manager,email:id+'@example.test',employeeId:id}}});
const manager=req('m',true),person=req('p');
const data={action:'extras-add',employeeDocId:'docp',employeeId:'p',amount:500,type:'reward',date,note:'課本',requestId:'sample1234567890'};
function setup(){
 const f=database({'admins/m':{email:'m@example.test'},'employees/docp':{employeeId:'p',email:'p@example.test',name:'A',identityType:'parttime'},
 'employees/s':{employeeId:'s',email:'s@example.test',name:'B',identityType:'staff'}});
 return {...f,run:createPersonalWorkspace(f).handle};
}
test('manager-only, confirmed once, employee scope and independent of wages',async()=>{
 const {run,rows}=setup();
 for(const action of ['extras-admin','extras-add','extras-report','preview-extras']){
   for(const who of [person,req('m'),req('p',true)])await assert.rejects(run({...data,action,month},who),{code:'permission-denied'});
 }
 for(const patch of [{amount:0},{amount:-1},{amount:0.5},{date:'2026-02-30'},{type:'salary'},{note:' '},{employeeId:'s'}])
   await assert.rejects(run({...data,...patch},manager));
 const result=await Promise.all([run(data,manager),run(data,manager)]);
 assert.equal(result.filter(r=>r.duplicate).length,1);
 await assert.rejects(run({...data,note:'other'},manager),{code:'already-exists'});
 await run({...data,requestId:data.requestId+'1',type:'deduction',amount:100},manager);
 assert.deepEqual((await run({action:'extras-month',month,employeeDocId:'docp'},req('s'))).rows,[]);
 const self=await run({action:'extras-month',month},person);
 assert.deepEqual(self.rows,[{date,type:'reward',note:'課本',amount:500},{date,type:'deduction',note:'課本',amount:100}]);
 assert.deepEqual(await run({action:'preview-extras',employeeDocId:'docp',month},manager),self);
 assert.equal((await run({action:'extras-admin',month},manager)).people.length,2);
 assert.equal((await run({action:'extras-month',month:'2026-11'},person)).rows.length,0);
 assert.equal(rows.size,5);
 assert.equal([...rows.keys()].filter(k=>k.startsWith('employeeExtraEntries/')).length,2);
});
test('only full rewards, one per source, with mirror overrides, no fees or other months',()=>{
 const docs=arr=>({docs:arr.map((r,i)=>({id:String(i),data:()=>r}))});
 const employee={date,type:'reward',active:true,amount:500,identityType:'parttime'};
 const lesson={date,type:'reward',teacherId:'t',amount:75};
 const list=rewards(docs([employee,{...employee,type:'deduction'},{...employee,identityType:'staff',amount:300}]),
   docs([{source:{...lesson,id:'same'}},{sourceActive:false,source:lesson},{source:{...lesson,id:'legacy'}}]),
   docs([{...lesson,id:'same',amount:120},{...lesson,type:'teacher_bonus',amount:80},{...lesson,active:false},
   {...lesson,date:'2026-11-30'},...['deduction','late_attendance_fee','attendance_cancellation_fee','penalty'].map(type=>({...lesson,type}))]),
   new Map([['t','Teacher']]),month+'-01',date);
 assert.deepEqual(list.map(r=>r.amount),[500,300,120,75,80]);
 assert.equal(list[2].name,'Teacher');
});
