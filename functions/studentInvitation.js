'use strict';
const {HttpsError} = require('firebase-functions/v2/https');
const {checkInvite,commitStudent,MAX_NAME_FAILURES,NAME_LOCK_MESSAGE,nameLocked} = require('./studentRosterBindings');

const clean = value => typeof value === 'string' ? value.trim() : '';
const valid = row => row?.status === 'pending' && row.expiresAt?.toMillis() > Date.now();
const reject = message => { throw new HttpsError('failed-precondition',message); };
const expired = () => reject('邀請已失效，請向老師索取新的邀請。');
const restart = () => reject('LINE 授權已失效，請重新開啟老師的邀請。');
const relations = ['本人','父親','母親','其他監護人'];

function createStudentInvitation(deps) {
  const {db,FieldValue,Timestamp,normalizeName,normalizeEmail,validEmail,hash,sourceActive,
    mirrorProfilesByIds,readCourseGroups,checkInvitingTeacher,regularAccountId,lineAccountId,
    consumeRateLimit,consumeEmailChallenge,issueSession,queueDirectLineBindingNotice,sendChallenge}=deps;

  return async function acceptStudentInvite(data) {
    const action=clean(data.action);
    const mode=clean(data.mode);
    if (!['line','email','both'].includes(mode) ||
        !(mode==='line' ? action==='confirm' : ['send','verify'].includes(action))) {
      reject('請選擇綁定方式。');
    }
    // The server ties both the student and the LINE identity to the original authorization.
    let setupRef,setup,inviteId;
    if (mode==='email') {
      inviteId=(await checkInvite(db,clean(data.invite))).id;
    } else {
      const token=clean(data.setupToken);
      if (!token) restart();
      setupRef=db.collection('coursePortalLineSetupTokens').doc(hash(token));
      setup=(await setupRef.get()).data();
      if (!valid(setup) || setup.type!=='student' || setup.inviteMode!==mode ||
          !setup.lineUserId || !setup.inviteId) restart();
      inviteId=setup.inviteId;
    }
    const invitation=db.collection('coursePortalStudentInvitations').doc(inviteId);
    const row=(await invitation.get()).data();
    if (nameLocked(row)) reject(NAME_LOCK_MESSAGE);
    if (!valid(row) || !row.teacherId || !row.studentId) expired();
    const targetId=row.studentId;
    const [student]=await mirrorProfilesByIds('students',[targetId]);
    if (!student || !sourceActive(student)) reject('目前無法辦理綁定，請聯絡門市。');
    const name=clean(data.name);
    const relationship=clean(data.relationship);
    if (!name || name.length>100 || !relations.includes(relationship)) reject('請填寫學生全名並選擇與學生的關係。');
    const matches=[student.identityName,student.name||student.studentName]
      .some(value=>normalizeName(value)===normalizeName(name));
    const email=mode==='line' ? '' : normalizeEmail(clean(data.email));
    if (mode!=='line' && (!validEmail(email) || email.length>254)) reject('請填寫正確的 Email。');

    // Count failed guesses across browsers, including attempts via a different channel.
    const checked=await db.runTransaction(async tx=>{
      const current=(await tx.get(invitation)).data();
      if (nameLocked(current)) return 'locked';
      if (!valid(current) || current.studentId!==targetId || current.teacherId!==row.teacherId) expired();
      const failed=Number(current.failedNames||0);
      if (!matches) {
        const locked=failed+1>=MAX_NAME_FAILURES;
        tx.update(invitation,{failedNames:failed+1,...(locked?{status:'locked',lockedAt:FieldValue.serverTimestamp()}:{})});
        return locked?'locked':'mismatch';
      }
      if (action==='send') {
        if (Number(current.emailSends||0)>=8) reject('已達寄送次數上限，請向老師索取新的邀請。');
        if (current.sentAt?.toMillis()>Date.now()-30000) reject('請在 30 秒後再寄送驗證碼。');
        tx.update(invitation,{emailSends:Number(current.emailSends||0)+1,sentAt:Timestamp.fromMillis(Date.now())});
      }
      return 'ok';
    });
    if (checked==='locked') reject(NAME_LOCK_MESSAGE);
    if (checked!=='ok') reject('學生姓名與邀請不符，請確認完整姓名。');

    const proof=hash(JSON.stringify([inviteId,targetId,mode,setupRef?.id||'',normalizeName(name),relationship,email]));
    if (action==='send') {
      await consumeRateLimit('student-invite-email',email);
      return sendChallenge(email,proof);
    }
    if (action==='verify') {
      const otp=await consumeEmailChallenge(data,true);
      if (otp.type!=='student' || otp.purpose!=='student-invite' || otp.studentProof!==proof || otp.email!==email) {
        reject('驗證資料與本次邀請不符，請重新取得驗證碼。');
      }
    }
    await checkInvitingTeacher(row.teacherId,targetId);
    const groups=await readCourseGroups();
    const lineUserId=setup?.lineUserId||'';
    const authAccountId=lineUserId?lineAccountId('student',lineUserId):regularAccountId('student',email);
    const bindingId=hash(lineUserId ? targetId+'|'+lineUserId : ['regular-login','student',authAccountId,targetId].join('|'));
    const ref=db.collection('coursePortalStudentBindings').doc(bindingId);
    const now=FieldValue.serverTimestamp();
    const payload={
      type:'student',studentId:targetId,name:clean(student.name||student.studentName||student.identityName),
      relationship,authAccountId,inviteMode:mode,
      authProvider:mode==='line'?'line-login':mode==='both'?'line-login+email-otp':'email-otp',
      status:'active',approvalStatus:'approved',approvedAt:now,boundAt:now,updatedAt:now,
      lineUserId,lineVerified:Boolean(lineUserId),lineDisplayName:clean(setup?.lineDisplayName),
      linePictureUrl:clean(setup?.linePictureUrl),lineFriendFlag:setup?.lineFriendFlag===true,
      lineBindStatus:lineUserId?'bound':'',lineLinkStatus:lineUserId?'linked':'',
      email,emailNormalized:email,emailVerified:Boolean(email),emailVerifiedAt:email?now:null,
      reminderLastLesson:false,reminderPayment:true,revokedAt:null,unboundAt:null,
      globalLineRevokedAt:null,globalLineRevokedBy:'',globalLineRevokedReason:''
    };
    await db.runTransaction(async tx=>{
      if (setupRef) {
        const current=(await tx.get(setupRef)).data();
        if (!valid(current) || current.type!=='student' || current.inviteId!==inviteId ||
            current.inviteMode!==mode || current.lineUserId!==lineUserId) restart();
      }
      await commitStudent({db,tx,groups,ref,payload,inviteId,FieldValue});
      if (setupRef) tx.update(setupRef,{status:'used',usedAt:now,targetId});
      tx.create(db.collection('coursePortalStudentBindingHistory').doc(),{
        action:'teacher-invite-accepted',teacherId:row.teacherId,studentId:targetId,bindingId,mode,at:now
      });
    });
    await queueDirectLineBindingNotice({...payload,id:bindingId}).catch(()=>console.warn('Student binding notice could not be queued.'));
    const session=await issueSession({type:'student',targetId,authAccountId,lineUserId,authMethod:payload.authProvider});
    return {ok:true,role:'student',sessionToken:session.sessionToken,reminderReady:!lineUserId||payload.lineFriendFlag};
  };
}
module.exports={createStudentInvitation};
