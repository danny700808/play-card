'use strict';
const fs=require('node:fs'), path=require('node:path'), Module=require('node:module');
const {test}=require('node:test'), assert=require('node:assert/strict');
const checkout=require('../functions/tuitionCheckout');
const reviewPolicy=require('../functions/passReview');
const pilot=reviewPolicy.campaign.pilotTeacherId;
const filename=path.resolve('functions/coursePortal.js');
const src=fs.readFileSync(filename,'utf8').replace('const db = mobilePreviewContext.guard(admin.firestore());','let db;')
  .replace("const storageRouting = require('./storageRouting');","let storageRouting;")+
  `
  module.exports={submitCheckout,tuitionHistoryPaymentDate,adminTuitionPaymentAction,mergePortalTuitionRows,adminTuitionPaymentRow,
    adminRecordTuitionTransaction,adminSaveTuitionPeriods,adminEnsureTuitionReceipt,renderTuitionReceiptPng,hash,
    init(fake,storage,history){db=fake;storageRouting=storage;courseLessonHistory=history;
      currentTaipeiDay=()=> '2026-12-23';
      readCourseGroups=async()=>[];
      mirrorRows=mirrorProfilesByIds=async()=>[{id:'s',name:'小安'}];
      activeStudentBindingsForSession=async()=>[{studentId:'s',__id:'bound'}];
      return {requests:TUITION_PAYMENT_REQUESTS,periods:TUITION_PERIODS,txs:TUITION_TRANSACTIONS,
        receipts:TUITION_RECEIPTS,numbers:TUITION_SYSTEM_PERIODS,bindings:'coursePortalStudentBindings',
        queue:'notificationQueue',mirror:MIRROR.tuitionPeriods,cases:require('./passReview').CASES};
    }};
  `;
const api=new Module(filename,module);
api.filename=filename;
api.paths=Module._nodeModulePaths(path.dirname(filename));
api._compile(src,filename);
const backend=api.exports;
function fixture({teacherId='t',onUpload}={}){
  const data={},images=new Map();
  const table=name=>data[name] ||= {};
  const doc=(name,id)=>({name,id,get:async()=>snap(name,id),set:async(v,o)=>{table(name)[id]=o?.merge?{...table(name)[id],...v}:v;}});
  const snap=(name,id)=>({ref:doc(name,id),id,data:()=>table(name)[id],exists:!!table(name)[id]});
  const db={collection:name=>({doc:id=>doc(name,id),where:(field,op,value)=>({name,field,op,value,
    get:()=>db.runTransaction(tx=>tx.get({name,field,op,value}))})}),
    runTransaction:async action=>{
      const writes=[];
      const r=await action({
        get:async({name,id,field,value,op})=>{
          assert.equal(writes.length,0);
          return id?snap(name,id):{docs:Object.keys(table(name)).filter(k=>{
            const v=field.split('.').reduce((row,part)=>row?.[part],table(name)[k]);
            return op==='in'?value.includes(v):v===value;
          }).map(k=>snap(name,k))};
        },
        create:({name,id},v)=>{assert(!table(name)[id]);writes.push([name,id,v]);},
        update:({name,id},v)=>{assert(table(name)[id]);writes.push([name,id,{...table(name)[id],...v}]);},
        set:({name,id},v,o)=>writes.push([name,id,o?.merge?{...table(name)[id],...v}:v])
      });
      for(const [name,id,v] of writes) table(name)[id]=v;
      return r;
    }};
  const storage={writeBucket:()=>({name:'unit.test',file:p=>({save:async buffer=>{onUpload?.(p,t);images.set(p,buffer);}})}),deletePath:async p=>images.delete(p)};
  const base={studentId:'s',startDate:'2026-12-01',subjectId:'g',subjectName:'木吉他',teacherId:'t',teacherName:'老師',lessonCount:4,lessonUnitMinutes:60,usedCount:1,expectedAmount:3000,discount:200,discountType:'amount',paidAmount:0,active:true};
  const periods=[{...base,id:'p',periodNo:5,systemPeriodNo:1,paidAmount:100},{...base,id:'q',periodNo:6,systemPeriodNo:2}];
  periods.forEach(p=>p.teacherId=teacherId);
  const displayed=periods.map(p=>({...p,expectedAmount:2800,outstandingAmount:2800-p.paidAmount}));
  const choices=()=>checkout.optionsFor(displayed.map(p=>({...p,outstandingAmount:p.expectedAmount-(p.id==='p'?t('mirror').p.source:t('periods').q).paidAmount})),Object.values(table(names.requests)),{id:'s',name:teacherId===pilot?'小安':'測試生'});
  const names=backend.init(db,storage,async()=>({tuitionPayment:{checkout:choices()}}));
  const t=key=>table(names[key]);
  const rows=key=>Object.values(t(key));
  t('mirror').p={sourceActive:true,source:periods[0]};
  t('periods').q=periods[1];
  t('periods').other={...base,id:'other',subjectId:'h',periodNo:8,systemPeriodNo:9,paidAmount:2800};
  t('bindings').bound={status:'active',studentId:'s',lineUserId:'fake'};
  t('bindings').duplicate={...t('bindings').bound};
  t('bindings').old={...t('bindings').bound,status:'revoked',lineUserId:'revoked'};
  if (teacherId===pilot) {
    t('cases')[reviewPolicy.keyOf(backend.hash,pilot,'s')]={checked:true,requests:[{kind:'report',status:'approved',reviewerId:'manager'}]};
    t('bindings').bound.approvalStatus='approved';
    t('bindings').pending={...t('bindings').bound,approvalStatus:'pending',lineUserId:'pending'};
  }
  t('requests').renew={id:'renew',studentId:'s',subjectId:'g',targetPeriodId:'q',status:'payment_due'};
  const submit=(options={})=>backend.submitCheckout({studentId:'s',subjectId:'g',paymentMethod:'bank_transfer',
    periodIds:['p','q'],prepayCount:2,prepaySourceId:'q',expectedAmount:11100,transferDate:'2026-01-01',
    transferTime:'16:11',payerName:'測試',transferLast5:'00780',receiptDataUrl:'data:image/png;base64,AAAA',...options},{});
  const review=(id,options={})=>backend.adminTuitionPaymentAction({id,action:'confirm',checkoutVersion:1,submissionRevision:1,confirmedAmount:11100,...options});
  return {rows,t,images,submit,review,periods,choices};
}

const transferReceipt='【柚子樂器｜學費收據】\n已收到小安 12 月 16 日繳交的學費。\n收據如附圖，請留存。';
const deskReceipt=transferReceipt.replace('16 日','23 日');
function assertDelivery(f,text,amount,day) {
  const [receipt]=f.rows('receipts');
  assert.equal(f.rows('receipts').length,1);
  assert.equal(receipt.paymentDate,day);
  assert.equal(receipt.amount,amount);
  assert.equal(receipt.lineDeliveryStatus,'queued');
  assert.equal(receipt.lineRecipientCount,1);
  const notices=f.rows('queue').filter(r=>r.tuitionReceiptId);
  assert.equal(notices.length,1);
  assert.equal(notices[0].targetLineUserId,'fake');
  assert.equal(notices[0].pilotReceiptBindingId,'bound');
  assert.equal(notices[0].lineText,text);
  assert.equal(notices[0].lineImageUrl,receipt.imageUrl);
  assert.equal(notices[0].linePreviewImageUrl,receipt.imageUrl);
  assert.equal(f.images.get(receipt.imageStoragePath).toString('hex',0,4),'89504e47');
  return receipt;
}
test('approved pilot checkout uses the bank date on PNG and LINE, booking day stays on ledger and new periods',async()=>{
  const f=fixture({teacherId:pilot});
  const {id}=await f.submit({transferDate:'2026-12-16'});
  await f.review(id);
  await assert.rejects(f.review(id));
  const receipt=assertDelivery(f,transferReceipt,11100,'2026-12-16');
  assert(f.rows('txs').every(r=>r.date==='2026-12-23' && r.transferDate==='2026-12-16'));
  assert.equal(f.t('requests')[id].paymentDate,'2026-12-23');
  assert(f.rows('periods').filter(p=>p.paymentRequestId===id).every(p=>p.startDate==='2026-12-23'));
  assert.deepEqual(f.images.get(receipt.imageStoragePath),
    await backend.renderTuitionReceiptPng({studentName:'小安',paymentDate:'2026-12-16',amount:11100}));
  const reprint=await backend.adminEnsureTuitionReceipt({periodId:receipt.periodIds[1],transactionId:receipt.transactionIds[1]});
  assert.equal(reprint.created,false);
  assert.equal(reprint.receiptImageUrl,receipt.imageUrl);
  assertDelivery(f,transferReceipt,11100,'2026-12-16');
});
for (const method of ['bank_transfer','onsite']) test('legacy '+method+' partial receipt only acknowledges this payment',async()=>{
  const f=fixture({teacherId:pilot});
  f.t('requests').renew={...f.t('requests').renew,teacherId:pilot,studentName:'小安',subjectName:'木吉他',
    paymentMethod:method,status:method==='onsite'?'onsite_pending':'pending_review',
    submissionRevision:1,transferDate:'2026-12-16',expectedAmount:2800};
  const confirm=()=>backend.adminTuitionPaymentAction({id:'renew',action:'confirm',confirmedAmount:1000});
  const r=await confirm();
  assert.equal(r.remainingAmount,1800);
  assert.equal(r.status,'payment_due');
  await assert.rejects(confirm());
  assertDelivery(f,method==='onsite'?deskReceipt:transferReceipt,1000,method==='onsite'?'2026-12-23':'2026-12-16');
});
const deskInput=()=>({id:'tx_xx_abc123',periodId:'q',type:'payment',date:'2026-12-23',amount:1500,method:'現金'});
test('a new desk payment produces a single receipt, repeated saves are silent',async()=>{
  const f=fixture({teacherId:pilot});
  const r=await backend.adminRecordTuitionTransaction(deskInput());
  assert.equal(r.receiptRenderError,undefined);
  const retry=await backend.adminRecordTuitionTransaction(deskInput());
  assert.equal(retry.duplicate,true);
  const receipt=assertDelivery(f,deskReceipt,1500,'2026-12-23');
  assert.equal(r.transaction.receiptImageUrl,receipt.imageUrl);
  assert.equal(f.rows('txs').length,1);
});
function newTerms(f){
  const operationId='tuition_a_b';
  return {operationId,edit:false,periods:[0,1].map(i=>({...f.periods[1],
    id:operationId+'_period_'+i,periodNo:10+i,startDate:'2026-12-23',
    planSnapshot:{splitType:'ratio',splitValue:0.6},
    transactions:[{id:operationId+'_pay_'+i,date:'2026-12-23',type:'payment',amount:i?700:2800,method:'轉帳'}]}))};
}
test('new desk terms with one split collection receive one combined receipt; edit/retry sends nothing',async()=>{
  const f=fixture({teacherId:pilot});
  const data=newTerms(f);
  const r=await backend.adminSaveTuitionPeriods(data);
  assert.equal(r.receiptRenderError,undefined);
  await backend.adminSaveTuitionPeriods(data);
  await backend.adminSaveTuitionPeriods({...data,edit:true});
  const receipt=assertDelivery(f,deskReceipt,3500,'2026-12-23');
  assert.equal(receipt.transactionIds.length,2);
  assert.equal(f.rows('txs').length,2);
  assert(f.rows('txs').every(r=>r.receiptImageUrl===receipt.imageUrl));
  for(const tx of f.rows('txs')){
    const reprint=await backend.adminEnsureTuitionReceipt({periodId:tx.periodId,transactionId:tx.id});
    assert.equal(reprint.created,false);
    assert.equal(reprint.receiptImageUrl,receipt.imageUrl);
  }
  assertDelivery(f,deskReceipt,3500,'2026-12-23');
});
test('desk: disallow another teacher, open review, no active family, old dates, imports, corrections and ambiguous entries',async()=>{
  for(const mode of ['other','unapproved','unbound','date','import','note','no-teacher']){
    const f=fixture({teacherId:mode==='other'?'different':pilot});
    const payment=deskInput();
    if(mode==='unapproved')f.rows('cases')[0].checked=false;
    if(mode==='unbound')for(const row of f.rows('bindings'))row.status='revoked';
    if(mode==='date')payment.date='2026-12-22';
    if(mode==='import')payment.historical=true;
    if(mode==='note')payment.note='補登舊帳';
    if(mode==='no-teacher')f.t('periods').q.teacherId='';
    await backend.adminRecordTuitionTransaction(payment);
    assert.equal(f.rows('txs').length,1);
    assert.equal(f.rows('queue').length,0,mode);
    assert.equal(f.rows('receipts').length,0,mode);
  }
  const f=fixture({teacherId:pilot});
  const data=newTerms(f);
  data.periods[1].transactions[0].date='2026-12-22';
  await backend.adminSaveTuitionPeriods(data);
  assert.equal(f.rows('queue').length,0);
  assert.equal(f.rows('receipts').length,0);
});
test('desk: recheck the active family after image rendering, before queuing',async()=>{
  const f=fixture({teacherId:pilot,onUpload:(_p,t)=>{for(const row of Object.values(t('bindings')))row.status='revoked';}});
  await backend.adminRecordTuitionTransaction(deskInput());
  assert.equal(f.rows('queue').length,0);
  assert.equal(f.rows('receipts')[0].lineDeliveryStatus,'not_bound');
});
test('desk: a corrected transaction during rendering does not send an obsolete image',async()=>{
  const f=fixture({teacherId:pilot,onUpload:(_p,t)=>{t('txs')[deskInput().id].amount=1000;}});
  await backend.adminRecordTuitionTransaction(deskInput());
  assert.equal(f.rows('queue').length,0);
  assert.equal(f.rows('receipts')[0].status,'voided');
  assert.equal(f.images.size,0);
});
test('partial + unpaid + two advance periods: one review, two student notifications, one original PNG',async()=>{
  const {t,rows,images,submit,review,periods,choices}=fixture();
  for (const opts of [{studentId:'other'},{subjectId:'h'},{periodIds:['p','p']},{prepayCount:-1},{expectedAmount:1},{paymentMethod:'onsite'},{transferLast5:''}]) await assert.rejects(submit(opts));
  const {id}=await submit();
  assert.equal(t('requests').renew.status,'checkout_pending');
  assert.equal(rows('txs').length,0);assert.equal(rows('periods').length,2);
  assert(choices().every(r=>r.status==='pending_review'));
  assert.equal(rows('queue').length,2);
  const notices=()=>rows('queue').filter(r=>r.targetLineUserId==='fake');
  assert.match(notices()[0].lineText,/正在核對中/);assert.equal(notices()[0].lineImageUrl,'');
  assert.equal(rows('queue').filter(r=>r.targetRole==='admin').length,1);
  assert.match(backend.adminTuitionPaymentRow(t('requests')[id]).checkoutSummary,/預繳 2 期 NT\$5,600/);
  await assert.rejects(submit());await assert.rejects(review(id,{confirmedAmount:1}));
  await assert.rejects(review(id,{submissionRevision:0}));
  await review(id);await assert.rejects(review(id));await assert.rejects(review(id,{action:'reject'}));
  assert.equal(rows('txs').length,4);
  assert.equal(backend.tuitionHistoryPaymentDate({confirmedAtText:'2026/12/17 18:05',date:'2026-12-16'}),'2026-12-17');
  assert.equal(backend.tuitionHistoryPaymentDate({confirmedAtText:'unknown',date:'2026-12-16'}),'2026-12-16');
  const ledger=backend.mergePortalTuitionRows([periods[0]],rows('periods'),rows('txs')).filter(p=>p.subjectId==='g');
  assert.deepEqual(ledger.map(p=>p.paidAmount),[2800,2800,2800,2800]);
  assert.deepEqual(ledger.slice(-2).map(p=>[p.usedCount,p.systemPeriodNo,p.periodNo]),[[0,3,9],[0,4,10]]);
  assert.equal(rows('receipts').length,1);assert.equal(rows('receipts')[0].amount,11100);
  const receipt=rows('receipts')[0];
  assert.equal(images.get(receipt.imageStoragePath).toString('hex',0,4),'89504e47');
  assert.equal(notices().length,2);assert.equal(notices()[1].lineImageUrl,receipt.imageUrl);
  assert.match(notices()[1].lineText,/測試生您好，您的學費已確認入帳。/);assert.match(notices()[1].lineText,/NT\$11,100/);
  assert(!notices()[1].lineText.includes(receipt.receiptNo));assert.notEqual(receipt.paymentDate,'2026-01-01');
  assert.equal(rows('queue').length,3);
  // Verify the real sender's final payload without any external network calls.
  const index=fs.readFileSync('functions/index.js','utf8');
  const payloads=[];
  const ctx={clean:s=>String(s||'').trim(),getLineAccessToken:async()=>'test',
    queueTargetLineUserId:r=>r.targetLineUserId,isValidLinePushTargetId:id=>id==='fake',
    queueTitle:r=>r.title,queueBody:r=>r.body,shouldAddTrialNotice:()=>false,
    fetch:async(url,init)=>{payloads.push(JSON.parse(init.body));return {ok:true,status:200,text:async()=>''};}};
  require('node:vm').runInNewContext(index.slice(index.indexOf('function lineImageUrlFromQueue('),index.indexOf('async function sendEmailViaGmail(')),ctx);
  for (const notice of notices()) await ctx.sendLinePush(notice);
  assert.deepEqual(payloads.map(p=>p.messages.map(m=>m.type)),[['text'],['text','image']]);
  assert.equal(payloads[1].messages[1].originalContentUrl,receipt.imageUrl);
  assert(payloads.every(p=>p.to==='fake' && p.messages[0].text.includes('查看數位上課證')));
});
test('reject unlocks existing dues, stale balance does not post or notify, retry is safe',async()=>{
  const {t,rows,submit,review}=fixture();
  const {id}=await submit();
  t('periods').q.paidAmount=50;
  await assert.rejects(review(id));assert.equal(rows('txs').length,0);assert.equal(rows('queue').length,2);
  await review(id,{action:'reject'});
  assert.equal(t('requests').renew.status,'payment_due');
  t('periods').q.paidAmount=0;
  await assert.rejects(submit({periodIds:[],prepayCount:1,expectedAmount:2800}));
  t('mirror').p.source.paidAmount=2800;
  t('periods').q.paidAmount=2800;
  const next=await submit({periodIds:[],prepayCount:1,expectedAmount:2800});
  await review(next.id,{confirmedAmount:2800});
  assert.equal(rows('txs').length,1);
  await assert.rejects(submit({periodIds:[],prepayCount:1,expectedAmount:2800}));
});

test('no prepay with omitted dues, partial selections alone are valid, pending stays unpaid',async()=>{
  const {submit,review,rows}=fixture();
  await assert.rejects(submit({periodIds:['p'],expectedAmount:8300}));
  await assert.rejects(submit({periodIds:['q'],expectedAmount:8400}));
  await assert.rejects(submit({periodIds:[],prepayCount:1,expectedAmount:2800}));
  assert.equal(rows('queue').length,0);
  const {id}=await submit({periodIds:['q'],prepayCount:0,expectedAmount:2800});
  await assert.rejects(submit({periodIds:['p'],prepayCount:1,expectedAmount:5500}));
  await review(id,{confirmedAmount:2800});
  assert.equal(rows('txs').length,1);
  assert.equal(rows('periods').length,2);
});

test('other course debt is checked atomically at submission and approval',async()=>{
  const {submit,review,rows,t}=fixture();
  t('periods').other.paidAmount=0;
  await assert.rejects(submit(),/未繳期別/);
  t('periods').other.paidAmount=2800;
  const {id}=await submit();
  t('periods').other.paidAmount=500;
  await assert.rejects(review(id),/未繳期別/);
  assert.equal(rows('txs').length,0);
  assert.equal(rows('receipts').length,0);
  assert.equal(t('requests')[id].status,'pending_review');
});
