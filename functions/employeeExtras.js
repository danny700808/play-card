'use strict';
const {HttpsError}=require('firebase-functions/v2/https');
const {normalizeUser,accountStatus}=require('./employeeAuth');
const COLLECTION='employeeExtraEntries';
const line=require('./employeeExtraLine');
const clean=v=>String(v??'').trim();
function validDate(value){
  return /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)
    && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
}
function validate(ok,message){if(!ok)throw new HttpsError('invalid-argument',message);}
function eligible(row,id){
  const user=normalizeUser({collection:'employees',id,data:row});
  if(!['active','enabled','啟用','是'].includes(accountStatus(row))||user.isManagerAccount||
      !['staff','parttime'].includes(user.identityType))return null;
  return {id,employeeId:user.employeeId,name:user.name,identityType:user.identityType,identityLabel:user.identityLabel};
}
function checkMonth(month){validate(/^20\d\d-(0[1-9]|1[0-2])$/.test(month),'請選擇正確月份。');}
function details(row){return {date:row.date,type:row.type,note:row.note,amount:row.amount};}
const newest=(a,b)=>b.date.localeCompare(a.date);
async function ownMonth(db,account,user,month){
  checkMonth(month);
  if(account.collection!=='employees'||!['staff','parttime'].includes(user.identityType))throw new HttpsError('permission-denied','限本人查看。');
  const snap=await db.collection(COLLECTION).where('employeeDocId','==',account.id).get();
  const rows=snap.docs.map(d=>d.data()).filter(r=>r.employeeId===user.employeeId&&r.month===month&&r.active===true);
  return {ok:true,rows:rows.map(details).sort(newest)};
}
async function adminMonth(db,month,includeCancelled=false){
  checkMonth(month);
  const [people,entries]=await Promise.all([db.collection('employees').get(),db.collection(COLLECTION).where('month','==',month).get()]);
  return {ok:true,people:people.docs.map(d=>eligible(d.data(),d.id)).filter(Boolean),
    rows:entries.docs.flatMap(d=>{
      const r=d.data();
      // Older open tabs sum every row. Only send history to clients that display it separately.
      if(r.active!==true&&!(includeCancelled&&line.isCancelled(r)))return [];
      return [{...details(r),employeeDocId:r.employeeDocId,name:r.name,identityType:r.identityType,...line.adminFields(d.id,r)}];
    }).sort(newest)};
}
// These records are separate from wages, insurance, tax, and transfer batches.
async function add(db,FieldValue,manager,data,send){
  const id=clean(data.requestId),employeeDocId=clean(data.employeeDocId),date=clean(data.date),
    type=clean(data.type),note=clean(data.note),amount=data.amount;
  validate(/^[a-zA-Z0-9_-]{16,96}$/.test(id),'請重新開啟表單。');
  validate(employeeDocId&&!employeeDocId.includes('/'),'請選擇人員。');
  validate(validDate(date),'日期不正確。');
  validate(['reward','deduction'].includes(type),'請選擇獎金或額外扣款。');
  validate(note&&note.length<=200,'請填寫事由，最多 200 字。');
  validate(Number.isSafeInteger(amount)&&amount>0&&amount<=1000000,'請輸入 1 至 1,000,000 的整數金額。');
  const ref=db.collection(COLLECTION).doc(id);
  const entry={employeeDocId,employeeId:clean(data.employeeId),type,date,amount,note,createdBy:manager.employeeId};
  const result=await db.runTransaction(async tx=>{
    const old=await tx.get(ref);
    if(old.exists){
      const saved=old.data();
      if(saved.active!==true)throw new HttpsError('failed-precondition','這筆紀錄已失效，請更新紀錄。');
      if(!Object.keys(entry).every(k=>entry[k]===saved[k]))throw new HttpsError('already-exists','這次操作已處理，請重新查詢。');
      return {ok:true,duplicate:true,lineStatus:line.statusOf(saved)};
    }
    const doc=await tx.get(db.collection('employees').doc(employeeDocId));
    const person=doc.exists&&eligible(doc.data(),doc.id);
    if(!person||person.employeeId!==entry.employeeId)throw new HttpsError('failed-precondition','人員已異動，請更新名單。');
    tx.create(ref,{...entry,month:date.slice(0,7),active:true,name:person.name,identityType:person.identityType,
      lineNotice:{status:'pending'},createdAt:FieldValue.serverTimestamp()});
    return {name:person.name};
  });
  if(result.duplicate)return result;
  // A provider outage cannot undo a committed entry or cause a second expense.
  const lineStatus=await line.notify(db,FieldValue,manager,ref,{...entry,name:result.name},eligible,send).catch(()=>'uncertain');
  return {ok:true,duplicate:false,lineStatus};
}
async function cancel(db,FieldValue,manager,data,send){
  const id=clean(data.requestId);
  validate(data.confirm===true&&/^[a-zA-Z0-9_-]{16,96}$/.test(id),'請重新確認要取消的紀錄。');
  const ref=db.collection(COLLECTION).doc(id);
  const result=await db.runTransaction(async tx=>{
    const doc=await tx.get(ref),r=doc.exists&&doc.data();
    if(!line.matches(r,data))throw new HttpsError('failed-precondition','紀錄已變更，請更新後再確認。');
    if(line.isCancelled(r))return {ok:true,cancelled:true,duplicate:true,lineStatus:line.statusOf(r)};
    if(r.active!==true)throw new HttpsError('failed-precondition','紀錄已失效，請更新紀錄。');
    if(line.statusOf(r)==='sending')throw new HttpsError('failed-precondition','原通知傳送中，請稍後更新紀錄再取消。');
    tx.update(ref,{active:false,cancelledAt:FieldValue.serverTimestamp(),cancelledBy:manager.employeeId,
      cancelLineNotice:{status:'pending'}});
    return {duplicate:false};
  });
  if(result.duplicate)return result;
  const lineStatus=await line.notify(db,FieldValue,manager,ref,data,eligible,send,true).catch(()=>'uncertain');
  return {ok:true,cancelled:true,duplicate:false,lineStatus};
}
async function notify(db,FieldValue,manager,data,send,cancellation=false){
  const id=clean(data.requestId);
  validate(/^[a-zA-Z0-9_-]{16,96}$/.test(id),'請更新紀錄。');
  const lineStatus=await line.notify(db,FieldValue,manager,db.collection(COLLECTION).doc(id),data,eligible,send,cancellation);
  return {ok:true,lineStatus};
}
function rewards(staff,mirror,portal,teacherNames,start,end){
  const rows=[],teachers=new Map();
  function append(id,group,name,r){
    if(!validDate(r.date)||r.date<start||r.date>end||r.active===false||
        !['reward','teacher_bonus'].includes(r.type)||!Number.isFinite(Number(r.amount))||Number(r.amount)<=0)return;
    rows.push({id:group+'-'+id,group,date:r.date,amount:Number(r.amount),name:clean(name),note:clean(r.note)});
  }
  for(const doc of staff.docs){
    const r=doc.data();
    if(r.active===true&&r.type==='reward'&&['parttime','staff'].includes(r.identityType))append(doc.id,'employees',r.name,r);
  }
  // Use the same identity and portal precedence as the teacher payroll page.
  for(const snap of [mirror,portal])for(const doc of snap.docs){
    const data=doc.data();
    if(snap===mirror&&data.sourceActive===false)continue;
    const r=snap===mirror?data.source:data;
    if(r)teachers.set(clean(r.id)||doc.id,r);
  }
  for(const [id,r] of teachers){
    if(r.teacherId)append(id,'teachers',r.teacherName||teacherNames.get(clean(r.teacherId))||'外聘老師',r);
  }
  return rows.sort(newest);
}
async function report(db,start,end){
  validate(validDate(start)&&validDate(end)&&start<=end,'請選擇正確的支出期間。');
  const between=(collection,field)=>db.collection(collection).where(field,'>=',start).where(field,'<=',end).get();
  const [staff,mirror,portal,names]=await Promise.all([
    between(COLLECTION,'date'),between('opsEducationMirrorTeacherAdjustments','source.date'),
    between('coursePortalTeacherAdjustments','date'),db.collection('opsEducationMirrorTeachers').select('source.id','source.name','source.teacherName').get()
  ]);
  const teacherNames=new Map(names.docs.map(d=>{const r=d.data().source||{};return [clean(r.id)||d.id,clean(r.name||r.teacherName)];}));
  return {ok:true,rows:rewards(staff,mirror,portal,teacherNames,start,end)};
}
module.exports={ownMonth,adminMonth,add,cancel,notify,report,rewards};
