'use strict';
const crypto = require('node:crypto');
const { HttpsError } = require('firebase-functions/v2/https');
const { canonicalStudentId } = require('./courseGroups');
const { isApprovedActiveBinding, isBlockedBinding } = require('./courseLoginPolicy');
const LIMIT = 3;
const { liveTeacher } = require('./passReview');
const HOUR_MS = 60*60*1000;
const BINDINGS = 'coursePortalStudentBindings';
const INVITES = 'coursePortalStudentInvitations';
const MAX_NAME_FAILURES = 3;
const NAME_LOCK_MESSAGE = `學生姓名已輸入錯誤 ${MAX_NAME_FAILURES} 次，此邀請已鎖定。請向老師索取新的邀請。`;
// Invitations issued under the previous limit may still be pending with 3 or 4 failures.
const nameLocked = row => row?.status === 'locked' ||
  (row?.status === 'pending' && Number(row.failedNames || 0) >= MAX_NAME_FAILURES);
const clean = value => String(value ?? '').trim();
const digest = raw => crypto.createHash('sha256').update(raw).digest('hex');
const fail = message => { throw new HttpsError('failed-precondition',message); };
const expired = () => fail('邀請已過期、已使用或已取消，請向老師索取新的邀請。');
const available = row => row?.status === 'pending' && !nameLocked(row) && row.expiresAt?.toMillis() > Date.now();
const full = () => fail('這位學生已綁定 3 人，請先取消一個綁定。');
function members(studentId, groups) {
  const id = canonicalStudentId(studentId,groups);
  return [...new Set([id,...(groups.find(g => g.id === id && g.active !== false)?.memberIds || [])])];
}
function accounts(docs) {
  // Older records may describe the same LINE account more than once.
  const result = new Map();
  for (const doc of docs) {
    const row = doc.data();
    if (row.status !== 'active' || !isApprovedActiveBinding(row)) continue;
    const key = row.lineUserId ? 'line:'+row.lineUserId : row.authAccountId ? 'account:'+row.authAccountId : 'doc:'+doc.id;
    if (!result.has(key)) result.set(key,[]);
    result.get(key).push(doc);
  }
  return [...result.values()];
}
async function byStudents(db, ids, tx) {
  const reads = [];
  for (let i=0;i<ids.length;i+=30) {
    const query = db.collection(BINDINGS).where('studentId','in',ids.slice(i,i+30));
    reads.push(tx ? tx.get(query) : query.get());
  }
  return (await Promise.all(reads)).flatMap(snapshot => snapshot.docs);
}
async function checkInvite(db, raw) {
  if (!/^[a-f0-9]{64}$/.test(raw)) expired();
  const id = digest(raw);
  const snap = await db.collection(INVITES).doc(id).get();
  if (nameLocked(snap.data())) fail(NAME_LOCK_MESSAGE);
  if (!available(snap.data())) expired();
  return {id,studentId:snap.data().studentId};
}
async function commitStudent({db,tx,groups,ref,payload,inviteId,FieldValue}) {
  const studentId = payload.studentId;
  const ids = members(studentId,groups);
  const docs = await byStudents(db,ids,tx);
  const current = await tx.get(ref);
  const old = current.data();
  const linked = accounts(docs);
  if (old && (old.studentId !== studentId || (isBlockedBinding(old) &&
    !(inviteId && old.status === 'revoked' && old.revokedReason === 'teacher-unbound' && old.approvalStatus === 'revoked')))) {
    throw new HttpsError('permission-denied','這個帳號已停用，請聯絡柚子樂器。');
  }
  const same = linked.some(group => group.some(doc => doc.id === ref.id ||
    (payload.lineUserId && payload.lineUserId === doc.data().lineUserId) ||
    (payload.authAccountId && payload.authAccountId === doc.data().authAccountId)));
  let invite;
  if (inviteId) {
    invite = db.collection(INVITES).doc(inviteId);
    const row = (await tx.get(invite)).data();
    if (!available(row)) expired();
    const verifiedMail = payload.emailVerified && clean(payload.emailNormalized);
    if (ids.length !== 1 || row.studentId !== studentId || (!payload.lineUserId && !verifiedMail)) fail('學生資料與老師的邀請不符，請重新確認。');
    if (same || (verifiedMail && linked.some(group => group.some(doc =>
      clean(doc.data().emailNormalized || doc.data().email).toLowerCase() === verifiedMail)))) {
      fail('此帳號已綁定，請直接使用學生入口。');
    }
  }
  if (!same && linked.length >= LIMIT) full();
  if (invite) tx.update(invite,{status:'used',usedAt:FieldValue.serverTimestamp(),bindingId:ref.id,
    ...(payload.inviteMode ? {bindingMode:payload.inviteMode} : {})});
  tx.set(ref,{...payload,revokedReason:null,revokedByTeacherId:null,
    ...(invite ? {teacherInviteId:inviteId,approvalSource:'teacher-invite-verified'} : {})},{merge:true});
}
function masked(row) {
  const name = Array.from(clean(row.lineDisplayName || row.email));
  return (row.lineUserId ? row.emailVerified && row.email ? 'LINE＋Email' : 'LINE' : 'Email') + (name.length ? ' · '+name[0]+'＊＊' : '');
}
// The same document can be bound again after a new invitation. Confirm only the
// exact set of bindings that the teacher saw, even if two tabs are open.
function accessKey(group) {
  return digest(JSON.stringify(group.map(doc=>{
    const row=doc.data();
    return JSON.stringify([doc.id,row.studentId,row.lineUserId,row.authAccountId,row.teacherInviteId,
      row.boundAt,row.approvedAt,row.relationship,row.emailNormalized||row.email]);
  }).sort()));
}
function accessSummary(group) {
  const doc=group.find(d=>d.data().lineUserId && d.data().emailVerified && d.data().email) || group[0];
  const row=doc.data();
  const method=row.lineUserId ? row.emailVerified && row.email ? 'LINE＋Email' : 'LINE' : 'Email';
  return {key:accessKey(group),label:masked(row),method,relation:clean(row.relationship)||'本人',
    code:digest(JSON.stringify(doc.id)).slice(0,6).toUpperCase()};
}
async function boundStudentIds(db,studentIds,groups) {
  const ids = [...new Set(studentIds.flatMap(id=>members(id,groups)))];
  const docs = await byStudents(db,ids);
  return new Set(accounts(docs).flatMap(peers=>peers.map(d=>canonicalStudentId(d.data().studentId,groups))));
}
async function rosterBindings({db,FieldValue,Timestamp,session,data,roster,groups,preview,review,passGate}) {
  const teacherId = session.teacherId;
  const action = clean(data.action) || 'list';
  const studentId = clean(data.studentId);
  const rows = roster.filter(r => r && r.id && r.name);
  if (action === 'list') {
    const ids = [...new Set(rows.flatMap(r => members(r.id,groups)))];
    const [docs,requests] = await Promise.all([byStudents(db,ids),preview||!review?[]:review.pending(teacherId)]);
    const map = new Map();
    for (const doc of docs) {
      const key = canonicalStudentId(doc.data().studentId,groups);
      if (!map.has(key)) map.set(key,[]);
      map.get(key).push(doc);
    }
    return {limit:LIMIT,readOnly:preview,counts:rows.map(r => ({id:r.id,
      pending:r.subjectIds?.length && requests.some(req=>req.studentId===r.id) || false,
      count:accounts(map.get(canonicalStudentId(r.id,groups)) || []).length}))};
  }
  const student = rows.find(r => r.id === studentId);
  if (!student) throw new HttpsError('permission-denied','只能管理自己名單內的學生。');
  // Only newly issued invitations in the pilot change. Existing links keep their stored deadlines.
  const inviteHours = liveTeacher(teacherId) ? 48 : 24;
  const ids = members(studentId,groups);
  const readOnly = preview || ids.length !== 1 || !student.subjectIds?.length;
  if (action !== 'detail' && (readOnly || data.confirmed !== true)) {
    throw new HttpsError('permission-denied','此檢視無法變更綁定，請由授課老師登入後確認。');
  }
  const invites = db.collection(INVITES).where('studentId','==',studentId);
  const activeInvites = snapshot => snapshot.docs.filter(doc => available(doc.data()) && doc.data().teacherId === teacherId);
  if (action === 'detail') {
    const [docs,snap,requests] = await Promise.all([byStudents(db,ids),invites.get(),readOnly||!review?[]:review.pending(teacherId)]);
    const linked = accounts(docs);
    const canInvite=!readOnly && (!passGate || await passGate(teacherId,studentId));
    return {readOnly,canInvite,inviteHours,limit:LIMIT,count:linked.length,requests:requests.filter(req=>req.studentId===studentId),
      accounts:linked.map(accessSummary),
      invites:activeInvites(snap).map(doc => ({key:doc.id,expires:doc.data().expiresAt.toMillis()}))};
  }
  const key = clean(data.key);
  return db.runTransaction(async tx => {
    const [docs,snap] = await Promise.all([byStudents(db,ids,tx),tx.get(invites)]);
    const linked = accounts(docs);
    const pending = activeInvites(snap);
    // Check the authoritative review in the same transaction as issuing an invitation.
    const canInvite=!passGate || await passGate(teacherId,studentId,tx);
    const selected = pending.find(doc => doc.id === key);
    const now = FieldValue.serverTimestamp();
    const revoke = doc => tx.update(doc.ref,{status:'revoked',revokedAt:now,revokedByTeacherId:teacherId});
    if (action === 'remove') {
      const peers = linked.find(group => accessKey(group) === key);
      if (!peers) fail('綁定已異動，請重新查看。');
      const service=review || require('./studentBindingReview').createBindingReview({db,FieldValue});
      await service.revoke({tx,affected:peers,teacherId,studentId});
      return {ok:true};
    }
    if (action === 'review' && review) {
      return review.review({tx,data,docs,teacherId,studentId,invite:issueInvite});
    }
    if (!['invite','replace','cancel'].includes(action)) fail('未知的綁定操作。');
    if (action !== 'invite' && !selected) expired();
    if (action === 'cancel') { revoke(selected);return {ok:true}; }
    return issueInvite();
    function issueInvite() {
      if (!canInvite) fail('請先完成上課證核對，並等待所有補登申請核准後再邀請家長。');
      if (linked.length >= LIMIT) full();
      if (action !== 'replace' && pending.length + linked.length >= LIMIT) fail('已有待使用的邀請，請重新產生或取消。');
      if (action === 'replace') revoke(selected);
      const raw = crypto.randomBytes(32).toString('hex');
      const expires = Date.now()+inviteHours*HOUR_MS;
      const ref = db.collection(INVITES).doc(digest(raw));
      tx.create(ref,{studentId,teacherId,status:'pending',createdAt:now,expiresAt:Timestamp.fromMillis(expires)});
      return {ok:true,raw,expires,inviteHours,key:ref.id};
    }
  });
}
module.exports = {rosterBindings,commitStudent,checkInvite,boundStudentIds,MAX_NAME_FAILURES,NAME_LOCK_MESSAGE,nameLocked};
