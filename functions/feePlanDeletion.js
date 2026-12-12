'use strict';
const clean=value=>String(value == null?'':value).trim();
function usesPlan(period,id){return clean(period.planId||period.feePlanId||(period.planSnapshot||{}).id)===id;}
function activePlanUse(period,id){
  if(!usesPlan(period,id)||period.active===false||period.deleted===true)return false;
  if(['completed','closed','cancelled','canceled','refunded','deleted','void','inactive'].includes(clean(period.status).toLowerCase()))return false;
  const total=Number(period.lessonCount??period.totalLessons??period.planSnapshot?.lessonCount);
  const used=Number(period.usedCount||0)+Number(period.voidedLessonCount||0);
  return !Number.isFinite(total)||total<=0||!Number.isFinite(used)||used<total;
}
function latestPlanUses(periods,id,subjectId){
  const valid=periods.filter(row=>row.active!==false&&row.deleted!==true&&!['cancelled','canceled','refunded','deleted','void','inactive'].includes(clean(row.status).toLowerCase()));
  return valid.filter(row=>{
    if(!activePlanUse(row,id))return false;
    const student=clean(row.studentId),subject=clean(row.subjectId||subjectId);
    if(!student||!subject)return true;
    return !valid.some(other=>{
      if(clean(other.studentId)!==student||clean(other.subjectId||(usesPlan(other,id)?subjectId:''))!==subject)return false;
      const order=clean(other.startDate).localeCompare(clean(row.startDate))||Number(other.periodNo||0)-Number(row.periodNo||0);
      return order>0;
    });
  });
}
async function deleteFeePlan({db,id,existing,planCollection,periodCollection,mirrorCollection,versionRef,assertWritable,stamp,ErrorType,expectedName}){
  if(!id||id.includes('/')||id.length>180)throw new ErrorType('invalid-argument','缺少有效的收費方案。');
  return db.runTransaction(async tx=>{
    const version=await tx.get(versionRef),ref=db.collection(planCollection).doc(id),saved=await tx.get(ref);
    assertWritable(version);
    if(saved.data()?.deleted===true)return {ok:true,feePlan:{id,deleted:true}};
    if(expectedName&&clean(saved.data()?.name||existing?.name)!==expectedName)throw new ErrorType('aborted','方案名稱已被更新，保留並等待重新檢查。');
    if(!existing||!Object.keys(existing).length)throw new ErrorType('not-found','找不到這個收費方案。');
    const periods=new Map(),overlays=new Map();
    for(const field of ['planId','feePlanId','planSnapshot.id']){
      const mirror=await tx.get(db.collection(mirrorCollection).where('source.'+field,'==',id));
      for(const doc of mirror.docs){const data=doc.data();if(data.sourceActive!==false){const row=data.source||{};periods.set(clean(row.id)||doc.id,row);}}
      const portal=await tx.get(db.collection(periodCollection).where(field,'==',id));
      for(const doc of portal.docs)overlays.set(doc.id,doc.data());
    }
    // Compare the latest non-cancelled period for each student and subject, including other plans.
    const studentIds=[...new Set([...periods.values(),...overlays.values()].map(row=>clean(row.studentId)).filter(Boolean))];
    for(let offset=0;offset<studentIds.length;offset+=30){
      const ids=studentIds.slice(offset,offset+30);
      const [mirror,portal]=await Promise.all([
        tx.get(db.collection(mirrorCollection).where('source.studentId','in',ids)),
        tx.get(db.collection(periodCollection).where('studentId','in',ids))
      ]);
      for(const doc of mirror.docs){const data=doc.data();if(data.sourceActive!==false){const row=data.source||{};periods.set(clean(row.id)||doc.id,row);}}
      for(const doc of portal.docs)overlays.set(doc.id,doc.data());
    }
    // An overlay may cancel or reassign a mirrored period and omit its plan id.
    const missingOverlays=[...periods.keys()].filter(periodId=>!overlays.has(periodId));
    for(let offset=0;offset<missingOverlays.length;offset+=100){
      const refs=missingOverlays.slice(offset,offset+100).map(periodId=>db.collection(periodCollection).doc(periodId));
      const docs=await tx.getAll(...refs);
      for(const doc of docs)if(doc.exists)overlays.set(doc.id,doc.data());
    }
    for(const [periodId,row] of overlays)periods.set(periodId,{...periods.get(periodId),...row});
    const currentUses=new Set(latestPlanUses([...periods.values()],id,existing.subjectId));
    const inUse=[...periods.entries()].filter(([,row])=>currentUses.has(row));
    if(inUse.length){
      const labels=inUse.slice(0,5).map(([periodId,row])=>(clean(row.studentName)||'學生 '+clean(row.studentId))+'／'+(row.periodNo?'第 '+row.periodNo+' 期':'期別 '+periodId));
      throw new ErrorType('failed-precondition','此方案仍有 '+inUse.length+' 個學生最新期別仍在使用，不能刪除。'+labels.join('、'),{usageCount:inUse.length});
    }
    const tombstone={...existing,id,deleted:true,active:false,listed:false,deletedAt:stamp(),updatedAt:stamp()};
    tx.set(ref,tombstone,{merge:true});
    tx.set(versionRef,{version:Number(version.data()?.version||0)+1,updatedAt:stamp(),updatedBy:'admin-delete-fee-plan'},{merge:true});
    return {ok:true,feePlan:{id,deleted:true,active:false,listed:false}};
  });
}
module.exports={activePlanUse,latestPlanUses,deleteFeePlan};
