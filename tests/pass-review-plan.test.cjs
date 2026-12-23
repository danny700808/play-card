'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {project} = require('../pass-review-plan');
const through = '2026-06-30';
const term = (periodNo, date, amount = 3000) => ({
  id:'p'+periodNo,periodNo,expectedAmount:amount,paidAmount:date ? amount : 0,
  outstandingAmount:date ? 0 : amount,transactions:date ? [{date,amount}] : []
});
const make = () => [term(2,'2026-03-01',2800),term(3,'2026-04-01'),term(4)];
const report = (periods = make(), dates = ['2026-03-25'], unknown = 0) =>
  project(periods,{dates,unknown,through});
const unlocated = '已繳・日期不詳';

test('inserts between dates in period order, retains the next payment and does not mutate input', () => {
  const rows = make().reverse(), before = structuredClone(rows);
  assert.deepEqual(report(rows),{errors:[],warnings:[],changes:[
    {id:'p3',number:3,amount:3000,before:'2026-04-01',after:'2026-03-25'},
    {id:'p4',number:4,amount:3000,before:'未繳',after:'2026-04-01'}
  ]});
  assert.deepEqual(rows,before);
});

test('undated payments go first without fabricated dates or moving prices', () => {
  const rows = make().concat(term(5),term(6),term(7));
  const dates = ['2026-04-25','2026-03-25'];
  const result = report(rows,dates,2);
  assert.deepEqual(result.changes.map(c=>c.after),
    [unlocated,unlocated,'2026-03-01','2026-03-25','2026-04-01','2026-04-25']);
  assert.deepEqual(result.changes.map(c=>c.amount),[2800,3000,3000,3000,3000,3000]);
  assert.equal(dates[0],'2026-04-25');
});

test('only uses a gap after the preceding payment and stops at the first opening', () => {
  const rows = [term(1),term(2,'2026-03-01'),term(3),term(4,'2026-04-01'),term(5)];
  assert.deepEqual(report(rows).changes.map(c=>c.number),[3]);
  assert.deepEqual(report(rows,['2026-04-25']).changes.map(c=>c.number),[5]);
  assert.deepEqual(report(rows.slice(0,4),['2026-04-25']).changes,[]);
  assert.deepEqual(project([]),{changes:[],warnings:[],errors:[]});
});

test('uncertain cases warn for manual review without a partial proposal', () => {
  const rows = make();
  for(const result of [
    report(rows,['2026-03-01']),report(rows,['2026-02-28','2026-03-25']),report([]),
    report([term(1),term(3)]),report([term(1),term(1)]),
    report([{...term(1),teacherId:'other'},term(2)]),
    report([{...term(1),paidAmount:100,outstandingAmount:2900}]),
    report([{...term(1),paymentState:'onsite_pending'}]),
    report([{...term(1),transactions:[{type:'refund'}]}]),
    report([{...rows[0],transactions:[]},term(3)]),
    report([term(1,'2026-04-01'),term(2,'2026-03-01'),term(3)])
  ]) {
    assert.ok(result.warnings.length);
    assert.deepEqual(result.errors,[]);
    assert.deepEqual(result.changes,[]);
  }
});
test('rejects invalid input, repeated input and future dates', () => {
  for (const result of [report(make(),['2026-02-29']),report(make(),['2026-07-01']),
    report(make(),['2026-03-25','2026-03-25']),report(make(),[],3)]) {
    assert.ok(result.errors.length);
    assert.deepEqual(result.changes,[]);
  }
});
