const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const lib=require('../functions/operationsSidebar');
test('server and existing manager and shipping pages use the same decision rules',()=>{
  const read=file=>fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n').trimEnd();
  for(const file of ['management-pending-counts.js','management-pending-records.js','store-agent/shipping-ui/model.js'])
    assert.equal(read(file),read('functions/sidebar-rules/'+file.split('/').pop()));
});
const empty=()=>Object.fromEntries('leave clock registration temporary profile contracts assignments profiles certificate goods applications rentals enrollment'.split(' ').map(k=>[k,[]]));
test('same pending records as the tree, completed and linked clock entries excluded',()=>{
  const data=empty();
  assert.deepEqual(lib.summary(data),{management:0,enrollment:0,rentals:0});
  data.leave=[{id:'1',status:'待審核'},{id:'2',status:'已核准'}];
  data.clock=[{relatedLeaveRequestId:'1',status:'待審核'}];
  data.assignments=[{id:'a',status:'submitted_pending_admin'}];
  data.enrollment=['received','contacted','admitted','ignored','done'].map((status,id)=>({id:String(id),status}));
  data.rentals=[{id:'r',status:'退租待安排'}];
  assert.deepEqual(lib.summary(data),{management:6,enrollment:3,rentals:1});
  assert.deepEqual(lib.summary({...data,goods:null}),{management:null,enrollment:3,rentals:1});
  assert.deepEqual(lib.summary({...data,enrollment:null}),{management:null,enrollment:null,rentals:1});
});
test('count shipping desk pending tab only, including a reopened order',()=>{
  assert.equal(lib.shippingCount(null),null);
  assert.equal(lib.shippingCount({orders:[{stage:'pending'},{stage:'shipped'},{stage:'cancelled'},
    {stage:'pending',handled:true,handlingAction:'printed'},{stage:'partial',handlingAction:'reopen'},
    {stage:'pending',channel:'官網',platform:'EasyStore',websiteReprintReceipt:'proof'}]}),2);
});
test('one stopped review per active student, teacher and subject with balance or unverified',()=>{
  const base={studentId:'A',teacherId:'T',subjectId:'S',balanceVerified:true,status:'active'};
  assert.equal(lib.stopCount([base,{...base,currentUnpaidAmount:10},{...base,subjectId:'other',currentUnpaidAmount:0},
    {...base,studentId:'B',balanceVerified:false},{...base,effectiveDate:'2027-01-01',currentUnpaidAmount:0}],'2026-12-26'),2);
});
test('query returns only aggregate numbers, never detail records',async()=>{
  const read={collection:()=>read,doc:()=>read,select:()=>read,where:()=>read,count:()=>read,
    get:async()=>({docs:[],data:()=>({snapshot:{orders:[{stage:'pending',name:'private'}]},count:0})})};
  const results=await lib.makeReader(read,async()=>({balanceBasis:'attended',followupStops:[]}))();
  assert.equal(results.shipping,1);assert.equal(Object.keys(results).length,11);
  assert.ok(Object.values(results).every(Number.isInteger));
});
