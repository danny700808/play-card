'use strict';

const {createHash} = require('node:crypto');
const {HttpsError} = require('firebase-functions/v2/https');
const {isApprovedActiveBinding} = require('./courseLoginPolicy');
const {recipientFields} = require('./portalNotificationPolicy');
const clean = x => typeof x === 'string' ? x.trim() : '';
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const fail = (message,code='invalid-argument') => { throw new HttpsError(code,message); };
const topics = ['沒收到通知','操作問題','課程與調課','學費與繳款','帳號綁定','其他問題'];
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
function present(doc,manager) {
  const r = doc.data();
  const {topic,body,sentAt,reply,repliedAt,status} = r;
  const item = {id:doc.id,topic,body,sentAt,reply:reply||'',repliedAt:repliedAt||0,status};
  if (manager) Object.assign(item,{studentName:r.studentName,sender:r.sender,relationship:r.relationship,
    accountCode:r.accountCode,notify:r.notify,notificationQueued:!!r.notificationQueued});
  return item;
}
function createStudentMessages({db,FieldValue,requireSession,bindingsFor,requireManager,queueManager,maskedEmail,portalBase,now=Date.now}) {
  const inbox = db.collection('coursePortalStudentMessages');
  const bindings = db.collection('coursePortalStudentBindings');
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
    return db.runTransaction(async tx=>{
      const row = (await tx.get(bindings.doc(bindingId))).data();
      if (!active(row) || row.studentId!==(match.legacyStudentId||studentId) ||
          !(session.lineUserId && session.lineUserId===row.lineUserId ||
            session.authAccountId && session.authAccountId===row.authAccountId)) deny();
      const owner = ownerKey(bindingId,row);
      const sender = clean(row.lineDisplayName) || maskedEmail(row.email || row.emailNormalized) || '已綁定帳號';
      const relationship = clean(row.relationship) || '已綁定使用者';
      const accountCode = hash(bindingId).slice(0,6).toUpperCase();
      const delivery = recipient(row);
      const notify = delivery?.channel || '';
      if (data.action==='mine') return {sender,relationship,notify,
        ...await page(tx,owner,clean(data.cursor),false)};
      const body = validText(data.body), topic = clean(data.topic), requestId = clean(data.requestId);
      if (!topics.includes(topic) || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId)) fail('請確認問題類別並重新送出。');
      const ref = inbox.doc(hash([owner,requestId]));
      const saved = (await tx.get(ref)).data();
      if (saved) {
        if (saved.body!==body || saved.topic!==topic) fail('內容已變更，請重新整理留言。','already-exists');
        return {id:ref.id};
      }
      const guard = db.collection('coursePortalRateLimits').doc('messages-'+owner);
      const limit = (await tx.get(guard)).data();
      const sentAt = now();
      const times = (limit?.times||[]).filter(t=>sentAt-t<3600000);
      if (times.length>=12 || sentAt-times.at(-1)<15000) fail('留言送出次數較多，請稍後再試。','resource-exhausted');
      const studentName = clean(row.name || row.studentName) || '學生';
      const key = sentAt+':'+ref.id;
      tx.create(ref,{studentId,studentName,bindingId,owner,sender,relationship,accountCode,notify,
        topic,body,sentAt,status:'pending',inboxOrder:'pending:'+key,senderOrder:owner+':'+key});
      tx.set(guard,{times:times.concat(sentAt),updatedAt:FieldValue.serverTimestamp()});
      // Keep the private text inside the authenticated inbox, off lock screens and email.
      await queueManager({title:'學生與家長新留言',source:'student-message',
        body:['學生與家長新留言 · '+topic,'請登入營運中心查看留言並回覆。',portalBase+'/student-messages-admin.html'].join('\n')},tx);
      return {id:ref.id};
    });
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
          source:'course-portal',studentId:binding.studentId,status:'待發送',createdAt:FieldValue.serverTimestamp(),
          title:'柚子樂器已回覆您的留言',body:'請登入學生與家長入口，點「留言給柚子」查看回覆。\n'+
            portalBase+'/student-course-portal.html?tab=messages&studentId='+encodeURIComponent(r.studentId)});
      }
      return {queued:!!target};
    });
  }
  return async (data,request)=>{
    if (data.action==='mine' || data.action==='send') return student(data);
    if (data.action==='inbox' || data.action==='reply') return manager(data,request);
    fail('不支援的留言操作。');
  };
}
module.exports = {createStudentMessages};
