// Keep the review window and read-only presentation separate from the family portal.
(function (global) {
  'use strict';

  const signed = new Set(['attended', 'present', 'checked_in', 'normal']);
  const subjectKey = row => String(row.subjectId || 'name:' + (row.subjectName || ''));

  function render(host, {student, history}) {
    host.replaceChildren();
    if (!global.StudentClassPass?.render || !global.YouziLessonUnits?.slots) {
      throw Error('上課證載入失敗，請重新整理。');
    }
    if (!student?.id || !Array.isArray(history?.periods) || !Array.isArray(history.lessons)) {
      throw Error('上課證資料不完整，請重新讀取。');
    }
    const doc = host.ownerDocument;
    const owned = row => !row.studentId || row.studentId === student.id;
    const within = day => day && (!history.reviewFrom || day >= history.reviewFrom) &&
      (!history.reviewThrough || day <= history.reviewThrough);
    // Only an approved card entry (or its manager preview) can precede the
    // review window. Regular older attendance remains outside this view.
    const onCard = row => within(row.date) || (row.passRestored === true && row.date &&
      (!history.reviewThrough || row.date <= history.reviewThrough));
    const groups = new Map();
    for (const period of history.periods.filter(owned)) {
      const subjectId = subjectKey(period);
      if (!groups.has(subjectId)) groups.set(subjectId, []);
      groups.get(subjectId).push({
        ...period, subjectId,
        transactions: (period.transactions || []).filter(t => onCard(t) && t.active !== false &&
          t.type !== 'refund' && (!t.status || t.status === 'confirmed')),
        soloLessons: (period.soloLessons || []).filter(l => within(l.date))
      });
    }
    const lessons = history.lessons.filter(l => owned(l) && onCard(l) && l.active !== false);
    const view = doc.createDocumentFragment();
    for (const [subjectId, periods] of groups) {
      // Only move the printed ledger into the dialog. The family subject picker,
      // expandable payment records and their handlers never enter the live page.
      const staging = doc.createElement('div');
      global.StudentClassPass.render(staging, {
        student, payload: {periods, lessons}, preferredSubject: subjectId, readOnly: true
      });
      const ledger = staging.querySelector('.yc-ledger');
      const terms = ledger?.querySelectorAll('.yc-term');
      if (terms?.length !== periods.length) throw Error('上課證期別顯示不完整，請重新讀取。');
      const byId = new Map(periods.map(p => [String(p.id), p]));
      for (const table of terms) {
        const period = byId.get(table.dataset.periodId);
        const paid = table.querySelector('.yc-paid');
        const mark = table.querySelector('.yc-mark');
        // The family pass shows just the last date of a settled term. A paper
        // stamp can also reflect an instalment, including on a partly paid term.
        if (period.paidAmount > 0 && period.transactions.length &&
            (period.transactions.length > 1 || !paid.querySelector('time'))) {
          paid.replaceChildren();
          for (const date of period.transactions.map(t => t.date).sort()) {
            if (paid.childElementCount) paid.append(doc.createElement('br'));
            paid.append(time(doc, date));
          }
        }
        if (period.passPaymentPending) mark.textContent = '補登待確認';
        else if (period.paymentState === 'pending_review' && period.outstandingAmount>0) mark.textContent = '匯款待確認';
        else if (period.paymentState === 'checkout_pending') mark.textContent = '收費待確認';
      }
      view.append(ledger);
    }

    const other = (history.otherLessons || []).filter(l => owned(l) && within(l.date) &&
      l.active !== false && l.deducted !== false && signed.has(l.status))
      .sort((a,b) => a.date.localeCompare(b.date));
    if (other.length) {
      const note = doc.createElement('div');
      note.className = 'pass-info';
      note.append('未連結期別的簽到');
      for (const lesson of other) {
        const subject = lesson.subjectName || history.subjects?.find(s => s.id === lesson.subjectId)?.name;
        note.append(doc.createElement('br'), subject ? subject + '　' : '', time(doc, lesson.date),
          lesson.late ? ' 補簽到' : '');
      }
      view.append(note);
    }
    if (!view.childElementCount) {
      const empty = doc.createElement('p');
      empty.className = 'pass-info';
      empty.textContent = '近半年沒有上課證紀錄。';
      view.append(empty);
    }
    host.append(view);
  }

  function time(doc, date) {
    const node = doc.createElement('time');
    node.dateTime = date;
    node.textContent = date.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, '$1年$2月$3日');
    return node;
  }

  global.PassReviewCard = Object.freeze({render});
})(window);
