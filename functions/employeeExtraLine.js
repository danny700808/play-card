'use strict';
const {randomUUID,createHash}=require('node:crypto');
const {setTimeout:pause}=require('node:timers/promises');
const {HttpsError}=require('firebase-functions/v2/https');
const clean=v=>String(v??'').trim();
const LEASE=60_000, RETRY_WINDOW=23*60*60_000;
function message(r){
 const bonus=r.type==='reward',kind=bonus?'獎金':'額外扣款';
 const page=r.identityType==='parttime'?'薪資 → '+kind:'增減';
 return [
  '🍊 柚子樂器｜'+kind+'通知','',r.name+'，你好！',
  bonus?'感謝你的付出，這次為你新增一筆獎金。':'本次新增一筆額外扣款紀錄。','',
  '📅 日期　'+r.date.replaceAll('-','/'),
  '📝 事由　'+r.note,
  (bonus?'💰 獎金　＋':'💰 金額　－')+r.amount.toLocaleString('zh-TW')+' 元','',
  '可至「我的工作台 → '+page+'」查看詳細紀錄。','',
  bonus?'謝謝你的努力！😊':'如有疑問，請與管理人員確認。'
 ].join('\n');
}
function cancellationMessage(r){
 const kind=r.type==='reward'?'獎金':'額外扣款';
 return [
  '🍊 柚子樂器｜'+kind+'取消通知','',r.name+'，你好！',
  '以下這筆'+kind+'已取消，不再計入當月的'+kind+'合計。','',
  '📅 原登記日期　'+r.date.replaceAll('-','/'),
  '📝 原事由　'+r.note,
  '💰 原'+kind+'金額　'+r.amount.toLocaleString('zh-TW')+' 元','',
  '如有疑問，請與管理人員確認。'
 ].join('\n');
}
function isCancelled(r){return r.active===false&&!!r.cancelledAt&&!!r.cancelledBy;}
function matches(r,expected){
 return r&&['reward','deduction'].includes(r.type)&&['staff','parttime'].includes(r.identityType)&&
  ['employeeDocId','date','type','note','amount','name'].every(k=>expected[k]===r[k]);
}
function statusOf(r,now=Date.now()){
 const n=isCancelled(r)?r.cancelLineNotice:r.lineNotice;
 if(!n)return 'unsent';
 if(n.status==='sent')return 'sent';
 if(n.firstAttempt&&now-n.firstAttempt>=RETRY_WINDOW)return 'review';
 if(n.status==='sending'&&now-n.started>=LEASE)return 'uncertain';
 return n.status;
}
function adminFields(docId,r){
 const lineStatus=statusOf(r);
 const fields={requestId:docId,lineStatus};
 if(isCancelled(r))fields.cancelled=true;
 else fields.cancelPreview=cancellationMessage(r);
 if(!['sent','sending','review'].includes(lineStatus))fields.linePreview=fields.cancelled?cancellationMessage(r):message(r);
 return fields;
}
async function push(to,text,key){
 const token=clean(process.env.LINE_CHANNEL_ACCESS_TOKEN);
 if(!token)return 'failed';
 for(let attempt=0;attempt<2;attempt++){
  try{
   const res=await fetch('https://api.line.me/v2/bot/message/push',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','X-Line-Retry-Key':key},
    body:JSON.stringify({to,messages:[{type:'text',text}]}),signal:AbortSignal.timeout(10000)
   });
   if(res.ok||(res.status===409&&res.headers.get('x-line-accepted-request-id')))return 'sent';
   if(res.status<500)return res.status===409?'uncertain':'failed';
  }catch{} // A timeout may still be an accepted delivery. Always reuse the same key.
  if(!attempt)await pause(1000);
 }
 return 'uncertain';
}
async function recipient(tx,db,r,eligible){
 const doc=await tx.get(db.collection('employees').doc(r.employeeDocId));
 const row=doc.exists&&doc.data(),person=row&&eligible(row,doc.id);
 if(!person||person.employeeId!==r.employeeId||person.identityType!==r.identityType||person.name!==r.name)return {status:'conflict'};
 const to=clean(row.lineUserId||row['LINE User ID']);
 if(!/^U[0-9a-f]{32}$/i.test(to)||['0','false','no','否','disabled','inactive'].includes(clean(row.lineNotifyEnabled??row['LINE 通知啟用']).toLowerCase())||
   ['unbound','revoked','disabled','inactive','已解除','已停用'].includes(clean(row.lineBindStatus).toLowerCase()))return {status:'unbound'};
 if(row['LINE User ID']&&clean(row['LINE User ID'])!==to)return {status:'conflict'};
 // Never redirect a personal notification to a manager or a shared employee binding.
 const matches=await Promise.all(['employees','admins'].flatMap(name=>['lineUserId','LINE User ID'].map(async field=>{
  const snap=await tx.get(db.collection(name).where(field,'==',to).limit(2));
  return snap.docs.some(d=>name!=='employees'||d.id!==doc.id);
 })));
 return matches.some(Boolean)?{status:'conflict'}:{to};
}
async function notify(db,FieldValue,manager,ref,expected,eligible,send=push,cancellation=false){
 // Keep the two events' delivery history and LINE retry keys independent.
 const field=cancellation?'cancelLineNotice':'lineNotice';
 const claim=await db.runTransaction(async tx=>{
  const doc=await tx.get(ref),r=doc.exists&&doc.data();
  if(!matches(r,expected)||(cancellation?!isCancelled(r):r.active!==true))
    throw new HttpsError('failed-precondition','紀錄已變更，請更新後再確認。');
  const now=Date.now(),old=r[field]||{},status=statusOf(r,now);
  if(['sent','sending','review'].includes(status))return {status};
  const target=await recipient(tx,db,r,eligible);
  const save=notice=>tx.update(ref,{[field]:{...notice,actor:manager.employeeId,updatedAt:FieldValue.serverTimestamp()}});
  if(target.status){
   save({...old,status:target.status});
   return target;
  }
  const text=cancellation?cancellationMessage(r):message(r);
  const fingerprint=createHash('sha256').update(JSON.stringify([target.to,text])).digest('hex');
  if(old.fingerprint&&old.fingerprint!==fingerprint){
   save({...old,status:'conflict'});
   return {status:'conflict'};
  }
  const notice={status:'sending',started:now,firstAttempt:old.firstAttempt||now,key:old.key||randomUUID(),fingerprint};
  save(notice);
  return {to:target.to,text,notice};
 });
 if(claim.status)return claim.status;
 let status='uncertain';
 try{status=await send(claim.to,claim.text,claim.notice.key);}catch{}
 return db.runTransaction(async tx=>{
  const current=(await tx.get(ref)).data()?.[field];
  if(!current||current.key!==claim.notice.key||current.status==='sent')return current?.status||'uncertain';
  if(status!=='sent'&&current.started!==claim.notice.started)return current.status;
  tx.update(ref,{[field]:{...current,status,updatedAt:FieldValue.serverTimestamp()}});
  return status;
 });
}
module.exports={message,statusOf,adminFields,notify,push,isCancelled,matches};
