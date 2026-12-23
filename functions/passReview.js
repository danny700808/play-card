'use strict';

// Activation is server-only. The end date limits the daily prompt, not access
// to unresolved requests, completed reviews or the invitation guard.
// The general rollout remains paused. Only the verified teaching identity can pilot it.
const campaign = Object.freeze({enabled:true,teacherPaused:true,teacherReminders:false,
  pilotTeacherId:'66763c83171bae00b12677b1',start:'2026-12-19',end:'2027-01-18'});
function teacherAccess(teacherId,policy=campaign) {
  const pilot=policy.teacherPaused===true && !!teacherId && teacherId===policy.pilotTeacherId;
  return {open:pilot || !policy.teacherPaused,
    reminders:pilot || (!policy.teacherPaused && policy.teacherReminders===true)};
}
const correction=require('./passCorrection');
const liveTeacher=(id,policy=campaign)=>!!id&&policy.enabled===true&&policy.teacherPaused===true&&id===policy.pilotTeacherId;
const approvedReport=state=>!!state?.checked&&statusOf(state)==='done'&&
  (state.requests||[]).some(r=>r.kind==='report'&&r.status==='approved'&&r.reviewerId);
const CASES='coursePortalPassReviews';
const PHOTOS='coursePortalPassReviewPhotos';
const LOG='coursePortalPassReviewEvents';
const clean=x=>typeof x==='string'?x.trim():'';
function validDate(day,today) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && day>='1900-01-01' && day<=today &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10)===day;
}
// Use six calendar months, clamped to the last day of the target month.
// The caller supplies the business date in Taipei, independent of the host TZ.
function reviewWindow(through) {
  const [year,month,day]=through.split('-').map(Number);
  const last=new Date(Date.UTC(year,month-6,0)).getUTCDate();
  return {reviewFrom:new Date(Date.UTC(year,month-7,Math.min(day,last))).toISOString().slice(0,10),
    reviewThrough:through};
}
function scopeHistory(payload,person,state,range) {
  if(!Array.isArray(payload?.periods)||!Array.isArray(payload.lessons))throw Error('課表讀取不完整，請重新查詢。');
  const {reviewFrom:from,reviewThrough:through}=range;
  const within=d=>typeof d==='string' && d>=from && d<=through;
  const requests=new Set((state?.requests||[]).filter(r=>['pending','photo','returned'].includes(r.status)).map(r=>r.periodId));
  // Carry the explicit, approved correction through the date filter. An
  // ordinary historical lesson remains private, even in the same period.
  const restored=r=>r.passRestored===true && validDate(r.date,through);
  const recent=payload.lessons.filter(l=>within(l.date)||restored(l)&&
    l.teacherId===person.teacherId&&(!l.studentId||l.studentId===person.studentId));
  const linked=new Set(recent.map(l=>l.periodId));
  const periods=payload.periods.filter(p=>p.studentId===person.studentId && p.teacherId===person.teacherId &&
    (within(p.startDate)||linked.has(p.id)||requests.has(p.id)||
     (p.transactions||[]).some(t=>within(t.date)&&t.active!==false&&t.type!=='refund'))).map(p=>({
      ...p,spansBoundary:!!p.startDate&&p.startDate<from,
      transactions:(p.transactions||[]).filter(t=>within(t.date)||restored(t))
    }));
  const ids=new Set(periods.map(p=>p.id));
  const subjects=new Set(periods.map(p=>p.subjectId));
  return {...range,minDate:from,fromDate:from,standardFrom:payload.minDate||'',
    periods,lessons:recent.filter(l=>ids.has(l.periodId)),
    otherLessons:(payload.otherLessons||[]).filter(l=>within(l.date)&&l.teacherId===person.teacherId),
    subjects:(payload.subjects||[]).filter(s=>subjects.has(s.id))};
}
function statusOf(state) {
  const requests=state.requests||[];
  for(const flag of ['photo','returned','pending'])if(requests.some(r=>r.status===flag))return flag;
  return state.checked?'done':state.forgotDate?'forgot':'open';
}
function keyOf(hash,teacherId,studentId) {
  return hash(JSON.stringify(['review-20261219',teacherId,studentId]));
}
function createPassReview({db,hash,today,nowText,roster,bindings,history,preparePayment,fail,
  prepareCorrection,readVersion=async()=>0,policy=campaign,validatePhoto=async()=>false}) {
  const key=(t,s)=>keyOf(hash,t,s);
  const cases=db.collection(CASES),photos=db.collection(PHOTOS),events=db.collection(LOG);
  const conflict=()=>fail('資料已更新，請重新開啟再確認。','aborted');
  const denied=()=>fail('請由負責此學生的授課老師操作。','permission-denied');
  function active(){return policy.enabled && today()>=policy.start;}
  function header(teacherId){
    const enabled=active();
    return {enabled,today:today(),start:policy.start,end:policy.end,
      reminders:teacherAccess(teacherId,policy).reminders && enabled && today()<=policy.end};
  }
  function view(person,state={},bound=false) {
    const status=statusOf(state);
    return {...person,status,version:state.version||0,bound,checked:!!state.checked,
      reviewFrom:state.reviewFrom||'',reviewThrough:state.reviewThrough||'',earlierPolicy:state.earlierPolicy||'',
      forgotDate:state.forgotDate||'',canInvite:liveTeacher(person.teacherId,policy)?approvedReport(state):(!active()||status==='done'),
      requests:(state.requests||[]).filter(r=>r.status!=='dismissed').map(({reviewerId,...r})=>r)};
  }
  async function list(teacherId='') {
    const records=teacherId?cases.where('teacherId','==',teacherId):cases;
    const [people,snap]=await Promise.all([roster(teacherId),records.get()]);
    const map=new Map(snap.docs.map(d=>[d.id,d.data()]));
    const live=new Map(people.map(p=>[key(p.teacherId,p.studentId),p]));
    // A student can leave a teacher's roster while a manager is reviewing a stamp.
    if(!teacherId)for(const [id,s] of map)if(!live.has(id)&&s.requests?.length)live.set(id,s.person);
    const bound=await bindings([...new Set([...live.values()].map(p=>p.studentId))]);
    const pilot=!teacherId&&policy.teacherPaused&&people.find(p=>liveTeacher(p.teacherId,policy));
    return {...header(teacherId),...(pilot?{pilotTeacherName:pilot.teacherName||''}:{}),rows:[...live].map(([id,p])=>{
      const row=view(p,map.get(id),bound.has(p.studentId));
      // The fast teacher roster needs statuses only. Fetch amounts, dates and
      // review messages only on opening the selected student's class pass.
      if(teacherId)row.requests=[];
      return row;
    })};
  }
  async function detail(person,state,id=''){
    const {teacherId,studentId}=person;
    const pending=state?.requests?.find(r=>r.kind==='report'&&r.status==='pending'&&(!id||r.id===id));
    const range=pending&&state.reviewFrom&&state.reviewThrough
      ? {reviewFrom:state.reviewFrom,reviewThrough:state.reviewThrough} : reviewWindow(today());
    const photo=id && state?.requests?.find(r=>r.id===id&&r.hasPhoto);
    const [payload,bound,image]=await Promise.all([
      history(teacherId,studentId,range.reviewFrom),bindings([studentId]),photo?photos.doc(photo.id).get():null]);
    const shown=scopeHistory(payload,person,state,range);
    const row=view(person,state,bound.has(studentId));
    let previewHistory;
    if(pending&&!pending.plan.warnings.length&&liveTeacher(teacherId,policy)){
      let fresh;
      try{fresh=correction.report({...pending,confirmed:true},shown,fail,payload);}
      catch(error){if(error.code!=='invalid-argument')throw error;}
      if(fresh&&correction.historyKey(shown,hash)===pending.historyKey&&
          require('node:util').isDeepStrictEqual(fresh.plan,pending.plan)){
        previewHistory=correction.previewCard(shown,pending);
      }else{
        const r=row.requests.find(item=>item.id===pending.id);
        r.plan={...r.plan,warnings:['上課證已有變動，請退回老師重新核對。']};
      }
    }
    return {...header(),row,history:shown,...(previewHistory?{previewHistory}:{}),photoData:image?.data()?.photoData||''};
  }
  function save(tx,ref,state,actor,action,request){
    const version=state.version+1;
    const stamp=nowText();
    const next={...state,version,updatedAtText:stamp,status:statusOf(state)};
    tx.set(ref,next);
    tx.create(events.doc(ref.id+'-'+version),{caseId:ref.id,actor,action,version,at:stamp,
      studentId:state.studentId,teacherId:state.teacherId,checked:state.checked,status:next.status,
      ...(state.reviewFrom?{reviewFrom:state.reviewFrom,reviewThrough:state.reviewThrough,earlierPolicy:state.earlierPolicy}:{}),
      ...(request?{request:{...request}}:{})});
    return next;
  }
  async function teacher(data,session,preview=false){
    if(session?.role!=='teacher'||!clean(session.teacherId))denied();
    const teacherId=session.teacherId,action=clean(data.action);
    if(!teacherAccess(teacherId,policy).open){
      if(action==='list')return {enabled:false,readOnly:false,reminders:false,rows:[]};
      fail('此功能尚未開放。','failed-precondition');
    }
    if(preview&&!['list','detail'].includes(action))fail('手機版檢視為唯讀，無法變更核對結果。','permission-denied');
    const asPreview=result=>({...result,enabled:true,readOnly:true,reminders:false,
      ...(result.row?{row:{...result.row,canInvite:false}}:{}),
      ...(result.rows?{rows:result.rows.map(r=>({...r,canInvite:false}))}:{})});
    if(!active()&&!preview) {
      if(action==='list')return {...header(),rows:[]};
      fail('上課證核對尚未開放。','failed-precondition');
    }
    if(action==='list'){
      const result=await list(teacherId);
      return preview?asPreview(result):result;
    }
    const formal=liveTeacher(teacherId,policy);
    if(formal&&['finish','submit'].includes(action))fail('請重新開啟核對課表，送交教室審核。','failed-precondition');
    if(!formal&&action==='report')denied();
    const studentId=clean(data.studentId);
    if(!studentId||studentId.length>200||studentId.includes('/'))denied();
    const ref=cases.doc(key(teacherId,studentId));
    // Resolve roster, the scoped pass and binding in parallel. History has its
    // own teacher authorization. No data is returned until roster verification.
    const range=reviewWindow(today());
    const [people,bound,raw,snapshot]=await Promise.all([roster(teacherId),bindings([studentId]),
      ['detail','submit','finish','report'].includes(action)?history(teacherId,studentId,range.reviewFrom):null,
      action==='forgot'?null:ref.get()]);
    const person=people.find(p=>p.studentId===studentId&&p.teacherId===teacherId);
    if(!person)denied();
    const payload=['detail','submit','finish','report'].includes(action)?scopeHistory(raw,person,snapshot.data(),range):null;
    if(action==='detail'){
      const result={...header(teacherId),row:view(person,snapshot.data(),bound.has(studentId)),history:payload,...(formal&&!preview?{historyKey:correction.historyKey(payload,hash)}:{})};
      return preview?asPreview(result):result;
    }
    if(action==='report'){
      const historyKey=correction.historyKey(payload,hash);
      if(historyKey!==data.historyKey||data.reviewThrough!==range.reviewThrough||data.reviewFrom!==range.reviewFrom)conflict();
      const proposed=correction.report(data,payload,fail,raw);
      const updated=await db.runTransaction(async tx=>{
        const old=(await tx.get(ref)).data()||{teacherId,studentId,version:0,requests:[]};
        if(old.teacherId!==teacherId||old.studentId!==studentId||old.version!==data.version||today()!==range.reviewThrough||
            !['open','forgot','returned'].includes(statusOf(old))||old.requests.some(r=>r.kind!=='report'||r.status!=='returned'))conflict();
        const request={...proposed,id:ref.id+'-'+hash('report:'+String(old.version+1)),version:1,
          status:'pending',historyKey,reason:'',createdAtText:nowText(),reviewedAtText:'',hasPhoto:false};
        const state={...old,person,...range,earlierPolicy:'review',checked:false,forgotDate:'',requests:[request]};
        return save(tx,ref,state,teacherId,'report',request);
      });
      return {...header(teacherId),row:view(person,updated,bound.has(studentId))};
    }
    if(!['submit','finish','forgot'].includes(action))fail('請重新選擇操作。');
    const periodId=clean(data.periodId),paidDate=clean(data.paidDate),note=clean(data.note);
    const photoData=clean(data.photoData);
    let period;
    if(action==='submit'){
      if(data.confirmed!==true||!periodId||!validDate(paidDate,today())||note.length>500)
        fail('請確認實體已繳清，並填寫正確的原繳費日期及 500 字內備註。');
      if(photoData && (photoData.length>800000 || !/^data:image\/(jpeg|png|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(photoData) || !(await validatePhoto(photoData))))
        fail('請使用清楚的 JPG、PNG 或 WebP 上課證照片。');
      period=payload.periods.find(p=>p.id===periodId&&p.studentId===studentId&&p.teacherId===teacherId);
      if(!period||!period.subjectId||!(period.expectedAmount>0)||period.paidAmount!==0 ||
        period.outstandingAmount!==period.expectedAmount||(!period.passPaymentPending&&['pending_review','onsite_pending'].includes(period.paymentState)))
        fail('僅能補登本人授課、整期未繳且未有其他繳費處理中的紀錄。','failed-precondition');
    }
    const updated=await db.runTransaction(async tx=>{
      const old=(await tx.get(ref)).data()||{version:0,teacherId,studentId,checked:false,requests:[]};
      if(old.version!==data.version||statusOf(old)==='done')conflict();
      const state={...old,person,requests:old.requests.map(r=>({...r})),forgotDate:''};
      let request;
      if(action==='forgot'){
        if((formal||state.checked)&&statusOf(old)==='pending')conflict();
        state.forgotDate=today();
      }else if(action==='finish'){
        if(data.datesChecked!==true||data.feesChecked!==true)fail('請先核對日期、堂數及各期學費。');
        if((data.reviewThrough&&data.reviewThrough!==range.reviewThrough)||
           (data.reviewFrom&&data.reviewFrom!==range.reviewFrom)||today()!==range.reviewThrough)conflict();
        if(state.requests.some(r=>r.status==='photo'))fail('請先補上教室要求的照片。');
        const own=payload.periods.filter(p=>p.studentId===studentId&&p.teacherId===teacherId);
        if(!own.length && data.useOnlineRecord!==true)fail('近半年查無期別，請確認以目前線上課表為準。');
        if(own.length && data.useOnlineRecord===true)conflict();
        const unresolved=own.filter(p=>p.outstandingAmount>0&&!p.paidAmount&&
          !['pending_review','onsite_pending'].includes(p.paymentState)&&
          !state.requests.some(r=>r.periodId===p.id&&r.status==='pending'));
        const acknowledged=new Set(Array.isArray(data.unpaidPeriodIds)?data.unpaidPeriodIds:[]);
        if(unresolved.some(p=>!acknowledged.has(p.id))||acknowledged.size!==unresolved.length)
          fail('請逐期確認尚未繳費，或申請補登已蓋章的期別。');
        state.unpaidPeriodIds=unresolved.map(p=>p.id);
        for(const r of state.requests)if(r.status==='returned'){
          if(data.dismissReturned!==true)fail('請處理退回申請或確認維持原有繳費狀態。');
          r.status='dismissed';
        }
        state.checked=true;
        Object.assign(state,range,{earlierPolicy:'online',checkedPeriodCount:own.length});
        state.checkedAtText=nowText();
      }else{
        const id=ref.id+'-'+hash(periodId);
        const before=state.requests.find(r=>r.id===id);
        if(before&&!['photo','returned'].includes(before.status))conflict();
        if(before?.status==='photo'&&!photoData)fail('請附上教室要求的上課證照片。');
        const amount=period.expectedAmount;
        const payment=await preparePayment(tx,{action:'submit',requestId:id,teacherId,studentId,
          subjectId:period.subjectId,periodId,paidDate,amount});
        request={id,periodId,subjectId:period.subjectId,subjectName:period.subjectName||'課程',
          periodNo:Number(period.systemPeriodNo||period.periodNo)||1,amount,paidDate,note,
          hasPhoto:!!photoData||!!before?.hasPhoto,status:'pending',version:(before?.version||0)+1,
          reason:'',createdAtText:nowText(),reviewedAtText:''};
        if(before)state.requests.splice(state.requests.indexOf(before),1,request);
        else state.requests.push(request);
        if(!before)state.checked=false;
        payment.apply();
        if(photoData)tx.set(photos.doc(id),{teacherId,studentId,photoData});
      }
      return save(tx,ref,state,teacherId,action,request);
    });
    return {...header(teacherId),row:view(person,updated,bound.has(studentId))};
  }
  // Called only after the portal's manager-authentication check.
  async function manager(data,managerId) {
    if(!clean(managerId))fail('請使用管理者帳號。','permission-denied');
    const {action}=data;
    if(action==='list')return list();
    if(action==='detail'){
      const teacherId=clean(data.teacherId),studentId=clean(data.studentId);
      const s=(await cases.doc(key(teacherId,studentId)).get()).data();
      const person=s?.person||(await roster(teacherId)).find(p=>p.studentId===studentId&&p.teacherId===teacherId);
      if(!person)fail('找不到此學生。','not-found');
      return detail(person,s,clean(data.id));
    }
    if(!active())fail('上課證核對尚未開放。','failed-precondition');
    const id=clean(data.id),reason=clean(data.reason);
    if(!['approve','photo','reject'].includes(action)||!/^([a-f0-9]{64})-([a-f0-9]{64})$/.test(id)||data.confirmed!==true)
      fail('請先確認本次審核內容。');
    if(action!=='approve'&&(!reason||reason.length>500))fail('請填寫 500 字內的原因。');
    const ref=cases.doc(id.split('-')[0]);
    // Re-read the original six-month window, even when approval is on a later day.
    // A competing approval, a changed ledger or a changed roster requires a new review.
    const original=(await ref.get()).data();
    const submitted=original?.requests.find(r=>r.id===id);
    let guard;
    if(submitted?.kind==='report'){
      const {teacherId,studentId,reviewFrom,reviewThrough}=original;
      if(!liveTeacher(teacherId,policy)||action==='photo'||key(teacherId,studentId)!==ref.id||
        submitted.status!=='pending'||submitted.version!==data.version)conflict();
      if(action==='approve'){
        if(submitted.plan.warnings.length)fail('有待釐清的差異，請先查核或退回。','failed-precondition');
        const version=await readVersion();
        const [people,raw]=await Promise.all([roster(teacherId),history(teacherId,studentId,reviewFrom)]);
        const person=people.find(p=>p.teacherId===teacherId&&p.studentId===studentId);
        if(!person)denied();
        const h=scopeHistory(raw,person,original,{reviewFrom,reviewThrough});
        const fresh=correction.report({...submitted,confirmed:true},h,fail,raw);
        if(correction.historyKey(h,hash)!==submitted.historyKey||fresh.plan.warnings.length||
           !require('node:util').isDeepStrictEqual(fresh.plan,submitted.plan))conflict();
        guard={version,person,request:submitted,history:h,managerId};
      }
    }
    await db.runTransaction(async tx=>{
      const state=(await tx.get(ref)).data();
      const request=state?.requests.find(r=>r.id===id);
      if(!request||request.status!=='pending'||request.version!==data.version)conflict();
      if(request.kind==='report'){
        if(submitted?.kind!=='report'||original.version!==state.version||state.requests.length!==1||action==='photo')conflict();
        if(action==='approve'){
          if(!guard||!prepareCorrection)conflict();
          await prepareCorrection(tx,guard);
          state.checked=true;
          state.checkedAtText=nowText();
          state.checkedPeriodCount=guard.history.periods.length;
        }
      }else if(action!=='photo'){
        const payment=await preparePayment(tx,{action:action==='approve'?'approve':'release',
          teacherId:state.teacherId,studentId:state.studentId,periodId:request.periodId,
          subjectId:request.subjectId,requestId:id,amount:request.amount,paidDate:request.paidDate,managerId});
        payment.apply();
      }
      Object.assign(request,{status:{approve:'approved',photo:'photo',reject:'returned'}[action],
        reason:action==='approve'?'':reason,reviewedAtText:nowText(),reviewerId:managerId,version:request.version+1});
      if(action==='reject')state.checked=false;
      save(tx,ref,state,managerId,action,request);
    });
    return {ok:true};
  }
  return {teacher,manager,active};
}
module.exports={campaign,liveTeacher,approvedReport,teacherAccess,CASES,keyOf,statusOf,createPassReview,reviewWindow,scopeHistory};
