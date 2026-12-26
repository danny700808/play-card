'use strict';
const assert=require('node:assert/strict');
const {createTeacherApplications}=require('../functions/teacherApplications');
function setup(notifyReward=async()=> 'sent'){
  const requests=new Map(),payroll=new Map();
  const db={collection(name){
    const docs=({coursePortalTeacherBonusRequests:requests,coursePortalTeacherAdjustments:payroll})[name];
    assert.ok(docs);
    return {doc:id=>({id,docs,get:async()=>({id,exists:docs.has(id),data:()=>docs.get(id)})}),
      where:(k,op,v)=>({select:(...keys)=>({get:async()=>({docs:Array.from(docs).filter(([,d])=>d[k]===v)
        .map(([id,d])=>({id,data:()=>Object.fromEntries(keys.filter(key=>key in d).map(key=>[key,d[key]]))}))})})})};
  },runTransaction:async cb=>{
    const writes=[];
    const result=await cb({get:r=>r.get(),set:(r,d,o)=>writes.push(()=>r.docs.set(r.id,{...(o?.merge?r.docs.get(r.id):{}),...d}))});
    writes.forEach(f=>f());
    return result;
  }};
  const api=createTeacherApplications({db,notifyReward,FieldValue:{serverTimestamp:()=>({toMillis:()=>123})},
    requireSession:async d=>({role:d.role||'teacher',teacherId:d.sessionToken||'t1'}),
    requireManager:async r=>{if(r!=='manager')throw Error();return {uid:'admin'};},
    studentFor:async(t,s)=>t==='t1'&&s==='s1'?{name:'學生甲'}:null,teacherNames:async()=>({t1:{name:'王老師'}}),
    today:()=> '2026-12-17',nowText:()=> '2026/12/17 22:22'});
  return {api,requests,payroll};
}
module.exports={setup};
