'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fixture,B,send,account}=require('./helpers/student-messages.cjs');
test('sender comes from an active binding and both roles reject forged identities',async()=>{
  const f=fixture();
  for(const payload of [{...send,studentId:'z'},{...send,sessionToken:'staff'},{...send,studentId:'b',sessionToken:'peer'},
    {...send,body:' '},{...send,body:'x'.repeat(1001)},{...send,topic:'forged'},{...send,requestId:'a/b'},
    {action:'inbox',manager:true},{action:'reply',id:'x'},{action:'delete'}]) await assert.rejects(f.user(payload));
  assert.equal(f.records().length,0);
  await f.user({...send,studentName:'fake',sender:'fake',relationship:'fake',targetLineUserId:'fake'});
  const [r]=(await f.manager()).items;
  assert.equal(r.studentName,'測試甲');assert.equal(r.sender,'測試媽媽');assert.equal(r.relationship,'母親');
  assert.equal(r.body,send.body);assert.equal(r.status,'pending');assert.equal(r.notify,'line');
  assert.equal((await f.user({sessionToken:'peer'})).items.length,0);
  assert.equal((await f.user({studentId:'b'})).items.length,0);
  assert.equal(f.queue().length,1);assert.match(f.queue()[0].body,/student-messages-admin/);
  assert.ok(!f.queue()[0].body.includes(send.body));
  assert.ok(!JSON.stringify(await f.user()).includes('line1'));
  f.rows.get(B+'mine').status='revoked';
  await assert.rejects(f.user());
  await assert.rejects(f.manager({action:'reply',id:r.id,reply:'回覆'}));
});
test('retries enqueue once, throttling and replacement bindings keep history private',async()=>{
  const f=fixture();
  const [a,b]=await Promise.all([f.user(send),f.user(send)]);
  assert.equal(a.id,b.id);assert.equal(f.queue().length,1);
  await assert.rejects(f.user({...send,body:'更改'}));
  await assert.rejects(f.user({...send,requestId:send.requestId+'2'}),{code:'resource-exhausted'});
  f.rows.get(B+'mine').teacherInviteId='second';
  assert.equal((await f.user()).items.length,0);
  await assert.rejects(f.manager({action:'reply',id:a.id,reply:'回覆'}));
  assert.equal(f.queue().length,1);
});
test('manager reply visible to original sender only, notice contains no free text',async()=>{
  const f=fixture();
  const {id}=await f.user(send);
  const answer={action:'reply',id,reply:'測試回覆的內容',targetLineUserId:'fake'};
  await assert.rejects(f.manager({...answer,reply:' '}));
  await f.manager(answer);await f.manager(answer);
  await assert.rejects(f.manager({...answer,reply:'另一段'}));
  const [item]=(await f.user()).items;
  assert.equal(item.reply,answer.reply);assert.equal(item.status,'answered');
  assert.equal((await f.user({sessionToken:'peer'})).items.length,0);
  assert.equal((await f.manager()).items.length,0);
  assert.equal((await f.manager({status:'answered'})).items[0].id,id);
  assert.equal(f.queue().length,2);const q=f.queue()[1];
  assert.equal(q.targetLineUserId,'line1');assert.equal(q.channel,'line');
  assert.ok(!q.body.includes(answer.reply));assert.match(q.body,/tab=messages&studentId=a/);
});
test('email and portal-only senders are supported, with no notices to other accounts',async()=>{
  for (const verified of [false,true]){
    const f=fixture();
    f.rows.get(B+'peer').emailVerified=verified;
    const {id}=await f.user({...send,sessionToken:'peer'});
    const [item]=(await f.manager()).items;
    assert.equal(item.sender,'t***@example.org');
    assert.equal((await f.manager({action:'reply',id,reply:'請確認設定'})).queued,verified);
    assert.equal(f.queue().length,verified?2:1);
    if(verified) assert.equal(f.queue()[1].targetEmail,account.email);
    assert.equal((await f.user()).items.length,0);
  }
});
test('pagination stays inside each sender and returns newest first',async()=>{
  const f=fixture();
  await f.user({...send,sessionToken:'peer'});
  for(let i=0;i<12;i++){await f.user({...send,body:'測試'+i,requestId:send.requestId+i});f.later();}
  const first=await f.user();const second=await f.user({cursor:first.next});
  assert.equal(first.items.length,10);assert.equal(first.items[0].body,'測試11');
  assert.deepEqual(second.items.map(x=>x.body),['測試1','測試0']);assert.equal(second.next,'');
  await assert.rejects(f.user({cursor:'bad'}));
  await assert.rejects(f.user({...send,requestId:send.requestId+'overflow'}),{code:'resource-exhausted'});
});
