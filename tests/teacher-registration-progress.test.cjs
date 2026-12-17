'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');
const {JSDOM}=require('jsdom');
const model=require('../teacher-registration-progress');
const policy=require('../management-pending-records');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const draft={registrationOnly:true,contractStatus:'not_requested',bindingMethod:'email',
  name:'陳小音',mobile:'0912-345-678',email:'t@example.test',status:'waiting_bindings',
  teachingItemsText:'琵琶（專精）',id:'before',createdAt:'2026-12-14T09:00:00Z',
  emailVerificationToken:'private',onboardingUrl:'https://example.test/private',idNumber:'private'};
const later={...draft,id:'after',createdAt:'2026-12-14T09:03:00Z',mobile:'+886912345678',email:'T@example.test'};
test('counts unique teachers, keeps the most advanced attempt and never merges names alone',()=>{
  const merged=policy.mergeExternalTeacherRows([draft,later],[draft,later]);
  const lists=model.summarize([...merged,{...later,id:'another',email:'x@example.test'},
    {...draft,id:'unsigned',registrationOnly:false},{...draft,id:'disabled',archived:true},
    {...draft,id:'old',status:'cancelled'},{...draft,id:'deleted',deleted:true}]);
  assert.equal(lists.verify.length,2);
  assert.equal(lists.verify[0].id,'after');
  assert.equal(lists.verify[0].attempts,2);
  assert.doesNotMatch(JSON.stringify(lists),/private|0912|example.test/);
  for(const [status,stage] of [['waiting_contract','form'],['submitted_pending_admin','review'],['active','approved']]){
    const result=model.summarize([{...draft,status,emailBindStatus:'bound'},later]);
    assert.equal(result[stage][0].id,'before');
    assert.equal(result.verify.length,0);
  }
  assert.equal(model.stageOf({...draft,status:'waiting_contract'}),'verify');
  assert.equal(model.stageOf({...draft,status:'needs_revision'}),'form');
  assert.equal(model.stageOf({...draft,lineBindStatus:'bound'}),'form');
});
test('copy reflects the next step and never sends codes or sensitive fields',()=>{
  const message=patch=>model.guidance(Object.values(model.summarize([{...draft,...patch}])).flat()[0])[1];
  assert.match(message({}),/陳小音老師.*最新一封.*驗證.*不用回信.*第 3 步.*送出老師資料，等待審核/s);
  assert.doesNotMatch(message({}),/private|https:|0912|example.test/);
  assert.match(message({bindingMethod:'line'}),/LINE.*官方帳號/);
  assert.match(message({emailBindStatus:'bound'}),/已完成驗證.*第 3 步/);
  assert.match(message({status:'needs_revision'}),/補件/);
  assert.match(message({status:'submitted_pending_admin'}),/正在審核/);
  assert.doesNotMatch(message({status:'active'}),/https:/);
  assert.match(message({status:'active',courseLoginReady:true}),/login.html\?next=teacher-home.html/);
});
test('authorized tree shows counts, preview, clipboard fallback and no stale data on failure',async()=>{
  const dom=new JSDOM('<section data-management-tree="root"></section>',{url:'https://example.test/settings.html#people',runScripts:'outside-only'});
  const w=dom.window, d=w.document;
  try {
    await new Promise(resolve=>w.addEventListener('load',resolve,{once:true}));
    w.InternalWorkspaceRoutes=require('../internal-workspace-routes');
    w.PersonnelApprovalScope=require('../personnel-approval-scope');
    let auth=false, reads=0, copied='';
    w.getUser=()=>({id:'manager'});
    w.hasSettingsZoneAccess=()=>true;
    w.ensureHrSession=async()=>{if(!auth)throw Error('expired');};
    w.api=async()=>({ok:true,rows:[]});
    w.YZProtectedData={call:async name=>{
      if(name==='personDataAdminContractInventory')throw Error('annual service unavailable');
      return name==='enrollmentAdmin'?{records:[],nextCursor:''}:{rows:[]};
    }};
    w.firebase={firestore:()=>({collection:name=>({get:async()=>{
      reads++;
      return {docs:name.startsWith('externalTeacher')?[draft,later].map(r=>({id:r.id,data:()=>r})):[]};
    }})})};
    for(const file of ['teacher-registration-progress.js','management-tree.js','management-pending-records.js','management-pending-counts.js'])w.eval(read(file));
    await w.PersonalPendingCounts.refresh();
    assert.equal(reads,0);
    assert.match(d.querySelector('.teacher-progress').textContent,/讀取失敗/);
    auth=true;
    await w.PersonalPendingCounts.refresh();
    assert.deepEqual([...d.querySelectorAll('.trp-choice b')].map(b=>b.textContent),['1 人','0 人','0 人','0 人']);
    d.querySelector('[data-stage=verify]').click();
    assert.equal(d.querySelectorAll('.trp-person').length,1);
    assert.match(d.querySelector('.trp-record').href,/contractId=after/);
    assert.doesNotMatch(d.querySelector('.teacher-progress').innerHTML,/private|0912|example.test/);
    w.navigator.clipboard={writeText:async msg=>{copied=msg;}};
    d.querySelector('.trp-copy').click();
    await Promise.resolve();
    assert.equal(copied,d.querySelector('textarea').value);
    assert.match(copied,/點信內的連結/);
    w.navigator.clipboard=undefined;
    d.querySelector('.trp-copy').click();
    assert(d.querySelector('.trp-preview').open);
    assert.equal(d.querySelector('textarea').selectionEnd,copied.length);
    d.querySelector('[data-stage=review]').click();
    assert.match(d.querySelector('.trp-list').textContent,/目前沒有/);
    d.querySelector('[data-stage=verify]').click();
    auth=false;
    await w.PersonalPendingCounts.refresh();
    assert(!d.querySelector('.trp-person'));
    w.location.hash='staff';w.dispatchEvent(new w.HashChangeEvent('hashchange'));
    assert(!d.querySelector('.teacher-progress'));
  } finally {dom.window.close();}
});
