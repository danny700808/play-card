'use strict';
(function(root,factory){
 const build=factory();
 if(typeof module==='object'&&module.exports)module.exports=build;
 else root.EnrollmentConfirmationMessage=build;
})(typeof window==='object'?window:globalThis,function(){
 const text=v=>String(v??'').trim(),days='日一二三四五六';
 return function confirmationMessage(schedule,form={},audience='applicant'){
  const names=schedule.studentNames||[form.name,form.secondName].filter(Boolean);
  const day=/^\d{4}-\d{2}-\d{2}$/.test(schedule.date||'')?days[new Date(schedule.date+'T12:00:00+08:00').getUTCDay()]:'';
  const date=schedule.date?text(schedule.date).replace(/-/g,'/')+'（星期'+day+'）':'日期待選';
  const time=schedule.time&&schedule.endTime?schedule.time+'–'+schedule.endTime:'時間待選';
  if(audience==='teacher'){
   return ['【柚子樂器｜新生排課通知】',(text(schedule.teacherName)||'授課')+'老師您好，您的課表已新增下列課程。','',
    '學生：'+names.map(text).join('、'),'科目：'+(text(schedule.subjectName)||'科目待選')+(form.optionName?'（'+text(form.optionName)+'）':''),
    '首次上課：'+date+' '+time,'固定上課：'+(schedule.frequency==='biweekly'?'隔週':'每週')+'星期'+(day||'待選')+' '+time,
    '教室：'+(text(schedule.roomName)||'教室待選'),
    ...(schedule.plan?.periods?['首堂為免費試上（0 元），後續固定時段若有調整，教室將另行聯絡。']:[]),
    ...(schedule.parallel?['','⚠ '+(schedule.parallel.firstDate===schedule.date?'此時段已有其他課程':schedule.parallel.firstDate.replace(/-/g,'/')+' 起有課程重疊')+'，請老師自行協調並調整課表。']:[]),
    '','請至老師課表查看。'].join('\n');
  }
  const fee=schedule.plan?'NT$ '+Number(schedule.plan.amount).toLocaleString('zh-TW')+'／'+Number(schedule.plan.lessonCount)+' 堂':'學費待選';
  // The teacher's split changes after the first paid period, but tuition does not.
  const [gift,paid]=schedule.plan?.periods||[];
  const rate=p=>Number(p.amount).toLocaleString('zh-TW')+' 元／'+p.lessonCount+' 堂';
  return ['【柚子樂器｜報名確認】',names.map(text).join('、')+' 您好，您的課程報名已確認！','',
   '課程：'+(text(schedule.subjectName)||'科目待選')+(form.optionName?'（'+text(form.optionName)+'）':''),
   '老師：'+(text(schedule.teacherName)||'老師待選'),
   '首次上課：'+date+' '+time,
   '原則上'+(schedule.frequency==='biweekly'?'隔週的星期':'每週')+(day||'待選')+' '+time+' 上課。',
   '教室：'+(text(schedule.roomName)||'教室待選'),
   ...(gift?['【學費】','第一期（首堂贈課）'+rate(gift),
    ...(paid?['第二期起，每期 '+rate(paid)]:[]),
    '後續固定時段若遇衝突或休館，教室將另約時間。']:['學費：'+fee]),
   ...(text(schedule.studentMessageNote)?['','補充說明：'+text(schedule.studentMessageNote)]:[]),
   '','【溫馨提醒】','首次上課時，請與授課老師互加 LINE，以便日後聯繫。',
   '如需調整上課時間，請提前透過 LINE 與老師協調，並以老師確認後的時段為準。',
   '首次上課前如需改期，請直接回覆本訊息，由教室協助安排。'].join('\n');
 };
});
