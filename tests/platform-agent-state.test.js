const test=require('node:test'),assert=require('node:assert/strict');
const {validateAgentStateOperation:v}=require('../functions/platformOrderSync')._test;
const {handleAgentStateOperation:state}=require('../functions/platformOrderSync')._test;
test('agent state is restricted to existing sync operations',()=>{
 assert.equal(v({operation:'query',collection:'opsPlatformSyncRequests',field:'status',value:'pending',limit:10000}).limit,500);
 assert.equal(v({operation:'get',path:'opsInternalProducts/p'}).path,'opsInternalProducts/p');
 assert.equal(v({operation:'patch',path:'opsSettings/platformLocalAgent',fields:{status:'idle'}}).op,'patch');
 for(const x of [{operation:'get',path:'employees/a'},{operation:'patch',path:'opsInternalProducts/p',fields:{currentStock:999}},{operation:'patch',path:'opsSettings/other',fields:{status:'idle'}},{operation:'patch',path:'opsPlatformSyncRequests/a',fields:{productIds:['p']}},{operation:'query',collection:'opsPlatformOrders',field:'status',value:'pending'}]) assert.throws(()=>v(x));
});
test('Progress is only writable for the claimed request, never for arbitrary products or settings',()=>{
 const fields={stage:'inventory',orderFinishedAt:'t',inventoryFinishedAt:'t',priceFinishedAt:'t',progressAt:'t',progressSummary:{orders:{lines:4}}};
 const op={operation:'patch',path:'opsPlatformSyncRequests/r',fields};
 assert.deepEqual(v(op).fields,fields);
 for(const path of ['opsInternalProducts/p','opsSettings/platformLocalAgent','opsPlatformSyncRuns/run','opsPlatformInventoryQueue/q']){
   assert.throws(()=>v({...op,path}));
 }
});
test('Queue pages include an opaque version and only the current inventory fields',async()=>{
 const query={operation:'query',collection:'opsPlatformInventoryQueue',field:'status',value:'pending',afterQueueId:'previous'};
 const mock={
   collection:()=>({doc:id=>({id}),where:()=>mock}),orderBy:()=>mock,startAfter:id=>{assert.equal(id,'previous');return mock;},limit:()=>mock,
   get:async()=>({docs:[{id:'q',updateTime:{seconds:30,nanoseconds:22},data:()=>({productId:'p'})}]}),
   getAll:async(ref,options)=>{
     for(const field of ['onlinePackSku','onlinePackUnits','onlineSingleEnabled','reservedStock','updatedAt'])assert.ok(options.fieldMask.includes(field));
     assert.ok(!options.fieldMask.includes('storePrice'));
     return [{id:ref.id,exists:true,data:()=>({currentStock:2})}];
   }
 };
 const result=await state(query,mock);
 assert.equal(result.rows[0][1]._queueVersion,'30:22');
 assert.equal(result.rows[0][1]._currentProduct.currentStock,2);
 assert.throws(()=>v({...query,afterQueueId:'bad/cursor'}));
 assert.throws(()=>v({...query,collection:'opsPlatformSyncRequests'}));
});
test('An old queue result cannot overwrite a more recent inventory event or a completed row',async()=>{
 const writes=[];
 let status='pending';
 const db={doc:path=>({path}),runTransaction:fn=>fn({
   get:async()=>({exists:true,updateTime:{seconds:31,nanoseconds:8},data:()=>({status,updatedAt:{seconds:30,nanoseconds:7}})}),
   set:(_,patch)=>writes.push(patch)
 })};
 const request={operation:'patch',path:'opsPlatformInventoryQueue/q',fields:{status:'completed'}};
 const submit=extra=>state({...request,...extra},db);
 assert.equal((await submit({expectedQueueVersion:'31:7'})).updated,false);
 assert.equal((await submit({expectedQueueUpdatedAt:{_seconds:30,_nanoseconds:6}})).updated,false);
 status='completed';
 assert.equal((await submit({expectedQueueVersion:'31:8'})).updated,false);
 assert.equal(writes.length,0);
 status='pending';
 assert.equal((await submit({expectedQueueVersion:'31:8'})).updated,true);
 assert.equal((await submit({expectedQueueUpdatedAt:{_seconds:30,_nanoseconds:7}})).updated,true);
 assert.equal(writes.length,2);
});
