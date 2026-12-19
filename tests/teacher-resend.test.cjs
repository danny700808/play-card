'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {database}=require('./helpers/security-fixtures.cjs');
const {createLegacyTeacherForms}=require('../functions/legacyTeacherForms');
const {JSDOM}=require('jsdom');
const baseUrl='https://example.test/';
const path='externalTeacherContracts/t1';
const data={id:'t1',token:'secret',action:'resend-email'};
function fixture(patch={}){
 const row={id:'t1',bindingCode:'secret',name:'測試老師',mobile:'0912345678',email:'test@example.invalid',emailVerificationToken:'mail-proof',bindingMethod:'email',emailBindStatus:'pending',status:'waiting_bindings',teachingAbilities:[{subjectId:'g',item:'木吉他',level:'專業'}],...patch};
 const f=database({[path]:row,'externalTeacherProfiles/t1':row,'opsEducationMirrorSubjects/g':{sourceActive:true,source:{id:'g',name:'木吉他',active:true}}});
 const api=createLegacyTeacherForms({...f,baseUrl,queueEmail:async(m,tx)=>tx.set(f.db.collection('notificationQueue').doc(m.queueId),m),queueManager:async()=>{}});
 return {...f,api,mail:()=>[...f.rows.values()].filter(r=>r.channel==='email')};
}
test('concurrent requests use stored address, original proof, one pending application',async()=>{
 const f=fixture();
 const results=await Promise.all([f.api.update({...data,email:'other@example.invalid'}),f.api.update(data)]);
 assert.deepEqual(results.map(r=>r.queued),[true,false]);
 assert.equal(f.mail().length,1);assert.equal(f.mail()[0].targetEmail,'test@example.invalid');
 assert.equal(f.rows.size,4);
 assert.equal((await f.api.read(data)).record.emailVerificationToken,undefined);
 await assert.rejects(f.api.update({...data,action:'verify-email',emailToken:'wrong'}));
 assert.equal(f.rows.get(path).emailBindStatus,'pending');
});
test('reject invalid links, locked submissions and line-only records; enforce cooldown and daily cap',async()=>{
 const f=fixture();
 await assert.rejects(f.api.update({...data,token:'bad'}));
 for(const patch of [{status:'submitted_pending_admin'},{bindingMethod:'line'},{emailVerificationToken:''}])await assert.rejects(fixture(patch).api.update(data));
 for(const patch of [{createdAt:new Date().toISOString()},{verificationResends:Array(5).fill(Date.now()-100000)}]){
  const b=fixture(patch);assert.equal((await b.api.update(data)).queued,false);assert.equal(b.mail().length,0);
 }
 const old=fixture({verificationResends:[Date.now()-90000000]});assert.equal((await old.api.update(data)).queued,true);
});
test('failed queue write leaves the application retryable',async()=>{
 const f=fixture();const a=createLegacyTeacherForms({...f,baseUrl,queueEmail:async()=>{throw Error('offline')}});
 await assert.rejects(a.update(data));assert.equal((await f.api.update(data)).queued,true);
});
const page=require('fs').readFileSync('external-teacher-onboarding.html','utf8').replace(/<script\b[^>]*\bsrc=[^>]*>[\s\S]*?<\/script>/gi,'');
async function until(fn){for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,15));}throw Error('timeout '+fn);}
test('original link → resend → delivered link → step 3 → resume without duplicate',async t=>{
 const f=fixture();
 const open=url=>{
  const dom=new JSDOM(page,{url,runScripts:'dangerously',beforeParse(w){
   w.firebase={apps:[{}]};w.APP_CONFIG={FIREBASE_CONFIG:{projectId:'mock'}};
   w.HTMLCanvasElement.prototype.getContext=()=>({setTransform(){},clearRect(){}});w.scrollTo=()=>{};
   w.fetch=async(url,opt)=>{
    const payload=JSON.parse(opt.body);
    const result=await (url.endsWith('TemplateHttp')?f.api.template():url.endsWith('ReadHttp')?f.api.read(payload):f.api.update(payload));
    return {ok:true,json:async()=>result};
   };
  }});
  t.after(()=>dom.window.close());return dom.window.document;
 };
 const original=baseUrl+'external-teacher-onboarding.html?id=t1&code=secret';
 const d=open(original);
 await until(()=>d.querySelector('#step2.active #resendTeacherEmail'));
 const b=d.querySelector('#resendTeacherEmail');b.click();b.click();
 await until(()=>d.querySelector('#resendTeacherStatus').textContent.includes('已安排'));
 assert.equal(b.disabled,true);assert.equal(f.mail().length,1);
 const link=f.mail()[0].body.split('\n').at(-1);
 const next=open(link);await until(()=>next.querySelector('#step3.active'));
 assert.equal(f.rows.get(path).emailBindStatus,'bound');
 assert.equal((await f.api.update(data)).alreadyVerified,true);
 const resumed=open(original);await until(()=>resumed.querySelector('#step3.active'));
 assert.equal(f.mail().length,1);
 assert.equal(resumed.querySelector('#name').value,'測試老師');
});
