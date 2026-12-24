'use strict';
(function(root,factory){
 const build=factory();
 if(typeof module==='object'&&module.exports)module.exports=build;
 else root.EnrollmentConfirmationMessage=build;
})(typeof window==='object'?window:globalThis,function(){
 const text=v=>String(v??'').trim(),days='日一二三四五六';
 return function confirmationMessage(schedule,form={},audience='applicant',enrollmentId=''){
  const names=schedule.studentNames||[form.name,form.secondName].filter(Boolean);
  const day=/^\d{4}-\d{2}-\d{2}$/.test(schedule.date||'')?days[new Date(schedule.date+'T12:00:00+08:00').getUTCDay()]:'';
  const date=schedule.date?text(schedule.date).replace(/-/g,'/')+'（星期'+day+'）':'日期待選';
  const time=schedule.time&&schedule.endTime?schedule.time+'–'+schedule.endTime:'時間待選';
  const regularTime='原則上'+(schedule.frequency==='biweekly'?'隔週的星期':'每週')+(day||'待選')+' '+time+' 上課。';
  if(audience==='teacher'){
   // A new profile may already have been created during admission for this same form.
   const newcomers=names.filter((name,i)=>{
    const id=schedule.studentIds?.[i];
    return id==='new'||(enrollmentId&&id==='online-'+enrollmentId+'-'+(i+1));
   });
   const teacher=(text(schedule.teacherName)||'授課').replace(/老師$/,'')+'老師';
   const pickup=time==='時間待選'?'上課時間':schedule.time;
   const welcome=newcomers.length?[
    '','💛 新生接待小提醒',
    '第一次來上課，學生對環境和老師都還不熟悉，難免會有些緊張。',
    '無論前一個時段是否有課，都請老師在首堂課開始時（'+pickup+'）親自到一樓迎接'+
     (newcomers.length===names.length?'新同學':newcomers.map(text).join('、'))+'，並帶學生到教室。',
    '一個親切的招呼，就能讓新同學和家長安心許多。謝謝老師的用心與配合！😊'
   ]:[];
   return ['🎵 【柚子樂器｜'+(newcomers.length?'新生排課通知':'排課通知')+'】',
    teacher+'您好，您的課表已新增'+(newcomers.length===names.length&&names.length?(names.length===2?'兩位新同學':'一位新同學'):'下列課程')+'。','',
    '👤 學生資料','學生：'+names.map(text).join('、'),
    '科目：'+(text(schedule.subjectName)||'科目待選')+(form.optionName?'（'+text(form.optionName)+'）':''),
    '','📅 上課資訊','首次上課：'+date,'上課時間：'+time,
    '固定上課：'+(schedule.frequency==='biweekly'?'隔週星期':'每週')+(day||'待選')+' '+time,
    '上課教室：'+(text(schedule.roomName)||'教室待選'),
    ...(schedule.plan?.periods?['🎁 首堂為免費試上（0 元）。']:[]),
    ...welcome,
    '','💬 課程聯繫','首次上課時，請與學生或家長互加 LINE，方便日後聯繫。',
    '後續如需調課，請直接與學生或家長協調，並同步更新課表。',
    ...(schedule.parallel?['','⚠️ 課表提醒',
     (schedule.parallel.firstDate===schedule.date?'此時段已有其他課程':schedule.parallel.firstDate.replace(/-/g,'/')+' 起有課程重疊')+'，請老師確認並協調後續上課安排。']:[]),
    '','📲 詳細資訊請至老師課表查看。','','🍊 柚子樂器 敬上'].join('\n');
  }
  const fee=schedule.plan?'NT$ '+Number(schedule.plan.amount).toLocaleString('zh-TW')+'／'+Number(schedule.plan.lessonCount)+' 堂':'學費待選';
  // The teacher's split changes after the first paid period, but tuition does not.
  const [gift,paid]=schedule.plan?.periods||[];
  const rate=p=>Number(p.amount).toLocaleString('zh-TW')+' 元／'+p.lessonCount+' 堂';
  return ['【柚子樂器｜報名確認】',names.map(text).join('、')+' 您好，您的課程報名已確認！','',
   '課程：'+(text(schedule.subjectName)||'科目待選')+(form.optionName?'（'+text(form.optionName)+'）':''),
   '老師：'+(text(schedule.teacherName)||'老師待選'),
   '首次上課：'+date+' '+time,
   regularTime,
   '教室：'+(text(schedule.roomName)||'教室待選'),
   ...(gift?['【學費】','第一期（首堂贈課）'+rate(gift),
    ...(paid?['第二期起，每期 '+rate(paid)]:[])]:['學費：'+fee]),
   ...(text(schedule.studentMessageNote)?['','補充說明：'+text(schedule.studentMessageNote)]:[]),
   '','【溫馨提醒】','首次上課前如需改期，請直接回覆本訊息，由教室協助安排。',
   '首次上課時，請與授課老師互加 LINE。',
   '後續上課時間如有疑問或需要調整，請直接聯繫授課老師，並以老師確認後的時段為準。'].join('\n');
 };
});
