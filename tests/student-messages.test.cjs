'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fixture,B,send,account}=require('./helpers/student-messages.cjs');
const {cleanupDrafts,studentReplyLineText}=require('../functions/studentMessages');
const img=i=>'data:image/jpeg;base64,'+Buffer.from('photo-'+i).toString('base64');
const upload=(i,extra={})=>({action:'upload',uploadId:i.toString(16).padStart(32,'0'),image:img(i),...extra});
test('multi-photo send, direct reply and protected readback work only for the correct parties',async()=>{
  const f=fixture(),ids=[];
  for(let i=0;i<9;i++)ids.push((await f.user(upload(i))).id);
  assert.equal(f.queue().length,0);
  assert.equal((await f.user(upload(2))).id,ids[2]);
  assert.equal(f.photos.size,9);
  const payload={...send,topic:undefined,imageIds:ids};
  await assert.rejects(f.user({...payload,sessionToken:'peer'}));
  await assert.rejects(f.user({...payload,studentId:'b'}));
  await assert.rejects(f.user({...payload,imageIds:[ids[0],ids[0]]}));
  await assert.rejects(f.user({...payload,imageIds:[ids[0],'f'.repeat(64)]}));
  assert.equal(f.records().length,0);
  const {id}=await f.user(payload);
  assert.equal((await f.user(payload)).id,id);
  await assert.rejects(f.user({...payload,imageIds:ids.slice(1)}));
  const [notice]=f.queue();
  assert.equal(f.queue().length,1);
  assert.equal(notice.studentMessageId,id);
  assert.ok(notice.body.endsWith('student-messages-admin.html?id='+id));
  assert.ok(![payload.body,ids[0],'測試甲','測試媽媽'].some(x=>JSON.stringify(notice).includes(x)));
  const detail={action:'detail',id},pic={action:'image',id,imageId:ids[7]};
  assert.deepEqual((await f.manager(detail)).item.imageIds,ids);
  assert.deepEqual((await f.user()).items[0].imageIds,ids);
  assert.equal((await f.user(pic)).image,img(7));
  assert.equal((await f.manager({...pic,admin:true})).image,img(7));
  for(const req of [detail,{...pic,admin:true},{...pic,studentId:'b'},{...pic,sessionToken:'peer'},
    {...pic,imageId:'a'.repeat(64)},upload(8,{sessionToken:'bogus'}),upload(9,{image:'file://x'})])
    await assert.rejects(f.user(req));
  await f.manager({action:'reply',id,reply:'已核對'});
  assert.equal((await f.manager(detail)).item.reply,'已核對');
  f.rows.get(B+'mine').teacherInviteId='replacement';
  await assert.rejects(f.user(pic));
});
test('photo-only messages, independent uploads and abandoned drafts',async()=>{
  const f=fixture();
  const {id:a}=await f.user(upload(1)),{id:b}=await f.user(upload(2)),{id:c}=await f.user(upload(3));
  const picture={...send,body:'',topic:'留言',imageIds:[a]};
  const {id}=await f.user(picture);
  assert.equal((await f.user()).items[0].body,'');
  assert.equal((await f.manager({action:'detail',id})).item.imageIds[0],a);
  await assert.rejects(f.user({action:'image',id,imageId:b}));
  f.later();
  await assert.rejects(f.user({...picture,requestId:send.requestId+'9'}));
  const col=f.db.collection('coursePortalStudentMessageImages');
  // Pretend a stale cleanup query also included a committed and a recent upload.
  const stale=await Promise.all([a,b,c].map(k=>col.doc(k).get()));
  await col.doc(b).set({expiresAt:1},{merge:true});
  const db={...f.db,collection:()=>({where:()=>({limit:()=>({get:async()=>({docs:stale})})})})};
  const report=await cleanupDrafts({db,media:f.media,now:()=>2});
  assert.equal(report.removed,1);
  assert.equal(f.photos.has(b),false);
  assert.equal(f.photos.has(c),true);
  assert.equal((await f.user({action:'image',id,imageId:a})).image,img(1));
});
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
test('manager reply visible to original sender only, queued notice contains no free text',async()=>{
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
  assert.equal(q.studentMessageReplyId,id);
  assert.ok(!JSON.stringify(q).includes(answer.reply));
  assert.equal(await studentReplyLineText(f.db,q,q.queueId,'https://portal.test/play-card/'),
    '【柚子樂器｜留言回覆】\n\n'+answer.reply+'\n\n如有其他問題，歡迎點下方連結繼續留言。\nhttps://portal.test/play-card/student-course-portal.html?tab=messages&studentId=a');
});
test('LINE keeps a 1,000-character multiline reply and omits the original message, images and account details',async()=>{
  const f=fixture(),{id}=await f.user(send);
  const reply='您好！\n\n'+'甲'.repeat(995);
  await f.manager({action:'reply',id,reply});
  const q=f.queue()[1];
  const text=await studentReplyLineText(f.db,q,q.queueId,'https://portal.test/play-card');
  assert.ok(text.includes(reply));
  assert.ok(text.endsWith('/play-card/student-course-portal.html?tab=messages&studentId=a'));
  for (const str of [send.body,id,'測試媽媽','測試甲']) assert.ok(!text.includes(str));
});
test('LINE retrieves private text only for the original binding and matching queue at delivery',async()=>{
  const f=fixture(),{id}=await f.user(send);
  await f.manager({action:'reply',id,reply:'測試內容'});
  const q=f.queue()[1],text=(patch={},key=q.queueId)=>studentReplyLineText(f.db,{...q,...patch},key,'https://portal.test');
  assert.equal(await text({},'another-queue'),null);
  for(const patch of [{channel:'email'},{targetLineUserId:'another'},{studentId:'b'},
    {studentMessageReplyId:'f'.repeat(64)},{source:'another'},{queueId:'another'}])
    assert.equal(await text(patch),null);
  const original=f.rows.get(B+'mine');
  for(const patch of [{status:'revoked'},{lineFriendFlag:false},{lineUserId:'replacement'},
    {teacherInviteId:'replacement'},{studentId:'b'}]){
    f.rows.set(B+'mine',{...original,...patch});
    assert.equal(await text(),null);
  }
  f.rows.delete(B+'mine');
  assert.equal(await text(),null);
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
    if(verified) {
      const q=f.queue()[1];
      assert.equal(q.targetEmail,account.email);
      assert.ok(!q.studentMessageReplyId && !q.body.includes('請確認設定'));
      assert.equal(await studentReplyLineText(f.db,q,q.queueId,'https://portal.test'),null);
    }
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
