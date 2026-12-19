'use strict';
const {validateAssetUrl}=require('./privateContractAssets');
const defaultTemplate=require('./legacyTeacherContractTemplate.json');
const crypto=require('node:crypto');
const {assertRegistrationProfile}=require('./teacherRegistrationPolicy');
const {mergeSubjectRows,prepareTeachingAbilitySubjects}=require('./courseSubjectCatalog');
const clean=v=>String(v==null?'':v).trim();
const PROFILE_FIELDS=['name','mobile','email','teachingItems','teachingItemsText','teachingAbilities','bindingMethod','idNumber','birthDate','householdAddress','mailingAddress','address','contactAddress','emergencyContact','emergencyPhone'];
const LOCKED=new Set(['submitted_pending_admin','active','approved','confirmed','effective','signed','已生效','已確認','已核准','已簽核','已送出','contract_effective','completed','complete','管理端已確認，契約生效','契約生效','完成']);
function pick(data,fields){const result={};for(const field of fields)if(data[field]!==undefined)result[field]=data[field];return result;}
function publicRow(row){const copy={...row};delete copy.emailVerificationToken;return copy;}
function createLegacyTeacherForms({db,FieldValue,baseUrl,queueEmail,queueManager}){
  const ref=id=>{if(!/^[A-Za-z0-9_-]{1,150}$/.test(clean(id)))throw Error('簽約連結不完整。');return db.collection('externalTeacherContracts').doc(id);};
  async function authorize(id,token){const doc=await ref(id).get();if(!doc.exists)throw Error('找不到簽約資料。');const row=doc.data();if(!clean(token)||![row.bindingCode,row.onboardingToken].map(clean).filter(Boolean).includes(clean(token)))throw Error('簽約連結驗證失敗。');return {ref:doc.ref,row:{...row,id:doc.id}};}
  function bound(row){return ['bound','verified','已綁定','已驗證'].includes(clean(row.lineBindStatus))||['bound','verified','已綁定','已驗證'].includes(clean(row.emailBindStatus));}
  async function template(){
    const [doc,mirror,catalog]=await Promise.all([db.collection('externalTeacherContractTemplates').doc('current').get(),db.collection('opsEducationMirrorSubjects').where('sourceActive','==',true).get(),db.collection('coursePortalSubjectCatalog').get()]);
    const subjectCatalog=mergeSubjectRows(mirror.docs.map(d=>({...d.data().source})),catalog.docs).filter(s=>s.active!==false&&s.name!=='鼓').map(s=>({id:s.id,name:s.name}));
    return {ok:true,template:doc.exists?{...defaultTemplate,...doc.data()}:defaultTemplate,subjectCatalog};
  }
  async function selectedAbilities(input){
    if(!Array.isArray(input.teachingAbilities)||!input.teachingAbilities.length)throw Error('請至少選擇一項授課科目與程度。');
    const plan=await prepareTeachingAbilitySubjects({db,FieldValue,abilities:input.teachingAbilities,requireExisting:true});
    if(!plan.abilities.length||plan.abilities.some(a=>!a.level))throw Error('請為每一項授課科目選擇程度。');
    return plan.abilities;
  }
  async function read(data){
    const {ref:docRef,row}=await authorize(data.id,data.token);
    const profile=await db.collection('externalTeacherProfiles').doc(data.id).get();
    if(profile.exists&&profile.data().lineUserId&&row.lineBindStatus!=='bound'){
      const update={lineUserId:profile.data().lineUserId,lineDisplayName:profile.data().lineDisplayName||'',lineBindStatus:'bound',updatedAt:FieldValue.serverTimestamp()};
      await docRef.set(update,{merge:true});Object.assign(row,update);
    }
    return {ok:true,record:publicRow(row)};
  }
  async function create(data){
    const input=data.record||{};if(JSON.stringify(input).length>80000)throw Error('基本資料過大。');
    const basic=pick(input,PROFILE_FIELDS);if(input.teachingAbilities!==undefined)basic.teachingAbilities=await selectedAbilities(input);basic.name=clean(basic.name);basic.mobile=clean(basic.mobile);basic.email=clean(basic.email).toLowerCase();
    if(!basic.name||!basic.mobile||!['line','email','both'].includes(basic.bindingMethod))throw Error('請完整填寫基本資料。');
    if(basic.bindingMethod!=='line'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(basic.email))throw Error('請填寫正確 Email。');
    let docRef,old={};
    if(data.id){const existing=await authorize(data.id,data.token);docRef=existing.ref;old=existing.row;if(LOCKED.has(clean(old.status)))throw Error('契約已送出或確認，請由管理者退回補件。');}
    else docRef=db.collection('externalTeacherContracts').doc();
    const code=clean(old.bindingCode||old.onboardingToken)||'EMP-'+crypto.randomBytes(18).toString('hex').toUpperCase();
    const emailNonce=crypto.randomBytes(24).toString('base64url');
    const year=Number(input.contractYear),currentYear=new Date().getFullYear();if(!Number.isInteger(year)||year<currentYear-1||year>currentYear+2)throw Error('合約年度不正確。');
    const url=new URL('external-teacher-onboarding.html',baseUrl);url.search=new URLSearchParams({id:docRef.id,code}).toString();
    const row={...basic,registrationOnly:true,contractStatus:'not_requested',id:docRef.id,teacherId:docRef.id,employeeId:clean(old.employeeId),externalTeacherEmployeeId:clean(old.employeeId),bindingCode:code,onboardingToken:code,employeeBindCode:code,employeeBindText:'柚子人員綁定 '+code,onboardingUrl:url.href,contractYear:year,contractRocYear:year-1911,contractStartDate:year>currentYear?year+'-01-01':new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei'}).format(new Date()),contractEndDate:year+'-12-31',lineBindStatus:old.lineBindStatus||'pending',emailBindStatus:old.email===basic.email?(old.emailBindStatus||'pending'):'pending',emailVerificationToken:emailNonce,status:bound(old)?'waiting_contract':'waiting_bindings',createdAt:old.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString()};
    const batch=db.batch();batch.set(docRef,row,{merge:true});batch.set(db.collection('externalTeacherProfiles').doc(docRef.id),row,{merge:true});
    if(row.bindingMethod!=='email'&&row.lineBindStatus!=='bound'){
      const binding={bindingCode:code,bindCode:code,employeeBindCode:code,bindText:row.employeeBindText,teacherId:docRef.id,externalTeacherContractId:docRef.id,targetCollection:'externalTeacherContracts',employeeId:row.employeeId,employeeDocId:row.employeeId,name:row.name,teacherName:row.name,email:row.email,mobile:row.mobile,mobilePhone:row.mobile,bindingMethod:row.bindingMethod,onboardingToken:code,onboardingUrl:url.href,status:'pending',createdAt:row.createdAt,updatedAt:row.updatedAt};
      batch.set(db.collection('externalTeacherLineBindings').doc(code),binding,{merge:true});batch.set(db.collection('employeeLineBindings').doc(code),binding,{merge:true});
    }
    if(row.bindingMethod!=='line'&&row.emailBindStatus!=='bound'){
      url.searchParams.set('verify','email');url.searchParams.set('emailToken',emailNonce);
      await queueEmail({queueId:'legacy-teacher-email-'+docRef.id+'-'+emailNonce.slice(0,8),channel:'email',targetEmail:row.email,targetName:row.name,title:'柚子樂器外聘老師資料驗證',body:'您好 '+row.name+' 老師，請由這個連結驗證 Email 並繼續填寫老師資料：\n'+url.href,source:'external-teacher-email-verify'},batch);
    }
    // Notify the manager only after step 3 is submitted, when the record is reviewable.
    await batch.commit();
    return {ok:true,record:publicRow(row)};
  }
  // Keep the existing verification token so earlier emails still work.
  async function resendVerification(data){
    const docRef=ref(data.id);
    return db.runTransaction(async tx=>{
      const snap=await tx.get(docRef);
      const row=snap.data();
      const token=clean(data.token);
      if(!row||!token||![row.bindingCode,row.onboardingToken].includes(token))
        throw Error('續填連結無效，請聯絡柚子樂器。');
      if(bound(row))return {ok:true,alreadyVerified:true};
      if(row.status!=='waiting_bindings'||!['email','both'].includes(row.bindingMethod)||
         !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(row.email))||!row.emailVerificationToken)
        throw Error('這筆登記目前無法重寄，請聯絡柚子樂器。');
      const now=Date.now();
      const recent=(Array.isArray(row.verificationResends)?row.verificationResends:[])
        .filter(t=>Number.isFinite(t)&&t>now-86400000);
      const initial=Date.parse(row.createdAt);
      const last=Math.max(Number.isFinite(initial)?initial:0,...recent);
      const next=Math.max(last+60000,recent.length>=5?recent[0]+86400000:0);
      if(next>now)return {ok:true,queued:false,retryAfter:Math.ceil((next-now)/1000)};
      const url=new URL('external-teacher-onboarding.html',baseUrl);
      url.search=new URLSearchParams({id:docRef.id,code:token,verify:'email',emailToken:row.emailVerificationToken}).toString();
      await queueEmail({queueId:'legacy-teacher-resend-'+docRef.id+'-'+now,
        channel:'email',targetEmail:row.email,targetName:row.name,title:'柚子樂器外聘老師資料驗證',
        body:'您好 '+row.name+' 老師，請點選以下連結驗證 Email 並繼續填寫原有資料，無須重新註冊：\n'+url.href,
        source:'external-teacher-email-verify'},tx);
      tx.update(docRef,{verificationResends:[...recent,now]});
      return {ok:true,queued:true,retryAfter:60};
    });
  }
  async function update(data){
    if(data.action==='resend-email')return resendVerification(data);
    if(data.action==='submit')throw Error('契約尚未開放簽署，請重新整理註冊頁面，於第三步送出老師資料。');
    const {ref:docRef}=await authorize(data.id,data.token),input=data.record||{};
    if(JSON.stringify(input).length>100000)throw Error('資料過大。');
    const abilities=input.teachingAbilities!==undefined?await selectedAbilities(input):undefined;
    let result;
    await db.runTransaction(async tx=>{
      const doc=await tx.get(docRef),before=doc.data();
      if(LOCKED.has(clean(before.status)))throw Error('契約已送出或確認，請由管理者退回補件。');
      const patch=pick(input,PROFILE_FIELDS.concat(['identityUrls']));if(abilities)patch.teachingAbilities=abilities;
      const policy={kind:'teacher',id:data.id,token:data.token,previous:[before.signatureUrl,before.contractHtmlUrl,...(before.identityUrls||[])].filter(Boolean)};
      for(const field of ['signatureUrl','contractHtmlUrl'])if(patch[field])validateAssetUrl(patch[field],policy);
      if(patch.identityUrls){if(!Array.isArray(patch.identityUrls)||patch.identityUrls.length>4)throw Error('證件附件數量不正確。');for(const url of patch.identityUrls)validateAssetUrl(url,policy);}
      // Contact verification cannot be changed by a profile update.
      delete patch.email;delete patch.bindingMethod;
      if(data.action==='verify-email'){
        if(before.emailVerificationToken&&clean(data.emailToken)!==before.emailVerificationToken)throw Error('請使用寄到您信箱的驗證連結。');
        patch.emailBindStatus='bound';patch.emailVerifiedAt=new Date().toISOString();
      }
      const next={...before,...patch};
      if(data.action==='submit-profile'){
        if(!bound(next))throw Error('請先完成 LINE 或 Email 驗證。');
        if(before.signatureUrl||before.signedAt||before.contractHtmlUrl)throw Error('此筆已有歷史契約紀錄，請聯絡管理者處理，不能覆寫為註冊資料。');
        if(!abilities)throw Error('請重新選擇授課科目與程度後送出。');
        assertRegistrationProfile(next);
        patch.registrationOnly=true;patch.contractStatus='not_requested';patch.profileSubmittedAt=FieldValue.serverTimestamp();
        patch.status='submitted_pending_admin';patch.profileStatus=patch.status;patch.submittedAtText=new Date().toISOString();patch.submittedAt=FieldValue.serverTimestamp();patch.progressStatus='老師資料已送出，等待管理端確認（契約尚未開放）';
      }else patch.status=bound(next)?'waiting_contract':'waiting_bindings';
      patch.updatedAt=FieldValue.serverTimestamp();
      tx.set(docRef,patch,{merge:true});tx.set(db.collection('externalTeacherProfiles').doc(docRef.id),patch,{merge:true});result=publicRow({...before,...patch,id:docRef.id});
    if(data.action==='submit-profile')await queueManager({title:'外聘老師資料待確認',body:'姓名：'+clean(result.name)+'\n此次僅審核老師資料，不包含契約簽署。\n'+new URL('external-teacher-admin.html?from=approval&filterStatus=submitted_pending_admin&contractId='+encodeURIComponent(data.id),baseUrl).href,source:'external-teacher-submitted',contractId:data.id},tx);
    });
    return {ok:true,record:result};
  }
  return {authorize,template,read,create,update};
}
module.exports={createLegacyTeacherForms,publicRow};
