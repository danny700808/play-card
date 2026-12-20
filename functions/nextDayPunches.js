'use strict';
const {clean,minutes,localDateKey}=require('./employeeAttendanceSchedule');
const {normalizeUser}=require('./employeeAuth');

// This is a single daily reminder, irrespective of the number of missing punches.
const DUE_HOUR='10:00:00+08:00',WINDOW=5*60000;
function dueFor(date){return Date.parse(date+'T'+DUE_HOUR)+86400000;}
function due(date,at){const age=at.getTime()-dueFor(date);return age>=0&&age<WINDOW;}
function canNotify(employee){
 const user=normalizeUser({collection:'employees',id:employee.__id,data:employee});
 return !user.isManagerAccount&&['staff','parttime'].includes(user.identityType)
  &&(!employee['LINE User ID']||clean(employee['LINE User ID'])===user.lineUserId)
  &&/^U[0-9a-f]{32}$/i.test(user.lineUserId)
  &&!['0','false','no','否','disabled','inactive'].includes(clean(employee.lineNotifyEnabled??employee['LINE 通知啟用']).toLowerCase())
  &&!['unbound','revoked','disabled','inactive','已解除','已停用'].includes(clean(employee.lineBindStatus).toLowerCase());
}
function hasRequest(rows,info,s,action){
 return rows.some(c=>{
  const status=clean(c.status||c['狀態']||c.approvalStatus||c['審核狀態']);
  if(!['待審核','待主管審核','待審','pending','已核准','approved'].includes(status)||c.attendanceSupersededByLeave)return false;
  const date=clean(c.correctDate||c['修正日期']||c.scheduleDate||c.date).slice(0,10).replaceAll('/','-');
  if(date!==info.date||clean(c.correctAction||c['修正動作']||c.actionName)!==action)return false;
  const key=clean(c.scheduleKey||c.effectiveSegmentKey||c.originalScheduleKey);
  if(key===s.scheduleKey||key===s.originalScheduleKey)return true;
  if(key)return false;
  if(c.scheduleStartTime&&c.scheduleEndTime)return minutes(c.scheduleStartTime)===minutes(s.startTime)&&minutes(c.scheduleEndTime)===minutes(s.endTime);
  return info.schedules.length===1;
 });
}
function plan(info,at,corrections=[]){
 if(!due(info.date,at))return null;
 const gaps=[];
 for(const s of info.schedules||[]){
  if(s.attendanceSatisfiedByTemporary||s.attendancePendingTemporary)continue;
  const missing=[];
  for(const start of [true,false]){
   if(start?s.hasClockIn:s.hasClockOut)continue;
   const label=start?'上班':'下班',boundary=minutes(start?s.startTime:s.endTime);
   if(!Number.isFinite(boundary))continue;
   if((info.pendingLeaveBlocks||[]).some(b=>b.start<=boundary&&b.end>=boundary))continue;
   if((info.temporaryAttendanceBlocks||[]).some(b=>start?b.start<=boundary&&b.end>boundary:b.start<boundary&&b.end>=boundary))continue;
   if(!hasRequest(corrections,info,s,label+'打卡'))missing.push(label);
  }
  if(missing.length)gaps.push({startTime:s.startTime,endTime:s.endTime,missing:missing.join('和')});
 }
 return gaps.length?{kind:'next-day',date:info.date,due:dueFor(info.date),scheduleKey:'daily',gaps}:null;
}
function notification(employee,plan,url){
 const title='🍊 柚子樂器｜打卡提醒',date=plan.date.slice(5).replace('-','/');
 const one=plan.gaps.length===1;
 const name=clean(employee.name||employee['姓名']);
 const lines=[(name?name+'，':'')+'你好！',
  '你昨天（'+date+'）有排班，'+(one?'目前還沒查到'+plan.gaps[0].missing+'的打卡紀錄。':'以下班段還有打卡紀錄需要確認。'),'',
  ...plan.gaps.map(g=>'🕒 '+(one?'排班時間　':'')+g.startTime+'–'+g.endTime+(one?'':'　缺'+g.missing+'打卡')),'',
  (localDateKey(new Date(plan.due)).slice(0,7)===plan.date.slice(0,7)
   ?'請到「我的工作台 → 出勤」，找到 '+date+' 的紀錄。'
   :'請到「我的工作台 → 出勤 → 打卡紀錄」，切換到上個月，找到 '+date+' 的紀錄。'),
  '有出勤請點「補打卡」，當天請假請點「請假」。如果班表有誤，請聯絡主管確認。謝謝你！','',url];
 const body=lines.join('\n');
 return {title,body,message:body,lineText:title+'\n\n'+body};
}
module.exports={canNotify,due,plan,notification};
