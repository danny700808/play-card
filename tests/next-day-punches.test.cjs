'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {database}=require('./helpers/security-fixtures.cjs');
const {createEmployeeAttendance}=require('../functions/employeeAttendance');
const date='2026-12-20',employeeId='e1',person={employeeId,name:'測試人員',identityType:'parttime',lineUserId:'U'+'a'.repeat(32)};
const shift={employeeId,date,startTime:'18:00',endTime:'21:00'};
const punch=(start)=>({employeeId,clockDate:date,actionName:start?'上班打卡':'下班打卡',clockTime:start?'17:58':'21:02'});
const time=(t='10:00',day='2026-12-21')=>new Date(day+'T'+t+':00+08:00');
function setup(extra={}){
 const f=database({'employees/doc1':person,'singleDaySchedules/s1':shift,'systemSettings/employeeAttendanceReminders':{enabled:true},...extra});
 let now=time();const api=createEmployeeAttendance({...f,now:()=>now});
 return {...f,...api,setTime:t=>{now=t;},queue:()=>[...f.rows].filter(([k])=>k.startsWith('notificationQueue/')).map(([,r])=>r)};
}
test('Taipei 10 AM, one LINE for yesterday, no backfill or other employee information',async()=>{
 const f=setup({'singleDaySchedules/past':{...shift,date:'2026-12-04'},'singleDaySchedules/future':{...shift,date:'2026-12-21'}});
 for(const at of [time('09:59'),time('10:05'),time('10:00','2026-12-20')]){
  assert.equal((await f.run({at})).queued,0);
 }
 const dry=await f.run({at:time(),dryRun:true});assert.equal(dry.nextDayPlanned,1);assert.equal(f.queue().length,0);
 const results=await Promise.all([f.run({at:time()}),f.run({at:time('10:01')})]);
 assert.equal(results[0].queued+results[1].queued,1);assert.equal(f.queue().length,1);
 const [r]=f.queue();assert.equal(r.channel,'line');assert.equal(r.emailFallbackEnabled,false);assert.equal(r.targetLineUserId,person.lineUserId);
 assert.match(r.lineText,/🍊 柚子樂器｜打卡提醒\n\n測試人員，你好！.*12\/20.*上班和下班.*18:00–21:00.*補打卡.*請假.*login.html/s);
 assert.doesNotMatch(r.lineText,/12\/04|曠職|扣薪/);assert.equal(await f.stillNeeded(r),true);
 f.setTime(time('10:05'));assert.equal(await f.stillNeeded(r),false);
});
test('single sides, pending corrections and a newly completed side are rechecked before delivery',async()=>{
 const f=setup();await f.run({at:time()});const [r]=f.queue();
 f.rows.set('clockRecords/c1',punch(true));
 assert.equal(await f.stillNeeded(r),true);assert.match(r.lineText,/沒查到下班的打卡/);assert.doesNotMatch(r.lineText,/上班和下班/);
 const correction={employeeId,requestKind:'missingClock',correctAction:'下班打卡',correctDate:date,status:'待審核'};
 f.rows.set('clockCorrections/c1',correction);assert.equal(await f.stillNeeded(r),false);
 correction.status='已駁回';assert.equal(await f.stillNeeded(r),true);
 f.rows.set('clockRecords/c2',punch(false));assert.equal(await f.stillNeeded(r),false);
 f.rows.delete('clockRecords/c1');assert.equal(await f.stillNeeded(r),true);assert.match(r.lineText,/沒查到上班的打卡/);
 f.rows.set('employees/other',{employeeId:'e2',lineUserId:person.lineUserId});assert.equal(await f.stillNeeded(r),false);
 f.rows.delete('employees/other');
 f.rows.get('employees/doc1').lineUserId='U'+'d'.repeat(32);assert.equal(await f.stillNeeded(r),false);
});
test('no shift, old shift, processed, nonemployees and disabled recipients are excluded',async()=>{
 const blocks=[{'singleDaySchedules/s1':{...shift,date:'2026-12-04'}},{'singleDaySchedules/s1':{...shift,enabled:false}},
  {'clockRecords/in':punch(true),'clockRecords/out':punch(false)},
  {'systemSettings/employeeAttendanceReminders':{enabled:false}},
  ...['已核准','待審核'].flatMap(status=>[
   {'leaveRequests/a':{employeeId,status,segments:[{date,allDay:true}]}},
   {'temporaryAttendanceRequests/t':{...shift,status}},
   {'clockCorrections/in':{employeeId,status,correctDate:date,correctAction:'上班打卡'},'clockCorrections/out':{employeeId,status,correctDate:date,correctAction:'下班打卡'}}
  ]),
  ...[{lineUserId:''},{lineUserId:'C'+'a'.repeat(32)},{lineNotifyEnabled:false},{identityType:'external'},{role:'manager'},{accountStatus:'disabled'}].map(patch=>({'employees/doc1':{...person,...patch}}))];
 for(const extra of blocks){const f=setup(extra);const result=await f.run({at:time()});assert.ok(result.ok);assert.equal(result.queued,0,JSON.stringify(extra));}
});
test('two shifts in one message, each request covers only the right boundary',async()=>{
 const f=setup({'singleDaySchedules/am':{...shift,startTime:'12:30',endTime:'16:00'},
  'temporaryAttendanceRequests/t':{employeeId,date,status:'待審核',startTime:'12:00',endTime:'14:00'},
  'leaveRequests/a':{employeeId,status:'待審核',segments:[{date,mode:'custom',startTime:'20:00',endTime:'21:00'}]}});
 assert.equal((await f.run({at:time()})).queued,1);
 assert.match(f.queue()[0].lineText,/12:30–16:00　缺下班打卡.*18:00–21:00　缺上班打卡/s);
});
test('first day of the year links the previous month and handles fixed schedules',async()=>{
 const f=setup({'employees/doc1':{...person,identityType:'staff'},'employeeSchedules/s':{employeeId,templateId:'t1',startDate:'2026-12-31',endDate:'2026-12-31'},
  'scheduleTemplates/t1':{templateId:'t1',days:[{dayKey:'thursday',dayLabel:'星期四',type:'標準打卡',startTime:'09:00',endTime:'16:30'}]}});
 const result=await f.run({at:time('10:00','2027-01-01')});assert.equal(result.queued,1,JSON.stringify(result));
 assert.match(f.queue()[0].lineText,/12\/31.*切換到上個月/s);
});
