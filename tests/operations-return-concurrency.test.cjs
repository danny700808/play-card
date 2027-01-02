'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');
const source=fs.readFileSync('operations-phase1.js','utf8').replace(/\r\n/g,'\n');
const begin=source.indexOf('  function returnParts('),end=source.indexOf('\n  function openSalesHistory()',begin);
assert(begin>=0&&end>begin);
function database(qty=1){
  let serial=Promise.resolve(),counter=0;
  const rows=new Map([['sales/s1',{saleNo:'S1',items:[{productId:'p1',name:'sample',sku:'P1',qty,lineTotal:100*qty,lineCost:30*qty}],subtotal:100*qty,total:100*qty,customerId:'',status:'completed'}],['products/p1',{currentStock:10-qty,costLayers:[]}]]);
  const snapshot=path=>{const exists=rows.has(path),value=structuredClone(rows.get(path)||{});return {id:path.split('/').at(-1),exists,data:()=>structuredClone(value)};};
  const reference=path=>({path,id:path.split('/').at(-1),get:async()=>snapshot(path)});
  const db={rows,loseReplyOnce:false,failCommit:false,collection:name=>({doc:id=>reference(name+'/'+(id||'id-'+(++counter))),where:(field,op,value)=>({get:async()=>({docs:[...rows.keys()].filter(path=>path.startsWith(name+'/')&&rows.get(path)[field]===value).map(snapshot)})})}),runTransaction(fn){
    const result=serial.then(async()=>{
      const writes=[];
      const value=await fn({get:async ref=>snapshot(ref.path),set:(ref,data,options)=>writes.push(()=>rows.set(ref.path,{...(options&&options.merge?rows.get(ref.path):{}),...structuredClone(data)})),update:(ref,data)=>writes.push(()=>rows.set(ref.path,{...rows.get(ref.path),...structuredClone(data)}))});
      if(db.failCommit)throw new Error('transaction rejected');
      writes.forEach(write=>write());
      if(db.loseReplyOnce){db.loseReplyOnce=false;throw new Error('response lost');}
      return value;
    });serial=result.catch(()=>{});return result;
  }};return db;
}
function client(db,qty=1,restock=qty,price=0,printSlip=true){
  const storage=new Map();
  const sale={id:'s1',...structuredClone(db.rows.get('sales/s1'))};
  const ctx={state:{db,user:{id:'manager-a'},sales:[sale],salesReturns:[]},COLLECTIONS:{sales:'sales',salesReturns:'returns',products:'products',incomes:'incomes',inventory:'inventory'},global:{crypto},sessionStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},FormData:class{get(k){return {invoiceEvidence:'同意紀錄',invoiceAgreed:true,printSlip}[k]||'';}},clean:v=>String(v??'').trim(),queryAll:()=>[{dataset:{index:0}}],query:selector=>({value:selector.includes('qty')?String(qty):selector.includes('stock-count')?String(restock):String(price)}),sum:(rows,fn)=>rows.reduce((sum,row)=>sum+fn(row),0),uid:()=>crypto.randomUUID(),serverTimestamp:()=>1,userLabel:()=> 'manager',VERSION:'test',restoreSaleItemToStock:(raw,item,qty)=>({raw,stock:raw.currentStock+qty}),costLayerStats:()=>({averageCost:30,inventoryValue:300,costIncomplete:false}),queueInventorySyncInTransaction(){},writeAudit:async()=>{},closeDrawer(){},toast(){},loadAll:async()=>{}};
  if(sale.posInvoice){
    vm.runInNewContext(fs.readFileSync('operations-invoice-live.js','utf8'),{window:ctx.global});
    db.rows.set('opsSettings/posInvoiceTransport',{environment:'production',enabled:true,availableUntil:Date.now()+60000});
  }
  vm.runInNewContext(source.slice(begin,end),ctx);
  return {save:()=>ctx.saveSaleReturn({dataset:{id:'s1'}}),storage};
}
function returns(db){return [...db.rows.entries()].filter(([path])=>path.startsWith('returns/')).map(([,row])=>row);}
test('two stale counters cannot refund or restock one sold item twice',async()=>{
  const db=database(),a=client(db),b=client(db);
  const result=await Promise.allSettled([a.save(),b.save()]);
  assert.equal(result.filter(row=>row.status==='fulfilled').length,1);
  assert.equal(returns(db).length,1);assert.equal(returns(db)[0].refundAmount,100);
  assert.equal(db.rows.get('products/p1').currentStock,10);
});
test('lost successful response reuses the operation without another refund',async()=>{
  const db=database(),a=client(db);db.loseReplyOnce=true;
  await assert.rejects(a.save(),/response lost/);
  assert.equal(returns(db).length,1);assert.equal(a.storage.size,1);
  await a.save();assert.equal(returns(db).length,1);assert.equal(a.storage.size,0);
  assert.equal(db.rows.get('products/p1').currentStock,10);
});
test('another legitimate partial return may proceed when quantity remains',async()=>{
  const db=database(2),a=client(db),b=client(db);
  await Promise.all([a.save(),b.save()]);
  assert.equal(returns(db).length,2);assert.equal(db.rows.get('products/p1').currentStock,10);
  assert.equal(returns(db).reduce((sum,row)=>sum+row.refundAmount,0),200);
});
test('failed commit changes no refund, inventory, or order fields',async()=>{
  const db=database(),a=client(db),before=structuredClone([...db.rows]);db.failCommit=true;
  await assert.rejects(a.save(),/transaction rejected/);
  assert.deepEqual([...db.rows],before);
});

test('Culture Points return keeps the original payment method on the refund and income ledger',async()=>{
 const db=database();db.rows.get('sales/s1').paymentMethod='文化幣';
 await client(db).save();
 assert.equal(returns(db)[0].refundMethod,'文化幣');
 const refunds=[...db.rows].filter(([path])=>path.startsWith('incomes/')).map(([,row])=>row);
 assert.deepEqual(refunds.map(r=>[r.paymentMethod,r.amount]),[['文化幣',-100]]);
});

test('split return refunds all four but only restocks three and rejects excess stock',async()=>{
  const db=database(4);
  await assert.rejects(client(db,4,5).save(),/回補數量/);
  await client(db,4,3).save();
  assert.equal(db.rows.get('products/p1').currentStock,9);
  const [record]=returns(db);
  assert.equal(record.refundAmount,400);
  assert.equal(record.restockedCost,90);
  assert.equal(record.items[0].notRestockedQty,1);
  assert.equal(record.items[0].restockQty,3);
  assert.equal(record.items[0].qty,4);
});

test('5000 to 4000 transaction sends one price allowance, only refund income, unchanged inventory',async()=>{
  const db=database(),sale=db.rows.get('sales/s1');
  Object.assign(sale,{total:5000,subtotal:5000,
    posInvoice:{environment:'production',revision:1,number:'ZZ00000001',date:'20270102',action:'issue',state:'accepted'}});
  sale.items[0].lineTotal=5000;
  const before=structuredClone(db.rows.get('products/p1'));
  const a=client(db,0,0,1000),b=client(db,0,0,1000);
  const results=await Promise.allSettled([a.save(),b.save()]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1,results.map(x=>x.reason?.message).join('/'));
  assert.equal(returns(db).length,1);
  const [r]=returns(db),updated=db.rows.get('sales/s1'),job=updated.posInvoice;
  assert.equal(updated.returnStatus,'discounted');
  assert.deepEqual([updated.returnedAmount,updated.returnedCost,r.refundAmount,r.restockedCost,r.items[0].qty,r.items[0].restockQty],[1000,0,1000,0,0,0]);
  assert.deepEqual([job.number,job.action,job.change.kind,job.refund,job.change.printSlip,job.items[0].qty,job.items[0].returnedQty,job.items[0].lineAmount],
    ['ZZ00000001','allowance','price',1000,true,1,0,1000]);
  assert.equal(job.returnId,job.change.ref);
  assert.deepEqual(job.items,job.change.lines);
  assert.deepEqual(db.rows.get('products/p1'),before);
  assert.equal([...db.rows].filter(([k])=>k.startsWith('inventory/')).length,0);
  assert.deepEqual([...db.rows].filter(([k])=>k.startsWith('incomes/')).map(([,i])=>i.amount),[-1000]);
  job.state='accepted';updated.invoicePending=false;
  await assert.rejects(client(db,0,0,4001).save(),/餘額/);
  await client(db,1,1,0,false).save();
  assert.equal(returns(db).at(-1).refundAmount,4000);
  assert.equal(db.rows.get('sales/s1').posInvoice.change.printSlip,false);
  assert.equal(db.rows.get('products/p1').currentStock,before.currentStock+1);
});
test('price allowance no stock writes or duplicate cash entry after lost response',async()=>{
  const db=database(),a=client(db,0,0,35);
  db.loseReplyOnce=true;await assert.rejects(a.save(),/response lost/);
  await a.save();
  assert.deepEqual(returns(db).map(r=>r.refundAmount),[35]);
  assert.equal(db.rows.get('products/p1').currentStock,9);
  assert.equal([...db.rows].filter(([k])=>k.startsWith('incomes/')).length,1);
});
