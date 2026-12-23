(function (global) {
  'use strict';
  const unknownDate = '已繳・日期不詳';
  const unpaid = '未繳';
  const validDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    d >= '1900-01-01' && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d;

  // Read-only proposal. An ambiguous insertion invalidates the entire projection,
  // but a teacher can still report the discrepancy for a manual review.
  function project(periods, {dates = [], unknown = 0, through} = {}) {
    const result = {changes:[],warnings:[],errors:[]};
    const manual = reason => {
      result.warnings.push(reason + '，請由教室人工核對。');
      return result;
    };
    if (!dates.length && unknown === 0) return result;
    if (![0,1,2].includes(unknown)) result.errors.push('日期不詳的繳費次數請選擇 0 至 2 次。');
    if (dates.some(d => !validDate(d))) result.errors.push('請填寫完整的繳費日期。');
    else if (dates.some(d => d > through)) result.errors.push('繳費日期不能晚於核對日。');
    if (new Set(dates).size !== dates.length) result.errors.push('繳費日期重複，請確認後再送出。');
    if (result.errors.length) return result;
    if (!validDate(through) || !periods.length) return manual('缺少核對日或可比對的期別');
    if (['studentId','subjectId','teacherId'].some(k => new Set(periods.map(p => p[k])).size > 1))
      return manual('涉及不同學生、老師或科目');

    const terms = periods.map(p => ({p,number:Number(p.systemPeriodNo || p.periodNo)}))
      .sort((a,b) => a.number - b.number);
    const ids = new Set(), before = [];
    let lastDate = '';
    for (const [i,{p,number}] of terms.entries()) {
      if (!p.id || ids.has(p.id) || !Number.isInteger(number) || number <= 0 ||
          number !== terms[0].number + i) return manual('期別不完整或重複');
      ids.add(p.id);
      const label = '第 ' + number + ' 期';
      const receipts = (p.transactions || []).filter(t => t.active !== false);
      if (p.passPaymentPending || ['pending_review','onsite_pending','checkout_pending'].includes(p.paymentState) ||
          receipts.some(t => t.status && t.status !== 'confirmed')) return manual(label + '另有待確認的款項');
      if (receipts.some(t => t.type === 'refund' || t.amount < 0)) return manual(label + '有退費紀錄');
      const {expectedAmount:amount, paidAmount:paid, outstandingAmount:due} = p;
      if (paid > 0 && due > 0) return manual(label + '僅部分繳費');
      if (!Number.isFinite(amount) || amount <= 0 || !((paid === amount && due === 0) || (paid === 0 && due === amount)))
        return manual(label + '金額尚待確認');
      if (receipts.length !== (paid ? 1 : 0)) return manual(label + '的收費日期或筆數尚待確認');
      if (paid) {
        const {date,amount:recorded} = receipts[0];
        if (recorded != null && recorded !== amount) return manual(label + '收費金額不一致');
        if (!validDate(date) || date > through || date <= lastDate) return manual(label + '的繳費日期不明或順序異常');
        if (dates.includes(date)) return manual(date.replaceAll('-','/') + ' 已有繳費紀錄');
        lastDate = date;
      }
      before.push(paid ? lastDate : unpaid);
    }

    // Shift dates only, stopping at the first empty period after the preceding
    // payment. Earlier gaps and every period's original price stay in place.
    const after = before.slice();
    let at = 0;
    for (const stamp of [...Array(unknown).fill(unknownDate), ...dates.slice().sort()]) {
      if (stamp !== unknownDate) {
        for (let i = at; i < after.length; i++) {
          if (after[i] !== unpaid && after[i] < stamp) at = i + 1;
        }
      }
      const empty = after.indexOf(unpaid, at);
      if (empty === -1) return manual('可順延的未繳期別不足');
      after.copyWithin(at + 1, at, empty);
      after[at++] = stamp;
    }
    terms.forEach(({p,number}, i) => {
      if (before[i] !== after[i]) result.changes.push({id:p.id,number,amount:p.expectedAmount,before:before[i],after:after[i]});
    });
    return result;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = {project};
  else global.PassReviewPlan = {project,unknownDate};
})(typeof window === 'undefined' ? null : window);
