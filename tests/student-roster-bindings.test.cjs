'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {rosterBindings,commitStudent,checkInvite} = require('../functions/studentRosterBindings');
const {createHash} = require('node:crypto');
const hash = v=>createHash('sha256').update(v).digest('hex');
function fixture() {
  const data = new Map();
  const FieldValue = {arrayUnion:v=>[v],arrayRemove:v=>[],serverTimestamp:()=>new Date()};
  const Timestamp = {fromMillis:n=>({toMillis:()=>n})};
  let serial=Promise.resolve();
  const db = {
    collection(type) {
      const doc = (id=String(data.size)) => {
        const path = type+'/'+id;
        return {id,path,get:async()=>({id,ref:doc(id),exists:data.has(path),data:()=>data.get(path)}),
          set:async row=>data.set(path,row),delete:async()=>data.delete(path)};
      };
      return {doc,where:(field,op,value)=>({get:async()=>({docs:await Promise.all([...data.entries()]
        .filter(([key,row])=>key.startsWith(type+'/') && (op==='in'?value.includes(row[field]):row[field]===value))
        .map(([key])=>doc(key.split('/')[1]).get()))})})};
    },
    runTransaction:fn=>{
      const task=serial.then(async()=>{
      const writes=[];
      const tx={get:target=>{assert.equal(writes.length,0,'no reads after writes');return target.get();},
        create:(ref,row)=>{assert.ok(!data.has(ref.path));writes.push([ref,row]);},
        update:(ref,row)=>writes.push([ref,{...data.get(ref.path),...row}]),
        set:(ref,row)=>writes.push([ref,{...data.get(ref.path),...row}])};
      const result=await fn(tx);
      for(const [ref,value] of writes)data.set(ref.path,value);
      return result;
      });
      serial=task.catch(()=>{});
      return task;
    }
  };
  const call=(action,opts={},extra={})=>rosterBindings({db,FieldValue,Timestamp,session:{teacherId:'teacher'},groups:[],preview:false,
    data:{studentId:'s',action,confirmed:true,...opts},roster:[{id:'s',name:'test',subjectIds:['a']}],...extra});
  const commit=(id,inviteId,studentId='s',extra={})=>db.runTransaction(tx=>commitStudent({db,tx,FieldValue,groups:[],
    ref:db.collection('coursePortalStudentBindings').doc(id),inviteId,payload:{status:'active',approvalStatus:'approved',studentId,lineUserId:id,...extra}}));
  return {db,data,call,commit,Timestamp,FieldValue};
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
test('only newly issued pilot invites last 48 hours, are single-use and require pass approval',async t=>{
  const {db,call,commit,data,Timestamp}=fixture();
  const teacherId=require('../functions/passReview').campaign.pilotTeacherId;
  const pilot={session:{teacherId},passGate:async()=>true};
  const start=Date.UTC(2026,11,23),hour=3600000;
  let now=start;
  t.mock.method(Date,'now',()=>now);
  const other=await call('invite',{inviteHours:48,teacherId});
  assert.equal(other.expires,start+24*hour);
  assert.equal(other.inviteHours,24);
  await assert.rejects(call('invite',{}, {...pilot,passGate:async()=>false}),/核對/);
  const legacy='a'.repeat(64),legacyKey=hash(legacy);
  data.set('coursePortalStudentInvitations/'+legacyKey,{studentId:'s',teacherId,status:'pending',expiresAt:Timestamp.fromMillis(start+24*hour)});
  const old=await call('detail',{},pilot);
  assert.equal(old.inviteHours,48);
  assert.deepEqual(old.invites,[{key:legacyKey,expires:start+24*hour}]);
  const issued=await call('invite',{inviteHours:24},pilot);
  assert.equal(issued.inviteHours,48);
  assert.equal(issued.expires,start+48*hour);
  const rotate=await call('invite',{},pilot);
  now+=hour;
  const updated=await call('replace',{key:rotate.key},pilot);
  assert.equal(updated.expires,now+48*hour);
  await assert.rejects(checkInvite(db,rotate.raw),/過期/);
  now=start+24*hour;
  await assert.rejects(checkInvite(db,legacy),/過期/);
  await assert.rejects(checkInvite(db,other.raw),/過期/);
  now=start+48*hour-1;
  assert.equal((await checkInvite(db,issued.raw)).studentId,'s');
  const attempts=await Promise.allSettled([commit('first',issued.key),commit('second',issued.key)]);
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
  await assert.rejects(checkInvite(db,issued.raw),/已使用/);
  now=updated.expires;
  await assert.rejects(checkInvite(db,updated.raw),/過期/);
  await assert.rejects(commit('third',updated.key),/過期/);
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
  assert.deepEqual((await call('list')).counts,[{id:'s',pending:false,count:2}]);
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
  const key=(await call('detail')).accounts[0].key;
  await assert.rejects(call('remove',{key,confirmed:false}),/確認/);
  await assert.rejects(call('remove',{key:'other'}),/異動/);
  await call('remove',{key});
  assert.deepEqual(data.get('coursePortalSessions/test').revokedStudentIds,['s']);
  assert.equal((await call('detail')).count,1);
  await assert.rejects(commit('a'),/停用/);
  const invite=await call('invite');
  await commit('a',invite.key);
  await assert.rejects(call('remove',{key}),/異動/);
  assert.equal((await call('detail')).count,2);
  assert.ok([...data.keys()].some(k=>k.startsWith('coursePortalStudentBindingHistory/')));
});

test('three access rows distinguish LINE, Email and dual binding and protect the other two on removal',async()=>{
  const {commit,call}=fixture();
  await commit('a',null,'s',{lineDisplayName:'測試人',relationship:'母親'});
  await commit('b',null,'s',{lineUserId:'',authAccountId:'b-id',email:'b@sample.tw',emailVerified:true});
  await commit('c',null,'s',{authAccountId:'c-id',email:'c@sample.tw',emailVerified:true,relationship:'父親'});
  const detail=await call('detail');
  assert.equal(detail.count,3);
  assert.deepEqual(detail.accounts.map(a=>a.method),['LINE','Email','LINE＋Email']);
  assert.equal(new Set(detail.accounts.map(a=>a.code)).size,3);
  assert.equal(detail.accounts[0].code,hash(JSON.stringify('a')).slice(0,6).toUpperCase());
  assert.doesNotMatch(JSON.stringify(detail.accounts),/@sample|測試人/);
  await call('remove',{key:detail.accounts[2].key});
  assert.deepEqual((await call('detail')).accounts.map(a=>a.method),['LINE','Email']);
});

const {createStudentInvitation}=require('../functions/studentInvitation');
const {prepareStudentDelivery}=require('../functions/portalNotificationPolicy');
const portal=require('node:fs').readFileSync('functions/coursePortal.js','utf8');
async function invited(name='王小明') {
  const env=fixture(),{db,call,data,Timestamp}=env;
  const mail=[],sessions=[],notices=[];
  const take=(a,b)=>portal.slice(portal.indexOf('async function '+a+'('),portal.indexOf('async function '+b+'('));
  const ctx={...env,hash,clean:v=>String(v??'').trim(),maskedEmail:()=>'*',normalizePhone:v=>v||'',
    randomEmailOtp:()=>'0456',randomToken:()=>require('node:crypto').randomBytes(32).toString('hex'),
    EMAIL_OTP_TTL_MS:300000,EMAIL_OTP_MAX_ATTEMPTS:5,asMillis:x=>x.toMillis(),safeEqual:(a,b)=>a===b,
    HttpsError:class extends Error{constructor(code,text){super(text);this.code=code;}}};
  const otp=require('node:vm').runInNewContext(take('deliverEmailChallenge','activeStudentIdsForAccount')+
    take('consumeEmailChallenge','verifyEmailOtp')+';({deliverEmailChallenge,consumeEmailChallenge})',ctx);
  const deps={...env,hash,normalizeName:v=>String(v||'').replace(/\s/g,''),normalizeEmail:v=>v.toLowerCase(),
    validEmail:v=>v.includes('@'),sourceActive:r=>r.active,
    mirrorProfilesByIds:async(type,ids)=>{assert.deepEqual(ids,['s']);return [{name,id:'s',active:true}]},
    readCourseGroups:async()=>[],checkInvitingTeacher:async t=>assert.equal(t,'teacher'),
    lineAccountId:(type,id)=>'line:'+id,regularAccountId:(type,id)=>'email:'+id,consumeRateLimit:async()=>{},
    sendChallenge:(email,studentProof)=>otp.deliverEmailChallenge({purpose:'student-invite',type:'student',identity:{},email,studentProof},
      {sendEmail:async msg=>mail.push(msg)}),
    consumeEmailChallenge:otp.consumeEmailChallenge,
    issueSession:async entry=>{sessions.push(entry);return {sessionToken:'fixture-session'}},
    queueDirectLineBindingNotice:async row=>notices.push(row)
  };
  const invite=await call('invite');
  const params=(mode,signup=invite,who='one')=>{
    const base={name,mode,relationship:'母親',email:who+'@example.org'};
    if (mode==='email')return {...base,invite:signup.raw,action:'send'};
    const setupToken='TEST-'+mode+who;
    data.set('coursePortalLineSetupTokens/'+hash(setupToken),{type:'student',inviteId:signup.key,inviteMode:mode,
      status:'pending',expiresAt:Timestamp.fromMillis(Date.now()+120000),lineUserId:who,lineDisplayName:'測試'});
    return {...base,setupToken,action:mode==='line'?'confirm':'send'};
  };
  const verify=(req,challenge)=>({...req,action:'verify',challengeToken:challenge.challengeToken,code:'0456'});
  return {...env,invite,params,verify,mail,sessions,notices,deps,run:createStudentInvitation(deps),
    bindings:()=>[...data].filter(([k])=>k.startsWith('coursePortalStudentBindings/')).map(([,v])=>v)};
}
test('LINE-only registration uses the selected student and no phone or email even if injected',async()=>{
  const h=await invited('林安'),p=h.params('line');
  const results=await Promise.allSettled([h.run({...p,studentId:'x',phone:'000',lineUserId:'other'}),h.run(p)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const [r]=h.bindings();
  assert.equal(r.studentId,'s');assert.equal(r.lineUserId,'one');assert.equal(r.email,'');
  assert.equal(r.emailVerified,false);assert.equal(r.phoneHash,undefined);
  assert.equal(h.mail.length,0);assert.equal(h.sessions.length,1);assert.equal(h.notices.length,1);
  assert.equal((await h.call('detail')).count,1);
});
test('verified Email, dual and LINE use three slots total with isolated OTP and no partial writes',async()=>{
  const h=await invited('歐陽小雨');
  for (const [index,mode] of ['email','both','line'].entries()) {
    const p=h.params(mode,index?await h.call('invite'):h.invite,'user'+index);
    if(mode==='line')await h.run(p);
    else{
      const challenge=await h.run(p);
      assert.match(h.mail.at(-1).body,/0456/);
      assert.equal(h.bindings().length,index);
      const verify=h.verify(p,challenge);
      await assert.rejects(h.deps.consumeEmailChallenge(verify,false),/失效/);
      await assert.rejects(h.run({...verify,code:'1234'}),/不正確/);
      assert.equal(h.bindings().length,index);
      await h.run(verify);
      await assert.rejects(h.run(verify),/失效|過期/);
    }
    assert.equal((await h.call('detail')).count,index+1);
  }
  const [e,b,l]=h.bindings();
  assert.equal(e.lineUserId,'');assert.equal(e.emailVerified,true);
  assert.equal(b.lineUserId,'user1');assert.equal(b.emailVerified,true);
  assert.equal(b.email,'user1@example.org');assert.equal(l.email,'');
  assert.match((await h.call('detail')).accounts[1].label,/LINE＋Email/);
  assert.equal(h.sessions.length,3);
  await assert.rejects(h.call('invite'),/3 人/);
});
test('a parent verifies each child separately with the same login, even across teachers',async()=>{
  for (const mode of ['line','email','both']) for (const teacherId of ['teacher','another']) {
    const h=await invited('測試甲');
    const accept=async request=>{
      if (mode==='line') return h.run(request);
      const challenge=await h.run(request);
      return h.run(h.verify(request,challenge));
    };
    await accept(h.params(mode));
    const second=await h.call('invite',{studentId:'s2'},{
      session:{teacherId},roster:[{id:'s2',name:'測試乙',subjectIds:['b']}]
    });
    h.deps.mirrorProfilesByIds=async(_type,ids)=>{
      assert.deepEqual(ids,['s2']);
      return [{id:'s2',name:'測試乙',active:true}];
    };
    h.deps.checkInvitingTeacher=async(t,s)=>assert.deepEqual([t,s],[teacherId,'s2']);
    h.run=createStudentInvitation(h.deps);
    const request=h.params(mode,second);
    await assert.rejects(accept(request),/姓名/);
    assert.deepEqual(h.bindings().map(b=>b.studentId),['s']);
    await accept({...request,name:'測試乙'});
    assert.deepEqual(h.bindings().map(b=>b.studentId),['s','s2']);
    assert.equal(h.sessions.length,2);
    assert.ok(h.sessions[0].authAccountId);
    assert.equal(h.sessions[0].authAccountId,h.sessions[1].authAccountId);
    assert.equal(h.sessions[0].lineUserId,h.sessions[1].lineUserId);
    assert.equal((await h.call('detail')).count,1);
  }
});
test('third wrong name locks only this invitation, with one count across LINE, Email and both',async()=>{
  const h=await invited();
  const record=()=>h.data.get('coursePortalStudentInvitations/'+h.invite.key);
  for(const [i,mode] of ['line','email','both'].entries()){
    await assert.rejects(h.run({...h.params(mode),name:'小明'}),i===2?/3 次.*鎖定/:/姓名與邀請不符/);
    assert.equal(record().failedNames,i+1);
    assert.equal(record().status,i===2?'locked':'pending');
  }
  assert.ok(record().lockedAt);
  for(const mode of ['line','email','both'])await assert.rejects(h.run(h.params(mode)),/已鎖定/);
  assert.equal(h.bindings().length,0);
  assert.equal(h.mail.length,0);assert.equal(h.sessions.length,0);
  assert.equal((await h.call('detail')).invites.length,0);
  const fresh=await h.call('invite');
  await h.run(h.params('line',fresh));
  assert.equal(h.bindings().length,1);
});
test('two typos still allow a correct name and a verification code typo is not a name error',async()=>{
  const h=await invited('許小安'),req=h.params('both');
  for(let i=0;i<2;i++)await assert.rejects(h.run({...req,name:'錯字'}),/姓名與邀請不符/);
  const signed=h.verify(req,await h.run(req));
  await assert.rejects(h.run({...signed,code:'1234'}),/不正確/);
  assert.equal(h.data.get('coursePortalStudentInvitations/'+h.invite.key).failedNames,2);
  await h.run(signed);
  assert.equal(h.bindings().length,1);
});
test('an older pending invitation with three or four failures cannot be claimed even with a correct name',async()=>{
  for(const failedNames of [3,4]){
    const h=await invited();
    h.data.get('coursePortalStudentInvitations/'+h.invite.key).failedNames=failedNames;
    await assert.rejects(checkInvite(h.db,h.invite.raw),/已鎖定/);
    for(const mode of ['line','email','both'])await assert.rejects(h.run(h.params(mode)),/已鎖定/);
    await assert.rejects(h.commit('line',h.invite.key),/過期/);
    assert.equal((await h.call('detail')).invites.length,0);
    assert.equal(h.mail.length+h.sessions.length+h.bindings().length,0);
  }
});
test('cannot skip LINE or email, reuse a code with another address, or claim a revoked invite',async()=>{
  const h=await invited(),p=h.params('both');
  await assert.rejects(h.run({...p,mode:'line',action:'confirm'}),/授權/);
  await assert.rejects(h.run({...p,setupToken:''}),/授權/);
  const signed=h.verify(p,await h.run(p));
  await assert.rejects(h.run({...signed,email:'different@example.org'}),/不符/);
  await h.call('cancel',{key:h.invite.key});
  await assert.rejects(h.run(signed),/失效/);assert.equal(h.sessions.length,0);
});
test('existing verified email cannot be registered a second time on a different LINE',async()=>{
  const h=await invited(),p=h.params('email');
  await h.run(h.verify(p,await h.run(p)));
  const both=h.params('both',await h.call('invite'));
  await assert.rejects(h.run(h.verify(both,await h.run(both))),/已綁定/);
  assert.equal((await h.call('detail')).count,1);
});
test('only a verified dual binding queues one email alongside LINE and disables fallback',async()=>{
  const h=await invited(),p=h.params('both');
  await h.run(h.verify(p,await h.run(p)));
  const row={source:'course-portal',studentId:'s',targetEmail:p.email,targetLineUserId:'one',channel:'line',emailFallbackEnabled:true};
  const emails=new Map();
  const db={collection:name=>name==='notificationQueue'?{doc:id=>({create:async body=>{
    if(emails.has(id))throw Object.assign(Error(),{code:6});emails.set(id,body);
  }})}:h.db.collection(name)};
  const send=v=>prepareStudentDelivery(db,v,'notice',new Date());
  assert.equal((await send(row)).emailFallbackEnabled,false);
  await send(row);assert.equal(emails.size,1);
  const copy=emails.get('notice-student-email');
  assert.equal(copy.channel,'email');assert.equal((await send(copy)).targetEmail,p.email);
  assert.equal((await send({...row,targetEmail:'another@example.org'})).emailFallbackEnabled,true);
  await h.call('remove',{key:(await h.call('detail')).accounts[0].key});
  assert.equal(await send(copy),null);
});
