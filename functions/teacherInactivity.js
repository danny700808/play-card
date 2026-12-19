'use strict';

// Deployment switches are deliberately closed. No browser or request parameter
// can enable tracking, automatic suspension, or a payment prompt.
const policy=Object.freeze({
  prompts:false,automaticStops:false,tuitionPrompts:false,
  firstDays:21,repeatDays:7,stopDays:42
});
function days(from,to){
  const valid=x=>typeof x==='string' && /^\d{4}-\d{2}-\d{2}$/.test(x) &&
    Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10)===x;
  return valid(from)&&valid(to)?(Date.parse(to)-Date.parse(from))/86400000:null;
}

function classify({today,last,stopped,booked,resuming,decision,automatic},rules=policy){
  if(!rules.prompts)return null;
  const elapsed=days(last,today);
  if(elapsed===null||elapsed<rules.firstDays)return null;
  const sinceChoice=days(decision?.day,today);
  const kept=decision?.choice==='keep' && sinceChoice!==null && sinceChoice>=0;
  if(!stopped && (booked||resuming))return null;
  if(!stopped && kept && elapsed>=rules.stopDays && rules.automaticStops)return 'stop';
  if(sinceChoice!==null && sinceChoice>=0 && sinceChoice<rules.repeatDays)return null;
  if(stopped)return automatic?'autoStopped':'stopped';
  return elapsed>=rules.stopDays?'review':'irregular';
}

// The most recent actual class counts even if it was free. Do not use
// calendar placeholders, absence deductions, or the day the mode was changed.
function latestAttendance(rows,today){
  const last=new Map();
  for(const row of rows){
    if(row.active===false||row.status!=='attended'||!row.subjectId||!row.teacherId)continue;
    const age=days(row.date,today);
    if(age===null||age<0)continue;
    for(const id of row.studentIds){
      const key=JSON.stringify([row.teacherId,id,row.subjectId]);
      if(!last.has(key)||last.get(key)<row.date)last.set(key,row.date);
    }
  }
  return last;
}

async function handle(input,services,rules=policy){
  if(!rules.prompts)return {enabled:false,rows:[]};
  const {today,teacherId,courses,history,decisions}=await services.load();
  const dates=latestAttendance(history,today);
  const seen=new Set(),rows=[];
  let changed=false;
  for(const c of courses){
    if(c.teacherId!==teacherId||!c.studentId||!c.subjectId||!c.id||
       days(c.effectiveDate,today)===null||c.effectiveDate>today)continue;
    const identity=JSON.stringify([teacherId,c.studentId,c.subjectId]);
    if(seen.has(identity))continue;
    seen.add(identity);
    const last=dates.get(identity);
    if(!last)continue;
    const key=services.key([identity,c.id,c.revision,c.stopped,last]);
    const decision=decisions.get(key);
    const stage=classify({...c,last,today,decision},rules);
    if(!stage)continue;
    if(input.action){
      if(input.key!==key)continue;
      const choice=c.stopped?'acknowledge':'keep';
      if(input.action!==choice||stage==='stop')break;
      await services.remember({key,teacherId,day:today,choice});
      return {enabled:true,ok:true};
    }
    if(stage==='stop'){
      // Revalidate the exact course and the scheduling snapshot atomically.
      if(!await services.stop(c,last,key))continue;
      changed=true;
    }
    const stopped=c.stopped||stage==='stop';
    const fee=stopped&&rules.tuitionPrompts?await services.fee(c):null;
    if(c.stopped&&!c.automatic&&fee===0)continue;
    if(c.stopped&&c.automatic&&decision&&fee===0)continue;
    rows.push({key,id:stage==='stop'?c.stopId:c.id,studentId:c.studentId,subjectId:c.subjectId,
      name:c.name,subject:c.subject,last,days:days(last,today),stopped,fee,
      stage:stage==='stop'?'autoStopped':stage,canAutoStop:rules.automaticStops});
  }
  if(input.action)return {enabled:true,ok:false};
  return {enabled:true,changed,rows:rows.sort((a,b)=>b.days-a.days)};
}
module.exports={policy,days,classify,latestAttendance,handle};
