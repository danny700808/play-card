const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('teacher-course-portal-v8.js', 'utf8');
function fixture() {
  const calls = [], sheets = [];
  const c = {
    data: { roster: [{ id: 's1', name: '學生甲' }, { id: 's2', name: '學生乙' }] },
    clean: v => String(v || ''), escapeHtml: v => v,
    weekStart: '2026-10-05', token: 'test', availabilityRequestId: 0,
    schedulePlannerViewportSearch: () => calls.push(['schedule-visible-search']),
    planner: null, operationId: () => 'operation-1',
    activateTab: tab => calls.push(['tab', tab]),
    cancelPlanner: () => { c.planner = null; calls.push(['cancel']); },
    allowedSubjects: () => [{ id: 'piano', name: '鋼琴' }],
    studentNamesByIds: () => ['學生甲'],
    showQuick: (title, subtitle, html, context) => sheets.push({ title, context }),
    preferredAddDuration: x => x.durationMinutes || 60,
    closeQuick: () => {}, setProgress: () => {}, setFlowBanner: () => {},
    todayKey: () => '2026-09-17', courseSlotIsPast: () => false,
    subjectNameById: () => '鋼琴', renderWeek: () => calls.push(['render']),
    invoke: async (name, payload) => { calls.push([name, payload]); return { slots: [{ date: '2026-10-05', startTime: '15:00', rooms: [{ id: 'r1' }] }] }; },
    toast: message => { throw Error(message); }
  };
  vm.createContext(c);
  for (const [start, end] of [['  function rosterStudent(', '  function openStudentEdit('], ['  function beginAddFlow(', '  function showPlannerRoomChoices(']]) {
    vm.runInContext(source.slice(source.indexOf(start), source.indexOf(end)), c);
  }
  return { c, calls, sheets };
}
test('roster uses binding management and keeps adding lessons in the calendar', () => {
  assert.match(source, /teacher-roster-binding/);
  assert.match(source, /studentBindings\(\)\.open\(student\)/);
  assert.doesNotMatch(source, /startRosterAdd|teacher-roster-add|＋加一堂課/);
  assert.match(source, /data-quick-action="extra_lesson"/);
  const {c}=fixture();
  assert.equal(c.rosterStudent('missing'),null);
});
test('calendar add flow keeps the selected student and week', () => {
  const { c, sheets } = fixture();
  c.beginAddFlow('extra_lesson',{studentIds:['s1']});
  assert.equal(c.weekStart,'2026-10-05');
  assert.equal(sheets[0].title,'增加一堂課・上課時長');
  assert.equal(sheets[0].context.subjectId,'piano');
  assert.deepEqual(Array.from(sheets[0].context.studentIds),['s1']);
  assert.equal(sheets[0].context.target,null);
  assert.equal(sheets[0].context.action,'extra_lesson');
});
test('subject and duration choices schedule a visible-date search without creating a lesson', async () => {
  const { c, calls, sheets } = fixture(); c.beginAddFlow('extra_lesson',{studentIds:['s1']});
  c.beginAddFlow('extra_lesson', { ...sheets[0].context, subjectId: 'piano' });
  assert.equal(sheets[1].title, '增加一堂課・上課時長');
  await c.searchAddAvailability({ ...sheets[1].context, durationMinutes: 60, durationChosen: true });
  const requests = calls.filter(([name]) => name.startsWith('coursePortal'));
  assert.equal(requests.length, 0, 'wait for viewport to settle before querying');
  assert.equal(calls.filter(([name]) => name === 'schedule-visible-search').length, 1);
  assert.deepEqual(Array.from(c.planner.studentIds), ['s1']);
  assert.equal(c.planner.subjectId, 'piano');
  assert.equal(c.planner.durationMinutes, 60);
  assert.equal(c.planner.operationId, 'operation-1');
});
