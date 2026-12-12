'use strict';
const fs=require('node:fs');
const admin=require('firebase-admin');
const {HttpsError}=require('firebase-functions/v2/https');
const {mergeFeePlanRows,FEE_PLAN_COLLECTION}=require('../courseSubjectCatalog');
const {inferFeeKind,feePlanName}=require('../feePlanNaming');
const {deleteFeePlan}=require('../feePlanDeletion');
admin.initializeApp({projectId:'youzi-c1b74'});
const db=admin.firestore(),stamp=()=>admin.firestore.FieldValue.serverTimestamp(),versionRef=db.collection('coursePortalRuntime').doc('scheduleVersion');
function assertWritable(snapshot){const row=snapshot.data()||{};if(row.writesBlocked||row.integrityStatus==='error'||row.syncing===true)throw new HttpsError('aborted','系統暫時鎖定，未執行方案整理。');}
// Original group markers verified against the first cleanup audit; only repair the exact generated names.
const auditedGroupNames={"65855d7b0021b900b31cd608": "外聘(7/3)3600", "69ed74ae93341600b179a782": "外聘(6/4)3600", "66d2c158ad309e00b1d2abae": "外聘(6/4)1800", "66814afcb5dad900b1a571b7": "外聘(7/3)1800"};
const fingerprint=row=>JSON.stringify([row?.name,Number(row?.amount||0),Number(row?.lessonCount||0),row?.splitType||'',Number(row?.splitValue||0),row?.active!==false,row?.listed!==false,row?.deleted===true]);
async function main(){
 const [mirror,portal,subjects]=await Promise.all([db.collection('opsEducationMirrorFeePlans').where('sourceActive','==',true).get(),db.collection(FEE_PLAN_COLLECTION).get(),db.collection('opsEducationMirrorSubjects').where('sourceActive','==',true).get()]);
 const bases=mirror.docs.map(doc=>({...doc.data().source,id:doc.data().source?.id||doc.id}));
 const plans=mergeFeePlanRows(bases,portal.docs,{includeInactive:true}),subjectNames=new Map(subjects.docs.map(doc=>[doc.data().source?.id,doc.data().source?.name]));
 const report={before:plans,renamed:[],deleted:[],blocked:[],retained:[]};
 fs.writeFileSync('fee-plan-audit.json',JSON.stringify(report,null,2));
 for(const plan of plans){
  const detail={id:plan.id,subject:subjectNames.get(plan.subjectId)||plan.subjectId,name:plan.name};
  if(/專職/.test(plan.name)){
   try{await deleteFeePlan({db,id:plan.id,existing:plan,expectedName:plan.name,planCollection:FEE_PLAN_COLLECTION,periodCollection:'coursePortalTuitionPeriods',mirrorCollection:'opsEducationMirrorTuitionPeriods',versionRef,assertWritable,stamp,ErrorType:HttpsError});report.deleted.push(detail);}
   catch(error){report.blocked.push({...detail,reason:error.message});}
  }else{
   const feeKind=auditedGroupNames[plan.id]===plan.name?'external-group':inferFeeKind(plan.name);
   if(!['external','external-group'].includes(feeKind)){report.retained.push(detail);continue;}
   if(!Number.isFinite(Number(plan.amount))||!['ratio','fixed','none'].includes(plan.splitType)||!Number.isFinite(Number(plan.splitValue))||Number(plan.splitValue)<0||(plan.splitType==='ratio'&&Number(plan.splitValue)>100)){report.blocked.push({...detail,reason:'既有收費或拆帳格式需要人工確認，未改名。'});continue;}
   const name=feePlanName({...plan,feeKind});
   if(name===plan.name){report.retained.push(detail);continue;}
   try{await db.runTransaction(async tx=>{
    const version=await tx.get(versionRef),ref=db.collection(FEE_PLAN_COLLECTION).doc(plan.id),saved=await tx.get(ref);
    const baseDoc=mirror.docs.find(doc=>(doc.data().source?.id||doc.id)===plan.id);
    const liveBase=baseDoc?await tx.get(baseDoc.ref):null;
    assertWritable(version);
    const live=mergeFeePlanRows(liveBase?[{...liveBase.data().source,id:plan.id}]:[],saved.exists?[saved]:[],{includeInactive:true})[0];
    if(!live||fingerprint(live)!==fingerprint(plan))throw new Error('方案已被更新，未覆蓋較新的內容。');
    tx.set(ref,{...live,id:plan.id,name,feeKind,updatedAt:stamp(),nameStandardizedAt:stamp()},{merge:true});
    tx.set(versionRef,{version:Number(version.data()?.version||0)+1,updatedAt:stamp(),updatedBy:'standardize-fee-plan-name'},{merge:true});
   });report.renamed.push({...detail,newName:name});}catch(error){report.blocked.push({...detail,reason:error.message});}
  }
  fs.writeFileSync('fee-plan-audit.json',JSON.stringify(report,null,2));
 }
 const final=await db.collection(FEE_PLAN_COLLECTION).get(),remaining=mergeFeePlanRows(bases,final.docs,{includeInactive:true});
 for(const row of report.deleted)if(remaining.some(plan=>plan.id===row.id))throw new Error('刪除結果未生效：'+row.id);
 for(const row of report.renamed){const current=remaining.find(plan=>plan.id===row.id),before=plans.find(plan=>plan.id===row.id);if(!current||current.name!==row.newName||fingerprint({...current,name:before.name})!==fingerprint(before))throw new Error('名稱或金額核對不一致：'+row.id);}
 report.remainingFullTime=remaining.filter(row=>/專職/.test(row.name)).map(row=>({id:row.id,name:row.name,subject:subjectNames.get(row.subjectId)||row.subjectId}));
 fs.writeFileSync('fee-plan-audit.json',JSON.stringify(report,null,2));
 const summary={total:plans.length,renamed:report.renamed.length,deletedFullTime:report.deleted.length,blocked:report.blocked.length,remainingFullTime:report.remainingFullTime.length};
 console.log(JSON.stringify(summary));
 if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,'### 收費方案整理\n\n'+Object.entries(summary).map(([key,value])=>'- '+key+': '+value).join('\n')+'\n');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
