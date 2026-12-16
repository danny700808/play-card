'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {rosterBindings,commitStudent,checkInvite} = require('../functions/studentRosterBindings');
const {createHash} = require('node:crypto');
const hash = v=>createHash('sha256').update(v).digest('hex');
function fixture() {
  const data = new Map();
  const FieldValue = {arrayUnion:v=>[v],serverTimestamp:()=>new Date()};
  const Timestamp = {fromMillis:n=>({toMillis:()=>n})};
  const db = {
    collection(type) {
      const doc = (id=String(data.size)) => {
        const path = type+'/'+id;
        return {id,path,get:async()=>({id,ref:doc(id),data:()=>data.get(path)})};
      };
      return {doc,where:(field,op,value)=>({get:async()=>({docs:await Promise.all([...data.entries()]
        .filter(([key,row])=>key.startsWith(type+'/') && (op==='in'?value.includes(row[field]):row[field]===value))
        .map(([key])=>doc(key.split('/')[1]).get()))})})};
    },
    runTransaction:async fn=>{
      const writes=[];
      const tx={get:target=>{assert.equal(writes.length,0,'no reads after writes');return target.get();},
        create:(ref,row)=>{assert.ok(!data.has(ref.path));writes.push([ref,row]);},
        update:(ref,row)=>writes.push([ref,{...data.get(ref.path),...row}]),
        set:(ref,row)=>writes.push([ref,{...data.get(ref.path),...row}])};
      const result=await fn(tx);
      for(const [ref,value] of writes)data.set(ref.path,value);
      return result;
    }
  };
  const call=(action,opts={},extra={})=>rosterBindings({db,FieldValue,Timestamp,session:{teacherId:'teacher'},groups:[],preview:false,
    data:{studentId:'s',action,confirmed:true,...opts},roster:[{id:'s',name:'test',subjectIds:['a']}],...extra});
  const commit=(id,inviteId,studentId='s',extra={})=>db.runTransaction(tx=>commitStudent({db,tx,FieldValue,groups:[],
    ref:db.collection('coursePortalStudentBindings').doc(id),inviteId,payload:{status:'active',approvalStatus:'approved',studentId,lineUserId:id,...extra}}));
  return {db,data,call,commit,Timestamp};
}
test('scope, read only preview and explicit confirmation',async()=>{
  const {call,data}=fixture();
  await assert.rejects(call('detail',{studentId:'other'}),/只能/);
  await assert.rejects(call('invite',{}, {preview:true}),/無法/);
  await assert.rejects(call('invite',{confirmed:false}),/確認/);
  await assert.rejects(call('invite',{}, {groups:[{id:'s',memberIds:['a','b']}]}),/無法/);
  assert.equal((await call('detail',{},{preview:true})).readOnly,true);
  assert.equal(data.size,0);
});
test('invite without personal details, rotation, cancellation, expiry, single redemption and correct student',async()=>{
  const {db,data,call,commit,Timestamp}=fixture();
  const first=await call('invite');
  assert.equal(first.key,hash(first.raw));
  assert.ok(!JSON.stringify([...data]).includes(first.raw));
  await assert.rejects(checkInvite(db,first.key),/已過期/);
  const next=await call('replace',{key:first.key});
  await assert.rejects(checkInvite(db,first.raw),/已過期/);
  await assert.rejects(commit('a',next.key,'other'),/不符/);
  assert.equal((await checkInvite(db,next.raw)).studentId,'s');
  await commit('a',next.key);
  await assert.rejects(commit('b',next.key),/已過期/);
  const third=await call('invite');
  await call('cancel',{key:third.key});
  await assert.rejects(commit('c',third.key),/已過期/);
  const fourth=await call('invite');
  data.get('coursePortalStudentInvitations/'+fourth.key).expiresAt=Timestamp.fromMillis(Date.now()-1);
  await assert.rejects(commit('d',fourth.key),/已過期/);
});
test('cap and deduplication, active accounts only, no leakage across students',async()=>{
  const {call,commit,data}=fixture();
  await commit('a');await commit('b');await commit('other',null,'other');
  data.set('coursePortalStudentBindings/old',{studentId:'s',status:'revoked'});
  data.set('coursePortalStudentBindings/dup',{studentId:'s',status:'active',lineUserId:'a'});
  assert.deepEqual((await call('list')).counts,[{id:'s',count:2}]);
  const invite=await call('invite');
  await commit('email',null,'s',{lineUserId:'',authAccountId:'mail-only'});
  await assert.rejects(commit('c',invite.key),/3 人/);
  await assert.rejects(commit('d'),/3 人/);
  await assert.rejects(call('invite'),/3 人/);
  assert.equal((await call('detail')).accounts.length,3);
});
test('revoke only this student, preserve history, require a new invitation to re-link',async()=>{
  const {data,call,commit,Timestamp}=fixture();
  await commit('a');await commit('b');
  data.set('coursePortalSessions/test',{lineUserId:'a',role:'student',status:'active',expiresAt:Timestamp.fromMillis(Date.now()+60000)});
  const key=hash('a');
  await assert.rejects(call('remove',{key,confirmed:false}),/確認/);
  await assert.rejects(call('remove',{key:'other'}),/異動/);
  await call('remove',{key});
  assert.deepEqual(data.get('coursePortalSessions/test').revokedStudentIds,['s']);
  assert.equal((await call('detail')).count,1);
  await assert.rejects(commit('a'),/停用/);
  const invite=await call('invite');
  await commit('a',invite.key);
  assert.equal((await call('detail')).count,2);
  assert.ok([...data.keys()].some(k=>k.startsWith('coursePortalStudentBindingHistory/')));
});
