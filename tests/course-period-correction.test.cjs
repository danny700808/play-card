'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { cents, validateTransaction } = require('../functions/courseTuitionLedger');
const source = fs.readFileSync(path.join(__dirname, '../functions/coursePortal.js'), 'utf8');
function extract(name) {
  const start = source.search(new RegExp('^(?:async )?function '+name+'\\(', 'm'));
  assert(start >= 0, name);
  const end = source.indexOf('\n}', start) + 2;
  return source.slice(start, end);
}
function fixture() {
  let records = new Map();
  let queue = Promise.resolve();
  let failCreate = false;
  const readField = (row, field) => field.split('.').reduce((v, key) => v && v[key], row);
  const snapshot = (key, data) => ({ id: key.split('/').at(-1), exists: data !== undefined, data: () => structuredClone(data) });
  const collection = name => ({
    doc: id => ({ key: name+'/'+id }),
    where: (field, op, value) => ({ name, field, op, value })
  });
  const db = {
    collection,
    runTransaction(work) {
      const run = queue.then(async () => {
        const staged = structuredClone(records);
        let writesStarted = false;
        const tx = {
          async get(ref) {
            assert.equal(writesStarted, false, 'Firestore requires every read before the first write');
            if (ref.key) return snapshot(ref.key, staged.get(ref.key));
            const docs = [...staged].filter(([key, row]) => key.startsWith(ref.name+'/') && (ref.op === 'in' ? ref.value.includes(readField(row, ref.field)) : ref.op === 'array-contains' ? readField(row,ref.field)?.includes(ref.value) : readField(row, ref.field) === ref.value)).map(([key, row]) => snapshot(key, row));
            return { docs };
          },
          set(ref, row, options) { writesStarted = true; staged.set(ref.key, options && options.merge ? { ...staged.get(ref.key), ...structuredClone(row) } : structuredClone(row)); },
          create(ref, row) { writesStarted = true; if (failCreate || staged.has(ref.key)) throw Error('create failed'); staged.set(ref.key, structuredClone(row)); }
        };
        const result = await work(tx);
        records = staged;
        return result;
      });
      queue = run.catch(() => {});
      return run;
    }
  };
  const context = {
    timeOperationStage:(_name,work)=>work(), db, cents, validateTransaction, Map, Set, Date, Object, Array, Number, Math, readCourseGroups: async () => [],
    hash:value=>require('node:crypto').createHash('sha256').update(value).digest('hex'), randomToken:()=> 'random', eventDate:row=>row.date, eventTeacherId:row=>row.teacherId, eventStudentIds:row=>row.studentIds||[row.studentId], normalizeScheduleStatus:value=>value,
    teacherAttendanceEvent:async(session,data)=>({...data,event:{id:data.sourceEventId,sourceId:data.sourceEventId,fixedCourseId:data.sourceCourseId,studentIds:['student1'],teacherId:session.teacherId,date:data.sourceDate,startTime:'19:00',endTime:'20:00',roomId:'room',subjectId:'drums'}}),
    clean: value => String(value ?? '').trim(), dateKey: value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : '',
    sourceId: row => row && (row.id || row.__id) || '', jsonValue: value => value,
    HttpsError: class extends Error { constructor(code, message) { super(message); this.code = code; } },
    MIRROR: { tuitionPeriods: 'mirror', attendance:'mirrorAttendance' }, ATTENDANCE_RECORDS:'attendance', ATTENDANCE_PAYROLL:'payroll', ATTENDANCE_CANCELLATIONS:'cancellations', TUITION_PAYMENT_REQUESTS:'requests', TUITION_PERIODS: 'periods', TUITION_TRANSACTIONS: 'transactions', TUITION_RECEIPTS:'receipts', nowText:()=> '2026-09-18',
    FieldValue: { serverTimestamp: () => 'server-time' },
    scheduleVersionRef: () => collection('runtime').doc('version'),
    assertScheduleWritable: value => { if (value.exists && value.data().writesBlocked) throw Error('blocked'); },
    mirrorRows: async () => [{ id: 'student1' }]
  };
  vm.createContext(context);
  for (const name of ['attendanceLessonUnits','attendanceAllocations','attendanceRowsMatch','mergePortalAttendanceRows','attendanceLineage','attendanceOperationId','attendanceLessonLockId','attendanceChangePayload','tuitionPeriodReversalWrites','firstFiniteNumber','transactionAmount','tuitionBasePaidAmount','mergePortalTuitionRows','prepareTuitionTransactionChange','adminManageTuitionPeriod','adminSaveTuitionPeriods','adminRecordTuitionTransaction']) vm.runInContext(extract(name), context);
  return { context, put: (key, value) => records.set(key, value), get: key => records.get(key), rows: prefix => [...records].filter(([key]) => key.startsWith(prefix+'/')), fail: () => { failCreate = true; } };
}

const base={id:'p1',studentId:'student1',subjectId:'drums',periodNo:28,lessonCount:4,expectedAmount:2800,paidAmount:2800,transactions:[{id:'pay1',type:'payment',date:'2026-09-18',amount:2800,method:'現金'}]};
function seeded(){const f=fixture();f.put('mirror/m1',{source:structuredClone(base)});f.put('transactions/pay1',{...base.transactions[0],periodId:'p1',studentId:'student1',active:true,status:'confirmed'});f.put('receipts/r1',{periodId:'p1',transactionId:'pay1',transactionIndex:0,status:'issued',active:true,imageUrl:'https://example.com/r.png'});return f;}
test('delete paid historical period atomically voids money and receipt and cannot resurrect from mirror',async()=>{const f=seeded();await f.context.adminSaveTuitionPeriods({action:'delete-period',periodId:'p1',operationId:'del1'});assert.equal(f.get('periods/p1').active,false);assert.equal(f.get('transactions/pay1').status,'voided');assert.equal(f.get('receipts/r1').status,'voided');assert.equal(f.get('coursePortalTuitionCorrections/del1').before.paidAmount,2800);assert.equal(f.context.mergePortalTuitionRows([base],[f.get('periods/p1')],[]).length,0);await f.context.adminSaveTuitionPeriods({action:'delete-period',periodId:'p1',operationId:'del1'});assert.equal(f.rows('coursePortalTuitionCorrections').length,1);});
test('failure rolls back deletion and preserves original payment and receipt',async()=>{const f=seeded();f.fail();await assert.rejects(f.context.adminSaveTuitionPeriods({action:'delete-period',periodId:'p1',operationId:'del1'}));assert.equal(f.get('periods/p1'),undefined);assert.equal(f.get('transactions/pay1').status,'confirmed');assert.equal(f.get('receipts/r1').status,'issued');});
test('correction replaces imported money, invalidates receipt, and does not double count ledger',async()=>{const f=seeded();await f.context.adminSaveTuitionPeriods({action:'correct-transaction',periodId:'p1',operationId:'fix1',transactionIndex:0,expected:base.transactions[0],amount:2400,date:'2026-09-17',method:'轉帳'});const p=f.context.mergePortalTuitionRows([base],[f.get('periods/p1')],[{id:'pay1',...f.get('transactions/pay1')}])[0];assert.equal(p.paidAmount,2400);assert.equal(p.transactions.length,1);assert.equal(p.transactions[0].amount,2400);assert.equal(p.transactions[0].date,'2026-09-17');assert.equal(f.get('receipts/r1').status,'voided');});
test('stale correction is rejected without overwriting another device',async()=>{const f=seeded();await assert.rejects(f.context.adminSaveTuitionPeriods({action:'correct-transaction',periodId:'p1',operationId:'fix1',transactionIndex:0,expected:{...base.transactions[0],amount:2000},amount:2400,date:'2026-09-17',method:'轉帳'}),/變更/);assert.equal(f.get('transactions/pay1').amount,2800);});
test('deleted period refuses subsequent collection',async()=>{const f=seeded();await f.context.adminSaveTuitionPeriods({action:'delete-period',periodId:'p1',operationId:'del1'});await assert.rejects(f.context.adminRecordTuitionTransaction({id:'newpay',periodId:'p1',type:'payment',date:'2026-09-18',amount:10}),/有效/);});

test('whole-period deletion reverses attendance, payroll, charges and requests while other periods survive',async()=>{
 const f=seeded();const row={id:'a1',operationId:'op1',studentId:'student1',studentIds:['student1'],teacherId:'teacher',date:'2026-09-11',courseId:'course',eventId:'event',periodId:'p1',status:'attended',active:true,lessonUnits:1};
 f.put('attendance/a1',row);f.put('mirrorAttendance/m1',{source:row});f.put('payroll/op1',{...row,teacherAmount:1680});
 f.put('attendance/a2',{...row,id:'a2',operationId:'op2',date:'2026-09-18',periodId:'p2'});
 f.put('requests/r1',{studentId:'student1',targetPeriodId:'p1',status:'payment_due',active:true});
 f.put('requests/r2',{studentId:'student1',targetPeriodId:'p2',status:'payment_due',active:true});
 await f.context.adminSaveTuitionPeriods({action:'delete-period',periodId:'p1',operationId:'del1'});
 assert.equal(f.get('attendance/a1').status,'cancelled');assert.equal(f.get('attendance/a1').deducted,false);
 assert.equal(f.get('payroll/op1').active,false);assert.equal(f.get('payroll/op1').teacherAmount,0);
 assert.equal(f.get('attendance/a2').status,'attended');assert.equal(f.get('requests/r1').active,false);assert.equal(f.get('requests/r2').active,true);
 assert.equal(f.rows('coursePortalScheduleChanges')[0][1].event.status,'scheduled');
 assert.equal(f.rows('coursePortalAttendanceLessonLocks')[0][1].status,'cancelled');
 assert.equal(f.get('periods/p1').paidAmount,0);assert.equal(f.get('periods/p1').transactions.length,0);
 assert.equal(f.get('coursePortalTuitionCorrections/del1').attendanceBefore.length,1);
 assert.equal(f.context.mergePortalAttendanceRows([row],f.rows('attendance').map(([,r])=>r)).some(r=>r.periodId==='p1'),false);
});
test('failed cascade rolls back attendance, payroll and payments together',async()=>{
 const f=seeded();f.put('attendance/a1',{id:'a1',operationId:'op1',studentId:'student1',teacherId:'teacher',date:'2026-09-11',courseId:'course',eventId:'event',periodId:'p1',status:'attended',active:true});f.put('payroll/op1',{active:true,teacherAmount:1680});f.fail();
 await assert.rejects(f.context.adminSaveTuitionPeriods({action:'delete-period',periodId:'p1',operationId:'del1'}));
 assert.equal(f.get('attendance/a1').status,'attended');assert.equal(f.get('payroll/op1').teacherAmount,1680);assert.equal(f.get('transactions/pay1').status,'confirmed');
});
test('cross-period attendance fails closed without altering either period',async()=>{
 const f=seeded();f.put('attendance/a1',{studentId:'student1',periodId:'p1',status:'attended',periodAllocations:[{periodId:'p1',lessonUnits:0.5},{periodId:'p2',lessonUnits:0.5}]});
 await assert.rejects(f.context.adminSaveTuitionPeriods({action:'delete-period',periodId:'p1',operationId:'del1'}),/跨期/);assert.equal(f.get('periods/p1'),undefined);
});

const cancelPayment=(extra={})=>({action:'cancel-transaction',operationId:'cancelA',studentId:'student1',
  periodId:'p1',transactionCount:1,transactionIndex:0,expected:base.transactions[0],...extra});
test('cancel only the selected collection, leaving lessons, payroll and the other students unchanged',async()=>{
  const f=seeded(), act=f.context.adminSaveTuitionPeriods;
  f.put('payroll/old',{periodId:'p1',amount:1680});
  f.put('attendance/old',{periodId:'p1',lessonNo:1});
  f.put('periods/p2',{...base,id:'p2',periodNo:29,studentId:'student2'});
  f.put('notificationQueue/n1',{tuitionReceiptId:'r1',status:'待發送'});
  f.put('notificationQueue/n2',{tuitionReceiptId:'r1',status:'已發送'});
  const result=await act(cancelPayment());
  assert.deepEqual(Array.from(result.payrollScopes),[]);
  const period=f.get('periods/p1');
  assert.equal(period.active,true);assert.equal(period.transactions.length,0);
  assert.equal(period.paidAmount,0);assert.equal(period.receivedAmount,0);
  assert.equal(f.get('transactions/pay1').status,'voided');assert.equal(f.get('receipts/r1').active,false);
  assert.equal(f.get('notificationQueue/n1').status,'已取消');assert.equal(f.get('notificationQueue/n2').status,'已發送');
  assert.equal(f.get('attendance/old').lessonNo,1);assert.equal(f.get('payroll/old').amount,1680);
  assert.equal(f.get('periods/p2').paidAmount,2800);
  assert.equal(f.get('coursePortalTuitionCorrections/cancelA').before.transactions[0].amount,2800);
  assert.equal((await act(cancelPayment())).duplicate,true);
  const reloaded=f.context.mergePortalTuitionRows([base],[period],[f.get('transactions/pay1')])[0];
  assert.equal(reloaded.paidAmount,0);assert.equal(reloaded.transactions.length,0);
  // A new collection with the same amount and a different method is counted just once.
  f.context.prepareDeskReceipt=async()=>null;
  await f.context.adminRecordTuitionTransaction({id:'newpay',type:'payment',periodId:'p1',date:'2026-09-19',method:'轉帳',amount:2800});
  const updated=f.context.mergePortalTuitionRows([base],[period],f.rows('transactions').map(([,v])=>v))[0];
  assert.equal(updated.transactions.length,1);assert.equal(updated.transactions[0].method,'轉帳');assert.equal(updated.paidAmount,2800);
});
test('multiple receipts and same-day instalments are isolated by ID, not date or index',async()=>{
  const f=seeded();f.put('transactions/pay2',{...f.get('transactions/pay1'),id:'pay2'});
  f.put('receipts/r2',{periodId:'p1',transactionId:'pay2',transactionIndex:0,status:'issued',active:true});
  await f.context.adminSaveTuitionPeriods(cancelPayment({transactionCount:2}));
  assert.equal(f.get('periods/p1').paidAmount,2800);assert.equal(f.get('periods/p1').transactions[0].id,'pay2');
  assert.equal(f.get('receipts/r2').active,true);assert.equal(f.get('transactions/pay2').active,true);
  await assert.rejects(f.context.adminSaveTuitionPeriods(cancelPayment({operationId:'again'})),/變更/);
});
test('legacy payments without date, method or ID can be cancelled without losing a second receipt',async()=>{
  const f=fixture();f.put('mirror/m',{source:{...base,transactions:[{amount:1000},{amount:1800}]}});
  f.put('receipts/r',{periodId:'p1',transactionIndex:1,amount:1800,status:'issued',active:true});
  await f.context.adminSaveTuitionPeriods(cancelPayment({transactionCount:2,expected:{id:'transaction_1',amount:1000,date:'',method:'未註明'}}));
  assert.equal(f.get('periods/p1').paidAmount,1800);assert.equal(f.get('receipts/r').transactionIndex,0);
  assert.equal(f.get('receipts/r').active,true);
});
test('cancelling a later allocation invalidates its combined receipt but does not touch other periods',async()=>{
  const f=seeded();f.put('periods/earlier',{paidAmount:1200});
  f.put('receipts/combined',{transactionId:'other',transactionIds:['other','pay1'],periodIds:['earlier','p1'],
    periodId:'earlier',studentId:'student1',status:'issued',active:true});
  await f.context.adminSaveTuitionPeriods(cancelPayment());
  assert.equal(f.get('periods/earlier').paidAmount,1200);assert.equal(f.get('receipts/combined').status,'voided');
});
test('reopen the linked student balance without creating a refund or a second bill',async()=>{
  const f=fixture();f.put('periods/p1',{...base,transactions:[],paidAmount:0});
  f.put('transactions/pay1',{...base.transactions[0],periodId:'p1',paymentRequestId:'req',studentId:'student1',status:'confirmed'});
  f.put('requests/req',{studentId:'student1',status:'confirmed',confirmedAmount:2800,expectedAmount:2800,formalPeriodId:'p1'});
  await f.context.adminSaveTuitionPeriods(cancelPayment());
  assert.equal(f.get('requests/req').remainingAmount,2800);assert.equal(f.get('requests/req').status,'payment_due');
  assert.equal(f.get('requests/req').targetPeriodId,'p1');assert.equal(f.rows('transactions').length,1);
});
test('reject stale edits, another student, removal of refund or insufficient remaining cash; audit failures roll back',async()=>{
  const f=seeded(), act=f.context.adminSaveTuitionPeriods;
  for(const extra of [{studentId:'other'},{transactionCount:2},{expected:{...base.transactions[0],note:'other'}}])
    await assert.rejects(act(cancelPayment(extra)),/變更/);
  const refund={type:'refund',id:'refund1',amount:200,date:'2026-09-18',method:'現金'};
  f.put('mirror/m1',{source:{...base,transactions:[base.transactions[0],refund]}});
  await assert.rejects(act(cancelPayment({transactionCount:2})),/已退款/);
  await assert.rejects(act(cancelPayment({transactionCount:2,transactionIndex:1,expected:refund})),/只能取消收費/);
  f.put('mirror/m1',{source:base});f.fail();
  await assert.rejects(act(cancelPayment()),/create failed/);
  assert.equal(f.get('transactions/pay1').active,true);assert.equal(f.get('receipts/r1').active,true);assert.equal(f.get('periods/p1'),undefined);
});
test('editing only the note preserves a valid receipt and updates both ledger copies',async()=>{
  const f=seeded();
  await f.context.adminSaveTuitionPeriods(cancelPayment({action:'correct-transaction',...base.transactions[0],note:'補註'}));
  assert.equal(f.get('periods/p1').transactions[0].note,'補註');assert.equal(f.get('transactions/pay1').note,'補註');
  assert.equal(f.get('receipts/r1').status,'issued');
});
