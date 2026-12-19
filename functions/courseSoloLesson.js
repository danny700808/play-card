'use strict';

// A pair is one billing identity. Never infer membership from a name separator
// or collapse two separately billed students into a shared period.
function members(profile) {
  const ids = profile?.memberIds, names = profile?.memberNames;
  if (!Array.isArray(ids) || ids.length !== 2 || new Set(ids).size !== 2 ||
      !Array.isArray(names) || names.length !== 2 ||
      ![...ids, ...names].every(v => typeof v === 'string' && v.trim())) return [];
  return ids.map((id, index) => ({ id, name: names[index].trim() }));
}

function base(p) {
  if (p.soloBaseExpectedAmount == null) return p;
  return { ...p, expectedAmount:p.soloBaseExpectedAmount, discount:p.soloBaseDiscount,
    discountType:p.soloBaseDiscountType };
}

function validate(input, event, rows, originalNet, fail) {
  const member = event.soloMembers?.find(m => m.id === input?.memberId);
  if (!member || event.soloMembers.length !== 2 || event.studentIds?.length !== 1 ||
      event.specialLesson || ['trial','rental','teacher_gift'].includes(event.type) ||
      event.portalAction === 'teacher_gift') fail('僅限共用一期的雙人付費課，請確認上課學生。');
  if (!Number.isSafeInteger(input.amount) || input.amount < 1 || input.amount > 999999)
    fail('請輸入本堂應收學費，限 1 至 999,999 元整數。');
  const r = rows[0];
  if (rows.length !== 1 || r.studentId !== event.studentIds[0] || r.lessonUnits !== 1 ||
      !Number.isFinite(originalNet) || originalNet <= 0)
    fail('本堂須使用一個共用的付費期別並計一堂。');
  return { memberId:member.id, memberName:member.name, amount:input.amount,
    originalAmount:Math.round(originalNet / 4) };
}

// Persist a replacement price, not a discount on the entire plan. Credits are
// not receipts: carry them to the next period without changing recorded cash.
function reprice(period, lessons, credit, { gross, net, paid, discount, discountType }, fail) {
  const diff = lessons.reduce((sum,l) => sum + l.amount - l.originalAmount, 0);
  const total = net + diff - credit;
  if (lessons.length > 4 || !Number.isSafeInteger(total) || total <= 0)
    fail('本期金額或折抵超出可計費範圍，請由櫃檯核對。');
  const adjusted = lessons.length > 0 || credit > 0;
  const unrelated = period.soloBaseOverpayment ?? Math.max(0,paid-net);
  const carried = Math.max(0,paid-total-unrelated);
  return {
    soloBaseExpectedAmount:gross, soloBaseNetAmount:net, soloBaseDiscount:discount,
    soloBaseDiscountType:discountType, soloLessons:lessons,
    soloCreditApplied:credit,
    soloCredit:carried, soloBaseOverpayment:unrelated,
    expectedAmount:adjusted ? total : gross, discount:adjusted ? 0 : discount,
    discountType:adjusted ? 'amount' : discountType
  };
}

function publicFields(period) {
  if (period.soloBaseExpectedAmount == null) return {};
  return { soloLessons:(period.soloLessons || []).map(({date,memberId,memberName,amount,originalAmount}) =>
    ({date,memberId,memberName,amount,originalAmount})), soloCredit:period.soloCredit || 0,
    soloCreditForwarded:period.soloCreditForwarded===true,
    soloCreditApplied:period.soloCreditApplied || 0, soloBaseNetAmount:period.soloBaseNetAmount };
}

module.exports = { members, base, validate, reprice, publicFields };
