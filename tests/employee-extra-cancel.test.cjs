'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {database}=require('./helpers/security-fixtures.cjs');
const {createPersonalWorkspace}=require('../functions/personalWorkspace');
const {rewards}=require('../functions/employeeExtras');
const month='2026-12',date=month+'-20',to='U'+'b'.repeat(32);
const request=(employeeId,manager=false)=>({auth:{token:{employee:true,email:employeeId+'@example.test',employeeId,manager}}});
const manager=request('m',true),person=request('p');
const base={requestId:'cancel0000000001',employeeDocId:'doc',date,note:'課本銷售獎勵',type:'reward',amount:1500};
const path='employeeExtraEntries/'+base.requestId;
function setup(patch={},send=async()=>'sent'){
 const f=database({'admins/m':{email:'m@example.test'},'employees/doc':{
  employeeId:'p',name:'小安',email:'p@example.test',identityType:'parttime',lineUserId:to}});
 const sent=[];
 const run=createPersonalWorkspace({...f,sendExtraLine:async(...args)=>{sent.push(args);return send(...args);}}).handle;
 const details={...base,...patch},expected={...details,name:'小安'};
 const add={...details,action:'extras-add',employeeId:'p'};
 const cancel={...expected,action:'extras-cancel',confirm:true};
 const retry={...expected,action:'extras-cancel-notify'};
 const admin=async()=>(await run({action:'extras-admin',month,includeCancelled:true},manager)).rows;
 const own=async()=>(await run({action:'extras-month',month},person)).rows;
 const expenses=async()=>rewards(await f.db.collection('employeeExtraEntries').get(),
  {docs:[]},{docs:[]},new Map(),month+'-01',month+'-31');
 return {...f,sent,run,add,cancel,retry,admin,own,expenses};
}
test('only a manager can cancel or resend, and cancellation requires explicit confirmation of unchanged details',async()=>{
 const {run,add,cancel,retry,rows,sent}=setup();
 await run(add,manager);
 const before=structuredClone(rows.get(path));
 for(const action of [cancel,retry]){
  for(const who of [person,request('m'),request('p',true)])
   await assert.rejects(run(action,who),{code:'permission-denied'});
 }
 for(const confirm of [undefined,false,'true',1])await assert.rejects(run({...cancel,confirm},manager));
 for(const patch of [{name:'別人'},{employeeDocId:'other'},{date:month+'-21'},{note:'新事由'},{type:'deduction'},{amount:500}])
  await assert.rejects(run({...cancel,...patch},manager));
 await assert.rejects(run({...cancel,requestId:'cancel0000000002'},manager));
 await assert.rejects(run(retry,manager));
 assert.deepEqual(rows.get(path),before);
 assert.equal(sent.length,1);
});
test('concurrent cancellation preserves the audit record and sends one separate LINE to the original employee',async()=>{
 const {run,add,cancel,rows,sent,admin,own,expenses}=setup();
 await run(add,manager);
 const before=structuredClone(rows.get(path));
 assert.equal((await own()).length,1);
 assert.deepEqual((await expenses()).map(row=>row.amount),[base.amount]);
 const spoof={...cancel,lineUserId:'Ufake',lineText:'fake',targetLineUserId:'fake'};
 const results=await Promise.all([run(spoof,manager),run(spoof,manager)]);
 assert.equal(results.filter(r=>r.duplicate).length,1);
 const duplicate=await run(cancel,manager);
 assert.equal(duplicate.duplicate,true);
 assert.equal(duplicate.lineStatus,'sent');
 const r=rows.get(path);
 assert.equal(r.active,false);
 assert.ok(r.cancelledAt);
 assert.equal(r.cancelledBy,'m');
 for(const key of Object.keys(before))if(key!=='active')assert.deepEqual(r[key],before[key]);
 assert.equal(r.cancelLineNotice.status,'sent');
 assert.equal(sent.length,2);
 const [target,text,key]=sent[1];
 assert.equal(target,to);
 assert.match(text,/取消/);
 assert.match(text,/獎金/);
 assert.match(text,/小安/);
 assert.match(text,/課本銷售獎勵/);
 assert.match(text,/1,500/);
 assert.doesNotMatch(text,/fake/);
 assert.ok(key);
 assert.notEqual(key,sent[0][2]);
 assert.deepEqual(await own(),[]);
 assert.deepEqual((await run({action:'preview-extras',employeeDocId:'doc',month},manager)).rows,[]);
 assert.deepEqual(await expenses(),[]);
 const view=await admin();
 assert.deepEqual((await run({action:'extras-admin',month},manager)).rows,[]);
 assert.equal(view.length,1);
 assert.equal(view[0].cancelled,true);
 assert.equal(view[0].lineStatus,'sent');
 assert.equal(view[0].linePreview,undefined);
 assert.ok(!JSON.stringify(view).includes(to));
});
test('an in-flight original notice must finish before its entry can be cancelled',async()=>{
 let started,release;
 const sending=new Promise(resolve=>{started=resolve;});
 const response=new Promise(resolve=>{release=resolve;});
 const {run,add,cancel,rows,sent}=setup({},async()=>{started();return sent.length===1?response:'sent';});
 const adding=run(add,manager);
 await sending;
 try{
  assert.equal(rows.get(path).lineNotice.status,'sending');
  await assert.rejects(run(cancel,manager));
  assert.equal(rows.get(path).active,true);
  assert.equal(sent.length,1);
 }finally{release('sent');await adding;}
 assert.equal((await run(cancel,manager)).lineStatus,'sent');
 assert.equal(sent.length,2);
});
test('failed deduction cancellation remains cancelled and only its own preview and retry key are used',async()=>{
 const statuses=['sent','failed','sent'];
 const {run,add,cancel,retry,admin,own,rows,sent}=setup({type:'deduction',note:'代購課本'},async()=>statuses.shift());
 await run(add,manager);
 assert.equal((await run(cancel,manager)).lineStatus,'failed');
 assert.deepEqual(await own(),[]);
 const [view]=await admin();
 assert.equal(view.cancelled,true);
 assert.equal(view.lineStatus,'failed');
 assert.equal(view.linePreview,sent[1][1]);
 assert.match(view.linePreview,/額外扣款/);
 assert.match(view.linePreview,/取消/);
 assert.match(view.linePreview,/代購課本/);
 const duplicate=await run(cancel,manager);
 assert.equal(duplicate.duplicate,true);
 assert.equal(duplicate.lineStatus,'failed');
 await assert.rejects(run({...retry,note:'異動'},manager));
 assert.equal(sent.length,2);
 assert.equal((await run(retry,manager)).lineStatus,'sent');
 assert.deepEqual(sent[2],sent[1]);
 assert.notEqual(sent[2][2],sent[0][2]);
 assert.equal(rows.get(path).active,false);
 assert.equal(rows.get(path).lineNotice.status,'sent');
 assert.equal(rows.get(path).cancelLineNotice.status,'sent');
 assert.equal((await admin())[0].linePreview,undefined);
 assert.equal((await run(retry,manager)).lineStatus,'sent');
 assert.equal(sent.length,3);
});
test('an unsent original notice cannot be sent after cancellation',async()=>{
 const {run,add,cancel,retry,rows,sent}=setup();
 rows.set(path,{...add,name:'小安',identityType:'parttime',month,active:true,createdBy:'m'});
 await run(cancel,manager);
 await assert.rejects(run({...retry,action:'extras-notify'},manager));
 assert.equal(sent.length,1);
 assert.match(sent[0][1],/取消/);
});
test('cancellation survives missing binding and retries only after a unique employee binding is restored',async()=>{
 const {run,add,cancel,retry,rows,sent,admin}=setup();
 await run(add,manager);
 const original=rows.get('employees/doc');
 rows.set('employees/doc',{...original,lineUserId:''});
 assert.equal((await run(cancel,manager)).lineStatus,'unbound');
 assert.equal((await admin())[0].cancelled,true);
 await assert.rejects(run(add,manager));
 rows.set('employees/doc',original);
 rows.set('employees/other',{employeeId:'q',lineUserId:to});
 assert.equal((await run(retry,manager)).lineStatus,'conflict');
 assert.equal(sent.length,1);
 rows.delete('employees/other');
 assert.equal((await run(retry,manager)).lineStatus,'sent');
 assert.equal(sent.length,2);
 assert.match(sent[1][1],/取消/);
});
