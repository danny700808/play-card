'use strict';
// Only the authenticated manager's approval reaches this code. Compute all reads
// and validations first. The caller commits the case, audit event and card together.
async function prepare(tx,{person,history,request,managerId,version},services){
  const {db,periods,sourceId,loadPeriods,versionRef,assertScheduleWritable,preparePayment,
    paid,amount,subject,teacher,capacity,used,abort,FieldValue}=services;
  const {teacherId,studentId}=person;
  const v=await tx.get(versionRef);
  assertScheduleWritable(v);
  if(Number(v.data()?.version||0)!==version)abort();
  const {changes,lessons,warnings}=request.plan;
  if(!managerId||!teacherId||!studentId||warnings.length)abort();
  const ids=new Set([...changes,...lessons].map(item=>item.id));
  if(!ids.size)return;
  const ledger=await loadPeriods(tx,studentId);
  const commits=[];
  for(const id of ids){
    const entry=ledger.find(p=>sourceId(p)===id);
    const before=history.periods.find(p=>p.id===id);
    if(!entry||!before||entry.studentId!==studentId||teacher(entry)!==teacherId||
        !request.subjectId||subject(entry)!==request.subjectId||before.subjectId!==request.subjectId||
        entry.passCardRevision||amount(entry)!==before.expectedAmount||paid(entry)!==before.paidAmount||
        capacity(entry)!==before.lessonCount||used(entry)!==before.usedCount)abort();
    const ref=db.collection(periods).doc(id);
    const current=await tx.get(ref);
    if(current.exists&&(current.data().studentId!==studentId||current.data().passCardRevision))abort();
    const fee=changes.find(c=>c.id===id),lesson=lessons.find(c=>c.id===id);
    if(fee&&fee.before==='未繳'){
      const unknown=fee.after==='已繳・日期不詳';
      const settlement=await preparePayment(tx,{action:'restore',requestId:request.id,teacherId,studentId,
        subjectId:request.subjectId,periodId:id,amount:fee.amount,paidDate:unknown?'':fee.after,unknown,managerId});
      commits.push(()=>settlement.apply());
    }
    const patch={id,studentId,...(!current.exists?{passMirrorOverlay:true}:{}),
      passCardRevision:{requestId:request.id,teacherId,studentId,subjectId:request.subjectId,
        ...(fee?{fee}:{}),...(lesson?{lesson}:{})}};
    commits.push(()=>tx.set(ref,patch,{merge:true}));
  }
  for(const apply of commits)apply();
  tx.set(versionRef,{version:FieldValue.increment(1),updatedAt:FieldValue.serverTimestamp(),
    updatedBy:'pass-review-approval'},{merge:true});
}
module.exports={prepare};
