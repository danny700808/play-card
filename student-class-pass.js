(function (root) {
  'use strict';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, ch =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[ch]);
  const money = value => 'NT$' + Number(value || 0).toLocaleString('zh-TW');
  const columns = '<colgroup><col><col><col></colgroup>';
  function day(value) {
    const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(value || '');
    if (!match) return '';
    const [, y, m, d] = match;
    return `<time datetime="${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}">${y}年${+m}月${+d}日</time>`;
  }
  const yuan = value => Number(value).toLocaleString('zh-TW') + ' 元';
  const soloLabel = lesson => `僅${escape(lesson.memberName)}上課`;
  function soloDetails(period, request, numberedLessons) {
    const lessons = numberedLessons?.length ? numberedLessons : period.soloLessons || [];
    const credit = Number(period?.soloCredit || 0);
    const applied = Number(period?.soloCreditApplied || request?.soloCreditApplied || 0);
    if (!lessons.length && !credit && !applied) return '';
    const lines = lessons.map(lesson => {
      const date = /^\d{4}[-/](\d{1,2})[-/](\d{1,2})/.exec(lesson.date);
      const when = numberedLessons && lesson.no ? `第 ${Number(lesson.no)} 堂` : date ? `${+date[1]} 月 ${+date[2]} 日` : '';
      return `${when}單人上課，學費 ${yuan(lesson.amount)}${numberedLessons?'。':''}`;
    });
    if (applied > 0) lines.push(`已折抵前期 ${yuan(applied)}`);
    if (numberedLessons) lines.push(`<strong>本期合計 ${yuan(period.expectedAmount)}</strong>`);
    const paid = Number(period.paidAmount || 0), due = Number(period.outstandingAmount || 0);
    if (credit > 0) lines.push(`多繳 ${yuan(credit)}${period.soloCreditForwarded?'，已轉至下期折抵':'，可折抵下期'}`);
    else if (paid > 0 && due > 0) lines.push(`尚需補繳 ${yuan(due)}`);
    return `<div class="yc-solo-details">${lines.map(line=>`<div>${line}</div>`).join('')}</div>`;
  }
  function slots(period, rows, numberedLessons) {
    const units = root.YouziLessonUnits;
    const count = Math.max(1, Number(period.lessonCount) || 4);
    const parts = Array.from({length:count}, () => []);
    const valid = rows.filter(r => r.periodId === period.id &&
      (r.correction || (r.deducted !== false && ['attended','present','checked_in','normal','absent'].includes(r.status))));
    // Keep corrections in their original slots, even when the replacement was signed later.
    const reserved = new Set();
    for (const r of valid.filter(r => r.correction && r.slotNo)) {
      let start = Number(r.slotNo)-1;
      for (let n = units.units(r); n > 0 && start < count; n--, start++) {
        if (!parts[start]) continue;
        reserved.add(start);
        parts[start].push({...r,slotUnits:Math.min(1,n)});
      }
    }
    // Keep fixed make-up slots; on a reconciled card sort the other rows by
    // lesson date, even when a late check-in was entered on a different day.
    let rest = valid.filter(r => !(r.correction && r.slotNo));
    if (period.passReordered || rest.some(r => r.passRestored)) {
      rest = rest.map(r => r.late ? {...r, attendanceRecordedAt:''} : r);
    }
    const ordinary = units.slots({...period,lessonCount:count-reserved.size,
      usedCount:Math.max(0,Number(period.usedCount||0) - valid.filter(r=>r.correction && r.slotNo && r.deducted!==false).reduce((sum,r)=>sum+units.units(r),0))},rest);
    let cursor = 0;
    return parts.map((fixed, index) => {
      const entries = (fixed.length ? fixed : ordinary[cursor++] || []).filter(r => r.status !== 'correction_pending' && r.date);
      const solo = entries.some(r => r.soloLesson);
      const dates = entries.map(r => {
        if (!r.soloLesson) return day(r.date);
        numberedLessons.push({no:index+1, amount:r.soloLesson.amount});
        return `${day(r.date)}<span class="yc-solo-note">${soloLabel(r.soloLesson)}</span>`;
      }).join('<br>');
      const correctionDue=(fixed||[]).some(r=>r.status==='correction_pending');
      const labels = entries.map(r => {
        const status = r.passRestored ? '核對補登' : r.status === 'absent' ? '曠課' : r.late ? '補簽到' : '簽到';
        const fraction = r.slotUnits < 1 ? ' ' + Math.round(r.slotUnits*units.unitMinutes(period))+'分' : '';
        return status + fraction;
      }).join('<br>');
      return `<tr${solo?' class="yc-solo"':''}><th scope="row">${index+1}</th><td class="yc-day">${dates}</td><td class="yc-sig">${labels || (correctionDue?'待補登':'')}</td></tr>`;
    }).join('');
  }
  function periodNumber(p) { return Number(p.systemPeriodNo || p.periodNo) || 1; }
  function displayOrder(a,b){
    // The family ledger may span both old and restarted system period numbers.
    if(a.familyOrder||b.familyOrder)return (a.familyOrder||0)-(b.familyOrder||0);
    return periodNumber(a)-periodNumber(b)||String(a.startDate||'').localeCompare(String(b.startDate||''));
  }
  function paymentDay(period) {
    const dates=(period.transactions||[]).filter(tx=>tx.type!=='refund' && tx.date && tx.active!==false &&
      (!tx.status||tx.status==='confirmed')).map(tx=>tx.date).sort();
    return period.passEarlierPayment?'較早繳費':day(dates.at(-1));
  }
  function term(period, rows, request, readOnly) {
    const num = periodNumber(period);
    const due = Number(period.outstandingAmount);
    const paid = due === 0 && Number(period.paidAmount)>0;
    const date = paid || (period.familyOrder && Number(period.paidAmount)>0) ? paymentDay(period) : '';
    let mark = '';
    if (paid) mark = '<img class="yc-img" alt="已收費" src="student-fee-mark.png">';
    else if (period.passOfficeReview) mark = '<span class="yc-pending">待教室核帳</span>';
    else if (due > 0) {
      const label = Number(period.paidAmount)>0 ? '部分繳費' : '未繳費';
      if (request?.status === 'pending_review') mark = '<span class="yc-pending">待確認</span>';
      else if (request?.status === 'onsite_pending') mark = '待現場繳費';
      else if (!readOnly && request && ['payment_due','needs_resubmission'].includes(request.status)) {
        const action = request.status === 'needs_resubmission' ? '重新回報' : '馬上繳費';
        mark = `<button class="yc-due yc-pay-now" type="button" data-pay-tuition="${escape(request.id)}" aria-label="第 ${num} 期，${label}，${action}"><span>${label}</span><b>${action}</b></button>`;
      } else mark = `<span class="yc-due">${label}</span>`;
    } else if (due === 0 && Number(period.expectedAmount)===0) mark = period.freeTrial && !readOnly ? '免費體驗' : '免繳費';
    const count=Math.max(1,Number(period.lessonCount)||4);
    const used=Math.round((Number(period.usedCount)||0)*100)/100;
    const numberedLessons=[];
    const body=slots(period,rows,numberedLessons);
    const adjustment=Number(period.passEarlierLessons||0);
    const details=soloDetails(period,request,numberedLessons)+(adjustment?
      '<div>較早的紀錄已核對，已用堂數'+(adjustment>0?'補計':'扣回')+Math.abs(adjustment)+' 堂（日期不詳）</div>':'');
    return `<table class="yc-term" data-period-id="${escape(period.id)}" aria-label="第 ${num} 期上課紀錄">${columns}
      <thead class="yc-paybox"><tr><th class="yc-id" rowspan="2">第 ${num} 期<small class="yc-progress">已用 ${used}/${count} 堂</small></th><th scope="col">收費日期</th><th scope="col">收費章</th></tr>
      <tr class="yc-values"><td class="yc-paid">${date}</td><td class="yc-mark">${mark}</td></tr>
      <tr class="yc-lessons"><th scope="col">堂次</th><th scope="col">上課日期</th><th scope="col">老師簽到</th></tr></thead>
      <tbody>${body}</tbody>${details?`<tfoot><tr><td colspan="3">${details}</td></tr></tfoot>`:''}</table>`;
  }
  function render(host, {student, payload, requests=[], onSelect=()=>{}, preferredSubject, onAll, readOnly=false}) {
    if(readOnly) requests=(payload.periods||[]).filter(p=>(!p.studentId || p.studentId===student.id) && p.paymentState)
      .map(p=>({studentId:student.id,subjectId:p.subjectId,targetPeriodId:p.id,status:p.paymentState}));
    const periods = (payload.periods || []).filter(p => !p.studentId || p.studentId === student.id);
    const freeLessons = readOnly ? [] : (payload.freeTrialLessons || []).filter(r=>r.studentId===student.id);
    const subjects = new Map();
    for (const item of [...periods, ...requests, ...freeLessons]) {
      if (!subjects.has(item.subjectId) || subjects.get(item.subjectId)==='課程') {
        subjects.set(item.subjectId,item.subjectName || '課程');
      }
    }
    const choices = Array.from(subjects, ([id,name]) => `<option value="${escape(id)}">${escape(name)}</option>`);
    host.innerHTML = `<div class="pass-filter" ${choices.length<2?'hidden':''}><label for="passSubject">切換科目</label><select id="passSubject">${choices.join('')}</select></div>
      <div class="yc-ledger"></div><div class="pass-actions"></div>`;
    const select = host.querySelector('select');
    if (subjects.has(preferredSubject)) select.value = preferredSubject;
    function draw(){
      const id = select.value;
      onSelect(id);
      const own = requests.filter(r=>r.studentId===student.id && r.subjectId===id);
      const list = periods.filter(p => p.subjectId===id).sort(displayOrder);
      const trials = freeLessons.filter(r=>r.subjectId===id);
      const ledger = host.querySelector('.yc-ledger');
      ledger.innerHTML = `<table class="yc-info" aria-label="學生資料">${columns}
        <thead><tr><th scope="col">姓名</th><th scope="col">課程項目</th><th scope="col">備註</th></tr></thead>
        <tbody><tr><td>${escape(student.name)}</td><td>${escape(subjects.get(id))}</td><td></td></tr></tbody></table>` +
        list.map(p => term(p,payload.lessons||[],own.find(r=>r.targetPeriodId===p.id),readOnly)).join('') +
        trials.map(r=>`<p class="pass-info yc-trial"><strong>免費體驗</strong>　${escape(r.date)} ${escape(r.startTime)}　已簽到</p>`).join('') +
        (!list.length && !trials.length ? '<p class="pass-info">目前尚無上課證紀錄</p>' : '');
      const next = readOnly ? [] : own.filter(r=>!r.targetPeriodId && !list.some(p=>Number(p.periodNo)===Number(r.nextPeriodNo)));
      const actions = host.querySelector('.pass-actions');
      actions.innerHTML = next.map(r => {
        if (r.prepaySourceId) {
          if (r.status==='pending_review' || r.status==='onsite_pending') return '<p class="pass-info">預繳 '+Number(r.prepayCount)+' 期 · 待確認</p>';
          if (r.status!=='needs_resubmission' && own.some(item=>item.targetPeriodId && ['payment_due','needs_resubmission'].includes(item.status))) return '';
          const openBalance=requests.filter(item=>item.studentId===student.id && item.targetPeriodId);
          if (openBalance.length && !own.some(item=>item.targetPeriodId && ['payment_due','needs_resubmission'].includes(item.status))) {
            const reason=openBalance.some(item=>['pending_review','onsite_pending'].includes(item.status))?'待前筆入帳':'其他科目未繳';
            return '<button type="button" class="btn soft" disabled style="opacity:.5;cursor:not-allowed">預繳學費（'+reason+'）</button>';
          }
          const credit = r.soloCreditApplied>0 && r.status!=='needs_resubmission';
          return '<button type="button" class="btn soft'+(credit?' yc-solo-prepay':'')+'" data-pay-tuition="'+escape(r.id)+'">'+
            (r.status==='needs_resubmission'?'重新回報預繳':credit?'預繳下期（折抵後 '+money(r.remainingAmount??r.expectedAmount-r.soloCreditApplied)+'）':'預繳學費')+'</button>';
        }
        const title = r.status==='pending_review' ? '待確認' : r.status==='onsite_pending' ? '待現場繳費' : '';
        return title ? `<p class="pass-info">下一期學費 · ${title}</p>` :
          `<button class="btn primary" type="button" data-pay-tuition="${escape(r.id)}">${r.status==='needs_resubmission'?'重新回報':'預繳下一期'}　${money(r.remainingAmount??r.expectedAmount)}</button>`;
      }).join('') + (list.length ? '<details class="pass-records"><summary>繳費紀錄</summary><div></div></details>' : '');
      const details = actions.querySelector('details');
      if (details) details.addEventListener('toggle',async()=>{
        if(!details.open) return;
        const area = details.querySelector('div');
        area.textContent='正在讀取繳費紀錄…';
        try {
          const all = await onAll();
          if (!details.isConnected || !all) return;
          const lines = all.periods.filter(p=>(!p.studentId || p.studentId===student.id) && p.subjectId===id);
          if(lines.some(p=>p.familyOrder))lines.sort(displayOrder);
          area.innerHTML = lines.map(p => {
            const due=Number(p.outstandingAmount);
            const paid=Number(p.paidAmount)>0;
            const pending=p.paymentState==='pending_review' || own.some(r=>r.targetPeriodId===p.id && r.status==='pending_review');
            const label=p.passOfficeReview?'待教室核帳':due===0 && Number(p.expectedAmount)===0?(p.freeTrial&&!readOnly?'免費體驗':'免繳'):
              due===0 && paid?'已繳清':pending?'待確認':paid?'未繳清':'未繳';
            const style=due===0?'':pending?'fee-wait':'fee-open';
            return `<section class="fee-history"><strong>第 ${periodNumber(p)} 期　學費 ${money(p.expectedAmount)}</strong>
              <b class="${style}">${label}</b><small>${paid && due>0?'最近繳費日期':'繳費日期'}　${paid?paymentDay(p)||'—':'—'}</small>
              ${soloDetails(p,own.find(r=>r.targetPeriodId===p.id))}</section>`;
          }).join('') || '目前沒有繳費紀錄。';
        } catch(error) { area.textContent=error.message || '讀取失敗，請重新開啟。'; }
      });
    }
    select.addEventListener('change',draw);
    draw();
  }
  root.StudentClassPass = {render,soloLabel,soloDetails};
})(window);
