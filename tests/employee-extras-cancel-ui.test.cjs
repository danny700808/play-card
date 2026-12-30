'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const {database}=require('./helpers/security-fixtures.cjs');
const {createPersonalWorkspace}=require('../functions/personalWorkspace');

async function open(t,type='reward',results=['sent']){
 const dom=new JSDOM(fs.readFileSync('employee-extras.html','utf8'),{url:'https://example.test/employee-extras.html',runScripts:'outside-only'});
 t.after(()=>dom.window.close());
 const w=dom.window,d=w.document,el=id=>d.getElementById(id);
 const date=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Taipei'});
 const path='employeeExtraEntries/cancel1234567890';
 const f=database({'admins/m':{email:'m@example.test'},
  'employees/doc':{employeeId:'p',identityType:'staff',name:'小安',lineUserId:'U'+'a'.repeat(32)},
  [path]:{active:true,employeeId:'p',employeeDocId:'doc',name:'小安',identityType:'staff',date,month:date.slice(0,7),
   type,amount:1500,note:'<b>測試</b>',lineNotice:{status:'sent'}}});
 const messages=[],calls=[],updates=[];
 const service=createPersonalWorkspace({...f,sendExtraLine:async(to,msg)=>{messages.push(msg);return results.shift();}});
 w.requireLogin=()=>({id:'m'});w.ensureHrSession=async()=>{};
 w.BroadcastChannel=class{constructor(name){this.name=name;}postMessage(msg){updates.push([this.name,msg]);}close(){}};
 w.YZProtectedData={call:(_,args)=>{
  calls.push(args.action);
  return service.handle(args,{auth:{token:{manager:true,employee:true,email:'m@example.test',employeeId:'m'}}});
 }};
 const dialog=el('lineDialog');dialog.showModal=()=>{dialog.open=true;};dialog.close=()=>{dialog.open=false;dialog.onclose();};
 await w.eval(fs.readFileSync('employee-extras.js','utf8'));
 return {d,el,dialog,messages,calls,updates,row:()=>f.rows.get(path),click:()=>d.querySelector('.cancelEntry').click()};
}

test('desktop cancellation displays exact LINE content, backs out safely and confirms only once',async t=>{
 const {d,el,dialog,messages,calls,updates,row,click}=await open(t);
 assert.match(el('totals').textContent,/獎金 1,500 元/);
 click();
 assert.equal(dialog.open,true);
 assert.match(el('lineTitle').textContent,/取消.*小安.*獎金/);
 assert.match(el('linePreview').textContent,/原登記日期.*測試.*1,500 元/s);
 assert.equal(el('linePreview').childElementCount,0);
 assert.match(el('lineSend').textContent,/確認取消並通知本人/);
 el('lineCancel').click();
 assert.equal(row().active,true);assert.equal(dialog.open,false);
 assert.deepEqual(calls,['extras-admin']);assert.deepEqual(messages,[]);
 click();const shown=el('linePreview').textContent;
 await Promise.all([el('lineSend').onclick(),el('lineSend').onclick()]);
 assert.deepEqual(calls,['extras-admin','extras-cancel','extras-admin']);
 assert.deepEqual(messages,[shown]);
 assert.deepEqual(updates,[['youzi-store-rewards','updated']]);
 assert.equal(row().active,false);
 assert.equal(d.querySelector('.cancelEntry'),null);
 assert.match(el('totals').textContent,/獎金 0 元.*共 0 筆.*1 筆已取消/);
 assert.match(d.querySelector('.entry.cancelled').textContent,/已取消.*取消通知.*LINE 已送出/);
 assert.equal(d.querySelector('.rowActions button'),null);
 await el('refresh').onclick();assert.equal(messages.length,1);
});

test('failed LINE delivery leaves deduction cancelled, retry sends only the cancellation notice',async t=>{
 const {d,el,messages,calls,updates,row,click}=await open(t,'deduction',['failed','sent']);
 click();await el('lineSend').onclick();
 assert.equal(row().active,false);
 assert.match(el('recordMessage').textContent,/額外扣款.*已取消.*未送出/);
 assert.match(el('totals').textContent,/額外扣款 0 元/);
 assert.equal(d.querySelector('.cancelEntry'),null);
 assert.deepEqual(updates,[]);
 d.querySelector('.delivery button').click();
 assert.equal(el('linePreview').textContent,messages[0]);assert.match(messages[0],/額外扣款取消通知/);
 assert.equal(el('lineSend').textContent,'確認傳送 LINE');
 await el('lineSend').onclick();
 assert.deepEqual(calls,['extras-admin','extras-cancel','extras-admin','extras-cancel-notify','extras-admin']);
 assert.equal(messages.length,2);assert.equal(messages[1],messages[0]);
 assert.equal(d.querySelector('.delivery button'),null);assert.equal(row().active,false);
});
