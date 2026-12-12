const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {activePlanUse,deleteFeePlan}=require('../functions/feePlanDeletion');
const {mergeFeePlanRows}=require('../functions/courseSubjectCatalog');
const {inferFeeKind,feePlanName}=require('../functions/feePlanNaming');
test('automatic names agree in both editors and server for groups, percentages and fixed pay',()=>{
 const samples=[['external','ratio',70,3200,'外聘(7/3)3200'],['external-group','ratio',60,3800,'外聘團(6/4)3800'],['external','ratio',65,3000,'外聘(6.5/3.5)3000'],['external','fixed',300,3200,'外聘(每堂300)3200'],['external','none',0,3200,'外聘(老師0元)3200'],['free','none',0,0,'免費課程']];
 for(const file of ['course-scheduler.js','operations-course-inline-runtime.js']){
  const source=fs.readFileSync(file,'utf8'),ctx={};vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('  function inferFeeKind('),source.indexOf('  function updateFeePlanName(')),ctx);
  for(const oldName of ['外聘(7/3)(團)3600','外聘(6/4)團1800','外聘團(7/3)3800']){assert.equal(ctx.inferFeeKind(oldName),'external-group');assert.equal(inferFeeKind(oldName),'external-group');}
  for(const [kind,mode,value,amount,expected] of samples){assert.equal(ctx.automaticFeePlanName(kind,mode,value,amount,''),expected);assert.equal(feePlanName({feeKind:kind,splitType:mode,splitValue:mode==='ratio'?value/100:value,amount}),expected);}
 }
 assert.equal(inferFeeKind('外聘團(7/3)3800'),'external-group');assert.equal(inferFeeKind('專職2000'),'legacy');
});
for(const file of ['course-scheduler.js','operations-course-inline-runtime.js']){
 test(file+': slider shares, fixed pay and zero-pay validate and explain the entered value',()=>{
  const source=fs.readFileSync(file,'utf8'),nodes={entitySplitValue:{style:{},value:'70',setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},setCustomValidity(v){this.error=v;}},entitySplitType:{value:'ratio'},entitySplitHint:{},entitySplitLabel:{}};
  const ctx={updateFeePlanName(){},$:id=>nodes[id],money:n=>'$'+n,Number,String,Math};vm.createContext(ctx);
  vm.runInContext(source.slice(source.indexOf('  function feeShareText('),source.indexOf('  function bindFeeSplitField(')),ctx);
  ctx.updateFeeSplitField();assert.equal(nodes.entitySplitValue.step,'1');assert.equal(nodes.entitySplitValue.error,'');
  assert.match(nodes.entitySplitHint.textContent,/老師拿七成（70%），教室分三成（30%）/);
  nodes.entitySplitValue.value='65';ctx.updateFeeSplitField();assert.match(nodes.entitySplitHint.textContent,/6.5成.*65%.*3.5成.*35%/);
  for(const value of ['0','100']){nodes.entitySplitValue.value=value;ctx.updateFeeSplitField();assert.equal(nodes.entitySplitValue.error,'');}
  for(const value of ['','-1','101']){nodes.entitySplitValue.value=value;ctx.updateFeeSplitField();assert.notEqual(nodes.entitySplitValue.error,'');}
  nodes.entitySplitType.value='fixed';nodes.entitySplitValue.value='300';ctx.updateFeeSplitField();assert.equal(nodes.entitySplitValue.max,undefined);assert.match(nodes.entitySplitHint.textContent,/每堂固定領 \$300/);
  nodes.entitySplitType.value='none';ctx.updateFeeSplitField();assert.equal(nodes.entitySplitValue.disabled,true);assert.equal(nodes.entitySplitValue.error,'');
 });
}
test('usage check protects active, future and unknown-balance periods but retains completed history',()=>{
 const base={planId:'p',studentId:'s',lessonCount:4,usedCount:1};
 assert.equal(activePlanUse(base,'p'),true);assert.equal(activePlanUse({...base,startDate:'2099-01-01'},'p'),true);
 assert.equal(activePlanUse({...base,lessonCount:undefined},'p'),true);
 for(const patch of [{usedCount:4},{active:false},{status:'completed'},{status:'cancelled'},{deleted:true},{planId:'other'}])assert.equal(activePlanUse({...base,...patch},'p'),false);
});
function deletionHarness(mirror=[],portal=[]){
 const writes=[];const doc=(id,data)=>({id,exists:!!data,data:()=>data});
 const db={collection:name=>({doc:id=>({name,id}),where:(field,op,value)=>({name,field,op,value})}),runTransaction:fn=>fn({
  get:async ref=>{
   if(ref.name==='version')return doc('v',{version:3});
   if(ref.name==='plans')return doc(ref.id,{id:'p'});
   const rows=ref.name==='mirror'?mirror:portal;
   if(ref.id)return doc(ref.id,rows.find(row=>row.id===ref.id));
   const get=(row,path)=>path.split('.').reduce((value,key)=>value?.[key],row);
   return {docs:rows.filter(row=>(ref.op==='in'?ref.value.includes(get(row,ref.field)):get(row,ref.field)===ref.value)).map(row=>doc(row.id,row))};
  },getAll:async(...refs)=>refs.map(ref=>doc(ref.id,portal.find(row=>row.id===ref.id))),set:(...args)=>writes.push(args)
 })};
 return {writes,options:{db,id:'p',existing:{id:'p',name:'Plan'},planCollection:'plans',periodCollection:'portal',mirrorCollection:'mirror',versionRef:{name:'version'},assertWritable(){},stamp:()=>123,ErrorType:class extends Error{constructor(code,message){super(message);this.code=code;}}}};
}
test('deletion rejects current users without writes and names the affected period',async()=>{
 const h=deletionHarness([],[{id:'term',planId:'p',studentId:'s',periodNo:2,lessonCount:4,usedCount:1}]);
 await assert.rejects(deleteFeePlan(h.options),/最新期別仍在使用.*學生 s／第 2 期/);assert.equal(h.writes.length,0);
});
test('deleted-period overlay overrides mirror usage; removal writes a tombstone only',async()=>{
 const h=deletionHarness([{id:'term',sourceActive:true,source:{id:'term',planId:'p',lessonCount:4,usedCount:0}}],[{id:'term',active:false}]);
 const result=await deleteFeePlan(h.options);assert.equal(result.feePlan.deleted,true);
 assert.equal(h.writes.length,2);assert.equal(h.writes[0][0].name,'plans');assert.equal(h.writes[0][1].deleted,true);assert.equal(h.writes[1][0].name,'version');
});
test('tombstones hide both mirrored and native plans even in inactive catalogs',()=>{
 const docs=[{id:'p',data:()=>({id:'p',deleted:true,active:false})}];
 for(const includeInactive of [false,true])assert.deepEqual(mergeFeePlanRows([{id:'p',name:'Mirror'}],docs,{includeInactive}),[]);
});

test('old plan can be removed when latest same-subject period switched plans, without changing history',async()=>{
 const h=deletionHarness([], [{id:'old',studentId:'s',subjectId:'guitar',planId:'p',startDate:'2025-01-01',periodNo:1,lessonCount:4}, {id:'new',studentId:'s',subjectId:'guitar',planId:'external',startDate:'2026-01-01',periodNo:2,lessonCount:4}]);
 await deleteFeePlan(h.options);assert.equal(h.writes.length,2);assert.equal(h.writes[0][0].name,'plans');
});
test('another subject or cancelled newer period cannot release the current plan',async()=>{
 for(const newer of [{subjectId:'piano'},{subjectId:'guitar',status:'cancelled'},{subjectId:'guitar',active:false}]){
  const h=deletionHarness([], [{id:'old',studentId:'s',subjectId:'guitar',planId:'p',startDate:'2025-01-01',lessonCount:4}, {id:'new',studentId:'s',planId:'external',startDate:'2026-01-01',...newer}]);
  await assert.rejects(deleteFeePlan(h.options),/不能刪除/);assert.equal(h.writes.length,0);
 }
});
test('portal cancellation overlay prevents a mirrored newer plan from masking current usage',async()=>{
 const h=deletionHarness([{id:'new',source:{id:'new',studentId:'s',subjectId:'guitar',planId:'external',startDate:'2026-01-01'}}],[{id:'old',studentId:'s',subjectId:'guitar',planId:'p',startDate:'2025-01-01',lessonCount:4},{id:'new',active:false}]);
 await assert.rejects(deleteFeePlan(h.options),/不能刪除/);
});

test('fee plan save returns the committed subject and plan without a post-commit scope error',async()=>{
 const source=fs.readFileSync('functions/coursePortal.js','utf8'),writes=[];
 const plan={id:'violin-plan',subjectId:'violin',name:'外聘團(7/3)3200',amount:3200,splitValue:0.7};
 const ctx={clean:x=>String(x||''),sourceId:x=>x.id,
  mirrorRowsIncludingInactive:async kind=>kind==='subjects'?[{id:'violin',name:'小提琴'}]:[plan],
  normalizeAdminFeePlan:()=>plan,feePlanConfigured:()=>true,normalizedSubjectName:x=>x,
  FEE_PLAN_COLLECTION:'plans',SUBJECT_CATALOG_COLLECTION:'subjects',scheduleVersionRef:()=>({id:'version'}),
  FieldValue:{serverTimestamp:()=>123,increment:n=>n},nowText:()=> 'now',adminMutationResultRow:x=>x,
  db:{collection:collection=>({doc:id=>({id,collection,get:async()=>({exists:false})})}),
   runTransaction:async fn=>fn({get:async()=>({data:()=>({})}),set:(ref,row)=>writes.push({ref,row})})}};
 vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('async function adminSaveFeePlan(data)'),source.indexOf('function replaceAssignmentSubject')),ctx);
 const result=await ctx.adminSaveFeePlan({id:'violin-plan'});
 assert.equal(result.ok,true);assert.equal(result.feePlan.amount,3200);assert.equal(result.subject.name,'小提琴');assert.equal(writes.length,3);
});
