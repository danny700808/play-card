(function(global) {
  'use strict';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const money = value => '$' + Number(value || 0).toLocaleString('zh-TW');
  global.CourseHistoryView = { mount(host, options) {
    const mountToken = {};
    host.__courseHistoryMount = mountToken;
    let subject = '', payload = null, request = 0, activeFromDate = '';
    host.innerHTML = `<section class="course-history"><h2>${esc(options.name || '課程紀錄')}</h2><div class="history-controls"><label>學習科目<select data-history-subject aria-label="選擇學習科目"></select><span class="history-single-subject" data-history-single hidden></span></label><button type="button" data-history-toggle>查詢歷史課程</button></div><form data-history-form hidden><p class="history-query-help">歷史課程可查詢自 2026/7/21 起；更早資料請至實體上課證查詢。</p><label class="history-date-label">查詢日期<span class="history-date-box"><input type="date" min="2026-07-21" required aria-label="歷史查詢日期"></span></label><button type="submit">查詢</button></form><p data-history-notice role="status"></p><div data-history-cards></div></section>`;
    const cards = host.querySelector('[data-history-cards]'), notice = host.querySelector('[data-history-notice]');
    const select = host.querySelector('select'), form = host.querySelector('form');
    function card(period) {
      const unitMinutes = global.YouziLessonUnits ? global.YouziLessonUnits.unitMinutes(period) : Number(period.lessonUnitMinutes || 60);
      const rows = payload.lessons.filter(row => row.periodId === period.id);
      const ordinary = rows.filter(row => !row.correction && ['attended', 'checked_in', 'present', 'normal', 'absent'].includes(row.status));
      if(period.passReordered || ordinary.some(row=>row.passRestored)){
        ordinary.sort((a,b)=>a.date.localeCompare(b.date)||String(a.startTime||'').localeCompare(b.startTime||''));
        ordinary.forEach((row,i)=>{if(row.late)ordinary[i]={...row,attendanceRecordedAt:''};});
      }
      const lessons = [];
      rows.filter(row => row.correction).forEach(row => { lessons[row.slotNo - 1] = row; });
      let cursor = 0; ordinary.forEach(row => { while (lessons[cursor]) cursor++; lessons[cursor++] = row; });
      const labels = {attended:'已上課', checked_in:'已上課', present:'已上課', normal:'已上課', absent:'曠課', leave:'請假'};
      let slots = Array.from({length:Math.max(Number(period.lessonCount || 0),lessons.length)},(_,index)=>{
        const row = lessons[index];
        return row ? `<div class="lesson-slot used"><strong>第 ${index+1} 堂</strong><span>${esc(row.date)} ${esc(row.startTime || '')}</span><small>${esc(row.passRestored ? '核對補登' : row.correction ? (row.status === 'correction_pending' ? `原 ${row.originalDate} 簽到作廢・待補登` : `原 ${row.originalDate} 簽到作廢・已補回`) : row.late ? `補簽到｜補 ${row.date} 的課${row.attendanceRecordedAt ? '｜補登 '+row.attendanceRecordedAt.slice(0,10) : ''}` : labels[row.status] || row.status || '上課紀錄')}${row.status === 'absent' ? '・扣一堂' : ''}</small></div>` : `<div class="lesson-slot${index < period.usedCount ? ' used' : ''}"><strong>第 ${index+1} 堂</strong><span>${index < period.usedCount ? '無簽到紀錄' : '未使用'}</span></div>`;
      }).join('');
      if(global.YouziLessonUnits && (unitMinutes===30 || rows.some(row=>global.YouziLessonUnits.units(row)!==1))){
        slots=global.YouziLessonUnits.slots(period,ordinary.concat(rows.filter(row=>row.correction))).map((parts,index)=>{
          const used=parts.reduce((sum,row)=>sum+row.slotUnits,0);
          return `<div class="lesson-slot${used?' used':''}"><strong>第 ${index+1} 格・${unitMinutes}分鐘</strong>${parts.map(row=>`<span class="half-hour-entry">${esc(row.date)} ${esc(row.startTime||'')}<br>${row.slotUnits*unitMinutes}分鐘・${row.status==='absent'?'曠課扣課':row.passRestored?'核對補登':row.late?'補簽到｜補 '+esc(row.date)+' 的課'+(row.attendanceRecordedAt?'｜補登 '+esc(row.attendanceRecordedAt.slice(0,10)):''):row.correction?(row.status==='correction_pending'?'原簽到作廢・待補登':'已補回'):'已上課'}</span>`).join('')}${used<1?`<small>剩餘${(1-used)*unitMinutes}分鐘</small>`:''}</div>`;
        }).join('');
      }

      const paid = period.outstandingAmount <= 0;
      const payments = period.transactions.filter(row => row.type !== 'refund');
      const lastPayment = payments.slice().reverse().find(row => row.date);
      const paymentAction = typeof options.renderPaymentAction === 'function' ? options.renderPaymentAction(period) : '';
      return `<article class="period-card"><div class="period-card-head"><div class="period-card-title"><strong>第 ${period.systemPeriodNo || period.periodNo} 期 · ${esc(period.subjectName || '課程')}${options.showTeacher && period.teacherName ? `｜${esc(period.teacherName)}老師` : ''}</strong><small>已用 ${period.usedCount} / ${period.lessonCount} 格（每格${unitMinutes}分鐘）</small></div><div class="period-payment ${paid ? 'paid' : 'unpaid'}"><div class="period-payment-amount"><span>本期學費</span><strong>${Number(period.expectedAmount).toLocaleString('zh-TW')}</strong><small>實收 ${money(period.paidAmount)}</small></div><div class="period-payment-state"><span class="badge ${paid ? '' : 'danger'}">${paid ? '已繳費' : period.paidAmount > 0 ? '部分繳費' : '尚未繳費'}</span>${!paid ? `<small>尚欠 ${money(period.outstandingAmount)}</small>` : ''}${lastPayment ? `<small>繳費日期：${esc(lastPayment.date)}</small>` : ''}${paymentAction}</div></div></div>${period.partialHistory ? '<p class="history-warning">本期 7/21 之前紀錄未完整承接，請至實體上課證查詢。</p>' : ''}<div class="lesson-slot-grid">${slots}</div></article>`;
    }
    function render() {
      const rows = payload.periods.filter(row => row.subjectId === subject);
      if(options.teacherPass){
        const active=payload;
        const student={id:options.studentId,name:options.name};
        global.StudentClassPass.render(cards,{
          student,readOnly:true,payload:{...payload,periods:rows},preferredSubject:subject,
          onAll:async()=>{
            const all=await options.call('coursePortalLessonHistory',{sessionToken:options.token,
              studentId:student.id,fromDate:active.minDate||'2026-07-21',studentPass:true,includeTuitionPayment:false});
            return host.__courseHistoryMount===mountToken && payload===active ? all : null;
          }
        });
        return;
      }
      rows.sort((a,b) => String(b.startDate || '').localeCompare(String(a.startDate || '')) || Number(b.systemPeriodNo || b.periodNo) - Number(a.systemPeriodNo || a.periodNo));
      cards.innerHTML = rows.map(card).join('') || '<p>此科目目前沒有期別紀錄。</p>';
      if (typeof options.onPeriodsRendered === 'function') options.onPeriodsRendered(rows);
      if (typeof options.onSubjectChange === 'function') options.onSubjectChange(subject);
    }
    async function load(fromDate) {
      const id = ++request;
      notice.textContent = '正在讀取課程紀錄…';
      try {
        const result = await options.call('coursePortalLessonHistory', { sessionToken:options.token, studentId:options.studentId, fromDate:fromDate || '', ...(options.teacherPass?{studentPass:true,includeTuitionPayment:false}:{includeTuitionPayment:options.includeTuitionPayment === true}) });
        if (id !== request || !host.isConnected || host.__courseHistoryMount !== mountToken) return;
        payload = result;
        if (typeof options.onDataLoaded === 'function') options.onDataLoaded(result);
        result.subjects = [...new Map([...(result.subjects || []), ...(options.additionalSubjects || [])].map(row => [row.id, row])).values()];
        if (!result.subjects.some(row => row.id === subject)) subject = (result.subjects[0] || {}).id || '';
        select.innerHTML = result.subjects.map(row => `<option value="${esc(row.id)}">${esc(row.name)}</option>`).join('');
        select.value = subject;
        const single = host.querySelector('[data-history-single]');
        const onlyOne = result.subjects.length === 1;
        select.hidden = onlyOne; single.hidden = !onlyOne;
        single.textContent = onlyOne ? result.subjects[0].name : '';
        activeFromDate = fromDate || '';
        notice.textContent = fromDate ? `從包含 ${fromDate} 的期別顯示到最新一期` : '';
        render();
      } catch(error) {
        if (id === request && host.__courseHistoryMount === mountToken) notice.textContent = error.message || '讀取失敗，請再試一次。';
      }
    }
    select.addEventListener('change', () => { subject = select.value; render(); });
    host.querySelector('[data-history-toggle]').addEventListener('click', () => { form.hidden = !form.hidden; if (form.hidden && activeFromDate) load(''); });
    form.addEventListener('submit', event => { event.preventDefault(); const day = form.querySelector('input').value; if (!day) {notice.textContent = '請先選擇查詢日期。';return;} if (day < '2026-07-21') { notice.textContent = '新系統未承接此日期之前的資料，請至實體上課證查詢。'; return; } load(day); });
    // Use our explicit message instead of the browser's generic minimum-date error.
    form.noValidate = true;
    load('');
  } };
})(window);
