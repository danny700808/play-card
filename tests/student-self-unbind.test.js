'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {database}=require('./helpers/security-fixtures.cjs');
const {createBindingReview}=require('../functions/studentBindingReview');
const {rosterBindings}=require('../functions/studentRosterBindings');
const B='coursePortalStudentBindings/', S='coursePortalSessions/', Q='notificationQueue/';
function fixture(){
  const parent={studentId:'a',name:'測試甲',status:'active',lineUserId:'me',authAccountId:'mine',lineDisplayName:'測試媽媽',relationship:'母親'};
  const other={studentId:'a',name:'測試甲',status:'active',authAccountId:'second',email:'example@example.com',relationship:'父親'};
  const {db,rows,FieldValue}=database({
    'coursePortalTeacherBindings/t1':{teacherId:'teacher',lineUserId:'teacher-line',status:'active'},
    'coursePortalTeacherBindings/t2':{teacherId:'teacher',lineUserId:'teacher-line',status:'active'},
    'coursePortalTeacherBindings/old':{teacherId:'teacher',lineUserId:'old-line',status:'revoked'},
    'coursePortalTeacherBindings/other':{teacherId:'other',lineUserId:'another-line',status:'active'},
    [B+'own']:parent,[B+'peer']:other,[B+'sibling']:{...other,studentId:'b'},
    [S+'mine']:{role:'student',status:'active',lineUserId:'me',studentIds:['a']},
    [S+'peer']:{role:'student',status:'active',authAccountId:'second',studentIds:['a','b']},
    [Q+'a']:{studentId:'a',targetEmail:other.email,status:'待發送'},
    [Q+'b']:{studentId:'b',targetEmail:other.email,status:'待發送'},
    [Q+'me']:{studentId:'a',targetLineUserId:parent.lineUserId,status:'待發送'}
  });
  FieldValue.arrayUnion=id=>[id];FieldValue.arrayRemove=id=>({remove:id});
  const service=createBindingReview({db,FieldValue,checkInvitingTeacher:async(t,s)=>{
    if(t!=='teacher'||s!=='a')throw Error('unrelated teacher');
  },maskedEmail:()=>'e***@example.com',portalBase:'https://example.org'});
  const student=(data={})=>service.student({studentId:'a',teacherId:'teacher',...data},[{...parent,__id:'own'}]);
  const request=async(id='peer',overrides={})=>student({action:'request-removal',bindingId:id,reason:'已換帳號',
    version:(await student()).accounts.find(r=>r.id===id)?.version,...overrides});
  const pending=()=>service.pending('teacher');
  const choice=async()=>{const [r]=await pending();return {key:r.key,requestId:r.requestId,studentId:r.studentId,bindingId:r.target.id,decision:'approve',kind:r.kind,confirmed:true};};
  const review=(payload,teacherId='teacher',preview=false)=>rosterBindings({
    db,FieldValue,Timestamp:{fromMillis:ms=>new Date(ms)},session:{teacherId},data:{action:'review',studentId:'a',...payload},
    roster:[{id:'a',name:'測試甲',subjectIds:['s']}],groups:[],preview,review:service
  });
  return {rows,student,request,choice,review,pending};
}
test('legacy requests, forged student, missing reason and stale targets cannot remove anyone',async()=>{
  const f=fixture();
  for(const action of ['remove','remove-self','review-student-removal'])await assert.rejects(f.student({action,bindingId:'own',confirmed:true}));
  await assert.rejects(f.student({studentId:'b'}));
  await assert.rejects(f.request('sibling'));
  await assert.rejects(f.request('own',{reason:'   '}));
  await assert.rejects(f.request('peer',{reason:'a'.repeat(501)}));
  await assert.rejects(f.request('peer',{version:'bad'}));
  assert.deepEqual(await f.pending(),[]);
  assert.equal(f.rows.get(B+'own').status,'active');
  assert.equal(f.rows.get(B+'peer').status,'active');
});
test('self requests require teacher confirmation and can be rejected without losing access',async()=>{
  const f=fixture();
  await Promise.all([f.request('own'),f.request('own')]);
  assert.equal((await f.pending()).length,1);
  assert.equal([...f.rows.keys()].filter(k=>k.startsWith(Q+'binding-review')).length,1);
  assert.equal(f.rows.get(B+'own').status,'active');
  assert.equal((await f.student()).accounts[0].pending,true);
  const input=await f.choice();
  await assert.rejects(f.review(input,'other'));
  await assert.rejects(f.review(input,'teacher',true));
  assert.equal((await f.review({action:'detail'},'other')).requests.length,0);
  assert.equal((await f.review({action:'detail'})).requests.length,1);
  for(const invalid of [{confirmed:false},{studentId:'b'},{requestId:'old'},{bindingId:'peer'}])await assert.rejects(f.review({...input,...invalid}));
  await f.review({...input,decision:'reject'});
  assert.equal(f.rows.get(B+'own').status,'active');
  assert.equal((await f.student()).accounts[0].rejected,true);
  await f.request('own');
  await assert.rejects(f.review(input));
  await f.review(await f.choice());
  await assert.rejects(f.student());
  assert.equal(f.rows.get(B+'own').status,'revoked');
  assert.equal(f.rows.get(B+'peer').status,'active');
});
test('approving only the indicated account revokes access for that child and preserves sibling and history',async()=>{
  const f=fixture();
  await f.request();
  const [r]=await f.pending();
  assert.equal(r.target.name,'e***@example.com');
  assert.equal(r.applicant.name,'測試媽媽');
  assert.equal(r.reason,'已換帳號');
  assert.doesNotMatch(JSON.stringify(await f.student()),/已換帳號|example@example/);
  assert.equal(f.rows.get(B+'peer').status,'active');
  const choice=await f.choice();
  assert.equal((await f.review(choice)).status,'approved');
  await assert.rejects(f.review(choice));
  assert.equal(f.rows.get(B+'peer').status,'revoked');
  assert.equal(f.rows.get(B+'own').status,'active');
  assert.equal(f.rows.get(B+'sibling').status,'active');
  assert.deepEqual(f.rows.get(S+'peer').revokedStudentIds,['a']);
  assert.equal(f.rows.get(S+'mine').revokedStudentIds,undefined);
  assert.equal(f.rows.get(Q+'a').status,'已取消');
  assert.equal(f.rows.get(Q+'b').status,'待發送');
  assert.equal(f.rows.get(Q+'me').status,'待發送');
  assert.ok(f.rows.get(Q+'binding-removed-'+r.requestId));
  assert.equal(f.rows.get('coursePortalStudentBindingHistory/'+r.requestId).reviewedByTeacherId,'teacher');
  assert.deepEqual(await f.pending(),[]);
});
test('revoked applicant or new target binding cannot authorize an old request',async()=>{
  for(const [key,patch] of [['own',{status:'revoked'}],['peer',{teacherInviteId:'new'}],['peer',{approvedAt:'later'}]]){
    const f=fixture();await f.request();const input=await f.choice();
    Object.assign(f.rows.get(B+key),patch);
    assert.equal((await f.review(input)).status,'stale');
    assert.equal(f.rows.get(B+'peer').status,'active');
  }
});
test('add requests notify only the chosen teacher LINE and approving creates an invite, not a new binding',async()=>{
  const f=fixture();
  await assert.rejects(f.student({action:'request-add',teacherId:'unrelated',person:'外婆',reason:'代接送'}));
  await assert.rejects(f.student({action:'request-add',person:'',reason:'代接送'}));
  await assert.rejects(f.student({action:'request-add',person:'外婆',reason:' '}));
  assert.equal((await f.student({action:'request-add',person:'外婆',reason:'代接送'})).lineQueued,true);
  const notices=[...f.rows].filter(([k])=>k.startsWith(Q+'binding-review')).map(([,r])=>r);
  assert.equal(notices.length,1);
  assert.equal(notices[0].targetLineUserId,'teacher-line');
  assert.equal(notices[0].targetRole,'teacher');
  assert.doesNotMatch(JSON.stringify(notices),/PRIMARY_MANAGER|管理者|外婆|代接送/);
  const input=await f.choice();
  const out=await f.review(input);
  assert.match(out.raw,/^[a-f0-9]{64}$/);
  assert.equal(f.rows.get('coursePortalStudentInvitations/'+out.key).studentId,'a');
  assert.equal((await f.student()).accounts.length,2);
  await assert.rejects(f.review(input));
});
test('without a teacher LINE binding the teacher still has the request and nobody else is notified',async()=>{
  const f=fixture();
  for(const id of ['t1','t2'])f.rows.get('coursePortalTeacherBindings/'+id).lineUserId='';
  assert.equal((await f.request()).lineQueued,false);
  assert.equal((await f.pending()).length,1);
  assert.equal([...f.rows.keys()].filter(k=>k.startsWith(Q+'binding-review')).length,0);
});
