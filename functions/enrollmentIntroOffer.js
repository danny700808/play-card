'use strict';

// The three periods used by both the course calendar and enrollment review.
function introOfferPlans(subjectId, plans, firstId = 'intro-gift-' + subjectId) {
  const gift = {id:firstId, name:'首堂贈課', amount:0, lessonCount:1, splitType:'none', splitValue:0};
  if (firstId !== 'intro-gift-' + subjectId) return [gift];
  const paidPlan = ratio => {
    const match = plans.find(p => Number(p.amount) === 2800 && Number(p.lessonCount) === 4 &&
      p.splitType === 'ratio' && [ratio, Math.round(ratio * 100)].includes(Number(p.splitValue)) &&
      !/專職|正職/.test(p.name || '') && !Number(p.expiryDays) && p.leaveNoDeduct !== false);
    return match || {id:'intro-paid-' + Math.round(ratio * 100) + '-' + subjectId,
      name:ratio === 0.7 ? '外聘七三' : '外聘六四', amount:2800, lessonCount:4, splitType:'ratio', splitValue:ratio};
  };
  return [gift, paidPlan(0.7), paidPlan(0.6)];
}
module.exports = {introOfferPlans};
