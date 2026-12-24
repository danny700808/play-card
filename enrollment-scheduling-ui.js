'use strict';
(()=>{
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const buildMessage=window.EnrollmentConfirmationMessage;
 const money=n=>Number(n||0).toLocaleString('zh-TW'),days='日一二三四五六';
 const endTime=(time,duration)=>{if(!time)return '';const [h,m]=time.split(':').map(Number),n=h*60+m+Number(duration);return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');};
 function split(p){if(p.splitType==='ratio'){const n=Number(p.splitValue)>1?Number(p.splitValue):Number(p.splitValue)*100;return '老師 '+Number(n.toFixed(2))+'%／教室 '+Number((100-n).toFixed(2))+'%';}return p.splitType==='fixed'?'老師每堂 NT$ '+money(p.splitValue):'不計分成';}
 const planText=p=>p.name+'｜NT$ '+money(p.amount)+'／'+p.lessonCount+' 堂｜'+split(p);
 const offerLabel='同意首堂贈課，建立三期（七三、六四）';
 function periodSummary(periods){
  return '<ol>'+periods.map(p=>'<li>'+esc(p.lessonCount+' 堂 · NT$ '+money(p.amount)+' · '+split(p))+'</li>').join('')+'</ol>';
 }
 function recommendRoom(usage,rooms,teacherId,subjectId){
  const eligible=new Set(rooms.map(r=>r.id));
  const history=usage.filter(r=>r.teacherId===teacherId&&eligible.has(r.roomId));
  const sameSubject=history.filter(r=>r.subjectId===subjectId);
  const counts=new Map();
  for(const r of sameSubject.length?sameSubject:history)counts.set(r.roomId,(counts.get(r.roomId)||0)+r.count);
  const ranked=rooms.filter(r=>counts.has(r.id)).sort((a,b)=>counts.get(b.id)-counts.get(a.id)||a.id.localeCompare(b.id));
  if(!ranked.length)return null;
  const room=ranked[0];
  return {room,count:counts.get(room.id),scope:sameSubject.length?'同科目':'各科目'};
 }
 function mount({host,row,candidates,catalog,call,act,onSaved}){
  if(row.schedule){
   const teacherNotice=row.teacherNotification;
   const s=row.schedule,n=row.confirmationNotification||{},status=n.status||'尚未建立通知';
   host.innerHTML='<section class="schedule-panel completed"><h3>課程已確認</h3><p><strong>'+esc(s.subjectName)+' · '+esc(s.teacherName)+'</strong></p><p>'+esc(s.date)+' 起，'+(s.frequency==='biweekly'?'隔週':'每週')+'星期'+days[new Date(s.date+'T12:00:00+08:00').getUTCDay()]+' '+esc(s.time+'–'+s.endTime)+'<br>'+esc(s.roomName)+'</p>'+(s.plan.periods?'<strong>'+offerLabel+'</strong>'+periodSummary(s.plan.periods):'<p>'+esc(planText(s.plan))+'</p>')+(s.irregularFrom?'<p>自 '+esc(s.irregularFrom)+' 起改為另約時段。</p>':'')+'<div class="schedule-summary"><strong>報名確認 LINE：'+esc(status)+'</strong>'+(n.error?'<p class="schedule-error">'+esc(n.error)+'</p>':'')+(n.body?'<details><summary>查看傳送內容</summary><pre class="confirmation-message">'+esc(n.body)+'</pre></details>':'<p>此筆課程為先前建立，尚未產生報名確認訊息。</p>')+(teacherNotice?'<p><strong>老師新生通知：'+esc(teacherNotice.status)+'</strong></p>'+(teacherNotice.error?'<p class="schedule-error">'+esc(teacherNotice.error)+'</p>':'')+'<details><summary>查看老師通知</summary><pre class="confirmation-message">'+esc(teacherNotice.body)+'</pre></details>'+(teacherNotice.status==='待補送'?'<button id="retryTeacherNotice" class="secondary">重新核對綁定並補送老師通知</button>':''):'')+'<button id="refreshConfirmation" class="secondary">重新整理通知狀態</button></div><p class="meta">老師可在課表查看；後續調課請從正式課表操作。</p><a class="button" href="portal.html#course-calendar">查看正式課表</a></section>';
   const retry=host.querySelector('#retryTeacherNotice');
   if(retry)retry.onclick=()=>act(async()=>{await call('retryTeacherNotice',{id:row.id});await onSaved('老師通知已排入發送。');},'detailNotice');
   host.querySelector('#refreshConfirmation').onclick=()=>act(()=>onSaved(''),'detailNotice');return {sync(){}};
  }
  const names=[row.form.name,...(row.form.secondName?[row.form.secondName]:[])],saved=row.scheduleDraft||{},initial={subjectId:row.form.subjectId,date:row.form.date,time:row.form.time,duration:60,frequency:'weekly',note:'',studentMessageNote:'',...saved};
  const memberSelects=row.studentIds?.length?'<p class="meta">已確認學生：'+esc(names.join('、'))+'</p>':names.map((name,n)=>'<label>學生 '+(n+1)+'：'+esc(name)+'<select data-schedule-member="'+n+'">'+(candidates.length?'<option value="">請核對既有學生或選擇新建</option>':'')+'<option value="new">建立新學生：'+esc(name)+'</option>'+candidates.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name+'｜'+c.phone)+'（既有學生）</option>').join('')+'</select></label>').join('');
  const options=(rows,label)=>'<option value="">'+label+'</option>'+rows.map(r=>'<option value="'+esc(r.id)+'">'+esc(r.name)+'</option>').join('');
  host.innerHTML='<section class="schedule-panel"><h3>確認正式課程</h3><p class="meta">依與學生確認的結果調整。原報名資料會保留，確認後會完成排課，並分別通知報名者及授課老師。</p><div class="schedule-fields">'+memberSelects+'<label>科目<select id="scheduleSubject">'+options(catalog.subjects,'請選擇科目')+'</select></label><label>授課老師<select id="scheduleTeacher"></select></label><label>每堂時間<select id="scheduleDuration"><option value="30">30 分鐘</option><option value="60">60 分鐘</option><option value="90">90 分鐘</option><option value="120">120 分鐘</option></select></label><label>上課方式<select id="scheduleFrequency"><option value="weekly">每週固定上課</option><option value="biweekly">隔週固定上課</option></select></label><label class="schedule-wide">收費方案<select id="schedulePlan"></select></label><div id="offerReview" class="schedule-wide" hidden></div><p class="meta schedule-wide" id="originalTimes"></p><label>查詢起日（往後七天）<input id="availabilityFrom" type="date"></label><label>可排課日期<select id="scheduleDate"></select></label><label>可排時段<select id="scheduleTime"></select></label><label>教室<select id="scheduleRoom"  aria-describedby="roomRecommendation"></select><small id="roomRecommendation" class="meta" aria-live="polite"></small></label><div class="schedule-wide"><p id="slotStatus" class="meta" role="status"></p><button type="button" id="reloadSlots" class="secondary" hidden>重新查詢空位</button></div><div id="parallelWarning" class="schedule-wide" role="status" hidden></div><label class="schedule-wide">內部排課備註（不會傳給報名者）<textarea id="scheduleNote" rows="2" maxlength="1000"></textarea></label><label class="schedule-wide">給報名者的補充說明（選填）<textarea id="studentMessageNote" rows="2" maxlength="500" placeholder="例如：第一堂課請提早 10 分鐘到教室。"></textarea></label></div><label id="scheduleHalfHourLabel" class="schedule-check" hidden><input type="checkbox" id="scheduleHalfHour">已確認 30 分鐘課程，接下來四堂課內再安排 30 分鐘補足。</label><div id="scheduleSummary" class="schedule-summary"><strong>報名者將收到的 LINE 訊息</strong><p id="confirmationRecipient" class="meta"></p><pre id="confirmationPreview" class="confirmation-message" aria-live="polite"></pre></div><div class="schedule-summary"><strong>授課老師將收到的新生 LINE 通知</strong><p id="teacherRecipient" class="meta"></p><pre id="teacherPreview" class="confirmation-message" aria-live="polite"></pre></div><label class="schedule-check notice" id="trialApproval" hidden><input type="checkbox" id="trialAgreed"><span id="trialPrompt"></span></label><label class="schedule-check"><input type="checkbox" id="scheduleAgreement">已確認上課安排、學費及雙方的 LINE 訊息。</label><p id="scheduleError" class="schedule-error" role="alert"></p><div class="actions"><button id="saveScheduleDraft" class="secondary">儲存草稿</button><button id="confirmSchedule" disabled>確認排課並傳送 LINE</button></div><p class="meta">儲存草稿不會排課或傳訊息。確認時會檢查排課衝突，成功後分別通知報名者及授課老師。</p></section>';
  const $=id=>host.querySelector('#'+id),memberInputs=[...host.querySelectorAll('[data-schedule-member]')];
  for(const [name,key] of [['scheduleSubject','subjectId'],['scheduleDuration','duration'],['scheduleFrequency','frequency'],['scheduleNote','note'],['studentMessageNote','studentMessageNote']])$(name).value=initial[key]??'';
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  $('availabilityFrom').min=today;
  $('availabilityFrom').value=initial.date&&initial.date>=today?initial.date:today;
  const requested=(row.form.times?.length?row.form.times:[(row.form.date||'')+' '+(row.form.time||'')]);
  $('originalTimes').textContent='原報名希望時段：'+requested.join('、');
  $('scheduleHalfHour').checked=initial.halfHourAcknowledged===true;
  memberInputs.forEach((s,n)=>{const value=saved.studentIds?.[n];if(value&&[...s.options].some(o=>o.value===value))s.value=value;});
  const chosenPlan=()=>catalog.feePlans.find(p=>p.id===$('schedulePlan').value);
  function fill(el,rows,preferred,label){el.innerHTML=options(rows,label);if(rows.some(r=>r.id===preferred))el.value=preferred;}
  function roomsForSubject(){return catalog.rooms.filter(r=>r.subjectIds.includes($('scheduleSubject').value));}
  let available=[],revision=0,requestKey='',ready=false,loadingSlots=false;
  let wanted={date:initial.date,time:initial.time,roomId:initial.roomId};
  const dayOptions=()=>available.find(d=>d.date===$('scheduleDate').value);
  const activeSlot=()=>dayOptions()?.slots.find(s=>s.time===$('scheduleTime').value);
  const selectedParallel=()=>activeSlot()?.parallelByRoom?.[$('scheduleRoom').value];
  function slotWarning(slot){
   const conflicts=Object.values(slot.parallelByRoom||{});
   if(!conflicts.length)return '';
   return conflicts.some(p=>p.firstDate===$('scheduleDate').value)?'（⚠ 已有課程）':'（⚠ 後續重疊）';
  }
  function selectRoom(preferred){
   const slot=activeSlot(),rooms=roomsForSubject().filter(r=>slot?.roomIds.includes(r.id)),tid=$('scheduleTeacher').value;
   const best=recommendRoom(catalog.roomUsage||[],rooms,tid,$('scheduleSubject').value);
   const keep=rooms.some(r=>r.id===preferred);
   fill($('scheduleRoom'),rooms.map(r=>slot.parallelByRoom?.[r.id]?{...r,name:r.name+'（⚠ 並排）'}:r),keep?preferred:best?.room.id||(rooms.length===1?rooms[0].id:''),'請選擇可用教室');
   $('scheduleRoom').disabled=!rooms.length;
   $('roomRecommendation').textContent=!slot?'':best?'近四週'+best.scope+'最常使用'+best.room.name+'（'+best.count+' 堂）。可手動改選，確認時會檢查空位。':tid?'目前時段可用教室如上。':'';
  }
  function selections(preferred={}){
   const sid=$('scheduleSubject').value;
   fill($('scheduleTeacher'),catalog.teachers.filter(t=>t.subjectIds.includes(sid)),preferred.teacherId??$('scheduleTeacher').value,'請選擇可授課老師');

   const plans=catalog.feePlans.filter(p=>p.subjectId===sid).sort((a,b)=>Number(Boolean(b.periods))-Number(Boolean(a.periods)));
   fill($('schedulePlan'),plans.map(p=>({...p,name:p.periods?offerLabel:planText(p)})),preferred.planId??$('schedulePlan').value,'請選擇正式收費方案');
  }
  function draft(){return {subjectId:$('scheduleSubject').value,teacherId:$('scheduleTeacher').value,roomId:$('scheduleRoom').value,planId:$('schedulePlan').value,date:$('scheduleDate').value,time:$('scheduleTime').value,duration:Number($('scheduleDuration').value),frequency:$('scheduleFrequency').value,note:$('scheduleNote').value.trim(),studentMessageNote:$('studentMessageNote').value.trim(),studentIds:row.studentIds?.length?row.studentIds:memberInputs.map(s=>s.value),halfHourAcknowledged:$('scheduleHalfHour').checked};}
  function fillTimes(prefer){
   const slots=dayOptions()?.slots||[];
   fill($('scheduleTime'),slots.map(s=>({id:s.time,name:s.time+'–'+s.endTime+slotWarning(s)})),prefer.time,'請選擇可排時段');
   $('scheduleTime').disabled=!slots.length;
   selectRoom(prefer.roomId);
  }
  async function loadSlots(force=false){
   const d=draft(),start=$('availabilityFrom').value;
   const key=JSON.stringify([start,d.subjectId,d.teacherId,d.duration,d.frequency,d.studentIds,d.planId==='intro-gift-'+d.subjectId,d.planId==='single-gift-'+d.subjectId]);
   if(!force&&key===requestKey)return;
   requestKey=key;
   const seq=++revision;
   available=[];ready=false;loadingSlots=Boolean(start&&start>=today&&d.subjectId&&d.teacherId);$('scheduleAgreement').checked=false;$('trialAgreed').checked=false;
   fill($('scheduleDate'),[],'','請選擇可排日期');$('scheduleDate').disabled=true;
   fillTimes({});$('reloadSlots').hidden=true;sync();
   if(!start||start<today||!d.subjectId||!d.teacherId){$('slotStatus').textContent='請選科目、老師及今天以後的查詢起日。';return;}
   $('slotStatus').textContent='正在核對老師、教室與課表空位…';
   try{
    const result=await call('scheduleAvailability',{id:row.id,draft:{...d,date:start}});
    if(seq!==revision)return;
    available=result.days.filter(day=>day.slots.length);
    const closed=result.days.filter(day=>day.reason);
    const dates=available.map(day=>({id:day.date,name:day.date+'（星期'+days[new Date(day.date+'T12:00:00Z').getUTCDay()]+'）'}));
    fill($('scheduleDate'),dates,wanted.date,'請選擇可排日期');
    $('scheduleDate').disabled=!dates.length;
    fillTimes(wanted);ready=true;
    $('slotStatus').textContent=dates.length?'選單只列出可排的日期、完整時段與教室。':('這七天沒有符合條件的時段，請改查其他日期、老師或上課方式。'+(closed.length?' 課表停課日：'+[...new Set(closed.map(day=>day.reason))].join('、')+'。':''));
   }catch(error){
    if(seq!==revision)return;
    $('slotStatus').textContent=error.message||'空位查詢失敗。';$('reloadSlots').hidden=false;
   }
   loadingSlots=false;sync();
  }
  function sync(){
   const d=draft(),p=chosenPlan(),subject=catalog.subjects.find(s=>s.id===d.subjectId),teacher=catalog.teachers.find(t=>t.id===d.teacherId),room=catalog.rooms.find(r=>r.id===d.roomId);
   $('trialApproval').hidden=row.form.preferFreeTrial!==true;
   $('trialPrompt').textContent='學生已勾選免費試上。'+(!p?'請先選擇收費方案。':p.periods?'我已與學生確認，首堂免費試上，後兩期依預覽收費。':'我已與學生確認改採「'+p.name+'」，學費 NT$ '+money(p.amount)+'／'+p.lessonCount+' 堂。');
   $('trialAgreed').disabled=!p;
   $('offerReview').hidden=!p?.periods;
   $('offerReview').innerHTML=p?.periods?'<strong>三期收費與分成</strong>'+periodSummary(p.periods):'';
   $('scheduleHalfHourLabel').hidden=d.duration!==30;
   $('confirmationRecipient').textContent='收件人：'+(row.line?.lineDisplayName||names.join('、'))+'（報名時驗證的 LINE 帳號）';
   const parallel=selectedParallel();
   $('parallelWarning').hidden=!parallel;
   $('parallelWarning').textContent=parallel?'⚠ '+(parallel.firstDate===d.date?'這個時段已有課程。':'首次上課沒有重疊，'+parallel.firstDate.replace(/-/g,'/')+' 起有課程重疊。')+
    (parallel.count>1?'目前查到 '+parallel.count+' 次重疊。':'')+'請先取得老師同意。兩堂課各自簽到或請假，後續由老師協調。':'';
   const preview={...d,parallel,studentNames:names,subjectName:subject?.name,teacherName:teacher?.name,roomName:room?.name,endTime:endTime(d.time,d.duration),plan:p};
   $('confirmationPreview').textContent=buildMessage(preview,row.form);
   $('teacherPreview').textContent=buildMessage(preview,row.form,'teacher',row.id);
   $('teacherRecipient').textContent=teacher?'收件人：'+teacher.name+(teacher.lineIssue?'（'+teacher.lineIssue+'，排課後可補送）':'（老師綁定的 LINE 帳號）'):'請先選擇授課老師。';
   $('confirmSchedule').disabled=!(ready&&activeSlot()?.roomIds.includes(d.roomId)&&subject&&teacher&&room&&p&&d.date&&d.time&&d.studentIds.length===names.length&&d.studentIds.every(Boolean)&&$('scheduleAgreement').checked&&(row.form.preferFreeTrial!==true||$('trialAgreed').checked)&&(d.duration!==30||d.halfHourAcknowledged))||row.status==='closed';
   $('saveScheduleDraft').disabled=loadingSlots||row.status==='closed';
  }
  selections(initial);loadSlots();
  $('reloadSlots').onclick=()=>loadSlots(true);
  host.querySelectorAll('input,select,textarea').forEach(el=>el.addEventListener('input',()=>{
   if(el.id!=='scheduleAgreement')$('scheduleAgreement').checked=false;
   if(!['trialAgreed','scheduleAgreement'].includes(el.id))$('trialAgreed').checked=false;
   if(el.id==='scheduleSubject')selections();
   if(el.id==='scheduleTeacher'||el.id==='scheduleSubject')wanted.roomId='';
   if(el.id==='availabilityFrom')wanted.date=$('availabilityFrom').value;
   if(el.id==='scheduleDate'){wanted.date=el.value;fillTimes(wanted);}
   if(el.id==='scheduleTime'){wanted.time=el.value;selectRoom(wanted.roomId);}
   if(el.id==='scheduleRoom')wanted.roomId=el.value;
   if(['scheduleTeacher','scheduleSubject','availabilityFrom','schedulePlan','scheduleFrequency','scheduleDuration'].includes(el.id)||el.hasAttribute('data-schedule-member'))loadSlots();
   $('scheduleError').textContent='';sync();
  }));
  $('saveScheduleDraft').onclick=()=>act(async()=>{await call('saveScheduleDraft',{id:row.id,version:row.version,draft:draft()});await onSaved('草稿已儲存，尚未排課，也未傳送 LINE。');},'scheduleError');
  $('confirmSchedule').onclick=()=>{
   sync();if($('confirmSchedule').disabled)return;
   const d=draft(),p=chosenPlan(),parallel=selectedParallel();
   if(parallel&&!window.confirm($('parallelWarning').textContent+'\n\n確認老師已同意並排，並依預覽通知報名者和老師嗎？'))return;
   act(async()=>{try{await call('confirmSchedule',{id:row.id,version:row.version,draft:d,parallelApproval:parallel?.key||'',expectedPlan:p,trialArrangementAgreed:$('trialAgreed').checked,expectedMessage:$('confirmationPreview').textContent,expectedTeacherMessage:$('teacherPreview').textContent,confirmedWithStudent:$('scheduleAgreement').checked});}
    catch(error){if(/already-exists/.test(error.code||'')||/已被占用|課表剛剛已更新|暫停開放/.test(error.message||''))await loadSlots(true);throw error;}
    await onSaved('排課已完成，請查看下方報名者與老師各自的通知狀態。');},'scheduleError');
  };
  return {sync};
 }
 window.EnrollmentSchedulingUI={mount,planText};
})();
