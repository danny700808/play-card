'use strict';
// Class-card corrections are not cash receipts or teacher clock-ins.
const UNKNOWN='日期不詳',PAID='已繳・日期不詳',DUE='未繳';
const number=p=>Number(p.systemPeriodNo||p.periodNo);
const signed=r=>r.deducted!==false&&r.active!==false&&['attended','normal','checked_in','present','absent'].includes(r.status);
const keyOrder=(a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b),'en');
function historyKey(h,hash){
  const periods=h.periods.map(p=>[p.id,p.teacherId,p.studentId,p.subjectId,number(p),p.startDate,p.lessonCount,p.usedCount,
    p.expectedAmount,p.paidAmount,p.outstandingAmount,p.paymentState,!!p.passPaymentPending,
    (p.transactions||[]).map(t=>[t.date,t.type,t.amount]).sort(keyOrder)]).sort(keyOrder);
  const lessons=[...h.lessons,...(h.otherLessons||[])].filter(l=>signed(l)||l.correction)
    .map(l=>[l.id,l.periodId,l.date,l.startTime,l.subjectId,l.teacherId,l.status,l.lessonUnits,l.deducted]).sort(keyOrder);
  return hash(JSON.stringify([h.reviewFrom,h.reviewThrough,periods,lessons]));
}
function parseItem(item,through,fail){
  const {type,dates,unknown}=item||{};
  if(!['same','paper','missing','extra'].includes(type)||!Array.isArray(dates)||dates.length>2||![0,1,2].includes(unknown))
    fail('請重新選擇核對結果。');
  const n=dates.length+unknown;
  if((['same','paper'].includes(type)?n!==0:n<1||n>2) || dates.some(d=>typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d)||
      d.slice(0,4)!==through.slice(0,4)||d>through||!Number.isFinite(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d)||
      new Set(dates).size!==dates.length)fail('請核對筆數及日期，不能重複或晚於核對日。');
  return {type,dates:[...dates].sort(),unknown,n};
}
function report(data,history,fail,unfiltered=history){
  const fee=parseItem(data.fee,history.reviewThrough,fail),lesson=parseItem(data.lesson,history.reviewThrough,fail);
  const subjectId=typeof data.subjectId==='string'?data.subjectId.trim():'';
  const note=typeof data.note==='string'?data.note.trim():'';
  if(note.length>500||data.confirmed!==true)fail('請確認核對內容及 500 字內的補充說明。');
  const subjects=new Map([...history.periods,...(history.otherLessons||[])].map(p=>[p.subjectId,p.subjectName]));
  if(subjectId&&!subjects.has(subjectId)||!subjectId&&subjects.size&&(fee.type!=='same'||lesson.type!=='same'))
    fail('科目與上課證不符，請重新核對。');
  const subjectName=subjects.get(subjectId)||(!subjectId&&subjects.size?'全部科目':'上課證');
  const plan={changes:[],lessons:[],warnings:[]};
  const terms=history.periods.filter(p=>p.subjectId===subjectId&&subjectId).sort((a,b)=>number(a)-number(b));
  if(fee.n||lesson.n){
    if(!terms.length||terms.some((p,i)=>!p.id||p.id.includes('/')||!Number.isInteger(number(p))||number(p)<=0||
        number(p)!==number(terms[0])+i)||new Set(terms.map(p=>p.id)).size!==terms.length)
      plan.warnings.push('缺少可核對的完整期別，請教室先核實原上課證。');
    else {
      if(fee.n)fees(terms,fee,plan);
      if(lesson.n){
        // The input accepts a known day before the six-month window. Check
        // the private source rows before accepting it as a new lesson.
        const termIds=new Set(unfiltered.periods.filter(p=>p.studentId===terms[0].studentId&&
          p.teacherId===terms[0].teacherId&&p.subjectId===subjectId).map(p=>p.id));
        const duplicate=lesson.type==='missing'&&lesson.dates.some(date=>
          [...unfiltered.lessons,...(unfiltered.otherLessons||[])].some(l=>signed(l)&&l.date===date&&
            (!l.studentId||l.studentId===terms[0].studentId)&&
            (termIds.has(l.periodId)||(l.teacherId===terms[0].teacherId&&l.subjectId===subjectId))));
        if(duplicate)plan.warnings.push('這一天已有簽到，請確認是否為同日第二堂。');
        else attendance(terms,history,lesson,plan);
      }
    }
  }
  return {kind:'report',subjectId,subjectName,fee,lesson,note,plan};
}
function fees(terms,item,plan){
  const stamps=[];
  for(const p of terms){
    const due=p.outstandingAmount,paid=p.paidAmount,amount=p.expectedAmount;
    const tx=(p.transactions||[]).filter(t=>t.active!==false);
    if(p.passPaymentPending||['pending_review','checkout_pending','onsite_pending'].includes(p.paymentState))
      return plan.warnings.push('第 '+number(p)+' 期有款項待確認，請先核對收款。');
    if(!Number.isFinite(amount)||amount<=0||!((paid===amount&&due===0&&tx.length===1)||(paid===0&&due===amount&&!tx.length))||
      tx.some(t=>t.type==='refund'||t.status&&t.status!=='confirmed'||t.amount!==amount||!t.date))
      return plan.warnings.push('第 '+number(p)+' 期有分期、退款或日期金額不完整，請先核對帳務。');
    stamps.push(paid?tx[0].date:DUE);
  }
  const days=stamps.filter(d=>d!==DUE);
  if(days.some((d,i)=>i>0&&d<=days[i-1]))return plan.warnings.push('收費日期重複或順序不明，請先查核。');
  const after=stamps.slice();
  if(item.type==='missing'){
    let at=0;
    for(const day of [...Array(item.unknown).fill(PAID),...item.dates]){
      if(day!==PAID){
        if(days.includes(day))return plan.warnings.push('當日已有繳費紀錄，請核對後再送。');
        for(let i=at;i<after.length;i++)if(after[i]!==DUE&&after[i]<day)at=i+1;
      }
      const free=after.indexOf(DUE,at);
      if(free<0)return plan.warnings.push('沒有足夠的未繳期別可順延，請先核對期別。');
      after.copyWithin(at+1,at,free);after[at++]=day;
    }
  }else{
    // An extra stamp is removed from the card only, never from the cash ledger.
    const active=days.slice();
    for(const day of item.dates){
      const i=active.indexOf(day);
      if(i<0)return plan.warnings.push('查無可核對的收費日期，請退回確認。');
      active.splice(i,1);
    }
    if(active.length<item.unknown)return plan.warnings.push('已繳筆數不足，請核對原收費紀錄。');
    active.splice(0,item.unknown);
    for(let i=0;i<after.length;i++)if(after[i]!==DUE)after[i]=active.shift()||DUE;
  }
  terms.forEach((p,i)=>{
    if(after[i]!==stamps[i])plan.changes.push({id:p.id,number:number(p),amount:p.expectedAmount,before:stamps[i],after:after[i]});
  });
}
function attendance(terms,h,item,plan){
  const selected=new Set(terms.map(p=>p.id));
  const entries=h.lessons.filter(l=>selected.has(l.periodId)&&signed(l));
  if(entries.some(l=>l.correction||l.soloLesson||Number(l.lessonUnits||1)!==1||l.teacherId&&l.teacherId!==terms[0].teacherId)||
      h.lessons.some(l=>selected.has(l.periodId)&&l.status==='correction_pending')||
      (h.otherLessons||[]).some(l=>l.subjectId===terms[0].subjectId&&signed(l)))
    return plan.warnings.push('涉及跨期、特殊堂數或另有簽到待核對，請先查明原紀錄。');
  const slots=terms.map(p=>{
    const dates=entries.filter(l=>l.periodId===p.id).map(l=>l.date).sort();
    return {id:p.id,number:number(p),before:p.usedCount,capacity:p.lessonCount,dates,after:p.usedCount,added:[],removed:[]};
  });
  if(slots.some(s=>!Number.isInteger(s.before)||!Number.isInteger(s.capacity)||s.before<s.dates.length||s.before>s.capacity))
    return plan.warnings.push('現有堂數與簽到紀錄不符，請先核對。');
  const pending=[...Array(item.unknown).fill(UNKNOWN),...item.dates];
  for(const day of pending){
    const hits=entries.filter(r=>r.date===day);
    if(item.type==='extra'){
      const slot=day===UNKNOWN?slots.find(s=>s.after>s.dates.length)||slots.find(s=>s.after>0):
        hits.length===1&&slots.find(s=>s.id===hits[0].periodId);
      if(!slot||slot.after<=0)return plan.warnings.push('查無唯一可扣回的上課紀錄，請核對日期或堂數。');
      slot.after--;slot.removed.push(day);
    }else{
      if(hits.length)return plan.warnings.push('這一天已有簽到，請確認是否為同日第二堂。');
      let at=0;
      if(day!==UNKNOWN)terms.forEach((p,i)=>{if(p.startDate&&p.startDate<=day)at=i;});
      let carry=day;
      for(let i=at;i<slots.length&&carry;i++){
        const slot=slots[i];
        if(slot.after<slot.capacity){slot.after++;slot.added.push(carry);carry='';break;}
        const last=slot.dates.at(-1);
        if(last&&(carry===UNKNOWN||carry<last)){
          if(slot.dates.indexOf(last)!==slot.dates.length-1)return plan.warnings.push('同日有多堂，請先核對順延的堂次。');
          slot.removed.push(slot.dates.pop());slot.added.push(carry);carry=last;
        }
      }
      if(carry)return plan.warnings.push('可補登的堂數不足，請先核對下一期。');
    }
  }
  plan.lessons=slots.filter(s=>s.removed.length||s.added.length).map(({dates,...s})=>s);
}
// Reconcile a copy of the read model. Never create attendance or payroll records.
function applyCard(p,lessons,mark){
  if(!mark||mark.teacherId!==p.teacherId||mark.subjectId!==p.subjectId||mark.studentId!==p.studentId)return;
  if(mark.fee){
    const stamp=mark.fee.after;
    p.paidAmount=stamp===DUE?0:mark.fee.amount;
    p.outstandingAmount=stamp===DUE?mark.fee.amount:0;
    p.transactions=stamp===DUE?[]:[{date:stamp===PAID?'':stamp,type:'historical',amount:mark.fee.amount,passRestored:true}];
    if(stamp===DUE)p.passOfficeReview=true;
    if(stamp===PAID)p.passEarlierPayment=true;
  }
  if(!mark.lesson)return;
  p.passReordered=true;
  const {added,removed}=mark.lesson;
  for(const date of removed){
    if(date===UNKNOWN)continue;
    const i=lessons.findIndex(l=>l.periodId===p.id&&signed(l)&&l.date===date);
    if(i!==-1)lessons.splice(i,1);
  }
  for(const [i,date] of added.entries()){
    if(date===UNKNOWN)continue;
    if(!lessons.some(l=>l.periodId===p.id&&signed(l)&&l.date===date))
      lessons.push({id:'card-'+p.id+'-'+i,teacherId:p.teacherId,subjectId:p.subjectId,periodId:p.id,status:'attended',
        deducted:true,date,startTime:'',lessonUnits:1,passRestored:true});
  }
  const earlier=added.filter(d=>d===UNKNOWN).length-removed.filter(d=>d===UNKNOWN).length;
  if(earlier)p.passEarlierLessons=earlier;
}
// Use the same card projection for a pending manager preview and the
// official readback. The committed ledger already accounts for the delta.
function previewCard(history,request){
  const {changes,lessons:edits,warnings}=request.plan;
  if(warnings.length)return null;
  const rows=history.lessons.slice();
  const periods=history.periods.map(period=>{
    const fee=changes.find(c=>c.id===period.id),lesson=edits.find(c=>c.id===period.id);
    if(!fee&&!lesson)return period;
    const p={...period};
    if(lesson)p.usedCount=lesson.after;
    applyCard(p,rows,{studentId:p.studentId,teacherId:p.teacherId,subjectId:request.subjectId,fee,lesson});
    return p;
  });
  return {...history,periods,lessons:rows.sort((a,b)=>String(a.date).localeCompare(String(b.date))||
    String(a.startTime||'').localeCompare(String(b.startTime||'')))};
}
function familyCutoff(today){
  const [y,m,d]=today.split('-').map(Number);
  return new Date(Date.UTC(y,m-4,Math.min(d,new Date(Date.UTC(y,m-3,0)).getUTCDate()))).toISOString().slice(0,10);
}
function familyVisible(period,today,cutoff=familyCutoff(today)){
  if(period.outstandingAmount>0)return true;
  const payments=period.transactions||[];
  return payments.some(t=>t.type!=='refund'&&t.active!==false&&(!t.status||t.status==='confirmed')&&t.date>=cutoff&&t.date<=today)||
    (!payments.length&&period.startDate>=cutoff&&period.startDate<=today);
}
// The first outstanding term anchors a continuous run, even across a migration
// or a settled term. A different course must never inherit that earlier window.
function familyWindow(periods,lessons,today){
  const cutoff=familyCutoff(today);
  const recent=new Set(lessons.filter(l=>l.date>=cutoff&&l.date<=today&&signed(l)).map(l=>l.periodId));
  const groups=new Map(), visible=[];
  for(const p of periods){
    const key=JSON.stringify([p.studentId,p.teacherId,p.subjectId||p.subjectName]);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(p);
  }
  for(const terms of groups.values()){
    // systemPeriodNo may restart at 1 for migrated cards. Use ledger order,
    // falling back to dates if the old system supplied no period numbers.
    const numbered=terms.every(p=>Number(p.periodNo)>0);
    terms.sort((a,b)=>(numbered?Number(a.periodNo)-Number(b.periodNo):0)||
      String(a.startDate||'').localeCompare(String(b.startDate||''))||number(a)-number(b));
    let outstanding=false;
    for(const p of terms){
      if(p.outstandingAmount>0)outstanding=true;
      if(outstanding||recent.has(p.id)||familyVisible(p,today,cutoff))
        visible.push({...p,familyOrder:visible.length+1});
    }
  }
  return visible;
}
module.exports={historyKey,report,applyCard,previewCard,familyVisible,familyWindow,familyCutoff,UNKNOWN,PAID,DUE};
