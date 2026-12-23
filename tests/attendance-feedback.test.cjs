'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {create,CASES,RECORDS}=require('../functions/attendanceFeedback');
const {prepareStudentDelivery}=require('../functions/portalNotificationPolicy');
const {campaign}=require('../functions/passReview');
const teacherId=campaign.pilotTeacherId,studentId='s',operationId='first',date='2026-12-16';
const hash=v=>require('node:crypto').createHash('sha256').update(v).digest('hex');
const id=hash(operationId+'|'+studentId);
const owner={role:'student',lineUserId:'Alice'}, teacher={role:'teacher',teacherId};
const event={subjectName:'木吉他',studentNames:['小安','小文'],studentIds:[studentId,'s2'],sourceId:'lesson',fixedCourseId:'course',startTime:'14:00',endTime:'15:00'};
const pending={action:'report',studentId,id,version:1,answer:'absent'};
const confirm={action:'confirm',id,version:2};
const family='coursePortalStudentBindings',teachers='coursePortalTeacherBindings';
const cancellation='coursePortalAttendanceCancellationRequests/'+hash('attendance-cancellation|'+operationId);
function fixture(){
  const values=new Map(),binding={studentId,status:'active',approvalStatus:'approved',lineUserId:owner.lineUserId};
  values.set(family+'/one',binding);values.set(family+'/copy',{...binding});
  values.set(family+'/revoked',{...binding,status:'revoked',lineUserId:'Bob'});
  values.set(family+'/other',{...binding,studentId:'s2',lineUserId:'Charlie'});
  values.set(teachers+'/one',{teacherId,status:'active',lineUserId:'Teacher'});
  values.set(teachers+'/another',{teacherId:'t2',status:'active',lineUserId:'NotTeacher'});
  const docs=col=>[...values].filter(([k])=>k.startsWith(col+'/')).map(([k,v])=>({id:k.split('/')[1],data:()=>v}));
  const db={collection:col=>({
    doc:key=>({key:col+'/'+key,id:key,get:async()=>({data:()=>values.get(col+'/'+key)})}),
    where:(field,op,val)=>({get:async()=>({docs:docs(col).filter(d=>d.data()[field]===val)})})
  }),async runTransaction(callback){
    const plan=[];
    const tx={get:r=>{assert.equal(plan.length,0,'read after write');return r.get();},
      set:(ref,v)=>plan.push([ref.key,v]),create:(ref,v)=>{assert(!values.has(ref.key));plan.push([ref.key,v]);}};
    const result=await callback(tx);plan.forEach(([key,v])=>values.set(key,v));return result;
  }};
  const api=create({db,hash,base:'https://portal.test',nowText:()=> '2026/12/23 20:03',stamp:()=>1,
    allowed:async(t,s)=>t===teacherId&&s===studentId,fail:m=>{throw Error(m)}});
  const change=async(attended=true,override={})=>db.runTransaction(async tx=>{
    const commit=await api.prepare(tx,{teacherId,operationId,date,event,students:['s','s2'],attended,...override});
    if(!commit)return;
    tx.set(db.collection(RECORDS).doc(id),{teacherId,studentId,operationId,date,active:attended,status:attended?'attended':'cancelled'});
    commit();
  });
  return {values,db,api,change,rows:()=>docs('notificationQueue').map(d=>d.data()),current:()=>values.get(CASES+'/'+id),
    run:(data,role=owner)=>api.run(data,role,[binding])};
}
test('late signature shows the lesson date, only for approved student; no group names or duplicate pushes',async()=>{
  const f=fixture();await f.change(true,{teacherId:'other'});await f.change(true,{manager:true});assert.equal(f.rows().length,0);
  await f.change();await f.change();const [q]=f.rows();assert.equal(f.rows().length,1);assert.equal(q.targetLineUserId,'Alice');
  assert.match(q.lineText,/小安 12 月 16 日有上木吉他課，老師已簽到/);
  assert.doesNotMatch(q.lineText,/小文|20:03|12 月 23/);assert(q.lineText.endsWith('feedback='+id));
  const list=await f.run({action:'list',studentId});assert.equal(list.rows.length,1);assert(!list.rows[0].eventId);
  assert.deepEqual((await f.run({action:'list'},teacher)).rows,[]);
});
test('report goes only to the responsible teacher, no record change, no cross-account or duplicate',async()=>{
  const f=fixture();await f.change();
  for(const data of [{...pending,answer:'other'},{...pending,studentId:'s2'},{...pending,version:4},{...pending,action:'confirm'}])
    await assert.rejects(f.run(data));
  await assert.rejects(f.run(pending,{role:'student',lineUserId:'Bob'}));
  await assert.rejects(f.run({action:'list'},{role:'teacher',teacherId:'another'}));
  const result=await f.run({...pending,teacherId:'another'});assert.equal(result.row.status,'pending');
  assert.equal(f.values.get(RECORDS+'/'+id).status,'attended');
  assert.equal(f.rows()[1].targetLineUserId,'Teacher');assert.match(f.rows()[1].body,/這天沒上課/);
  assert.equal((await f.run({action:'list'},teacher)).rows[0].eventId,'lesson');
  await assert.rejects(f.run(pending));await assert.rejects(f.run({...pending,version:2}));
  assert.equal(f.rows().length,2);
});
test('cross-day cancellation does not close until approved, teacher denial of change confirms only the original',async()=>{
  const f=fixture();await f.change();await f.run(pending);
  f.values.set(cancellation,{status:'pending'});
  assert.equal((await f.run({action:'list'},teacher)).rows[0].status,'reviewing');
  await assert.rejects(f.run(confirm,teacher));assert.equal(f.rows().length,2);
  f.values.set(cancellation,{status:'rejected'});
  assert.equal((await f.run({action:'list'},teacher)).rows[0].status,'pending');
  await f.run(confirm,teacher);
  assert.equal(f.current().status,'resolved');assert.equal(f.current().attended,true);
  assert.match(f.rows()[2].body,/保留原簽到紀錄/);await assert.rejects(f.run(confirm,teacher));
});
test('approved cancellation and subsequent authorized re-sign generate a single result per transition',async()=>{
  const f=fixture();await f.change();await f.run(pending);f.values.set(cancellation,{status:'approved'});
  await f.change(false);await f.change(false);assert.equal(f.current().status,'resolved');assert.equal(f.rows().length,3);
  assert.match(f.rows()[2].body,/簽到已取消/);await assert.rejects(f.run(confirm,teacher));
  await f.run({...pending,version:3,answer:'present'});assert.match(f.rows()[3].body,/這天有上課/);
  await f.change(true,{manager:true});assert.equal(f.rows().length,5);assert.match(f.rows()[4].body,/已更正為有上課/);
});
test('changed attendance, revocation and obsolete pushes fail closed',async()=>{
  const f=fixture();await f.change();const notice=f.rows()[0];
  const dispatch=r=>prepareStudentDelivery(f.db,r,r.queueId,1);
  assert(await dispatch(notice));await f.run(pending);assert.equal(await dispatch(notice),null);
  const teacherNotice=f.rows()[1];assert(await dispatch(teacherNotice));
  f.values.delete(teachers+'/one');assert.equal(await dispatch(teacherNotice),null);
  f.values.delete(RECORDS+'/'+id);await assert.rejects(f.run(confirm,teacher));
  const g=fixture();await g.change();g.values.delete(family+'/one');g.values.delete(family+'/copy');
  await assert.rejects(g.run(pending));assert.equal(await prepareStudentDelivery(g.db,g.rows()[0],'x',1),null);
  const h=fixture();h.values.delete(family+'/one');h.values.delete(family+'/copy');await h.change();
  assert.equal(h.rows().length,0);assert(!h.current());
});
test('LINE previews have one action to the authenticated lesson, never a sign-in token or a long URL in the text',async()=>{
  const f=fixture();await f.change();await f.run(pending);await f.change(false);
  const {lineCard}=require('../functions/attendanceFeedback');
  assert.equal(lineCard({source:'unrelated'}),null);
  f.rows().forEach((q,i)=>{
    const msg=lineCard(q),body=msg.contents.body.contents;
    assert.equal(msg.type,'flex');assert.doesNotMatch(msg.altText,/https:|sessionToken/);
    assert.equal(body.filter(c=>c.type==='button').length,1);
    const {action}=body.at(-1);assert.equal(action.label,['有疑問，回報老師','前往核對','查看上課紀錄'][i]);
    const url=new URL(action.uri);assert.equal(url.searchParams.get('feedback'),id);
    assert.equal(url.pathname,i===1?'/teacher-course-portal.html':'/student-course-portal.html');
  });
});
test('voided or unbound receipts cannot be sent on retry',async()=>{
  const f=fixture(),imageUrl='https://portal.test/sample.png',key='coursePortalTuitionReceipts/paid';
  f.values.set(key,{status:'issued',active:true,studentId,renderStatus:'ready',imageUrl});
  const q={source:'course-portal',studentId,pilotReceiptBindingId:'one',tuitionReceiptId:'paid',targetLineUserId:'Alice',lineImageUrl:imageUrl};
  assert(await prepareStudentDelivery(f.db,q,'x',1));
  f.values.set(key,{...f.values.get(key),active:false});
  assert.equal(await prepareStudentDelivery(f.db,q,'x',1),null);
  f.values.set(key,{...f.values.get(key),active:true});f.values.delete(family+'/one');
  assert.equal(await prepareStudentDelivery(f.db,q,'x',1),null);
});
