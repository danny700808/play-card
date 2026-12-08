'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {database}=require('./helpers/security-fixtures.cjs');
const {createRentalReturn}=require('../functions/rentalReturn');
const html=fs.readFileSync(require.resolve('../rental-admin.html'),'utf8');
const source=fs.readFileSync(require.resolve('../functions/index.js'),'utf8');
const cut=(text,start,end)=>text.slice(text.indexOf(start),text.indexOf(end,text.indexOf(start)));
const lineId='U'+'1'.repeat(32);
const original={contractId:'RC-test',applicationId:'RA-test',rentalType:'digitalPiano',customerName:'測試客人',
  status:'租賃中',endDate:'2027-01-01',rentFee:2900,internalRentalCountCurrent:9,renewalEntries:[{rentFee:2900}]};
const params={contractId:'RC-test',returnDate:'2026-11-02'};
const contractPath='rentalContracts/RC-test',appPath='rentalApplications/RA-test';

function fixture(contract={},app={customerLineUserId:lineId}){
  const db=database({[contractPath]:{...original,...contract},[appPath]:app});
  const deps={db:db.db,today:()=> '2026-11-05',nowText:()=> '2026-11-05 12:00',timestamp:db.FieldValue.serverTimestamp,
    normalizePreference:value=>value||'both'};
  // Exercise the same transactional queue writer used by the deployed endpoint.
  const context={db:db.db,QUEUE_COLLECTION:'notificationQueue',clean:v=>String(v||''),stripUndefined:x=>x,
    admin:{firestore:{FieldValue:db.FieldValue}},nowText:deps.nowText};
  vm.runInNewContext(cut(source,'async function createNotificationQueue(','async function queueManagerNotification('),context);
  return {...db,...createRentalReturn({...deps,createNotificationQueue:context.createNotificationQueue})};
}

test('preview and final LINE use the selected local date and approved text, with no case numbers',async()=>{
  const f=fixture(),before=structuredClone(f.rows.get(contractPath));
  const preview=await f.preview(params);
  const expected='【柚子樂器｜電鋼琴退租通知】\n測試客人 您好，您租用的電鋼琴已於 2026 年 11 月 2 日完成退租。感謝您的租用！';
  assert.equal(preview.message,expected);
  assert.deepEqual(f.rows.get(contractPath),before);
  assert.equal(f.rows.size,2);
  await assert.rejects(f.complete(params),/預覽/);
  await assert.rejects(f.complete({...params,returnDate:'2026-11-01',previewKey:preview.previewKey}),/重新預覽/);
  const request={...params,previewKey:preview.previewKey};
  const both=await Promise.all([f.complete(request),f.complete(request)]);
  assert.equal(both.filter(r=>r.alreadyReturned).length,1);
  const c=f.rows.get(contractPath),q=f.rows.get('notificationQueue/'+c.returnLineQueueId);
  assert.equal(c.actualReturnDate,'2026-11-02');assert.equal(c.returnedAtText,'2026-11-05 12:00');
  assert.equal(c.status,'已退租');assert.equal(q.lineText,expected);assert.equal(q.targetLineUserId,lineId);
  assert.equal(q.channel,'line');assert.equal(q.status,'待發送');assert.equal(f.rows.size,3);
  for(const key of Object.keys(before).filter(k=>k!=='status'))assert.deepEqual(c[key],before[key]);
});

test('unpaired, revoked and email-only cases explicitly preview a record-only return',async()=>{
  for(const [contract,app] of [[{},{}],[{customerLineUserId:lineId},{globalLineRevokedAt:'yesterday'}],[{notificationPreference:'email'},{customerLineUserId:lineId}]]){
    const f=fixture(contract,app);const p=await f.preview(params);
    assert.ok(p.noticeReason);
    const result=await f.complete({...params,previewKey:p.previewKey});
    assert.equal(result.queueId,'');assert.equal(f.rows.size,2);assert.equal(f.rows.get(contractPath).returnLineSkipReason,p.noticeReason);
  }
});

test('changing recipient requires a new preview; invalid dates, missing and closed contracts produce no notifications',async()=>{
  const f=fixture(),p=await f.preview(params);
  f.rows.set(appPath,{customerLineUserId:'U'+'2'.repeat(32)});
  await assert.rejects(f.complete({...params,previewKey:p.previewKey}),/重新預覽/);
  for(const date of ['', '2026-02-30','2026-11-06'])await assert.rejects(f.preview({...params,returnDate:date}),/日期/);
  await assert.rejects(f.preview({...params,contractId:'missing'}),/找不到/);
  assert.equal(f.rows.size,2);
  const hist=fixture({status:'已退租',returnedAtText:'original'});assert.ok((await hist.preview(params)).alreadyReturned);
  assert.equal(hist.rows.size,2);assert.equal(hist.rows.get(contractPath).returnedAtText,'original');
  await assert.rejects(fixture({status:'已取消'}).preview(params),/狀態/);
});

test('all established, renewal and return-pending form actions open the date picker',()=>{
  const ctx={R:{clean:v=>String(v||'').trim()},hasFormalSubmittedData:()=>false};
  vm.runInNewContext(cut(html,'    function actionButtons(','    function adminBaseUrl('),ctx);
  for(const status of ['租賃中','到期提醒中','續約待確認','續約待付款','退租待安排']){
    const actions=ctx.actionButtons('contract',{...original,status});
    assert.ok(actions.includes(status==='退租待安排'?'completeReturn()':'markCustomerReturned()'));
  }
  assert.ok(!ctx.actionButtons('contract',{...original,status:'已退租'}).includes('markCustomerReturned()'));
});
