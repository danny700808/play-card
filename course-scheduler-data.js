(function(global){
  'use strict';

  var FUNCTION_REGION=((global.APP_CONFIG&&global.APP_CONFIG.FUNCTION_REGION)||'asia-east1');
  var LOAD_FUNCTION_NAME='loadInjiaoyunEducationMirror';
  var AUTO_LOAD_FUNCTION_NAME='loadInjiaoyunEducationMirrorAuto';
  var SYNC_FUNCTION_NAME='syncInjiaoyunEducationMirrorNow';
  var GUZHENG_RESOURCE_ID='equipment:guzheng';

  function clean(value){return String(value==null?'':value).trim();}
  function numberOf(value){var parsed=Number(value);return Number.isFinite(parsed)?parsed:0;}
  function array(value){return Array.isArray(value)?value:[];}
  function unique(values){return Array.from(new Set(array(values).map(clean).filter(Boolean)));}
  function studentNamesFor(row){row=row||{};var names=Array.isArray(row.studentNames)?row.studentNames:(row.studentNames==null?[]:[row.studentNames]);return unique(names.concat([row.studentName]));}
  function sharedResourceIdsFor(row){
    row=row||{};
    var ids=unique(array(row.resourceIds).concat(array(row.sharedResourceIds)));
    var subject=row.subject&&typeof row.subject==='object'?row.subject:{};
    var marker=[
      row.useType,row.rentalUseType,row.purposeType,row.useName,row.purpose,row.title,
      row.subjectId,row.subjectName,subject.id,subject.name
    ].map(clean).join(' ').toLowerCase();
    if(/guzheng|古箏/.test(marker))ids.push(GUZHENG_RESOURCE_ID);
    return unique(ids);
  }
  function safeId(prefix,value,index){return clean(value)||(prefix+'_'+String(index+1));}
  function dateKey(value){
    var text=clean(value),match=text.match(/^(\d{4}-\d{2}-\d{2})/);
    if(match)return match[1];
    var date=new Date(value);if(!Number.isFinite(date.getTime()))return '';
    return date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0');
  }
  function shiftDate(key,days){
    var date=new Date(key+'T12:00:00');date.setDate(date.getDate()+Number(days||0));
    return date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0');
  }
  function todayKey(){return dateKey(new Date());}
  function weekdayKey(value){var key=dateKey(value),date=new Date(key+'T12:00:00'),names=['sun','mon','tue','wed','thu','fri','sat'];return key&&Number.isFinite(date.getTime())?names[date.getDay()]:'';}
  function recurringAnchorDate(sourceDate,statusDates){
    var dates=array(statusDates).map(dateKey).filter(Boolean).sort(),source=dateKey(sourceDate);if(!dates.length)return source;
    var counts={};dates.forEach(function(date){var day=weekdayKey(date);if(day)counts[day]=(counts[day]||0)+1;});
    var dominant=Object.keys(counts).sort(function(left,right){return counts[right]-counts[left];})[0]||'';
    if(source&&weekdayKey(source)===dominant)return source;
    return dates.find(function(date){return weekdayKey(date)===dominant;})||source||dates[0];
  }
  function timeToMin(value){var parts=clean(value||'00:00').split(':');return numberOf(parts[0])*60+numberOf(parts[1]);}
  function clone(value){return JSON.parse(JSON.stringify(value==null?{}:value));}

  function makeSubjectRows(payload){
    var rows=[],byId=new Map(),byName=new Map();
    function add(value,index){
      var source=typeof value==='string'?{name:value}:value||{},name=clean(source.name||source.subject),id=safeId('subject',source.id,index);
      if(!name)return null;
      if(byId.has(id))return byId.get(id);
      if(byName.has(name))return byName.get(name);
      var row={id:id,name:name,sort:numberOf(source.sort)||rows.length+1,active:source.active!==false,approvalStatus:clean(source.approvalStatus||source.status),pricingStatus:clean(source.pricingStatus),catalogManaged:source.catalogManaged===true,suggestedByTeacherIds:unique(source.suggestedByTeacherIds),suggestedByProfileIds:unique(source.suggestedByProfileIds)};
      rows.push(row);byId.set(id,row);byName.set(name,row);return row;
    }
    array(payload.subjects).forEach(add);
    array(payload.feePlans||payload.charges).forEach(function(row,index){add({id:row.subjectId,name:row.subjectName||row.subject},1000+index);});
    array(payload.fixedCourses).concat(array(payload.temporaryCourses)).forEach(function(row,index){add({id:row.subjectId,name:row.subjectName},2000+index);});
    return {rows:rows,byId:byId,byName:byName,ensure:add};
  }

  function normalizeFeePlans(payload,subjects){
    var source=array(payload.feePlans).length?payload.feePlans:array(payload.charges);
    return source.map(function(row,index){
      var subject=subjects.byId.get(clean(row.subjectId))||subjects.byName.get(clean(row.subjectName||row.subject))||subjects.ensure({id:row.subjectId,name:row.subjectName||row.subject},3000+index);
      var lessons=numberOf(row.lessonCount||row.lessons||row.courseNumber)||4;
      var amount=numberOf(row.amount||row.tuition||row.money),splitValue=numberOf(row.splitValue!=null?row.splitValue:row.allot);
      return {
        id:safeId('fee',row.id,index),subjectId:subject?subject.id:clean(row.subjectId),sort:numberOf(row.sort)||index+1,
        name:clean(row.name)||'未命名方案',amount:amount,lessonCount:lessons,
        splitType:clean(row.splitType)||(splitValue>0&&splitValue<=1?'ratio':'fixed'),splitValue:splitValue,
        leaveNoDeduct:row.leaveNoDeduct!=null?row.leaveNoDeduct===true:row.leaveDelay!==false,
        expiryDays:numberOf(row.expiryDays),active:row.active!==false&&row.off!==true,listed:row.listed!==false,
        zeroTeacherPayConfirmed:row.zeroTeacherPayConfirmed===true,portalManaged:row.portalManaged===true
      };
    });
  }

  function normalizeTeachers(payload,subjects){
    return array(payload.teachers).map(function(row,index){
      var ids=unique(row.subjectIds);
      array(row.subjects).forEach(function(value,subjectIndex){
        var item=typeof value==='string'?subjects.byName.get(clean(value)):subjects.byId.get(clean(value&&value.id));
        if(!item)item=subjects.ensure(typeof value==='string'?{name:value}:value,4000+index*100+subjectIndex);
        if(item)ids.push(item.id);
      });
      return {id:safeId('teacher',row.id,index),name:clean(row.name)||'未命名老師',phone:clean(row.phone),subjectIds:unique(ids),reward:numberOf(row.reward),deduction:numberOf(row.deduction),note:clean(row.note),active:row.active!==false};
    });
  }

  function normalizeTeacherPayroll(payload){
    return array(payload.teacherPayroll).map(function(row,index){
      return {
        id:safeId('payroll',row.id,index),teacherId:clean(row.teacherId),teacherName:clean(row.teacherName),
        studentId:clean(row.studentId),studentName:clean(row.studentName),subject:clean(row.subjectName||row.subject||row.chargeName),
        periodId:clean(row.periodId||row.tuitionPeriodId||row.studentPayment),
        payoutLabel:clean(row.payoutLabel),expectedPayDate:clean(row.expectedPayDate),payoutBatchMonth:clean(row.payoutBatchMonth),attendanceSignedAt:clean(row.attendanceSignedAt),
        payrollPeriodError:clean(row.payrollPeriodError),planName:clean(row.planName||row.feePlanName||row.chargeName),planSnapshot:clone(row.planSnapshot||{}),
        schoolSponsored:row.schoolSponsored===true,schoolSponsoredPay:row.schoolSponsored===true?numberOf(row.schoolSponsoredPay):0,
        payrollCalculation:clone(row.payrollCalculation||{}),specialLesson:row.specialLesson===true,soloLesson:row.soloLesson?clone(row.soloLesson):null,
        date:dateKey(row.date||row.occurredAt),occurredAt:clean(row.occurredAt),startTime:clean(row.startTime),endTime:clean(row.endTime),durationMinutes:Number(row.durationMinutes)||0,lessonUnits:Number(row.lessonUnits)||1,
        lessonPrice:numberOf(row.lessonPrice),splitType:clean(row.splitType),splitValue:numberOf(row.splitValue),
        allotRate:numberOf(row.allotRate),hourlyFee:numberOf(row.hourlyFee),
        baseTeacherAmount:numberOf(row.baseTeacherAmount),teacherPayAdjustment:numberOf(row.teacherPayAdjustment),teacherPayAdjustmentReason:clean(row.teacherPayAdjustmentReason),
        teacherAmount:numberOf(row.teacherAmount),schoolShare:numberOf(row.schoolShare)
      };
    }).filter(function(row){return row.teacherId&&row.date;});
  }

  function normalizeTeacherAdjustments(payload){
    return array(payload.teacherAdjustments).map(function(row,index){
      return {id:safeId('teacher-adjustment',row.id,index),rewardLineStatus:clean(row.rewardLineStatus),teacherId:clean(row.teacherId),date:dateKey(row.date),type:clean(row.type),amount:numberOf(row.amount),note:clean(row.note)};
    }).filter(function(row){return row.teacherId&&row.date;});
  }

  function normalizeRooms(payload){
    var rows=[],seen=new Set();
    function add(room,index){
      room=room||{};var id=safeId('room',room.id,index);if(seen.has(id))return;seen.add(id);
      var normalized={id:id,name:clean(room.name)||('教室 '+(index+1)),publicName:clean(room.publicName),note:clean(room.note),rentalFee:numberOf(room.rentalFee),sort:numberOf(room.sort)||rows.length+1,active:room.active!==false,policies:room.policies&&typeof room.policies==='object'?room.policies:{},capacity:numberOf(room.capacity),allowedSubjectIds:unique(room.allowedSubjectIds||room.subjectIds),rentalEquipment:unique(room.rentalEquipment||room.equipment),pianoType:clean(room.pianoType),roomRulesVersion:numberOf(room.roomRulesVersion),roomKind:clean(room.roomKind||room.kind)};
      if(room.roomRulesVersion===1||Array.isArray(room.rentalUseTypes)||Array.isArray(room.useTypes))normalized.rentalUseTypes=unique(room.rentalUseTypes||room.useTypes);
      if(room.roomRulesVersion===1||typeof room.rentable==='boolean')normalized.rentable=room.rentable!==false;
      if(room.roomRulesVersion===1||typeof room.teacherSchedulable==='boolean')normalized.teacherSchedulable=room.teacherSchedulable!==false;
      rows.push(normalized);
    }
    array(payload.rooms).forEach(add);
    array(payload.fixedCourses).concat(array(payload.temporaryCourses),array(payload.roomRentals)).forEach(function(row,index){if(clean(row.roomId)&&!seen.has(clean(row.roomId)))add({id:row.roomId,name:row.roomName},1000+index);});
    if(!rows.length)add({id:'room_fallback',name:'未設定教室'},0);
    return rows;
  }

  function normalizeStudents(payload){
    return array(payload.students).map(function(row,index){
      return {id:safeId('student',row.id,index),name:clean(row.name)||'未命名學生',memberIds:array(row.memberIds).map(clean),memberNames:array(row.memberNames).map(clean),phone:clean(row.phone),line:row.line===true?true:row.line===false?false:null,note:clean(row.note),active:row.active!==false};
    });
  }

  function planSnapshot(row,feeById){
    if(row.planSnapshot&&typeof row.planSnapshot==='object'&&Object.keys(row.planSnapshot).length)return clone(row.planSnapshot);
    var plan=feeById.get(clean(row.planId));
    return plan?clone(plan):{name:clean(row.planName||row.chargeName),amount:numberOf(row.expectedAmount||row.amount),lessonCount:numberOf(row.lessonCount)||4,splitType:clean(row.splitType),splitValue:numberOf(row.splitValue),leaveNoDeduct:row.leaveNoDeduct!==false};
  }

  function normalizeTransactions(rows,periodId){
    return array(rows).map(function(row,index){return {id:safeId('transaction',row.id,index),type:clean(row.type)==='refund'?'refund':'payment',date:dateKey(row.date||row.created),amount:Math.abs(numberOf(row.amount||row.money)),method:clean(row.method||row.payType||row.paymentMethod)||'未註明',note:clean(row.note||row.remark),periodId:periodId,lessonSlotNos:array(row.lessonSlotNos).map(Number),receiptId:clean(row.receiptId),receiptNo:clean(row.receiptNo),receiptImageUrl:clean(row.receiptImageUrl)};});
  }

  function normalizePeriods(payload,feePlans){
    var feeById=new Map(feePlans.map(function(row){return [row.id,row];}));
    var source=array(payload.tuitionPeriods);
    if(!source.length){
      source=array(payload.students).filter(function(row){return clean(row.id)&&(numberOf(row.tuition)||numberOf(row.remaining));}).map(function(row,index){return {id:'legacy_period_'+index,studentId:row.id,subjectId:row.subjectId,subjectName:row.subject,teacherId:row.teacherId,periodNo:1,lessonCount:numberOf(row.lessonCount)||numberOf(row.remaining),usedCount:0,expectedAmount:numberOf(row.tuition),transactions:numberOf(row.paid)?[{id:'legacy_pay_'+index,type:'payment',amount:row.paid,date:row.updated,method:'既有資料'}]:[]};});
    }
    return source.map(function(row,index){
      var id=safeId('period',row.id,index),snapshot=planSnapshot(row,feeById),lessons=numberOf(row.lessonCount)||numberOf(snapshot.lessonCount)||4;
      return {id:id,sourcePaymentId:clean(row.sourcePaymentId||row.paymentId||row.id),studentId:clean(row.studentId),subjectId:clean(row.subjectId),teacherId:clean(row.teacherId),planId:clean(row.planId),periodNo:numberOf(row.periodNo)||index+1,lessonUnitMinutes:Number(row.lessonUnitMinutes)||undefined,startDate:dateKey(row.startDate||row.created),expiryDate:dateKey(row.expiryDate),lessonCount:lessons,usedCount:numberOf(row.usedCount),voidedLessonCount:numberOf(row.voidedLessonCount),lessonAdjustments:clone(array(row.lessonAdjustments)),expectedAmount:numberOf(row.expectedAmount!=null&&row.expectedAmount!==''?row.expectedAmount:row.amount!=null?row.amount:snapshot.amount),discount:numberOf(row.discount),discountType:clean(row.discountType),
        soloBaseExpectedAmount:row.soloBaseExpectedAmount==null?null:numberOf(row.soloBaseExpectedAmount),
        soloBaseDiscount:numberOf(row.soloBaseDiscount),soloBaseDiscountType:clean(row.soloBaseDiscountType),
        soloLessons:clone(array(row.soloLessons)),soloCredit:numberOf(row.soloCredit),soloCreditApplied:numberOf(row.soloCreditApplied),soloCreditForwarded:row.soloCreditForwarded===true,
        status:clean(row.status)||'active',note:clean(row.note),transactions:normalizeTransactions(row.transactions,id),passPayment:row.passPayment?{status:clean(row.passPayment.status),amount:numberOf(row.passPayment.amount),paidDate:dateKey(row.passPayment.paidDate)}:null,planSnapshot:snapshot};
    });
  }

  function periodResolver(periods){
    var bySource=new Map();
    function isNewer(row,prior){
      if(!prior)return true;
      var periodDiff=numberOf(row.periodNo)-numberOf(prior.periodNo);
      if(periodDiff!==0)return periodDiff>0;
      var dateDiff=dateKey(row.startDate).localeCompare(dateKey(prior.startDate));
      if(dateDiff!==0)return dateDiff>0;
      return clean(row.id).localeCompare(clean(prior.id))>0;
    }
    periods.forEach(function(row){
      if(row.sourcePaymentId)bySource.set(row.sourcePaymentId,row);
    });
    return function(course){
      var ids=unique(array(course.studentPaymentIds).concat([course.studentPaymentId])),matched=[];
      ids.forEach(function(id){if(bySource.has(id))matched.push(bySource.get(id));});
      matched.sort(function(a,b){return isNewer(a,b)?-1:isNewer(b,a)?1:0;});
      if(matched.length)return matched[0].id;
      // 沒有舊系統明確付款 ID 時不可猜「最近一期」，否則四堂課會被錯算成五堂以上。
      return '';
    };
  }

  function portalVisualType(course){
    var action=clean(course&&course.portalAction),type=clean(course&&course.type);
    if(['rental','room_rental'].indexOf(type)>=0||['rental','room_booking'].indexOf(action)>=0)return 'rental';
    if(type==='trial')return type;
    if(action==='permanent_move'||action==='permanent_room_exception')return 'fixed';
    if(['single_move','extra_lesson','teacher_gift'].indexOf(action)>=0)return 'single';
    if(type==='teacher_gift'||type==='temporary')return 'single';
    return ['fixed','single','rental','trial'].indexOf(type)>=0?type:'fixed';
  }

  function courseEvent(course,date,status,resolvePeriod){
    var action=clean(course.portalAction),special=course.specialLesson===true||action==='teacher_gift'||clean(course.type)==='teacher_gift',type=portalVisualType(course);
    return {id:safeId('course',course.id,0)+'@'+date,sourceId:clean(course.sourceId||course.id),portalChangeId:clean(course.portalChangeId),sourceCourseId:clean(course.fixedCourseId||course.id),seriesId:clean(course.seriesId||course.fixedCourseId||course.id),date:date,roomId:clean(course.roomId),start:clean(course.start||course.startTime),duration:Math.max(30,numberOf(course.duration||course.durationMinutes)||60),type:type,portalAction:action,soloMembers:clone(array(course.soloMembers)),soloLesson:status==='attended'&&course.date===date&&course.soloLesson?clone(course.soloLesson):null,specialLesson:special,specialLessonPrice:numberOf(course.specialLessonPrice),specialTeacherPay:numberOf(course.specialTeacherPay),schoolSponsored:course.schoolSponsored===true&&course.date===date,schoolSponsoredPay:course.schoolSponsored===true&&course.date===date?numberOf(course.schoolSponsoredPay):0,teacherPayAdjustment:numberOf(course.teacherPayAdjustment),teacherPayAdjustmentReason:clean(course.teacherPayAdjustmentReason),frequency:numberOf(course.frequencyWeeks)>=2?'biweekly':type==='fixed'?'weekly':'once',studentIds:unique(course.studentIds),studentNames:studentNamesFor(course),teacherId:clean(course.teacherId),subjectId:clean(course.subjectId),subjectName:clean(course.subjectName),resourceIds:sharedResourceIdsFor(course),tuitionPeriodId:clean(course.tuitionPeriodId)||resolvePeriod(course),renterStudentId:clean(course.renterStudentId),clientName:clean(course.clientName),clientPhone:clean(course.clientPhone),rentalFee:numberOf(course.rentalFee),rentalPaymentStatus:clean(course.rentalPaymentStatus),trialName:clean(course.trialName),trialPhone:clean(course.trialPhone),trialFee:numberOf(course.trialFee),status:clean(status)||'scheduled',note:clean(course.note),readOnly:true,source:clean(course.source)||'injiaoyun-migration'};
  }

  // 請假要保留成半透明藍色固定課；只有真正取消／停課才不顯示。
  function cancelledCourseStatus(status){
    var value=clean(status&&typeof status==='object'?status.status:status).toLowerCase();
    return ['cancel','cancelled','canceled','suspended','stopped','inactive','取消','停課'].indexOf(value)>=0;
  }

  function scheduleStatusValue(status){
    return clean(status&&typeof status==='object'?status.status:status)||'scheduled';
  }

  function fixedCourseEvents(course,rangeStart,rangeEnd,resolvePeriod){
    var events=[],statuses=course.statusByDate||{},allStatusDates=Object.keys(statuses).map(dateKey).filter(Boolean).sort(),start=recurringAnchorDate(course.date,allStatusDates),step=numberOf(course.frequencyWeeks)>=2?14:7;
    if(!start||!clean(course.start||course.startTime)||!clean(course.roomId))return events;
    var recurrenceEnd=dateKey(course.recurrenceEndDate),stop=recurrenceEnd||(
      course.active===false?(dateKey(course.stopDate)||allStatusDates[allStatusDates.length-1]||start):rangeEnd
    ),cursor=start,guard=0;
    if(stop<start)return events;
    while(cursor<rangeStart&&guard<1500){cursor=shiftDate(cursor,step);guard++;}
    while(cursor<=rangeEnd&&cursor<=stop&&guard<1700){
      var status=scheduleStatusValue(statuses[cursor]);
      if(!cancelledCourseStatus(status))events.push(courseEvent(course,cursor,status,resolvePeriod));
      cursor=shiftDate(cursor,step);guard++;
    }
    return events;
  }

  function normalizeRentalEvent(row,index,rangeStart,rangeEnd){
    row=row||{};
    var date=dateKey(row.date),start=clean(row.start||row.startTime).slice(0,5),end=clean(row.end||row.endTime).slice(0,5);
    var duration=numberOf(row.duration||row.durationMinutes);
    if(!duration&&start&&end){duration=timeToMin(end)-timeToMin(start);if(duration<0)duration+=24*60;}
    if(
      row.active===false||row.timeResolved===false||cancelledCourseStatus(row.status)||
      !date||!start||duration<=0||!clean(row.roomId)||
      (rangeStart&&date<rangeStart)||(rangeEnd&&date>rangeEnd)
    )return null;
    return {
      id:safeId('rental',row.id,index)+'@'+date,
      portalBookingId:clean(row.id),
      seriesId:'',
      date:date,
      roomId:clean(row.roomId),
      start:start,
      duration:Math.max(30,duration),
      type:'rental',
      frequency:'once',
      studentIds:[],
      teacherId:'',
      subjectId:'',
      subjectName:'',
      useType:clean(row.useType||row.rentalUseType||row.purposeType),
      useName:clean(row.useName),
      resourceIds:sharedResourceIdsFor(row),
      tuitionPeriodId:'',
      clientName:clean(row.clientName||row.renterName||row.ownerName)||'租用人未提供',
      clientPhone:clean(row.clientPhone||row.renterPhone||row.phone),
      rentalRole:clean(row.role||row.rentalRole),
      rentalStudentId:clean(row.rentalStudentId),
      rentalFee:numberOf(row.amount||row.rentalFee),
      rentalPaymentStatus:clean(row.paymentStatus||row.rentalPaymentStatus),
      priceType:clean(row.priceType),
      status:clean(row.status)||'scheduled',
      note:clean(row.note||row.purpose),
      active:row.active!==false,
      canAdminCancel:row.active!==false&&!cancelledCourseStatus(row.status),
      createdAtText:clean(row.createdAtText),
      cancelledAtText:clean(row.cancelledAtText),
      cancellationReason:clean(row.cancellationReason),
      readOnly:true,
      source:clean(row.source)||'injiaoyun-migration'
    };
  }

  function normalizeEvents(payload,periods,rangeStart,rangeEnd){
    var resolvePeriod=periodResolver(periods),events=[];
    array(payload.fixedCourses).forEach(function(row){events=events.concat(fixedCourseEvents(row,rangeStart,rangeEnd,resolvePeriod));});
    array(payload.temporaryCourses).filter(function(row){return row.active!==false;}).forEach(function(row){var date=dateKey(row.date);if(date&&clean(row.start||row.startTime)&&clean(row.roomId)&&date>=rangeStart&&date<=rangeEnd)events.push(courseEvent(row,date,scheduleStatusValue(row.statusByDate&&row.statusByDate[date]||row.status),resolvePeriod));});
    array(payload.roomRentals).forEach(function(row,index){var event=normalizeRentalEvent(row,index,rangeStart,rangeEnd);if(event)events.push(event);});
    var auditedEvents=array(payload.events).map(function(row,index){
      var normalized=Object.assign({id:safeId('event',row.id,index),seriesId:'',date:'',roomId:'',start:'',duration:60,type:'fixed',frequency:'once',studentIds:[],studentNames:[],teacherId:'',subjectId:'',tuitionPeriodId:'',clientName:'',rentalFee:0,note:'',status:'scheduled',readOnly:true},row,{date:dateKey(row.date),start:clean(row.start||row.startTime),duration:Math.max(1,numberOf(row.duration||row.durationMinutes)||60),studentIds:unique(row.studentIds),studentNames:studentNamesFor(row),tuitionPeriodId:clean(row.tuitionPeriodId)});
      normalized.portalAction=clean(row.portalAction);
      normalized.specialLesson=row.specialLesson===true||normalized.portalAction==='teacher_gift'||clean(row.type)==='teacher_gift';
      normalized.schoolSponsored=row.schoolSponsored===true;
      normalized.schoolSponsoredPay=normalized.schoolSponsored?numberOf(row.schoolSponsoredPay):0;
      normalized.type=portalVisualType(row);
      normalized.resourceIds=sharedResourceIdsFor(normalized);
      return lessonFieldsFor(normalized,normalized);
    });
    var coveredDates=unique(array(payload.dataQuality&&payload.dataQuality.auditCoveredDates).map(dateKey).filter(Boolean));
    if(!coveredDates.length&&auditedEvents.length)coveredDates=unique(auditedEvents.map(function(row){return row.date;}));
    if(coveredDates.length){
      var coveredSet=new Set(coveredDates);
      events=events.filter(function(row){return !coveredSet.has(row.date)||['course-portal','manager-cloud'].includes(clean(row.source));}).concat(auditedEvents);
    }
    events=events.filter(function(row){return row.date&&row.roomId&&row.start&&row.date>=rangeStart&&row.date<=rangeEnd&&!cancelledCourseStatus(row.status);});
    // 有效固定課即使被請假、單堂或租用覆蓋仍保留；只在畫面上重疊，不可從資料刪除。
    return events.sort(function(left,right){return (left.date+left.start+left.roomId).localeCompare(right.date+right.start+right.roomId);});
  }

  function normalizeAttendance(payload,events,periods){
    var eventBySourceDate=new Map();events.forEach(function(event){eventBySourceDate.set(clean(event.sourceCourseId)+'|'+event.date,event);});
    var rows=array(payload.attendance).map(function(row,index){
      var event=eventBySourceDate.get(clean(row.sourceCourseId)+'|'+dateKey(row.date)),periodId=clean(row.periodId||row.tuitionPeriodId),status=clean(row.status)||'attended';
      return {id:safeId('attendance',row.id,index),eventId:clean(row.eventId)||(event&&event.id)||'',studentId:clean(row.studentId)||(event&&event.studentIds[0])||'',periodId:periodId,schoolSponsored:row.schoolSponsored===true,schoolSponsoredPay:row.schoolSponsored===true?numberOf(row.schoolSponsoredPay):0,soloLesson:row.soloLesson?clone(row.soloLesson):null,status:status,date:dateKey(row.date)||(event&&event.date)||'',late:row.late===true,attendanceRecordedAt:row.late===true?clean(row.attendanceRecordedAt||row.attendanceRecordedAtText).replace(/\//g,'-'):'',lessonNo:numberOf(row.lessonNo),lessonUnits:Number(row.lessonUnits)||1,periodAllocations:row.periodAllocations||[],startTime:clean(row.startTime),durationMinutes:Number(row.durationMinutes)||60,teacherId:clean(row.teacherId)||(event&&event.teacherId)||'',deducted:row.deducted===true&&Boolean(periodId),reasonId:clean(row.reasonId),reconciliationStatus:clean(row.reconciliationStatus)||(periodId?'linked-explicit-payment':'unmatched-no-explicit-payment')};
    });
    // 課表事件不是簽到證據；沒有原始簽到資料時保持空白，不自行產生扣堂紀錄。
    return rows;
  }

  function normalizeLeaveReasons(payload){
    var source=array(payload.leaveReasons);if(!source.length)source=['生病','出遊','其他'];
    return source.map(function(row,index){return typeof row==='string'?{id:'leave_'+index,name:row,sort:index+1,active:true}:{id:safeId('leave',row.id,index),name:clean(row.name)||'其他',sort:numberOf(row.sort)||index+1,active:row.active!==false};});
  }

  function stoppedCourseReceivables(stops,periods,balanceOf){
    var byId=new Map(array(periods).map(function(period){return [period.id,period];})),seen=new Set(),result=[];
    array(stops).filter(function(stop){return stop.receivableTrackingVersion==='teacher-stop-v1'&&stop.requestedBy==='teacher';}).forEach(function(stop){array(stop.receivablePeriodsAtStop).forEach(function(saved){var key=stop.studentId+'|'+saved.id;if(seen.has(key))return;var period=byId.get(saved.id),amount=period?balanceOf(period):numberOf(saved.outstandingAmount);if(amount<=0)return;if(period&&(period.studentId!==stop.studentId||period.subjectId!==stop.subjectId))return;seen.add(key);result.push(Object.assign({},period||saved,{studentId:stop.studentId,subjectId:stop.subjectId,teacherId:saved.teacherId||stop.teacherId,stopId:stop.id,stopDate:stop.effectiveDate,unpaidBalance:amount,missingPeriod:!period}));});});return result;
  }
  function activeIrregularCourses(rows,day,teacherId){
    var seen=new Set();return array(rows).filter(function(row){var key=clean(row.teacherId)+'|'+clean(row.subjectId)+'|'+array(row.studentIds).slice().sort().join('|');if(row.enabled===false||(row.effectiveDate&&row.effectiveDate>day)||row.resumedFrom||(teacherId&&row.teacherId!==teacherId)||seen.has(key))return false;seen.add(key);return true;});
  }
  function studentCourseFollowups(modes,stops,day,teacherId){
    var byKey=new Map();
    activeIrregularCourses(modes,day,teacherId).forEach(function(row){array(row.studentIds).forEach(function(id,index){var source=row.source||{};byKey.set(id+'|'+row.subjectId+'|'+row.teacherId,{studentId:id,studentName:array(source.studentNames)[index]||'',subjectId:row.subjectId,teacherId:row.teacherId,kind:'irregular',effectiveDate:row.effectiveDate||source.effectiveDate||'',resumedFrom:row.resumedFrom,subjectName:source.subjectName||''});});});
    array(stops).filter(function(row){return row.status==='active'&&(!row.effectiveDate||row.effectiveDate<=day)&&(!teacherId||row.teacherId===teacherId);}).forEach(function(row){var key=row.studentId+'|'+row.subjectId+'|'+row.teacherId;byKey.set(key,Object.assign({},row,{kind:'stopped',unpaidBalance:numberOf(row.currentUnpaidAmount),balanceVerified:row.balanceVerified===true}));});
    return Array.from(byKey.values()).sort(function(a,b){var rank=function(r){return r.kind==='irregular'?2:r.unpaidBalance>0?0:1;};return rank(a)-rank(b)||clean(a.studentName).localeCompare(clean(b.studentName),'zh-Hant');});
  }
  function isIrregularPlaceholder(event,modes){
    if(['attended','absent','cancelled'].indexOf(event.status)>=0||['single_move','extra_lesson','teacher_gift'].indexOf(event.portalAction)>=0||event.type!=='fixed')return false;
    return array(modes).some(function(mode){return mode.enabled!==false&&event.teacherId===mode.teacherId&&event.subjectId===mode.subjectId&&(!mode.pausedSourceCourseId||[event.sourceCourseId,event.seriesId,event.sourceId,event.ruleId].indexOf(mode.pausedSourceCourseId)>=0)&&array(event.studentIds).slice().sort().join('|')===array(mode.studentIds).slice().sort().join('|')&&array(mode.intervals).concat([mode]).some(function(interval){return event.date>=interval.effectiveDate&&(!interval.resumedFrom||event.date<interval.resumedFrom);});});
  }
  async function loadCalendarFollowupState(countsOnly){await ensureTeacherPayrollManagerAuth();return call(AUTO_LOAD_FUNCTION_NAME,{scope:'calendar-irregular',countsOnly:countsOnly===true,review:countsOnly!==true});}
  async function loadIrregularCourses(){await ensureTeacherPayrollManagerAuth();var payload=await call(AUTO_LOAD_FUNCTION_NAME,{scope:'calendar-irregular',countsOnly:true});return array(payload.irregularCourses);}

  function applyCalendarSuspensions(events,payload,students){
    var stops=array(payload.studentSuspensions).concat(array(payload.stoppedCourseReceivables)).filter(function(stop){return stop.status==='active';});
    var studentById=new Map(students.map(function(row){return [row.id,row];}));
    return events.map(function(event){
      if(!array(event.studentIds).length)return event;
      var retained=event.studentIds.filter(function(id){var paused=array(payload.irregularCourses).some(function(mode){if(array(mode.studentIds).indexOf(id)<0)return false;var individual=Object.assign({},mode,{studentIds:[id]});if(mode.blockedSourceCourseId&&[event.sourceCourseId,event.seriesId,event.sourceId].indexOf(mode.blockedSourceCourseId)>=0)individual.resumedFrom='';return isIrregularPlaceholder(Object.assign({},event,{studentIds:[id]}),[individual]);});return !paused&&!stops.some(function(stop){var effective=dateKey(stop.effectiveDate||stop.stopDate||stop.requestedAtText);return stop.studentId===id&&stop.teacherId===event.teacherId&&(!stop.subjectId||stop.subjectId===event.subjectId)&&(!effective||event.date>=effective);});});
      if(retained.length===event.studentIds.length)return event;
      if(!retained.length)return null;
      return Object.assign({},event,{studentId:retained.length===1?retained[0]:'',studentIds:retained,studentNames:retained.map(function(id){return clean((studentById.get(id)||{}).name)||id;})});
    }).filter(Boolean);
  }

  // Match the manager's lesson settings guard when a schedule identifier was reused.
  function lessonFieldsFor(event,fields){
    if(!fields.schoolSponsorStudentId)return fields;
    var ids=unique(array(event.studentIds).concat([event.studentId]));
    if(ids.length===1&&ids[0]===fields.schoolSponsorStudentId&&event.subjectId===fields.schoolSponsorSubjectId&&
        !event.specialLesson&&['fixed','single'].includes(event.type)&&event.portalAction!=='teacher_gift')return fields;
    var rest=Object.assign({},fields);
    ['schoolSponsored','schoolSponsoredPay','schoolSponsorStudentId','schoolSponsorSubjectId'].forEach(function(key){delete rest[key];});
    return rest;
  }

  function buildState(payload,anchorDate){
    payload=payload&&typeof payload==='object'?payload:{};
    var partial=payload.scope==='calendar-bootstrap',anchor=dateKey(anchorDate)||todayKey(),range=payload.calendarRange||{};
    if(partial&&(!dateKey(range.startDate)||!dateKey(range.endDate)||range.startDate>anchor||range.endDate<anchor))throw new Error('課表日期範圍不完整，請重新讀取。');
    var rangeStart=partial?range.startDate:shiftDate(anchor,-240),rangeEnd=partial?range.endDate:shiftDate(anchor,420),subjects=makeSubjectRows(payload),feePlans=normalizeFeePlans(payload,subjects),students=normalizeStudents(payload),teachers=normalizeTeachers(payload,subjects),rooms=normalizeRooms(payload),periods=normalizePeriods(payload,feePlans),events=normalizeEvents(payload,periods,rangeStart,rangeEnd),attendance=normalizeAttendance(payload,events,periods);
    events=applyCalendarSuspensions(events,payload,students).filter(function(event){return !isIrregularPlaceholder(event,payload.irregularCourses);});
    var usedByPeriod=attendance.reduce(function(counts,row){if(row.periodId&&row.deducted===true){var allocations=row.periodAllocations&&row.periodAllocations.length?row.periodAllocations:[{periodId:row.periodId,lessonUnits:Number(row.lessonUnits)||1}];allocations.forEach(function(item){counts.set(item.periodId,(counts.get(item.periodId)||0)+Number(item.lessonUnits));});}return counts;},new Map());
    periods.forEach(function(period){
      var linkedUsage=usedByPeriod.get(period.id)||0;
      // Preserve published usage from before the imported attendance window.
      period.attendanceUsageOffset=payload.dataMode==='mirror'?numberOf(period.usedCount)-linkedUsage:0;
      period.usedCount=Math.max(0,linkedUsage+period.attendanceUsageOffset);
    });
    var earliest=events.reduce(function(value,row){return Math.min(value,timeToMin(row.start));},10*60),latest=events.reduce(function(value,row){return Math.max(value,timeToMin(row.start)+numberOf(row.duration));},22*60);
    var visibleWeekdays=events.reduce(function(counts,row){var date=new Date(row.date+'T12:00:00'),day=['sun','mon','tue','wed','thu','fri','sat'][date.getDay()];counts[day]=(counts[day]||0)+1;return counts;},{sun:0,mon:0,tue:0,wed:0,thu:0,fri:0,sat:0});
    events=events.map(function(event){
      if(event.active===false||cancelledCourseStatus(event.status))return event;
      var ids=[event.id,event.__id,event.sourceId,event.sourceCourseId,event.courseId,event.fixedCourseId,event.seriesId,event.portalChangeId,event.portalBookingId].filter(Boolean);
      var matches=array(payload.lessonSettings).filter(function(setting){
        return setting.date===event.date&&(!setting.teacherId||setting.teacherId===event.teacherId)&&ids.some(function(id){return array(setting.eventIds).includes(id);});
      });
      return Object.assign.apply(Object,[{},lessonFieldsFor(event,event)].concat(matches.map(function(setting){return lessonFieldsFor(event,setting.fields||{});})));
    });
    return {version:3,stoppedCourseReceivables:clone(array(payload.stoppedCourseReceivables)),irregularCourses:clone(array(payload.irregularCourses)),currentDate:anchor,settings:{startHour:Math.max(6,Math.min(10,Math.floor(earliest/60))),endHour:Math.min(24,Math.max(22,Math.ceil(latest/60))),interval:30,defaultLessons:4},rooms:rooms,subjects:subjects.rows,teachers:teachers,feePlans:feePlans,students:students,tuitionPeriods:periods,events:events,attendance:attendance,leaveReasons:normalizeLeaveReasons(payload),teacherPayroll:normalizeTeacherPayroll(payload),teacherAdjustments:normalizeTeacherAdjustments(payload),clipboard:null,readOnly:true,dataMode:'migration',dataMeta:{partial:partial,runId:clean(payload.runId),loadedAt:clean(payload.loadedAt),version:clean(payload.version),counts:payload.counts||{},dataQuality:Object.assign({},payload.dataQuality||{},{visibleEventWeekdays:visibleWeekdays}),rangeStart:rangeStart,rangeEnd:rangeEnd}};
  }

  function firebaseFunctions(region){
    if(!global.firebase||typeof global.firebase.initializeApp!=='function')throw new Error('Firebase 元件尚未載入，請重新整理後再試。');
    var config=global.APP_CONFIG&&global.APP_CONFIG.FIREBASE_CONFIG;if(!config||!config.projectId)throw new Error('找不到 Firebase 專案設定。');
    if(!global.firebase.apps.length)global.firebase.initializeApp(config);return global.firebase.app().functions(region||FUNCTION_REGION);
  }

  async function ensureTeacherPayrollManagerAuth(){
    var bridge=global.YouziOperationsManagerAuth;
    if(!bridge||typeof bridge.ensureManagerAuth!=='function')return null;
    var manager=typeof global.getUser==='function'?global.getUser():null;
    var result=await bridge.ensureManagerAuth(global,manager,{timeoutMs:20000});
    if(result&&result.ok)return result;
    var error=new Error(result&&result.message||'管理者安全登入尚未恢復，請重新開啟頁面後再試。');error.reauth=Boolean(result&&result.reauth);throw error;
  }

  async function timeAttendanceClient(data,stage,work){
    var started=Date.now();
    try{return await work();}finally{
      try{if(global.console&&typeof global.console.info==='function')global.console.info('[admin attendance client timing]',{action:data&&data.action==='refresh'?'refresh':'save',stage:stage,ms:Date.now()-started});}catch(ignore){}
    }
  }
  async function call(name,data,options){
    var attendance=name==='coursePortalAdminSetAttendance';
    var taiwan=attendance||name===AUTO_LOAD_FUNCTION_NAME||['RecordTuitionTransaction','SaveTuitionPeriods','SaveSchedule','SaveLessonSettings','VoidLessonSlot','SaveStudent','SaveTeacherSubjects','SaveSubjectCatalog','SaveFeePlan','MapSubjectSuggestion','SaveTeacherAdjustment','SaveLeaveReason','SaveRentalSettings','SaveRoomEquipment','RoomBookings','CancelRoomBooking','EnsureTuitionReceipt','WorkspaceSlice'].some(function(action){return name==='coursePortalAdmin'+action;});
    var callable=firebaseFunctions(taiwan?'asia-east1':FUNCTION_REGION).httpsCallable(taiwan?name+'Taiwan':name,options||{});
    var result=attendance?await timeAttendanceClient(data,'request',()=>callable(data)):await timeOperationClient(name,'request',()=>callable(data));
    return result&&result.data||{};
  }
  async function timeOperationClient(operation,stage,work){
    var started=Date.now();try{return await work();}finally{try{if(global.console&&global.console.info)global.console.info('[course operation timing]',{operation:operation,stage:stage,ms:Date.now()-started});}catch(ignore){}}
  }

  async function load(options){
    options=options||{};var pin=clean(options.manualSyncPin);if(!pin)throw new Error('請輸入音教雲手動同步密碼。');
    var payload=await call(LOAD_FUNCTION_NAME,{source:'course-scheduler',manualSyncPin:pin});
    if(!payload.ok)throw new Error('課務資料讀取未完成。');return buildState(payload,options.anchorDate);
  }

  async function payrollTransfer(data){await ensureTeacherPayrollManagerAuth();var result=await firebaseFunctions('asia-east1').httpsCallable('coursePayrollTransferTaiwan',{timeout:180000})(data);return result.data;}

  async function loadScheduleCatalog(){await ensureTeacherPayrollManagerAuth();var payload=await call(AUTO_LOAD_FUNCTION_NAME,{scope:'schedule-catalog'});if(!payload||!payload.ok)throw new Error('收費方案讀取未完成');var catalog=buildState(payload,todayKey()),rows=catalog.feePlans;rows.subjects=catalog.subjects;rows.teachers=catalog.teachers;return rows;}
  async function loadSettingsCatalog(){await ensureTeacherPayrollManagerAuth();var payload=await call(AUTO_LOAD_FUNCTION_NAME,{scope:'schedule-catalog',settingsOnly:true},{timeout:30000});if(!payload||!payload.ok||!Array.isArray(payload.rooms))throw new Error('設定資料讀取未完成，請重試。');return buildState(payload,todayKey());}
  async function loadStudentDirectory(query,listKind){await ensureTeacherPayrollManagerAuth();var payload=await call(AUTO_LOAD_FUNCTION_NAME,{scope:'student-directory',query:query||'',searchOnly:!!query,listKind:listKind||''});if(!payload||!payload.ok)throw new Error('學生查詢未完成');return payload;}
  async function loadTeacherStudentNames(teacherId){
    await ensureTeacherPayrollManagerAuth();
    var payload=await call(AUTO_LOAD_FUNCTION_NAME,{scope:'student-directory',listKind:'teacher-roster',teacherId:teacherId},{timeout:180000});
    if(!payload||!payload.ok||!Array.isArray(payload.studentNames))throw new Error('老師學生名單未載入。');
    return payload.studentNames;
  }
  async function loadRecentStudents(){await ensureTeacherPayrollManagerAuth();var payload=await call(AUTO_LOAD_FUNCTION_NAME,{scope:'students-recent'},{timeout:180000});if(!payload||!payload.ok)throw new Error('近期學生資料讀取未完成');var result=buildState(payload,todayKey());result.recentRange={start:payload.rangeStart,end:payload.rangeEnd};return result;}

  async function loadPublished(options){
    options=options||{};
    await ensureTeacherPayrollManagerAuth();
    var payload,request={source:'course-scheduler-published-refresh'};
    if(options.calendarOnly===true){request.scope='calendar-bootstrap';request.anchorDate=dateKey(options.anchorDate)||todayKey();}
    for(var attempt=0;attempt<2;attempt++){
      try{payload=await call(AUTO_LOAD_FUNCTION_NAME,request,{timeout:180000});break;}
      catch(error){if(attempt||!/(^|\/)aborted$/.test(error.code||''))throw error;}
    }
    if(!payload||payload.ok!==true)throw new Error('已同步課務資料讀取未完成。');
    if(!payload.mirrorMeta||payload.mirrorMeta.status!=='success')throw new Error('雲端同步尚未完成，請完成後再載入。');
    return buildState(payload,options.anchorDate);
  }

  async function loadTeacherPayrollMonth(options){
    options=options||{};
    var month=clean(options.month),pin=clean(options.manualSyncPin),payload;
    var usesManagerAuth=Boolean(global.YouziOperationsManagerAuth&&typeof global.YouziOperationsManagerAuth.ensureManagerAuth==='function');
    if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw new Error('薪資月份格式不正確。');
    try{
      await ensureTeacherPayrollManagerAuth();
      payload=await call(AUTO_LOAD_FUNCTION_NAME,{
        source:'course-scheduler-teacher-payroll',
        scope:'teacher-payroll-month',
        month:month
      },{timeout:180000});
    }catch(error){
      if(usesManagerAuth||!pin)throw error;
      payload=await call(LOAD_FUNCTION_NAME,{
        source:'course-scheduler-teacher-payroll-fallback',
        manualSyncPin:pin
      },{timeout:300000});
    }
    if(!payload||payload.ok!==true)throw new Error('老師薪資資料讀取未完成。');
    var subjects=makeSubjectRows(payload),teachers=normalizeTeachers(payload,subjects);
    return {
      ok:true,
      teachers:teachers,subjects:subjects.rows,
      month:month,
      teacherPayroll:normalizeTeacherPayroll(payload).filter(function(row){return row.date.slice(0,7)===month;}),
      teacherAdjustments:normalizeTeacherAdjustments(payload).filter(function(row){return row.date.slice(0,7)===month;}),
      loadedAt:clean(payload.loadedAt)||new Date().toISOString(),
      runId:clean(payload.runId),
      payout:payload.payout||null,teacherPayoutPayroll:payload.teacherPayoutPayroll,teacherPayoutAdjustments:payload.teacherPayoutAdjustments,paidBatches:payload.paidBatches||[],
      counts:payload.counts||{}
    };
  }

  async function sync(options){
    throw new Error('已正式切換新系統，舊音教雲同步已停用。');
  }

  async function courseAdminMutation(name,payload,pin){
    var usesManagerAuth=Boolean(global.YouziOperationsManagerAuth&&typeof global.YouziOperationsManagerAuth.ensureManagerAuth==='function');
    try{
      if(name==='coursePortalAdminSetAttendance')await timeAttendanceClient(payload,'manager_auth',ensureTeacherPayrollManagerAuth);
      else await timeOperationClient(name,'manager_auth',ensureTeacherPayrollManagerAuth);
      return await call(name,payload||{});
    }catch(error){
      if(usesManagerAuth||!clean(pin))throw error;
      return call(name,Object.assign({},payload||{},{adminPin:clean(pin)}));
    }
  }

  async function saveTeacherSubjects(options){
    options=options||{};
    var teacherId=clean(options.teacherId);
    if(!teacherId)throw new Error('缺少老師資料。');
    var result=await courseAdminMutation('coursePortalAdminSaveTeacherSubjects',{
      teacherId:teacherId,
      subjectIds:unique(options.subjectIds),
      profile:options.profile || null
    },options.manualSyncPin);
    if(!result||result.ok!==true)throw new Error('老師授課科目尚未同步完成。');
    return result;
  }

  async function saveStudent(options){
    var result=await courseAdminMutation('coursePortalAdminSaveStudent',options||{},options&&options.manualSyncPin);
    if(!result||result.ok!==true)throw new Error('學生資料尚未保存到雲端。');
    return result;
  }

  async function saveTuitionPeriods(options){
    var result=await courseAdminMutation('coursePortalAdminSaveTuitionPeriods',options||{},options&&options.manualSyncPin);
    if(!result||result.ok!==true)throw new Error('學費期別尚未保存到雲端。');
    return result;
  }

  async function voidLessonSlot(options){return courseAdminMutation('coursePortalAdminVoidLessonSlot',options||{},options&&options.manualSyncPin);}
  async function saveLessonSettings(options){return courseAdminMutation('coursePortalAdminSaveLessonSettings',options||{},options&&options.manualSyncPin);}
  async function saveLeaveReason(options){return courseAdminMutation('coursePortalAdminSaveLeaveReason',options||{},options&&options.manualSyncPin);}

  async function saveSchedule(options){
    var result=await courseAdminMutation('coursePortalAdminSaveSchedule',options||{},options&&options.manualSyncPin);
    if(!result||result.ok!==true)throw new Error('排課尚未保存到雲端。');
    return result;
  }

  function createAttendanceUpdater(options){
    var pending=new Map(),dirty=new Map(),epoch=0,reading=false,timer=null;
    function schedule(){if(pending.size||reading||!dirty.size)return;clearTimeout(timer);timer=setTimeout(flush,120);}
    async function flush(){
      if(pending.size||reading||!dirty.size)return;
      reading=true;var batch=Array.from(dirty.values()).slice(0,10),version=epoch,failed=false;
      try{
        var snapshot=await options.read(batch);
        if(version!==epoch||pending.size)return;
        options.apply(snapshot);
        if(options.onSynced)options.onSynced(batch,Math.max(0,dirty.size-batch.length));
        batch.forEach(function(job){if(dirty.get(job.key)===job)dirty.delete(job.key);});
      }catch(error){failed=true;if(options.onRefreshError)options.onRefreshError(error,batch);}
      finally{reading=false;if(!failed)schedule();}
    }
    async function submit(job){
      if(pending.has(job.key))return false;
      pending.set(job.key,job);epoch++;options.onPending(job,true);
      var committed=false;
      try{
        var result=await options.write(job);committed=true;dirty.set(job.key,job);options.onSaved(job,result);
      }catch(error){
        if(committed){dirty.set(job.key,job);if(options.onRefreshError)options.onRefreshError(error,[job]);}
        else options.onWriteError(error,job);
      }finally{pending.delete(job.key);options.onPending(job,false);schedule();}
      return committed;
    }
    return {submit:submit,retry:schedule,invalidate:function(){epoch++;schedule();},pendingJobs:function(){return Array.from(pending.values());},isPending:function(key){return pending.has(key);},flush:flush};
  }
  async function refreshAttendance(options){
    var result=await courseAdminMutation('coursePortalAdminSetAttendance',Object.assign({action:'refresh'},options),options&&options.manualSyncPin);
    if(!result||result.ok!==true)throw new Error('簽到資料尚未更新。');
    return result;
  }
  function applyAttendanceSnapshot(state,payload){
    var ids=new Set(array(payload.studentIds)),scopes=array(payload.payrollScopes);
    var periods=state.tuitionPeriods.filter(function(row){return !ids.has(row.studentId);}).concat(normalizePeriods(payload,state.feePlans));
    var attendance=state.attendance.filter(function(row){return !ids.has(row.studentId);}).concat(normalizeAttendance(payload,state.events,periods));
    var payroll=array(state.teacherPayroll).filter(function(row){return !scopes.some(function(scope){return scope.teacherId===row.teacherId&&scope.date===row.date;});}).concat(normalizeTeacherPayroll(payload));
    state.tuitionPeriods=periods;state.attendance=attendance;state.teacherPayroll=payroll;
  }

  async function refreshWorkspaceSlice(options){
    for(var attempt=0;attempt<2;attempt++){
      try{var result=await courseAdminMutation('coursePortalAdminWorkspaceSlice',options||{},options&&options.manualSyncPin);if(!result||result.ok!==true)throw new Error('相關資料尚未更新。');return result;}
      catch(error){if(attempt||!/(^|\/)aborted$/.test(error.code||''))throw error;}
    }
  }
  function applyWorkspaceSlice(state,payload){
    // Build replacements before publishing them to state; unrelated rows survive.
    var next=Object.assign({},state);applyAttendanceSnapshot(next,payload);
    var events=state.events.slice(),identities=new Map();
    events.forEach(function(row){['id','sourceId','portalChangeId'].forEach(function(key){if(row[key])identities.set(key+'|'+row.date+'|'+row[key],row);});});
    array(payload.calendars).forEach(function(calendar){
      var scope=calendar.scope,ids=new Set(array(scope.studentIds));
      events=events.filter(function(row){return !(row.date>=scope.startDate&&row.date<=scope.endDate&&(!ids.size||array(row.studentIds).some(function(id){return ids.has(id); })));});
      var additions=normalizeEvents({events:calendar.events},next.tuitionPeriods,scope.startDate,scope.endDate).map(function(row){
        var prior=identities.get('id|'+row.date+'|'+row.id)||row.sourceId&&identities.get('sourceId|'+row.date+'|'+row.sourceId)||row.portalChangeId&&identities.get('portalChangeId|'+row.date+'|'+row.portalChangeId);
        if(prior)row.id=prior.id;
        if(!row.studentNames.length)row.studentNames=array(row.studentIds).map(function(id){var student=state.students.find(function(s){return s.id===id;});return student?student.name:'';}).filter(Boolean);
        return row;
      });
      var byId=new Map(events.map(function(row){return [row.id,row];}));additions.forEach(function(row){byId.set(row.id,row);});events=Array.from(byId.values());
    });
    var scopes=array(payload.adjustmentScopes);
    next.teacherAdjustments=array(state.teacherAdjustments).filter(function(row){return !scopes.some(function(scope){return row.teacherId===scope.teacherId&&clean(row.date).slice(0,7)===scope.month;});}).concat(normalizeTeacherAdjustments(payload));
    next.events=events;next.dataMeta=Object.assign({},state.dataMeta,{version:payload.version||state.dataMeta&&state.dataMeta.version});
    state.tuitionPeriods=next.tuitionPeriods;state.attendance=next.attendance;state.teacherPayroll=next.teacherPayroll;state.teacherAdjustments=next.teacherAdjustments;state.events=next.events;state.dataMeta=next.dataMeta;
    if(Array.isArray(payload.irregularCourses))state.irregularCourses=payload.irregularCourses;
    if(Array.isArray(payload.stoppedCourseReceivables))state.stoppedCourseReceivables=payload.stoppedCourseReceivables;
  }

  // Both administrative calendars use the same one-lesson preview and versioned write.
  async function mountSchoolSponsored(modal,request,ui){
    var form=modal.querySelector('form'),amount=modal.querySelector('#schoolSponsoredAmount'),hint=modal.querySelector('#schoolSponsoredDefault');
    var submit=modal.querySelector('#schoolSponsoredSave'),cancel=modal.querySelector('#schoolSponsoredCancel'),error=modal.querySelector('#schoolSponsoredError');
    var version='',saving=false;
    function current(){return form.onsubmit===onSubmit&&modal.classList.contains('open');}
    function displayError(message){error.textContent=message;error.hidden=false;}
    function lock(busy){submit.disabled=amount.disabled=cancel.disabled=busy;}
    function onSubmit(event){event.preventDefault();commit(true);}
    function commit(enabled){
      if(!current()||!version||saving)return;
      if(!ui.canEdit()){displayError('請在電腦上重新開啟未簽到的單人課。');return;}
      var pay=enabled?Number(amount.value):0;
      if(enabled&&(!Number.isSafeInteger(pay)||pay<=0||pay>1000000)){
        displayError('請輸入 1 至 1,000,000 元的正整數。');amount.focus();return;
      }
      if(!enabled&&(cancel.hidden||!global.confirm('撤銷本堂教室招待，恢復原收費、扣堂與計薪方式？')))return;
      error.hidden=true;
      saving=ui.run(enabled?'正在儲存教室招待…':'正在撤銷教室招待…',enabled?submit:cancel,async function(){
        try{
          if(!ui.canEdit())throw new Error('課程狀態已變動，請重新開啟課程確認。');
          var result=await global.YouziCoursePreviewData.saveLessonSettings(Object.assign({},request,{
            schoolSponsored:enabled,schoolSponsoredPay:pay,sponsorVersion:version
          }));
          var fields=result&&result.fields;
          if(!result||result.ok!==true||!fields||fields.schoolSponsored!==enabled||Number(fields.schoolSponsoredPay)!==pay){
            throw new Error('尚未確認招待設定，請重新開啟課程核對。');
          }
          ui.saved({schoolSponsored:enabled,schoolSponsoredPay:pay});
        }catch(err){
          if(!current())throw err;
          displayError(clean(err&&err.message)||'儲存失敗，請重新開啟課程核對。');
        }finally{saving=false;if(current())lock(false);}
      });
      if(saving)lock(true);
    }
    form.onsubmit=onSubmit;
    cancel.onclick=function(){commit(false);};
    lock(true);error.hidden=cancel.hidden=true;error.textContent='';
    amount.value='';hint.textContent='正在讀取本堂原方案…';
    try{
      var preview=await global.YouziCoursePreviewData.saveLessonSettings(Object.assign({},request,{preview:true}));
      if(!current())return;
      if(!preview||preview.ok!==true||!clean(preview.sponsorVersion))throw new Error('無法確認本堂設定，請重新開啟課程。');
      if(!ui.canEdit())throw new Error('課程狀態已變動，請重新開啟課程確認。');
      version=preview.sponsorVersion;
      var configured=preview.schoolSponsored===true,base=numberOf(preview.defaultPay);
      amount.value=configured?preview.schoolSponsoredPay:base>0?base:'';
      hint.textContent=base>0?'原方案預設 $'+base.toLocaleString('zh-TW')+'，可修改本堂金額。':'沒有可用的原方案金額，請手動輸入本堂實領金額。';
      cancel.hidden=!configured;
      lock(false);
      amount.focus();amount.select();
    }catch(err){
      if(current()){hint.textContent='';displayError(clean(err&&err.message)||'無法取得本堂設定，請重試。');}
    }
  }

  function soloAttendanceMembers(event,student){
    if(!event||event.specialLesson||!['fixed','single'].includes(event.type)||array(event.studentIds).length!==1)return [];
    var ids=array(student&&student.memberIds),names=array(student&&student.memberNames);
    var members=ids.length===2&&names.length===2?ids.map(function(id,i){return {id:clean(id),name:clean(names[i])};}):array(event.soloMembers);
    if(members.length!==2||members.some(function(m){return !m||!clean(m.id)||!clean(m.name);})||members[0].id===members[1].id)return [];
    return members;
  }

  // The full and embedded calendars share a single form. A selection does not alter the class roster.
  function mountSoloAttendance(body,event,student,canEdit,submit){
    var standard=body.querySelector('.event-command-row [data-attendance="attended"]');
    if(!standard)return;
    var members=soloAttendanceMembers(event,student),doc=body.ownerDocument;
    if(event.status==='attended'&&event.soloLesson){
      var note=doc.createElement('p');
      note.className='solo-lesson-note';
      note.textContent='本堂單人上課 · '+event.soloLesson.memberName+' · NT$'+numberOf(event.soloLesson.amount).toLocaleString('zh-TW');
      standard.parentNode.after(note);
    }
    if(!canEdit||(!members.length&&!event.soloLesson))return;
    if(event.status==='attended'){
      standard.hidden=true;
      return;
    }
    if(event.status!=='scheduled'||!members.length)return;
    var button=doc.createElement('button'),form=doc.createElement('form'),row=standard.parentNode;
    button.type='button';
    button.setAttribute('data-solo-control','');
    button.setAttribute('aria-expanded','false');
    button.setAttribute('aria-controls','soloLessonForm');
    button.textContent='本堂單人簽到';
    standard.textContent='✓ 兩人簽到';
    standard.after(button);
    form.id='soloLessonForm';
    form.className='solo-lesson-form';
    form.hidden=true;
    form.innerHTML='<fieldset><legend>今天誰上課？</legend></fieldset>'+
      '<label>本堂應收學費（元）<input type="number" name="amount" inputmode="numeric" step="1" min="1" max="999999" required placeholder="請輸入金額" data-solo-control></label>'+
      '<div class="solo-lesson-actions"><button class="btn outline" type="button" data-solo-control>取消</button><button class="btn primary" type="submit" data-solo-control>確認單人簽到</button></div>'+
      '<small>共用計 1 堂，下次恢復雙人上課。</small>';
    members.forEach(function(member){
      var label=doc.createElement('label'),radio=doc.createElement('input');
      radio.type='radio';radio.value=member.id;radio.name='memberId';radio.required=true;
      radio.setAttribute('data-solo-control','');
      label.append(radio,member.name);form.querySelector('fieldset').appendChild(label);
    });
    row.after(form);
    function toggle(show){
      form.hidden=!show;
      row.classList.toggle('choosing-solo',show);
      button.setAttribute('aria-expanded',String(show));
      if(show)form.querySelector('input[type=radio]').focus();
      else{form.reset();button.focus();}
    }
    button.onclick=function(){toggle(form.hidden);};
    form.querySelector('button[type=button]').onclick=function(){toggle(false);};
    form.onsubmit=function(e){
      e.preventDefault();
      var selected=members.find(function(member){return member.id===form.elements.memberId.value;});
      var amount=Number(form.elements.amount.value);
      if(form.hidden||!selected||!Number.isSafeInteger(amount)||amount<=0||amount>999999)return;
      if(!global.confirm(event.date+' '+event.start+'　僅 '+selected.name+' 上課，本堂收 NT$'+amount.toLocaleString('zh-TW')+'。確定簽到？'))return;
      submit({memberId:selected.id,amount:amount});
    };
  }

  async function setAttendance(options){
    var preview;
    if(options&&options.soloLesson){
      var solo=options.soloLesson;
      if(options.status!=='attended'||!clean(solo.memberId)||!Number.isSafeInteger(solo.amount)||solo.amount<=0||solo.amount>999999)throw new Error('請選擇上課學生並輸入正整數學費。');
      // An older server can preview attendance without handling a solo price. Never send the write in that case.
      preview=await courseAdminMutation('coursePortalAdminSetAttendance',Object.assign({},options,{attendancePreview:true}),options.manualSyncPin);
      if(!preview||preview.ok!==true||preview.attendancePreview!==true||!preview.soloLesson||preview.soloLesson.memberId!==solo.memberId||preview.soloLesson.amount!==solo.amount){
        throw new Error('無法核對單人簽到的學生及金額，請重新整理課表。');
      }
      options=Object.assign({},options,{attendancePreview:false});
    }
    var result=await courseAdminMutation('coursePortalAdminSetAttendance',options||{},options&&options.manualSyncPin);
    if(!result||result.ok!==true)throw new Error('簽到尚未保存到雲端。');
    if(preview&&!result.soloLesson)result.soloLesson=preview.soloLesson;
    return result;
  }

  async function recordTuitionTransaction(options){
    var result=await courseAdminMutation('coursePortalAdminRecordTuitionTransaction',options||{},options&&options.manualSyncPin);
    if(!result||result.ok!==true)throw new Error('收退款尚未保存到雲端。');
    return result;
  }

  async function saveSubjectCatalog(options){
    options=options||{};
    var name=clean(options.name);
    if(!name)throw new Error('請填寫科目名稱。');
    var result=await courseAdminMutation('coursePortalAdminSaveSubjectCatalog',{
      id:clean(options.id),
      name:name,
      sort:Number(options.sort||0),
      active:options.active!==false
    },options.manualSyncPin);
    if(!result||result.ok!==true||!result.subject)throw new Error('共用科目尚未同步完成。');
    return result;
  }

  async function saveFeePlan(options){
    options=options||{};
    var result=await courseAdminMutation('coursePortalAdminSaveFeePlan',{
      action:options.action==='delete'?'delete':'save',
      feeKind:clean(options.feeKind),
      id:clean(options.id),
      subjectId:clean(options.subjectId),
      name:clean(options.name),
      sort:Number(options.sort||0),
      amount:Number(options.amount),
      lessonCount:Number(options.lessonCount),
      splitType:clean(options.splitType),
      splitValue:Number(options.splitValue),
      leaveNoDeduct:options.leaveNoDeduct!==false,
      expiryDays:Number(options.expiryDays||0),
      active:options.active!==false,
      listed:options.listed!==false
    },options.manualSyncPin);
    if(!result||result.ok!==true||!result.feePlan)throw new Error('正式收費方案尚未同步完成。');
    return result;
  }

  async function mapSubjectSuggestion(options){
    options=options||{};
    var result=await courseAdminMutation('coursePortalAdminMapSubjectSuggestion',{
      suggestionId:clean(options.suggestionId),
      targetSubjectId:clean(options.targetSubjectId)
    },options.manualSyncPin);
    if(!result||result.ok!==true)throw new Error('授課項目尚未完成對應。');
    return result;
  }

  async function saveRoomSettings(options){
    options=options||{};
    var pin=clean(options.manualSyncPin),roomId=clean(options.roomId);
    if(!roomId)throw new Error('缺少教室資料。');
    var result=await courseAdminMutation('coursePortalAdminSaveRoomEquipment',{
      roomId:roomId,
      publicName:clean(options.publicName),
      note:clean(options.note),
      rentalFee:Number(options.rentalFee||0),
      capacity:Math.max(1,Number(options.capacity||1)),
      active:options.active!==false,
      rentable:options.rentable!==false,
      teacherSchedulable:options.teacherSchedulable!==false,
      allowedSubjectIds:unique(options.allowedSubjectIds),
      rentalUseTypes:unique(options.rentalUseTypes),
      policies:options.policies&&typeof options.policies==='object'?options.policies:{},
      pianoType:clean(options.pianoType)||'none',
      equipment:unique(options.equipment)
    },pin);
    if(!result.ok)throw new Error('教室設備同步未完成。');
    return result;
  }

  function rewardLineLabel(status){
    return ({sent:'LINE 已送出',pending:'LINE 待傳送',sending:'LINE 傳送中',failed:'LINE 未送出',
      unbound:'LINE 未綁定或未啟用',conflict:'請核對 LINE 綁定或獎勵資料',review:'請向老師確認是否收到，避免重複通知',
      uncertain:'LINE 發送結果待確認',ineligible:'此筆無法補發'})[status]||'';
  }

  function mountRewardNotices(body,rows,teacherName){
    var cells=body.querySelectorAll('.teacher-adjustment-history tbody tr td:nth-child(3)');
    rows.forEach(function(row,index){
      var cell=cells[index],status=row.rewardLineStatus;
      if(!cell||!rewardLineLabel(status)||!['reward','teacher_bonus'].includes(row.type))return;
      var info=document.createElement('small');
      info.style.display='block';
      info.setAttribute('role','status');
      cell.appendChild(info);
      function render(){
        info.textContent=rewardLineLabel(row.rewardLineStatus);
        if(!['failed','pending','unbound','conflict','uncertain','sending'].includes(row.rewardLineStatus))return;
        var button=document.createElement('button');
        button.type='button';button.className='btn outline';button.style.margin='4px 0 0 6px';
        button.textContent=['sending','uncertain'].includes(row.rewardLineStatus)?'確認並重試':'補發 LINE';
        button.onclick=async function(){
          if(button.disabled||!global.confirm([teacherName+'・獎勵通知',row.date+'　＋'+row.amount.toLocaleString('zh-TW')+' 元',row.note,
            '確認補發 LINE 給老師本人？不會再次計入薪資。'].join('\n')))return;
          button.disabled=true;button.textContent='確認中…';
          try{
            var result=await courseAdminMutation('coursePortalAdminSaveTeacherAdjustment',{
              action:'retryRewardLine',teacherId:row.teacherId,adjustmentId:row.id
            });
            row.rewardLineStatus=result.lineStatus||'uncertain';
          }catch(error){row.rewardLineStatus='uncertain';}
          render();
        };
        info.appendChild(button);
      }
      render();
    });
  }

  async function saveTeacherAdjustment(options){
    options=options||{};
    var teacherId=clean(options.teacherId),date=dateKey(options.date),type=clean(options.type),note=clean(options.note),requestId=clean(options.requestId);
    if(!teacherId||!date||['reward','deduction'].indexOf(type)<0||Number(options.amount)<=0||!note||!requestId)throw new Error('老師薪資異動資料不完整。');
    var result=await courseAdminMutation('coursePortalAdminSaveTeacherAdjustment',{
      requestId:requestId,
      teacherId:teacherId,
      date:date,
      type:type,
      amount:Number(options.amount),
      note:note
    });
    if(!result.ok||!result.adjustment)throw new Error('老師薪資異動尚未儲存完成。');
    return result;
  }

  async function loadPortalRentals(options){
    options=options||{};
    var pin=clean(options.manualSyncPin);
    if(!pin)throw new Error('請輸入音教雲手動同步密碼。');
    var payload=await call('coursePortalAdminRoomBookings',{adminPin:pin});
    if(!payload.ok)throw new Error('租用課表讀取未完成。');
    var rows=array(payload.bookings);
    return {
      events:rows.map(function(row,index){return normalizeRentalEvent(row,index,'','');}).filter(Boolean),
      bookingIds:rows.map(function(row,index){
        var date=dateKey(row.date);return date?(safeId('rental',row.id,index)+'@'+date):'';
      }).filter(Boolean),
      updatedAt:clean(payload.updatedAt)
    };
  }

  async function cancelPortalRental(options){
    options=options||{};
    var pin=clean(options.manualSyncPin),bookingId=clean(options.bookingId);
    if(!bookingId)throw new Error('缺少租用紀錄。');
    var result=await courseAdminMutation('coursePortalAdminCancelRoomBooking',{
      bookingId:bookingId,
      reason:clean(options.reason)
    },pin);
    if(!result.ok)throw new Error('租用取消尚未完成。');
    return result;
  }

  async function ensureTuitionReceipt(options){
    options=options||{};
    var pin=clean(options.manualSyncPin),periodId=clean(options.periodId);
    if(!pin)await ensureTeacherPayrollManagerAuth();
    if(!periodId)throw new Error('缺少學費期別資料。');
    var result=await call('coursePortalAdminEnsureTuitionReceipt',{
      adminPin:pin,
      periodId:periodId,
      transactionId:clean(options.transactionId),
      transactionIndex:Number(options.transactionIndex),
      paymentDate:dateKey(options.paymentDate),
      amount:Number(options.amount||0),
      method:clean(options.method)
    },{timeout:180000});
    if(!result.ok||!clean(result.receiptImageUrl))throw new Error('收據尚未建立完成。');
    return result;
  }

  async function stoppedReminder(stopId,version){
    await ensureTeacherPayrollManagerAuth();
    return call(AUTO_LOAD_FUNCTION_NAME,{scope:'stopped-tuition-reminder',stopId:stopId,action:version?'send':'preview',version:version||'',confirm:Boolean(version)});
  }
  global.YouziCoursePreviewData={mountSchoolSponsored:mountSchoolSponsored,stoppedReminder:stoppedReminder,loadSettingsCatalog:loadSettingsCatalog,loadTeacherStudentNames:loadTeacherStudentNames,loadStudentDirectory:loadStudentDirectory,loadScheduleCatalog:loadScheduleCatalog,studentCourseFollowups:studentCourseFollowups,payrollTransfer:payrollTransfer,loadRecentStudents:loadRecentStudents,timeOperationClient:timeOperationClient,refreshWorkspaceSlice:refreshWorkspaceSlice,applyWorkspaceSlice:applyWorkspaceSlice,createAttendanceUpdater:createAttendanceUpdater,refreshAttendance:refreshAttendance,applyAttendanceSnapshot:applyAttendanceSnapshot,loadCalendarFollowupState:loadCalendarFollowupState,stoppedCourseReceivables:stoppedCourseReceivables,activeIrregularCourses:activeIrregularCourses,isIrregularPlaceholder:isIrregularPlaceholder,loadIrregularCourses:loadIrregularCourses,load:load,loadPublished:loadPublished,loadTeacherPayrollMonth:loadTeacherPayrollMonth,sync:sync,voidLessonSlot:voidLessonSlot,saveLessonSettings:saveLessonSettings,saveLeaveReason:saveLeaveReason,saveSchedule:saveSchedule,setAttendance:setAttendance,recordTuitionTransaction:recordTuitionTransaction,saveTuitionPeriods:saveTuitionPeriods,saveStudent:saveStudent,saveRoomSettings:saveRoomSettings,saveTeacherSubjects:saveTeacherSubjects,saveSubjectCatalog:saveSubjectCatalog,saveFeePlan:saveFeePlan,mapSubjectSuggestion:mapSubjectSuggestion,saveTeacherAdjustment:saveTeacherAdjustment,loadPortalRentals:loadPortalRentals,cancelPortalRental:cancelPortalRental,ensureTuitionReceipt:ensureTuitionReceipt,buildState:buildState};
  global.YouziCoursePreviewData.mountRewardNotices=mountRewardNotices;
  global.YouziCoursePreviewData.rewardLineLabel=rewardLineLabel;
  global.YouziCoursePreviewData.mountSoloAttendance=mountSoloAttendance;
})(window);
