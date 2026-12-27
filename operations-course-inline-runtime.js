(function(){
  'use strict';

  var document=window.__YOUZI_COURSE_INLINE_DOCUMENT__||window.document;

  var FORMAL_CACHE_KEY='youzi.courseScheduler.formalCache.v1';
  var FORMAL_DB_NAME='youzi-course-scheduler';
  var FORMAL_DB_STORE='formalSnapshots';
  var FORMAL_DB_KEY='latest';
  var WORKSPACE_DB_KEY='workspace';
  var PIN_KEY='youzi.injiaoyun.preview.pin';
  var ROOM_ORDER_KEY='youzi.courseScheduler.roomOrder.v1';
  var FEE_ORDER_KEY='youzi.courseScheduler.feeOrder.v1';
  var GUZHENG_RESOURCE_ID='equipment:guzheng';
  var state=null,formalState=null,currentView='calendar',currentStudentId='',currentStudentSubject='',currentTeacherId='',studentTab='profile';
  var entityContext={type:'',id:''},policyRoomId='',loadingMigration=false,roomDragId='',roomDropSide='before',feeDragId='',feeDropSide='before';
  var workspaceSaveTimer=0,weekMode=false,weekAnchor='',scheduleDraftAfterStudent=null,scheduleDraftAfterTuition=null,permanentScheduleSource=null,returnToScheduleAfterStudent=false,operationRunning=false,embeddedMode=false;
  var teacherPayrollMonthRefreshes={},payrollEntryOnly=false;
  var workspaceLoadPromise=null,calendarBootstrapLoading=false;

  function $(id){return document.getElementById(id);}
  function qs(selector,root){return (root||document).querySelector(selector);}
  function $$(selector,root){return Array.from((root||document).querySelectorAll(selector));}
  function clean(value){return String(value==null?'':value).trim();}
  function numberOf(value){var n=Number(value);return Number.isFinite(n)?n:0;}
  function teacherShareRatio(value){var ratio=numberOf(value);return ratio>1&&ratio<=100?ratio/100:ratio;}
  function signedTeacherAdjustment(row){var type=clean(row&&row.type).toLowerCase(),amount=numberOf(row&&row.amount);return ['deduction','penalty','late_attendance_fee','attendance_cancellation_fee'].indexOf(type)>=0?-Math.abs(amount):amount;}
  function esc(value){return clean(value).replace(/[&<>'"]/g,function(ch){return {'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[ch];});}
  function uid(prefix){return (prefix||'id')+'_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8);}
  function pad(value){return String(value).padStart(2,'0');}
  function dateKey(value){var date=value instanceof Date?value:new Date(clean(value).slice(0,10)+'T12:00:00');if(!Number.isFinite(date.getTime()))return '';return date.getFullYear()+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate());}
  var taipeiDate=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'});
  function todayKey(){return taipeiDate.format(new Date());}
  function shiftDate(key,days){var d=new Date(key+'T12:00:00');d.setDate(d.getDate()+Number(days||0));return dateKey(d);}
  function zhDate(key){var d=new Date(key+'T12:00:00');return d.getFullYear()+' 年 '+(d.getMonth()+1)+' 月 '+d.getDate()+' 日';}
  function weekdayName(key){return ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'][new Date(key+'T12:00:00').getDay()];}
  function weekdayKey(key){return ['sun','mon','tue','wed','thu','fri','sat'][new Date(key+'T12:00:00').getDay()];}
  function defaultDailyHours(){return {sun:{closed:false,start:'10:00',end:'21:00'},mon:{closed:false,start:'12:30',end:'21:00'},tue:{closed:false,start:'12:30',end:'21:00'},wed:{closed:false,start:'12:30',end:'21:00'},thu:{closed:false,start:'12:30',end:'21:00'},fri:{closed:false,start:'12:30',end:'21:00'},sat:{closed:false,start:'10:00',end:'21:00'}};}
  function normalizeDailyHours(input){var defaults=defaultDailyHours(),source=input&&typeof input==='object'?input:{},result={};['sun','mon','tue','wed','thu','fri','sat'].forEach(function(day){var fallback=defaults[day],row=source[day]&&typeof source[day]==='object'?source[day]:{},start=clean(row.start)||fallback.start,end=clean(row.end)||fallback.end,startMin=timeToMin(start),endMin=timeToMin(end);startMin=Math.max(360,Math.min(1410,Math.round(startMin/30)*30));endMin=Math.max(startMin+30,Math.min(1440,Math.round(endMin/30)*30));result[day]={closed:row.closed===true,start:minToTime(startMin),end:endMin===1440?'24:00':minToTime(endMin)};});return result;}
  function overallScheduleRange(hours){var source=normalizeDailyHours(hours),open=Object.keys(source).map(function(day){return source[day];}).filter(function(row){return !row.closed;});if(!open.length)return {start:600,end:1260};return {start:Math.min.apply(null,open.map(function(row){return timeToMin(row.start);})),end:Math.max.apply(null,open.map(function(row){return timeToMin(row.end);}))};}
  function scheduleHoursForDate(date){var hours=normalizeDailyHours(state&&state.settings&&state.settings.dailyHours),row=hours[weekdayKey(date)]||defaultDailyHours()[weekdayKey(date)];return {closed:row.closed===true,start:timeToMin(row.start),end:timeToMin(row.end),startText:row.start,endText:row.end};}
  function timeToMin(value){var parts=clean(value||'00:00').split(':');return numberOf(parts[0])*60+numberOf(parts[1]);}
  function minToTime(value){value=((Number(value)%1440)+1440)%1440;return pad(Math.floor(value/60))+':'+pad(value%60);}
  function money(value){return '$'+numberOf(value).toLocaleString('zh-TW',{maximumFractionDigits:2});}
  function unique(values){return Array.from(new Set((values||[]).map(clean).filter(Boolean)));}
  function debounce(fn,wait){var timer;return function(){var args=arguments,that=this;clearTimeout(timer);timer=setTimeout(function(){fn.apply(that,args);},wait||250);};}
  function clone(value){return JSON.parse(JSON.stringify(value));}
  function sum(values){return values.reduce(function(total,value){return total+numberOf(value);},0);}
  function bySort(a,b){return numberOf(a.sort)-numberOf(b.sort)||clean(a.name).localeCompare(clean(b.name),'zh-Hant');}
  function chineseNameSort(a,b){return clean(a.name).localeCompare(clean(b.name),'zh-Hant-u-co-stroke');}
  function teacherSort(a,b){return (a.active===false?1:0)-(b.active===false?1:0)||chineseNameSort(a,b);}
  function readSavedOrder(key){try{var rows=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(rows)?rows:[];}catch(_){return [];}}
  function saveOrder(key,rows){try{localStorage.setItem(key,JSON.stringify(rows.map(function(row){return row.id;})));}catch(_){}}
  function applySavedOrder(rows,key){var order=readSavedOrder(key);if(!order.length)return rows;var rank={};order.forEach(function(id,index){rank[id]=index;});return rows.map(function(row,index){return Object.assign({},row,{sort:Object.prototype.hasOwnProperty.call(rank,row.id)?(rank[row.id]+1)*10:numberOf(row.sort)||10000+index});});}
  function urlOption(name){try{return clean(new URLSearchParams(window.location.search).get(name));}catch(_){return '';}}
  function requestedView(){var view=clean(window.__YOUZI_COURSE_INLINE_VIEW__)||urlOption('view');return ['calendar','students','teachers','settings'].indexOf(view)>=0?view:'calendar';}
  function requestPersistentStorage(){
    try{
      if(window.navigator&&window.navigator.storage&&typeof window.navigator.storage.persist==='function'){
        window.navigator.storage.persist().catch(function(){});
      }
    }catch(_){}
  }

  function subjectById(id){return state.subjects.find(function(row){return row.id===id;})||{};}
  function teacherById(id){return state.teachers.find(function(row){return row.id===id;})||{};}
  function roomById(id){return state.rooms.find(function(row){return row.id===id;})||{};}
  function studentById(id){return state.students.find(function(row){return row.id===id;})||{};}
  function eventStudentNames(event){
    event=event||{};
    var ids=Array.from(new Set((event.studentIds||[]).map(clean).filter(Boolean)));
    var snapshots=Array.isArray(event.studentNames)?event.studentNames:(event.studentNames?[event.studentNames]:[]);
    function parts(name){return clean(name).split(/[、，,－]/).map(clean).filter(Boolean);}
    var fallback=snapshots.reduce(function(all,name){return all.concat(parts(name));},[]);
    if(!ids.length)return Array.from(new Set(fallback));
    if(ids.length===1){var current=clean(studentById(ids[0]).name);return current?parts(current):Array.from(new Set(fallback));}
    var positional=snapshots.length===ids.length?snapshots:(fallback.length===ids.length?fallback:[]);
    return ids.reduce(function(all,id,index){
      // Student IDs identify people; a saved event label may contain an old spelling.
      var current=clean(studentById(id).name),name=current||clean(positional[index])||'未命名學生';
      return all.concat(parts(name));
    },[]);
  }
  function periodById(id){return state.tuitionPeriods.find(function(row){return row.id===id;})||{};}
  function feeById(id){return state.feePlans.find(function(row){return row.id===id;})||{};}
  function typeName(type){return {fixed:'固定課',single:'老師調課',rental:'教室租用',trial:'體驗課'}[type]||'課程';}
  function eventSharedResourceIds(event){
    event=event||{};
    var ids=unique((Array.isArray(event.resourceIds)?event.resourceIds:[]).concat(Array.isArray(event.sharedResourceIds)?event.sharedResourceIds:[])),subject=subjectById(event.subjectId);
    var marker=[
      event.useType,event.rentalUseType,event.purposeType,event.useName,event.purpose,event.title,
      event.subjectId,event.subjectName,subject.id,subject.name
    ].map(clean).join(' ').toLowerCase();
    if(/guzheng|古箏/.test(marker))ids.push(GUZHENG_RESOURCE_ID);
    return unique(ids);
  }
  function sharedResourceLabel(resourceId){return resourceId===GUZHENG_RESOURCE_ID?'古箏':'共用設備';}
  function normalizedStatus(status){
    var value=clean(status).toLowerCase();
    if(['attended','checkin','checked-in','已簽到','簽到'].indexOf(value)>=0)return 'attended';
    if(['leave','請假','已請假'].indexOf(value)>=0)return 'leave';
    if(['absent','absence','曠課','缺席'].indexOf(value)>=0)return 'absent';
    if(['cancel','cancelled','canceled','註銷','取消','停課'].indexOf(value)>=0)return 'cancelled';
    return 'scheduled';
  }
  function statusBadge(status){return {attended:'✓',leave:'假',absent:'曠',pending_conflict:'待'}[normalizedStatus(status)]||'';}
  function statusName(status){return {scheduled:'未簽到',attended:'已簽到',leave:'請假',absent:'曠課',cancelled:'註銷',pending_conflict:'待補排'}[normalizedStatus(status)];}
  function rentalRoleName(role){return {student:'學生／家長',teacher:'老師',renter:'一般租用者'}[clean(role)]||'租用者';}
  function rentalPaymentValue(status){return ['paid','received','已收款','已付款'].indexOf(clean(status).toLowerCase())>=0?'paid':'unpaid';}
  function rentalPaymentName(status){status=clean(status).toLowerCase();if(['paid','received','已收款','已付款'].indexOf(status)>=0)return '已收款';if(['refunded','退款'].indexOf(status)>=0)return '已退款';return status==='onsite_unpaid'?'現場未收款':'未收款';}
  function rentalStatusName(event){if(event&&event.active===false||normalizedStatus(event&&event.status)==='cancelled')return '已取消';if(['completed','attended','finished'].indexOf(clean(event&&event.status).toLowerCase())>=0)return '已完成';return '預約成立';}
  function isNonOccupyingEvent(event){var status=normalizedStatus(event&&event.status);return status==='leave'||status==='cancelled'||status==='pending_conflict';}
  function hiddenEventStatus(status){var value=clean(status).toLowerCase();return ['cancel','cancelled','canceled','suspended','stopped','inactive','取消','停課'].indexOf(value)>=0;}
  function isHiddenEvent(event){return hiddenEventStatus(event&&event.status);}
  function periodRefunded(period){return sum((period.transactions||[]).filter(function(row){return row.type==='refund';}).map(function(row){return row.amount;}));}
  function periodPaid(period){var actual=sum((period.transactions||[]).map(function(row){return row.type==='refund'?-numberOf(row.amount):numberOf(row.amount);}));return period.passPayment&&period.passPayment.status==='approved'?Math.max(actual,numberOf(period.passPayment.amount)):actual;}
  function periodNetExpectedAmount(period){var expected=Math.max(0,numberOf(period&&period.expectedAmount)),discount=Math.max(0,numberOf(period&&period.discount)),discountType=clean(period&&(period.discountType||period.planSnapshot&&period.planSnapshot.discountType)).toLowerCase();if(['ratio','amount'].indexOf(discountType)<0)discountType=discount>0&&discount<=1?'ratio':'amount';var discountAmount=discountType==='ratio'?expected*Math.min(1,discount):discount;return Math.max(0,expected-discountAmount);}
  function periodBalance(period){return Math.max(0,periodNetExpectedAmount(period)-periodRefunded(period)-periodPaid(period));}
  function regularTuitionPeriod(period){
    return period&&period.soloBaseExpectedAmount!=null?Object.assign({},period,{
      expectedAmount:period.soloBaseExpectedAmount,discount:period.soloBaseDiscount,discountType:period.soloBaseDiscountType
    }):period;
  }
  function lessonFeeForPeriod(period,row){
    if(row&&row.soloLesson)return numberOf(row.soloLesson.amount);
    return period.id&&numberOf(period.lessonCount)>0?periodNetExpectedAmount(regularTuitionPeriod(period))/numberOf(period.lessonCount):0;
  }
  function periodRemaining(period){return Math.max(0,numberOf(period.lessonCount)-numberOf(period.voidedLessonCount)-numberOf(period.usedCount));}
  function activeRooms(){return sortedRooms(state.rooms.filter(function(row){return row.active!==false;}),sharedRoomIds);}
  function activeSubjects(){return state.subjects.filter(function(row){return row.active!==false;}).sort(bySort);}
  function subjectNeedsPricing(row){var status=clean(row&&row.pricingStatus).toLowerCase();return row&&['configured','complete'].indexOf(status)<0&&!state.feePlans.some(function(plan){return plan.subjectId===row.id&&plan.active!==false&&plan.listed!==false;});}
  function configurableSubjects(){return state.subjects.filter(function(row){return row.active!==false||subjectNeedsPricing(row);}).sort(bySort);}
  function roomKindOf(room){var explicit=clean(room&&room.roomKind).toLowerCase(),name=clean(room&&room.name);if(['normal','video','holding'].indexOf(explicit)>=0)return explicit;if(/不定時/.test(name))return 'holding';if(/視訊/.test(name))return 'video';return 'normal';}
  function defaultRentalFeeForRoom(room){return /團練室|展演空間|平台鋼琴|5號鋼琴|五號鋼琴/.test(clean(room&&room.name))?200:100;}
  function applyBusinessRoomDefaults(room){
    if(room.businessPolicyVersion===2)return room;
    var explicitRules=numberOf(room.roomRulesVersion)===1,kind=roomKindOf(room),policies=room.policies&&typeof room.policies==='object'?room.policies:{};
    ['sun','mon','tue','wed','thu','fri','sat'].forEach(function(day){
      if(!policies[day])policies[day]={};
      for(var minute=600;minute<1260;minute+=30){
        var time=minToTime(minute),closed=false,existing=explicitRules&&Object.prototype.hasOwnProperty.call(policies[day],time)?policies[day][time]:null;
        if(!existing)policies[day][time]={blockSchedule:closed,blockRental:closed||kind!=='normal',subjectIds:[]};
      }
    });
    room.policies=policies;
    room.roomKind=kind;
    if(!explicitRules||typeof room.rentable!=='boolean')room.rentable=kind==='normal';
    if(!explicitRules||typeof room.teacherSchedulable!=='boolean')room.teacherSchedulable=true;
    if(!explicitRules)room.rentalFee=defaultRentalFeeForRoom(room);
    room.businessPolicyVersion=2;
    return room;
  }

  function defaultState(){
    var today=todayKey();
    var rooms=[
      {id:'r1',name:'團練室（傳統鼓）',publicName:'團練室',note:'租 200 元',rentalFee:200,sort:1,active:true,policies:{}},
      {id:'r2',name:'展演空間（電子鼓）',publicName:'展演空間',note:'租 200 元',rentalFee:200,sort:2,active:true,policies:{}},
      {id:'r3',name:'鼓教室（電子鼓）',publicName:'鼓教室',note:'租 100 元',rentalFee:100,sort:3,active:true,policies:{}},
      {id:'r4',name:'5號鋼琴＆表演教室',publicName:'5號教室',note:'租 200 元',rentalFee:200,sort:4,active:true,policies:{}},
      {id:'r5',name:'YAMAHA 平台鋼琴教室',publicName:'平台鋼琴教室',note:'租 200 元',rentalFee:200,sort:5,active:true,policies:{}},
      {id:'r6',name:'YAMAHA 直立鋼琴教室',publicName:'直立鋼琴教室',note:'租 100 元',rentalFee:100,sort:6,active:true,policies:{}},
      {id:'r7',name:'KAWAI 直立鋼琴教室',publicName:'KAWAI 教室',note:'租 100 元',rentalFee:100,sort:7,active:true,policies:{}},
      {id:'r8',name:'吉他教室',publicName:'吉他教室',note:'租 100 元',rentalFee:100,sort:8,active:true,policies:{}},
      {id:'r9',name:'錄音室',publicName:'錄音室',note:'租 100 元',rentalFee:100,sort:9,active:true,policies:{}}
    ];
    var subjects=['木吉他','鋼琴','電吉他','烏克麗麗','爵士鼓','小提琴','國樂','長笛'].map(function(name,index){return {id:'sub'+(index+1),name:name,sort:index+1,active:true};});
    var teachers=[
      {id:'t1',name:'陳老師',phone:'0922-000-001',subjectIds:['sub1','sub3','sub4'],reward:210,deduction:0,note:'',active:true},
      {id:'t2',name:'林老師',phone:'0922-000-002',subjectIds:['sub2'],reward:0,deduction:50,note:'',active:true},
      {id:'t3',name:'張老師',phone:'0922-000-003',subjectIds:['sub5'],reward:96,deduction:0,note:'',active:true},
      {id:'t4',name:'楊老師',phone:'0922-000-004',subjectIds:['sub2','sub6'],reward:0,deduction:0,note:'',active:true}
    ];
    var feePlans=[
      {id:'fp1',subjectId:'sub1',sort:1,name:'外聘（6/4）2800',amount:2800,lessonCount:4,splitType:'ratio',splitValue:.6,leaveNoDeduct:true,expiryDays:0,active:true,listed:true},
      {id:'fp2',subjectId:'sub1',sort:2,name:'外聘（7/3）3200',amount:3200,lessonCount:4,splitType:'ratio',splitValue:.7,leaveNoDeduct:true,expiryDays:0,active:true,listed:true},
      {id:'fp3',subjectId:'sub2',sort:1,name:'每期 2800',amount:2800,lessonCount:4,splitType:'ratio',splitValue:.6,leaveNoDeduct:true,expiryDays:0,active:true,listed:true},
      {id:'fp4',subjectId:'sub2',sort:2,name:'每期 3200',amount:3200,lessonCount:4,splitType:'ratio',splitValue:.6,leaveNoDeduct:true,expiryDays:0,active:true,listed:true},
      {id:'fp5',subjectId:'sub5',sort:1,name:'每期 2400',amount:2400,lessonCount:4,splitType:'ratio',splitValue:.6,leaveNoDeduct:false,expiryDays:0,active:true,listed:true},
      {id:'fp6',subjectId:'sub6',sort:1,name:'外聘（7/3）3600',amount:3600,lessonCount:4,splitType:'ratio',splitValue:.7,leaveNoDeduct:true,expiryDays:0,active:true,listed:true}
    ];
    var students=[
      {id:'s1',name:'示範學生 A',phone:'0917-000-001',line:true,note:'固定週三',active:true},
      {id:'s2',name:'示範學生 B',phone:'0917-000-002',line:false,note:'',active:true},
      {id:'s3',name:'示範學生 C',phone:'0917-000-003',line:true,note:'',active:true},
      {id:'s4',name:'示範學生 D',phone:'0917-000-004',line:null,note:'',active:true},
      {id:'s5',name:'示範學生 E',phone:'0917-000-005',line:true,note:'',active:true},
      {id:'s6',name:'示範學生 F',phone:'0917-000-006',line:false,note:'',active:true}
    ];
    var tuitionPeriods=[
      {id:'p1',studentId:'s1',subjectId:'sub2',teacherId:'t2',planId:'fp3',periodNo:1,startDate:shiftDate(today,-21),expiryDate:'',lessonCount:4,usedCount:3,expectedAmount:2800,discount:0,status:'active',note:'',planSnapshot:clone(feePlans[2]),transactions:[{id:'tx1',type:'payment',date:shiftDate(today,-25),amount:2800,method:'現金',note:''}]},
      {id:'p2',studentId:'s2',subjectId:'sub1',teacherId:'t1',planId:'fp1',periodNo:1,startDate:shiftDate(today,-14),expiryDate:'',lessonCount:4,usedCount:2,expectedAmount:2800,discount:0,status:'active',note:'',planSnapshot:clone(feePlans[0]),transactions:[{id:'tx2',type:'payment',date:shiftDate(today,-15),amount:2000,method:'轉帳',note:'尚欠 800'}]},
      {id:'p3',studentId:'s3',subjectId:'sub5',teacherId:'t3',planId:'fp5',periodNo:1,startDate:shiftDate(today,-28),expiryDate:'',lessonCount:4,usedCount:4,expectedAmount:2400,discount:0,status:'completed',note:'',planSnapshot:clone(feePlans[4]),transactions:[{id:'tx3',type:'payment',date:shiftDate(today,-30),amount:2400,method:'店面營收',note:''}]},
      {id:'p4',studentId:'s3',subjectId:'sub5',teacherId:'t3',planId:'fp5',periodNo:2,startDate:today,expiryDate:'',lessonCount:4,usedCount:1,expectedAmount:2400,discount:0,status:'active',note:'',planSnapshot:clone(feePlans[4]),transactions:[]},
      {id:'p5',studentId:'s4',subjectId:'sub6',teacherId:'t4',planId:'fp6',periodNo:1,startDate:shiftDate(today,-7),expiryDate:'',lessonCount:4,usedCount:1,expectedAmount:3600,discount:200,status:'active',note:'折扣 200',planSnapshot:clone(feePlans[5]),transactions:[{id:'tx5',type:'payment',date:shiftDate(today,-8),amount:3400,method:'刷卡',note:''}]},
      {id:'p6',studentId:'s5',subjectId:'sub2',teacherId:'t2',planId:'fp4',periodNo:1,startDate:today,expiryDate:'',lessonCount:4,usedCount:0,expectedAmount:3200,discount:0,status:'active',note:'',planSnapshot:clone(feePlans[3]),transactions:[]}
    ];
    var events=[],attendance=[];
    function addWeekly(base){
      [-21,-14,-7,0,7,14,21,28].forEach(function(offset,index){
        var id=base.id+'_'+offset,date=shiftDate(today,offset),status=offset<0?'attended':(offset===0?(base.todayStatus||'scheduled'):'scheduled');
        events.push(Object.assign({},base,{id:id,date:date,status:status,seriesId:base.id,frequency:'weekly'}));
        if(offset<0||status!=='scheduled')attendance.push({id:'att_'+id,eventId:id,studentId:base.studentIds[0],periodId:base.tuitionPeriodId,status:status,date:date,lessonNo:index+1,teacherId:base.teacherId,deducted:status==='attended'||status==='absent'});
      });
    }
    addWeekly({id:'ser1',roomId:'r2',start:'14:00',duration:60,type:'fixed',studentIds:['s1'],teacherId:'t2',subjectId:'sub2',tuitionPeriodId:'p1',note:'固定課程',todayStatus:'scheduled'});
    addWeekly({id:'ser2',roomId:'r8',start:'15:00',duration:60,type:'fixed',studentIds:['s2'],teacherId:'t1',subjectId:'sub1',tuitionPeriodId:'p2',note:'',todayStatus:'scheduled'});
    addWeekly({id:'ser3',roomId:'r3',start:'17:00',duration:60,type:'fixed',studentIds:['s3'],teacherId:'t3',subjectId:'sub5',tuitionPeriodId:'p4',note:'鼓課',todayStatus:'attended'});
    addWeekly({id:'ser4',roomId:'r6',start:'16:00',duration:60,type:'fixed',studentIds:['s5'],teacherId:'t2',subjectId:'sub2',tuitionPeriodId:'p6',note:'',todayStatus:'leave'});
    events.push({id:'rent1',seriesId:'',date:today,roomId:'r1',start:'13:00',duration:300,type:'rental',frequency:'once',studentIds:[],teacherId:'',subjectId:'',tuitionPeriodId:'',clientName:'示範租用客戶',rentalFee:1000,note:'團練空間租用',status:'scheduled'});
    events.push({id:'single1',seriesId:'ser4',date:today,roomId:'r5',start:'18:00',duration:60,type:'single',frequency:'once',studentIds:['s4'],teacherId:'t4',subjectId:'sub6',tuitionPeriodId:'p5',note:'由原時段調課',status:'scheduled',movedFrom:shiftDate(today,-1)});
    events.push({id:'trial1',seriesId:'',date:today,roomId:'r4',start:'19:00',duration:60,type:'trial',frequency:'once',studentIds:['s6'],teacherId:'t3',subjectId:'sub5',tuitionPeriodId:'',note:'第一次體驗',status:'scheduled'});
    return {version:3,currentDate:today,settings:{startHour:10,endHour:21,interval:30,defaultLessons:4,dailyHours:defaultDailyHours(),dailyHoursVersion:1},rooms:rooms,subjects:subjects,teachers:teachers,feePlans:feePlans,students:students,tuitionPeriods:tuitionPeriods,events:events,attendance:attendance,leaveReasons:[{id:'lr1',name:'生病',sort:1,active:true},{id:'lr2',name:'出遊',sort:2,active:true},{id:'lr3',name:'其他',sort:3,active:true}],teacherPayroll:[],teacherAdjustments:[],clipboard:null,readOnly:false,dataMode:'demo',dataMeta:{}};
  }

  function normalizeState(input){
    var fallback=defaultState(),next=input&&typeof input==='object'?input:{};
    next.version=3;next.currentDate=dateKey(next.currentDate)||todayKey();
    next.settings=Object.assign({startHour:10,endHour:21,interval:30,defaultLessons:4,dailyHours:defaultDailyHours()},next.settings||{});next.settings.interval=30;next.settings.dailyHours=normalizeDailyHours(next.settings.dailyHours);next.settings.dailyHoursVersion=1;var normalizedRange=overallScheduleRange(next.settings.dailyHours);next.settings.startHour=Math.floor(normalizedRange.start/60);next.settings.endHour=Math.ceil(normalizedRange.end/60);next.settings.businessHoursVersion=2;
    ['rooms','subjects','teachers','feePlans','students','tuitionPeriods','events','recurringRules','attendance','leaveReasons','teacherAdjustments'].forEach(function(key){if(!Array.isArray(next[key]))next[key]=[];});
    next.rooms=applySavedOrder(next.rooms.map(function(row,index){return applyBusinessRoomDefaults(Object.assign({id:uid('room'),name:'教室 '+(index+1),note:'',rentalFee:0,sort:index+1,active:true,allowedSubjectIds:[],policies:{}},row,{allowedSubjectIds:Array.isArray(row.allowedSubjectIds)?row.allowedSubjectIds:[],policies:row.policies&&typeof row.policies==='object'?row.policies:{}}));}),ROOM_ORDER_KEY);
    next.subjects=next.subjects.map(function(row,index){return typeof row==='string'?{id:'import_sub_'+index,name:row,sort:index+1,active:true}:Object.assign({id:uid('subject'),name:'未命名科目',sort:index+1,active:true},row);});
    next.teachers=next.teachers.map(function(row){return Object.assign({id:uid('teacher'),name:'未命名老師',phone:'',subjectIds:[],reward:0,deduction:0,note:'',active:true},row,{subjectIds:Array.isArray(row.subjectIds)?row.subjectIds:[]});});
    next.feePlans=applySavedOrder(next.feePlans.map(function(row,index){return Object.assign({id:uid('fee'),subjectId:'',name:'未命名方案',sort:index+1,amount:0,lessonCount:4,splitType:'ratio',splitValue:0,leaveNoDeduct:true,expiryDays:0,active:true,listed:true},row);}),FEE_ORDER_KEY);
    next.students=next.students.map(function(row){return Object.assign({id:uid('student'),name:'未命名學生',phone:'',line:null,note:'',active:true},row);});
    next.tuitionPeriods=next.tuitionPeriods.map(function(row){return Object.assign({id:uid('period'),studentId:'',subjectId:'',teacherId:'',planId:'',periodNo:1,startDate:'',expiryDate:'',lessonCount:4,usedCount:0,voidedLessonCount:0,expectedAmount:0,discount:0,status:'active',note:'',transactions:[],lessonAdjustments:[],planSnapshot:{}},row,{transactions:Array.isArray(row.transactions)?row.transactions:[],lessonAdjustments:Array.isArray(row.lessonAdjustments)?row.lessonAdjustments:[]});});
    next.events=next.events.map(function(row){return Object.assign({id:uid('event'),seriesId:'',date:next.currentDate,roomId:'',start:'',duration:60,type:'fixed',frequency:'once',studentIds:[],teacherId:'',subjectId:'',tuitionPeriodId:'',specialLesson:false,specialLessonPrice:0,specialTeacherPay:0,teacherPayAdjustment:0,teacherPayAdjustmentReason:'',clientName:'',rentalFee:0,note:'',status:'scheduled'},row,{start:clean(row.start),studentIds:Array.isArray(row.studentIds)?row.studentIds:[]});}).filter(function(row){return row.start&&row.roomId&&row.date;});
    next.recurringRules=next.recurringRules.map(function(row){return Object.assign({id:uid('rule'),startDate:next.currentDate,endDate:'',intervalWeeks:1,roomId:'',start:'',duration:60,type:'fixed',studentIds:[],teacherId:'',subjectId:'',tuitionPeriodId:'',note:'',active:true},row,{startDate:dateKey(row.startDate)||next.currentDate,endDate:dateKey(row.endDate),intervalWeeks:numberOf(row.intervalWeeks)===2?2:1,start:clean(row.start),studentIds:Array.isArray(row.studentIds)?row.studentIds:[]});}).filter(function(row){return row.start&&row.roomId&&row.startDate;});
    next.readOnly=next.readOnly===true;
    if(next.dataMode==='sandbox')next.readOnly=false;
    else next.dataMode=next.readOnly?(next.dataMode==='review'?'review':'migration'):(next.dataMode||'demo');
    next.dataMeta=next.dataMeta||{};next.sandboxMeta=next.sandboxMeta&&typeof next.sandboxMeta==='object'?next.sandboxMeta:{};next.clipboard=null;
    if(!next.rooms.length)next.rooms=fallback.rooms;if(!next.subjects.length)next.subjects=fallback.subjects;
    return next;
  }

  function readLocalState(key){try{var saved=JSON.parse(localStorage.getItem(key)||'null');if(saved&&saved.version===3)return normalizeState(saved);}catch(_){}return null;}
  function openFormalDatabase(){
    return new Promise(function(resolve,reject){
      if(!window.indexedDB){reject(new Error('IndexedDB unavailable'));return;}
      var request=window.indexedDB.open(FORMAL_DB_NAME,1);
      request.onupgradeneeded=function(){var db=request.result;if(!db.objectStoreNames.contains(FORMAL_DB_STORE))db.createObjectStore(FORMAL_DB_STORE);};
      request.onsuccess=function(){resolve(request.result);};
      request.onerror=function(){reject(request.error||new Error('IndexedDB open failed'));};
    });
  }
  async function readDatabaseSnapshot(key){
    try{
      var db=await openFormalDatabase();
      return await new Promise(function(resolve,reject){
        var transaction=db.transaction(FORMAL_DB_STORE,'readonly'),request=transaction.objectStore(FORMAL_DB_STORE).get(key);
        request.onsuccess=function(){resolve(request.result||null);};
        request.onerror=function(){reject(request.error||new Error('IndexedDB read failed'));};
        transaction.oncomplete=function(){db.close();};
      });
    }catch(_){return null;}
  }
  async function storeDatabaseSnapshot(key,source){
    try{
      var db=await openFormalDatabase();
      await new Promise(function(resolve,reject){
        var transaction=db.transaction(FORMAL_DB_STORE,'readwrite');
        transaction.objectStore(FORMAL_DB_STORE).put(source,key);
        transaction.oncomplete=resolve;
        transaction.onerror=function(){reject(transaction.error||new Error('IndexedDB write failed'));};
        transaction.onabort=function(){reject(transaction.error||new Error('IndexedDB write aborted'));};
      });
      db.close();requestPersistentStorage();return true;
    }catch(_){return false;}
  }
  function readFormalDatabase(){return readDatabaseSnapshot(FORMAL_DB_KEY);}
  function storeFormalDatabase(source){return storeDatabaseSnapshot(FORMAL_DB_KEY,source);}
  function readWorkspaceDatabase(){return readDatabaseSnapshot(WORKSPACE_DB_KEY);}
  function storeWorkspaceDatabase(source){return storeDatabaseSnapshot(WORKSPACE_DB_KEY,source);}
  async function storeSynchronizedDatabases(formal,workspace){
    try{
      var db=await openFormalDatabase();
      await new Promise(function(resolve,reject){
        var transaction=db.transaction(FORMAL_DB_STORE,'readwrite'),store=transaction.objectStore(FORMAL_DB_STORE);
        store.put(formal,FORMAL_DB_KEY);
        store.put(workspace,WORKSPACE_DB_KEY);
        transaction.oncomplete=resolve;
        transaction.onerror=function(){reject(transaction.error||new Error('IndexedDB synchronized write failed'));};
        transaction.onabort=function(){reject(transaction.error||new Error('IndexedDB synchronized write aborted'));};
      });
      db.close();requestPersistentStorage();return true;
    }catch(_){return false;}
  }
  function storeFormalCache(source){
    try{localStorage.setItem(FORMAL_CACHE_KEY,JSON.stringify(source));return true;}
    catch(_){try{localStorage.removeItem(FORMAL_CACHE_KEY);}catch(__){}return false;}
  }
  function loadFormalCache(){var cached=readLocalState(FORMAL_CACHE_KEY);if(cached){cached.readOnly=true;cached.dataMode=cached.dataMode==='review'?'review':'migration';formalState=cached;}return cached;}
  // Snapshots carry their own date for data normalization, never for a new visit.
  var calendarDay='';
  function selectCalendarToday(){
    calendarDay=todayKey();
    state.currentDate=calendarDay;
    weekAnchor=calendarDay;
    if(weekMode)setWeekMode(false);
  }
  function watchCalendarDay(){
    var timer;
    function wake(event){
      window.clearTimeout(timer);
      var today=todayKey();
      var midnight=Date.parse(today+'T00:00:00+08:00')+86400000;
      timer=window.setTimeout(wake,Math.max(100,midnight-Date.now()+50));
      if(document.hidden||!document.body.isConnected||currentView!=='calendar')return;
      // A same-day tab switch should not interrupt a deliberate date lookup.
      if(today===calendarDay&&!(event&&event.persisted))return;
      selectCalendarToday();
      renderCalendar();
    }
    document.addEventListener('visibilitychange',wake);
    window.addEventListener('focus',wake);
    window.addEventListener('pageshow',wake);
    wake();
  }

  function loadInitialState(){
    var inlineState=window.__YOUZI_COURSE_INLINE_BOOTSTRAP_STATE__;
    if(inlineState&&inlineState.version===3){var prepared=normalizeState(clone(inlineState));prepared.readOnly=false;prepared.dataMode='sandbox';return prepared;}
    var cached=requestedView()==='students'?null:loadFormalCache();
    if(cached)return cached;
    var starter=defaultState();starter.rooms=[];starter.subjects=[];starter.teachers=[];starter.feePlans=[];starter.students=[];starter.tuitionPeriods=[];starter.events=[];starter.attendance=[];starter.teacherPayroll=[];starter.teacherAdjustments=[];starter.readOnly=true;starter.dataMode='empty';return normalizeState(starter);
  }
  function isReadOnly(){return state&&state.readOnly===true;}
  function isSandbox(){return state&&state.dataMode==='sandbox'&&!isReadOnly();}
  function sandboxRunId(source){return clean((((source||{}).dataMeta||{}).runId)||(((source||{}).sandboxMeta||{}).baselineRunId));}
  function scheduleWorkspaceSave(){
    if(!isSandbox())return;
    clearTimeout(workspaceSaveTimer);
    workspaceSaveTimer=setTimeout(async function(){
      if(!isSandbox()||calendarPartial())return;
      var saved=await storeWorkspaceDatabase(state);
      if($('saveState'))$('saveState').textContent=saved?'本機暫存已完成':'本機暫存失敗・請勿關閉此頁';
    },650);
  }
  function save(message){
    if(isSandbox()){
      if(!state.sandboxMeta||typeof state.sandboxMeta!=='object')state.sandboxMeta={};
      state.sandboxMeta.updatedAt=new Date().toISOString();
      scheduleWorkspaceSave();
    }
    $('saveState').textContent=calendarPartial()?'課表已更新，點選課程查看明細':isReadOnly()?'正在開啟資料':'正在保存本機暫存';
  }
  function writable(action){if(isSandbox())return true;toast('資料尚未載入',(action||'這項操作')+'要等同步資料開啟後才能使用。','error');return false;}
  function toast(title,message,type){var node=document.createElement('div');node.className='toast'+(type==='error'?' error':'');node.innerHTML='<b>'+esc(title)+'</b><span>'+esc(message||'')+'</span>';$('toastStack').appendChild(node);setTimeout(function(){node.remove();},4000);}
  function operationButton(button,busy,label){
    if(!button)return;if(busy){button.dataset.originalText=button.textContent;button.disabled=true;button.classList.add('busy');button.innerHTML='<span>'+esc(label||'正在處理')+'</span>';}
    else{button.disabled=false;button.classList.remove('busy');button.textContent=button.dataset.originalText||label||'完成';delete button.dataset.originalText;}
  }
  function runUiOperation(label,button,work){
    if(operationRunning)return false;operationRunning=true;operationButton(button,true,label);$('operationProgressText').textContent=label;$('operationProgress').classList.remove('hidden');
    async function execute(){if(attendanceUpdater)attendanceUpdater.invalidate();try{await window.YouziCoursePreviewData.timeOperationClient('desktop_action','save_and_render',work);}catch(error){toast(error&&error.saved?'已儲存，畫面待更新':'操作失敗',clean(error&&error.message||error),'error');if(error&&error.saved)showSavedRefreshRetry(error.refreshOptions);}finally{if(attendanceUpdater)attendanceUpdater.invalidate();operationRunning=false;$('operationProgress').classList.add('hidden');operationButton(button,false);}}
    if(window.__YOUZI_COURSE_SCHEDULER_TEST__===true)execute();else setTimeout(execute,60);
    return true;
  }
  function openModal(id){$(id).classList.add('open');document.body.style.overflow='hidden';}
  function closeModal(id){$(id).classList.remove('open');if(!document.querySelector('.modal-backdrop.open'))document.body.style.overflow='';if(id==='tuitionModal'&&scheduleDraftAfterTuition){var draft=scheduleDraftAfterTuition;scheduleDraftAfterTuition=null;openSchedule({draft:draft});}}

  function updateModeUI(){
    var empty=state.dataMode==='empty';
    $('dataModePanel').hidden=true;
    $('dataModePanel').style.display='none';
    document.body.classList.toggle('sandbox-mode',false);
    if($('syncInjiaoyunBtn')){
      $('syncInjiaoyunBtn').hidden=true;
      $('syncInjiaoyunBtn').style.display='none';
      $('syncInjiaoyunBtn').disabled=true;
    }
    ['topNewEvent','sideNewEvent','calendarNewEvent','addStudentBtn','addTeacherBtn','saveSettingsBtn','addRoomBtn','addSubjectBtn','addFeePlanBtn','addLeaveReasonBtn'].forEach(function(id){if($(id))$(id).disabled=empty||loadingMigration;});
    save();
  }

  function switchView(view, navigation){
    if(view==='calendar'&&(navigation===true||currentView!=='calendar'))selectCalendarToday();
    var enteringPayroll=view==='teachers'&&(currentView!=='teachers'||navigation===true);
    if(view==='students'&&currentView!=='students'){$('studentSearch').value='';$('studentPaymentFilter').value='all';studentHistoryMode=false;}
    if(view!=='calendar'&&view!=='teachers'&&view!=='settings'&&(view!=='students'||studentHistoryMode)&&afterWorkspaceReady(function(){switchView(view);}))return;
    currentView=['calendar','students','teachers','settings'].indexOf(view)>=0?view:'calendar';
    $$('.view').forEach(function(node){node.classList.toggle('active',node.id===currentView+'Page');});$$('[data-view]').forEach(function(node){node.classList.toggle('active',node.dataset.view===currentView);});
    var meta={calendar:['課程日表','教室為欄、30 分鐘為一格；點空白格即可排課。'],students:['學生與學費','逐科目、逐期別查看堂數、付款、簽到、調課與請假。'],teachers:['老師與薪資','老師可授課科目會直接限制排課選項。'],settings:['系統設定','設定排課格線、教室時段規則、科目、收費方案與請假原因。']}[currentView];
    $('pageTitle').textContent=meta[0];$('pageSubtitle').textContent=meta[1];if(currentView==='calendar'){renderCalendar();if(payrollEntryOnly){payrollEntryOnly=false;loadPublishedWorkspace({calendarOnly:true});}}if(currentView==='students')renderStudents();if(currentView==='teachers'){
      if(enteringPayroll)$('teacherListMonth').value=todayKey().slice(0,7);
      renderTeachers();
      if(enteringPayroll)refreshTeacherPayrollMonth(teacherListMonthKey());
    }if(currentView==='settings'){renderSettings();loadSettingsView();}window.scrollTo({top:0,behavior:'smooth'});
    if(embeddedMode&&window.parent&&window.parent!==window){
      window.parent.postMessage({type:'youzi-course-view-change',view:currentView},window.location.origin);
    }
  }

  function slotPolicy(room,date,time){var day=weekdayKey(date),policies=room&&room.policies||{},dayPolicies=policies[day]||{};if(Object.prototype.hasOwnProperty.call(dayPolicies,time))return dayPolicies[time]||{};return {blockSchedule:false,blockRental:false,subjectIds:[]};}
  function crossedTimes(start,duration){var output=[];for(var minute=timeToMin(start),end=minute+numberOf(duration);minute<end;minute+=30)output.push(minToTime(minute));return output;}
  function recurrenceKey(ruleId,date){return clean(ruleId)+'@'+clean(date);}
  function recurringRuleOccurs(rule,date){
    if(!rule||rule.active===false||!date||date<rule.startDate||(rule.endDate&&date>rule.endDate))return false;
    var start=new Date(rule.startDate+'T12:00:00'),target=new Date(date+'T12:00:00'),days=Math.round((target-start)/86400000);
    return days>=0&&days%7===0&&Math.floor(days/7)%numberOf(rule.intervalWeeks||1)===0;
  }
  function recurringOccurrence(rule,date){
    var key=recurrenceKey(rule.id,date);
    return {id:'rec_'+key,recurrenceKey:key,ruleId:rule.id,dynamic:true,seriesId:rule.id,date:date,roomId:rule.roomId,start:rule.start,duration:rule.duration,type:'fixed',frequency:numberOf(rule.intervalWeeks)===2?'biweekly':'weekly',studentIds:(rule.studentIds||[]).slice(),teacherId:rule.teacherId,subjectId:rule.subjectId,tuitionPeriodId:rule.tuitionPeriodId,note:rule.note||'',status:'scheduled'};
  }
  function eventsForDate(date){
    var allStored=state.events.filter(function(row){return row.date===date;}),stored=allStored.filter(function(row){return !isHiddenEvent(row);}),overrides=new Set(allStored.map(function(row){return row.recurrenceKey;}).filter(Boolean));
    var dynamic=state.recurringRules.filter(function(rule){return recurringRuleOccurs(rule,date)&&!overrides.has(recurrenceKey(rule.id,date));}).map(function(rule){return recurringOccurrence(rule,date);});
    return stored.concat(dynamic).sort(function(a,b){return timeToMin(a.start)-timeToMin(b.start);});
  }
  function sameLessonPeople(a,b){
    var left=(a.studentIds||[]),right=(b.studentIds||[]);
    if(left.length||right.length)return left.some(function(id){return right.indexOf(id)>=0;});
    return a.type==='rental'&&b.type==='rental'&&clean(a.clientName)===clean(b.clientName);
  }
  function effectiveLayerKey(event){
    if(event.recurrenceKey)return 'recurrence:'+event.recurrenceKey;
    if(event.type==='rental')return 'rental:'+event.date+'|'+event.roomId+'|'+event.start+'|'+clean(event.clientName);
    return 'lesson:'+event.date+'|'+(event.studentIds||[]).slice().sort().join(',')+'|'+event.start;
  }
  function effectiveLayerScore(event,index){
    var score=event.dynamic?0:1000;
    if(normalizedStatus(event.status)!=='scheduled')score+=300;
    if(event.type==='single'||event.movedFrom)score+=500;
    return score+index/10000;
  }
  function eventsOverlap(left,right){
    var leftStart=timeToMin(left.start),leftEnd=leftStart+numberOf(left.duration),rightStart=timeToMin(right.start),rightEnd=rightStart+numberOf(right.duration);
    return leftStart<rightEnd&&leftEnd>rightStart;
  }
  function collapseFinalSlotLayers(rows){
    var footprints=new Map();
    rows.forEach(function(event,index){
      var key=[event.date,event.roomId,event.start,numberOf(event.duration)].join('|'),bucket=footprints.get(key)||[],score=effectiveLayerScore(event,index),sameIndex=bucket.findIndex(function(existing){
        return effectiveLayerKey(existing.event)===effectiveLayerKey(event)||sameLessonPeople(existing.event,event);
      });
      if(sameIndex<0)bucket.push({event:event,score:score});
      else if(score>=bucket[sameIndex].score)bucket[sameIndex]={event:event,score:score};
      footprints.set(key,bucket);
    });
    return Array.from(footprints.values()).reduce(function(all,bucket){return all.concat(bucket.map(function(row){return row.event;}));},[]).sort(function(a,b){return timeToMin(a.start)-timeToMin(b.start);});
  }
  function slotCoverageClass(events,roomId,slotMin){
    var fromPrevious=false,toNext=false,slotEnd=slotMin+30;
    events.forEach(function(event){
      if(event.roomId!==roomId)return;
      var eventStart=timeToMin(event.start),eventEnd=eventStart+numberOf(event.duration);
      if(eventStart<slotMin&&eventEnd>slotMin)fromPrevious=true;
      if(eventStart<slotEnd&&eventEnd>slotEnd)toNext=true;
    });
    return (fromPrevious?' event-from-prev':'')+(toNext?' event-to-next':'');
  }
  function effectiveEventsForDate(date){
    var rows=eventsForDate(date),superseded=new Set();
    rows.forEach(function(target){
      var movedFrom=clean(target.movedFrom);if(!movedFrom)return;
      rows.forEach(function(source){
        if(source.id===target.id||source.date+' '+source.start!==movedFrom||!sameLessonPeople(source,target))return;
        superseded.add(source.id);
      });
    });
    rows.forEach(function(source){
      if(normalizedStatus(source.status)!=='leave')return;
      var covered=rows.some(function(target){
        return target.id!==source.id&&target.roomId===source.roomId&&!sameLessonPeople(source,target)&&!isNonOccupyingEvent(target)&&eventsOverlap(source,target);
      });
      if(covered)superseded.add(source.id);
    });
    var layers=new Map();
    rows.forEach(function(event,index){
      if(superseded.has(event.id))return;
      var key=effectiveLayerKey(event),existing=layers.get(key),score=effectiveLayerScore(event,index);
      if(!existing||score>=existing.score)layers.set(key,{event:event,score:score});
    });
    return collapseFinalSlotLayers(Array.from(layers.values()).map(function(row){return row.event;}));
  }
  function findEvent(eventId){
    return state.events.find(function(row){return row.id===eventId;})||eventsForDate(state.currentDate).find(function(row){return row.id===eventId;})||null;
  }
  function materializeEvent(event){
    if(!event||!event.dynamic)return event;
    var stored=Object.assign({},clone(event),{dynamic:false});
    state.events.push(stored);
    return stored;
  }
  function eventConflictReasons(candidate,ignoreIds){
    if(state&&state.dataMode==='review')return [];
    if(isNonOccupyingEvent(candidate))return [];
    // Device-local display hours are not shared scheduling restrictions.
    // Room policies and actual resource overlaps below remain authoritative.
    var ignored=new Set(ignoreIds||[]),reasons=[],start=timeToMin(candidate.start),end=start+numberOf(candidate.duration),room=roomById(candidate.roomId);
    if(candidate.type!=='rental'&&candidate.subjectId&&!roomAllowsSubject(room,candidate.subjectId))reasons.push('這間教室不開放「'+(subjectById(candidate.subjectId).name||'此科目')+'」');
    if(candidate.type==='rental'&&rentalUsesGuzheng(candidate)&&!roomAllowsGuzhengRental(room))reasons.push('請選擇開放古箏租用的 KAWAI 教室');
    crossedTimes(candidate.start,candidate.duration).forEach(function(time){var policy=slotPolicy(room,candidate.date,time);if(candidate.type==='rental'&&policy.blockRental)reasons.push(time+' 此教室禁止租用');if(candidate.type!=='rental'&&policy.blockSchedule)reasons.push(time+' 此教室禁止排課');if(candidate.type!=='rental'&&candidate.subjectId&&Array.isArray(policy.subjectIds)&&policy.subjectIds.length&&policy.subjectIds.indexOf(candidate.subjectId)<0)reasons.push(time+' 不允許此科目');});
    // Calendar and full-workspace snapshots may use different IDs for one occurrence.
    // Only explicit ignored records can supply aliases; new lessons must still conflict.
    var ignoredOccurrences=(state.events||[]).filter(function(row){return ignored.has(row.id);});
    if(ignored.has(candidate.id))ignoredOccurrences.push(candidate);
    function ignoredOccurrence(other){return ignoredOccurrences.some(function(row){
      if(row.date!==other.date||row.start!==other.start||numberOf(row.duration)!==numberOf(other.duration)||row.roomId!==other.roomId||row.teacherId!==other.teacherId||row.subjectId!==other.subjectId)return false;
      if((row.studentIds||[]).slice().sort().join('|')!==(other.studentIds||[]).slice().sort().join('|'))return false;
      var keys=['id','sourceId','sourceCourseId','seriesId','recurrenceKey','ruleId','portalChangeId','portalBookingId'];
      var identities=keys.map(function(key){return row[key];}).filter(Boolean);
      return keys.some(function(key){return other[key]&&identities.indexOf(other[key])>=0;});
    });}
    var requestedResources=eventSharedResourceIds(candidate);
    effectiveEventsForDate(candidate.date).forEach(function(other){if(ignored.has(other.id)||ignoredOccurrence(other)||isHiddenEvent(other)||isNonOccupyingEvent(other))return;var a=timeToMin(other.start),b=a+numberOf(other.duration);if(start>=b||end<=a)return;if(other.roomId===candidate.roomId)reasons.push('教室與「'+eventDisplayName(other)+'」重疊');if(candidate.teacherId&&other.teacherId===candidate.teacherId)reasons.push('老師與「'+eventDisplayName(other)+'」重疊');if((candidate.studentIds||[]).some(function(id){return (other.studentIds||[]).indexOf(id)>=0;}))reasons.push('學生與「'+eventDisplayName(other)+'」重疊');requestedResources.filter(function(resourceId){return eventSharedResourceIds(other).indexOf(resourceId)>=0;}).forEach(function(resourceId){reasons.push(sharedResourceLabel(resourceId)+'與「'+eventDisplayName(other)+'」重疊');});});
    return unique(reasons);
  }
  function eventDisplayName(event){if(event.type==='rental')return event.clientName||'教室租用';if(event.type==='trial'&&event.trialName)return event.trialName;return eventStudentNames(event).join('－')||subjectById(event.subjectId).name||typeName(event.type);}
  function dayConflictIds(events){var ids={};events.forEach(function(event){if(eventConflictReasons(event,[event.id]).length)ids[event.id]=true;});return ids;}
  function calendarIssuesForDate(date){var issues=[],seen={};effectiveEventsForDate(date).forEach(function(event){var reasons=eventConflictReasons(event,[event.id]),status=normalizedStatus(event.status),base={event:event,title:eventDisplayName(event),time:event.start+'–'+minToTime(timeToMin(event.start)+numberOf(event.duration)),room:roomById(event.roomId).name||'未指定教室',teacher:teacherById(event.teacherId).name||'',subject:subjectById(event.subjectId).name||typeName(event.type)};if(reasons.length){var key='conflict:'+event.id;if(!seen[key]){seen[key]=true;issues.push(Object.assign({},base,{kind:'排課衝突',reasons:reasons}));}}if(status==='absent'||status==='pending_conflict'){var label=status==='absent'?'曠課':'待補排',statusKey=label+':'+event.id;if(!seen[statusKey]){seen[statusKey]=true;issues.push(Object.assign({},base,{kind:label,reasons:[status==='pending_conflict'?'目前沒有正式教室或時段，需要重新安排。':label+'紀錄需要確認後續處理。']}));}}});return issues;}
  function openCalendarIssues(){var issues=calendarIssuesForDate(state.currentDate);$('calendarIssuesTitle').textContent=zhDate(state.currentDate)+' 待處理明細';$('calendarIssuesSubtitle').textContent=issues.length?'共 '+issues.length+' 筆，點擊課程可直接查看。':'今天沒有衝突、曠課或待補排。';$('calendarIssuesBody').innerHTML=issues.length?'<div class="calendar-issue-list">'+issues.map(function(issue){return '<button type="button" class="calendar-issue-row" data-issue-event="'+esc(issue.event.id)+'"><span class="tag red">'+esc(issue.kind)+'</span><b>'+esc(issue.title)+'</b><small>'+esc(issue.time+'｜'+issue.room+(issue.teacher?'｜'+issue.teacher:'')+(issue.subject?'｜'+issue.subject:''))+'</small><em>'+issue.reasons.map(esc).join('；')+'</em></button>';}).join('')+'</div>':'<div class="calendar-issue-empty"><b>目前沒有待處理事項</b><span>這一天的課程沒有衝突，也沒有曠課或待補排。</span></div>';openModal('calendarIssuesModal');}
  function clearRoomDropMarks(){
    $$('.room-head',$('scheduleGrid')).forEach(function(node){node.classList.remove('drag-source','drop-before','drop-after');});
  }
  var roomOrderRef=null, sharedRoomIds=[], roomOrderMissing=false, seedingRoomOrder=false;

  function sortedRooms(rows,ids){
    var rank=new Map(ids.map(function(id,index){return [id,index];}));
    function position(room){return rank.has(room.id)?rank.get(room.id):ids.length;}
    return rows.slice().sort(function(a,b){return position(a)-position(b)||bySort(a,b);});
  }

  function seedDesktopRoomOrder(){
    if(!roomOrderMissing||seedingRoomOrder||!desktopCalendar()||!isSandbox())return;
    var ref=roomOrderRef, saved=readSavedOrder(ROOM_ORDER_KEY);
    var rooms=state.rooms.slice().sort(bySort);
    var ids=unique(saved.concat(rooms.map(function(room){return room.id;})));
    if(!ids.length||!rooms.length)return;
    seedingRoomOrder=true;
    ref.firestore.runTransaction(async function(tx){
      if(!(await tx.get(ref)).exists)tx.set(ref,{roomIds:ids});
    }).catch(function(){toast('教室排列尚未同步','請確認連線後再開啟課表。','error');})
      .finally(function(){seedingRoomOrder=false;});
  }

  function watchRoomOrder(){
    if(!window.firebase||!window.firebase.apps.length)return;
    var unsubscribe=null;
    window.firebase.auth().onAuthStateChanged(function(user){
      if(unsubscribe)unsubscribe();
      roomOrderRef=null;sharedRoomIds=[];roomOrderMissing=false;
      if(!user)return;
      var ref=window.firebase.firestore().collection('opsSettings').doc('courseCalendarRoomOrder');
      roomOrderRef=ref;
      unsubscribe=ref.onSnapshot({includeMetadataChanges:true},function(snap){
        if(roomOrderRef!==ref)return;
        roomOrderMissing=!snap.exists&&!snap.metadata.fromCache;
        if(!snap.exists){seedDesktopRoomOrder();return;}
        var ids=snap.data().roomIds;
        if(!Array.isArray(ids)||JSON.stringify(ids)===JSON.stringify(sharedRoomIds))return;
        sharedRoomIds=ids;
        try{localStorage.setItem(ROOM_ORDER_KEY,JSON.stringify(ids));}catch(_){}
        if(state&&currentView==='calendar')renderCalendar();
      },function(){if(roomOrderRef===ref)toast('教室排列尚未同步','請確認管理者登入與網路連線。','error');});
    });
  }

  async function reorderRoomColumns(sourceId,targetId,after){
    if(!isSandbox()||!sourceId||!targetId||sourceId===targetId)return false;
    var ref=roomOrderRef, rooms=state.rooms.slice(), source=rooms.find(function(room){return room.id===sourceId;});
    if(!source||!rooms.some(function(room){return room.id===targetId;}))return false;
    try{
      if(!ref)throw Error('請先登入管理者帳號。');
      await ref.firestore.runTransaction(async function(tx){
        var snap=await tx.get(ref);
        var prior=snap.exists?snap.data().roomIds:readSavedOrder(ROOM_ORDER_KEY);
        var ids=unique((Array.isArray(prior)?prior:[]).concat(rooms.sort(bySort).map(function(room){return room.id;})))
          .filter(function(id){return id!==sourceId;});
        ids.splice(ids.indexOf(targetId)+(after?1:0),0,sourceId);
        tx.set(ref,{roomIds:ids});
      });
      toast('教室排列已同步',source.name+' 已移到新的位置。');
      return true;
    }catch(error){toast('教室排列未儲存','請確認管理者登入與網路連線後再拖曳。','error');return false;}
  }
  function bindRoomReorder(){
    var grid=$('scheduleGrid');if(!grid)return;
    grid.addEventListener('dragstart',function(event){
      var head=event.target.closest('[data-room-drag]');
      if(!head||!isSandbox()){if(head&&event.preventDefault)event.preventDefault();return;}
      roomDragId=head.dataset.roomDrag;head.classList.add('drag-source');
      if(event.dataTransfer){event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',roomDragId);}
    });
    grid.addEventListener('dragover',function(event){
      var head=event.target.closest('[data-room-drag]');
      if(!roomDragId||!head||head.dataset.roomDrag===roomDragId)return;
      if(event.preventDefault)event.preventDefault();
      clearRoomDropMarks();var rect=head.getBoundingClientRect?head.getBoundingClientRect():null;
      roomDropSide=rect&&numberOf(event.clientX)>rect.left+rect.width/2?'after':'before';
      head.classList.add(roomDropSide==='after'?'drop-after':'drop-before');
      if(event.dataTransfer)event.dataTransfer.dropEffect='move';
    });
    grid.addEventListener('drop',function(event){
      var head=event.target.closest('[data-room-drag]');
      if(event.preventDefault)event.preventDefault();
      var targetId=head&&head.dataset.roomDrag,sourceId=roomDragId;
      roomDragId='';clearRoomDropMarks();
      reorderRoomColumns(sourceId,targetId,roomDropSide==='after');
    });
    grid.addEventListener('dragend',function(){roomDragId='';clearRoomDropMarks();});
  }
  function reorderFeePlans(sourceId,targetId,after){
    if(!isSandbox()||!sourceId||!targetId||sourceId===targetId)return false;
    var ordered=state.feePlans.slice().sort(bySort),source=ordered.find(function(plan){return plan.id===sourceId;});if(!source)return false;
    ordered=ordered.filter(function(plan){return plan.id!==sourceId;});var targetIndex=ordered.findIndex(function(plan){return plan.id===targetId;});if(targetIndex<0)return false;
    ordered.splice(targetIndex+(after?1:0),0,source);ordered.forEach(function(plan,index){plan.sort=(index+1)*10;});saveOrder(FEE_ORDER_KEY,ordered);save('收費方案排列：'+source.name);renderFeeRows();toast('方案排列已更新',source.name+' 已移到新的位置。');return true;
  }
  function bindFeeReorder(){
    var body=$('feePlanRows');if(!body)return;
    body.addEventListener('dragstart',function(event){var row=event.target.closest('[data-fee-drag]');if(!row||!isSandbox()){if(event.preventDefault)event.preventDefault();return;}feeDragId=row.dataset.feeDrag;row.classList.add('drag-source');if(event.dataTransfer){event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',feeDragId);}});
    body.addEventListener('dragover',function(event){var row=event.target.closest('[data-fee-drag]');if(!feeDragId||!row||row.dataset.feeDrag===feeDragId)return;if(event.preventDefault)event.preventDefault();$$('[data-fee-drag]',body).forEach(function(node){node.classList.remove('drop-before','drop-after');});var rect=row.getBoundingClientRect?row.getBoundingClientRect():null;feeDropSide=rect&&numberOf(event.clientY)>rect.top+rect.height/2?'after':'before';row.classList.add(feeDropSide==='after'?'drop-after':'drop-before');});
    body.addEventListener('drop',function(event){var row=event.target.closest('[data-fee-drag]');if(event.preventDefault)event.preventDefault();var target=row&&row.dataset.feeDrag,source=feeDragId;feeDragId='';$$('[data-fee-drag]',body).forEach(function(node){node.classList.remove('drag-source','drop-before','drop-after');});reorderFeePlans(source,target,feeDropSide==='after');});
    body.addEventListener('dragend',function(){feeDragId='';$$('[data-fee-drag]',body).forEach(function(node){node.classList.remove('drag-source','drop-before','drop-after');});});
  }

  function mobileAdmin(){return window.matchMedia('(max-width:780px)').matches;}
  function calendarRooms(){return activeRooms().filter(function(room){return !mobileAdmin()||(roomKindOf(room)==='normal'&&!/不定時|視訊/.test(clean(room.name)));});}
  function desktopCalendar(){return window.matchMedia('(min-width:1100px)').matches;}
  function irregularRows(teacherId){return window.YouziCoursePreviewData.activeIrregularCourses(state.irregularCourses,todayKey(),teacherId);}
  var followupStopsCache=null;
  function followupRows(teacher){return window.YouziCoursePreviewData.studentCourseFollowups(state.irregularCourses,followupStopsCache||[],todayKey(),teacher);}
  function renderFollowupCounts(){
    ['day','week'].forEach(function(view){var teacher=view==='week'?$('weekTeacher').value:'',rows=followupRows(teacher);['Irregular','Stopped'].forEach(function(type){$(view+type+'Count').textContent=view==='week'&&!teacher?0:followupStopsCache===null?'…':rows.filter(function(row){return (row.kind==='stopped')===(type==='Stopped');}).length;});});
  }
  var followupMonthFilter='all',currentFollowupKind='day',openStoppedRows=null;
  function followupMonthKey(row){return clean(row.effectiveDate||row.stopDate||row.requestedAtText).slice(0,7)||'unknown';}
function stoppedReviewRow(row,inner,reviewOnly){
    var review=row.review||{},due=row.balanceVerified&&row.unpaidBalance>0;
    if(!due)return inner;
    var overdue=review.overdue,proof=review.report,pending=proof||review.pending;
    var badge=pending?'付款待核對':overdue?'停課逾 1 個月':'尚有未收款';
    var color=pending?'#17477b':overdue?'#9f3013':'#5a3f00',background=pending?'#edf6ff':overdue?'#fff0e6':'#fff9e7';
    var alert=overdue&&pending?'・停課逾 1 個月':'';
    var info=review.blocked||(review.lineCount?'已綁定 '+review.lineCount+' 個 LINE':'尚未綁定 LINE');
    return '<section style="border:1px solid '+color+'55;border-left:5px solid '+color+';border-radius:12px;padding:10px;background:'+background+'">'+
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px"><strong style="color:'+color+'">'+badge+alert+'</strong>'+
      '<small>'+esc(info)+(review.lastDay?'・上次排程 '+esc(review.lastDay):'')+'</small></div>'+
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><div style="min-width:0;flex:1 1 260px">'+inner+'</div>'+
      '<button class="btn" type="button" style="background:#086442;color:white" data-stop-preview="'+esc(row.id)+'">'+(review.blocked?'LINE 預覽':'LINE 提醒')+'</button></div>'+
      (proof?'<details><summary style="padding:8px 0;cursor:pointer">查看轉帳回報</summary><p style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(proof)+'</p><a href="student-messages-admin.html" target="_blank" rel="noopener">核對後回覆學生</a></details>':'')+
      (review.pending?'<a href="course-portal-admin.html#tuitionPaymentAdminList" target="_blank" rel="noopener">開啟學費繳費待確認</a>':'')+
      (reviewOnly?'<div style="display:flex;align-items:center;gap:10px;justify-content:space-between;flex-wrap:wrap;margin-top:8px"><small>近期上課日　'+esc((review.dates||[]).join('、')||'請查學費紀錄')+'</small><button class="btn" type="button" data-followup-student="'+esc(row.studentId)+'" data-followup-subject="'+esc(row.subjectId||'')+'">核對學費／登記收款</button></div>':'')+
      '</section>';
  }
  async function openStoppedReview(){
    var body=$('calendarIssuesBody');
    $('calendarIssuesTitle').textContent='停課欠費審核';
    $('calendarIssuesSubtitle').textContent='讀取最新上課、繳費及 LINE 綁定紀錄…';
    body.innerHTML='<p role="status">正在核對帳務…</p>';
    openModal('calendarIssuesModal');
    var marker=body.firstChild;
    try{
      var data=await window.YouziCoursePreviewData.loadCalendarFollowupState(false);
      if(body.firstChild!==marker||!$('calendarIssuesModal').classList.contains('open'))return;
      if(data.balanceBasis!=='attended')throw Error('尚未取得已上課費用');
      followupStopsCache=data.followupStops||[];
      openFollowupList('review-stopped','all',true);
    }catch(e){if(body.firstChild===marker)body.innerHTML='<p>讀取失敗，請重新開啟停課欠費審核。</p>';}
  }
  async function stoppedReminderDialog(button){
    var id=button.dataset.stopPreview,body=$('calendarIssuesBody'),modal=$('calendarIssuesModal');
    button.disabled=true;
    try{
      var draft=await window.YouziCoursePreviewData.stoppedReminder(id);
      if(!body.contains(button)||!modal.classList.contains('open'))return;
      var dialog=window.document.createElement('dialog');
      dialog.style.cssText='box-sizing:border-box;border:none;border-radius:16px;width:510px;max-width:94vw;max-height:88vh;background:white;color:#16312c;padding:22px;box-shadow:0 18px 90px #0004';
      dialog.innerHTML='<h2 style="font-size:20px;margin:0 0 6px">LINE 提醒預覽</h2><p style="color:#75400c">'+
        esc(draft.blocked?draft.blocked+'，僅供預覽。':'將通知 '+draft.count+' 個已同意收取提醒的綁定 LINE 帳號。')+'</p>'+
        '<div style="white-space:pre-wrap;line-height:1.65;overflow-wrap:anywhere;padding:14px;border-radius:12px;background:#eef7f2">'+esc(draft.text)+'</div>'+
        '<p role="status"></p><div style="display:flex;justify-content:flex-end;gap:12px"><button class="btn" type="button">返回</button><button class="btn primary" type="button">確認傳送 LINE</button></div>';
      button.parentElement.appendChild(dialog);
      var buttons=dialog.querySelectorAll('button'),send=buttons[1],status=dialog.querySelector('[role="status"]');
      send.disabled=Boolean(draft.blocked)||!draft.count||!draft.version;
      buttons[0].onclick=function(){dialog.close();};
      dialog.onclose=function(){dialog.remove();};
      send.onclick=async function(){
        if(send.disabled)return;
        send.disabled=true;status.textContent='正在核對最新欠款與綁定…';
        try{
          var result=await window.YouziCoursePreviewData.stoppedReminder(id,draft.version);
          if(!result.ok)throw Error('未取得排程確認');
          status.textContent='已排入 '+result.count+' 則 LINE 通知。今日不重複傳送。';
          button.textContent='今日已排程';button.disabled=true;
        }catch(e){status.textContent='未確認傳送結果。請重新開啟名單核對帳務和今日排程，避免重複傳送。';}
      };
      dialog.showModal();
    }catch(e){toast('無法預覽','請重新開啟名單確認最新帳務。','error');}
    finally{button.disabled=false;}
  }

  function openFollowupList(kind,selectedMonth,fresh){
    var reviewOnly=kind==='review-stopped';
    currentFollowupKind=kind;if(selectedMonth)followupMonthFilter=selectedMonth;
    var stoppedList=kind.indexOf('stopped')>=0,teacher=kind.indexOf('week')===0?$('weekTeacher').value:'',allRows=followupRows(teacher).filter(function(row){return (row.kind==='stopped')===stoppedList;});
    // Keep the same verified results when switching months during a background count refresh.
    if(!stoppedList)openStoppedRows=null;
    else if(!fresh&&selectedMonth&&openStoppedRows)allRows=openStoppedRows;
    else openStoppedRows=allRows;
    if(reviewOnly)allRows=allRows.filter(function(row){return !row.balanceVerified||row.unpaidBalance>0;});
    var months=Array.from(new Set(allRows.map(followupMonthKey))).sort().reverse();
    var rows=allRows.filter(function(row){return !stoppedList||followupMonthFilter==='all'||followupMonthKey(row)===followupMonthFilter;}).sort(function(a,b){return followupMonthKey(b).localeCompare(followupMonthKey(a));});
    var priority=function(r){return r.review&&(r.review.report||r.review.pending)?0:!r.balanceVerified?1:r.review&&r.review.overdue?2:3;};
    if(reviewOnly)rows.sort(function(a,b){return priority(a)-priority(b)||clean(a.effectiveDate).localeCompare(clean(b.effectiveDate));});
    var monthLabel=function(key){return key==='unknown'?'未記錄生效日期':Number(key.slice(0,4))+' 年 '+Number(key.slice(5,7))+' 月';};
    var filterHtml=stoppedList?'<div class="filters"><label>停課月份 <select class="control" data-followup-month><option value="all">全部月份</option>'+months.map(function(month){return '<option value="'+esc(month)+'" '+(month===followupMonthFilter?'selected':'')+'>'+monthLabel(month)+'</option>';}).join('')+'</select></label><span>共 '+rows.length+' 筆學生科目</span></div>':'<div class="filters">共 '+rows.length+' 筆學生科目</div>',lastMonth='';
    $('calendarIssuesTitle').textContent=(teacher?teacherById(teacher).name+'・':'')+(stoppedList?'停課學生':'不定時學生');
    $('calendarIssuesSubtitle').textContent=stoppedList?'未收款只算已上課的費用扣除實收後的差額。未上的課不計入。':'列出目前所有不定時學生，不依月份限制。點擊可查看學費紀錄。';
    if(reviewOnly){
      $('calendarIssuesTitle').textContent='停課欠費審核';
      $('calendarIssuesSubtitle').textContent='請先核對轉帳或櫃檯實收，再登記已上課差額。入帳後重新開啟此處即可核對結果。';
      filterHtml+='<p style="margin:4px 0 14px">付款待核對 '+rows.filter(function(r){return priority(r)===0;}).length+' 筆　｜　停課逾 1 個月 '+rows.filter(function(r){return r.review&&r.review.overdue;}).length+' 筆　｜　僅手動傳送 LINE</p>';
    }
    $('calendarIssuesBody').innerHTML=filterHtml+(rows.length?'<div class="calendar-issue-list">'+rows.map(function(row){var key=followupMonthKey(row),heading=stoppedList&&!reviewOnly&&key!==lastMonth?'<h3>'+monthLabel(key)+'</h3>':'';lastMonth=key;var stopped=row.kind==='stopped',label=!stopped?'不定時':!row.balanceVerified?'已停課・帳務待核對':row.unpaidBalance>0?'已停課・尚有未收款':'已停課・無欠款',details=stopped?(row.effectiveDate?'停課日期 '+esc(row.effectiveDate)+'｜':'')+(!row.balanceVerified?'請開啟學費紀錄核對':row.unpaidBalance>0?'已上課尚欠 '+money(row.unpaidBalance)+'・查看學費紀錄':'無需補繳・查看學費紀錄'):(row.resumedFrom?esc(row.resumedFrom)+' 起恢復固定課':'需另約上課時間');var item='<button type="button" class="calendar-issue-row" data-followup-student="'+esc(row.studentId)+'" data-followup-subject="'+esc(row.subjectId||'')+'"><span class="tag '+(stopped&&row.balanceVerified&&row.unpaidBalance>0?'red':stopped?'gray':'green')+'">'+label+'</span><b>'+esc(studentById(row.studentId).name||row.studentName||'學生')+'</b><small>'+esc(subjectById(row.subjectId).name||row.subjectName||'')+'｜'+esc(teacherById(row.teacherId).name||row.teacherName||'')+'</small><em>'+details+'</em></button>';return heading+(stopped&&row.review?stoppedReviewRow(row,item,reviewOnly):item);}).join('')+'</div>':'<div class="calendar-issue-empty">'+(reviewOnly?'目前沒有待核對的停課欠費。':stoppedList?'這個月份沒有停課學生。':'目前沒有不定時學生。')+'</div>');openModal('calendarIssuesModal');
  }
  var irregularLoadPromise=null,irregularLoadedAt=0,loadingStoppedBalances=false;
  function refreshIrregularList(force,withBalances){
    if(currentView!=='calendar'&&force!==true)return Promise.resolve(true);
    if(irregularLoadPromise){
      if(withBalances===true&&!loadingStoppedBalances)return irregularLoadPromise.then(function(){return refreshIrregularList(true,true);});
      return irregularLoadPromise;
    }
    if(calendarBootstrapLoading||!desktopCalendar()||window.location.hash!=='#course-calendar'||window.document.hidden||(force!==true&&Date.now()-irregularLoadedAt<30000))return Promise.resolve(withBalances===true?false:undefined);
    loadingStoppedBalances=withBalances===true;
    irregularLoadPromise=(async function(){
      try{
        var snapshot=await window.YouziCoursePreviewData.loadCalendarFollowupState(!loadingStoppedBalances);
        if(loadingStoppedBalances&&snapshot.balanceBasis!=='attended')throw Error('尚未取得已上課費用');
        var changed=JSON.stringify(snapshot.irregularCourses||[])!==JSON.stringify(state.irregularCourses||[]);
        state.irregularCourses=snapshot.irregularCourses||[];
        state.stoppedCourseReceivables=snapshot.stoppedCourseReceivables||[];
        followupStopsCache=snapshot.followupStops||[];
        irregularLoadedAt=Date.now();
        if(changed)renderCalendar();else renderFollowupCounts();return true;
      }catch(error){if(error.reauth)$('calendarReauthPanel').classList.remove('hidden');if(force===true)toast('名單讀取失敗','請稍後再試。','error');return false;}
      finally{irregularLoadPromise=null;loadingStoppedBalances=false;}
    })();
    return irregularLoadPromise;
  }

  function weekStartKey(key){
    var date=new Date((key||todayKey())+'T12:00:00'),day=date.getDay(),offset=day===0?-6:1-day;
    date.setDate(date.getDate()+offset);return dateKey(date);
  }
  function setWeekMode(enabled){
    weekMode=!!enabled;$('weekSchedulePanel').classList.toggle('hidden',!weekMode);$('dailyKpis').classList.toggle('hidden',weekMode);$('dailyLegend').classList.remove('hidden');$('dailySchedule').classList.toggle('hidden',weekMode);$('weekScheduleBtn').classList.toggle('active',weekMode);
    window.dispatchEvent(new Event('youzi-calendar-layout'));if(weekMode){weekAnchor=weekAnchor||state.currentDate||todayKey();renderWeekSchedule();}else if(mobileAdmin())renderCalendar();syncMobileCalendarToolbar();
  }
  function uniqueWeekEvents(rows){
    var seen={};return rows.filter(function(event){var key=[event.id,event.start,event.teacherId,event.roomId].join('|');if(seen[key])return false;seen[key]=true;return true;});
  }
  function weekOverlapGroups(rows){
    var groups=[],sorted=uniqueWeekEvents(rows).slice().sort(function(a,b){return timeToMin(a.start)-timeToMin(b.start)||(timeToMin(a.start)+numberOf(a.duration))-(timeToMin(b.start)+numberOf(b.duration));});
    sorted.forEach(function(event){var eventStart=timeToMin(event.start),eventEnd=eventStart+numberOf(event.duration),last=groups[groups.length-1];if(!last||eventStart>=last.endMin)groups.push({events:[event],startMin:eventStart,endMin:eventEnd});else{last.events.push(event);last.endMin=Math.max(last.endMin,eventEnd);}});
    return groups;
  }
  function weekEventCard(event,date,conflict){
    var studentCount=(event.studentIds||[]).length,solo=normalizedStatus(event.status)==='attended'&&event.soloLesson,groupLabel=solo?'本堂單人':studentCount>2?'團體課':studentCount===2?'雙人課':'',end=minToTime(timeToMin(event.start)+numberOf(event.duration)),status=normalizedStatus(event.status),statusClass=status==='scheduled'?'':status;
    return '<button type="button" class="week-event '+esc(event.type)+' '+esc(statusClass)+(solo?' solo-attended':'')+(event.specialLesson?' special':'')+(conflict?' week-conflict-event':'')+'" data-week-event-id="'+esc(event.id)+'" data-week-event-date="'+date+'"><time>'+esc(event.start)+'–'+esc(end)+'</time><b>'+esc(solo?solo.memberName:eventDisplayName(event))+'</b><span>'+(groupLabel?'<em>'+groupLabel+'</em>':'')+(event.specialLesson?'贈送／特殊加課・':'')+esc(event.type==='rental'?'教室租用・'+money(event.rentalFee):subjectById(event.subjectId).name||typeName(event.type))+'・'+esc(roomById(event.roomId).name||'未設定教室')+'</span></button>';
  }
  function renderWeekSchedule(){
    if(!weekMode)return;var start=weekStartKey(weekAnchor||state.currentDate),end=shiftDate(start,6),selected=$('weekTeacher').value,weekTeacherIds=new Set();
    if(!calendarRangeReady(start,end,'weekScheduleDays',renderWeekSchedule))return;
    for(var day=0;day<7;day++)effectiveEventsForDate(shiftDate(start,day)).forEach(function(event){if(event.type!=='rental'&&!isHiddenEvent(event)&&!window.YouziCoursePreviewData.isIrregularPlaceholder(event,state.irregularCourses))weekTeacherIds.add(event.teacherId);});
    var teachers=state.teachers.filter(function(row){return row.active!==false&&(weekTeacherIds.has(row.id)||irregularRows(row.id).length>0);}).sort(teacherSort);
    fillSelect($('weekTeacher'),teachers,function(row){return row.name;},function(row){return row.id;},'請選擇老師');
    if(selected&&teachers.some(function(row){return row.id===selected;}))$('weekTeacher').value=selected;else if(teachers.length)$('weekTeacher').value=teachers[0].id;
    var teacherId=$('weekTeacher').value;$('weekRange').textContent=start.replace(/-/g,'/')+' ～ '+end.replace(/-/g,'/');
    var dates=[],eventsByDate={};for(var offset=0;offset<7;offset++){var date=shiftDate(start,offset);dates.push(date);eventsByDate[date]=uniqueWeekEvents(effectiveEventsForDate(date).filter(function(event){return event.teacherId===teacherId&&event.type!=='rental'&&!isHiddenEvent(event)&&(!desktopCalendar()||!window.YouziCoursePreviewData.isIrregularPlaceholder(event,state.irregularCourses));}));}
    var overallRange=calendarDisplayHours(overallScheduleRange(state.settings.dailyHours),dates.reduce(function(rows,date){return rows.concat(eventsByDate[date]);},[])),scheduleStart=overallRange.start,slots=[];for(var min=scheduleStart;min<overallRange.end;min+=30)slots.push(min);
    var html='<div class="teacher-week-grid" data-slot-count="'+slots.length+'"><div class="teacher-week-corner" style="grid-column:1;grid-row:1">時間</div>';
    dates.forEach(function(date,dateIndex){html+='<header class="teacher-week-day-head'+(date===todayKey()?' today':'')+'" style="grid-column:'+(dateIndex+2)+';grid-row:1"><b>'+weekdayName(date)+'</b><time>'+date.replace(/-/g,'/')+'</time></header>';});
    slots.forEach(function(slotMin,slotIndex){
      var gridRow=slotIndex+2,slotTime=minToTime(slotMin);html+='<div class="teacher-week-time'+(slotMin%60===0?' hour':'')+'" style="grid-column:1;grid-row:'+gridRow+'">'+slotTime+'</div>';
      dates.forEach(function(date,dateIndex){
        var rows=eventsByDate[date].filter(function(event){var eventStart=timeToMin(event.start),eventEnd=eventStart+numberOf(event.duration);return eventStart<slotMin+30&&eventEnd>slotMin;});
        html+='<div class="teacher-week-slot'+(slotMin%60===0?' hour':'')+'" style="grid-column:'+(dateIndex+2)+';grid-row:'+gridRow+'">';
        if(!rows.length&&!mobileAdmin())html+='<span class="teacher-week-empty">空堂</span>';
        html+='</div>';
      });
    });
    dates.forEach(function(date,dateIndex){
      weekOverlapGroups(eventsByDate[date]).forEach(function(group){
        var visibleStart=Math.max(group.startMin,scheduleStart),visibleEnd=Math.min(group.endMin,overallRange.end);if(visibleEnd<=visibleStart)return;
        var rowStart=2+Math.max(0,Math.floor((visibleStart-scheduleStart)/30)),rowSpan=Math.max(1,Math.ceil((visibleEnd-visibleStart)/30)),placement='grid-column:'+(dateIndex+2)+';grid-row:'+rowStart+'/span '+rowSpan;
        if(group.events.length===1)html+='<div class="teacher-week-event-placement" style="'+placement+'">'+weekEventCard(group.events[0],date,false)+'</div>';
        else{html+='<div class="teacher-week-event-placement teacher-week-overlap-placement" style="'+placement+'"><span class="teacher-week-overlap">⚠ 同時 '+group.events.length+' 堂</span><div class="teacher-week-event-stack">';group.events.forEach(function(event){html+=weekEventCard(event,date,true);});html+='</div></div>';}
      });
    });
    html+='</div>';
    $('weekScheduleDays').innerHTML=html;mobileWeekLayout={dates:dates,events:eventsByDate,slots:slots};fitMobileWeekCalendar();syncMobileCalendarToolbar();renderFollowupCounts();window.dispatchEvent(new Event('youzi-calendar-layout'));
  }

  function calendarDisplayHours(hours,events){
    var range=Object.assign({},hours);
    (events||[]).forEach(function(event){
      if(!/^\d{2}:\d{2}$/.test(event.start||'')||isHiddenEvent(event))return;
      var start=timeToMin(event.start),duration=numberOf(event.duration),end=start+duration;
      if(start<0||start>=1440||duration<=0||end>1440)return;
      range.start=Math.min(range.start,Math.floor(start/30)*30);
      range.end=Math.max(range.end,Math.ceil(end/30)*30);
      range.closed=false;
    });
    return range;
  }
  function renderCalendar(){
    var date=state.currentDate;
    $('calendarDate').value=date;if($('calendarDateDisplay'))$('calendarDateDisplay').textContent=date.replace(/-/g,'/')+'\n'+weekdayName(date);$('dateTitle').textContent=zhDate(date);$('dateSubtitle').textContent=weekdayName(date)+(date===todayKey()?'・今天':'');
    if(!calendarRangeReady(date,date,'scheduleGrid',renderCalendar))return;
    seedDesktopRoomOrder();
    renderFollowupCounts();var rooms=calendarRooms(),events=effectiveEventsForDate(date).filter(function(event){return !desktopCalendar()||!window.YouziCoursePreviewData.isIrregularPlaceholder(event,state.irregularCourses);}),conflicts=dayConflictIds(events),hours=calendarDisplayHours(scheduleHoursForDate(date),events);
    $('kpiLessons').textContent=events.filter(function(row){return row.type!=='rental';}).length;$('kpiAttended').textContent=events.filter(function(row){return normalizedStatus(row.status)==='attended';}).length;$('calendarHint').textContent='30 分鐘／格・'+rooms.length+' 間啟用教室'+(calendarPartial()?'・點課程查看明細':isReadOnly()?'・資料尚未載入':isSandbox()?'・操作自動儲存':'');
    if (isReadOnly() && state.dataMode === 'review') { var sourceStats = ((state.dataMeta || {}).sourceStatsByDate || {})[date] || {}; $('dataModeMeta').textContent = '原始學生紀錄 '+numberOf(sourceStats.studentRecords)+'・請假已定位 '+numberOf(sourceStats.leaveRecords)+'・固定課 '+numberOf(sourceStats.fixedRecords)+'・最後顯示 '+numberOf(sourceStats.visibleRecords)+(numberOf(sourceStats.unresolvedRecords) ? '・待人工核對 '+numberOf(sourceStats.unresolvedRecords) : ''); }
    var slots=[];if(!hours.closed){for(var min=hours.start;min<hours.end;min+=30)slots.push(min);}var start=hours.start,grid=$('scheduleGrid');grid.dataset.slotCount=slots.length;grid.style.gridTemplateColumns='var(--time-col, 90px) repeat('+rooms.length+',var(--room-col, minmax(200px,1fr)))';grid.style.gridTemplateRows='var(--room-head-height, 64px) repeat('+slots.length+',var(--slot))';
    var html='<div class="grid-corner" style="grid-column:1;grid-row:1">時間</div>';
    rooms.forEach(function(room,index){var drag=isSandbox()?' draggable="true" data-room-drag="'+esc(room.id)+'" title="按住教室名稱後左右拖曳可調整順序"':'';html+='<div class="room-head" title="'+esc(room.name)+'"'+drag+' style="grid-column:'+(index+2)+';grid-row:1"><div>'+esc(mobileAdmin()&&Array.from(room.name).length>4?Array.from(room.name).slice(0,4).join('')+'…':room.name)+'<small>'+esc(room.note||'')+'</small></div></div>';});
    slots.forEach(function(min,index){var time=minToTime(min),hour=min%60===0?' hour':'';html+='<div class="time-label'+hour+'" style="grid-column:1;grid-row:'+(index+2)+'">'+time+'</div>';rooms.forEach(function(room,ri){var coverage=slotCoverageClass(events,room.id,min);html+='<button type="button" class="slot'+hour+coverage+'" data-slot-room="'+esc(room.id)+'" data-slot-time="'+time+'" style="grid-column:'+(ri+2)+';grid-row:'+(index+2)+'" aria-label="'+esc(room.name+' '+time+' 新增排課')+'"></button>';});});
    events.forEach(function(event){
      var ri=rooms.findIndex(function(room){return room.id===event.roomId;}),si=Math.floor((timeToMin(event.start)-start)/30);
      if(ri<0||si<0||si>=slots.length)return;
      var span=Math.max(1,Math.ceil(numberOf(event.duration)/30)),normalized=normalizedStatus(event.status),status=normalized==='scheduled'?'':normalized,badge=statusBadge(normalized),studentCount=(event.studentIds||[]).length,solo=normalizedStatus(event.status)==='attended'&&event.soloLesson,groupLabel=solo?'本堂單人':studentCount>2?'團體課':studentCount===2?'雙人課':'';
      html+='<button type="button" class="event '+esc(event.type)+' '+esc(status)+(solo?' solo-attended':'')+(event.specialLesson?' special':'')+(groupLabel?' group-lesson':'')+(conflicts[event.id]?' conflict':'')+'" data-event-id="'+esc(event.id)+'" style="grid-column:'+(ri+2)+';grid-row:'+(si+2)+'/span '+span+'"><span class="event-top"><span>'+esc(event.start)+'–'+esc(minToTime(timeToMin(event.start)+numberOf(event.duration)))+'</span><b>'+badge+'</b></span><span class="event-main">'+esc(solo?solo.memberName:eventDisplayName(event))+'</span><span class="event-sub">'+(groupLabel?'<em>'+groupLabel+'</em>':'')+(event.specialLesson?'贈送加課・':'')+esc(event.type==='rental'?'教室租用・'+money(event.rentalFee):subjectById(event.subjectId).name||typeName(event.type))+(teacherById(event.teacherId).name?'・'+esc(teacherById(event.teacherId).name):'')+'</span></button>';
    });
    if(hours.closed)html+='<div class="empty-day"><b>這一天設定為不開放排課</b><span>可到系統設定調整星期別的顯示時間。</span></div>';else if(!events.length)html+='<div class="empty-day"><b>這一天尚未排課</b><span>'+(isReadOnly()&&!calendarPartial()?'已移轉資料沒有這一天的課程':'點任一空白格即可新增')+'</span></div>';grid.innerHTML=html;fitMobileCalendar();syncMobileCalendarToolbar();window.dispatchEvent(new Event('youzi-calendar-layout'));
    $('clipboardBar').classList.toggle('hidden',!state.clipboard);if(state.clipboard){var source=findEvent(state.clipboard.eventId)||state.clipboard.event;$('clipboardText').textContent=(state.clipboard.mode==='rental-room'?'調動教室（日期與時間不變）':state.clipboard.mode==='cut'?'調課':'增加課程')+'：'+eventDisplayName(source||{})+'，請點新的空白格或已請假的課程格。';}
    if(weekMode)renderWeekSchedule();
    if(attendanceUpdater)attendanceUpdater.pendingJobs().forEach(function(job){attendancePendingUI(job,true);});
  }

  // Phone calendar: stable room pages and aligned time pages, with axis-locked swipes.
  var mobileCalendarPages={x:[0],y:[0]},mobileCalendarGesture=null,mobileWeekPages={x:[0],y:[0]},mobileWeekLayout=null;
  function syncMobileCalendarToolbar(){
    if(!mobileAdmin())return;
    $('weekScheduleBtn').textContent=weekMode?'返回日表':'週課表';
    $('todayBtn').textContent=weekMode?'本週':'今天';
    $$('[data-day-step]').forEach(function(button){button.setAttribute('aria-label',numberOf(button.dataset.dayStep)<0?(weekMode?'上一週':'前一天'):(weekMode?'下一週':'後一天'));});
    if($('calendarDateDisplay'))$('calendarDateDisplay').textContent=weekMode?weekStartKey(weekAnchor||state.currentDate).slice(5).replace('-','/')+'–'+shiftDate(weekStartKey(weekAnchor||state.currentDate),6).slice(5).replace('-','/'):state.currentDate.replace(/-/g,'/')+'\n'+weekdayName(state.currentDate);
  }
  function fitMobileWeekCalendar(){
    if(!mobileAdmin()||!weekMode||!mobileWeekLayout)return;
    var scroll=$('weekScheduleDays'),grid=scroll.querySelector('.teacher-week-grid');if(!grid)return;
    var viewport=window.visualViewport,bottom=viewport?viewport.height+viewport.offsetTop:window.innerHeight;
    scroll.style.height=Math.max(120,Math.floor(bottom-scroll.getBoundingClientRect().top-32))+'px';scroll.style.maxHeight=scroll.style.height;
    var width=Math.max(1,scroll.clientWidth-40),data=mobileWeekLayout,columns=[];
    [data.dates.slice(0,4),data.dates.slice(4)].forEach(function(group){
      var weights=group.map(function(date){return data.events[date].length?1.8:1;}),total=weights.reduce(function(a,b){return a+b;},0);
      weights.forEach(function(weight){columns.push(width*weight/total+'px');});
    });
    grid.style.gridTemplateColumns='40px '+columns.join(' ');
    var heights=data.slots.map(function(min){return data.dates.some(function(date){return data.events[date].some(function(e){var start=timeToMin(e.start);return start<min+30&&start+numberOf(e.duration)>min;});})?44:12;});
    var total=heights.reduce(function(a,b){return a+b;},0)||1,available=Math.max(1,scroll.clientHeight-36);
    heights=heights.map(function(h){return h*available/total;});
    grid.style.gridTemplateRows='34px '+heights.map(function(h){return h+'px';}).join(' ');
    grid.querySelectorAll('.teacher-week-time').forEach(function(node,index){node.style.fontSize=Math.min(10,Math.max(7,(heights[index]||12)-2))+'px';});
    grid.querySelectorAll('.teacher-week-day-head time').forEach(function(node,index){node.textContent=data.dates[index].slice(5).replace('-','/');});
    mobileWeekPages={x:[0,width],y:[0]};scroll.scrollLeft=nearestMobilePage(mobileWeekPages.x,scroll.scrollLeft);scroll.scrollTop=0;
  }
  function fitMobileCalendar(){
    var scroll=$('scheduleScroll'),grid=$('scheduleGrid'),nav=$('mobileCalendarNav');
    if(!scroll||!grid)return;
    if(nav)nav.hidden=true;
    if(!mobileAdmin()){grid.style.paddingBottom='';scroll.style.height='';scroll.style.maxHeight='';return;}
    var viewport=window.visualViewport,visibleBottom=viewport?viewport.height+viewport.offsetTop:window.innerHeight;
    var top=scroll.getBoundingClientRect().top;
    scroll.style.height=Math.max(120,Math.floor(visibleBottom-top-32))+'px';
    scroll.style.maxHeight=scroll.style.height;
    var rooms=calendarRooms(),events=effectiveEventsForDate(state.currentDate),hours=calendarDisplayHours(scheduleHoursForDate(state.currentDate),events);
    var width=Math.max(1,scroll.clientWidth-40);
    var groups=rooms.length>4?[rooms.slice(0,Math.ceil(rooms.length/2)),rooms.slice(Math.ceil(rooms.length/2))]:[rooms];
    var columns=[];
    groups.forEach(function(group){
      var weights=group.map(function(room){return events.some(function(e){return e.roomId===room.id;})?1.8:1;});
      var total=weights.reduce(function(a,b){return a+b;},0)||1;
      weights.forEach(function(weight){columns.push(width*weight/total+'px');});
    });
    grid.style.gridTemplateColumns='40px '+columns.join(' ');
    var heights=[],offsets=[0];
    for(var minute=hours.start;!hours.closed&&minute<hours.end;minute+=30){
      var busy=events.some(function(e){var start=timeToMin(e.start);return start<minute+30&&start+numberOf(e.duration)>minute;});
      heights.push(busy?44:12);offsets.push(offsets[offsets.length-1]+heights[heights.length-1]);
    }
    // Every time slot shares one visible screen; empty slots get less space.
    var available=Math.max(1,scroll.clientHeight-34),total=offsets[offsets.length-1];
    var scale=total>0?available/total:1;
    heights=heights.map(function(h){return h*scale;});
    grid.style.gridTemplateRows='32px '+heights.map(function(h){return h+'px';}).join(' ');
    grid.style.paddingBottom='0px';
    grid.style.setProperty('--room-head-height','32px');
    grid.querySelectorAll('.time-label').forEach(function(label,index){
      var height=heights[index]||12;
      label.style.fontSize=Math.min(10,Math.max(7,height-2))+'px';
      label.style.lineHeight='1';
    });
    mobileCalendarPages={x:groups.map(function(_,i){return i*width;}),y:[0]};
    scroll.scrollLeft=nearestMobilePage(mobileCalendarPages.x,scroll.scrollLeft);
    scroll.scrollTop=0;
  }
  function nearestMobilePage(pages,value){return pages.reduce(function(best,n){return Math.abs(n-value)<Math.abs(best-value)?n:best;},pages[0]);}
  function bindMobileCalendar(weekly){
    var scroll=$(weekly?'weekScheduleDays':'scheduleScroll'),suppressClickUntil=0;
    function currentPages(){return weekly?mobileWeekPages:mobileCalendarPages;}
    function settle(cancelled){
      var g=mobileCalendarGesture;if(!g)return;mobileCalendarGesture=null;
      if(!g.axis||g.axis==='y')return;
      suppressClickUntil=Date.now()+400;
      var pages=currentPages()[g.axis],origin=g.axis==='x'?g.left:g.top;
      var index=pages.indexOf(nearestMobilePage(pages,origin));
      var distance=g.axis==='x'?g.dx:g.dy;
      var size=g.axis==='x'?scroll.clientWidth-40:scroll.clientHeight-40;
      var quick=Date.now()-g.time<300&&Math.abs(distance)>24;
      if(!cancelled&&(Math.abs(distance)>size*.18||quick))index+=distance<0?1:-1;
      index=Math.max(0,Math.min(pages.length-1,index));
      var target={left:nearestMobilePage(currentPages().x,g.left),top:nearestMobilePage(currentPages().y,g.top),behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'};
      target[g.axis==='x'?'left':'top']=pages[index];scroll.scrollTo(target);
    }
    scroll.addEventListener('touchstart',function(e){
      if(!mobileAdmin()||!!weekMode!==!!weekly||e.touches.length!==1)return;
      var t=e.touches[0];
      // Stop an in-flight page animation before a new gesture.
      scroll.scrollTo({left:scroll.scrollLeft,top:scroll.scrollTop,behavior:'instant'});
      mobileCalendarGesture={x:t.clientX,y:t.clientY,left:scroll.scrollLeft,top:scroll.scrollTop,dx:0,dy:0,time:Date.now(),axis:null};
    },{passive:true});
    scroll.addEventListener('touchmove',function(e){
      var g=mobileCalendarGesture;if(!g)return;
      if(e.touches.length!==1){settle(true);return;}
      g.dx=e.touches[0].clientX-g.x;g.dy=e.touches[0].clientY-g.y;
      if(!g.axis&&Math.max(Math.abs(g.dx),Math.abs(g.dy))>8)g.axis=Math.abs(g.dx)>Math.abs(g.dy)?'x':'y';
      if(!g.axis||g.axis==='y')return;e.preventDefault();
      var pages=currentPages()[g.axis],origin=g.axis==='x'?g.left:g.top;
      var index=pages.indexOf(nearestMobilePage(pages,origin));
      var value=origin-(g.axis==='x'?g.dx:g.dy);
      value=Math.max(pages[Math.max(0,index-1)],Math.min(pages[Math.min(pages.length-1,index+1)],value));
      if(g.axis==='x')scroll.scrollLeft=value;else scroll.scrollTop=value;
    },{passive:false});
    scroll.addEventListener('touchend',function(){settle(false);},{passive:true});
    scroll.addEventListener('touchcancel',function(){settle(true);},{passive:true});
    scroll.addEventListener('click',function(e){if(Date.now()<suppressClickUntil){e.preventDefault();e.stopImmediatePropagation();}},true);
    if(weekly)return;
    bindMobileCalendar(true);
    var wasMobile=mobileAdmin(),timer;
    function resizeCalendar(){clearTimeout(timer);timer=setTimeout(function(){mobileCalendarGesture=null;var now=mobileAdmin();if(now!==wasMobile){wasMobile=now;renderCalendar();}else if(now){if(weekMode)fitMobileWeekCalendar();else fitMobileCalendar();}},100);}
    window.addEventListener('resize',resizeCalendar);
    if(window.visualViewport)window.visualViewport.addEventListener('resize',resizeCalendar);
  }

  function fillSelect(node,rows,label,value,placeholder){node.innerHTML=(placeholder?'<option value="">'+esc(placeholder)+'</option>':'')+rows.map(function(row){return '<option value="'+esc(value(row))+'">'+esc(label(row))+'</option>';}).join('');}
  function updateEventStartOptionsForDate(date,selected){var range=scheduleHoursForDate(date||state.currentDate),times=[];if(!range.closed){for(var min=range.start;min<range.end;min+=30)times.push({value:minToTime(min)});}fillSelect($('eventStart'),times,function(row){return row.value;},function(row){return row.value;},range.closed?'當日不開放排課':'請選擇時間');if(selected&&times.some(function(row){return row.value===selected;}))$('eventStart').value=selected;else if(times.length)$('eventStart').value=times[0].value;}
  function refreshFormOptions(){
    var overallRange=overallScheduleRange(state.settings.dailyHours),times=[];for(var min=overallRange.start;min<overallRange.end;min+=30)times.push({value:minToTime(min)});fillSelect($('eventStart'),times,function(row){return row.value;},function(row){return row.value;});fillSelect($('eventStudent'),state.students.slice().sort(bySort),function(row){return row.name+'・'+(row.phone||'無電話');},function(row){return row.id;},'請搜尋或選擇學生');fillSelect($('eventSubject'),activeSubjects(),function(row){return row.name;},function(row){return row.id;},'請選擇科目');updateRoomOptions();
    fillSelect($('tuitionStudent'),state.students.filter(function(row){return row.active!==false;}).sort(bySort),function(row){return row.name;},function(row){return row.id;},'請選擇學生');fillSelect($('tuitionSubject'),activeSubjects(),function(row){return row.name;},function(row){return row.id;},'請選擇科目');
  }
  function roomAllowsSubject(room,subjectId){
    if(!subjectId)return true;
    if(Array.isArray(room.allowedSubjectIds)&&room.allowedSubjectIds.length&&room.allowedSubjectIds.indexOf(subjectId)<0)return false;
    var subject=clean(subjectById(subjectId).name).toLowerCase();
    if(clean(subjectId).toLowerCase()==='guzheng'||/古箏|guzheng/.test(subject))return roomHasGuzheng(room);
    if(roomKindOf(room)!=='normal')return true;
    var name=clean(room.name).toLowerCase(),equipment=Array.isArray(room.rentalEquipment)?room.rentalEquipment:[],explicit=room.roomRulesVersion===1&&Array.isArray(room.rentalEquipment);
    if(/爵士鼓|電子鼓|傳統鼓|鼓組/.test(subject))return equipment.some(function(item){return ['acoustic_drums','electronic_drums'].indexOf(item)>=0;})||(!explicit&&/鼓|展演|團練/.test(name));
    if(/鋼琴|電子琴|keyboard|piano/.test(subject))return roomPianoType(room)!=='none';
    return true;
  }
  function isGuzhengRoom(room){
    return roomKindOf(room)==='normal'&&/kawai|卡哇伊/i.test(clean(room.name));
  }
  function roomHasGuzheng(room){
    if(!isGuzhengRoom(room))return false;
    // Once saved, an empty equipment list means the instrument is unavailable.
    return room.roomRulesVersion!==1||!Array.isArray(room.rentalEquipment)||room.rentalEquipment.indexOf('guzheng')>=0;
  }
  function rentalUsesGuzheng(event){
    var use=clean(event.useType||event.rentalUseType||event.purposeType||event.useName||event.purpose);
    return /^(guzheng|古箏)$/i.test(use);
  }
  function roomAllowsGuzhengRental(room){
    return roomHasGuzheng(room)&&room.rentable!==false&&
      (!Array.isArray(room.rentalUseTypes)||room.rentalUseTypes.indexOf('guzheng')>=0);
  }
  function updateRoomOptions(selected){var current=selected||$('eventRoom').value,type=$('eventType').value,subjectId=$('eventSubject').value,rows=activeRooms().filter(function(room){return type==='rental'||roomAllowsSubject(room,subjectId);});fillSelect($('eventRoom'),rows,function(row){return row.name;},function(row){return row.id;},'請選擇教室');if(current&&rows.some(function(row){return row.id===current;}))$('eventRoom').value=current;else if(rows.length)$('eventRoom').value=rows[0].id;}
  function updateTeacherOptions(selected){var subjectId=$('eventSubject').value,rows=state.teachers.filter(function(row){return row.active!==false&&(!subjectId||row.subjectIds.indexOf(subjectId)>=0);}).sort(teacherSort);fillSelect($('eventTeacher'),rows,function(row){return row.name;},function(row){return row.id;},'請選擇老師');if(selected&&rows.some(function(row){return row.id===selected;}))$('eventTeacher').value=selected;$('teacherFilterHint').textContent=subjectId?'僅顯示可教授「'+(subjectById(subjectId).name||'此科目')+'」的啟用老師':'先選科目後篩選老師';}
  function scheduleIsNewStudent(){return $('scheduleForm').dataset.studentMode==='new'&&$('eventType').value==='fixed';}
  function scheduleNeedsPlan(){return !permanentScheduleSource&&!$('eventId').value&&['fixed','single'].indexOf($('eventType').value)>=0&&!($('eventType').value==='single'&&$('eventSingleKind').value==='special')&&(scheduleIsNewStudent()||$('scheduleSetup').value==='new');}
  function usableSchedulePeriods(){var studentId=$('eventStudent').value,subjectId=$('eventSubject').value,date=$('eventDate').value;return state.tuitionPeriods.filter(function(p){return p.studentId===studentId&&p.subjectId===subjectId&&p.status!=='cancelled'&&(!!$('eventId').value||(p.status!=='completed'&&periodRemaining(p)>0&&(!p.expiryDate||p.expiryDate>=date)));}).sort(function(a,b){return numberOf(b.periodNo)-numberOf(a.periodNo);});}
  function schedulePlans(subjectId,type){
    if(!subjectId)return [];
    var plans=state.feePlans.filter(function(plan){
      if(plan.subjectId!==subjectId||plan.active===false||plan.listed===false)return false;
      return !(type==='fixed'&&Number(plan.amount)===0&&/免費|贈課/.test(plan.name));
    });
    function group(plan){
      if(/專職|正職/.test(plan.name))return 3;
      var ratio=plan.splitType==='ratio'?teacherShareRatio(plan.splitValue):0;
      return ratio===0.6?0:ratio===0.7?1:2;
    }
    plans.sort(function(a,b){return group(a)-group(b)||Number(b.amount)-Number(a.amount)||bySort(a,b);});
    if(type==='fixed')plans.unshift(
      {id:'single-gift-'+subjectId,subjectId:subjectId,name:'只排贈課 1 堂（0 元）',amount:0,lessonCount:1,giftOnly:true},
      {id:'intro-gift-'+subjectId,subjectId:subjectId,name:'首堂 0 元＋預排兩期（七三 → 六四）',amount:0,lessonCount:1,introGift:true}
    );
    return plans;
  }
  function updateScheduleEnrollment(){
    var type=$('eventType').value,fresh=scheduleIsNewStudent(),course=['fixed','single'].indexOf(type)>=0,special=type==='single'&&$('eventSingleKind').value==='special',rows=usableSchedulePeriods(),subjectId=$('eventSubject').value;
    $('scheduleExistingStudent').classList.toggle('hidden',fresh);$('scheduleNewStudentFields').classList.toggle('hidden',!fresh);$('quickAddStudent').classList.toggle('hidden',type!=='fixed'||fresh||!!permanentScheduleSource||!!$('eventId').value);
    $('scheduleSecondStudentFields').classList.toggle('hidden',!fresh||$('scheduleStudentCount').value!=='2');
    if(fresh||!rows.length)$('scheduleSetup').value='new';
    $('scheduleSetupField').classList.toggle('hidden',!course||fresh||special||!rows.length||!!permanentScheduleSource||!!$('eventId').value);
    var newPlan=scheduleNeedsPlan(),selected=$('schedulePlan').value,plans=schedulePlans(subjectId,type);
    fillSelect($('schedulePlan'),plans,function(p){return p.giftOnly||p.introGift?p.name:p.name+'・'+money(p.amount)+'／'+p.lessonCount+' 堂';},function(p){return p.id;},subjectId?'請選擇收費方案':'請先選擇課程科目');if(plans.some(function(p){return p.id===selected;}))$('schedulePlan').value=selected;
    $('schedulePlanField').classList.toggle('hidden',!newPlan);$('tuitionPeriodField').classList.toggle('hidden',!course||special||newPlan||!!permanentScheduleSource);$('scheduleNewTuition').classList.add('hidden');
    var catalogMissing=calendarPartial()&&(scheduleCatalogState!==state||!scheduleCatalogReady);
    var plan=plans.find(function(p){return p.id===selected;})||{};
    var onlyGift=newPlan&&plan.giftOnly,frequency=$('eventFrequency');
    if(onlyGift){
      if(!frequency.dataset.beforeGift)frequency.dataset.beforeGift=frequency.value;
      frequency.value='once';frequency.disabled=true;
      $('repeatUntilField').classList.add('hidden');
    }else if(frequency.dataset.beforeGift){
      frequency.value=frequency.dataset.beforeGift;delete frequency.dataset.beforeGift;
      frequency.disabled=!!$('eventId').value;
      $('repeatUntilField').classList.toggle('hidden',type!=='fixed'||frequency.value==='once'||!!$('eventId').value||!!permanentScheduleSource);
    }
    if(!permanentScheduleSource){
      var sequence=newPlan&&plan.introGift;
      frequency.querySelector('[value=once]').disabled=!!sequence;
      if(sequence&&frequency.value==='once'){
        frequency.value='weekly';$('repeatUntilField').classList.remove('hidden');
      }
    }
    $('schedulePlanHint').textContent=plan.giftOnly?'只排這一堂。學生學費與老師鐘點費都是 0 元，後續由你決定是否續課。':plan.introGift?'首堂學費與鐘點費都是 0 元。接著兩期各 4 堂、各 2,800 元，分期收款；老師依序領七成、六成。':plan.id?'共 '+plan.lessonCount+' 堂，學費 '+money(plan.amount)+'。確認排課時一併建立課程；收款另外登記。':subjectId&&!plans.length?(catalogMissing?(scheduleCatalogState===state&&scheduleCatalogError?'收費方案讀取失敗，請重新開啟排課重試。':'正在讀取收費方案，請稍候…'):'此科目尚未設定收費方案，請先到設定新增方案。'):'選擇方案後，系統會建立學費資料，不會自動登記收款。';
    $('scheduleStudentLabel').textContent=type==='single'?'選擇要加課的既有學生':'選擇學生';
  }
  function setScheduleStudentMode(mode){
    $('scheduleForm').dataset.studentMode=mode;selectScheduleStudent('',false);$('eventStudentSearch').value='';$('scheduleSetup').value='new';updateScheduleEnrollment();if(mode==='new'){ensureScheduleCatalog().then(updateScheduleEnrollment).catch(function(error){toast('收費方案讀取失敗',clean(error.message),'error');});$('scheduleStudentName').focus();}else $('eventStudentSearch').focus();
  }
  function updateTuitionOptions(selected){
    var current=selected||$('eventTuitionPeriod').value,rows=usableSchedulePeriods();
    fillSelect($('eventTuitionPeriod'),rows,function(p){return subjectById(p.subjectId).name+'・第 '+p.periodNo+' 期・剩 '+periodRemaining(p)+' 堂';},function(p){return p.id;},'請選擇要使用的原課程');
    if(rows.some(function(p){return p.id===current;}))$('eventTuitionPeriod').value=current;else if(rows.length===1)$('eventTuitionPeriod').value=rows[0].id;
    $('scheduleTuitionHint').textContent='本次排課不扣堂；簽到時才從選定課程扣堂。';updateScheduleEnrollment();
  }
  function scheduleDraft(){var draft=formEvent();draft.endDate=$('eventRepeatUntil').value;return draft;}
  function createScheduleTuition(){$('scheduleSetup').value='new';updateScheduleEnrollment();}
  var scheduleCatalogPromise=null,scheduleCatalogReady=false,scheduleCatalogState=null,scheduleCatalogError='',scheduleStudentLoads=new Map(),scheduleSelectionVersion=0,scheduleDataLoading=false;
  function scheduleWritable(){return calendarPartial()&&state.dataMode==='migration'||writable('排課');}
  function ensureScheduleCatalog(){
    // Calendar snapshots are replaced when navigating dates. Readiness belongs
    // to that snapshot, not to the lifetime of the page.
    var target=state;
    if(scheduleCatalogState!==target){scheduleCatalogState=target;scheduleCatalogReady=false;scheduleCatalogPromise=null;scheduleCatalogError='';scheduleStudentLoads.clear();}
    if(!calendarPartial()||scheduleCatalogReady)return Promise.resolve();
    if(!scheduleCatalogPromise){
      scheduleCatalogError='';
      var pending=window.YouziCoursePreviewData.loadScheduleCatalog().then(function(rows){
        if(state!==target)return;
        target.feePlans=rows;if(rows.subjects)target.subjects=rows.subjects;if(rows.teachers)target.teachers=rows.teachers;scheduleCatalogReady=true;
      }).catch(function(error){if(state===target)scheduleCatalogError=clean(error.message);throw error;}).finally(function(){if(scheduleCatalogState===target&&scheduleCatalogPromise===pending)scheduleCatalogPromise=null;});
      scheduleCatalogPromise=pending;
    }
    return scheduleCatalogPromise;
  }
  async function loadSelectedScheduleStudent(studentId,autofill){
    var target=state,version=++scheduleSelectionVersion;scheduleDataLoading=true;$('scheduleTuitionHint').textContent='正在讀取這位學生的課程…';$('scheduleSubmitBtn').disabled=true;
    try{
      var catalog=ensureScheduleCatalog();
      if(!scheduleStudentLoads.has(studentId))scheduleStudentLoads.set(studentId,Promise.all([catalog,window.YouziCoursePreviewData.refreshWorkspaceSlice({studentIds:[studentId]})]).then(function(results){if(state===target)window.YouziCoursePreviewData.applyWorkspaceSlice(target,results[1]);}).catch(function(error){if(state===target)scheduleStudentLoads.delete(studentId);throw error;}));
      await scheduleStudentLoads.get(studentId);
      if(state!==target||version!==scheduleSelectionVersion)return;
      selectScheduleStudent(studentId,autofill,true);
    }catch(error){if(state===target&&version===scheduleSelectionVersion){$('eventStudent').value='';$('scheduleTuitionHint').textContent='這位學生的課程讀取失敗，請重新選擇。';toast('課程資料讀取失敗',clean(error.message),'error');}}
    finally{if(state===target&&version===scheduleSelectionVersion){scheduleDataLoading=false;$('scheduleSubmitBtn').disabled=false;updateScheduleConflict();}}
  }
  function selectScheduleStudent(studentId,autofill,ready){
    if(calendarPartial()&&studentId&&!ready){loadSelectedScheduleStudent(studentId,autofill);return;}
    if(!studentId){scheduleSelectionVersion++;scheduleDataLoading=false;$('scheduleSubmitBtn').disabled=false;}
    var student=studentById(studentId);if(student.id){$('scheduleForm').dataset.studentMode='existing';$('scheduleSetup').value='existing';}$('eventStudent').value=student.id||'';$('eventStudentMatches').classList.add('hidden');
    if(!student.id){$('eventStudentSelected').classList.add('hidden');$('eventStudentSelected').innerHTML='';$('eventSubject').value='';updateTeacherOptions();updateTuitionOptions();updateScheduleConflict();return;}
    var period=latestPeriod(student.id),subject=subjectById(period.subjectId),teacher=teacherById(period.teacherId);$('eventStudentSearch').value=student.name;
    $('eventStudentSelected').innerHTML='<b>已選擇：'+esc(student.name)+'</b><span>'+(student.phone?esc(student.phone)+'・':'')+esc(subject.name||'尚無課程')+'・'+esc(teacher.name||'未指定老師')+(period.id?'・第 '+period.periodNo+' 期剩 '+periodRemaining(period)+' 堂':'')+'</span><button type="button" data-clear-schedule-student>重新選擇</button>';$('eventStudentSelected').classList.remove('hidden');
    if(autofill){$('scheduleSetup').value='existing';var subjects=unique(state.tuitionPeriods.filter(function(p){return p.studentId===student.id&&p.status!=='cancelled';}).map(function(p){return p.subjectId;}));$('eventSubject').value=subjects.length===1?subjects[0]:'';$('eventTuitionPeriod').value='';updateTeacherOptions(subjects.length===1?period.teacherId:'');updateRoomOptions();}updateTuitionOptions();
    updateSpecialLessonFields(autofill);
    updateScheduleConflict();
  }
  function renderScheduleStudentMatches(){
    var query=clean($('eventStudentSearch').value).toLowerCase(),box=$('eventStudentMatches');if(!query){box.classList.add('hidden');box.innerHTML='';return;}
    var rows=state.students.filter(function(student){return (student.name+' '+(student.phone||'')).toLowerCase().indexOf(query)>=0;}).sort(bySort).slice(0,12);
    box.innerHTML=rows.map(function(student){var period=latestPeriod(student.id);return '<button type="button" data-schedule-student-id="'+esc(student.id)+'"><b>'+esc(student.name)+'</b><span>'+esc(student.phone||'未填電話')+(period.id?'・'+esc(subjectById(period.subjectId).name||'未設定課程')+'・剩 '+periodRemaining(period)+' 堂':calendarPartial()?'・選擇後讀取課程':'・尚無期別')+'</span></button>';}).join('')||'<p>找不到學生，可按下方「新增學生」。</p>';box.classList.remove('hidden');
  }
  function updateScheduleSaveLabels(type){
    var rental=type==='rental';
    $('scheduleSubmitBtn').innerHTML='<span>'+(rental?'確定儲存':'儲存排課')+'</span>';
    if(rental){$('scheduleModalTitle').textContent=$('eventId').value?'編輯租用資料':'新增教室租用';$('schedulePurposeHint').textContent='修改金額與收款狀態後，按「確定儲存」才會生效。未收款不會簽到；已收款儲存後會標示簽到完成。';}
    else if(!permanentScheduleSource){if(['編輯租用資料','新增教室租用'].indexOf($('scheduleModalTitle').textContent)>=0)$('scheduleModalTitle').textContent=$('eventId').value?'編輯這一次課程（日期、時間與教室請使用調課）':'快速排課';$('schedulePurposeHint').textContent='先選用途。新學生填姓名、手機後選科目、老師與方案；舊學生可搜尋後沿用原課程或選新方案。';}
  }
  function setScheduleKind(type,roomChanged){
    type=['fixed','single','rental','trial'].indexOf(type)>=0?type:'fixed';if(type==='rental'||type==='trial'){scheduleSelectionVersion++;scheduleDataLoading=false;$('scheduleSubmitBtn').disabled=false;}$('eventType').value=type;var rental=type==='rental',trial=type==='trial',studentCourse=type==='fixed'||type==='single';
    $$('[data-schedule-kind]',$('scheduleTypeTabs')).forEach(function(button){button.classList.toggle('active',button.dataset.scheduleKind===type);});
    $$('.rental-only').forEach(function(node){node.classList.toggle('hidden',!rental);});$$('.trial-only').forEach(function(node){node.classList.toggle('hidden',!trial);});$$('.student-course-only').forEach(function(node){node.classList.toggle('hidden',!studentCourse);});$$('.learning-only').forEach(function(node){node.classList.toggle('hidden',rental);});$$('.single-only').forEach(function(node){node.classList.toggle('hidden',type!=='single');});
    $('tuitionPeriodField').classList.toggle('hidden',!studentCourse);$('frequencyField').classList.toggle('hidden',type!=='fixed');$('repeatUntilField').classList.toggle('hidden',type!=='fixed'||$('eventFrequency').value==='once'||!!$('eventId').value);
    if(type!=='fixed')$('eventFrequency').value='once';else if(!$('eventId').value&&$('eventFrequency').value==='once')$('eventFrequency').value='weekly';
    updateRoomOptions();
    updateSpecialLessonFields(false);
    updateScheduleSaveLabels(type);
    if(rental){var room=roomById($('eventRoom').value);if(roomChanged||!$('eventRentalFee').value)$('eventRentalFee').value=room.rentalFee||0;}
  }
  function updateSpecialLessonFields(resetValues){
    var special=$('eventType').value==='single'&&$('eventSingleKind').value==='special';$$('.special-only').forEach(function(node){node.classList.toggle('hidden',!special);});$('tuitionPeriodField').classList.toggle('hidden',!($('eventType').value==='fixed'||$('eventType').value==='single')||special);
    updateScheduleEnrollment();if(!special)return;var period=periodById($('eventTuitionPeriod').value),studentId=$('eventStudent').value,subjectId=$('eventSubject').value;if(!period.id)period=state.tuitionPeriods.filter(function(row){return row.studentId===studentId&&(!subjectId||row.subjectId===subjectId);}).sort(function(a,b){return numberOf(b.periodNo)-numberOf(a.periodNo);})[0]||{};var plan=(period.planSnapshot&&Object.keys(period.planSnapshot).length?period.planSnapshot:feeById(period.planId))||{},price=period.id?Math.round(periodNetExpectedAmount(period)/Math.max(1,numberOf(period.lessonCount))):0,pay=plan.splitType==='fixed'?numberOf(plan.splitValue):Math.round(price*teacherShareRatio(plan.splitValue));if(resetValues||!$('eventSpecialLessonPrice').value)$('eventSpecialLessonPrice').value=price;if(resetValues||!$('eventSpecialTeacherPay').value)$('eventSpecialTeacherPay').value=pay;
  }
  function updateRentalFields(roomChanged){if(permanentScheduleSource){updateRoomOptions();return;}setScheduleKind($('eventType').value,roomChanged);}
  function updateScheduleConflict(){var event=formEvent(),ignore=event.id?[event.id]:[];if(permanentScheduleSource){var source=permanentScheduleSource;ignore=effectiveEventsForDate(event.date).filter(function(e){return e.id===source.id||(source.sourceCourseId&&e.sourceCourseId===source.sourceCourseId&&normalizedStatus(e.status)==='scheduled');}).map(function(e){return e.id;});}var reasons=eventConflictReasons(event,ignore),box=$('conflictBox');box.classList.toggle('has-conflict',reasons.length>0);box.innerHTML=reasons.length?'<b>發現 '+reasons.length+' 項衝突</b><span>'+reasons.map(esc).join('<br>')+'</span>':'<b>目前未發現衝突</b><span>系統會依已填寫的資料檢查衝突。</span>';return reasons;}
  function clearScheduleForm(){
    delete $('scheduleForm').dataset.sourceSubjectId;delete $('scheduleForm').dataset.halfHourAcknowledged;delete $('scheduleForm').dataset.studentMode;
    permanentScheduleSource=null;delete $('eventFrequency').dataset.beforeGift;$('eventFrequency').querySelector('[value=once]').disabled=false;['eventSubject','eventTeacher','eventDuration','eventStudentSearch'].forEach(function(id){$(id).disabled=false;});$('scheduleTypeTabs').classList.remove('hidden');$('studentField').classList.remove('hidden');$('scheduleNewTuition').classList.remove('hidden');$('schedulePurposeHint').textContent='先選用途。新學生填姓名、手機後選科目、老師與方案；舊學生可搜尋後沿用原課程或選新方案。';
    $('scheduleForm').reset();delete $('scheduleForm').dataset.operationId;$('eventId').value='';$('eventSeriesId').value='';$('eventDate').disabled=false;$('eventStart').disabled=false;$('eventRoom').disabled=false;$('eventDate').value=state.currentDate;$('eventDuration').value='60';$('eventType').value='fixed';$('eventFrequency').value='weekly';$('eventRepeatUntil').value='';$('eventSingleKind').value='normal';$('eventSpecialLessonPrice').value='';$('eventSpecialTeacherPay').value='';$('repeatUntilField').classList.remove('hidden');$('eventNote').value='';$('eventRenterType').value='walkin';$('rentalStudentPicker').classList.add('hidden');$('rentalStudentSearch').value='';$('rentalStudentId').value='';$('rentalStudentSelected').textContent='';$('rentalStudentMatches').classList.add('hidden');$('eventClient').value='';$('eventClientPhone').value='';$('eventRentalFee').value='';$('eventRentalPaymentStatus').value='unpaid';$('eventTrialName').value='';$('eventTrialPhone').value='';$('eventTrialFee').value='';$('eventStudentSearch').value='';$('eventStudentSelected').innerHTML='';$('eventStudentSelected').classList.add('hidden');$('eventStudentMatches').classList.add('hidden');
  }
  function openSchedule(options){
    scheduleSelectionVersion++;scheduleDataLoading=false;$('scheduleSubmitBtn').disabled=false;scheduleStudentLoads.clear();
    if(!scheduleWritable())return;options=options||{};refreshFormOptions();clearScheduleForm();var source=options.event||options.copy||options.draft||null;$('scheduleModalTitle').textContent=options.event?'編輯這一次課程（日期、時間與教室請使用調課）':options.copy?'增加課程':'快速排課';if(source){$('eventId').value=options.event?source.id:'';$('eventSeriesId').value=source.seriesId||'';$('eventDate').value=source.date;$('eventStart').value=source.start;$('eventDuration').value=String(source.duration||60);$('eventRoom').value=source.roomId;$('eventType').value=source.type;$('eventFrequency').value=options.event?'once':source.frequency||'once';$('eventRepeatUntil').value=source.endDate||'';$('eventSingleKind').value=source.specialLesson?'special':'normal';$('eventSpecialLessonPrice').value=Object.prototype.hasOwnProperty.call(source,'specialLessonPrice')?source.specialLessonPrice:'';$('eventSpecialTeacherPay').value=Object.prototype.hasOwnProperty.call(source,'specialTeacherPay')?source.specialTeacherPay:'';$('eventStudent').value=options.newStudentId||(source.studentIds||[])[0]||'';$('eventSubject').value=source.subjectId||'';$('eventRenterType').value=source.renterStudentId?'student':'walkin';$('rentalStudentId').value=source.renterStudentId||'';$('rentalStudentSearch').value=source.clientName||'';$('rentalStudentSelected').textContent=source.renterStudentId?'已選擇：'+source.clientName:'';$('rentalStudentPicker').classList.toggle('hidden',!source.renterStudentId);$('eventClient').value=source.clientName||'';$('eventClientPhone').value=source.clientPhone||'';$('eventRentalFee').value=Object.prototype.hasOwnProperty.call(source,'rentalFee')?source.rentalFee:'';$('eventRentalPaymentStatus').value=rentalPaymentValue(source.rentalPaymentStatus);$('eventTrialName').value=source.trialName||'';$('eventTrialPhone').value=source.trialPhone||'';$('eventTrialFee').value=source.trialFee||'';$('eventNote').value=source.note||'';if(options.event){$('eventDate').disabled=true;$('eventStart').disabled=true;$('eventRoom').disabled=true;}}
    else{$('eventDate').value=options.date||state.currentDate;$('eventStart').value=options.start||minToTime(state.settings.startHour*60);$('eventRoom').value=options.roomId||activeRooms()[0].id;}
    updateEventStartOptionsForDate($('eventDate').value,$('eventStart').value);var selectedTeacher=source&&source.teacherId,selectedPeriod=source&&source.tuitionPeriodId;updateTeacherOptions(selectedTeacher);updateTuitionOptions(selectedPeriod);updateRoomOptions(source&&source.roomId);$('eventFrequency').disabled=!!options.event;setScheduleKind($('eventType').value);if($('eventStudent').value)selectScheduleStudent($('eventStudent').value,false);if(source&&source.halfHourAcknowledged)$('scheduleForm').dataset.halfHourAcknowledged='true';if(source&&source.type!=='rental'&&source.subjectId){$('scheduleForm').dataset.sourceSubjectId=source.subjectId;$('eventSubject').value=source.subjectId;$('eventSubject').disabled=true;updateRoomOptions(source.roomId);}updateSpecialLessonFields(!source);updateScheduleConflict();openModal('scheduleModal');
    var catalogTarget=state;
    ensureScheduleCatalog().then(function(){if(state===catalogTarget)updateScheduleEnrollment();}).catch(function(error){if(state===catalogTarget){updateScheduleEnrollment();toast('收費方案讀取失敗',clean(error.message),'error');}});
  }
  function openPermanentSchedule(source){
    openSchedule({draft:source});permanentScheduleSource=clone(source);
    $('scheduleModalTitle').textContent='固定調課：'+eventDisplayName(source);$('schedulePurposeHint').textContent='日期是新固定課的第一堂，也是生效日。從這天起改用新時段，原本之後的固定時段會釋出；之前的紀錄保留。';
    $('eventFrequency').value=source.frequency==='biweekly'?'biweekly':'weekly';$('eventFrequency').querySelector('[value=once]').disabled=true;
    $('scheduleTypeTabs').classList.add('hidden');$('studentField').classList.add('hidden');$('repeatUntilField').classList.add('hidden');$('tuitionPeriodField').classList.add('hidden');
    ['eventSubject','eventTeacher','eventDuration','eventStudentSearch'].forEach(function(id){$(id).disabled=true;});
    updateScheduleEnrollment();updateScheduleConflict();
  }
  function updateRentalStudentPicker(){var student=$('eventRenterType').value==='student';$('rentalStudentPicker').classList.toggle('hidden',!student);if(!student){$('rentalStudentId').value='';$('rentalStudentSelected').textContent='';}updateScheduleConflict();}
  function searchRentalStudents(){var q=clean($('rentalStudentSearch').value).toLowerCase(),box=$('rentalStudentMatches');$('rentalStudentId').value='';$('rentalStudentSelected').textContent='';box.classList.toggle('hidden',!q);box.innerHTML=q?state.students.filter(function(s){return (s.name+' '+(s.phone||'')).toLowerCase().indexOf(q)>=0;}).slice(0,15).map(function(s){return '<button type="button" data-rental-student="'+esc(s.id)+'"><b>'+esc(s.name)+'</b><span>'+esc(s.phone||'未填手機')+'</span></button>';}).join('')||'<p>找不到學生，請確認姓名或手機。</p>':'';}
  function selectRentalStudent(id){var student=studentById(id);if(!student.id)return;$('rentalStudentId').value=student.id;$('rentalStudentSearch').value=student.name;$('rentalStudentSelected').textContent='已選擇：'+student.name;$('eventClient').value=student.name;$('eventClientPhone').value=student.phone||'';$('rentalStudentMatches').classList.add('hidden');updateScheduleConflict();}
  function formEvent(){var type=$('eventType').value,rental=type==='rental',trial=type==='trial',studentCourse=type==='fixed'||type==='single',special=type==='single'&&$('eventSingleKind').value==='special';return {id:$('eventId').value,seriesId:$('eventSeriesId').value,date:$('eventDate').value,roomId:$('eventRoom').value,start:$('eventStart').value,duration:numberOf($('eventDuration').value),halfHourAcknowledged:$('scheduleForm').dataset.halfHourAcknowledged==='true',type:type,frequency:type==='fixed'?$('eventFrequency').value:'once',studentIds:studentCourse?(scheduleIsNewStudent()?['new-student-draft']:[$('eventStudent').value].filter(Boolean)):[],teacherId:rental?'':$('eventTeacher').value,subjectId:rental?'':$('eventSubject').value,tuitionPeriodId:studentCourse&&!special?$('eventTuitionPeriod').value:'',specialLesson:special,specialLessonPrice:special?numberOf($('eventSpecialLessonPrice').value):0,specialTeacherPay:special?numberOf($('eventSpecialTeacherPay').value):0,renterStudentId:rental&&$('eventRenterType').value==='student'?$('rentalStudentId').value:'',clientName:rental?$('eventClient').value.trim():'',clientPhone:rental?$('eventClientPhone').value.trim():'',rentalFee:rental?numberOf($('eventRentalFee').value):0,rentalPaymentStatus:rental?$('eventRentalPaymentStatus').value:'',trialName:trial?$('eventTrialName').value.trim():'',trialPhone:trial?$('eventTrialPhone').value.trim():'',trialFee:trial?numberOf($('eventTrialFee').value):0,note:$('eventNote').value.trim(),status:'scheduled'};}
  function submitSchedule(event){
    event.preventDefault();if(!scheduleWritable())return;if(scheduleDataLoading){toast('正在讀取所選課程，請稍候','','error');return;}var lockedSubject=$('scheduleForm').dataset.sourceSubjectId;if(lockedSubject)$('eventSubject').value=lockedSubject;var row=formEvent();if(!permanentScheduleSource&&row.duration===30&&['fixed','single'].indexOf(row.type)>=0&&!row.halfHourAcknowledged){if(!window.confirm('30分鐘增課提醒\n\n新增本次30分鐘課程後，請於接下來四堂課內，再安排一次30分鐘，合計為一堂。兩次分別新增、分別簽到，系統不會自動安排。\n\n確認表示已了解並會安排完成。'))return;$('scheduleForm').dataset.halfHourAcknowledged='true';row.halfHourAcknowledged=true;}var kind=roomKindOf(roomById(row.roomId)),warning=kind==='video'?'視訊教室不是實體教室，老師需自行安排實際上課地點。確定要使用嗎？':kind==='holding'?'不定時教室只供暫時放置，之後仍需重新安排正式教室。確定要使用嗎？':'';if(warning&&!window.confirm(warning))return;var reasons=updateScheduleConflict();if(reasons.length){toast('無法儲存','請先排除教室、老師、學生或時段規則衝突。','error');return;}if((row.type==='fixed'||row.type==='single')&&(!row.studentIds.length||!row.subjectId||!row.teacherId)){toast('資料未完成','請搜尋並確認學生、科目與可授課老師。','error');return;}if(row.type==='trial'&&(!row.trialName||!row.subjectId||!row.teacherId)){toast('資料未完成','請填寫體驗者姓名、科目與老師。','error');return;}if(row.type==='rental'&&$('eventRenterType').value==='student'&&!row.renterStudentId){toast('請先搜尋並選擇學生','','error');return;}if(row.type==='rental'&&!row.clientName){toast('資料未完成','請填寫租用客戶或團體名稱。','error');return;}
    var enrollment=null;if(!permanentScheduleSource&&!row.id&&['fixed','single'].indexOf(row.type)>=0&&!row.specialLesson){if(scheduleIsNewStudent()&&!clean($('scheduleStudentName').value)){toast('請填寫學生姓名','','error');return;}if(scheduleNeedsPlan()){var plan=schedulePlans(row.subjectId,row.type).find(function(p){return p.id===$('schedulePlan').value;});if(!plan){toast('請選擇收費方案','選好方案後即可建立課程。','error');return;}enrollment={planId:plan.id};if(scheduleIsNewStudent()){enrollment.newStudents=[{name:clean($('scheduleStudentName').value),phone:clean($('scheduleStudentPhone').value)}];if($('scheduleStudentCount').value==='2'){var secondName=clean($('scheduleSecondStudentName').value);if(!secondName){toast('請填寫第二位學生姓名','','error');return;}if(secondName.replace(/\s+/g,'')===enrollment.newStudents[0].name.replace(/\s+/g,'')){toast('兩位學生姓名不可重複','','error');return;}enrollment.newStudents.push({name:secondName,phone:clean($('scheduleSecondStudentPhone').value)});}}row.tuitionPeriodId='';}else if(!row.tuitionPeriodId){toast('請選擇原課程或新方案','','error');return;}}
    var original=permanentScheduleSource|| (row.id?findEvent(row.id):null);if(permanentScheduleSource)row.studentIds=clone(permanentScheduleSource.studentIds);
    if(original&&!permanentScheduleSource){row.date=original.date;row.start=original.start;row.roomId=original.roomId;}
    var operationId=$('scheduleForm').dataset.operationId||($('scheduleForm').dataset.operationId=uid('schedule'));
    runUiOperation(row.type==='rental'?'正在儲存租用資料…':'正在保存雲端排課…',$('scheduleSubmitBtn'),async function(){
      var saved=await persistScheduleChange(row,{operationId:operationId,source:original,enrollment:enrollment,mode:permanentScheduleSource?'permanent_move':'save',repeatUntil:$('eventRepeatUntil').value});
      closeModal('scheduleModal');if(row.type==='rental')toast('租用資料已儲存',row.rentalPaymentStatus==='paid'?'已收款，租用簽到完成。':'未收款，維持未簽到。');else if(saved&&saved.irregularFrom)toast('已保留前段課程',saved.irregularFrom+' 起轉入老師的「不定時」，可由老師另排。');else toast('排課已保存至雲端','老師手機與管理者會讀取同一份課表。');
    });
  }
  function showSavedRefreshRetry(options){
    var node=$('workspaceRefreshNotice');if(!node){node=document.createElement('div');node.id='workspaceRefreshNotice';node.className='notice';node.setAttribute('role','status');$('operationProgress').parentNode.insertBefore(node,$('operationProgress'));}
    node.hidden=false;node.textContent='資料已儲存，畫面尚未更新。';var button=document.createElement('button');button.type='button';button.className='btn small';button.textContent='重新更新畫面';node.appendChild(button);
    button.onclick=function(){runUiOperation('正在重新更新畫面…',button,async function(){await refreshSavedWorkspace(options);switchView(currentView);if(currentStudentId&&$('studentModal').classList.contains('open'))renderStudentModal();var selected=findEvent($('eventModal').dataset.eventId);if(selected&&$('eventModal').classList.contains('open'))eventDetails(selected);toast('畫面已更新','');});};
  }
  async function refreshSavedWorkspace(options){
    try{
      var payload=await window.YouziCoursePreviewData.refreshWorkspaceSlice(Object.assign({manualSyncPin:storedMigrationPin()},options));
      await window.YouziCoursePreviewData.timeOperationClient('workspace','apply_ui',function(){window.YouziCoursePreviewData.applyWorkspaceSlice(state,payload);scheduleWorkspaceSave();});var notice=$('workspaceRefreshNotice');if(notice)notice.hidden=true;
    }catch(error){var savedError=new Error('雲端已儲存成功，但畫面更新尚未完成。請按「重新更新畫面」，勿重複收費或排課。'+clean(error&&error.message));savedError.saved=true;savedError.refreshOptions=options;throw savedError;}
  }
  async function persistScheduleChange(row,options){
    options=options||{};
    if(options.source&&options.source.type==='rental'&&options.mode!=='delete'&&row.date===options.source.date&&row.start===options.source.start&&row.roomId===options.source.roomId&&row.duration===options.source.duration){
      var saved=await window.YouziCoursePreviewData.saveLessonSettings({manualSyncPin:storedMigrationPin(),kind:'rentalDetails',date:options.source.date,sourceEventId:options.source.portalBookingId||options.source.sourceId||options.source.id,sourceCourseId:options.source.sourceCourseId||'',bookingId:options.source.portalBookingId||'',event:row});
      if(!saved||saved.ok!==true)throw new Error('尚未確認儲存，請重試。');
      Object.assign(materializeEvent(findEvent(options.source.id)||options.source),saved.fields||{});renderCalendar();scheduleWorkspaceSave();return;
    }
    else var result=await window.YouziCoursePreviewData.saveSchedule({manualSyncPin:storedMigrationPin(),operationId:options.operationId||uid('schedule'),mode:options.mode||'save',event:row,enrollment:options.enrollment||null,sourceEventId:options.source&&(options.source.portalBookingId||options.source.sourceId||options.source.id)||'',sourceCourseId:options.source&&options.source.sourceCourseId||'',sourceDate:options.source&&options.source.date||'',repeatUntil:options.repeatUntil||''});
    if(!options.source&&(!options.mode||options.mode==='save')&&result&&result.course){
      var students=state.students.slice();if(result.student){var student=Object.assign({},result.student,{active:result.student.studentActive!==false});upsert(students,student);upsert(state.students,student);}
      var delta=window.YouziCoursePreviewData.buildState({rooms:state.rooms,subjects:state.subjects,teachers:state.teachers,students:students,feePlans:state.feePlans,tuitionPeriods:result.tuitionPeriods||(result.tuitionPeriod?[result.tuitionPeriod]:[]),irregularCourses:result.irregular?[result.irregular]:[],fixedCourses:result.recurring?[result.course]:[],events:result.recurring?[]:[result.course]},state.currentDate||todayKey());
      if(result.irregular)upsert(state.irregularCourses,result.irregular);delta.events.forEach(function(event){upsert(state.events,event);});delta.tuitionPeriods.forEach(function(period){upsert(state.tuitionPeriods,period);});renderCalendar();scheduleWorkspaceSave();return result;
    }
    var source=options.source||row,ids=Array.from(new Set([].concat(source.studentIds||[],row.studentIds||[])));
    var dates=Array.from(new Set([source.date,row.date].filter(Boolean))),scopes=dates.map(function(date){return {startDate:date,endDate:date};});
    if(options.mode==='permanent_move'&&ids.length){
      var begin=state.dataMeta&&state.dataMeta.rangeStart||shiftDate(state.currentDate||todayKey(),-240),finish=state.dataMeta&&state.dataMeta.rangeEnd||shiftDate(state.currentDate||todayKey(),420);
      scopes.push({startDate:begin,endDate:finish,studentIds:ids});
    }
    await refreshSavedWorkspace({calendarScopes:scopes});$('calendarReauthPanel').classList.add('hidden');
    renderCalendar();
    return result;
  }

  function nextPeriodNumber(studentId){return state.tuitionPeriods.filter(function(period){return period.studentId===studentId;}).reduce(function(max,period){return Math.max(max,numberOf(period.periodNo));},0)+1;}
  function ensureAttendancePeriod(event,studentId,record){
    var current=periodById(record&&record.periodId||event.tuitionPeriodId);
    if(!current.id)current=latestPeriod(studentId);
    if(!current.id)return {period:{},created:false};
    if(record&&record.deducted===true)return {period:current,created:false};
    var original=current,created=false;
    while(numberOf(current.usedCount)>=Math.max(0,numberOf(current.lessonCount)-numberOf(current.voidedLessonCount))){
      var next=state.tuitionPeriods.filter(function(period){return period.studentId===studentId&&period.subjectId===current.subjectId&&numberOf(period.periodNo)>numberOf(current.periodNo);}).sort(function(a,b){return numberOf(a.periodNo)-numberOf(b.periodNo);})[0];
      if(!next){
        if(isTrialPeriod(current)){current=latestPeriod(studentId,current.subjectId,true);if(!current.id)return {period:{},created:false};}
        current=regularTuitionPeriod(current);
        next={id:uid('period'),studentId:studentId,subjectId:current.subjectId||event.subjectId,teacherId:current.teacherId||event.teacherId,planId:current.planId,periodNo:nextPeriodNumber(studentId),startDate:event.date,expiryDate:'',lessonCount:numberOf(current.lessonCount)||4,expectedAmount:numberOf(current.expectedAmount),discount:numberOf(current.discount),discountType:clean(current.discountType||current.planSnapshot&&current.planSnapshot.discountType),usedCount:0,voidedLessonCount:0,status:'active',note:'系統於超過上一期堂數時自動延續',transactions:[],lessonAdjustments:[],planSnapshot:clone(current.planSnapshot||feeById(current.planId)||{})};
        state.tuitionPeriods.push(next);created=true;
      }
      current=next;
    }
    event.tuitionPeriodId=current.id;
    if(current.id!==original.id){
      state.recurringRules.forEach(function(rule){if(rule.id===event.ruleId||rule.id===event.seriesId)rule.tuitionPeriodId=current.id;});
      state.events.forEach(function(item){if(item.id!==event.id&&item.tuitionPeriodId===original.id&&item.date>=event.date&&normalizedStatus(item.status)==='scheduled'&&(item.ruleId===event.ruleId||item.seriesId===event.seriesId))item.tuitionPeriodId=current.id;});
    }
    return {period:current,created:created};
  }

  var attendanceUpdater=null;
  function attendanceKey(event){return [event.teacherId,event.date,event.sourceCourseId||event.sourceId||event.id].join('|');}
  function attendanceNotice(text,retry){
    var node=$('attendanceSyncNotice');if(!node){node=document.createElement('div');node.id='attendanceSyncNotice';node.className='notice';node.setAttribute('role','status');$('operationProgress').parentNode.insertBefore(node,$('operationProgress'));}
    node.innerHTML=esc(text)+(retry?' <button type="button" class="btn small">重新更新資料</button>':'');node.hidden=!text;
    if(retry)node.querySelector('button').onclick=function(){attendanceNotice('簽到已儲存，資料更新中…');attendanceUpdater.retry();};
  }
  function attendancePendingUI(job,busy){
    if($('eventModal').dataset.eventId===job.event.id){$$('[data-attendance],[data-solo-control]',$('eventModalBody')).forEach(function(button){button.disabled=busy;button.setAttribute('aria-busy',String(busy));});}
    $$('button[data-event-id]').filter(function(node){return node.dataset.eventId===job.event.id;}).forEach(function(node){var badge=node.querySelector('.event-top b');if(badge)badge.textContent=busy?'處理中…':statusBadge((findEvent(job.event.id)||job.event).status);node.setAttribute('aria-busy',String(busy));});
  }
  function getAttendanceUpdater(){
    if(attendanceUpdater)return attendanceUpdater;
    attendanceUpdater=window.YouziCoursePreviewData.createAttendanceUpdater({
      write:async function(job){var started=Date.now();try{try{return await window.YouziCoursePreviewData.setAttendance(job.payload);}catch(error){if(clean(error&&error.code).indexOf('aborted')>=0)return await window.YouziCoursePreviewData.setAttendance(job.payload);throw error;}}finally{console.info('[attendance timing]',{stage:'save',ms:Date.now()-started});}},
      onPending:attendancePendingUI,
      onSaved:function(job,result){
        var current=findEvent(job.event.id);if(current){current=materializeEvent(current);current.status=job.status;current.reasonId=job.reasonId;current.soloLesson=job.status==='attended'&&result&&result.soloLesson||null;}
        if($('eventModal').dataset.eventId===job.event.id)closeModal('eventModal');
        renderCalendar();scheduleWorkspaceSave();attendanceNotice('簽到狀態已儲存，堂數與薪資更新中…');
        toast(job.status==='scheduled'?'取消簽到已儲存':'已更新為「'+statusName(job.status)+'」','可以繼續操作其他課程。');
      },
      onWriteError:function(error,job){toast('未能確認儲存結果',clean(error&&error.message||error)+'；請重試，同一堂課不會重複扣堂。','error');},
      read:async function(jobs){
        var started=Date.now(),ids=unique(jobs.reduce(function(all,job){return all.concat(job.event.studentIds||[]);},[])),scopes=[];
        jobs.forEach(function(job){if(!scopes.some(function(scope){return scope.teacherId===job.event.teacherId&&scope.date===job.event.date;}))scopes.push({teacherId:job.event.teacherId,date:job.event.date});});
        try{return await window.YouziCoursePreviewData.refreshAttendance({manualSyncPin:storedMigrationPin(),studentIds:ids,payrollScopes:scopes});}finally{console.info('[attendance timing]',{stage:'refresh',ms:Date.now()-started});}
      },
      apply:function(snapshot){window.YouziCoursePreviewData.applyAttendanceSnapshot(state,snapshot);scheduleWorkspaceSave();},
      onSynced:function(jobs,remaining){attendanceNotice(remaining?'簽到狀態已儲存，堂數與薪資更新中…':'');if($('eventModal').classList.contains('open')){var current=findEvent($('eventModal').dataset.eventId);if(current)eventDetails(current);}else if(currentView==='students')renderStudents();else if(currentView==='teachers')renderTeachers();},
      onRefreshError:function(){attendanceNotice('簽到已儲存，堂數與薪資尚未更新。',true);}
    });return attendanceUpdater;
  }
  function setAttendance(eventId,status,reasonId,soloLesson){
    if(!writable('更新簽到'))return;
    var event=findEvent(eventId);if(!event)return;
    if(event.type==='rental'){persistLessonSettings(event,{kind:'rentalStatus',status:status});return;}
    var job={key:attendanceKey(event),event:clone(event),status:status,reasonId:reasonId||'',payload:{manualSyncPin:storedMigrationPin(),teacherId:event.teacherId,status:status,reasonId:reasonId||'',sourceDate:event.date,sourceEventId:event.sourceId||event.id,sourceCourseId:'',portalChangeId:event.portalChangeId||''}};
    if(soloLesson)job.payload.soloLesson=soloLesson;
    if(getAttendanceUpdater().isPending(job.key))return;
    toast(status==='scheduled'?'正在取消簽到…':'正在更新簽到…','');
    getAttendanceUpdater().submit(job);
  }

  function setAttendanceLocal(eventId,status,reasonId){
    if(!writable('更新簽到'))return;var event=materializeEvent(findEvent(eventId));if(!event)return;var studentId=(event.studentIds||[])[0],record=state.attendance.find(function(row){return row.eventId===event.id&&row.studentId===studentId;}),rollover={period:periodById(event.tuitionPeriodId),created:false};if(status==='attended'&&!event.specialLesson)rollover=ensureAttendancePeriod(event,studentId,record);event.status=status;var deducted=status==='attended'&&!event.specialLesson,period=rollover.period.id?rollover.period:periodById(event.tuitionPeriodId);if(status==='scheduled'){state.attendance=state.attendance.filter(function(row){return !(row.eventId===event.id&&row.studentId===studentId);});}else if(record){Object.assign(record,{status:status,date:event.date,periodId:event.specialLesson?'':period.id||event.tuitionPeriodId,teacherId:event.teacherId,deducted:deducted,lessonNo:event.specialLesson?0:record.lessonNo||numberOf(period.usedCount)+1,reasonId:reasonId||record.reasonId||'',specialLesson:event.specialLesson===true});}else if(studentId){state.attendance.push({id:uid('attendance'),eventId:event.id,studentId:studentId,periodId:event.specialLesson?'':period.id||event.tuitionPeriodId,status:status,date:event.date,lessonNo:deducted?numberOf(period.usedCount)+1:0,teacherId:event.teacherId,deducted:deducted,reasonId:reasonId||'',specialLesson:event.specialLesson===true});}
    recalcPeriods();syncSandboxPayroll(event,status);save(eventDisplayName(event)+'・'+statusName(status)+(rollover.created?'・自動延續第 '+rollover.period.periodNo+' 期':'')+(event.specialLesson?'・特殊加課不扣堂':''));closeModal('eventModal');renderCalendar();toast(rollover.created?'已自動延續第 '+rollover.period.periodNo+' 期':'已更新為「'+statusName(status)+'」',rollover.created?'上一期已滿；本堂已歸入新一期，新一期目前顯示未繳費。':event.specialLesson&&status==='attended'?'本堂不扣學生期數，已依設定計入老師薪資。':deducted?'本堂已計入堂數扣抵。':'本堂未扣抵堂數。');
  }
  function recalcPeriods(){state.tuitionPeriods.forEach(function(period){period.usedCount=Math.max(0,numberOf(period.attendanceUsageOffset)+state.attendance.filter(function(row){return row.periodId===period.id&&row.deducted===true;}).length);var usable=Math.max(0,numberOf(period.lessonCount)-numberOf(period.voidedLessonCount));if(period.usedCount>=usable)period.status='completed';else if(period.status==='completed')period.status='active';});}
  function syncSandboxPayroll(event,status){
    if(!isSandbox()||!event||event.type==='rental')return;if(!Array.isArray(state.teacherPayroll))state.teacherPayroll=[];
    state.teacherPayroll=state.teacherPayroll.filter(function(row){return !(row.source==='sandbox'&&row.eventId===event.id);});
    if(status!=='attended')return;
    var period=periodById(event.tuitionPeriodId),plan=(period.planSnapshot&&Object.keys(period.planSnapshot).length?period.planSnapshot:feeById(period.planId))||{},lessonPrice=event.specialLesson?numberOf(event.specialLessonPrice):lessonFeeForPeriod(period,event),teacherAmount=0;
    if(event.specialLesson)teacherAmount=numberOf(event.specialTeacherPay);
    else if(plan.splitType==='ratio')teacherAmount=lessonPrice*teacherShareRatio(plan.splitValue);
    else if(plan.splitType==='fixed')teacherAmount=numberOf(plan.splitValue);
    var baseTeacherAmount=Math.max(0,Math.round(teacherAmount)),payAdjustment=numberOf(event.teacherPayAdjustment);teacherAmount=Math.max(0,baseTeacherAmount+payAdjustment);
    state.teacherPayroll.push({id:'sandbox_pay_'+event.id,eventId:event.id,source:'sandbox',teacherId:event.teacherId,studentId:(event.studentIds||[])[0]||'',date:event.date,occurredAt:event.date+'T'+event.start+':00',studentName:eventDisplayName(event),subject:subjectById(event.subjectId).name||'',lessonPrice:Math.round(lessonPrice),collectedAmount:0,baseTeacherAmount:baseTeacherAmount,teacherPayAdjustment:payAdjustment,teacherPayAdjustmentReason:clean(event.teacherPayAdjustmentReason),teacherAmount:teacherAmount,schoolShare:Math.max(0,Math.round(lessonPrice)-teacherAmount),allotRate:event.specialLesson&&lessonPrice?baseTeacherAmount/lessonPrice:plan.splitType==='ratio'?teacherShareRatio(plan.splitValue):0,hourlyFee:event.specialLesson?baseTeacherAmount:plan.splitType==='fixed'?numberOf(plan.splitValue):0,specialLesson:event.specialLesson===true});
  }

  function renderEventStudentEditActions(event){
    var students=(event.studentIds||[]).map(studentById).filter(function(row){return !!row.id;});
    $('eventStudentEditActions').innerHTML=isReadOnly()||event.type==='rental'||event.type==='trial'?'':students.map(function(row){var phone=clean(row.phone),dial=phone.replace(/[^+0-9]/g,'');return '<span class="event-student-contact">'+(students.length>1?'<span>'+esc(row.name)+'</span>':'')+(phone&&dial?'<a class="event-student-phone" href="tel:'+esc(dial)+'" aria-label="聯絡'+esc(row.name)+'：'+esc(phone)+'">'+esc(phone)+'</a>':'<span class="event-student-phone">'+esc(phone||'未填電話')+'</span>')+'<button type="button" class="btn small outline" data-event-edit-student="'+esc(row.id)+'">編輯基本資料'+(students.length>1?'・'+esc(row.name):'')+'</button></span>';}).join('');
  }
  function fixedTeacherContact(teacher){
    var name=esc(teacher.name||'未設定');
    if(isReadOnly()||!teacher.id)return name;
    var phone=clean(teacher.phone);
    if(!phone)return name;
    var dial=phone.replace(/[\s().-]/g,'');
    if(!/^\+?\d+$/.test(dial))return name+' '+esc(phone);
    return name+' <a class="event-teacher-phone" href="tel:'+dial+'" aria-label="聯絡老師 '+name+'：'+esc(phone)+'">'+esc(phone)+'</a>';
  }
  function eventDetails(event){
    $('eventStudentEditActions').innerHTML='';
    if(afterStudentDetailsReady(event.studentIds||[],function(){eventDetails(findEvent(event.id)||event);},'eventModal',eventDisplayName(event)))return;
    var room=roomById(event.roomId),subject=subjectById(event.subjectId),teacher=teacherById(event.teacherId),student=studentById((event.studentIds||[])[0]),studentLabel=eventStudentNames(event).join('－'),period=periodById(event.tuitionPeriodId),reasons=eventConflictReasons(event,[event.id]);$('eventTypeBadge').textContent=event.specialLesson?'贈送／特殊加課':typeName(event.type);$('eventModalTitle').textContent=eventDisplayName(event);$('eventModalSubtitle').textContent=zhDate(event.date)+' '+weekdayName(event.date)+'・'+event.start+'–'+minToTime(timeToMin(event.start)+event.duration)+'・'+(room.name||'未設定教室');
    renderEventStudentEditActions(event);
    var html='<div class="event-compact-summary">'+(event.type==='rental'?'<div><small>租用人</small><b>'+esc(event.clientName||'未提供')+'</b></div><div><small>預約身分</small><b>'+esc(rentalRoleName(event.rentalRole))+'</b></div><div><small>聯絡電話</small><b>'+esc(event.clientPhone||'未提供')+'</b></div><div><small>租用用途</small><b>'+esc(event.useName||typeName(event.type))+'</b></div><div><small>教室</small><b>'+esc(room.name||'未設定')+'</b></div><div><small>租用金額</small><b>'+money(event.rentalFee)+'</b></div><div><small>收款</small><b>'+esc(rentalPaymentName(event.rentalPaymentStatus))+'</b></div><div><small>預約狀態</small><b>'+esc(rentalStatusName(event))+'</b></div>':event.type==='trial'?'<div><small>體驗者</small><b>'+esc(event.trialName||'未填')+'</b></div><div><small>聯絡電話</small><b>'+esc(event.trialPhone||'未填')+'</b></div><div><small>科目</small><b>'+esc(subject.name||'未設定')+'</b></div><div><small>老師</small><b>'+esc(teacher.name||'未設定')+'</b></div><div><small>體驗費</small><b>'+money(event.trialFee)+'</b></div><div><small>狀態</small><b>'+esc(statusName(event.status))+'</b></div>':event.specialLesson?'<div><small>學生</small><b>'+esc(studentLabel||'未指定')+'</b></div><div><small>科目</small><b>'+esc(subject.name||'未設定')+'</b></div><div><small>老師</small><b>'+esc(teacher.name||'未設定')+'</b></div><div><small>本堂原價</small><b>'+money(event.specialLessonPrice)+'</b></div><div><small>學生收費</small><b>$0・不扣堂</b></div><div><small>老師實領</small><b>'+money(event.specialTeacherPay)+'</b></div>':'<div><small>學生</small><b>'+esc(studentLabel||'未指定')+'</b></div><div><small>科目</small><b>'+esc(subject.name||'未設定')+'</b></div><div><small>固定老師</small><b>'+fixedTeacherContact(teacher)+'</b></div><div><small>本次狀態</small><b>'+esc(statusName(event.status))+'</b></div><div><small>目前期別</small><b>'+(period.id?'第 '+esc(period.periodNo)+' 期':'未指定')+'</b></div><div><small>繳費</small><b>'+(period.id?(periodBalance(period)?'<span class="tuition-due">未繳 '+money(periodBalance(period))+'</span>':'<span class="tuition-paid">已繳清</span>'):'—')+'</b></div>')+'</div>';
    var newPeriodButton=event.type!=='rental'&&!isReadOnly()&&student.id?'<button type="button" class="btn outline" data-event-new-period="'+esc(student.id)+'" data-event-subject="'+esc(event.subjectId)+'">增加期數</button>':'';
    if(event.type!=='rental')html='<div class="status-actions event-command-row">'+newPeriodButton+'<button data-attendance="attended" '+(isReadOnly()?'disabled':'')+'>✓ 簽到</button><button data-attendance="scheduled" '+(isReadOnly()?'disabled':'')+'>取消簽到</button><button data-attendance="leave" '+(isReadOnly()?'disabled':'')+'>請假</button>'+(!isReadOnly()?'<button type="button" data-event-action="copy">增加課程</button><button type="button" data-event-action="cut">單次調課</button>'+(event.type==='fixed'?'<button type="button" data-event-action="permanent">固定調課</button>':'')+'':'')+(student.id&&!isReadOnly()?'<button type="button" data-event-action="irregular">不定時</button><button type="button" data-event-action="stopped">停課</button>':'')+'<button data-attendance="absent" '+(isReadOnly()?'disabled':'')+'>曠課</button></div>'+html;
    if(event.note)html+='<p class="event-note"><b>備註：</b>'+esc(event.note)+'</p>';
    if(event.schoolSponsored){
      html+='<section class="event-pay-override configured"><div><small>免費體驗・老師有薪</small><b>老師實領 '+money(event.schoolSponsoredPay)+'</b><span>學生免費，不扣原期堂數。</span></div></section>';
    }else if(event.type!=='rental'&&!event.specialLesson){var adjustment=numberOf(event.teacherPayAdjustment),adjustmentText=adjustment>0?'增加 '+money(adjustment):adjustment<0?'減少 '+money(Math.abs(adjustment)):'尚未設定';html+='<section class="event-pay-override '+(adjustment?'configured':'')+'"><div><small>本堂特殊老師費用</small><b>'+esc(adjustmentText)+'</b><span>'+(adjustment?esc(event.teacherPayAdjustmentReason||'未填原因'):'可在上課前先設定，簽到後才計入薪資。')+'</span></div>'+(!isReadOnly()?'<button class="btn small secondary" type="button" data-teacher-pay-override="'+esc(event.id)+'">'+(adjustment?'修改設定':'預先設定')+'</button>':'')+'</section>';}
    if(reasons.length)html+='<div class="validation-box has-conflict"><b>排課衝突</b><span>'+reasons.map(esc).join('<br>')+'</span></div>';
    if(event.type!=='rental'&&isReadOnly())html+='<p class="formal-action-hint">請先載入新系統資料，再進行課程操作。</p>';
    else if(event.type==='rental')html+='<div class="status-actions rental-actions"><button data-attendance="attended" '+(isReadOnly()?'disabled':'')+'>租用簽到完成</button><button data-attendance="scheduled" '+(isReadOnly()?'disabled':'')+'>取消簽到</button>'+(!isReadOnly()?'<button data-event-action="rental-room">調動教室</button><button data-event-action="edit">修改租用金額</button>':'')+(event.source==='course-portal'&&event.portalBookingId&&event.canAdminCancel!==false&&event.active!==false?'<button class="danger" data-portal-rental-cancel="'+esc(event.portalBookingId)+'">強制取消租用</button>':!isReadOnly()&&event.active!==false?'<button class="danger" data-event-action="cancel-rental">強制取消租用</button>':'')+'</div>';
    if(student.id)html+='<section class="event-tuition-section"><div class="student-record-heading"><div><h3>學生學費紀錄</h3><p>不必再進第二層；每一期與四堂簽到直接顯示在這裡。</p></div></div>'+tuitionTableHtml(student.id,{eventId:event.id,currentPeriodId:event.tuitionPeriodId,fallbackTeacherId:event.teacherId,subjectId:event.subjectId})+newPeriodButton+'</section>';
    $('eventModalBody').innerHTML=html;
    if(window.YouziCoursePreviewData&&window.YouziCoursePreviewData.mountSoloAttendance){
      window.YouziCoursePreviewData.mountSoloAttendance($('eventModalBody'),event,student,!isReadOnly(),function(solo){setAttendance(event.id,'attended','',solo);});
    }
    $('eventModalFoot').innerHTML=(isSandbox()?'<div><b>本堂 '+esc(event.date)+' '+esc(event.start)+'</b> <button type="button" class="btn small outline" data-event-action="edit">編輯本堂</button> <button type="button" class="btn small danger" data-event-action="delete">刪除本堂</button></div>':'')+'<div class="formal-view-note">'+(isReadOnly()?'資料尚未載入。':'點「第幾期／課程方案」會直接編輯本期期別。')+'</div>';$('eventModal').dataset.eventId=event.id;openModal('eventModal');if(attendanceUpdater&&attendanceUpdater.isPending(attendanceKey(event)))attendancePendingUI({event:event},true);
  }
  function detailLine(label,value){return '<div class="detail-line"><span>'+esc(label)+'</span><b>'+esc(value)+'</b></div>';}
  function teacherPayBase(event){
    var period=periodById(event.tuitionPeriodId),plan=(period.planSnapshot&&Object.keys(period.planSnapshot).length?period.planSnapshot:feeById(period.planId))||{},lessonPrice=lessonFeeForPeriod(period,event),amount=0;
    if(plan.splitType==='ratio')amount=lessonPrice*teacherShareRatio(plan.splitValue);else if(plan.splitType==='fixed')amount=numberOf(plan.splitValue);return Math.max(0,Math.round(amount));
  }
  function renderTeacherPayOverridePreview(){
    var event=findEvent($('teacherPayOverrideEventId').value),base=teacherPayBase(event||{}),type=$('teacherPayOverrideType').value,amount=numberOf($('teacherPayOverrideAmount').value),signed=type==='increase'?amount:type==='decrease'?-amount:0;$('teacherPayOverrideAmount').disabled=type==='none';$('teacherPayOverrideReason').disabled=type==='none';$('teacherPayOverridePreview').innerHTML='<b>簽到後薪資預覽</b><span>原拆帳 '+money(base)+(signed>0?' ＋ '+money(signed):signed<0?' － '+money(Math.abs(signed)):'')+' ＝ 老師本堂所得 '+money(Math.max(0,base+signed))+'</span>';
  }
  function openTeacherPayOverride(eventId){
    if(!writable('設定本堂特殊老師費用'))return;var event=findEvent(eventId);if(!event)return;$('teacherPayOverrideEventId').value=event.id;var adjustment=numberOf(event.teacherPayAdjustment);$('teacherPayOverrideType').value=adjustment>0?'increase':adjustment<0?'decrease':'none';$('teacherPayOverrideAmount').value=Math.abs(adjustment);$('teacherPayOverrideReason').value=event.teacherPayAdjustmentReason||'';$('teacherPayOverrideTitle').textContent=eventDisplayName(event)+'・本堂特殊老師費用';renderTeacherPayOverridePreview();closeModal('eventModal');openModal('teacherPayOverrideModal');
  }

  function studentCourseStatusLabel(student){
    var period=latestPeriod(student.id),day=todayKey();
    if(student.active===false||(state.stoppedCourseReceivables||[]).some(function(row){return row.status==='active'&&row.studentId===student.id&&row.teacherId===period.teacherId&&(!row.subjectId||row.subjectId===period.subjectId)&&row.effectiveDate<=day;}))return '已停課';
    if(window.YouziCoursePreviewData.activeIrregularCourses(state.irregularCourses,day,period.teacherId).some(function(row){return row.subjectId===period.subjectId&&(row.studentIds||[]).indexOf(student.id)>=0;}))return '不定時';
    return '上課中';
  }
  // student-irregular-entry-v1-20261001: reuse the teacher-synced lesson settings API.
  var studentIrregularChoices=[];
  function studentIrregularCourseChoices(studentId,startDate,days){
    var found=new Map();
    for(var offset=0;offset<=days;offset++)effectiveEventsForDate(shiftDate(startDate,offset)).forEach(function(event){
      if(event.type==='rental'||!event.teacherId||!event.subjectId||isHiddenEvent(event)||(event.studentIds||[]).indexOf(studentId)<0)return;
      var key=event.subjectId+'|'+event.teacherId;
      if(!found.has(key))found.set(key,Object.assign({},event,{studentIds:[studentId]}));
    });
    return Array.from(found.values());
  }
  function openStudentIrregularSettings(){
    if(!writable('設為不定時'))return;
    var studentId=currentStudentId,start=todayKey(),end=shiftDate(start,84);
    runUiOperation('正在讀取學生課程…',null,async function(){
      var slice=await window.YouziCoursePreviewData.refreshWorkspaceSlice({manualSyncPin:storedMigrationPin(),studentIds:[studentId],followup:true,calendarScopes:[{startDate:start,endDate:end,studentIds:[studentId]}]});
      window.YouziCoursePreviewData.applyWorkspaceSlice(state,slice);
      if(currentStudentId!==studentId||!$('studentModal').classList.contains('open'))return;
      studentIrregularChoices=studentIrregularCourseChoices(studentId,start,84);
      renderStudentModal();
      var choices=studentIrregularChoices.map(function(event,index){
        var already=window.YouziCoursePreviewData.activeIrregularCourses(state.irregularCourses,start,event.teacherId).some(function(row){return row.subjectId===event.subjectId&&(row.studentIds||[]).indexOf(studentId)>=0;});
        return '<button class="btn outline" type="button" data-student-irregular-course="'+index+'" '+(already?'disabled':'')+'>'+esc(subjectById(event.subjectId).name)+'・'+esc(teacherById(event.teacherId).name)+'（'+(already?'已是不定時':'設為不定時')+'）</button>';
      }).join('');
      $('studentModalBody').insertAdjacentHTML('afterbegin','<section class="student-section"><h3>設為不定時</h3><p>選擇要調整的科目與老師。從今天起釋出固定時段，已約定的單堂課及學費、簽到紀錄保留，並同步老師端。</p><div class="status-actions">'+(choices||'<p>目前沒有可調整的課程，請先確認學生的科目與老師排課；已設為不定時的學生可在日表的不定時學生名單查看。</p>')+'</div></section>');
    });
  }
  function setStudentCourseMode(event,mode){
    if(!writable("修改課程"))return;
    var ids=event.studentIds||[],studentId=ids[0];if(!studentId||!event.teacherId||!event.subjectId)return;
    if(ids.length>1){var choice=window.prompt('請選擇要變更的學生：\n'+ids.map(function(id,index){return (index+1)+'．'+studentById(id).name;}).join('\n'),'1');if(choice===null)return;var index=Number(choice)-1;if(!Number.isInteger(index)||index<0||index>=ids.length){toast('請選擇有效的學生編號','','error');return;}studentId=ids[index];}
    var label=mode==='irregular'?'不定時':'停課',name=studentById(studentId).name;
    if(!window.confirm(name+'・'+subjectById(event.subjectId).name+'・'+teacherById(event.teacherId).name+'\n確定從今天起設為「'+label+'」？'+(mode==='irregular'?'未來固定時段會釋出，已約定的單堂課保留。':'未來這位老師的此科目課程會停止。')+'既有學費、簽到與薪資紀錄保留，老師端會同步。'))return;
    runUiOperation('正在設為'+label+'…',null,async function(){
      var saved=await window.YouziCoursePreviewData.saveLessonSettings({kind:'studentMode',mode:mode,studentId:studentId,teacherId:event.teacherId,subjectId:event.subjectId,date:event.date,sourceEventId:event.sourceId||event.id,manualSyncPin:storedMigrationPin()});
      if(!saved||saved.ok!==true)throw new Error('尚未確認儲存，請重試。');
      closeModal('eventModal');
      await refreshSavedWorkspace({studentIds:[studentId],followup:true,calendarScopes:[{startDate:state.dataMeta&&state.dataMeta.rangeStart||shiftDate(state.currentDate||todayKey(),-240),endDate:state.dataMeta&&state.dataMeta.rangeEnd||shiftDate(state.currentDate||todayKey(),420),studentIds:[studentId]}]});
      renderCalendar();renderStudents();if(currentStudentId===studentId&&$('studentModal').classList.contains('open')){$('studentModalSubtitle').textContent=(studentById(studentId).phone||'未填手機')+'・'+studentCourseStatusLabel(studentById(studentId));renderStudentModal();}toast('已設為'+label,'老師端已同步。');
    });
  }
  function persistLessonSettings(row,fields){
    runUiOperation('正在保存雲端課程設定…',null,async function(){
      var saved=await window.YouziCoursePreviewData.saveLessonSettings(Object.assign({manualSyncPin:storedMigrationPin(),date:row.date,teacherId:row.teacherId,sourceEventId:row.portalBookingId||row.sourceId||row.id,sourceCourseId:row.sourceCourseId||'',bookingId:row.portalBookingId||''},fields));
      if(!saved||saved.ok!==true)throw new Error('尚未確認儲存，請重試。');
      if(fields.kind==='rentalStatus'){var current=materializeEvent(findEvent(row.id)||row);Object.assign(current,saved.fields||{status:fields.status,rentalPaymentStatus:fields.status==='attended'?'paid':'unpaid'});closeModal('eventModal');renderCalendar();scheduleWorkspaceSave();toast(current.status==='attended'?'租用簽到完成':'已取消簽到','');return;}
      await refreshSavedWorkspace({studentIds:row.studentIds||[],payrollScopes:row.teacherId?[{teacherId:row.teacherId,date:row.date}]:[],calendarScopes:[{startDate:row.date,endDate:row.date}]});
      closeModal('eventModal');closeModal('teacherPayOverrideModal');renderCalendar();toast('課程設定已保存至雲端','已重新讀取共用資料。');
    });
  }
  function submitTeacherPayOverride(event){
    event.preventDefault();if(!writable('儲存本堂特殊老師費用'))return;
    var row=findEvent($('teacherPayOverrideEventId').value),type=$('teacherPayOverrideType').value,amount=numberOf($('teacherPayOverrideAmount').value),reason=$('teacherPayOverrideReason').value.trim(),signed=type==='increase'?amount:type==='decrease'?-amount:0;
    if(type!=='none'&&(!amount||!reason)){toast('資料未完成','設定增加或減少時，必須填寫金額與原因。','error');return;}
    persistLessonSettings(row,{kind:'teacherPay',amount:signed,reason:signed?reason:''});
  }

  function rentalRoomMoveAllowed(event){return !!event&&event.type==='rental'&&event.active!==false&&!isNonOccupyingEvent(event)&&normalizedStatus(event.status)!=='attended';}
  function openRentalRoomMove(source){
    if(!writable('調動教室'))return;
    if(!rentalRoomMoveAllowed(source)){toast('無法調動教室','已簽到的租用請先取消簽到。','error');return;}
    closeModal('eventModal');
    if(!window.matchMedia('(max-width:780px)').matches){state.clipboard={mode:'rental-room',eventId:source.id,event:clone(source)};renderCalendar();toast('已選擇調動教室','請點目標教室的空白格貼上；取消前不會改變原租用。');return;}
    var old=$('rentalRoomMoveModal');if(old)old.remove();
    var panel=document.createElement('div');panel.id='rentalRoomMoveModal';panel.className='modal-backdrop open';panel.setAttribute('role','dialog');panel.setAttribute('aria-label','調動教室');
    panel.innerHTML='<div class="modal"><header class="modal-head"><div><h2>調動教室</h2><p>'+esc(eventDisplayName(source))+' · '+esc(source.date+' '+source.start)+'–'+esc(minToTime(timeToMin(source.start)+numberOf(source.duration)))+'</p></div></header><div class="modal-body"><p>原教室：'+esc(roomById(source.roomId).name)+'</p><div class="field"><label for="rentalMoveRoom">新教室</label><select id="rentalMoveRoom">'+activeRooms().filter(function(room){return roomKindOf(room)==='normal';}).map(function(room){var blocked=eventConflictReasons(Object.assign({},source,{roomId:room.id}),[source.id]).length>0;return '<option value="'+esc(room.id)+'"'+(room.id===source.roomId?' selected':'')+(blocked?' disabled':'')+'>'+esc(room.name)+(blocked?'（時段不可用）':'')+'</option>';}).join('')+'</select></div><p>保留原日期、時間、租用時長與金額，只更換教室。</p></div><footer class="modal-foot"><button class="btn" data-rental-move-close>取消</button><button class="btn primary" data-rental-move-save>確認調動</button></footer></div>';
    document.body.appendChild(panel);
    panel.querySelector('[data-rental-move-close]').onclick=function(){panel.remove();};
    panel.querySelector('[data-rental-move-save]').onclick=function(){moveRentalRoom(source,panel.querySelector('select').value,panel);};
  }
  function moveRentalRoom(source,roomId,panel){
    source=findEvent(source.id)||source;
    if(!writable('調動教室')||!rentalRoomMoveAllowed(source)){toast('無法調動教室','請重新確認租用狀態。','error');return;}
    if(roomId===source.roomId){toast('請選擇不同教室','','error');return;}
    if(roomKindOf(roomById(roomId))!=='normal'){toast('請選擇實體教室','','error');return;}
    var target=Object.assign({},source,{roomId:roomId}),reasons=eventConflictReasons(target,[source.id]);
    if(reasons.length){toast('無法調動教室',reasons.join('；'),'error');return;}
    if(!panel&&!window.confirm('將 '+eventDisplayName(source)+' 調動至 '+roomById(roomId).name+'？日期、時間與金額維持不變。'))return;
    runUiOperation('正在調動教室…',panel&&panel.querySelector('[data-rental-move-save]'),async function(){
      var result=await window.YouziCoursePreviewData.saveLessonSettings({manualSyncPin:storedMigrationPin(),kind:'rentalRoom',date:source.date,sourceEventId:source.portalBookingId||source.sourceId||source.id,sourceCourseId:source.sourceCourseId||'',bookingId:source.portalBookingId||'',sourceRoomId:source.roomId,roomId:roomId});
      if(!result||result.ok!==true)throw new Error('教室調動尚未儲存，請重試。');
      Object.assign(materializeEvent(findEvent(source.id)||source),result.fields||{roomId:roomId});
      state.clipboard=null;if(panel)panel.remove();renderCalendar();scheduleWorkspaceSave();toast('教室已調動','原日期、時間及金額均保留。');
    });
  }
  function eventAction(action){var event=findEvent($('eventModal').dataset.eventId);if(!event)return;if(!writable('修改課程'))return;if(action==='rental-room'){openRentalRoomMove(event);return;}if(action==='irregular'||action==='stopped'){setStudentCourseMode(event,action);return;}if(action==='cancel-rental'){if(event.status==='attended'){toast('請先取消簽到','再取消這筆租用。','error');return;}if(window.confirm('確定強制取消這筆租用並釋放時段嗎？'))runUiOperation('正在取消租用…',null,async function(){await persistScheduleChange(event,{source:event,mode:'delete'});closeModal('eventModal');toast('租用已取消','教室時段已釋放。');});return;}if(action==='permanent'){closeModal('eventModal');openPermanentSchedule(event);return;}if(action==='edit'){closeModal('eventModal');openSchedule({event:event});}if(action==='copy'||action==='cut'){if(action==='cut'&&state.attendance.some(function(row){return row.eventId===event.id&&normalizedStatus(row.status)==='attended';})){toast('目前不能調課','這堂已經簽到，請先取消簽到再調課。','error');return;}state.clipboard={mode:action,eventId:event.id,event:clone(event)};closeModal('eventModal');renderCalendar();toast(action==='cut'?'已選擇單次調課':'已選擇增加課程','請點新的教室與時間格；取消前不會改變原課程。');}if(action==='delete'){event=materializeEvent(event);if(state.attendance.some(function(row){return row.eventId===event.id&&normalizedStatus(row.status)==='attended';})){toast('無法刪除這一次課程','已有簽到紀錄，請先取消簽到再刪除。','error');return;}if(window.confirm('確定只刪除這一次課程嗎？固定課規則與其他日期不受影響。')){runUiOperation('正在刪除雲端課程…',null,async function(){await persistScheduleChange(event,{source:event,mode:'delete'});closeModal('eventModal');toast('已刪除這一次課程','固定課的其他日期仍會照常保留。');});}}}
  function pasteToSlot(roomId,start){
    var clip=state.clipboard,source=clip&&(findEvent(clip.eventId)||clone(clip.event));if(!clip||!source)return false;if(clip.mode==='rental-room'){moveRentalRoom(source,roomId);return true;}if(clip.mode==='copy'&&source.type!=='rental'){state.clipboard=null;openSchedule({copy:Object.assign({},source,{date:state.currentDate,start:start,roomId:roomId,type:'single',frequency:'once',duration:60})});return true;}var target=Object.assign({},source,{id:uid('event'),dynamic:false,recurrenceKey:'',seriesId:source.seriesId||'',date:state.currentDate,roomId:roomId,start:start,status:'scheduled',type:source.type==='rental'?'rental':'single',frequency:'once',movedFrom:source.date+' '+source.start}),reasons=eventConflictReasons(target,clip.mode==='cut'?[source.id]:[]);if(reasons.length){toast('無法放到這個格子',reasons.join('；'),'error');return true;}
    clip.operationId=clip.operationId||uid('schedule');
    runUiOperation(clip.mode==='cut'?'正在保存雲端調課…':'正在保存雲端加課…',null,async function(){
      await persistScheduleChange(target,{operationId:clip.operationId,source:clip.mode==='cut'?source:null});
      state.clipboard=null;renderCalendar();toast('課表已保存至雲端','尚未簽到的課程不會扣堂或計薪。');
    });return true;
  }

  function latestPeriod(studentId,subjectId,regularOnly){return state.tuitionPeriods.filter(function(row){return row.studentId===studentId&&(!subjectId||row.subjectId===subjectId)&&(!regularOnly||!isTrialPeriod(row));}).sort(function(a,b){return clean(b.startDate).localeCompare(clean(a.startDate))||numberOf(b.periodNo)-numberOf(a.periodNo);})[0]||{};}
  function studentPageIndex(){
    var meta=state.sandboxMeta||{},dataMeta=state.dataMeta||{},today=todayKey();
    var key=[today,state.students.length,state.tuitionPeriods.length,state.events.length,state.recurringRules.length,state.attendance.length,clean(meta.updatedAt),clean(dataMeta.runId)].join('|');
    if(studentPageIndex.cache&&studentPageIndex.key===key)return studentPageIndex.cache;
    var periodsByStudent=new Map(),latestByStudent=new Map(),dueByStudent=new Set(),lowByStudent=new Set();
    state.tuitionPeriods.forEach(function(period){
      var studentId=clean(period.studentId),list=periodsByStudent.get(studentId)||[];list.push(period);periodsByStudent.set(studentId,list);
      if(periodBalance(period)>0)dueByStudent.add(studentId);
      var prior=latestByStudent.get(studentId),newer=!prior||clean(period.startDate).localeCompare(clean(prior.startDate))>0||(clean(period.startDate)===clean(prior.startDate)&&numberOf(period.periodNo)>numberOf(prior.periodNo));
      if(newer)latestByStudent.set(studentId,period);
    });
    latestByStudent.forEach(function(period,studentId){if(period.id&&periodRemaining(period)<=1)lowByStudent.add(studentId);});
    var subjectMap=new Map(state.subjects.map(function(row){return [row.id,row];})),teacherMap=new Map(state.teachers.map(function(row){return [row.id,row];}));
    var scheduledStudentIds=new Set(),end=shiftDate(today,180);
    state.events.forEach(function(event){var date=dateKey(event.date);if(date<today||date>end||isHiddenEvent(event)||isNonOccupyingEvent(event))return;(event.studentIds||[]).forEach(function(id){scheduledStudentIds.add(id);});});
    state.recurringRules.forEach(function(rule){if(rule.active===false||(rule.endDate&&rule.endDate<today))return;(rule.studentIds||[]).forEach(function(id){scheduledStudentIds.add(id);});});
    var nextByStudent=new Map();
    for(var offset=0;offset<=180&&nextByStudent.size<scheduledStudentIds.size;offset++){
      effectiveEventsForDate(shiftDate(today,offset)).forEach(function(event){
        if(isHiddenEvent(event)||isNonOccupyingEvent(event))return;
        (event.studentIds||[]).forEach(function(id){if(!nextByStudent.has(id))nextByStudent.set(id,event);});
      });
    }
    var rows=state.students.map(function(student){
      var periods=periodsByStudent.get(student.id)||[],latest=latestByStudent.get(student.id)||{},subject=subjectMap.get(latest.subjectId)||{},teacher=teacherMap.get(latest.teacherId)||{};
      return {student:student,periods:periods,latest:latest,subject:subject,teacher:teacher,event:nextByStudent.get(student.id)||{},due:dueByStudent.has(student.id),low:lowByStudent.has(student.id),hay:(student.name+' '+(student.phone||'')+' '+periods.map(function(row){return (subjectMap.get(row.subjectId)||{}).name||'';}).join(' ')).toLowerCase()};
    });
    var result={rows:rows,latestByStudent:latestByStudent,dueByStudent:dueByStudent,lowByStudent:lowByStudent,nextByStudent:nextByStudent};
    studentPageIndex.key=key;studentPageIndex.cache=result;return result;
  }
  function nextEvent(studentId){return studentPageIndex().nextByStudent.get(studentId)||{};}
  var recentStudentsData=null,recentStudentsPromise=null,studentHistoryMode=false;
  function renderRecentStudents(){
    if(!recentStudentsData){
      renderStudentDirectoryMetrics();$('studentRows').innerHTML='<tr><td colspan="7">正在讀取學生資料…</td></tr>';
      if(!recentStudentsPromise){recentStudentsPromise=window.YouziCoursePreviewData.loadRecentStudents().then(function(loaded){recentStudentsData=loaded;if(currentView==='students'&&!clean($('studentSearch').value)&&$('studentPaymentFilter').value==='due')renderRecentStudents();}).catch(function(error){if(currentView!=='students'||clean($('studentSearch').value)||$('studentPaymentFilter').value!=='due')return;$('studentRows').innerHTML='<tr><td colspan="7">學生資料讀取失敗，請重新開啟此頁重試。</td></tr>';toast('學生資料讀取失敗',clean(error.message),'error');}).finally(function(){recentStudentsPromise=null;});}
      return;
    }
    var data=recentStudentsData,search=clean($('studentSearch').value).toLowerCase(),filter=$('studentPaymentFilter').value,subjects=new Map(data.subjects.map(function(row){return [row.id,row];})),teachers=new Map(data.teachers.map(function(row){return [row.id,row];})),periodsByStudent=new Map();
    data.tuitionPeriods.forEach(function(period){var current=!calendarPartial()?state.tuitionPeriods.find(function(row){return row.id===period.id;}):null;period=current||period;var rows=periodsByStudent.get(period.studentId)||[];rows.push(period);periodsByStudent.set(period.studentId,rows);});
    var items=data.students.map(function(student){var periods=(periodsByStudent.get(student.id)||[]).sort(function(a,b){return numberOf(b.periodNo)-numberOf(a.periodNo)||clean(b.startDate).localeCompare(clean(a.startDate));}),period=periods[0]||{},subject=subjects.get(period.subjectId)||{},teacher=teachers.get(period.teacherId)||{};return {student:student,period:period,subject:subject,teacher:teacher,due:periods.some(function(row){return periodBalance(row)>0;}),low:period.id&&periodRemaining(period)<=1,hay:[student.name,student.phone].concat(periods.map(function(row){return (subjects.get(row.subjectId)||{}).name;})).join(' ').toLowerCase()};});
    renderStudentDirectoryMetrics();
    items=items.filter(function(item){return (!search||item.hay.indexOf(search)>=0)&&(filter!=='due'||item.due)&&(filter!=='low'||item.low)&&(filter!=='active'||item.student.active!==false);}).sort(function(a,b){return bySort(a.student,b.student);});
    $('studentRows').innerHTML=items.map(function(item){var student=item.student,period=item.period,event={};return '<tr><td><b>'+esc(student.name)+'</b><small>'+(student.active===false?'已停課':'上課中')+'</small></td><td>'+esc(student.phone||'未填')+'</td><td>'+esc(item.subject.name||'未記錄科目')+'<small>'+esc(item.teacher.name||'未指定老師')+'</small></td><td>'+(period.id?period.usedCount+' / '+period.lessonCount+'<small>剩 '+periodRemaining(period)+' 堂</small>':'—')+'</td><td>'+(period.id?money(periodPaid(period))+' / '+money(periodNetExpectedAmount(period))+'<small>'+(periodBalance(period)?'尚欠 '+money(periodBalance(period)):'已繳清')+'</small>':'—')+'</td><td>'+(event.id?esc(event.date+' '+event.start):calendarPartial()?'點開紀錄查看':'尚未排課')+'</td><td><button class="btn small secondary" data-student-id="'+esc(student.id)+'">查看學費紀錄</button></td></tr>';}).join('')||'<tr><td colspan="7">目前沒有符合的學生。</td></tr>';
  }
  var studentDirectorySummary=null,studentDirectorySummaryAt=0,studentDirectorySummaryPending=null,studentSearchRequest=0;
  function renderStudentDirectoryMetrics(){
    var summary=studentDirectorySummary;
    $('studentMetrics').innerHTML='<button type="button" class="card metric" style="text-align:left;cursor:pointer" id="showActiveStudents"><span>目前在學人數（課表內）</span><strong>'+esc(summary?summary.activeCount:'…')+'</strong></button><button type="button" class="card metric" style="text-align:left;cursor:pointer" id="showIrregularStudents"><span>不定時上課人數</span><strong>'+esc(summary?summary.irregularCount:'…')+'</strong></button><button type="button" class="btn outline" id="showUnpaidStudents">尚有未繳・點選查詢</button>';
    $('showActiveStudents').onclick=function(){showEnrollmentStudents('active');};
    $('showIrregularStudents').onclick=function(){showEnrollmentStudents('irregular');};
    $('showUnpaidStudents').onclick=function(){$('studentSearch').value='';$('studentPaymentFilter').value='due';recentStudentsData=null;renderStudents();};
  }
  function showEnrollmentStudents(kind){
    $('studentSearch').value='';$('studentPaymentFilter').value='all';
    $('studentDirectoryHead').innerHTML='<tr><th>學生</th><th>聯絡方式</th><th colspan="4">科目／老師</th><th>操作</th></tr>';
    var request=++studentSearchRequest,label=kind==='irregular'?'不定時上課名單':'目前在學名單';
    $('studentRows').innerHTML='<tr><td colspan="7">正在讀取'+label+'…</td></tr>';
    window.YouziCoursePreviewData.loadStudentDirectory('',kind).then(function(result){
      if(request!==studentSearchRequest||currentView!=='students')return;
      studentDirectorySummary=result;studentDirectorySummaryAt=Date.now();renderStudentDirectoryMetrics();
      var rows=result.students||[],count=kind==='irregular'?result.irregularCount:result.activeCount;
      rows.forEach(function(row){if(!state.students.some(function(existing){return existing.id===row.id;}))state.students.push({id:row.id,name:row.name,phone:row.phone,active:true});});
      $('studentRows').innerHTML='<tr><td colspan="7"><b>'+label+'・'+count+' 人次</b></td></tr>'+ (rows.map(function(row){return '<tr><td><b>'+esc(row.name)+'</b>'+(row.personCount>1?'<small>團體班・'+row.personCount+' 位</small>':'')+'</td><td>'+esc(row.phone||'未填')+'</td><td colspan="4">'+esc(row.subjectName)+'<small>'+esc((row.teacherNames||[]).join('、'))+'</small></td><td><button class="btn small secondary" data-student-id="'+esc(row.id)+'">查看學費紀錄</button></td></tr>';}).join('')||'<tr><td colspan="7">目前沒有符合的學生。</td></tr>');
    }).catch(function(error){if(request!==studentSearchRequest||currentView!=='students')return;$('studentRows').innerHTML='<tr><td colspan="7">名單讀取失敗，請再點選人數重試。</td></tr>';toast('名單讀取失敗',clean(error.message),'error');});
  }
  function renderStudents(){
    $('studentDirectoryHead').innerHTML='<tr><th>學生</th><th>聯絡方式</th><th>目前科目／老師</th><th>本期堂數</th><th>本期學費</th><th>下次上課</th><th>操作</th></tr>';
    var api=window.YouziCoursePreviewData,query=clean($('studentSearch').value),filter=$('studentPaymentFilter').value,request=++studentSearchRequest;
    studentHistoryMode=false;
    var low=$('studentPaymentFilter').querySelector('option[value="low"]');if(low)low.remove();
    $('studentSearch').placeholder='輸入學生姓名，一個字即可搜尋';
    renderStudentDirectoryMetrics();
    if((!studentDirectorySummary||Date.now()-studentDirectorySummaryAt>30000)&&!studentDirectorySummaryPending){
      studentDirectorySummaryPending=api.loadStudentDirectory('').then(function(result){studentDirectorySummary=result;studentDirectorySummaryAt=Date.now();if(state.dataMode==='empty'){state.dataMode='migration';updateModeUI();}if(currentView==='students')renderStudentDirectoryMetrics();}).catch(function(error){$('studentMetrics').innerHTML='<span>人數暫時無法讀取，重新進入可重試。</span>';toast('人數讀取失敗',clean(error.message),'error');}).finally(function(){studentDirectorySummaryPending=null;});
    }
    if(!query){
      if(filter==='due'){renderRecentStudents();return;}
      $('studentRows').innerHTML='<tr><td colspan="7">輸入學生姓名（可只輸入一個字），或點選上方人數／「尚有未繳」。</td></tr>';return;
    }
    $('studentRows').innerHTML='<tr><td colspan="7">搜尋學生中…</td></tr>';
    api.loadStudentDirectory(query).then(function(result){
      if(request!==studentSearchRequest||currentView!=='students')return;
      renderStudentDirectoryMetrics();
      var rows=result.students.filter(function(row){return filter!=='active'||row.active;});
      // Merge identity only. A chosen student's ledger is fetched by openStudent.
      result.students.forEach(function(row){if(!state.students.some(function(existing){return existing.id===row.id;}))state.students.push(row);});
      $('studentRows').innerHTML=rows.map(function(row){return '<tr><td><b>'+esc(row.name)+'</b><small>'+(row.active?(row.irregular?'不定時上課':'上課中'):'已停課')+'</small></td><td>'+esc(row.phone||'未填')+'</td><td colspan="4">點選查看個別學生的科目與學費紀錄</td><td><button class="btn small secondary" data-student-id="'+esc(row.id)+'">查看學費紀錄</button></td></tr>';}).join('')||'<tr><td colspan="7">沒有符合姓名的學生。</td></tr>';
      if(result.total>200)$('studentRows').innerHTML+='<tr><td colspan="7">符合 '+result.total+' 筆，先顯示 200 筆，請再輸入名字縮小範圍。</td></tr>';
    }).catch(function(error){if(request!==studentSearchRequest)return;$('studentRows').innerHTML='<tr><td colspan="7">搜尋未完成，請重新輸入姓名再試。</td></tr>';toast('搜尋失敗',clean(error.message),'error');});
  }
  function metric(label,value,small){return '<article class="card metric"><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong><small>'+esc(small)+'</small></article>';}

  function openStudent(id,tab,subjectId){if(afterStudentDetailsReady([id],function(){openStudent(id,tab,subjectId);},'studentModal',studentById(id).name))return;currentStudentId=id;currentStudentSubject=clean(subjectId);studentTab=tab||'profile';var student=studentById(id);if(!student.id)return;$('studentModalTitle').textContent=student.name;$('studentModalSubtitle').textContent=(student.phone||'未填手機')+'・'+(studentCourseStatusLabel(student));renderStudentModal();openModal('studentModal');}
  function periodLessonSlots(period){
    var unitMinutes=window.YouziLessonUnits?window.YouziLessonUnits.unitMinutes(period):60;
    if(window.YouziLessonUnits){
      var ledger=window.YouziLessonUnits,records=ledger.periodRows(state.attendance.filter(function(row){return ['attended','absent'].indexOf(normalizedStatus(row.status))>=0;}),period.id);
      if((unitMinutes===30||records.some(function(row){return ledger.units(row)!==1;}))){
        var grid=ledger.slots(period,records);return '<div class="lesson-slots">'+grid.map(function(parts,index){var used=parts.reduce(function(sum,row){return sum+row.slotUnits;},0),adjustment=(period.lessonAdjustments||[]).find(function(row){return numberOf(row.slotNo)===index+1;});if(adjustment)return '<div class="lesson-slot '+(adjustment.type==='refund'?'refunded':'voided')+'"><small>第 '+(index+1)+' 堂</small><b>'+esc(adjustment.date||'—')+'</b><em>'+(adjustment.type==='refund'?'已退費':'已作廢')+'</em></div>';return '<div class="lesson-slot'+(used?' completed':' pending')+'"><small>第 '+(index+1)+' 格・'+unitMinutes+'分鐘</small>'+parts.map(function(row){return '<span class="half-hour-entry">'+esc(row.date)+' '+esc(row.startTime||'')+'<br>'+row.slotUnits*unitMinutes+'分鐘・'+(normalizedStatus(row.status)==='absent'?'曠課扣課':row.late?'補簽到｜補 '+esc(row.date)+' 的課':'已簽到')+(row.soloLesson?'<br>單人・'+esc(row.soloLesson.memberName)+' '+money(row.soloLesson.amount):'')+'</span>';}).join('')+(used<1?'<em>剩餘'+(1-used)*unitMinutes+'分鐘</em>':'')+'</div>';}).join('')+'</div>';
      }
    }

    var attended=state.attendance.filter(function(row){return row.periodId===period.id&&normalizedStatus(row.status)==='attended';}).sort(function(a,b){return clean(a.date).localeCompare(clean(b.date))||numberOf(a.lessonNo)-numberOf(b.lessonNo);}),adjustments=period.lessonAdjustments||[],count=Math.max(1,numberOf(period.lessonCount)||4),html='<div class="lesson-slots">';
    for(var index=0;index<count;index++){var slotNo=index+1,adjustment=adjustments.find(function(row){return numberOf(row.slotNo)===slotNo;}),row=attendanceAtSlot(period.id,slotNo),date=row&&clean(row.date).replace(/-/g,'/'),kind=adjustment?(adjustment.type==='refund'?' refunded':' voided'):row?' completed':' pending',label=adjustment?(adjustment.type==='refund'?'已退費':'已作廢'):row&&row.soloLesson?'單人・'+esc(row.soloLesson.memberName)+'<br>'+money(row.soloLesson.amount):row?'已上課':'尚未上課';if(!adjustment&&row&&row.soloLesson)kind+=' solo';html+='<button type="button" class="lesson-slot'+kind+'" data-lesson-period="'+esc(period.id)+'" data-lesson-slot="'+slotNo+'" '+(isSandbox()?'':'disabled')+'><small>第 '+slotNo+' 堂</small><b>'+(adjustment?esc(clean(adjustment.date).replace(/-/g,'/')||'—'):row?esc(date):'—')+'</b><em>'+label+'</em></button>';}
    return html+'</div>';
  }
  function tuitionTableHtml(studentId,options){
    options=options||{};
    var periods=state.tuitionPeriods.filter(function(row){return row.studentId===studentId&&(!Object.prototype.hasOwnProperty.call(options,'subjectId')||row.subjectId===options.subjectId);}).sort(function(a,b){return numberOf(a.periodNo)-numberOf(b.periodNo);}),latest=periods.length?periods[periods.length-1]:{},rows=periods.map(function(period){
      var transactions=(period.transactions||[]).map(function(tx,index){return {row:tx,index:index};}).sort(function(a,b){return clean(a.row.date).localeCompare(clean(b.row.date));}),payments=transactions.filter(function(entry){return entry.row.type!=='refund';}),latestPayment=payments.length?payments[payments.length-1]:null,receiptButton=function(entry){if(!entry)return '';var tx=entry.row,receiptUrl=clean(tx.receiptImageUrl);return '<button type="button" class="btn small outline tuition-receipt-button" data-tuition-receipt-url="'+esc(receiptUrl)+'" data-tuition-receipt-period="'+esc(period.id)+'" data-tuition-receipt-transaction="'+esc(tx.id)+'" data-tuition-receipt-index="'+entry.index+'">收據</button>';},transactionHtml=transactions.map(function(entry){var tx=entry.row,method=displayTransactionMethod(tx.method);return '<span class="payment-line"><time>'+esc(tx.date||'未填日期')+'</time><b>'+esc(tx.type==='refund'?'退款':'收費')+' '+money(tx.amount)+'</b>'+(method?'<small>'+esc(method)+'</small>':'')+(tx.type==='refund'&&(tx.lessonSlotNos||[]).length?'<small>已退 '+tx.lessonSlotNos.length+' 堂</small>':'')+(isSandbox()&&tx.type==='refund'&&!(tx.lessonSlotNos||[]).length?'<button type="button" class="btn small outline" data-refund-link="'+esc(period.id)+'" data-refund-index="'+entry.index+'">修正退費課堂</button>':'')+(isSandbox()?'<button type="button" class="btn small outline" data-transaction-correct="'+esc(period.id)+'" data-transaction-index="'+entry.index+'">修正紀錄</button>':'')+'</span>';}).join('')||'<small class="no-payment">尚無收退款紀錄</small>',planName=clean((period.planSnapshot||{}).name)||clean(feeById(period.planId).name)||'既有收費方案',balance=periodBalance(period),paymentStatus=balance>0?'<b class="tuition-due">未繳 '+money(balance)+'</b>':'<span class="tuition-paid">已繳清</span>',payment='<span class="payment-summary">'+paymentStatus+receiptButton(latestPayment)+'</span>',actions=isSandbox()?'<div class="period-course-actions"><button type="button" class="btn small outline" data-period-edit="'+esc(period.id)+'">編輯本期</button><button type="button" class="btn small danger" data-period-delete="'+esc(period.id)+'">刪除本期</button></div>':'';
      if(isTrialPeriod(period)){
        payment='<span class="tuition-paid">免費體驗・家長 $0</span>';transactionHtml='';
        if(!trialPeriodEditable(period))actions='';
      }else if(period.passPayment){
        var stamp=period.passPayment, pending=stamp.status==='pending';
        payment=pending?'<span class="payment-summary">上課證補登待確認</span>':payment;
        transactionHtml='<span class="payment-line"><time>'+esc(stamp.paidDate)+'</time><b>'+money(stamp.amount)+'</b><small>'+(pending?'待教室查核，請勿重複收費':'依原收費章補登')+'</small></span>';
        actions='';
      }
      if(period.soloBaseExpectedAmount!=null){
        payment='<span class="solo-payment">本期應收 '+money(periodNetExpectedAmount(period))+
          (period.soloCreditApplied?' · 已折抵 '+money(period.soloCreditApplied):'')+
          (period.soloCredit?' · 多繳 '+money(period.soloCredit):'')+'</span>'+payment;
      }
      return '<tr class="tuition-period-row'+(period.id===latest.id?' latest':'')+'"><td><button type="button" class="period-course-button" '+(isSandbox()&&!period.passPayment&&(!isTrialPeriod(period)||trialPeriodEditable(period))?'data-period-edit="'+esc(period.id)+'"':'disabled')+'><b>第 '+esc(period.periodNo)+' 期・'+esc(subjectById(period.subjectId).name||'未設定科目')+'</b><small>'+esc(planName)+'</small></button>'+actions+'</td><td><div class="payment-status-cell">'+payment+transactionHtml+'</div></td><td>'+(isTrialPeriod(period)?'<span class="tuition-readonly">免收費</span>':period.passPayment?'<span class="tuition-readonly">上課證核對</span>':isSandbox()?'<button type="button" class="btn small secondary" data-period-pay="'+esc(period.id)+'">收費／退款</button>':'<span class="tuition-readonly">尚未載入</span>')+'</td><td>'+periodLessonSlots(period)+'</td></tr>';
    }).join('')||'<tr><td colspan="4" class="student-empty">尚未建立學費期別。</td></tr>';
    return '<div class="tuition-table-wrap"><table class="tuition-record-table"><thead><tr><th>期別／課程方案</th><th>繳費狀態與紀錄</th><th>收費／退款</th><th>上課紀錄</th></tr></thead><tbody>'+rows+'</tbody></table></div>';
  }
  function isTrialPeriod(row){
    return /^trial-one-/.test(row.planId||row.planSnapshot&&row.planSnapshot.id||'');
  }
  function trialPeriodEditable(row){
    if(!row.id)return true;
    return !row.passPayment&&row.soloBaseExpectedAmount==null&&!numberOf(row.usedCount)&&!numberOf(row.voidedLessonCount)&&
      !(row.transactions||[]).length&&!(row.lessonAdjustments||[]).length&&!(state.attendance||[]).some(function(entry){
        var matched=entry.periodId===row.id||(entry.periodAllocations||[]).some(function(item){return item.periodId===row.id;});
        return matched&&['attended','absent'].includes(normalizedStatus(entry.status));
      });
  }
  var tuitionReceiptViewer=null,tuitionReceiptBusy=false;
  function openTuitionReceiptPlaceholder(){
    if(tuitionReceiptViewer)tuitionReceiptViewer.remove();
    var panel=document.createElement('div');panel.className='modal-backdrop open';panel.style.zIndex='10000';panel.setAttribute('role','dialog');panel.setAttribute('aria-label','學費收據');
    panel.innerHTML='<div style="background:white;padding:20px;border-radius:12px;max-height:90vh;overflow:auto;width:min(680px,95vw)"><button type="button" class="btn outline" data-receipt-close>關閉收據</button><div data-receipt-body role="status">讀取收據中…</div></div>';
    panel.querySelector('[data-receipt-close]').onclick=function(){panel.remove();if(tuitionReceiptViewer===panel)tuitionReceiptViewer=null;};
    document.body.appendChild(panel);tuitionReceiptViewer=panel;return panel;
  }
  function openTuitionReceipt(imageUrl,viewer){
    imageUrl=clean(imageUrl);viewer=viewer||openTuitionReceiptPlaceholder();if(!viewer.isConnected)return;
    var body=viewer.querySelector('[data-receipt-body]');
    if(!/^https:\/\//i.test(imageUrl)){body.textContent='收據圖片網址不正確，請重新載入後再試。';return;}
    body.innerHTML='<p>學費收據</p><img style="display:block;width:100%;height:auto" alt="學費收據"><button class="btn primary" type="button">列印收據</button>';
    var img=body.querySelector('img');img.onerror=function(){body.textContent='收據圖片暫時無法載入，請關閉後再試。';};img.src=imageUrl;
    body.querySelector('button').onclick=function(){var printWindow=window.open('','_blank');if(!printWindow){toast('無法列印','請允許列印視窗。','error');return;}printWindow.opener=null;printWindow.document.write('<!doctype html><title>學費收據</title><style>@page{size:15cm 10cm;margin:0}body{margin:0}img{width:15cm;height:10cm}</style><img alt="學費收據" src="'+esc(imageUrl)+'">');printWindow.document.close();var printImage=printWindow.document.querySelector('img');var printed=false;function printOnce(){if(!printed){printed=true;printWindow.print();}}printImage.onload=printOnce;if(printImage.complete)printOnce();};
  }
  async function ensureAndOpenTuitionReceipt(button){
    if(tuitionReceiptBusy)return;
    var period=periodById(button.dataset.tuitionReceiptPeriod),index=numberOf(button.dataset.tuitionReceiptIndex),transaction=(period.transactions||[])[index];
    if(!period.id||!transaction)return;
    var viewer=openTuitionReceiptPlaceholder();tuitionReceiptBusy=true;button.disabled=true;
    try{
      var result=await window.YouziCoursePreviewData.ensureTuitionReceipt({periodId:period.id,transactionId:transaction.id,transactionIndex:index,paymentDate:transaction.date,amount:transaction.amount,method:transaction.method});
      transaction.receiptId=clean(result.receiptId);transaction.receiptNo=clean(result.receiptNo);transaction.receiptImageUrl=clean(result.receiptImageUrl);
      openTuitionReceipt(transaction.receiptImageUrl,viewer);
    }catch(error){if(viewer.isConnected)viewer.querySelector('[data-receipt-body]').textContent='收據尚未開啟：'+clean(error&&error.message||error);}
    finally{tuitionReceiptBusy=false;button.disabled=false;}
  }
  async function refreshTuitionAfterCorrection(period,result){
    var affected=state.attendance.filter(function(row){return row.periodId===period.id;}),scopes=(result&&result.payrollScopes)||affected.filter(function(row){return row.teacherId&&row.date;}).map(function(row){return {teacherId:row.teacherId,date:row.date};});
    var dates=scopes.length?Array.from(new Set(affected.concat(scopes).map(function(row){return row.date;}).filter(Boolean))):[];
    await refreshSavedWorkspace({studentIds:[period.studentId],payrollScopes:scopes,calendarScopes:dates.map(function(date){return {startDate:date,endDate:date};})});
    if(currentStudentId)renderStudentModal();renderStudents();renderCalendar();
    var selected=$('eventModal').dataset.eventId;if($('eventModal').classList.contains('open')&&findEvent(selected))eventDetails(findEvent(selected));
  }
  function deleteTuitionPeriod(id){
    if(!writable('刪除本期'))return;var period=periodById(id);if(!period.id)return;
    if(!window.confirm(studentById(period.studentId).name+'・第 '+period.periodNo+' 期\n確定整期刪除？本期繳費、收據、簽到與相關薪資計算將全部撤銷，回到未發生狀態；需要時請重新建立期別、收費與補簽。其他期別不受影響。'))return;
    runUiOperation('正在撤銷本期繳費、簽到與薪資…',null,async function(){var result=await window.YouziCoursePreviewData.saveTuitionPeriods({action:'delete-period',periodId:id,operationId:uid('void_period')});await refreshTuitionAfterCorrection(period,result);toast('本期已刪除','本期繳費、簽到與相關薪資已撤銷；需要時請重新收費與補簽。');});
  }
  function correctTuitionTransaction(id,index){
    if(operationRunning||!writable('修正繳費紀錄'))return;
    var period=periodById(id),row=(period.transactions||[])[index],dialog=$('tuitionCorrectionDialog');
    if(!row||!dialog||dialog.open)return;
    var form=$('tuitionCorrectionForm'),fields=form.elements,refund=row.type==='refund',busy=false,revoking=false;
    var expected={id:row.id||'',type:refund?'refund':'payment',date:row.date||'',amount:row.amount,method:row.method||'未註明',note:row.note||''};
    var originalCount=period.transactions.length,studentId=period.studentId,originalTitle=refund?'修正退款紀錄':'修正收費紀錄';
    var find=function(selector){return dialog.querySelector(selector);},error=find('[data-correction-error]');
    var revoke=find('[data-revoke]'),back=find('[data-return]'),confirmRevoke=find('[data-confirm-revoke]');
    var method=fields.paymentMethod,other=fields.otherMethod;
    function message(text){error.textContent=text;error.hidden=!text;if(text)error.scrollIntoView({block:'nearest'});}
    function setMode(isRevoking){
      revoking=isRevoking;message('');
      $('tuitionCorrectionTitle').textContent=revoking?'確認取消這次收費？':originalTitle;
      find('[data-correction-fields]').hidden=find('[data-edit-actions]').hidden=revoking;
      find('[data-correction-warning]').hidden=find('[data-revoke-actions]').hidden=!revoking;
      find('.correction-body').scrollTop=0;
      if(dialog.open)(revoking?back:revoke).focus();
    }
    function methodChanged(){
      other.required=method.value==='__other__';find('[data-other-method]').hidden=!other.required;
    }
    function setBusy(flag){
      busy=flag;form.setAttribute('aria-busy',String(flag));
      Array.from(fields).forEach(function(input){input.disabled=flag;});
      find('[type=submit]').textContent=flag?'儲存中…':'確認修改';
      confirmRevoke.textContent=flag?'取消收費中…':'確認取消收費';
    }
    form.reset();setMode(false);setBusy(false);
    $('tuitionCorrectionWho').textContent=[studentById(studentId).name,subjectById(period.subjectId).name,'第 '+period.periodNo+' 期'].filter(Boolean).join(' · ');
    $('tuitionCorrectionOriginal').textContent=[expected.date||'未填日期',(refund?'退款 ':'收費 ')+money(expected.amount),expected.method].join('　');
    fields.paymentDate.value=expected.date;fields.paymentDate.required=!!expected.date;
    fields.amount.value=expected.amount;fields.note.value=expected.note;
    method.value=expected.method;
    if(!method.value||method.value==='__other__'){method.value='__other__';other.value=expected.method;}
    method.onchange=methodChanged;methodChanged();
    revoke.hidden=refund;find('[data-correction-help]').hidden=refund;
    dialog.oncancel=function(event){if(busy)event.preventDefault();else if(revoking){event.preventDefault();setMode(false);}};
    dialog.querySelectorAll('[data-correction-close]').forEach(function(button){button.onclick=function(){if(!busy)dialog.close();};});
    revoke.onclick=function(){if(!refund&&!busy)setMode(true);};
    back.onclick=function(){if(!busy)setMode(false);};
    function submit(cancel){
      if(busy||operationRunning||cancel!==revoking||(cancel&&refund))return;
      var payload={action:cancel?'cancel-transaction':'correct-transaction',periodId:id,studentId:studentId,transactionIndex:index,
        transactionCount:originalCount,operationId:uid(cancel?'cancel_tx':'correct_tx'),expected:expected};
      var receiptChanged=false;
      if(!cancel){
        var value=method.value==='__other__'?clean(other.value):method.value;
        if(!value){message('請填寫付款方式。');other.focus();return;}
        Object.assign(payload,{date:fields.paymentDate.value,amount:Number(fields.amount.value),method:value,note:clean(fields.note.value)});
        receiptChanged=payload.amount!==Number(expected.amount)||payload.method!==expected.method||payload.date!==expected.date;
        if(!receiptChanged&&payload.note===clean(expected.note)){dialog.close();return;}
      }
      message('');setBusy(true);
      runUiOperation(cancel?'正在取消這次收費…':'正在儲存修改…',null,async function(){
        var result;
        try{result=await window.YouziCoursePreviewData.saveTuitionPeriods(payload);}
        catch(e){setBusy(false);message(clean(e&&e.message)||'無法確認儲存結果，請重新載入後核對。');return;}
        dialog.close();
        await refreshTuitionAfterCorrection(period,result);
        if(cancel)toast('已取消這次收費','本期餘額已更新，可從「收費／退款」重新登記。');
        else toast(refund?'退款紀錄已修正':'收費紀錄已修正',receiptChanged&&!refund?'本期餘額已更新，原收據已作廢，可重新開立。':'修改已儲存。');
      });
    }
    form.onsubmit=function(event){event.preventDefault();submit(false);};
    confirmRevoke.onclick=function(){submit(true);};
    dialog.showModal();
  }
  function renderStudentModal(){
    var student=studentById(currentStudentId);$('studentTabs').innerHTML='';
    var subjects=Array.from(new Set(state.tuitionPeriods.filter(function(row){return row.studentId===student.id;}).map(function(row){return row.subjectId;}).filter(Boolean)));
    if(subjects.length===1)currentStudentSubject=subjects[0];
    if(currentStudentSubject&&subjects.indexOf(currentStudentSubject)<0)currentStudentSubject='';
    var periods=state.tuitionPeriods.filter(function(row){return row.studentId===student.id;}).sort(function(a,b){return numberOf(a.periodNo)-numberOf(b.periodNo);}),latest=periods.length?periods[periods.length-1]:{},html='<section class="student-overview compact"><div><span>狀態</span><b>'+(studentCourseStatusLabel(student))+'</b></div><div><span>電話</span><b>'+esc(student.phone||'未填')+'</b></div><div><span>目前課程</span><b>'+esc(subjectById(latest.subjectId).name||'尚未建立期別')+'</b></div><div><span>目前堂數</span><b>'+(latest.id?'剩 '+periodRemaining(latest)+'／'+latest.lessonCount+' 堂':'—')+'</b></div></section>';
    if(student.note)html+='<section class="student-note"><b>備註</b><p>'+esc(student.note)+'</p></section>';
    html+='<section class="student-section"><div class="student-record-heading"><div><h3>學費紀錄</h3><p>每一期獨立顯示；每排四格，八格方案分成上下兩排，未繳金額以紅色標示。</p></div></div>'+'<label>收費科目<select data-student-tuition-subject><option value="">請選擇科目</option>'+subjects.map(function(id){return '<option value="'+esc(id)+'" '+(id===currentStudentSubject?'selected':'')+'>'+esc(subjectById(id).name||id)+'</option>';}).join('')+'</select></label>'+(currentStudentSubject?tuitionTableHtml(student.id,{subjectId:currentStudentSubject}):'<p>先選擇科目，再查看期別或收費。</p>')+'</section>';
    $('studentModalBody').innerHTML=html;$('studentModalFoot').innerHTML=isSandbox()?'<div><button class="btn outline" type="button" data-student-action="edit">編輯基本資料</button><button class="btn outline" type="button" data-student-action="irregular">設為不定時</button></div><div><button class="btn primary" type="button" data-student-action="tuition">增加期數</button></div>':'<div class="formal-view-note">請先載入新系統資料，再進行收費、退費或新增期別。</div>';
  }
  function displayTransactionMethod(value){var method=clean(value);return /^(未註明|未設定|N\/A|null|undefined|-+)$/i.test(method)?'':method;}
  function summary(label,value){return '<article><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong></article>';}
  function timeline(rows,renderer){return '<div class="timeline">'+(rows.map(function(row){return '<article class="timeline-item">'+renderer(row)+'</article>';}).join('')||'<p>目前沒有紀錄。</p>')+'</div>';}

  function tuitionReductionAmount(period){return Math.max(0,numberOf(period&&period.expectedAmount)-periodNetExpectedAmount(period));}
  function selectTuitionStudent(studentId){
    var select=$('tuitionStudent');if(!studentId)return;
    if(!Array.from(select.options).some(function(option){return option.value===studentId;})){var option=document.createElement('option');option.value=studentId;option.textContent=studentById(studentId).name||'本期學生';select.appendChild(option);}select.value=studentId;
  }
  function pendingSoloCredit(studentId,subjectId){
    var previous=state.tuitionPeriods.filter(function(period){
      return period.studentId===studentId&&period.subjectId===subjectId&&period.soloCredit>0&&!period.soloCreditForwarded&&
        period.active!==false&&!['cancelled','canceled','void','voided','refunded','取消','作廢','退款'].includes(period.status);
    }).sort(function(a,b){return numberOf(b.periodNo)-numberOf(a.periodNo);})[0];
    return numberOf(previous&&previous.soloCredit);
  }
  function renderTuitionReduction(){
    var expected=Math.max(0,numberOf($('tuitionAmount').value)),discount=Math.max(0,numberOf($('tuitionDiscount').value)),summary=$('tuitionReductionSummary');
    $('tuitionDiscount').max=String(expected);
    if(summary)summary.textContent='每期原價 '+money(expected)+' − 減免 '+money(discount)+' ＝ 減免後應收 '+money(Math.max(0,expected-discount));
    if(summary&&!$('tuitionId').value){
      var credit=pendingSoloCredit($('tuitionStudent').value,$('tuitionSubject').value);
      if(credit){
        var net=Math.max(0,expected-discount);
        summary.textContent='每期 '+money(net)+' − 前期單人課折抵 '+money(credit)+' ＝ 首期應收 '+money(Math.max(0,net-credit))+
          (tuitionPurchaseCount()>1?'，共 '+tuitionPurchaseCount()+' 期應收 '+money(Math.max(0,tuitionPurchaseCount()*net-credit)):'');
      }
    }
  }
  function trialTuitionPlan(subjectId){
    return {id:'trial-one-'+subjectId,subjectId:subjectId,name:'免費體驗',amount:0,lessonCount:1,splitType:'fixed',
      splitValue:Number($('tuitionTrialPay').value),splitSource:'manager',leaveNoDeduct:true,expiryDays:0};
  }
  function trialDateConflict(){
    var studentId=$('tuitionStudent').value,subjectId=$('tuitionSubject').value,teacherId=$('tuitionTeacher').value,date=$('tuitionStartDate').value;
    return state.events.some(function(row){
      return row.schoolSponsored===true&&row.date===date&&row.teacherId===teacherId&&row.subjectId===subjectId&&(row.studentIds||[]).includes(studentId);
    });
  }
  function updateTrialNotice(){
    var trial=$('tuitionForm').dataset.trialMode==='true',conflict=trial&&trialDateConflict();
    $('tuitionTrialConflict').classList.toggle('hidden',!conflict);
    $('tuitionSubmitBtn').disabled=conflict;
  }
  function setTrialTuitionFields(trial){
    var data=$('tuitionForm').dataset,wasTrial=data.trialMode==='true',editing=!!$('tuitionId').value;
    if(trial&&!wasTrial){
      data.standardDiscount=$('tuitionDiscount').value;
      data.standardStart=$('tuitionStartDate').value;
      data.standardTeacher=$('tuitionTeacher').value;
      data.standardCollect=$('tuitionCollectNow').checked?'true':'false';
      $('tuitionStartDate').value=data.eventDate||data.standardStart||todayKey();
      if(data.eventTeacher&&$('tuitionSubject').value===data.eventSubject)$('tuitionTeacher').value=data.eventTeacher;
      $('tuitionPurchasePeriods').value='1';
      $('tuitionLessonCount').value='1';
      $('tuitionAmount').value=$('tuitionDiscount').value=$('tuitionPaymentAmount').value='0';
      $('tuitionCollectNow').checked=false;
    }else if(wasTrial&&!trial){
      $('tuitionDiscount').value=data.standardDiscount||'0';
      $('tuitionStartDate').value=data.standardStart;
      $('tuitionTeacher').value=data.standardTeacher;
      $('tuitionCollectNow').checked=data.standardCollect==='true';
      $('tuitionTrialPay').value='';
    }
    data.trialMode=trial?'true':'false';
    $('tuitionTeacherLabel').textContent=trial?'體驗課老師':'固定老師（沿用上一期，可更換）';
    $('tuitionTeacherLabel').classList.toggle('required',trial);
    $('tuitionTeacher').options[0].textContent=trial?'請選擇體驗課老師':'不指定固定老師';
    $('tuitionTrialPay').disabled=!trial;
    $('tuitionTrialPay').required=$('tuitionTeacher').required=$('tuitionStartDate').required=trial;
    $('tuitionTrialPayField').classList.toggle('hidden',!trial);
    $('tuitionStartField').classList.toggle('hidden',!trial);
    $('tuitionReductionSummary').classList.toggle('hidden',trial);
    ['tuitionPurchasePeriods','tuitionLessonCount','tuitionAmount','tuitionDiscount'].forEach(function(id){
      $(id).disabled=trial||id==='tuitionPurchasePeriods'&&editing;
      $(id).closest('.field').classList.toggle('hidden',trial);
    });
    ['tuitionPaymentDate','tuitionPaymentAmount','tuitionPaymentMethod','tuitionCollectNow'].forEach(function(id){$(id).disabled=trial;});
    $('tuitionModalSubtitle').textContent=trial?'限 1 期 1 堂，家長應付 $0。老師正常簽到後，依本堂實領金額計薪。':data.regularSubtitle;
    updateTuitionCollectionFields();
    updateTrialNotice();
  }
  function openTuition(studentId,id,subjectId,source){
    if(!writable('新增或編輯學費'))return;
    refreshFormOptions();$('tuitionForm').reset();
    var data=$('tuitionForm').dataset;
    delete data.operationId;delete data.trialMode;
    data.eventDate=source&&source.date||'';
    data.eventTeacher=source&&source.teacherId||'';
    data.eventSubject=source&&source.subjectId||'';
    $('tuitionId').value=id||'';
    $('tuitionPurchasePeriods').value='1';$('tuitionPurchasePeriods').disabled=!!id;
    selectTuitionStudent(studentId||currentStudentId||'');
    $('tuitionPaymentDate').value=todayKey();
    data.directCollection=window.matchMedia('(min-width:861px)').matches?'true':'false';
    $('tuitionCollectNow').checked=data.directCollection==='true';$('tuitionPaymentMethod').value='現金';
    var row=periodById(id);
    if(row.id){
      var trial=/^trial-one-/.test(row.planId||row.planSnapshot&&row.planSnapshot.id||'');
      if(trial&&!trialPeriodEditable(row)){toast('本期已有紀錄','請先核對簽到及作廢紀錄，再修改免費體驗。','error');return;}
      $('tuitionModalTitle').textContent='編輯學費期別';
      data.regularSubtitle='只修改第 '+row.periodNo+' 期的課程、金額與老師，既有收退款紀錄不會改變。';
      selectTuitionStudent(row.studentId);$('tuitionSubject').value=row.subjectId;
      $('tuitionPeriodNo').value=row.periodNo;$('tuitionLessonCount').value=row.lessonCount;
      $('tuitionAmount').value=row.expectedAmount;$('tuitionDiscount').value=tuitionReductionAmount(row);
      $('tuitionStartDate').value=row.startDate;$('tuitionExpiryDate').value=row.expiryDate;$('tuitionNote').value=row.note||'';
      if(trial){
        row=Object.assign({},row,{planId:'trial-one-'+row.subjectId});
        $('tuitionTrialPay').value=(row.planSnapshot||{}).splitValue||'';
      }
    }else{
      var previous=latestPeriod($('tuitionStudent').value,subjectId),studentPeriods=state.tuitionPeriods.filter(function(p){return p.studentId===$('tuitionStudent').value;});
      if(/^trial-one-/.test(previous.planId||previous.planSnapshot&&previous.planSnapshot.id||'')){
        subjectId=subjectId||previous.subjectId;
        previous=latestPeriod($('tuitionStudent').value,subjectId,true);
      }
      $('tuitionModalTitle').textContent=studentPeriods.length?'增加下一期':'新增第 1 期';
      data.regularSubtitle=previous.id?'沿用上一期一般方案與固定老師，可在建立時同時登記本次收費。':'請選擇本期的收費方案。';
      if(subjectId)$('tuitionSubject').value=subjectId;
      if(previous.id){
        previous=regularTuitionPeriod(previous);$('tuitionSubject').value=previous.subjectId;
        row=clone(previous);var oldPlan=feeById(previous.planId);
        if(!oldPlan.id){
          var snapshot=clone(previous.planSnapshot||{}),matching=state.feePlans.find(function(p){
            return p.subjectId===previous.subjectId&&numberOf(p.amount)===numberOf(previous.expectedAmount)&&numberOf(p.lessonCount)===numberOf(previous.lessonCount)&&p.splitType===snapshot.splitType&&numberOf(p.splitValue)===numberOf(snapshot.splitValue);
          });
          if(!matching){
            matching=Object.assign({},snapshot,{id:previous.planId||'continued_'+previous.id,subjectId:previous.subjectId,name:snapshot.name||'沿用上一期',amount:previous.expectedAmount,lessonCount:previous.lessonCount,active:true,listed:true});
            state.feePlans.push(matching);
          }
          row.planId=matching.id;
        }
      }
      $('tuitionPeriodNo').value=studentPeriods.reduce(function(max,period){return Math.max(max,numberOf(period.periodNo));},0)+1;
      $('tuitionStartDate').value=todayKey();$('tuitionDiscount').value=previous.id?tuitionReductionAmount(previous):0;
    }
    if(row&&row.id&&!/^trial-one-/.test(row.planId)&&!feeById(row.planId).id){
      state.feePlans.push(Object.assign({},row.planSnapshot||{},{id:row.planId,subjectId:row.subjectId,name:(row.planSnapshot||{}).name||'本期原方案',amount:row.expectedAmount,lessonCount:row.lessonCount,active:false}));
    }
    updateTuitionCollectionFields();updateTuitionForm(row);
    if(row&&row.id){$('tuitionLessonCount').value=row.lessonCount;$('tuitionAmount').value=row.expectedAmount;}
    $('tuitionStudent').disabled=!!id||calendarPartial();updateTuitionPurchaseSummary(true);openModal('tuitionModal');
  }
  function updateTuitionForm(existing){
    var subjectId=$('tuitionSubject').value,teacherSelected=existing&&existing.teacherId||$('tuitionTeacher').value,planSelected=existing&&existing.planId||$('tuitionPlan').value;
    var teachers=state.teachers.filter(function(row){return row.id===teacherSelected||row.active!==false&&(!subjectId||(row.subjectIds||[]).indexOf(subjectId)>=0);}).sort(bySort);
    var plans=state.feePlans.filter(function(row){return !/^trial-one-/.test(row.id)&&(row.id===planSelected||row.active!==false&&row.listed!==false)&&(!subjectId||row.subjectId===subjectId);}).sort(bySort);
    var offerTrial=subjectId&&trialPeriodEditable(periodById($('tuitionId').value));
    if(offerTrial)plans.unshift(trialTuitionPlan(subjectId));
    fillSelect($('tuitionTeacher'),teachers,function(row){return row.name;},function(row){return row.id;},'不指定固定老師');
    fillSelect($('tuitionPlan'),plans,function(row){return row.id==='trial-one-'+subjectId?'免費體驗（1 堂・老師有薪）':row.name+'・'+money(row.amount)+'／'+row.lessonCount+' 堂';},function(row){return row.id;},'請選擇收費方案');
    // 提示只在尚未選擇時顯示。展開後首列是體驗，續期保留原方案。
    if(offerTrial){
      var hint=$('tuitionPlan').options[0];
      hint.hidden=true;
      hint.disabled=true;
      hint.defaultSelected=true;
      hint.selected=true;
    }
    if(teacherSelected&&teachers.some(function(row){return row.id===teacherSelected;}))$('tuitionTeacher').value=teacherSelected;
    if(planSelected&&plans.some(function(row){return row.id===planSelected;}))$('tuitionPlan').value=planSelected;
    renderTuitionSnapshot();
  }
  function tuitionPurchaseCount(){return $('tuitionId').value?1:Math.max(1,Math.min(24,numberOf($('tuitionPurchasePeriods').value)||1));}
  function updateTuitionPurchaseSummary(resetPayment){renderTuitionReduction();var count=tuitionPurchaseCount();$('tuitionPurchasePeriods').value=String(count);$('tuitionSubmitBtn').textContent=$('tuitionId').value?'儲存本期':'儲存 '+count+' 期';if(!$('tuitionId').value&&resetPayment!==false)$('tuitionPaymentAmount').value=0;}
  function updateTuitionCollectionFields(){var editing=!!$('tuitionId').value||$('tuitionForm').dataset.trialMode==='true',direct=$('tuitionForm').dataset.directCollection==='true',show=!editing&&(direct||$('tuitionCollectNow').checked);$('tuitionCollectField').classList.toggle('hidden',editing||direct);['tuitionPaymentDateField','tuitionPaymentAmountField','tuitionPaymentMethodField'].forEach(function(id){$(id).classList.toggle('hidden',!show);$(id).classList.toggle('tuition-payment-highlight',direct&&!editing);});}
  function renderTuitionSnapshot(){
    var trial=$('tuitionPlan').value==='trial-one-'+$('tuitionSubject').value;
    setTrialTuitionFields(trial);
    if(trial){
      updateTuitionPurchaseSummary(true);
      $('tuitionSnapshot').innerHTML='<b>免費體驗・1 堂・老師有薪</b>自開始日起，這位老師與科目的第一堂一般課會優先使用體驗，不扣原期堂數。僅限本堂，之後不會自動續用。';
      return;
    }
    var plan=feeById($('tuitionPlan').value);if(!plan.id){$('tuitionSnapshot').innerHTML='<b>尚未選擇方案</b>選擇後會帶入金額、堂數、請假規則與老師拆帳。';return;}$('tuitionLessonCount').value=plan.lessonCount;$('tuitionAmount').value=plan.amount;updateTuitionPurchaseSummary(true);$('tuitionSnapshot').innerHTML='<b>將建立 '+tuitionPurchaseCount()+' 期並保存方案快照</b>'+esc(plan.name)+'・每期 '+money(plan.amount)+'／'+plan.lessonCount+' 堂・老師拆帳 '+splitLabel(plan)+'・請假'+(plan.leaveNoDeduct?'不扣堂':'照常扣堂');}
  function splitLabel(plan){if(plan.splitType==='ratio')return Math.round(teacherShareRatio(plan.splitValue)*100)+'%';if(plan.splitType==='fixed')return money(plan.splitValue)+'／堂';if(plan.splitType==='none')return '$0／堂';return '未設定';}
  function submitTuition(event){
    event.preventDefault();if(!writable('儲存學費期別'))return;var id=$('tuitionId').value,plan=feeById($('tuitionPlan').value),existing=id?periodById(id):{},studentId=id?existing.studentId:$('tuitionStudent').value,count=tuitionPurchaseCount(),nextPeriodNo=state.tuitionPeriods.filter(function(period){return period.studentId===studentId;}).reduce(function(max,period){return Math.max(max,numberOf(period.periodNo));},0)+1,paymentTotal=numberOf($('tuitionPaymentAmount').value),collectNow=!id&&$('tuitionCollectNow').checked&&paymentTotal>0,perExpected=numberOf($('tuitionAmount').value),perDiscount=numberOf($('tuitionDiscount').value),perNet=Math.max(0,perExpected-perDiscount);
    var trial=$('tuitionPlan').value==='trial-one-'+$('tuitionSubject').value;
    if(trial){
      plan=trialTuitionPlan($('tuitionSubject').value);
      if(!trialPeriodEditable(existing)){toast('本期已有紀錄','已使用、已收費或已作廢的期別無法切換成免費體驗。','error');return;}
      if(!$('tuitionTeacher').value||!$('tuitionStartDate').value||!Number.isSafeInteger(plan.splitValue)||plan.splitValue<1||plan.splitValue>1000000){
        toast('資料未完成','請選擇老師、開始日期，並輸入有效的本堂實領金額。','error');return;
      }
      if(trialDateConflict()){updateTrialNotice();return;}
      count=1;collectNow=false;paymentTotal=perExpected=perDiscount=perNet=0;
    }
    if(!studentId||!$('tuitionSubject').value||!plan.id){toast('資料未完成','請選擇學生、科目與收費方案。','error');return;}
    if(perDiscount<0||perDiscount>perExpected){toast('減免金額不正確','減免金額不可小於零或超過本期原價。','error');return;}
    var firstCredit=id||trial?0:pendingSoloCredit(studentId,$('tuitionSubject').value);
    if(firstCredit&&perNet<=firstCredit){toast('請核對前期折抵','首期學費須大於折抵金額 '+money(firstCredit)+'。','error');return;}
    if(!$('tuitionForm').dataset.operationId)$('tuitionForm').dataset.operationId=uid('tuition');var operationId=$('tuitionForm').dataset.operationId;
    runUiOperation(id?'正在儲存本期期別…':'正在建立 '+count+' 個期別…',$('tuitionSubmitBtn'),async function(){var created=[],remaining=paymentTotal;
      for(var index=0;index<count;index++){var editing=id&&index===0,base=editing?existing:{},allocation=0;if(collectNow&&remaining>0){allocation=index===count-1?remaining:Math.min(perNet-(index===0?firstCredit:0),remaining);remaining=Math.max(0,remaining-allocation);}var transactions=editing?(base.transactions||[]):[];if(allocation>0)transactions.push({id:operationId+'_pay_'+index,type:'payment',date:$('tuitionPaymentDate').value||todayKey(),amount:allocation,method:$('tuitionPaymentMethod').value,note:'新增 '+count+' 期時同時收費'});var row={id:editing?base.id:operationId+'_period_'+index,studentId:studentId,subjectId:$('tuitionSubject').value,teacherId:$('tuitionTeacher').value,planId:plan.id,periodNo:editing?numberOf(base.periodNo):nextPeriodNo+index,startDate:$('tuitionStartDate').value||todayKey(),expiryDate:trial?'':$('tuitionExpiryDate').value||'',lessonCount:trial?1:numberOf($('tuitionLessonCount').value)||plan.lessonCount,expectedAmount:perExpected,discount:perDiscount,discountType:'amount',usedCount:editing?base.usedCount:0,status:'active',note:$('tuitionNote').value.trim(),transactions:transactions,lessonAdjustments:editing?(base.lessonAdjustments||[]):[],planSnapshot:clone(plan)};created.push(row);}
      if(!window.YouziCoursePreviewData||!window.YouziCoursePreviewData.saveTuitionPeriods)throw new Error('學費保存元件尚未載入，請重新整理。');
      var result=await window.YouziCoursePreviewData.saveTuitionPeriods({operationId:operationId,edit:!!id,periods:created,manualSyncPin:storedMigrationPin()});
      if(trial&&(!result||result.ok!==true))throw new Error('未能確認免費體驗已儲存，請重新載入核對。');
      if(firstCredit||existing.soloBaseExpectedAmount!=null)await refreshSavedWorkspace({studentIds:[studentId]});
      else created.forEach(function(row){var prior=periodById(row.id);if(prior.id)Object.assign(prior,row);else state.tuitionPeriods.push(row);});
      if(id&&!trial){var payrollMonth=teacherListMonthKey();if(teacherPayrollMonthRefreshes[payrollMonth])await teacherPayrollMonthRefreshes[payrollMonth];await refreshTeacherPayrollMonth(payrollMonth);}
      save(studentById(studentId).name+'・'+(id?'編輯第 '+existing.periodNo+' 期':'建立第 '+nextPeriodNo+'～'+(nextPeriodNo+count-1)+' 期')+(collectNow?'・收費 '+money(paymentTotal):''));var returnDraft=scheduleDraftAfterTuition;scheduleDraftAfterTuition=null;closeModal('tuitionModal');if(returnDraft){var first=created[0];returnDraft.subjectId=first.subjectId;returnDraft.teacherId=first.teacherId||returnDraft.teacherId;returnDraft.tuitionPeriodId=first.id;openSchedule({draft:returnDraft});}if($('studentModal').classList.contains('open')&&currentStudentId===studentId){studentTab='tuition';renderStudentModal();}if(currentView==='students')renderStudents();if(trial)toast('免費體驗已儲存','家長應付 $0，老師簽到後實領 '+money(plan.splitValue)+'。');else toast(id?'學費期別已更新':'學費期別已建立',id?'本期資料已更新；原有收退款紀錄保持不變。':'已新增 '+count+' 期'+(collectNow?'，並分配收費總額 '+money(paymentTotal):'；目前均顯示未繳費')+'。');
    });
  }

  function refundOccupiedSlots(period){
    var occupied=new Set(),rows=state.attendance.filter(function(row){return row.active!==false&&row.deducted!==false&&['attended','absent'].indexOf(normalizedStatus(row.status))>=0;});
    for(var i=1;i<=Math.ceil(numberOf(period.usedCount));i++)occupied.add(i);
    if(window.YouziLessonUnits){var ledger=window.YouziLessonUnits;ledger.slots(period,ledger.periodRows(rows,period.id)).forEach(function(parts,index){if(parts.length)occupied.add(index+1);});}
    else rows.filter(function(row){return row.periodId===period.id;}).forEach(function(row,index){occupied.add(numberOf(row.lessonNo)||index+1);});
    return occupied;
  }
  function availableRefundSlots(period){var occupied=refundOccupiedSlots(period),adjusted=new Set((period.lessonAdjustments||[]).map(function(row){return numberOf(row.slotNo);})),count=Math.max(1,numberOf(period.lessonCount)||4);return Array.from({length:count},function(_,index){return index+1;}).filter(function(slotNo){return !adjusted.has(slotNo)&&!occupied.has(slotNo);});}
  function attendanceAtSlot(periodId,slotNo){
    var rows=state.attendance.filter(function(row){return row.active!==false&&row.deducted!==false&&['attended','absent'].indexOf(normalizedStatus(row.status))>=0;});
    if(window.YouziLessonUnits){var ledger=window.YouziLessonUnits,grid=ledger.slots(periodById(periodId),ledger.periodRows(rows,periodId));return (grid[numberOf(slotNo)-1]||[])[0]||null;}
    rows=rows.filter(function(row){return row.periodId===periodId;}).sort(function(a,b){return clean(a.date).localeCompare(clean(b.date));});return rows[numberOf(slotNo)-1]||null;
  }
  function addLessonAdjustment(period,slotNo,type,date,amount){if(!Array.isArray(period.lessonAdjustments))period.lessonAdjustments=[];if(period.lessonAdjustments.some(function(row){return numberOf(row.slotNo)===numberOf(slotNo);}))return false;period.lessonAdjustments.push({id:uid('lesson_adjustment'),slotNo:numberOf(slotNo),type:type,date:date||todayKey(),amount:numberOf(amount)});period.voidedLessonCount=numberOf(period.voidedLessonCount)+1;return true;}
  function openLessonAction(periodId,slotNo){if(!writable('處理單堂課程'))return;var period=periodById(periodId),adjustment=(period.lessonAdjustments||[]).find(function(row){return numberOf(row.slotNo)===numberOf(slotNo);}),attendance=attendanceAtSlot(periodId,slotNo);$('lessonActionPeriodId').value=periodId;$('lessonActionSlotNo').value=slotNo;$('lessonActionTitle').textContent='第 '+slotNo+' 堂課程處理';$('lessonActionBody').innerHTML='<div class="lesson-action-summary">'+detailLine('期別','第 '+period.periodNo+' 期')+detailLine('課程',subjectById(period.subjectId).name||'未設定')+detailLine('日期',attendance&&attendance.date||'尚未上課')+detailLine('目前狀態',adjustment?(adjustment.type==='refund'?'已退費':'已作廢'):attendance?statusName(attendance.status):'尚未上課')+detailLine('單堂金額',money(lessonFeeForPeriod(period,attendance)) )+'</div>';$('lessonActionFoot').classList.toggle('hidden',!!adjustment);$('lessonActionFoot').querySelector('[data-lesson-action="refund"]').classList.toggle('hidden',isTrialPeriod(period));openModal('lessonActionModal');}
  function voidLessonSlot(periodId,slotNo,button){
    var studentId=periodById(periodId).studentId,scope={studentIds:[studentId]};
    runUiOperation('正在保存雲端堂數作廢…',button,async function(){
      var result=await window.YouziCoursePreviewData.voidLessonSlot({manualSyncPin:storedMigrationPin(),periodId:periodId,slotNo:slotNo});
      if(!result||result.ok!==true)throw new Error('尚未確認堂數作廢，請重新載入後核對。');
      try{await refreshSavedWorkspace(scope);}finally{
        if($('lessonActionPeriodId').value===periodId&&numberOf($('lessonActionSlotNo').value)===slotNo)closeModal('lessonActionModal');
      }
      var period=periodById(periodId),adjustment=(period.lessonAdjustments||[]).find(function(row){return numberOf(row.slotNo)===slotNo;});
      if(!adjustment){
        var pending=new Error('尚未讀到這一堂的最新狀態，請按「重新更新畫面」核對，無須重複作廢。');
        pending.saved=true;pending.refreshOptions=scope;throw pending;
      }
      // The open calendar detail owns a separate grid. Replace only this period to keep scroll and any form input.
      if($('eventModal').classList.contains('open')){
        var slot=Array.from($('eventModalBody').querySelectorAll('[data-lesson-period]')).find(function(node){return node.dataset.lessonPeriod===periodId;});
        if(slot)slot.closest('.lesson-slots').outerHTML=periodLessonSlots(period);
      }
      if(currentStudentId===studentId&&$('studentModal').classList.contains('open'))renderStudentModal();
      if(currentView==='students')renderStudents();
      renderCalendar();
      toast('第 '+slotNo+' 堂'+(adjustment.type==='refund'?'已退費':'已作廢'),'學費收退款維持獨立。');
    });
  }

  function openTransaction(periodId,preferredSlotNo){if(isTrialPeriod(periodById(periodId)))return;if(!writable('新增收費或退款'))return;$('transactionModalTitle').textContent='新增收費／退款';$('transactionForm').reset();['transactionType','transactionDate','transactionMethod'].forEach(function(id){$(id).disabled=false;});$('transactionMethod').innerHTML='<option>現金</option><option>轉帳</option><option>線上轉帳</option>';$('transactionHelp').textContent='先選退款堂數，系統帶入建議金額；實際退費金額可自行修改，儲存時會同步更新課堂狀態。';delete $('transactionForm').dataset.operationId;delete $('transactionForm').dataset.linkRefundId;delete $('transactionForm').dataset.linkRefundAmount;$('transactionAmount').readOnly=false;$('transactionPeriodId').value=periodId;$('transactionPreferredSlot').value=preferredSlotNo||'';$('transactionDate').value=todayKey();$('transactionType').value=preferredSlotNo?'refund':'payment';renderRefundLessonOptions();openModal('transactionModal');}
  function openRefundLessonLink(periodId,index){
    var period=periodById(periodId),row=(period.transactions||[])[index];if(!row||row.type!=='refund')return;
    openTransaction(periodId);$('transactionType').value='refund';renderRefundLessonOptions();
    var form=$('transactionForm');form.dataset.linkRefundId=row.id;form.dataset.linkRefundAmount=row.amount;
    $('transactionAmount').value=row.amount;$('transactionAmount').readOnly=true;$('transactionDate').value=row.date;
    $('transactionModalTitle').textContent='修正既有退款的課堂（不新增退款）';$('transactionMethod').innerHTML='<option>'+esc(row.method||'未註明')+'</option>';['transactionType','transactionDate','transactionMethod'].forEach(function(id){$(id).disabled=true;});$('transactionNote').value=row.note||'';$('transactionHelp').textContent='這筆退款已登錄，只修正退還的課堂；原退款金額、日期與方式保持不變。';$('transactionAmountHelp').textContent='既有退款金額，不會再次退款。';
  }
  function renderRefundLessonOptions(){
    var refund=$('transactionType').value==='refund',period=periodById($('transactionPeriodId').value),slots=availableRefundSlots(period),lessonPrice=period.soloBaseExpectedAmount!=null?Math.round(lessonFeeForPeriod(period)):Math.round(periodNetExpectedAmount(period)/Math.max(1,numberOf(period.lessonCount)));
    $('refundLessonField').classList.toggle('hidden',!refund);
    $('transactionAmountLabel').textContent=refund?'本次退費金額':'本次收費金額';$('transactionAmountHelp').textContent=refund?'系統依堂數帶入建議金額，可修改為實際退費金額；修改金額不會改變退款堂數。':'';
    if(!refund)return;
    $('transactionLessonPrice').value=money(lessonPrice);
    $('transactionPeriodInfo').textContent='第 '+period.periodNo+' 期・共 '+period.lessonCount+' 堂・本期金額 '+money(periodNetExpectedAmount(period))+'・可退 '+slots.length+' 堂';
    $('transactionRefundCount').innerHTML=slots.map(function(_,index){return '<option value="'+(index+1)+'">'+(index+1)+' 堂</option>';}).join('');
    $('transactionRefundCount').value=slots.length?String(slots.length):'';
    syncRefundSelection();
  }
  function selectedRefundSlots(){
    return availableRefundSlots(periodById($('transactionPeriodId').value)).slice(0,Math.max(0,numberOf($('transactionRefundCount').value)));
  }
  function syncRefundSelection(){
    var period=periodById($('transactionPeriodId').value),lessonPrice=period.soloBaseExpectedAmount!=null?Math.round(lessonFeeForPeriod(period)):Math.round(periodNetExpectedAmount(period)/Math.max(1,numberOf(period.lessonCount))),slots=selectedRefundSlots();
    $('refundSlotChoices').textContent=slots.length?'本次退第 '+slots.join('、')+' 堂；儲存後會顯示「已退費」，不再提供簽到。':'本期已沒有可退款的堂數。';
    $('transactionAmount').value=$('transactionForm').dataset.linkRefundAmount||lessonPrice*slots.length;
  }
  async function submitTransaction(event){
    event.preventDefault();if(!writable('儲存付款或退款')||operationRunning)return;
    var period=periodById($('transactionPeriodId').value),amount=numberOf($('transactionAmount').value),type=$('transactionType').value;
    if(!period.id||amount<=0){toast('資料不完整','請輸入正確金額。','error');return;}
    if(type==='refund'&&!$('transactionForm').dataset.linkRefundId&&amount>Math.max(0,periodPaid(period))){toast('退款金額超過可退餘額','最多可退 '+money(Math.max(0,periodPaid(period)))+'。','error');return;}
    var lessonSlotNos=type==='refund'?selectedRefundSlots():[];
    if(type==='refund'&&(!lessonSlotNos.length||lessonSlotNos.some(function(slot){return availableRefundSlots(period).indexOf(slot)<0;}))){toast('請選擇尚未上課的退款堂次','已上課、已作廢或已退費堂次不能重複退款。','error');return;}
    var form=$('transactionForm');
    if(!form.dataset.operationId)form.dataset.operationId=uid('tx');
    var request={id:form.dataset.operationId,periodId:period.id,type:type,date:$('transactionDate').value,amount:amount,method:$('transactionMethod').value,note:$('transactionNote').value.trim()};
    if(type==='refund')request.lessonSlotNos=lessonSlotNos;
    if(form.dataset.linkRefundId){request.id=form.dataset.linkRefundId;request.linkExistingRefund=true;request.amount=numberOf(form.dataset.linkRefundAmount);request.type='refund';}
    var submitButton=form.querySelector('button[type="submit"]'),submitLabel=submitButton.textContent;
    operationRunning=true;
    submitButton.disabled=true;submitButton.classList.add('transaction-saving');submitButton.setAttribute('aria-busy','true');submitButton.textContent='儲存中…';
    try{
      if(!window.YouziCoursePreviewData||!window.YouziCoursePreviewData.recordTuitionTransaction)throw new Error('收退款元件尚未載入，請重新整理。');
      var result=await window.YouziCoursePreviewData.recordTuitionTransaction(Object.assign({manualSyncPin:storedMigrationPin()},request));
      if(!(period.transactions||[]).some(function(row){return row.id===request.id;})){if(!period.transactions)period.transactions=[];period.transactions.push(result.transaction);}
      if(request.linkExistingRefund){var existingIndex=(period.transactions||[]).findIndex(function(row){return row.id===request.id;});if(existingIndex>=0)period.transactions[existingIndex]=result.transaction;}
      if(result.lessonAdjustments){period.lessonAdjustments=result.lessonAdjustments;period.voidedLessonCount=result.voidedLessonCount;}
      save('收退款已保存到雲端');renderFollowupCounts();closeModal('transactionModal');studentTab='tuition';if(currentStudentId)renderStudentModal();if(currentView==='students')renderStudents();if($('eventModal').classList.contains('open')){var current=findEvent($('eventModal').dataset.eventId);if(current)eventDetails(current);}
      toast(request.linkExistingRefund?'退費課堂已修正（未新增退款）':type==='refund'?'退款已保存到雲端':'收費已保存到雲端',type==='refund'?'本次退 '+lessonSlotNos.length+' 堂，實退 '+money(request.amount)+'；課堂已標示為已退費。':'收費紀錄已更新。');
    }catch(error){toast('收退款尚未完成',clean(error&&error.message||error),'error');}
    finally{submitButton.disabled=false;submitButton.classList.remove('transaction-saving');submitButton.removeAttribute('aria-busy');submitButton.textContent=submitLabel;operationRunning=false;if(attendanceUpdater)attendanceUpdater.invalidate();}
  }

  function normalizedMonthKey(value){value=clean(value);return /^\d{4}-(0[1-9]|1[0-2])$/.test(value)?value:'';}
  function shiftMonthKey(key,amount){var parts=(normalizedMonthKey(key)||todayKey().slice(0,7)).split('-'),total=numberOf(parts[0])*12+numberOf(parts[1])-1+numberOf(amount),year=Math.floor(total/12),month=total-year*12+1;return year+'-'+pad(month);}
  function teacherListMonthKey(){var input=$('teacherListMonth'),current=todayKey().slice(0,7),selected=normalizedMonthKey(input&&input.value)||current;if(selected>current)selected=current;if(input){input.max=current;if(input.value!==selected)input.value=selected;}return selected;}
  function teacherMonthLabel(key){var parts=(normalizedMonthKey(key)||todayKey().slice(0,7)).split('-');return numberOf(parts[0])+' 年 '+numberOf(parts[1])+' 月';}
  function setTeacherPayrollSyncState(status,message){var panel=$('teacherPayrollSyncPanel'),label=$('teacherPayrollSyncState'),button=$('teacherPayrollRefreshBtn');if(!panel||!label)return;panel.classList.remove('loading','success','error');if(status)panel.classList.add(status);label.textContent=message||'';if(button)button.disabled=status==='loading';}
  function setTeacherListMonth(key){var input=$('teacherListMonth'),current=todayKey().slice(0,7),selected=normalizedMonthKey(key)||current;if(selected>current)selected=current;if(input)input.value=selected;setTeacherPayrollSyncState('','');renderTeachers();}
  function ensureTeacherPayrollMonth(monthKey){return state.teacherPayouts&&state.teacherPayouts[monthKey]?Promise.resolve(true):refreshTeacherPayrollMonth(monthKey);}
  async function refreshTeacherPayrollMonth(monthKey){
    monthKey=normalizedMonthKey(monthKey);if(!monthKey)return false;
    if(teacherPayrollMonthRefreshes[monthKey])return teacherPayrollMonthRefreshes[monthKey];
    if(!window.YouziCoursePreviewData||typeof window.YouziCoursePreviewData.loadTeacherPayrollMonth!=='function')return false;
    var task=(async function(){
      try{
        setTeacherPayrollSyncState('loading','正在讀取 '+teacherMonthLabel(monthKey)+' 正式薪資…');
        if($('saveState'))$('saveState').textContent='正在更新 '+teacherMonthLabel(monthKey)+'薪資…';
        var result=await window.YouziCoursePreviewData.loadTeacherPayrollMonth({month:monthKey,manualSyncPin:storedMigrationPin()});
        if(!result.payout||!Array.isArray(result.teacherPayoutPayroll))throw new Error('發放批次尚未載入，請稍後重試。');
        state.teacherPayouts=state.teacherPayouts||{};state.teacherPayouts[monthKey]=result;
        if(Array.isArray(result.teachers))state.teachers=result.teachers;if(Array.isArray(result.subjects))state.subjects=result.subjects;
        state.teacherPayroll=(state.teacherPayroll||[]).filter(function(row){return clean(row.date).slice(0,7)!==monthKey;}).concat(result.teacherPayroll||[]);
        state.teacherAdjustments=(state.teacherAdjustments||[]).filter(function(row){return clean(row.date).slice(0,7)!==monthKey;}).concat(result.teacherAdjustments||[]);
        if(!state.dataMeta||typeof state.dataMeta!=='object')state.dataMeta={};
        if(!state.dataMeta.teacherPayrollMonths||typeof state.dataMeta.teacherPayrollMonths!=='object')state.dataMeta.teacherPayrollMonths={};
        state.dataMeta.teacherPayrollMonths[monthKey]={loadedAt:result.loadedAt,runId:result.runId,count:(result.teacherPayroll||[]).length};
        save(teacherMonthLabel(monthKey)+'薪資已更新');
        if(teacherListMonthKey()===monthKey)setTeacherPayrollSyncState('success',teacherMonthLabel(monthKey)+'已與雲端同步：'+(result.teacherPayroll||[]).length+' 堂');
        if(currentView==='teachers'&&teacherListMonthKey()===monthKey)renderTeachers();
        if($('teacherPayrollModal').classList.contains('open')&&normalizedMonthKey($('teacherPayrollMonth').value)===monthKey)renderTeacherPayroll();
        return true;
      }catch(error){
        delete teacherPayrollMonthRefreshes[monthKey];
        if(teacherListMonthKey()===monthKey)setTeacherPayrollSyncState('error',teacherMonthLabel(monthKey)+'尚未更新，請按右側「更新薪資」重試');
        toast('薪資更新未完成','目前先顯示已保存資料；'+clean(error&&error.message||error).slice(0,160),'error');
        return false;
      }
    })();
    teacherPayrollMonthRefreshes[monthKey]=task;if(currentView==='teachers'&&teacherListMonthKey()===monthKey)renderTeachers();task.then(function(){if(teacherPayrollMonthRefreshes[monthKey]===task)delete teacherPayrollMonthRefreshes[monthKey];if(currentView==='teachers'&&teacherListMonthKey()===monthKey)renderTeachers();});return task;
  }
  function renderTeachers(){
    var selectedMonth=teacherListMonthKey(),loaded=!!(state.teacherPayouts&&state.teacherPayouts[selectedMonth]),pending=!!teacherPayrollMonthRefreshes[selectedMonth];
    $('teacherMetrics').classList.toggle('hidden',!loaded);$('teacherSearch').disabled=!loaded;
    $('teacherPayrollRefreshBtn').textContent=loaded?'更新薪資':'查詢薪資';
    if(!loaded){
      if(pending)setTeacherPayrollSyncState('loading','正在讀取 '+teacherMonthLabel(selectedMonth)+' 薪資…');
      else if(!$('teacherPayrollSyncPanel').classList.contains('error'))setTeacherPayrollSyncState('','選好月份後，按「查詢薪資」。');
      $('teacherCards').innerHTML='<div class="notice-card">'+(pending?'正在讀取所選月份的老師與薪資…':'請選擇薪資月份，再按「查詢薪資」。')+'</div>';return;
    }
    if(!pending&&!$('teacherPayrollSyncPanel').classList.contains('error'))setTeacherPayrollSyncState('success',teacherMonthLabel(selectedMonth)+'薪資已載入；需要最新資料請按「更新薪資」。');
    var search=clean($('teacherSearch').value).toLowerCase(),monthKey=teacherListMonthKey(),monthLabel=teacherMonthLabel(monthKey),month=(state.teacherPayroll||[]).filter(function(row){return clean(row.date).slice(0,7)===monthKey;}),adjustments=(state.teacherAdjustments||[]).filter(function(row){return clean(row.date).slice(0,7)===monthKey;}),teachers=state.teachers.filter(function(row){var subjects=(row.subjectIds||[]).map(function(id){return subjectById(id).name;}).join(' ');return !search||(row.name+' '+row.phone+' '+subjects).toLowerCase().indexOf(search)>=0;}).sort(teacherSort),nextButton=$('teacherListMonthNext'),currentButton=$('teacherListMonthCurrent'),basePay=sum(month.map(function(row){return row.teacherAmount;})),adjustmentPay=sum(adjustments.map(signedTeacherAdjustment)),finalPay=basePay+adjustmentPay;if(nextButton)nextButton.disabled=monthKey>=todayKey().slice(0,7);if(currentButton)currentButton.disabled=monthKey===todayKey().slice(0,7);$('teacherMetrics').innerHTML=metric('老師總數',state.teachers.length,'啟用 '+state.teachers.filter(function(row){return row.active!==false;}).length+' 位')+metric(monthLabel+'完成課堂',month.length,'只計實際簽到')+metric(monthLabel+'課堂拆帳',money(basePay),'不含獎勵與扣薪')+metric(monthLabel+'獎勵／扣薪',(adjustmentPay>0?'＋':adjustmentPay<0?'－':'')+money(Math.abs(adjustmentPay)),'另外列示，不混入課堂拆帳')+metric(monthLabel+'實際薪資合計',money(finalPay),'課堂拆帳＋獎勵－扣薪');
    if(!teachers.length){$('teacherCards').innerHTML='<div class="notice-card">'+(search?'找不到符合的老師。':loadingMigration||state.dataMode==='empty'?'正在讀取老師名單…':'目前沒有老師資料，請重新整理載入。')+'</div>';return;}
    $('teacherCards').innerHTML='<div class="teacher-list-head"><span>老師／電話</span><span>操作</span><span>主要教授科目</span><span>狀態</span><span>完成堂數</span><span>課堂拆帳</span><span>獎勵／扣薪</span><span>實際合計</span></div>'+teachers.map(function(row){var completed=month.filter(function(item){return item.teacherId===row.id;}),teacherAdjustments=adjustments.filter(function(item){return item.teacherId===row.id;}),basePay=sum(completed.map(function(item){return item.teacherAmount;})),adjustmentPay=sum(teacherAdjustments.map(signedTeacherAdjustment)),finalPay=basePay+adjustmentPay,subjects=(row.subjectIds||[]).map(function(id){return subjectById(id);}).filter(function(subject){return subject.id&&subject.active!==false;}).sort(bySort),shown=subjects.slice(0,2).map(function(subject){return subject.name;}),more=subjects.length>2?' ＋'+(subjects.length-2):'';return '<article class="teacher-list-row'+(row.active===false?' inactive':'')+'"><div class="teacher-list-cell teacher-list-identity" data-label="老師／電話"><b>'+esc(row.name)+'</b><small>'+esc(row.phone||'未填電話')+'</small></div><div class="teacher-list-actions"><button class="btn small primary" data-teacher-payroll="'+row.id+'">查看上課拆帳與薪資</button><button class="btn small secondary" data-teacher-adjustment="'+row.id+'">＋獎勵／扣薪</button>'+(state.readOnly&&!(mobileAdmin()&&calendarPartial())?'':'<button class="btn small outline" data-teacher-id="'+row.id+'">編輯老師與科目</button>')+'</div>'+'<div class="teacher-list-cell teacher-list-subjects teacher-subject-summary" data-label="主要教授科目">'+esc(shown.join('、')||'尚未設定')+esc(more)+'</div><div class="teacher-list-cell teacher-list-status" data-label="狀態"><span class="tag '+(row.active===false?'gray':'green')+'">'+(row.active===false?'停用':'啟用')+'</span></div><div class="teacher-list-cell teacher-list-completed" data-label="完成堂數"><b>'+completed.length+' 堂</b></div><div class="teacher-list-cell teacher-list-base-pay" data-label="課堂拆帳"><b>'+money(basePay)+'</b></div><div class="teacher-list-cell teacher-list-adjustment-pay" data-label="獎勵／扣薪"><b>'+(adjustmentPay>0?'＋':adjustmentPay<0?'－':'')+money(Math.abs(adjustmentPay))+'</b></div><div class="teacher-list-cell teacher-list-final-pay" data-label="實際合計"><b>'+money(finalPay)+'</b></div></article>';}).join('');
  }

  function payrollPlanText(row){
    if(row.specialLesson)return '贈送／特殊加課';
    var snapshot=row.planSnapshot||{},name=clean(snapshot.name||row.planName),parts=[];
    if(!name){
      var students=(row.payrollCalculation||{}).students||[];
      students.forEach(function(item){var label=clean(((item.inputs||{}).planSnapshot||{}).name);if(label&&parts.indexOf(label)<0)parts.push(label);});
      name=parts.join('、');
    }
    if(!name&&row.periodId){
      var periods=(state.tuitionPeriods||[]).filter(function(period){return (period.id===row.periodId||period.sourcePaymentId===row.periodId)&&(!row.studentId||period.studentId===row.studentId);});
      if(periods.length===1)name=clean((periods[0].planSnapshot||{}).name);
    }
    return name||'未記錄方案';
  }
  function splitText(row){if(numberOf(row.hourlyFee))return '每堂固定 '+money(row.hourlyFee);if(numberOf(row.allotRate))return '比例 '+Math.round(numberOf(row.allotRate)*10000)/100+'%';return ['none','fixed','ratio'].indexOf(row.splitType)>=0?'$0':'未設定';}
  function openTeacherPayroll(teacherId){currentTeacherId=teacherId;$('teacherPayrollMonth').value=teacherListMonthKey();renderTeacherPayroll();openModal('teacherPayrollModal');ensureTeacherPayrollMonth($('teacherPayrollMonth').value);}
  function teacherAdjustmentLabel(row){var type=clean(row&&row.type).toLowerCase();if(type==='reward')return '獎勵';if(type==='deduction')return '扣薪';if(type==='teacher_bonus')return '老師獎金';if(type==='late_attendance_fee')return '補簽行政扣款';if(type==='attendance_cancellation_fee')return '取消簽到扣款';return signedTeacherAdjustment(row)<0?'扣薪':'獎勵';}
  function renderTeacherPayroll(){
    var teacher=teacherById(currentTeacherId),month=normalizedMonthKey($('teacherPayrollMonth').value)||teacherListMonthKey(),rows=(state.teacherPayroll||[]).filter(function(row){return row.teacherId===currentTeacherId&&clean(row.date).slice(0,7)===month;}).sort(function(a,b){return clean(a.occurredAt||a.date).localeCompare(clean(b.occurredAt||b.date));}),adjustments=(state.teacherAdjustments||[]).filter(function(row){return row.teacherId===currentTeacherId&&clean(row.date).slice(0,7)===month;}).sort(function(a,b){return clean(b.date).localeCompare(clean(a.date))||clean(b.id).localeCompare(clean(a.id));}),base=sum(rows.map(function(row){return row.teacherAmount;})),signedAdjustments=adjustments.map(signedTeacherAdjustment),reward=sum(signedAdjustments.filter(function(amount){return amount>0;})),deduction=-sum(signedAdjustments.filter(function(amount){return amount<0;})),finalAmount=base+reward-deduction;
    $('teacherPayrollMonth').value=month;$('teacherPayrollTitle').textContent=teacher.name+'・上課拆帳與薪資';$('teacherPayrollSubtitle').textContent=teacherMonthLabel(month)+'｜課堂拆帳與獎勵／扣薪完整歷史';
    var summary='<div class="metrics-grid">'+metric('實際簽到堂數',rows.length,'同日多堂逐堂計算')+metric('課堂拆帳',money(base),'逐堂套用老師或方案分成')+metric('獎勵／扣薪',money(reward-deduction),'獎勵 '+money(reward)+'・扣薪 '+money(deduction))+metric('所選月份薪資合計',money(finalAmount),'課堂拆帳＋獎勵－扣薪')+'</div>';
    var previousDate='',table='<div class="table-wrap"><table class="payroll-detail-table"><thead><tr><th>日期</th><th>學生</th><th>授課／收費方案</th><th>本堂學費</th><th>拆帳方式</th><th>老師實領</th></tr></thead><tbody>'+rows.map(function(row){var dayStart=previousDate&&previousDate!==row.date,studentId=row.studentId||(state.students.find(function(student){return student.name===row.studentName;})||{}).id||'',student=studentId?'<button type="button" class="student-link" data-payroll-student="'+esc(studentId)+'">'+esc(row.studentName||studentById(studentId).name||'未命名學生')+'</button>':esc(row.studentName||'未命名學生'),collected=Object.prototype.hasOwnProperty.call(row,'collectedAmount')?numberOf(row.collectedAmount):numberOf(row.lessonPrice),payAdjustment=numberOf(row.teacherPayAdjustment),payDetail=payAdjustment?'<small class="payroll-special-adjustment">原拆帳 '+money(numberOf(row.baseTeacherAmount))+(payAdjustment>0?' ＋ ':' － ')+money(Math.abs(payAdjustment))+'<br>'+esc(row.teacherPayAdjustmentReason||'本堂特殊調整')+'</small>':'';previousDate=row.date;return '<tr class="'+(dayStart?'payroll-day-start':'')+'"><td>'+esc(row.date)+'</td><td>'+student+(row.soloLesson?'<small class="payroll-special-adjustment">單人上課・'+esc(row.soloLesson.memberName)+'</small>':'')+'</td><td>'+esc(payrollPlanText(row))+(row.payrollPeriodError?'<small>方案重算待確認：'+esc(row.payrollPeriodError)+'</small>':'')+'</td><td>'+money(row.lessonPrice)+'</td><td>'+esc(splitText(row))+'</td><td><b>'+money(row.teacherAmount)+'</b>'+payDetail+'</td></tr>'+(window.YouziPayrollPayout.label(row)?'<tr><td colspan="6" style="padding-top:0;color:#346b58;font-size:13px">'+esc(window.YouziPayrollPayout.label(row))+'</td></tr>':'');}).join('')+'</tbody></table></div>';
    var adjustmentTable='<section class="settings-card teacher-adjustment-history"><h3>獎勵／扣薪紀錄</h3><p>選擇上方月份即可查看過去資料；每筆原因與金額都會保留。</p>'+(adjustments.length?'<div class="table-wrap"><table class="payroll-detail-table"><thead><tr><th>日期</th><th>類型</th><th>原因</th><th>金額</th></tr></thead><tbody>'+adjustments.map(function(row){var signed=signedTeacherAdjustment(row);return '<tr><td>'+esc(row.date)+'</td><td><span class="tag '+(signed<0?'red':'green')+'">'+esc(teacherAdjustmentLabel(row))+'</span></td><td>'+esc(row.note||'未填原因')+'</td><td><b>'+(signed<0?'－':'＋')+money(Math.abs(signed))+'</b></td></tr>';}).join('')+'</tbody></table></div>':'<div class="empty-state"><h3>這個月份沒有獎勵或扣薪</h3><p>新增後會在這裡保留明細。</p></div>')+'</section>';
    $('teacherPayrollBody').innerHTML=summary+window.YouziPayrollPayout.render((state.teacherPayouts||{})[month],currentTeacherId)+(rows.length?table:'<div class="empty-state"><h3>這個月份沒有實際簽到課程</h3><p>只有排課、沒有老師簽到，或已註銷的課程不會列入課堂薪資。</p></div>')+adjustmentTable;
    if(window.YouziCoursePreviewData&&window.YouziCoursePreviewData.mountRewardNotices)
      window.YouziCoursePreviewData.mountRewardNotices($('teacherPayrollBody'),adjustments,teacher.name);
  }

  var adjustmentRosterRequest=0;
  async function loadAdjustmentStudents(){
    var request=++adjustmentRosterRequest;
    var teacherId=$('teacherAdjustmentTeacherId').value,select=$('teacherAdjustmentStudent');
    var hint=$('teacherAdjustmentStudentHint');
    select.innerHTML='<option value="">不指定學生</option><option value="__manual__">自行填寫姓名</option>';
    $('teacherAdjustmentStudentName').hidden=true;
    hint.textContent='正在讀取這位老師的學生名單…';
    try{
      var names=await window.YouziCoursePreviewData.loadTeacherStudentNames(teacherId);
      if(request!==adjustmentRosterRequest)return;
      names.forEach(function(name){select.insertBefore(new Option(name,name),select.lastElementChild);});
      hint.textContent=names.length?'列出目前跟這位老師上課的學生。':'目前沒有在籍學生，可自行填寫。';
    }catch(error){
      if(request===adjustmentRosterRequest)hint.textContent='學生名單暫時無法讀取，可自行填寫或留空。';
    }
  }

  function openTeacherAdjustment(teacherId){
    var teacher=teacherById(teacherId);if(!teacher.id){toast('找不到老師','請重新整理資料後再試。','error');return;}
    $('teacherAdjustmentForm').reset();$('teacherAdjustmentTeacherId').value=teacher.id;$('teacherAdjustmentRequestId').value=uid('teacher_adjustment');
    var selectedMonth=$('teacherPayrollModal').classList.contains('open')&&$('teacherPayrollMonth').value?$('teacherPayrollMonth').value:teacherListMonthKey(),today=todayKey();
    $('teacherAdjustmentDate').value=selectedMonth&&selectedMonth!==today.slice(0,7)?selectedMonth+'-01':today;$('teacherAdjustmentType').value='reward';
    $('teacherAdjustmentTitle').textContent=teacher.name+'・新增獎勵／扣薪';$('teacherAdjustmentSubtitle').textContent='儲存後會列入所選月份薪資。登記獎勵時，系統會透過 LINE 通知老師本人。';openModal('teacherAdjustmentModal');loadAdjustmentStudents();
  }

  async function submitTeacherAdjustment(event){
    event.preventDefault();if(operationRunning)return;
    var teacherId=$('teacherAdjustmentTeacherId').value,date=$('teacherAdjustmentDate').value,type=$('teacherAdjustmentType').value,amount=numberOf($('teacherAdjustmentAmount').value),note=$('teacherAdjustmentNote').value.trim(),teacher=teacherById(teacherId);
    if(!teacher.id||!date||['reward','deduction'].indexOf(type)<0||amount<=0||Math.floor(amount)!==amount||note.length<2){toast('資料未完成','請確認日期、類型、整數金額與至少 2 個字的原因。','error');return;}
    var student=$('teacherAdjustmentStudent').value;
    if(student==='__manual__')student=$('teacherAdjustmentStudentName').value.trim();
    if(student)note=student+'｜'+note;
    if(note.length>200){toast('備註太長','學生姓名與原因合計最多 200 個字，請縮短後再儲存。','error');return;}
    if(!window.YouziCoursePreviewData||typeof window.YouziCoursePreviewData.saveTeacherAdjustment!=='function'){toast('薪資元件尚未載入','請重新整理頁面後再試。','error');return;}
    operationRunning=true;operationButton($('teacherAdjustmentSubmitBtn'),true,'正在儲存…');$('operationProgressText').textContent='正在儲存老師獎勵／扣薪…';$('operationProgress').classList.remove('hidden');
    try{
      var result=await window.YouziCoursePreviewData.saveTeacherAdjustment({requestId:$('teacherAdjustmentRequestId').value,teacherId:teacherId,date:date,type:type,amount:amount,note:note}),row=result.adjustment;
      upsert(state.teacherAdjustments,row);save(teacher.name+'・'+(type==='deduction'?'扣薪 ':'獎勵 ')+money(amount));closeModal('teacherAdjustmentModal');
      if($('teacherPayrollModal').classList.contains('open')&&currentTeacherId===teacherId){$('teacherPayrollMonth').value=date.slice(0,7);renderTeacherPayroll();}renderTeachers();
      toast(result.duplicate?'沒有重複新增':'薪資異動已儲存',(type==='deduction'?'扣薪 ':'獎勵 ')+money(amount)+' 已列入 '+date.slice(0,7)+' 薪資。'+(result.lineStatus&&window.YouziCoursePreviewData.rewardLineLabel?window.YouziCoursePreviewData.rewardLineLabel(result.lineStatus):''));
    }catch(error){var message=clean(error&&error.message||'老師薪資異動儲存失敗');if(message.indexOf('密碼')>=0||message.indexOf('permission-denied')>=0)clearMigrationPin();toast('儲存失敗',message.slice(0,220),'error');}
    finally{if(attendanceUpdater)attendanceUpdater.invalidate();operationRunning=false;$('operationProgress').classList.add('hidden');operationButton($('teacherAdjustmentSubmitBtn'),false);}
  }

  var settingsCatalogState=null,settingsCatalogPending=null;
  function settingsWritable(){
    if(settingsCatalogState===state||isSandbox())return true;
    toast('設定資料尚未載入','請等候設定資料讀取完成，或按重新讀取。','error');return false;
  }
  function settingsLoadStatus(message,retry){
    var node=$('settingsLoadStatus');
    if(!node){node=document.createElement('div');node.id='settingsLoadStatus';node.setAttribute('role','status');$('settingsPage').prepend(node);}
    node.textContent=message;node.hidden=!message;
    if(retry){var button=document.createElement('button');button.type='button';button.className='btn outline';button.textContent='重新讀取';button.addEventListener('click',loadSettingsView);node.appendChild(button);}
  }
  function loadSettingsView(){
    if(settingsCatalogState===state)return Promise.resolve(true);
    if(settingsCatalogPending)return settingsCatalogPending;
    var target=state;settingsLoadStatus('正在讀取教室、科目與收費設定…');
    settingsCatalogPending=window.YouziCoursePreviewData.loadSettingsCatalog().then(function(loaded){
      if(state!==target)return false;
      ['rooms','subjects','teachers','feePlans','leaveReasons'].forEach(function(key){target[key]=loaded[key];});
      if(target.dataMode==='empty')target.dataMode='migration';
      settingsCatalogState=target;
      updateModeUI();refreshFormOptions();
      if(currentView==='settings'){renderSettings();settingsLoadStatus('');}
      return true;
    }).catch(function(error){
      if(currentView==='settings')settingsLoadStatus('設定資料讀取失敗：'+clean(error.message),true);
      return false;
    }).finally(function(){settingsCatalogPending=null;if(state!==target&&currentView==='settings')loadSettingsView();});
    return settingsCatalogPending;
  }
  function renderSettings(){
    populateTimeSettings();renderRoomRows();renderSubjectRows();renderFeeRows();renderLeaveRows();
  }
  function populateTimeSettings(){var labels={mon:'星期一',tue:'星期二',wed:'星期三',thu:'星期四',fri:'星期五',sat:'星期六',sun:'星期日'},hours=normalizeDailyHours(state.settings.dailyHours),options='';for(var min=360;min<=1440;min+=30){var value=min===1440?'24:00':minToTime(min);options+='<option value="'+value+'">'+value+'</option>';}$('dailyHoursRows').innerHTML=['mon','tue','wed','thu','fri','sat','sun'].map(function(day){var row=hours[day];return '<div class="daily-hours-row" data-daily-hours="'+day+'"><b>'+labels[day]+'</b><label class="daily-hours-closed"><input type="checkbox" data-day-closed '+(row.closed?'checked':'')+'>不開放</label><label>開始<select data-day-start>'+options+'</select></label><label>結束<select data-day-end>'+options+'</select></label></div>';}).join('');$$('[data-daily-hours]').forEach(function(container){var day=container.dataset.dailyHours,row=hours[day],closed=qs('[data-day-closed]',container),start=qs('[data-day-start]',container),end=qs('[data-day-end]',container);start.value=row.start;end.value=row.end;function sync(){start.disabled=closed.checked;end.disabled=closed.checked;container.classList.toggle('closed',closed.checked);}closed.addEventListener('change',sync);sync();});fillSelect($('feeSubjectFilter'),configurableSubjects(),function(row){return row.name;},function(row){return row.id;});$('feeSubjectFilter').insertAdjacentHTML('afterbegin','<option value="all">全部科目</option>');}
  function renderRoomRows(){$('roomRows').innerHTML=state.rooms.slice().sort(bySort).map(function(row){var restricted=Array.isArray(row.allowedSubjectIds)&&row.allowedSubjectIds.length,allowed=restricted?row.allowedSubjectIds.map(function(id){return subjectById(id).name;}).filter(Boolean).join('、'):'全部啟用科目';if(restricted&&!allowed)allowed='沒有開放科目';return '<tr><td><b>'+esc(row.name)+'</b><small>'+esc(row.note||'')+'</small></td><td>'+money(row.rentalFee)+'</td><td>'+esc(allowed)+'</td><td><span class="tag '+(row.active!==false?'green':'gray')+'">'+(row.active!==false?'啟用':'停用')+'</span></td><td><button class="btn small secondary" data-room-policy="'+row.id+'">教室設定</button></td></tr>';}).join('');}
  function renderSubjectRows(){$('subjectRows').innerHTML=state.subjects.slice().sort(bySort).map(function(row){var teachers=state.teachers.filter(function(t){return t.subjectIds.indexOf(row.id)>=0;}).map(function(t){return t.name;}),plans=state.feePlans.filter(function(p){return p.subjectId===row.id;}),pending=subjectNeedsPricing(row),status=row.active===false?'停用':pending?'使用中・未設定收費':'使用中',actions=(pending?'<button class="btn small primary" data-subject-price="'+row.id+'">設定收費</button> <button class="btn small outline" data-subject-map="'+row.id+'">對應既有</button> ':'')+'<button class="btn small outline" data-subject-edit="'+row.id+'">編輯</button>';return '<tr class="'+(pending?'subject-pending-row':'')+'"><td>'+row.sort+'</td><td><b>'+esc(row.name)+'</b>'+(pending?'<small>共用科目已可選；有學生需要時再設定收費即可</small>':'')+'</td><td>'+esc(teachers.join('、')||'尚無')+'</td><td>'+plans.length+' 套</td><td><span class="tag '+(row.active===false?'gray':pending?'yellow':'green')+'">'+status+'</span></td><td>'+actions+'</td></tr>';}).join('');}
  function renderFeeRows(){var filter=$('feeSubjectFilter').value||'all',rows=state.feePlans.filter(function(row){return filter==='all'||row.subjectId===filter;}).sort(bySort);$('feePlanRows').innerHTML=rows.map(function(row){return '<tr '+(isSandbox()?'draggable="true"':'')+' data-fee-drag="'+row.id+'" class="'+(row.active===false?'inactive-row':'')+'"><td><span class="drag-handle" title="按住後上下拖曳">↕</span></td><td>'+esc(subjectById(row.subjectId).name||'未設定')+'</td><td><b>'+esc(row.name)+'</b></td><td>'+money(row.amount)+'／'+row.lessonCount+' 堂</td><td>'+splitLabel(row)+'</td><td>'+((row.leaveNoDeduct)?'請假不扣堂':'請假照常扣堂')+'</td><td><span class="tag '+(row.active!==false?'green':'gray')+'">'+(row.active!==false?'上架中':'停用')+'</span></td><td><button class="btn small outline" data-fee-edit="'+row.id+'">編輯</button></td></tr>';}).join('');}
  function renderLeaveRows(){$('leaveReasonRows').innerHTML=state.leaveReasons.slice().sort(bySort).map(function(row){return '<tr><td>'+row.sort+'</td><td>'+esc(row.name)+'</td><td><span class="tag '+(row.active!==false?'green':'gray')+'">'+(row.active!==false?'啟用':'停用')+'</span></td><td><button class="btn small outline" data-leave-edit="'+row.id+'">編輯</button></td></tr>';}).join('');}

  function openEntity(type,id,defaults){var settingEntity=['room','subject','subjectMap','fee','leave'].indexOf(type)>=0;if(!settingEntity&&afterWorkspaceReady(function(){openEntity(type,id,defaults);}))return;if(!(settingEntity?settingsWritable():writable('編輯設定')))return;defaults=defaults||{};entityContext={type:type,id:id||''};var row={};if(type==='student')row=studentById(id);if(type==='teacher')row=teacherById(id);if(type==='room')row=roomById(id);if(type==='subject'||type==='subjectMap')row=subjectById(id);if(type==='fee'){var feeSource=feeById(id),feeSubjectId=feeSource.subjectId||clean(defaults.subjectId);row=Object.assign({},feeSource,{subjectId:feeSubjectId});if(!id&&!clean(row.name)&&feeSubjectId)row.name=clean(subjectById(feeSubjectId).name)+'四堂';}if(type==='leave')row=state.leaveReasons.find(function(item){return item.id===id;})||{};var title={student:'學生',teacher:'老師',room:'教室',subject:'科目',subjectMap:'科目對應',fee:'收費方案',leave:'請假原因'}[type];$('entityModal').classList.toggle('teacher-entity-modal',type==='teacher');$('entityModalTitle').textContent=type==='subjectMap'?'對應既有科目':(id?'編輯':'新增')+title;$('entityModalSubtitle').textContent=type==='teacher'?'勾選可授課科目後，排課只會顯示符合老師。':type==='fee'?'學生收費與老師拆帳由管理者設定；沒有學生使用時可以先不建立。':type==='subjectMap'?'把老師填寫的項目併入既有共用科目。':type==='room'?'已被歷史課程引用的教室建議停用，不直接刪除。':'';var html='';
    if(type==='student')html=formFields([{id:'entityName',label:'學生名稱',value:row.name,required:true},{id:'entityPhone',label:'手機號碼',value:row.phone},{id:'entityLine',label:'LINE 狀態',type:'select',value:String(row.line),options:[['null','未確認'],['true','已綁定'],['false','未綁定']]},{id:'entityActive',label:'狀態',type:'select',value:String(row.active!==false),options:[['true','上課中'],['false','停課']]},{id:'entityNote',label:'備註',type:'textarea',value:row.note,full:true}].filter(function(field){return !!id||['entityLine','entityActive'].indexOf(field.id)<0;}));
    if(type==='teacher')html=formFields([{id:'entityName',label:'老師名稱',value:row.name,required:true},{id:'entityPhone',label:'手機號碼',value:row.phone},{id:'entityActive',label:'狀態',type:'select',value:String(row.active!==false),options:[['true','啟用'],['false','停用']]},{id:'entityNote',label:'備註',type:'textarea',value:row.note,full:true}])+'<div class="field full compact-subject-field"><label>可教授科目</label><small>這裡只記錄老師會教的項目，與收費方案分開管理；排課時會依這裡篩選老師。</small><div class="compact-check-grid">'+activeSubjects().map(function(subject){return '<label class="check-label"><input type="checkbox" name="teacherSubject" value="'+subject.id+'" '+((row.subjectIds||[]).indexOf(subject.id)>=0?'checked':'')+'>'+esc(subject.name)+'</label>';}).join('')+'</div></div>';
    if(type==='room')html=formFields([{id:'entityName',label:'教室名稱',value:row.name,required:true},{id:'entityRentalFee',label:'預設租金',type:'number',value:row.rentalFee||0},{id:'entityActive',label:'狀態',type:'select',value:String(row.active!==false),options:[['true','啟用'],['false','停用']]},{id:'entityNote',label:'教室備註',type:'textarea',value:row.note,full:true}]);
    if(type==='subject')html=formFields([{id:'entityName',label:'科目名稱',value:row.name,required:true},{id:'entitySort',label:'排序',type:'number',value:row.sort||state.subjects.length+1},{id:'entityActive',label:'狀態',type:'select',value:String(row.active!==false),options:[['true','上架中'],['false','停用']]}]);
    if(type==='leave')html=formFields([{id:'entityName',label:'請假原因',value:row.name,required:true},{id:'entitySort',label:'排序',type:'number',value:row.sort||state.leaveReasons.length+1},{id:'entityActive',label:'狀態',type:'select',value:String(row.active!==false),options:[['true','啟用'],['false','停用']]}]);
    if(type==='subjectMap')html=formFields([{id:'entitySourceSubject',label:'老師填寫的項目',value:row.name,required:true},{id:'entityTargetSubject',label:'對應到既有科目',type:'select',required:true,options:activeSubjects().filter(function(subject){return subject.id!==row.id;}).map(function(subject){return [subject.id,subject.name];})}]);
    if(type==='fee')html=formFields([{id:'entitySubject',label:'科目',type:'select',value:row.subjectId,required:true,options:configurableSubjects().map(function(s){return [s.id,s.name];})},{id:'entityName',label:'方案名稱',value:row.name,required:true},{id:'entityAmount',label:'學生收費金額',type:'number',value:row.amount||0},{id:'entityLessons',label:'每期堂數',type:'number',value:row.lessonCount||4},{id:'entitySplitType',label:'老師薪資方式',type:'select',value:row.splitType||'ratio',options:[['ratio','比例'],['fixed','每堂固定金額'],['none','老師薪資 $0']]},{id:'entitySplitValue',label:'比例或每堂金額（可填 0）',type:'number',value:row.splitValue||0},{id:'entityLeave',label:'請假規則',type:'select',value:String(row.leaveNoDeduct!==false),options:[['true','請假不扣堂'],['false','請假照常扣堂']]},{id:'entityExpiry',label:'有效天數（0 為不限）',type:'number',value:row.expiryDays||0},{id:'entityActive',label:'狀態',type:'select',value:String(row.active!==false),options:[['true','上架中'],['false','停用']]}]);
    if($('deleteFeePlanBtn'))$('deleteFeePlanBtn').remove();$('entityModalBody').innerHTML='<div class="form-grid three'+(type==='teacher'?' teacher-entity-form':'')+'">'+html+'</div>';if(type==='fee'){bindFeeSplitField();bindFeePlanName();}openModal('entityModal');
  }
  async function deleteEditedFeePlan(button){
    var id=entityContext.id,plan=feeById(id);if(!id||!plan.id)return;
    if(!window.confirm('確定刪除「'+plan.name+'」？\n\n系統會檢查學生同科目的最新期別；最新期別仍使用此方案時不能刪除。歷史期別與帳務紀錄會保留。'))return;
    button.disabled=true;
    try{
      await window.YouziCoursePreviewData.saveFeePlan({manualSyncPin:storedMigrationPin(),id:id,action:'delete'});
      state.feePlans=state.feePlans.filter(function(row){return row.id!==id;});
      closeModal('entityModal');save('收費方案已刪除');refreshFormOptions();renderSettings();toast('收費方案已刪除','歷史期別與帳務紀錄仍保留。');
    }catch(error){toast('無法刪除方案',clean(error.message),'error');}finally{button.disabled=false;}
  }
  function inferFeeKind(name){return /^外聘.*團/.test(name)?'external-group':/^外聘/.test(name)?'external':/^免費課程/.test(name)?'free':'legacy';}
  function automaticFeePlanName(kind,mode,value,amount,oldName){
    if(kind==='free')return '免費課程';
    if(kind==='legacy')return oldName;
    function neat(n){return String(Math.round(n*1000)/1000);}
    var split=mode==='ratio'?neat(value/10)+'/'+neat(10-value/10):mode==='fixed'?'每堂'+neat(value):'老師0元';
    return (kind==='external-group'?'外聘團':'外聘')+'('+split+')'+neat(amount);
  }
  function updateFeePlanName(){
    var kind=$('entityFeeKind');if(!kind)return;
    var amount=$('entityAmount'),name=$('entityName'),mode=$('entitySplitType').value;
    amount.setCustomValidity(kind.value==='free'&&Number(amount.value)!==0?'免費課程的收費金額需為 0。':'');
    name.value=automaticFeePlanName(kind.value,mode,Number($('entitySplitValue').value),Number(amount.value),name.dataset.originalName||name.value);
    $('entityFeeNamePreview').textContent='方案名稱：'+name.value;
  }
  function bindFeePlanName(){
    var name=$('entityName'),kind=entityContext.id?inferFeeKind(name.value):'external';name.dataset.originalName=name.value;name.parentElement.hidden=true;name.required=false;
    var field=document.createElement('div');field.className='field';
    field.innerHTML='<label for="entityFeeKind">方案類型</label><select id="entityFeeKind"><option value="external">外聘（個別）</option><option value="external-group">外聘團體</option><option value="free">免費課程</option>'+(kind==='legacy'?'<option value="legacy">既有方案（保留）</option>':'')+'</select>';
    name.parentElement.before(field);$('entityFeeKind').value=kind;
    var preview=document.createElement('div');preview.id='entityFeeNamePreview';preview.className='field full';preview.setAttribute('aria-live','polite');preview.style.fontWeight='700';preview.style.color='#166b55';field.parentElement.appendChild(preview);
    $('entityFeeKind').addEventListener('change',updateFeePlanName);$('entityAmount').addEventListener('input',updateFeePlanName);updateFeePlanName();
  }
  function feeShareText(value){
    function percent(n){return String(Math.round(n*10000)/100);}
    function portion(n){var tenths=Math.round(n*10000)/1000,whole=Math.round(tenths);return Math.abs(tenths-whole)<0.000001?['零','一','二','三','四','五','六','七','八','九','十'][whole]+'成':String(tenths)+'成';}
    return '老師拿'+portion(value)+'（'+percent(value)+'%），教室分'+portion(1-value)+'（'+percent(1-value)+'%）。';
  }
  function updateFeeSplitField(){
    var input=$('entitySplitValue'),mode=$('entitySplitType').value,hint=$('entitySplitHint'),label=$('entitySplitLabel');
    input.type=mode==='ratio'?'range':'number';input.step=mode==='ratio'?'1':'any';input.min='0';input.required=mode!=='none';input.disabled=mode==='none';input.setCustomValidity('');
    if(mode==='ratio')input.max='100';else input.removeAttribute('max');
    label.textContent=mode==='ratio'?'老師分成比例（左右拉動調整）':mode==='fixed'?'老師每堂固定金額（元，可填 0）':'老師薪資（元）';
    input.placeholder=mode==='fixed'?'例如：300':'';input.style.width='100%';input.style.accentColor='#166b55';
    if(mode==='none'){hint.textContent='老師每堂薪資為 0 元。';updateFeePlanName();return;}
    var value=Number(input.value)/(mode==='ratio'?100:1),invalid=input.value.trim()===''||!Number.isFinite(value)||value<0||(mode==='ratio'&&value>1);
    if(invalid){var message=mode==='ratio'?'請用滑桿選擇老師分成比例。':'請填大於或等於 0 的每堂金額。';input.setCustomValidity(message);hint.textContent=message;return;}
    if(mode==='ratio')input.setAttribute('aria-valuetext',feeShareText(value));else input.removeAttribute('aria-valuetext');
    hint.textContent=mode==='ratio'?feeShareText(value):'老師每堂固定領 '+money(value)+'，不依比例拆帳。';updateFeePlanName();
  }
  function bindFeeSplitField(){
    var input=$('entitySplitValue'),mode=$('entitySplitType'),prior=mode.value,values={};
    input.parentElement.querySelector('label').id='entitySplitLabel';
    var hint=document.createElement('small');hint.id='entitySplitHint';hint.setAttribute('aria-live','polite');input.setAttribute('aria-describedby',hint.id);input.parentElement.appendChild(hint);
    if(prior==='ratio')input.value=String(Math.round(teacherShareRatio(input.value)*100));
    values[prior]=input.value;
    input.addEventListener('input',function(){values[mode.value]=input.value;updateFeeSplitField();});
    mode.addEventListener('change',function(){values[prior]=input.value;input.type=mode.value==='ratio'?'range':'number';if(mode.value==='ratio'){input.min='0';input.max='100';}else input.removeAttribute('max');input.value=mode.value==='none'?'0':Object.prototype.hasOwnProperty.call(values,mode.value)?values[mode.value]:mode.value==='ratio'?'0':'';prior=mode.value;updateFeeSplitField();});
    updateFeeSplitField();
    if(entityContext.id){var remove=document.createElement('button');remove.type='button';remove.id='deleteFeePlanBtn';remove.className='btn outline';remove.style.marginRight='auto';remove.textContent='刪除方案';remove.addEventListener('click',function(){deleteEditedFeePlan(remove);});$('entityForm').querySelector('.modal-foot').prepend(remove);}
  }
  function formFields(fields){return fields.map(function(field){var classes='field'+(field.full?' full':''),input='';if(field.type==='select')input='<select id="'+field.id+'">'+(field.options||[]).map(function(option){return '<option value="'+esc(option[0])+'" '+(String(field.value)===String(option[0])?'selected':'')+'>'+esc(option[1])+'</option>';}).join('')+'</select>';else if(field.type==='textarea')input='<textarea id="'+field.id+'">'+esc(field.value||'')+'</textarea>';else input='<input id="'+field.id+'" type="'+(field.type||'text')+'" value="'+esc(field.value||'')+'" '+(field.required?'required':'')+'>';return '<div class="'+classes+'"><label for="'+esc(field.id)+'" class="'+(field.required?'required':'')+'">'+esc(field.label)+'</label>'+input+'</div>';}).join('');}
  async function submitEntity(event){
    event.preventDefault();
    var type=entityContext.type,id=entityContext.id,row={},old={},nextSort=function(collection){return collection.reduce(function(max,item){return Math.max(max,numberOf(item.sort));},0)+10;};
    if(type==='student'){row={id:id||uid('student'),name:$('entityName').value.trim(),phone:$('entityPhone').value.trim(),line:$('entityLine')?($('entityLine').value==='null'?null:$('entityLine').value==='true'):null,active:$('entityActive')?$('entityActive').value==='true':true,note:$('entityNote').value.trim()};entityContext.id=row.id;try{var studentSaved=await window.YouziCoursePreviewData.saveStudent(Object.assign({manualSyncPin:storedMigrationPin()},row));row=Object.assign(row,studentSaved.student);upsert(state.students,row);}catch(error){toast('學生資料尚未保存',clean(error&&error.message||error),'error');return;}}
    if(type==='teacher'){
      old=teacherById(id);if(!id){id=uid('teacher');entityContext.id=id;}row={id:id,name:$('entityName').value.trim(),phone:$('entityPhone').value.trim(),reward:numberOf(old.reward),deduction:numberOf(old.deduction),active:$('entityActive').value==='true',note:$('entityNote').value.trim(),subjectIds:$$('input[name="teacherSubject"]',$('entityModalBody')).filter(function(box){return box.checked;}).map(function(box){return box.value;})};
      if(!window.YouziCoursePreviewData||typeof window.YouziCoursePreviewData.saveTeacherSubjects!=='function'){toast('授課科目元件尚未載入','請重新整理後再試。','error');return;}
      try{var teacherSubjectResult=await window.YouziCoursePreviewData.saveTeacherSubjects({manualSyncPin:storedMigrationPin(),teacherId:row.id,subjectIds:row.subjectIds,profile:{name:row.name,phone:row.phone,active:row.active,note:row.note}});row.subjectIds=teacherSubjectResult.subjectIds||row.subjectIds;}catch(error){toast('老師授課科目尚未同步',clean(error&&error.message||error).slice(0,220),'error');return;}
      upsert(state.teachers,row);
    }
    if(type==='room'){old=roomById(id);row={id:id||uid('room'),name:$('entityName').value.trim(),sort:numberOf(old.sort)||nextSort(state.rooms),rentalFee:numberOf($('entityRentalFee').value),active:$('entityActive').value==='true',note:$('entityNote').value.trim(),allowedSubjectIds:Array.isArray(old.allowedSubjectIds)?old.allowedSubjectIds:[],policies:old.policies||{}};entityContext.id=row.id;try{await window.YouziCoursePreviewData.saveRoomSettings(Object.assign({manualSyncPin:storedMigrationPin(),roomId:row.id,publicName:row.name},row));}catch(error){toast('教室尚未保存',clean(error.message),'error');return;}upsert(state.rooms,row);}
    if(type==='subject'){
      row={id:id||uid('subject'),name:$('entityName').value.trim(),sort:numberOf($('entitySort').value),active:$('entityActive').value==='true'};
      if(!window.YouziCoursePreviewData||typeof window.YouziCoursePreviewData.saveSubjectCatalog!=='function'){toast('共用科目元件尚未載入','請重新整理後再試。','error');return;}
      try{var subjectResult=await window.YouziCoursePreviewData.saveSubjectCatalog({manualSyncPin:storedMigrationPin(),id:id,name:row.name,sort:row.sort,active:row.active});row=Object.assign({},row,subjectResult.subject||{});}catch(error){toast('共用科目尚未同步',clean(error&&error.message||error).slice(0,220),'error');return;}
      upsert(state.subjects,row);
    }
    if(type==='subjectMap'){
      var targetId=$('entityTargetSubject').value;
      if(!targetId){toast('請選擇既有科目','對應目標不能空白。','error');return;}
      if(!window.YouziCoursePreviewData||typeof window.YouziCoursePreviewData.mapSubjectSuggestion!=='function'){toast('科目對應元件尚未載入','請重新整理後再試。','error');return;}
      try{var mappingResult=await window.YouziCoursePreviewData.mapSubjectSuggestion({manualSyncPin:storedMigrationPin(),suggestionId:id,targetSubjectId:targetId});row=subjectById(targetId);state.subjects=state.subjects.filter(function(subject){return subject.id!==id;});state.teachers.forEach(function(teacher){if((mappingResult.teacherIds||[]).indexOf(teacher.id)<0)return;teacher.subjectIds=unique((teacher.subjectIds||[]).filter(function(subjectId){return subjectId!==id;}).concat([targetId]));});}catch(error){toast('科目對應失敗',clean(error&&error.message||error).slice(0,220),'error');return;}
    }
    if(type==='leave'){row={id:id||uid('leave'),name:$('entityName').value.trim(),sort:numberOf($('entitySort').value),active:$('entityActive').value==='true'};entityContext.id=row.id;try{await window.YouziCoursePreviewData.saveLeaveReason(Object.assign({manualSyncPin:storedMigrationPin()},row));}catch(error){toast('請假原因尚未保存',clean(error.message),'error');return;}upsert(state.leaveReasons,row);}
    if(type==='fee'){
      updateFeeSplitField();updateFeePlanName();if(!$('entitySplitValue').checkValidity()){$('entitySplitValue').reportValidity();return;}
      old=feeById(id);row={id:id||'',feeKind:$('entityFeeKind').value,subjectId:$('entitySubject').value,sort:numberOf(old.sort)||nextSort(state.feePlans),name:$('entityName').value.trim(),amount:numberOf($('entityAmount').value),lessonCount:numberOf($('entityLessons').value),splitType:$('entitySplitType').value,splitValue:$('entitySplitType').value==='none'?0:numberOf($('entitySplitValue').value)/($('entitySplitType').value==='ratio'?100:1),leaveNoDeduct:$('entityLeave').value==='true',expiryDays:numberOf($('entityExpiry').value),active:$('entityActive').value==='true',listed:true};
      if(!window.YouziCoursePreviewData||typeof window.YouziCoursePreviewData.saveFeePlan!=='function'){toast('正式收費元件尚未載入','請重新整理後再試。','error');return;}
      try{var feeResult=await window.YouziCoursePreviewData.saveFeePlan(Object.assign({manualSyncPin:storedMigrationPin()},row));row=feeResult.feePlan;upsert(state.feePlans,row);if(feeResult.subject)upsert(state.subjects,feeResult.subject);}catch(error){toast('正式收費方案尚未同步',clean(error&&error.message||error).slice(0,220),'error');return;}
    }
    if(!row.name){toast('請填寫名稱','名稱不能空白。','error');return;}
    save('設定已儲存');closeModal('entityModal');refreshFormOptions();
    if(type==='student'&&returnToScheduleAfterStudent){var draft=scheduleDraftAfterStudent;returnToScheduleAfterStudent=false;scheduleDraftAfterStudent=null;openSchedule({draft:draft,newStudentId:row.id});toast('學生已新增','已返回排課並自動選擇 '+row.name+'。');return;}
    if(currentView==='settings')renderSettings();if(currentView==='teachers')renderTeachers();if(currentView==='students')renderStudents();
  }
  function upsert(collection,row){var index=collection.findIndex(function(item){return item.id===row.id;});if(index>=0)collection[index]=Object.assign({},collection[index],row);else collection.push(row);}

  function roomPianoType(room){
    var explicit=clean(room&&room.pianoType).toLowerCase(),equipment=Array.isArray(room&&room.rentalEquipment)?room.rentalEquipment:[],name=clean(room&&room.name);
    if(['digital_piano','grand_piano','upright_piano','none'].indexOf(explicit)>=0)return explicit;
    if(equipment.indexOf('digital_piano')>=0)return 'digital_piano';
    if(equipment.indexOf('grand_piano')>=0)return 'grand_piano';
    if(equipment.indexOf('upright_piano')>=0)return 'upright_piano';
    if(/展演|團練/.test(name))return 'digital_piano';
    if(/YAMAHA.*平台|平台.*YAMAHA|5號鋼琴|五號鋼琴/i.test(name))return 'grand_piano';
    if(/KAWAI|卡哇伊|YAMAHA.*直立|直立.*YAMAHA/i.test(name))return 'upright_piano';
    return 'none';
  }
  function openPolicy(roomId){
    if(!settingsWritable())return;
    policyRoomId=roomId;
    var room=roomById(roomId),weekdays=[['mon','星期一'],['tue','星期二'],['wed','星期三'],['thu','星期四'],['fri','星期五'],['sat','星期六'],['sun','星期日']],allowed=Array.isArray(room.allowedSubjectIds)?room.allowedSubjectIds:[],useOptions=[['piano','彈鋼琴'],['drums','練鼓'],['band','團練'],['guzheng','古箏'],['recording','錄音室'],['other','其他用途']],pianoOptions=[['none','無鋼琴'],['digital_piano','電鋼琴'],['grand_piano','平台鋼琴'],['upright_piano','直立鋼琴']],equipmentOptions=[['acoustic_drums','傳統鼓'],['electronic_drums','電子鼓']],hasExplicitRoomUses=room.roomRulesVersion===1&&Object.prototype.hasOwnProperty.call(room,'rentalUseTypes')&&Array.isArray(room.rentalUseTypes),roomUses=hasExplicitRoomUses?room.rentalUseTypes.slice():[],roomEquipment=Array.isArray(room.rentalEquipment)?room.rentalEquipment.slice():[],pianoType=roomPianoType(room),name=clean(room.name);
    if(isGuzhengRoom(room)){
      equipmentOptions.push(['guzheng','古箏']);
      if(Array.isArray(room.rentalUseTypes)){hasExplicitRoomUses=true;roomUses=room.rentalUseTypes.slice();}
    }else useOptions=useOptions.filter(function(option){return option[0]!=='guzheng';});
    if(roomUses.indexOf('guitar')>=0||roomUses.indexOf('teaching')>=0)roomUses.push('other');
    roomUses=Array.from(new Set(roomUses.filter(function(value){return useOptions.some(function(option){return option[0]===value;});})));
    if(!hasExplicitRoomUses){
      roomUses=['other'];
      if(/鋼琴|平台|琴房|piano|yamaha|kawai|卡哇伊|展演|團練/i.test(name))roomUses.push('piano');
      if(/鼓|展演|團練/.test(name))roomUses.push('drums');
      if(/展演|團練|表演/.test(name))roomUses.push('band');
      if(roomHasGuzheng(room))roomUses.push('guzheng');
      if(/錄音室|錄音/.test(name))roomUses.push('recording');
      roomUses=Array.from(new Set(roomUses));
    }
    if(!roomEquipment.length){if(/傳統鼓|爵士鼓|團練/.test(name))roomEquipment.push('acoustic_drums');if(/電子鼓/.test(name))roomEquipment.push('electronic_drums');}
    if(roomHasGuzheng(room)&&roomEquipment.indexOf('guzheng')<0)roomEquipment.push('guzheng');
    $('policyWeekday').innerHTML=weekdays.map(function(row){return '<option value="'+row[0]+'">'+row[1]+'</option>';}).join('');
    $('policyModalTitle').textContent=room.name+'・教室設定';
    $('policyRoomName').value=room.name||'';
    $('policyRentalFee').value=numberOf(room.rentalFee);
    $('policyRoomCapacity').value=Math.max(1,numberOf(room.capacity)||(/展演|團練|表演/.test(name)?8:3));
    $('policyRoomActive').value=String(room.active!==false);
    $('policyRoomNote').value=room.note||'';
    $('policyRentalUseChoices').innerHTML=useOptions.map(function(option){return '<label class="check-label"><input type="checkbox" data-policy-rental-use="'+option[0]+'" '+(roomUses.indexOf(option[0])>=0?'checked':'')+'>'+option[1]+'</label>';}).join('');
    $('policyRentalEquipmentChoices').innerHTML=pianoOptions.map(function(option){return '<label class="check-label"><input type="radio" name="policyPianoType" value="'+option[0]+'" '+(pianoType===option[0]?'checked':'')+'>'+option[1]+'</label>';}).join('')+equipmentOptions.map(function(option){return '<label class="check-label"><input type="checkbox" data-policy-rental-equipment="'+option[0]+'" '+(roomEquipment.indexOf(option[0])>=0?'checked':'')+'>'+option[1]+'</label>';}).join('');
    $('policySubjectChoices').innerHTML=activeSubjects().map(function(subject){var checked=!allowed.length||allowed.indexOf(subject.id)>=0;return '<label class="check-label"><input type="checkbox" data-policy-room-subject="'+subject.id+'" '+(checked?'checked':'')+'>'+esc(subject.name)+'</label>';}).join('');
    renderPolicy();openModal('policyModal');
  }
  function renderPolicy(){var room=clone(roomById(policyRoomId)),day=$('policyWeekday').value||'mon',dayPolicies=(room.policies||{})[day]||{},html='';for(var min=overallScheduleRange(state.settings.dailyHours).start;min<overallScheduleRange(state.settings.dailyHours).end;min+=30){var time=minToTime(min),explicit=Object.prototype.hasOwnProperty.call(dayPolicies,time),policy=dayPolicies[time]||{},allowSchedule=explicit?!policy.blockSchedule:true,allowRental=explicit?!policy.blockRental:true;html+='<div class="policy-row simple '+(min%60===0?'hour':'')+'"><strong>'+time+'</strong><label class="check-label"><input type="checkbox" data-policy-schedule="'+time+'" '+(allowSchedule?'checked':'')+'>可排課</label><label class="check-label"><input type="checkbox" data-policy-rental="'+time+'" '+(allowRental?'checked':'')+'>可租用</label><span>'+(allowSchedule&&allowRental?'全部開放':allowSchedule?'只可排課':allowRental?'只可租用':'不開放')+'</span></div>';}$('policyModalBody').innerHTML=html;}
  function applyPolicyBulk(mode){var body=$('policyModalBody');$$('[data-policy-schedule]',body).forEach(function(box){var rental=qs('[data-policy-rental="'+box.dataset.policySchedule+'"]',body);box.checked=mode!=='close';rental.checked=mode==='open';});}
  async function savePolicy(){
    if(!settingsWritable())return;
    var room=clone(roomById(policyRoomId)),day=$('policyWeekday').value,body=$('policyModalBody'),selected=$$('[data-policy-room-subject]',$('policySubjectChoices')).filter(function(box){return box.checked;}).map(function(box){return box.dataset.policyRoomSubject;}),allCount=activeSubjects().length,pianoChoice=qs('input[name="policyPianoType"]:checked',$('policyRentalEquipmentChoices')),pianoType=pianoChoice?pianoChoice.value:'none';
    room.name=$('policyRoomName').value.trim()||room.name;
    room.rentalFee=numberOf($('policyRentalFee').value);
    room.capacity=Math.max(1,numberOf($('policyRoomCapacity').value)||1);
    room.rentalUseTypes=$$('[data-policy-rental-use]',$('policyRentalUseChoices')).filter(function(box){return box.checked;}).map(function(box){return box.dataset.policyRentalUse;});
    room.roomRulesVersion=1;
    room.pianoType=pianoType;
    room.rentalEquipment=$$('[data-policy-rental-equipment]',$('policyRentalEquipmentChoices')).filter(function(box){return box.checked;}).map(function(box){return box.dataset.policyRentalEquipment;});
    if(pianoType!=='none')room.rentalEquipment.push('piano',pianoType);
    room.rentalEquipment=Array.from(new Set(room.rentalEquipment));
    room.active=$('policyRoomActive').value==='true';
    room.note=$('policyRoomNote').value.trim();
    room.allowedSubjectIds=selected.length===allCount?[]:selected.length?selected:['__none__'];
    if(!room.policies)room.policies={};
    if(!room.policies[day])room.policies[day]={};
    $$('[data-policy-schedule]',body).forEach(function(box){var time=box.dataset.policySchedule,rental=qs('[data-policy-rental="'+time+'"]',body);room.policies[day][time]=Object.assign({},room.policies[day][time],{blockSchedule:!box.checked,blockRental:!rental.checked});});
    var pin=storedMigrationPin();
    try{
      if(!window.YouziCoursePreviewData||typeof window.YouziCoursePreviewData.saveRoomSettings!=='function')throw new Error('教室設備同步元件尚未載入。');
      await window.YouziCoursePreviewData.saveRoomSettings({
        manualSyncPin:pin,
        roomId:room.id,
        publicName:room.name,
        note:room.note,
        rentalFee:room.rentalFee,
        capacity:room.capacity,
        active:room.active!==false,
        rentable:room.rentable!==false,
        teacherSchedulable:room.teacherSchedulable!==false,
        allowedSubjectIds:room.allowedSubjectIds,
        rentalUseTypes:room.rentalUseTypes,
        policies:room.policies,
        pianoType:room.pianoType,
        equipment:room.rentalEquipment
      });
      upsert(state.rooms,room);save('教室設定已保存至雲端');closeModal('policyModal');refreshFormOptions();renderSettings();renderCalendar();
      toast('教室設定已儲存','教室用途、設備、鋼琴種類、科目與開放時段都已同步；排課與租用會共用同一套條件。');
    }catch(error){
      var message=clean(error&&error.message||'教室設備同步失敗');
      if(message.indexOf('密碼')>=0||message.indexOf('permission-denied')>=0)clearMigrationPin();
      toast('教室設定尚未保存',message.slice(0,220),'error');
    }
  }

  function storedMigrationPin(){
    var value='';try{value=clean(sessionStorage.getItem(PIN_KEY));}catch(_){}
    return value;
  }

  function migrationPin(){
    var value=storedMigrationPin();
    if(value)return value;
    value=clean(window.prompt('請輸入音教雲「手動同步密碼」：')||'');
    if(!value)return '';
    if(value.length<12||value.length>64){toast('密碼格式不正確','手動同步密碼應為 12～64 碼。','error');return '';}
    try{sessionStorage.setItem(PIN_KEY,value);}catch(_){}
    return value;
  }

  function clearMigrationPin(){try{sessionStorage.removeItem(PIN_KEY);}catch(_){}}

  function mergePortalRentals(target,result){
    if(!target||target.version!==3)return target;
    result=result||{};
    var bookingIds=new Set((result.bookingIds||[]).map(clean).filter(Boolean));
    target.events=(target.events||[]).filter(function(row){
      if(row.type!=='rental')return true;
      if(clean(row.source)==='course-portal')return false;
      return !bookingIds.has(clean(row.id));
    }).concat(clone(result.events||[]));
    if(!target.dataMeta||typeof target.dataMeta!=='object')target.dataMeta={};
    target.dataMeta.portalBookingsUpdatedAt=clean(result.updatedAt)||new Date().toISOString();
    return normalizeState(target);
  }

  async function refreshPortalRentals(){
    var pin=storedMigrationPin();
    if(!pin||!state||!window.YouziCoursePreviewData||typeof window.YouziCoursePreviewData.loadPortalRentals!=='function')return false;
    try{
      var result=await window.YouziCoursePreviewData.loadPortalRentals({manualSyncPin:pin});
      if(formalState&&formalState.version===3){
        formalState=mergePortalRentals(formalState,result);
        formalState.readOnly=true;
        formalState.dataMode='migration';
      }
      state=mergePortalRentals(state,result);
      if(state.dataMode==='sandbox')state.readOnly=false;
      if(formalState&&formalState.version===3)await storeSynchronizedDatabases(formalState,state);
      else await storeWorkspaceDatabase(state);
      updateModeUI();
      if(currentView==='calendar')renderCalendar();
      return true;
    }catch(error){
      var message=clean(error&&error.message);
      if(message.indexOf('密碼')>=0||message.indexOf('permission-denied')>=0)clearMigrationPin();
      return false;
    }
  }

  async function forceCancelPortalRental(button){
    var event=findEvent($('eventModal').dataset.eventId),bookingId=clean(button&&button.dataset.portalRentalCancel||event&&event.portalBookingId);
    if(!event||!bookingId)return;
    if(!window.confirm('確定要強制取消「'+eventDisplayName(event)+'」這筆教室租用嗎？取消後會立即釋放教室時段。'))return;
    var entered=window.prompt('取消原因（可以留白）：','管理者取消');
    if(entered===null)return;
    var pin=storedMigrationPin();
    if(!window.YouziCoursePreviewData||typeof window.YouziCoursePreviewData.cancelPortalRental!=='function'){toast('取消功能尚未載入','請重新整理頁面後再試。','error');return;}
    button.disabled=true;
    try{
      var result=await window.YouziCoursePreviewData.cancelPortalRental({manualSyncPin:pin,bookingId:bookingId,reason:clean(entered)});
      closeModal('eventModal');
      materializeEvent(event).status='cancelled';materializeEvent(event).active=false;renderCalendar();scheduleWorkspaceSave();
      toast('租用已取消',clean(result&&result.message)||'教室時段已釋放。');
    }catch(error){
      var message=clean(error&&error.message||'取消租用失敗');
      if(message.indexOf('密碼')>=0||message.indexOf('permission-denied')>=0)clearMigrationPin();
      toast('取消租用失敗',message,'error');
    }finally{button.disabled=false;}
  }

  function preserveWorkspaceConfiguration(target,previous){
    if(!previous||previous.dataMode==='empty')return target;
    target.settings=clone(previous.settings||target.settings||{});
    var previousRooms={};(previous.rooms||[]).forEach(function(row){previousRooms[row.id]=row;});
    target.rooms=(target.rooms||[]).map(function(room){
      var prior=previousRooms[room.id];if(!prior)return room;
      ['sort'].forEach(function(key){
        if(Object.prototype.hasOwnProperty.call(prior,key))room[key]=prior[key]&&typeof prior[key]==='object'?clone(prior[key]):prior[key];
      });
      return room;
    });
    // A bounded calendar response omits the pricing catalog. Only a full
    // workspace/catalog response is authoritative about an empty plan list.
    if(target.dataMeta&&target.dataMeta.partial&&!(target.feePlans||[]).length)target.feePlans=clone(previous.feePlans||[]);
    var previousFees={};(previous.feePlans||[]).forEach(function(row){previousFees[row.id]=row;});
    target.feePlans=(target.feePlans||[]).map(function(row){
      var prior=previousFees[row.id];if(prior){row.sort=prior.sort;}return row;
    });
    var previousSubjects={};(previous.subjects||[]).forEach(function(row){previousSubjects[row.id]=row;});
    target.subjects=(target.subjects||[]).map(function(row){if(previousSubjects[row.id])row.sort=previousSubjects[row.id].sort;return row;});
    return target;
  }

  function workspaceFromFormal(source,previous,preserveConfiguration){
    var next=clone(source);
    if(preserveConfiguration)next=preserveWorkspaceConfiguration(next,previous);
    next.currentDate=dateKey(previous&&previous.currentDate)||dateKey(next.currentDate)||todayKey();
    next.readOnly=false;next.dataMode='sandbox';next.clipboard=null;
    next.sandboxMeta={
      createdAt:new Date().toISOString(),
      updatedAt:new Date().toISOString(),
      baselineRunId:sandboxRunId(source)||'音教雲同步資料',
      baselineLoadedAt:clean((source.dataMeta||{}).loadedAt)
    };
    next=normalizeState(next);next.readOnly=false;next.dataMode='sandbox';
    return next;
  }

  async function applyFormalState(source,options){
    options=options||{};
    var previous=options.previousWorkspace||state;
    var nextFormal=normalizeState(clone(source));nextFormal.readOnly=true;nextFormal.dataMode='migration';
    var nextWorkspace=workspaceFromFormal(nextFormal,previous,options.preserveConfiguration===true);
    var stored=await storeSynchronizedDatabases(nextFormal,nextWorkspace);
    if(!stored)throw new Error('最新資料無法安全寫入本機，原資料未變更。');
    formalState=nextFormal;
    // A navigation or midnight can occur during the IndexedDB write.
    if(state&&state.currentDate)nextWorkspace.currentDate=state.currentDate;
    state=nextWorkspace;
    updateModeUI();refreshFormOptions();switchView(options.keepView===false?'calendar':currentView);
    return state;
  }

  async function restoreFormalDatabase(){
    var cached=formalState&&formalState.dataMode!=='empty'?formalState:await readFormalDatabase();
    if(cached&&cached.version===3){
      formalState=normalizeState(cached);formalState.readOnly=true;formalState.dataMode='migration';
      var workspace=await readWorkspaceDatabase();
      if(
        workspace&&workspace.version===3&&
        clean((workspace.sandboxMeta||{}).baselineRunId)===sandboxRunId(formalState)
      ){
        state=normalizeState(workspace);state.readOnly=false;state.dataMode='sandbox';
      }else{
        state=workspaceFromFormal(formalState,null,false);
        await storeWorkspaceDatabase(state);
      }
      await storeFormalDatabase(formalState);
      try{localStorage.removeItem(FORMAL_CACHE_KEY);}catch(_){}
      updateModeUI();refreshFormOptions();switchView(currentView);
      toast('資料已自動開啟','上次操作已保留；要取得舊系統最新內容時再按同步。');
      return true;
    }
    var pin=storedMigrationPin();
    if(!pin)return false;
    loadingMigration=true;updateModeUI();
    try{
      await loadMigrationFromMirror(pin,{preserveConfiguration:false});
      toast('資料已自動載入','之後開啟課程日表會直接顯示，不需要重複載入。');
      return true;
    }catch(error){
      var message=clean(error&&error.message||'無法自動讀取同步資料');
      if(message.indexOf('密碼')>=0||message.indexOf('permission-denied')>=0)clearMigrationPin();
      return false;
    }finally{loadingMigration=false;updateModeUI();}
  }

  async function loadMigrationFromMirror(pin,options){
    options=options||{};
    if(!window.YouziCoursePreviewData||typeof window.YouziCoursePreviewData.load!=='function')throw new Error('音教雲同步元件尚未載入。');
    var previous=state;
    var loaded=await window.YouziCoursePreviewData.load({manualSyncPin:pin,anchorDate:state&&state.currentDate||todayKey()});
    if(!loaded.dataMeta||typeof loaded.dataMeta!=='object')loaded.dataMeta={};
    await applyFormalState(loaded,{
      previousWorkspace:previous,
      preserveConfiguration:options.preserveConfiguration===true,
      keepView:true
    });
    try{localStorage.removeItem(FORMAL_CACHE_KEY);}catch(_){}
    return state;
  }

  async function syncInjiaoyun(){
    toast('已正式使用新系統','舊音教雲同步已停用，請直接在新系統操作。');
  }

  function calendarPartial(){return Boolean(state&&state.dataMeta&&state.dataMeta.partial);}
  // Cache only ledgers explicitly opened in this calendar snapshot. A new
  // calendar state gets a new cache, so an old request cannot overwrite it.
  var studentDetailCaches=new WeakMap(),studentDetailRequest=0;
  function studentDetailCache(){
    var cache=studentDetailCaches.get(state);
    if(!cache){cache={ready:new Set(),pending:new Map(),catalog:null};studentDetailCaches.set(state,cache);}
    return cache;
  }
  async function ensureStudentDetails(ids){
    var target=state,cache=studentDetailCache(),api=window.YouziCoursePreviewData;
    if(!cache.catalog)cache.catalog=api.loadScheduleCatalog().then(function(rows){target.feePlans=rows;if(rows.subjects)target.subjects=rows.subjects;if(rows.teachers)target.teachers=rows.teachers;}).catch(function(error){cache.catalog=null;throw error;});
    var requests=ids.map(function(id){
      if(cache.ready.has(id))return Promise.resolve();
      if(!cache.pending.has(id))cache.pending.set(id,Promise.all([cache.catalog,api.refreshWorkspaceSlice({studentIds:[id]})]).then(function(results){
        var payload=results[1];
        if(state!==target)return;
        api.applyWorkspaceSlice(target,payload);cache.ready.add(id);
      }).finally(function(){cache.pending.delete(id);}));
      return cache.pending.get(id);
    });
    await Promise.all([cache.catalog].concat(requests));
    if(state!==target)return false;
    // Mutations use authenticated, scoped server APIs; keep partial=true so
    // this bounded snapshot is never saved as a complete workspace.
    state.readOnly=false;state.dataMode='sandbox';return true;
  }
  function afterStudentDetailsReady(ids,action,modalId,title){
    var request=++studentDetailRequest;
    if(!calendarPartial())return false;
    ids=Array.from(new Set(ids.map(clean).filter(Boolean)));
    var cache=studentDetailCache();
    if(!isReadOnly()&&cache.catalog&&ids.every(function(id){return cache.ready.has(id);}))return false;
    $(modalId+'Title').textContent=title||'課程明細';$(modalId+'Subtitle').textContent='正在讀取這位學生的資料…';
    $(modalId+'Body').textContent='正在讀取學費與簽到紀錄…';$(modalId+'Foot').innerHTML='';
    if(modalId==='eventModal'){$('eventTypeBadge').textContent='';delete $(modalId).dataset.eventId;}
    openModal(modalId);
    ensureStudentDetails(ids).then(function(ready){
      if(ready&&request===studentDetailRequest&&$(modalId).classList.contains('open'))action();
    }).catch(function(error){
      if(request!==studentDetailRequest||!$(modalId).classList.contains('open'))return;
      $(modalId+'Subtitle').textContent='資料讀取未完成';$(modalId+'Body').textContent='請關閉視窗後重新點選這位學生。';toast('學生資料讀取失敗',clean(error.message),'error');
    });
    return true;
  }
  async function ensureWorkspaceDetails(){
    if(workspaceLoadPromise)await workspaceLoadPromise;
    if(calendarPartial())return loadPublishedWorkspace();
    return !isReadOnly();
  }
  function afterWorkspaceReady(action){
    if(!calendarPartial()&&!calendarBootstrapLoading)return false;
    ensureWorkspaceDetails().then(function(ready){
      if(ready)action();
      else if(currentView==='students')$('studentRows').innerHTML='<tr><td colspan="7">學生資料讀取失敗，請重新整理頁面後再試。</td></tr>';
    });
    return true;
  }
  function calendarRangeReady(start,end,nodeId,render){
    var meta=state.dataMeta||{};
    if(!meta.partial||(start>=meta.rangeStart&&end<=meta.rangeEnd))return true;
    // Keep the selected day within the requested week when loading a distant week.
    if(nodeId==='weekScheduleDays'&&(state.currentDate<start||state.currentDate>end))state.currentDate=start;
    $(nodeId).textContent='正在讀取這個日期的課表…';
    loadPublishedWorkspace({calendarOnly:true,anchorDate:start}).then(function(ready){
      if(ready)render();else $(nodeId).textContent='課表讀取未完成，請重新整理後再試。';
    });
    return false;
  }
  function applyCalendarState(loaded){
    clearTimeout(workspaceSaveTimer);
    // A bounded calendar is never persisted over a complete ledger snapshot.
    var mobilePayroll=(mobileAdmin()||currentView==='teachers'||state.teacherPayouts)?{payouts:state.teacherPayouts,rows:state.teacherPayroll||[],adjustments:state.teacherAdjustments||[],months:state.dataMeta&&state.dataMeta.teacherPayrollMonths}:null;
    // The response anchor may predate a click on Today, a date change or midnight.
    var selectedDay=state.currentDate;
    state=normalizeState(preserveWorkspaceConfiguration(clone(loaded),state));
    if(selectedDay)state.currentDate=selectedDay;
    if(mobilePayroll){state.teacherPayouts=mobilePayroll.payouts||{};state.teacherPayroll=mobilePayroll.rows;state.teacherAdjustments=mobilePayroll.adjustments;if(mobilePayroll.months)state.dataMeta.teacherPayrollMonths=mobilePayroll.months;}
    state.readOnly=true;state.dataMode='migration';state.clipboard=null;
    updateModeUI();refreshFormOptions();switchView(currentView==='students'?'students':currentView==='teachers'?'teachers':currentView==='settings'?'settings':'calendar');
  }
  function loadPublishedWorkspace(options){
    if(workspaceLoadPromise)return workspaceLoadPromise;
    if(loadingMigration||operationRunning)return Promise.resolve(false);
    var calendarOnly=options&&options.calendarOnly===true;
    var keepCalendarVisible=calendarPartial()&&!calendarOnly;
    calendarBootstrapLoading=calendarOnly;
    closeModal('loadPublishedModal');
    loadingMigration=true;operationRunning=true;updateModeUI();
    // Keep the freshly verified calendar visible while its ledger is loading.
    if(!keepCalendarVisible)$('scheduleGrid').classList.add('hidden');
    $('loadPublishedBtn').disabled=true;
    $('operationProgressText').textContent=calendarOnly?'正在讀取課表…':'正在讀取課程與帳務明細…';
    $('operationProgress').classList.remove('hidden');
    workspaceLoadPromise=(async function(){
      try{
        var loaded=await window.YouziCoursePreviewData.loadPublished({anchorDate:options&&options.anchorDate||state.currentDate||todayKey(),calendarOnly:calendarOnly});
        if(loaded.dataMeta&&loaded.dataMeta.partial){applyCalendarState(loaded);}
        else await applyFormalState(loaded,{previousWorkspace:state,preserveConfiguration:true,keepView:true});
        $('calendarReauthPanel').classList.add('hidden');
        return true;
      }catch(error){
        state.readOnly=true;state.dataMode='migration';updateModeUI();
        if(error&&error.reauth)$('calendarReauthPanel').classList.remove('hidden');
        toast('雲端資料載入失敗，目前僅供查閱',clean(error&&error.message).slice(0,220),'error');
        return false;
      }finally{
        loadingMigration=false;operationRunning=false;calendarBootstrapLoading=false;workspaceLoadPromise=null;
        $('scheduleGrid').classList.remove('hidden');
        $('loadPublishedBtn').disabled=false;$('operationProgress').classList.add('hidden');updateModeUI();if(calendarOnly)refreshIrregularList();
        // Ledger details are loaded by ensureWorkspaceDetails only on demand.
        // Reading the day board must not trigger a second, full-history load.
      }
    })();
    return workspaceLoadPromise;
  }


  function bindEvents(){
    bindRoomReorder();
    bindFeeReorder();
    $$('[data-view]').forEach(function(node){node.addEventListener('click',function(){switchView(node.dataset.view);});});$$('[data-view-jump]').forEach(function(node){node.addEventListener('click',function(){switchView(node.dataset.viewJump);});});$$('[data-close-modal]').forEach(function(node){node.addEventListener('click',function(){closeModal(node.dataset.closeModal);});});$$('.modal-backdrop').forEach(function(node){node.addEventListener('click',function(event){if(event.target===node)closeModal(node.id);});});
    ['topNewEvent','sideNewEvent','calendarNewEvent'].forEach(function(id){var node=$(id);if(node)node.addEventListener('click',function(){openSchedule({date:state.currentDate});});});$$('[data-day-step]').forEach(function(node){node.addEventListener('click',function(){state.currentDate=shiftDate(mobileAdmin()&&weekMode?weekStartKey(weekAnchor||state.currentDate):state.currentDate,numberOf(node.dataset.dayStep)*(mobileAdmin()&&weekMode?7:1));if(weekMode)weekAnchor=state.currentDate;renderCalendar();});});$('todayBtn').addEventListener('click',function(){state.currentDate=todayKey();weekAnchor=state.currentDate;renderCalendar();});$('calendarDate').addEventListener('change',function(){state.currentDate=this.value;weekAnchor=this.value;renderCalendar();});$('weekScheduleBtn').addEventListener('click',function(){weekAnchor=state.currentDate;setWeekMode(mobileAdmin()||desktopCalendar()?!weekMode:true);});$('closeWeekBtn').addEventListener('click',function(){setWeekMode(false);});$('thisWeekBtn').addEventListener('click',function(){weekAnchor=todayKey();renderWeekSchedule();});$$('[data-week-step]').forEach(function(button){button.addEventListener('click',function(){weekAnchor=shiftDate(weekStartKey(weekAnchor||state.currentDate),numberOf(button.dataset.weekStep)*7);renderWeekSchedule();});});$('weekTeacher').addEventListener('change',renderWeekSchedule);$('weekScheduleDays').addEventListener('click',function(event){var button=event.target.closest('[data-week-event-id]');if(!button)return;var date=button.dataset.weekEventDate,row=eventsForDate(date).find(function(item){return item.id===button.dataset.weekEventId;});if(row){state.currentDate=date;$('calendarDate').value=date;eventDetails(row);}});$('scheduleForm').addEventListener('submit',submitSchedule);$('eventRenterType').addEventListener('change',updateRentalStudentPicker);$('rentalStudentSearch').addEventListener('input',debounce(searchRentalStudents,120));$('rentalStudentMatches').addEventListener('click',function(event){var button=event.target.closest('[data-rental-student]');if(button)selectRentalStudent(button.dataset.rentalStudent);});
    $$('[data-schedule-kind]',$('scheduleTypeTabs')).forEach(function(button){button.addEventListener('click',function(){setScheduleKind(button.dataset.scheduleKind);updateScheduleConflict();});});$('eventStudentSearch').addEventListener('input',debounce(renderScheduleStudentMatches,120));$('eventStudentMatches').addEventListener('click',function(event){var button=event.target.closest('[data-schedule-student-id]');if(button)selectScheduleStudent(button.dataset.scheduleStudentId,true);});$('eventStudentSelected').addEventListener('click',function(event){if(event.target.closest('[data-clear-schedule-student]')){selectScheduleStudent('',false);$('eventStudentSearch').value='';$('eventStudentSearch').focus();}});['eventDate','eventStart','eventDuration','eventRoom','eventType','eventTeacher','eventTuitionPeriod'].forEach(function(id){$(id).addEventListener('change',function(){if(id==='eventDate')updateEventStartOptionsForDate(this.value,$('eventStart').value);if(id==='eventDuration'){delete $('scheduleForm').dataset.sourceSubjectId;delete $('scheduleForm').dataset.halfHourAcknowledged;if(numberOf($('eventDuration').value)===30&&['fixed','single'].indexOf($('eventType').value)>=0){if(window.confirm('30分鐘增課提醒\n\n新增本次30分鐘課程後，請於接下來四堂課內，再安排一次30分鐘課程，讓兩次半小時合計為一堂，方便實體上課證完整登記。兩次課程需分別新增、分別簽到，系統不會自動安排。\n\n確認表示已了解並會在四堂課內安排完成。'))$('scheduleForm').dataset.halfHourAcknowledged='true';else $('eventDuration').value='60';}}if(id==='eventRoom')updateRentalFields(true);else if(id==='eventType')updateRentalFields(false);if(id==='eventTuitionPeriod')updateSpecialLessonFields(true);if(id==='eventDate')updateTuitionOptions();updateScheduleConflict();});});$('eventSubject').addEventListener('change',function(){$('scheduleSetup').value='existing';updateTeacherOptions();updateTuitionOptions();updateRoomOptions();updateSpecialLessonFields(true);updateScheduleConflict();});$('eventStudent').addEventListener('change',function(){selectScheduleStudent(this.value,false);});$('eventSingleKind').addEventListener('change',function(){updateSpecialLessonFields(true);updateScheduleConflict();});$('eventFrequency').addEventListener('change',function(){$('repeatUntilField').classList.toggle('hidden',this.value==='once'||$('eventType').value!=='fixed'||!!permanentScheduleSource);});$('scheduleNewTuition').addEventListener('click',createScheduleTuition);$('quickAddStudent').addEventListener('click',function(){setScheduleStudentMode('new');});$('scheduleStudentCount').addEventListener('change',updateScheduleEnrollment);$('scheduleChooseExisting').addEventListener('click',function(){setScheduleStudentMode('existing');});$('scheduleSetup').addEventListener('change',updateScheduleEnrollment);$('schedulePlan').addEventListener('change',updateScheduleEnrollment);
    $('scheduleGrid').addEventListener('click',function(event){var eventButton=event.target.closest('[data-event-id]');if(eventButton){var row=findEvent(eventButton.dataset.eventId);if(row){if(state.clipboard&&isNonOccupyingEvent(row)){if(isReadOnly()&&!calendarPartial()){toast('資料尚未載入','請先載入新系統資料。','error');return;}if(pasteToSlot(row.roomId,row.start))return;}eventDetails(row);}return;}var slot=event.target.closest('[data-slot-room]');if(slot){if(isReadOnly()&&!calendarPartial()){toast('資料尚未載入','請先載入新系統資料。','error');return;}if(pasteToSlot(slot.dataset.slotRoom,slot.dataset.slotTime))return;openSchedule({date:state.currentDate,roomId:slot.dataset.slotRoom,start:slot.dataset.slotTime});}});$('cancelClipboard').addEventListener('click',function(){state.clipboard=null;renderCalendar();});
    $('eventStudentEditActions').addEventListener('click',function(event){var button=event.target.closest('[data-event-edit-student]');if(!button||!writable('編輯學生基本資料'))return;var lesson=findEvent($('eventModal').dataset.eventId),id=button.dataset.eventEditStudent;if(!lesson||(lesson.studentIds||[]).indexOf(id)<0||!studentById(id).id)return;closeModal('eventModal');openEntity('student',id);});
    $('eventModalBody').addEventListener('click',function(event){var rentalCancel=event.target.closest('[data-portal-rental-cancel]');if(rentalCancel){forceCancelPortalRental(rentalCancel);return;}var deletion=event.target.closest('[data-period-delete]');if(deletion){deleteTuitionPeriod(deletion.dataset.periodDelete);return;}var refundLink=event.target.closest('[data-refund-link]');if(refundLink){openRefundLessonLink(refundLink.dataset.refundLink,Number(refundLink.dataset.refundIndex));return;}var correction=event.target.closest('[data-transaction-correct]');if(correction){correctTuitionTransaction(correction.dataset.transactionCorrect,Number(correction.dataset.transactionIndex));return;}var receipt=event.target.closest('[data-tuition-receipt-period]');if(receipt){ensureAndOpenTuitionReceipt(receipt);return;}var override=event.target.closest('[data-teacher-pay-override]');if(override){openTeacherPayOverride(override.dataset.teacherPayOverride);return;}var newPeriod=event.target.closest('[data-event-new-period]');if(newPeriod){closeModal('eventModal');var source=findEvent($('eventModal').dataset.eventId);openTuition(newPeriod.dataset.eventNewPeriod,'',source&&source.subjectId,source);return;}var action=event.target.closest('[data-event-action]');if(action){eventAction(action.dataset.eventAction);return;}var editPeriod=event.target.closest('[data-period-edit]');if(editPeriod){closeModal('eventModal');openTuition('',editPeriod.dataset.periodEdit);return;}var lesson=event.target.closest('[data-lesson-period]');if(lesson){openLessonAction(lesson.dataset.lessonPeriod,lesson.dataset.lessonSlot);return;}var pay=event.target.closest('[data-period-pay]');if(pay){closeModal('eventModal');openTransaction(pay.dataset.periodPay);return;}var button=event.target.closest('[data-attendance]');if(!button)return;var status=button.dataset.attendance,reason='';if(status==='leave'){var active=state.leaveReasons.filter(function(row){return row.active!==false;});reason=active.length?(window.prompt('請假原因（可填：'+active.map(function(row){return row.name;}).join('、')+'）')||''):'';var match=active.find(function(row){return row.name===reason;});reason=match?match.id:'';}setAttendance($('eventModal').dataset.eventId,status,reason);});$('eventModalFoot').addEventListener('click',function(event){var button=event.target.closest('[data-event-action]');if(button)eventAction(button.dataset.eventAction);});
    $('teacherPayOverrideType').addEventListener('change',renderTeacherPayOverridePreview);$('teacherPayOverrideAmount').addEventListener('input',renderTeacherPayOverridePreview);$('teacherPayOverrideForm').addEventListener('submit',submitTeacherPayOverride);
    $('studentRows').addEventListener('click',function(event){var button=event.target.closest('[data-student-id]');if(button)openStudent(button.dataset.studentId);});$('studentTabs').addEventListener('click',function(event){var button=event.target.closest('[data-student-tab]');if(button){studentTab=button.dataset.studentTab;renderStudentModal();}});$('studentModalBody').addEventListener('change',function(event){if(event.target.matches('[data-student-tuition-subject]')){currentStudentSubject=event.target.value;renderStudentModal();}});$('studentModalBody').addEventListener('click',function(event){var irregular=event.target.closest('[data-student-irregular-course]');if(irregular){var choice=studentIrregularChoices[Number(irregular.dataset.studentIrregularCourse)];if(choice&&(choice.studentIds||[]).indexOf(currentStudentId)>=0)setStudentCourseMode(choice,'irregular');return;}var deletion=event.target.closest('[data-period-delete]');if(deletion){deleteTuitionPeriod(deletion.dataset.periodDelete);return;}var refundLink=event.target.closest('[data-refund-link]');if(refundLink){openRefundLessonLink(refundLink.dataset.refundLink,Number(refundLink.dataset.refundIndex));return;}var correction=event.target.closest('[data-transaction-correct]');if(correction){correctTuitionTransaction(correction.dataset.transactionCorrect,Number(correction.dataset.transactionIndex));return;}var receipt=event.target.closest('[data-tuition-receipt-period]');if(receipt){ensureAndOpenTuitionReceipt(receipt);return;}var editPeriod=event.target.closest('[data-period-edit]');if(editPeriod){closeModal('studentModal');openTuition('',editPeriod.dataset.periodEdit);return;}var lesson=event.target.closest('[data-lesson-period]');if(lesson){openLessonAction(lesson.dataset.lessonPeriod,lesson.dataset.lessonSlot);return;}var button=event.target.closest('[data-period-pay]');if(button)openTransaction(button.dataset.periodPay);});$('studentModalFoot').addEventListener('click',function(event){var button=event.target.closest('[data-student-action]');if(!button)return;if(button.dataset.studentAction==='irregular'){openStudentIrregularSettings();return;}if(button.dataset.studentAction==='edit'){closeModal('studentModal');openEntity('student',currentStudentId);}else {var subjects=Array.from(new Set(state.tuitionPeriods.filter(function(row){return row.studentId===currentStudentId;}).map(function(row){return row.subjectId;})));if(subjects.length>1&&!currentStudentSubject){toast('請先選擇科目','選擇要延續的科目後，再新增學費期別。','error');return;}openTuition(currentStudentId,'',currentStudentSubject);}});$('addStudentBtn').addEventListener('click',function(){openEntity('student','');});$('studentSearch').addEventListener('input',function(){studentSearchRequest++;if(!$('studentSearch').value.trim())renderStudents();});$('studentSearch').addEventListener('input',debounce(function(){if(clean($('studentSearch').value)){$('studentPaymentFilter').value='all';renderStudents();}},180));$('studentPaymentFilter').addEventListener('change',function(){if(this.value==='due'){$('studentSearch').value='';recentStudentsData=null;}renderStudents();});
    $('lessonActionFoot').addEventListener('click',function(event){var button=event.target.closest('[data-lesson-action]');if(!button||operationRunning)return;var periodId=$('lessonActionPeriodId').value,slotNo=numberOf($('lessonActionSlotNo').value);if(button.dataset.lessonAction==='void'){if(window.confirm('確定作廢第 '+slotNo+' 堂嗎？學費不會改變。'))voidLessonSlot(periodId,slotNo,button);}else{closeModal('lessonActionModal');openTransaction(periodId,slotNo);}});
    $('tuitionForm').addEventListener('submit',submitTuition);$('tuitionSubject').addEventListener('change',function(){updateTuitionForm();});$('tuitionPlan').addEventListener('change',renderTuitionSnapshot);['tuitionStartDate','tuitionTeacher','tuitionStudent'].forEach(function(id){$(id).addEventListener('change',updateTrialNotice);});$('tuitionPurchasePeriods').addEventListener('input',function(){updateTuitionPurchaseSummary(true);renderTuitionSnapshot();});$('tuitionAmount').addEventListener('input',function(){updateTuitionPurchaseSummary(true);});$('tuitionDiscount').addEventListener('input',renderTuitionReduction);$('tuitionCollectNow').addEventListener('change',updateTuitionCollectionFields);$('transactionForm').addEventListener('submit',submitTransaction);$('transactionType').addEventListener('change',renderRefundLessonOptions);$('transactionRefundCount').addEventListener('change',function(){syncRefundSelection(true);});
    $('teacherCards').addEventListener('click',function(event){var adjustment=event.target.closest('[data-teacher-adjustment]'),payroll=event.target.closest('[data-teacher-payroll]'),edit=event.target.closest('[data-teacher-id]');if(adjustment){openTeacherAdjustment(adjustment.dataset.teacherAdjustment);return;}if(payroll)openTeacherPayroll(payroll.dataset.teacherPayroll);if(edit)openEntity('teacher',edit.dataset.teacherId);});$('teacherListMonth').addEventListener('change',function(){setTeacherListMonth(this.value);});$('teacherListMonthPrev').addEventListener('click',function(){setTeacherListMonth(shiftMonthKey(teacherListMonthKey(),-1));});$('teacherListMonthNext').addEventListener('click',function(){setTeacherListMonth(shiftMonthKey(teacherListMonthKey(),1));});$('teacherListMonthCurrent').addEventListener('click',function(){setTeacherListMonth(todayKey().slice(0,7));});$('teacherPayrollRefreshBtn').addEventListener('click',function(){var month=teacherListMonthKey();refreshTeacherPayrollMonth(month);});$('teacherPayrollMonth').addEventListener('change',function(){renderTeacherPayroll();ensureTeacherPayrollMonth(this.value);});$('teacherPayrollAdjustmentBtn').addEventListener('click',function(){openTeacherAdjustment(currentTeacherId);});
    $('teacherAdjustmentStudent').addEventListener('change',function(){var manual=$('teacherAdjustmentStudentName');manual.hidden=this.value!=='__manual__';if(!manual.hidden)manual.focus();});
    $('teacherAdjustmentForm').addEventListener('submit',submitTeacherAdjustment);$('teacherPayrollBody').addEventListener('click',function(event){var student=event.target.closest('[data-payroll-student]');if(student){closeModal('teacherPayrollModal');openStudent(student.dataset.payrollStudent);}});$('addTeacherBtn').addEventListener('click',function(){openEntity('teacher','');});$('teacherSearch').addEventListener('input',debounce(renderTeachers,280));$('teacherNoticeBtn').addEventListener('click',function(){window.YouziPayrollNotices.open({month:teacherListMonthKey(),api:window.YouziCoursePreviewData.payrollTransfer});});$('teacherTransferBtn').addEventListener('click',function(){window.YouziPayrollTransfer.open({month:teacherListMonthKey(),api:window.YouziCoursePreviewData.payrollTransfer,loadPayroll:async function(){var month=teacherListMonthKey();if(!await refreshTeacherPayrollMonth(month))throw new Error('薪資尚未同步完成，請重試。');var batch=state.teacherPayouts[month];return window.YouziPayrollTransfer.totals(state.teachers.slice().sort(teacherSort),batch.teacherPayoutPayroll,batch.teacherPayoutAdjustments,month);}});});
    $$('.settings-tabs button').forEach(function(button){button.addEventListener('click',function(){$$('.settings-tabs button').forEach(function(node){node.classList.toggle('active',node===button);});$$('.settings-panel').forEach(function(panel){panel.classList.toggle('active',panel.dataset.settingsPanel===button.dataset.settingsTab);});});});$('saveSettingsBtn').addEventListener('click',function(){if(!settingsWritable())return;var daily={},invalid='';$$('[data-daily-hours]').forEach(function(container){var day=container.dataset.dailyHours,closed=qs('[data-day-closed]',container).checked,start=qs('[data-day-start]',container).value,end=qs('[data-day-end]',container).value;if(!closed&&timeToMin(end)<=timeToMin(start))invalid=day;daily[day]={closed:closed,start:start,end:end};});if(invalid){toast('時間設定錯誤','每一天的結束時間都必須晚於開始時間。','error');return;}state.settings.dailyHours=normalizeDailyHours(daily);state.settings.dailyHoursVersion=1;var range=overallScheduleRange(state.settings.dailyHours);state.settings.startHour=Math.floor(range.start/60);state.settings.endHour=Math.ceil(range.end/60);save('本機顯示時段已儲存');renderCalendar();toast('本機顯示時段已儲存','這項偏好只影響此裝置的課表顯示。');});
    $('addRoomBtn').addEventListener('click',function(){openEntity('room','');});$('addSubjectBtn').addEventListener('click',function(){openEntity('subject','');});$('addFeePlanBtn').addEventListener('click',function(){openEntity('fee','');});$('addLeaveReasonBtn').addEventListener('click',function(){openEntity('leave','');});$('roomRows').addEventListener('click',function(event){var policy=event.target.closest('[data-room-policy]');if(policy)openPolicy(policy.dataset.roomPolicy);});$('subjectRows').addEventListener('click',function(event){var price=event.target.closest('[data-subject-price]'),map=event.target.closest('[data-subject-map]'),edit=event.target.closest('[data-subject-edit]');if(price){openEntity('fee','',{subjectId:price.dataset.subjectPrice});return;}if(map){openEntity('subjectMap',map.dataset.subjectMap);return;}if(edit)openEntity('subject',edit.dataset.subjectEdit);});$('feePlanRows').addEventListener('click',function(event){var button=event.target.closest('[data-fee-edit]');if(button)openEntity('fee',button.dataset.feeEdit);});$('leaveReasonRows').addEventListener('click',function(event){var button=event.target.closest('[data-leave-edit]');if(button)openEntity('leave',button.dataset.leaveEdit);});$('feeSubjectFilter').addEventListener('change',renderFeeRows);$('entityForm').addEventListener('submit',submitEntity);$('policyWeekday').addEventListener('change',renderPolicy);$$('[data-policy-bulk]').forEach(function(button){button.addEventListener('click',function(){applyPolicyBulk(button.dataset.policyBulk);});});$('savePolicyBtn').addEventListener('click',savePolicy);$('syncInjiaoyunBtn').addEventListener('click',syncInjiaoyun);var conflictButton=$('conflictBtn');if(conflictButton)conflictButton.addEventListener('click',openCalendarIssues);$('calendarIssuesBody').addEventListener('change',function(event){if(event.target.matches('[data-followup-month]'))openFollowupList(currentFollowupKind,event.target.value);});$('calendarIssuesBody').addEventListener('click',function(event){var preview=event.target.closest('[data-stop-preview]');if(preview){stoppedReminderDialog(preview);return;}var followup=event.target.closest('[data-followup-student]');if(followup){closeModal('calendarIssuesModal');openStudent(followup.dataset.followupStudent,'tuition',followup.dataset.followupSubject);return;}var button=event.target.closest('[data-issue-event]');if(!button)return;var row=findEvent(button.dataset.issueEvent);if(row){closeModal('calendarIssuesModal');eventDetails(row);}});
    window.addEventListener('message',function(event){
      if(event.origin!==window.location.origin)return;
      var data=event.data||{};
      if(data.type==='youzi-course-view'){
        switchView(data.view,true);
        if(data.view==='calendar'&&window.__youziStoppedReview){window.__youziStoppedReview=false;openStoppedReview();}
      }
    });
  }

  function init(){
    $('loadPublishedBtn').addEventListener('click',function(){if(!loadingMigration&&!operationRunning)openModal('loadPublishedModal');});
    $('confirmLoadPublishedBtn').addEventListener('click',loadPublishedWorkspace);
    if($('refreshCloudBtn'))$('refreshCloudBtn').addEventListener('click',loadPublishedWorkspace);
    $('dayIrregularBtn').addEventListener('click',async function(){if(await refreshIrregularList(true)===false)return;openFollowupList('day');});$('weekIrregularBtn').addEventListener('click',async function(){if(await refreshIrregularList(true)===false)return;openFollowupList('week');});$('dayStoppedBtn').addEventListener('click',async function(){if(await refreshIrregularList(true,true)===false)return;openFollowupList('day-stopped');});$('weekStoppedBtn').addEventListener('click',async function(){if(await refreshIrregularList(true,true)===false)return;openFollowupList('week-stopped');});window.addEventListener('focus',refreshIrregularList);window.addEventListener('hashchange',refreshIrregularList);window.setInterval(refreshIrregularList,60000);
    $('calendarReauthBtn').addEventListener('click',async function(){var bridge=window.YouziOperationsManagerAuth;if(bridge){bridge.clearRedirectMarker(window);await bridge.redirectToLoginOnce(window,window.firebase.auth());}});
    try{localStorage.removeItem('youzi.courseScheduler.sandbox.v1');localStorage.removeItem('youzi.courseScheduler.sandboxUndo.v1');localStorage.removeItem('youzi.courseScheduler.lastMode.v1');}catch(_){}
    embeddedMode=window.__YOUZI_COURSE_INLINE_MODE__===true||urlOption('embed')==='1';document.body.classList.toggle('embedded-in-operations',embeddedMode);requestPersistentStorage();
    watchRoomOrder();
    state=loadInitialState();
    selectCalendarToday();
    watchCalendarDay();
    payrollEntryOnly=['teachers','students','settings'].indexOf(requestedView())>=0;if(payrollEntryOnly){state.dataMeta=state.dataMeta||{};state.dataMeta.partial=true;state.dataMeta.rangeStart='';state.dataMeta.rangeEnd='';}if(!formalState&&state.readOnly&&state.dataMode!=='empty')formalState=clone(state);bindEvents();bindMobileCalendar();refreshFormOptions();updateModeUI();switchView(requestedView());
    // Cloud loading includes bookings; do not race it with a partial rental snapshot.
    if(window.__YOUZI_COURSE_SCHEDULER_TEST__!==true&&!payrollEntryOnly)loadPublishedWorkspace({calendarOnly:true});
    if(window.__YOUZI_COURSE_SCHEDULER_TEST__===true)window.YouziCourseSchedulerTest={snapshot:function(){return clone(state);},eventsForDate:function(date){return clone(eventsForDate(date));},effectiveEventsForDate:function(date){return clone(effectiveEventsForDate(date));},storeFormalCache:function(source){return storeFormalCache(source);},readFormalDatabase:readFormalDatabase,storeFormalDatabase:storeFormalDatabase,readWorkspaceDatabase:readWorkspaceDatabase,storeWorkspaceDatabase:storeWorkspaceDatabase,restoreFormalDatabase:restoreFormalDatabase};
  }
  if(window.__YOUZI_COURSE_INLINE_MODE__)init();else if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
