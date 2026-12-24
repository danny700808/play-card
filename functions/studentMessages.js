'use strict';

const {createHash} = require('node:crypto');
const {HttpsError} = require('firebase-functions/v2/https');
const {isApprovedActiveBinding} = require('./courseLoginPolicy');
const {recipientFields} = require('./portalNotificationPolicy');
const clean = x => typeof x === 'string' ? x.trim() : '';
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const fail = (message,code='invalid-argument') => { throw new HttpsError(code,message); };
// Existing clients may still submit a category. New messages need only text or a screenshot.
const topics = ['留言','沒收到通知','操作問題','課程與調課','學費與繳款','帳號綁定','其他問題'];
const imageCollection='coursePortalStudentMessageImages';
const validId = s => typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
function imageList(value=[]) {
  if (!Array.isArray(value) || !value.every(validId) || new Set(value).size!==value.length)
    fail('請確認附圖後再試。');
  return value;
}
const active = r => r?.status === 'active' && isApprovedActiveBinding(r);
const ownerKey = (id,r) => hash([id,r.studentId,r.lineUserId||r.authAccountId,r.teacherInviteId||r.boundAt]);
const deny = () => fail('請重新確認這位學生的登入綁定。','permission-denied');
const validText = value => {
  const text = clean(value);
  if (!text || text.length > 1000) fail('請填寫 1 至 1,000 字的內容。');
  return text;
};
function recipient(r) {
  if (!active(r)) return null;
  const lineUserId = r.lineFriendFlag !== false && clean(r.lineUserId);
  const email = r.emailVerified === true && clean(r.emailNormalized || r.email);
  return lineUserId || email ? recipientFields({lineUserId:lineUserId||'',email:email||''}) : null;
}
// Keep the reply in its private conversation. Resolve it only for the original
// sender at LINE delivery, including when a queued notice is retried later.
async function studentReplyLineText(db,row,queueId,portalBase) {
  const id = row.studentMessageReplyId;
  if (!validId(id) || row.source!=='course-portal' || row.channel!=='line' ||
      queueId!=='student-message-reply-'+id || row.queueId!==queueId ||
      !row.studentId || !row.targetLineUserId) return null;
  const message = (await db.collection('coursePortalStudentMessages').doc(id).get()).data();
  if (message?.status!=='answered' || !message.notificationQueued || !message.bindingId ||
      !clean(message.reply) || message.reply.length>1000) return null;
  const binding = (await db.collection('coursePortalStudentBindings').doc(message.bindingId).get()).data();
  if (!active(binding) || binding.studentId!==row.studentId ||
      ownerKey(message.bindingId,binding)!==message.owner ||
      recipient(binding)?.targetLineUserId!==row.targetLineUserId) return null;
  const link = new URL('student-course-portal.html',portalBase.replace(/\/?$/, '/'));
  link.searchParams.set('tab','messages');
  link.searchParams.set('studentId',message.studentId);
  return ['【柚子樂器｜留言回覆】','',message.reply,'',
    '如有其他問題，歡迎點下方連結繼續留言。',link.href].join('\n');
}
function present(doc,manager) {
  const r = doc.data();
  const {topic,body,sentAt,reply,repliedAt,status} = r;
  const item = {id:doc.id,topic,body,imageIds:r.imageIds||[],sentAt,reply:reply||'',repliedAt:repliedAt||0,status};
  if (manager) Object.assign(item,{studentName:r.studentName,sender:r.sender,relationship:r.relationship,
    accountCode:r.accountCode,notify:r.notify,notificationQueued:!!r.notificationQueued});
  return item;
}
function createStudentMessages({db,FieldValue,requireSession,bindingsFor,requireManager,queueManager,maskedEmail,portalBase,media,now=Date.now}) {
  const inbox = db.collection('coursePortalStudentMessages');
  const bindings = db.collection('coursePortalStudentBindings');
  const pictures = db.collection(imageCollection);
  async function message(tx,id,owner) {
    if(!validId(id))fail('找不到這筆留言。');
    const doc=await tx.get(inbox.doc(id));
    if(!doc.exists || (owner!==undefined && doc.data().owner!==owner))fail('找不到這筆留言。','not-found');
    return doc;
  }
  function photo(doc,imageId){
    const row=doc.data();
    if(!validId(imageId)||!row.imageIds?.includes(imageId))fail('找不到這張圖片。','not-found');
    return {owner:row.owner,imageId};
  }
  // Prefix and chronological key share one index. Cursors cannot widen the caller's scope.
  async function page(tx,scope,cursor,manager) {
    const field = manager ? 'inboxOrder' : 'senderOrder';
    const prefix = scope + ':';
    if (cursor && !/^\d{13}:[a-f0-9]{64}$/.test(cursor)) fail('請重新整理留言。');
    const n = manager ? 20 : 10;
    const query = inbox.where(field,'>=',prefix).where(field,'<',prefix+(cursor||'~')).orderBy(field,'desc').limit(n+1);
    const {docs} = await tx.get(query);
    return {items:docs.slice(0,n).map(d=>present(d,manager)),
      next:docs.length>n ? docs[n-1].data()[field].slice(prefix.length) : ''};
  }
  async function student(data) {
    const session = await requireSession(data,['student']);
    const studentId = clean(data.studentId);
    const owned = (await bindingsFor(session)).filter(b=>b.studentId===studentId && active(b));
    const match = owned.find(b=>session.lineUserId && session.lineUserId===b.lineUserId) ||
      owned.find(b=>session.authAccountId && session.authAccountId===b.authAccountId);
    if (!studentId || !match) deny();
    const bindingId = match.__id;
    const result=await db.runTransaction(async tx=>{
      const row = (await tx.get(bindings.doc(bindingId))).data();
      if (!active(row) || row.studentId!==(match.legacyStudentId||studentId) ||
          !(session.lineUserId && session.lineUserId===row.lineUserId ||
            session.authAccountId && session.authAccountId===row.authAccountId)) deny();
      const owner = ownerKey(bindingId,row);
      if(data.action==='image')return photo(await message(tx,data.id,owner),data.imageId);
      if(data.action==='upload'){
        if(typeof data.uploadId!=='string'||!/^[a-f0-9]{32}$/.test(data.uploadId)||
          typeof data.image!=='string'||!data.image.startsWith('data:image/jpeg;base64,')||data.image.length>2800000)
          fail('請重新選擇圖片。');
        const id=media.idFor({owner,uploadId:data.uploadId}),ref=pictures.doc(id);
        const prior=(await tx.get(ref)).data();
        if(prior && (prior.owner!==owner || prior.deleting))fail('請重新選擇圖片。');
        if(!prior || !prior.messageId)tx.set(ref,{owner,ready:prior?.ready===true,expiresAt:now()+86400000});
        return {owner,id};
      }
      const sender = clean(row.lineDisplayName) || maskedEmail(row.email || row.emailNormalized) || '已綁定帳號';
      const relationship = clean(row.relationship) || '已綁定使用者';
      const accountCode = hash(bindingId).slice(0,6).toUpperCase();
      const delivery = recipient(row);
      const notify = delivery?.channel || '';
      if (data.action==='mine') return {sender,relationship,notify,
        ...await page(tx,owner,clean(data.cursor),false)};
      const imageIds=imageList(data.imageIds);
      const body = imageIds.length&&!clean(data.body)?'':validText(data.body);
      const topic = clean(data.topic)||'留言', requestId = clean(data.requestId);
      if (!topics.includes(topic) || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId)) fail('請重新整理留言後再試。');
      const ref = inbox.doc(hash([owner,requestId]));
      const saved = (await tx.get(ref)).data();
      if (saved) {
        if (saved.body!==body || saved.topic!==topic || JSON.stringify(saved.imageIds||[])!==JSON.stringify(imageIds))
          fail('內容已變更，請重新整理留言。','already-exists');
        return {id:ref.id};
      }
      const guard = db.collection('coursePortalRateLimits').doc('messages-'+owner);
      const limit = (await tx.get(guard)).data();
      const sentAt = now();
      const times = (limit?.times||[]).filter(t=>sentAt-t<3600000);
      if (times.length>=12 || sentAt-times.at(-1)<15000) fail('留言送出次數較多，請稍後再試。','resource-exhausted');
      const studentName = clean(row.name || row.studentName) || '學生';
      const key = sentAt+':'+ref.id;
      if(imageIds.length){
        const docs=[];
        for(let i=0;i<imageIds.length;i+=20)
          docs.push(...await Promise.all(imageIds.slice(i,i+20).map(id=>tx.get(pictures.doc(id)))));
        if(docs.some(d=>{const p=d.data();return !p||p.owner!==owner||p.deleting||p.messageId||!p.ready;}))
          fail('附圖尚未上傳完成或已過期，請確認後再試。');
        for(const d of docs)tx.set(d.ref,{owner,messageId:ref.id});
      }
      tx.create(ref,{studentId,studentName,bindingId,owner,sender,relationship,accountCode,notify,
        topic,body,imageIds,sentAt,status:'pending',inboxOrder:'pending:'+key,senderOrder:owner+':'+key});
      tx.set(guard,{times:times.concat(sentAt),updatedAt:FieldValue.serverTimestamp()});
      // Resolve private content only at delivery to the verified manager's personal LINE.
      await queueManager({title:'學生與家長新留言',source:'student-message',studentMessageId:ref.id,
        body:'請登入營運中心查看留言並回覆。\n'+portalBase+'/student-messages-admin.html?id='+ref.id},tx);
      return {id:ref.id};
    });
    if(data.action==='image')return media.read(result);
    if(data.action==='upload'){
      const {owner,id}=result;
      const saved=await media.upload({owner,uploadId:data.uploadId,image:data.image});
      if(saved.id!==id)fail('圖片上傳失敗，請重試。');
      await db.runTransaction(async tx=>{
        const ref=pictures.doc(id),r=(await tx.get(ref)).data();
        if(!r||r.owner!==owner||r.deleting)fail('請重新選擇圖片。');
        if(!r.messageId)tx.update(ref,{ready:true});
      });
      return {id};
    }
    return result;
  }
  async function manager(data,request) {
    let claims;
    try { claims = await requireManager(request.rawRequest); }
    catch (e) {
      if (e.httpStatus===401 || e.httpStatus===403) fail('請以主管帳號登入。','permission-denied');
      throw e;
    }
    if (data.action==='inbox') {
      const scope = data.status==='answered' ? 'answered' : 'pending';
      return db.runTransaction(tx=>page(tx,scope,clean(data.cursor),true));
    }
    if(data.action==='detail'||data.action==='image'){
      const doc=await db.runTransaction(tx=>message(tx,data.id));
      return data.action==='detail'?{item:present(doc,true)}:media.read(photo(doc,data.imageId));
    }
    const reply = validText(data.reply);
    const id = clean(data.id);
    if (!/^[a-f0-9]{64}$/.test(id)) fail('找不到這筆留言。');
    return db.runTransaction(async tx=>{
      const ref = inbox.doc(id), r = (await tx.get(ref)).data();
      if (!r) fail('找不到這筆留言。','not-found');
      if (r.status==='answered') {
        if (r.reply===reply && r.managerUid===claims.uid) return {queued:r.notificationQueued};
        fail('這則留言已有回覆，請重新整理。','already-exists');
      }
      const binding = (await tx.get(bindings.doc(r.bindingId))).data();
      if (!active(binding) || ownerKey(r.bindingId,binding)!==r.owner) fail('原留言帳號已解除或變更綁定，無法回覆。','failed-precondition');
      const target = recipient(binding), repliedAt = now();
      tx.update(ref,{status:'answered',reply,repliedAt,managerUid:claims.uid,
        inboxOrder:'answered:'+repliedAt+':'+id,notificationQueued:!!target});
      if (target) {
        const queueId = 'student-message-reply-'+id;
        tx.create(db.collection('notificationQueue').doc(queueId),{queueId,...target,
          ...(target.channel==='line'?{studentMessageReplyId:id}:{}),
          source:'course-portal',studentId:binding.studentId,status:'待發送',createdAt:FieldValue.serverTimestamp(),
          title:'柚子樂器已回覆您的留言',body:'請登入學生與家長入口，點「留言給柚子」查看回覆。\n'+
            portalBase+'/student-course-portal.html?tab=messages&studentId='+encodeURIComponent(r.studentId)});
      }
      return {queued:!!target};
    });
  }
  return async (data,request)=>{
    if (data.action==='mine' || data.action==='send' || data.action==='upload' || (data.action==='image'&&data.admin!==true)) return student(data);
    if (data.action==='inbox' || data.action==='reply' || data.action==='image' || data.action==='detail') return manager(data,request);
    fail('不支援的留言操作。');
  };
}
// Claim only abandoned uploads, in the same transaction domain as send(). A
// submitted picture has no expiry, and cannot be claimed by this worker.
async function cleanupDrafts({db,media,now=Date.now}) {
  const expired=await db.collection(imageCollection).where('expiresAt','<=',now()).limit(160).get();
  let removed=0,failed=0;
  async function drop(doc){
    const owner=await db.runTransaction(async tx=>{
      const r=(await tx.get(doc.ref)).data();
      if(!r || !validId(doc.id)||!validId(r.owner)||r.messageId||!(r.expiresAt<=now()))return '';
      tx.update(doc.ref,{deleting:true});
      return r.owner;
    });
    if(!owner)return;
    try{await media.remove({owner,imageId:doc.id});}
    catch(error){if(error.code!=='not-found')throw error;}
    await db.runTransaction(async tx=>{
      const r=(await tx.get(doc.ref)).data();
      if(r?.deleting && r.owner===owner && !r.messageId)tx.delete(doc.ref);
    });
    removed++;
  }
  for(let i=0;i<expired.docs.length;i+=6){
    const results=await Promise.allSettled(expired.docs.slice(i,i+6).map(drop));
    failed+=results.filter(v=>v.status==='rejected').length;
  }
  if(failed)throw Error('部分未送出的留言暫存圖待重試。');
  return {removed};
}
module.exports = {createStudentMessages,cleanupDrafts,studentReplyLineText};
