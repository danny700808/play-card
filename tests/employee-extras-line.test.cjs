'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {database}=require('./helpers/security-fixtures.cjs');
const {createPersonalWorkspace}=require('../functions/personalWorkspace');
const line=require('../functions/employeeExtraLine');
const request=(employeeId,manager)=>({auth:{token:{employee:true,email:employeeId+'@example.test',employeeId,manager}}});
const m=request('m',true),p=request('p',false),to='U'+'b'.repeat(32);
const entry={action:'extras-add',requestId:'test000000000001',employeeId:'p',employeeDocId:'doc',type:'reward',amount:1500,note:'課本銷售獎勵',date:'2026-12-20'};
const path='employeeExtraEntries/'+entry.requestId;
const legacy={...entry,month:'2026-12',identityType:'parttime',name:'小安',active:true,createdBy:'m'};
const manual={...entry,name:'小安',action:'extras-notify'};
function setup(patch={},send=async()=>'sent'){
 const f=database({'admins/m':{email:'m@example.test'},'employees/doc':{employeeId:'p',name:'小安',email:'p@example.test',identityType:'parttime',lineUserId:to,...patch}});
 const sent=[];
 const run=createPersonalWorkspace({...f,sendExtraLine:async(...args)=>{sent.push(args);return send(...args);}}).handle;
 return {...f,sent,run,admin:()=>run({action:'extras-admin',month:legacy.month},m)};
}
test('confirmed reward and fee only go to the bound person once, using saved details',async()=>{
 const {run,sent,admin,rows}=setup();
 const spoof={...entry,lineUserId:'Ufake',lineText:'fake',targetLineUserId:'fake',name:'別人'};
 await Promise.all([run(spoof,m),run(spoof,m)]);
 assert.equal(sent.length,1);assert.equal(sent[0][0],to);
 assert.equal(sent[0][1],line.message(legacy));
 assert.match(sent[0][1],/🍊 柚子樂器｜獎金通知\n\n小安，你好！.*2026\/12\/20.*課本銷售獎勵.*＋1,500 元.*薪資 → 獎金.*😊/s);
 const [view]=(await admin()).rows;
 assert.equal(view.lineStatus,'sent');assert.equal(view.linePreview,undefined);
 assert.equal((await run(manual,m)).lineStatus,'sent');assert.equal(sent.length,1);
 await run({...entry,requestId:entry.requestId+'f',type:'deduction',amount:100,note:'代購課本'},m);
 assert.equal(sent.length,2);assert.match(sent[1][1],/額外扣款通知.*代購課本.*－100 元.*薪資 → 額外扣款.*如有疑問/s);
 assert.doesNotMatch(sent[1][1],/1,500|合計|實領/);
 assert.equal(rows.size,4);
 assert.ok(!JSON.stringify(await run({action:'extras-month',month:legacy.month},p)).includes('line'));
 assert.ok(!JSON.stringify(await admin()).includes(to));
});
test('existing entry requires manager confirmation, stale or double submission does not send',async()=>{
 const {run,rows,sent,admin}=setup();
 rows.set(path,{...legacy});const view=(await admin()).rows[0];assert.equal(view.lineStatus,'unsent');
 assert.equal(view.linePreview,line.message(legacy));
 await run(entry,m);assert.equal(sent.length,0);
 for(const who of [p,request('p',true),request('m',false)])await assert.rejects(run(manual,who),{code:'permission-denied'});
 for(const patch of [{amount:200},{note:'test'},{employeeDocId:'m'},{name:'e'}])await assert.rejects(run({...manual,...patch},m),{code:'failed-precondition'});
 await Promise.all([run(manual,m),run(manual,m)]);
 assert.equal(sent.length,1);assert.equal(rows.size,3);assert.equal(rows.get(path).lineNotice.status,'sent');
});
test('missing, disabled, conflicting or group bindings never leak a notification',async()=>{
 for(const patch of [{lineUserId:''},{lineNotifyEnabled:false},{lineBindStatus:'revoked'},{lineUserId:'C'+'c'.repeat(32)},{'LINE User ID':'other'}]){
  const {sent,run}=setup(patch);const saved=await run(entry,m);assert.equal(saved.ok,true);assert.equal(sent.length,0);
 }
 for(const path of ['employees/other','admins/other']){
  const {sent,run,rows}=setup();rows.set(path,{lineUserId:to});assert.equal((await run(entry,m)).lineStatus,'conflict');assert.equal(sent.length,0);
 }
});
test('provider uncertainty keeps the original entry and key, blocks rebound or stale retries',async()=>{
 const {run,sent,rows}=setup({},async()=>{throw Error('timeout');});
 assert.equal((await run(entry,m)).lineStatus,'uncertain');
 await run(manual,m);assert.equal(sent.length,2);assert.equal(sent[0][2],sent[1][2]);
 rows.get('employees/doc').lineUserId='U'+'a'.repeat(32);
 assert.equal((await run(manual,m)).lineStatus,'conflict');
 rows.get(path).lineNotice.firstAttempt=Date.now()-86400000;
 assert.equal((await run(manual,m)).lineStatus,'review');assert.equal(sent.length,2);
});
test('staff receives the correct route, preview and report never notify',async()=>{
 const {run,sent,admin}=setup({identityType:'staff'});
 await run(entry,m);await admin();await run({action:'preview-extras',month:'2026-12',employeeDocId:'doc'},m);
 assert.equal(sent.length,1);assert.match(sent[0][1],/工作台 → 增減/);
});
test('provider accepts an already accepted retry as sent and never sends to another channel',async t=>{
 const old=process.env.LINE_CHANNEL_ACCESS_TOKEN;process.env.LINE_CHANNEL_ACCESS_TOKEN='dummy';
 t.after(()=>{if(old===undefined)delete process.env.LINE_CHANNEL_ACCESS_TOKEN;else process.env.LINE_CHANNEL_ACCESS_TOKEN=old;});
 let status=409;
 const mock=t.mock.method(global,'fetch',async()=>new Response('',{status,headers:{'x-line-accepted-request-id':'test'}}));
 assert.equal(await line.push(to,'abc','key'),'sent');
 const [url,options]=mock.mock.calls[0].arguments;assert.equal(url,'https://api.line.me/v2/bot/message/push');
 assert.equal(options.headers['X-Line-Retry-Key'],'key');assert.equal(JSON.parse(options.body).to,to);
 status=400;assert.equal(await line.push(to,'abc','key'),'failed');assert.equal(mock.mock.callCount(),2);
});
