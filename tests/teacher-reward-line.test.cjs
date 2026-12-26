'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {setup}=require('./teacher-applications-fixture.cjs');
const line=require('../functions/teacherRewardLine');

test('manager payroll reload shows the LINE result and retries only the selected award',async()=>{
  const {JSDOM}=require('jsdom');
  const dom=new JSDOM('<div class="teacher-adjustment-history"><table><tbody>'+
    '<tr><td></td><td></td><td></td></tr>'.repeat(4)+'</tbody></table></div>',{runScripts:'outside-only'});
  const w=dom.window, sent=[];
  try{
    const rows=['sent','failed',null,'sent'].map((status,i)=>({
      teacherId:'t1',id:'manual-'+i,date:'2026-12-15',type:i===3?'deduction':'reward',
      amount:120,note:'課本',rewardLineStatus:status
    }));
    w.APP_CONFIG={FIREBASE_CONFIG:{projectId:'test'}};
    w.YouziOperationsManagerAuth={ensureManagerAuth:async()=>({ok:true})};
    w.firebase={apps:[{}],initializeApp(){},app:()=>({functions:()=>({httpsCallable:name=>async payload=>{
      if(payload.scope==='teacher-payroll-month')return {data:{ok:true,teacherAdjustments:rows}};
      sent.push({name,payload});
      return {data:{ok:true,lineStatus:'sent'}};
    }})})};
    w.eval(readFileSync('course-scheduler-data.js','utf8'));
    const api=w.YouziCoursePreviewData,body=w.document.body;
    const result=await api.loadTeacherPayrollMonth({month:'2026-12'});
    api.mountRewardNotices(body,result.teacherAdjustments,'王老師');
    assert.equal(body.querySelectorAll('button').length,1);
    assert.equal(body.querySelectorAll('small').length,2);
    assert.match(body.textContent,/LINE 已送出/);
    const button=body.querySelector('button');
    assert.equal(button.textContent,'補發 LINE');
    w.confirm=()=>false;await button.onclick();assert.equal(sent.length,0);
    w.confirm=()=>true;await button.onclick();
    assert.equal(sent.length,1);
    assert.equal(sent[0].name,'coursePortalAdminSaveTeacherAdjustmentTaiwan');
    assert.deepEqual({...sent[0].payload},{action:'retryRewardLine',adjustmentId:'manual-1',teacherId:'t1'});
    assert.equal(body.querySelector('button'),null);
  }finally{w.close();}
});
const admin={rawRequest:'manager'};
const uid='U'+'a'.repeat(32);
const FieldValue={serverTimestamp:()=>1};

function fixture(){
  const data=new Map(),pushes=[];
  const collection=name=>({
    doc(id){
      const path=name+'/'+id;
      return {id,path,get:async()=>({exists:data.has(path),data:()=>data.get(path)})};
    },
    where(key,op,value){
      assert.equal(op,'==');
      return {get:async()=>({docs:Array.from(data).filter(([k,v])=>k.startsWith(name+'/')&&v[key]===value).map(([,v])=>({data:()=>v}))})};
    }
  });
  const db={collection,async runTransaction(fn){
    const writes=[];
    const result=await fn({get:ref=>{assert.equal(writes.length,0);return ref.get()},
      set:(ref,row)=>writes.push(()=>data.set(ref.path,row)),
      update:(ref,fields)=>writes.push(()=>{assert(data.has(ref.path));data.set(ref.path,{...data.get(ref.path),...fields})})});
    for(const write of writes) write();
    return result;
  }};
  const bind=(id,teacherId,lineUserId,patch={})=>data.set('coursePortalTeacherBindings/'+id,
    {teacherId,lineUserId,status:'active',lineBindStatus:'bound',...patch});
  bind('b1','t1',uid);
  const send=async(...args)=>{pushes.push(args);return 'sent'};
  const options={db,FieldValue,teacherId:'t1',send};
  const src=readFileSync('functions/coursePortal.js','utf8');
  const handlers=src.slice(src.indexOf('function normalizeAdminTeacherAdjustment('),src.indexOf('async function adminSaveStudent('));
  const deps={db,FieldValue,require:n=>{assert.equal(n,'./teacherRewardLine');return {...line,notify:opts=>line.notify({...opts,send})}},
    clean:v=>String(v||'').trim(),dateKey:v=>v,hash:v=>createHash('sha256').update(v).digest('hex'),
    HttpsError:Error,mirrorRowsIncludingInactive:async()=>[{id:'t1',name:'王老師'}],sourceId:r=>r.id,nowText:()=> '2026/12/26'};
  const save=Function(...Object.keys(deps),handlers+'\nreturn adminSaveTeacherAdjustment;')(...Object.values(deps));
  const manual={requestId:'manual-example-111',teacherId:'t1',date:'2026-10-04',type:'reward',amount:700,note:'小明｜購買電吉他'};
  const ref=collection('coursePortalTeacherAdjustments').doc('manual-test');
  data.set(ref.path,{...manual,id:ref.id,source:'admin-manual',month:'2026-10',active:true,rewardLineStatus:'pending'});
  return {data,bind,save,pushes,manual,options:{...options,ref}};
}

test('manual award uses saved teacher, student and payroll month; duplicates and deductions never push',async()=>{
  const {save,manual,pushes}=fixture();
  const r=await save({...manual,lineUserId:'spoof'});
  assert.equal(r.lineStatus,'sent');assert.equal(r.adjustment.rewardLineStatus,'sent');
  assert.equal((await save(manual)).duplicate,true);
  assert.equal((await save({action:'retryRewardLine',teacherId:'t1',adjustmentId:r.adjustment.id})).lineStatus,'sent');
  await save({...manual,type:'deduction',requestId:'manual-example-222'});
  assert.equal(pushes.length,1);
  const [to,text]=pushes[0];assert.equal(to,uid);
  assert.match(text,/王老師您好/);assert.match(text,/學生　小明\n📝 事由　購買電吉他/);
  assert.match(text,/＋700 元/);assert.match(text,/10 月份/);
  assert.doesNotMatch(line.message({...manual,note:'額外獎勵'}),/👤/);
});
test('application sends after approval only, from the authoritative student and approved amount',async()=>{
  const {data,options,pushes}=fixture();
  const {api,requests,payroll}=setup(async({ref,teacherId})=>{
    const r=payroll.get(ref.id);
    const a=requests.get(r.requestId);
    assert.equal(a.status,'approved');
    data.set('coursePortalTeacherBonusRequests/'+r.requestId,a);
    const target=options.db.collection('coursePortalTeacherAdjustments').doc(ref.id);
    data.set(target.path,r);
    return line.notify({...options,teacherId,ref:target});
  });
  const form={action:'submit',type:'reward',studentId:'s1',description:'樂譜',photoData:'data:image/jpeg;base64,/9j/2Q==',amount:20};
  for(const [requestId,action,type] of [['example-reject-1','reject','reward'],['example-deduct-1','approve','deduction'],['example-accept-1','approve','reward']]){
    const {id}=await api.teacher({...form,type,requestId,...(type==='deduction'?{studentId:'',photoData:''}:{})});
    assert.equal(pushes.length,0);
    const result=await api.review({action,id,amount:50,teacherId:'spoof'},admin);
    await assert.rejects(api.review({action,id,amount:50},admin),/已處理/);
    if(requestId==='example-accept-1')assert.equal(result.lineStatus,'sent');
  }
  assert.equal(pushes.length,1);
  assert.match(pushes[0][1],/王老師您好！[\s\S]*學生　學生甲[\s\S]*事由　樂譜[\s\S]*＋50 元/);
});
test('no push on missing, disabled or ambiguous LINE, inactive, historic, or mismatched rewards',async()=>{
  for (const kind of ['unbound','disabled','shared','multiple','inactive','historic','wrong','unapproved']) {
    const {options,data,bind,pushes}=fixture(),row=data.get(options.ref.path);
    if(kind==='unbound')data.delete('coursePortalTeacherBindings/b1');
    if(kind==='disabled')bind('b1','t1',uid,{lineNotifyEnabled:false});
    if(kind==='shared')bind('b2','t2',uid);
    if(kind==='multiple')bind('b2','t1','U'+'c'.repeat(32));
    if(kind==='inactive')row.active=false;
    if(kind==='historic')delete row.rewardLineStatus;
    if(kind==='wrong')options.teacherId='t2';
    if(kind==='unapproved'){
      options.ref=options.db.collection('coursePortalTeacherAdjustments').doc('bonus-app');
      data.set(options.ref.path,{...row,source:'teacher-bonus-request',requestId:'app',id:'bonus-app',type:'teacher_bonus'});
    }
    assert(['conflict','unbound','ineligible'].includes(await line.notify(options)));
    assert.equal(pushes.length,0);
  }
});
test('retry reuses the LINE key, protects against re-entry, expiry and changed bindings',async()=>{
  const {options,data,bind,pushes}=fixture();
  const result=await line.notify({...options,send:async(...args)=>{
    pushes.push(args);
    assert.equal(await line.notify(options),'sending');
    throw Error('timeout');
  }});
  assert.equal(result,'uncertain');assert.equal(pushes.length,1);
  bind('b1','t1','U'+'b'.repeat(32));
  assert.equal(await line.notify(options),'conflict');
  bind('b1','t1',uid);
  assert.equal(await line.notify(options),'sent');assert.equal(pushes.length,2);
  assert.equal(pushes[0][2],pushes[1][2]);
  assert.equal(data.get(options.ref.path).amount,700);
  const other=fixture();
  assert.equal(await line.notify({...other.options,send:async()=>'failed'}),'failed');
  other.data.get('teacherRewardLineDeliveries/manual-test').firstAttempt=Date.now()-24*3600000;
  assert.equal(await line.notify(other.options),'review');
  assert.equal(other.pushes.length,0);
});
