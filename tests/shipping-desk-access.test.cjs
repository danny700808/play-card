'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {database}=require('./helpers/security-fixtures.cjs');
const {createAccess,validateCommand,hash}=require('../functions/shippingDeskAccess');
function fixture(){
  let time=Date.now();const salt='test-salt',agent='a'.repeat(43);
  const config={enabled:true,version:'v1',passwordSalt:salt,passwordHash:crypto.scryptSync('old-packing-password',salt,32).toString('hex'),agentHash:hash(agent)};
  const f=database({'opsSettings/inventoryCount':{pinHash:hash('test-only-password')},'shippingDeskPrivate/config':config,'shippingDeskPrivate/state':{agentSeenAt:time,snapshot:{orders:[]}}});
  return {...f,agent,api:createAccess({db:f.db,now:()=>time}),advance:ms=>time+=ms};
}
test('packing password yields a dedicated scope with an eight-hour session',async()=>{
  const f=fixture(),r=await f.api.login('test-only-password','ip');
  const s=await f.api.session(r.token);assert.equal(s.scope,'packing');assert(s.expiresAtMs<=Date.now()+8*3600000);
  assert.equal((await f.api.orders(r.token)).agentOnline,true);
  await assert.rejects(f.api.login('bad','ip'));
  await assert.rejects(f.api.login('old-packing-password','ip'));
  await assert.rejects(f.api.orders('inventory-session-token'));
  f.rows.get('opsSettings/inventoryCount').pinHash=hash('changed-pin');
  await assert.rejects(f.api.orders(r.token));
});
test('logout and password version change revoke all access including document tickets',async()=>{
  const f=fixture(),{token}=await f.api.login('test-only-password','ip');
  await f.api.logout(token);await assert.rejects(f.api.orders(token));
  const b=await f.api.login('test-only-password','ip');
  f.rows.get('shippingDeskPrivate/config').version='v2';
  await assert.rejects(f.api.orders(b.token));
});
test('packing scope cannot run administration, inject URLs, or change timeframe',()=>{
  for(const action of ['config','upload','inventory','provide-document','shell'])assert.throws(()=>validateCommand(action,{}));
  assert.deepEqual(validateCommand('refresh',{days:30}),{days:3});
  assert.throws(()=>validateCommand('process',{key:'../../config.json',fingerprint:'a'.repeat(64)}));
  assert.throws(()=>validateCommand('preview',{key:'Coupang:123',options:{carrier:'https://other'}}));
  assert.equal(validateCommand('document-link',{key:'MOMO:66101900908127:001,002,003'}).key,'MOMO:66101900908127:001,002,003');
  assert.throws(()=>validateCommand('document-link',{key:'MOMO:123:001,,003'}));
  assert.throws(()=>validateCommand('document-link',{key:'MOMO:123:001/secret'}));
});
test('queue is idempotent and each result is bound to the creating session',async()=>{
  const f=fixture(),a=await f.api.login('test-only-password','a'),b=await f.api.login('test-only-password','b');
  const input={command:'handling',body:{key:'Coupang:123',action:'printed'},requestId:'request-1234567890'};
  const one=await f.api.enqueue(a.token,input),two=await f.api.enqueue(a.token,input);assert.equal(one.jobId,two.jobId);
  await assert.rejects(f.api.result(b.token,one.jobId));
  await assert.rejects(f.api.enqueue(a.token,{...input,body:{key:'Coupang:123',action:'shipped'}}));
  await assert.rejects(f.api.poll('bad'));
  const {job}=await f.api.poll(f.agent);assert.equal(job.id,one.jobId);
  assert.equal((await f.api.poll(f.agent)).job,null);
  await f.api.complete(f.agent,job.id,job.claim,{ok:true});
  assert.equal((await f.api.result(a.token,job.id)).status,'done');
});
test('offline agent blocks requests, revoked sessions cannot execute queued jobs',async()=>{
  const f=fixture(),{token}=await f.api.login('test-only-password','a');
  const r=await f.api.enqueue(token,{command:'refresh',body:{},requestId:'refresh-123456789'});
  await f.api.logout(token);assert.equal((await f.api.poll(f.agent)).job,null);
  assert.equal(f.rows.get('shippingDeskJobs/'+r.jobId).status,'error');
  const b=await f.api.login('test-only-password','b');f.advance(91000);
  await assert.rejects(f.api.enqueue(b.token,{command:'refresh',body:{},requestId:'refresh-123456780'}));
});
test('signed document is bound to active packing session and expires',async()=>{
  const f=fixture(),{token}=await f.api.login('test-only-password','a'),owner=await f.api.session(token),id='a'.repeat(64),ticket='b'.repeat(43);
  f.rows.set('shippingDeskJobs/'+id,{owner:owner.id,status:'done',expiresAtMs:Date.now()+10000,documentTicketHash:hash(ticket)});
  assert(await f.api.document(id,ticket));
  await assert.rejects(f.api.document(id,'x'.repeat(43)));
  await f.api.logout(token);await assert.rejects(f.api.document(id,ticket));
});
test('login attempts are limited before doing password work',async()=>{
  const f=fixture();for(let i=0;i<12;i++)await assert.rejects(f.api.login('wrong','attacker'));
  await assert.rejects(f.api.login('test-only-password','attacker'),e=>e.status===429);
});

const invoice={action:'enqueue',command:'shopee-invoice',requestId:crypto.randomUUID(),
  body:{key:'EasyStore:123',orderNo:'261200XY000031',tracking:'SPX-TW-0123',version:crypto.randomUUID()}};
test('Shopee invoice requests accept only a matching identifier format and a v4 selection version',()=>{
  const {command,body}=invoice;
  assert.deepEqual(validateCommand(command,body),body);
  for(const tracking of ['A-12','a'.repeat(64)])assert.equal(validateCommand(command,{...body,tracking}).tracking,tracking);
  const malformed=[null,[],Object.create(body),{...body,amount:1},{...body,buyer:'other'},{...body,uid:'manager'}];
  for(const k of Object.keys(body)){
    const missing={...body};delete missing[k];
    malformed.push(missing,{...body,[k]:[body[k]]},{...body,[k]:body[k]+'\n'});
  }
  for(const [field,values] of Object.entries({
    key:['Coupang:123','MOMO:123:001','EasyStore:','EasyStore:1/2','EasyStore:'+'1'.repeat(31)],
    orderNo:['#123','261200xy000031','261200XY0000310','261200XY00003'],
    tracking:['','abc','A'.repeat(65),'SPX 123','台中123','123/456','A_BC'],
    version:['review-'+body.version,'bad',body.version.slice(0,14)+'1'+body.version.slice(15),
      body.version.slice(0,19)+'0'+body.version.slice(20)]
  }))for(const v of values)malformed.push({...body,[field]:v});
  for(const input of malformed)assert.throws(()=>validateCommand(command,input),{status:400});
});
test('only a valid desktop session can submit or retrieve its own Shopee invoice job through packing login',async()=>{
  const f=fixture(),mobile=await f.api.login('test-only-password','m');
  const desktop=await f.api.login('test-only-password','d','desktop');
  await assert.rejects(f.api.enqueue(mobile.token,invoice),{status:403});
  await assert.rejects(f.api.enqueue(desktop.token,{...invoice,operator:'manager'}),{status:400});
  await assert.rejects(f.api.enqueue(desktop.token,{...invoice,requestId:[invoice.requestId]}),{status:400});
  assert.equal((await f.api.poll(f.agent)).job,null);
  const job=await f.api.enqueue(desktop.token,invoice);
  assert.deepEqual(await f.api.enqueue(desktop.token,invoice),job);
  await assert.rejects(f.api.result(mobile.token,job.jobId),{status:404});
  await assert.rejects(f.api.enqueue(desktop.token,{...invoice,body:{...invoice.body,tracking:'OTHER'}}),{status:409});
  const {job:work}=await f.api.poll(f.agent);
  assert.equal(work.command,invoice.command);
  assert.deepEqual(work.body,invoice.body);
  assert.equal((await f.api.poll(f.agent)).job,null);
  const next=await f.api.enqueue(desktop.token,{...invoice,requestId:crypto.randomUUID()});
  f.rows.get('shippingDeskSessions/'+hash(desktop.token)).desktop=false;
  assert.equal((await f.api.poll(f.agent)).job,null);
  assert.equal(f.rows.get('shippingDeskJobs/'+next.jobId).status,'error');
});
test('a current manager identity also supports the same narrow Shopee invoice command',async()=>{
  const f=fixture(),token='valid.system.token';
  let allowed=true;
  const api=createAccess({db:f.db,requireManager:async req=>{
    assert.equal(req.headers.authorization,'Bearer '+token);
    if(!allowed)throw Error('denied');
    return {uid:'operator',auth_time:10,exp:Math.floor(Date.now()/1000)+3600};
  }});
  const {jobId}=await api.enqueue(token,invoice);
  const {job}=await api.poll(f.agent);
  assert.equal(job.id,jobId);
  assert.deepEqual(job.body,invoice.body);
  allowed=false;
  await assert.rejects(api.enqueue(token,invoice),/denied/);
  await assert.rejects(api.result(token,jobId),/denied/);
});

const placeholder='https://s3.dualstack.ap-southeast-1.amazonaws.com/eesb.public/images/products/no_image.png';
function photoFixture(products, catalog) {
  const f=fixture(), queries=[];
  if (catalog) f.rows.set('opsSettings/easyStoreCatalogSync',{ok:true,runId:'current'});
  const collection=f.db.collection;
  f.db.collection=name=>!['opsInternalProducts','opsEasyStoreCatalog'].includes(name)?collection(name):{
    where(field,op,skus) {
      queries.push({field,op,skus});
      return {select(...fields) {
        return {async get() {
          const rows=(name==='opsInternalProducts'?products():catalog()).filter(row=>skus.includes(row[field]));
          return {docs:rows.map(row=>({data:()=>Object.fromEntries(fields.map(k=>[k,row[k]]))}))};
        }};
      }};
    }
  };
  return {...f,queries};
}

test('TG08: use a verified packing reference only for the exact yellow line, including cached reads',async()=>{
  const name='AROMA TG-08 桌面數字電吉他音箱｜柚子樂器-黃色';
  const item={sku:'2040930-4',name,variant:'',image:placeholder};
  const main='https://shop.test/black.jpg', original='https://shop.test/order-yellow.jpg';
  const f=photoFixture(()=>[{internalSku:'2040903-4',imageUrl:main}],()=>[
    {sku:item.sku,syncRunId:'current',productName:'AROMA TG-08 桌上型電吉他音箱',variantName:'黃色',
      productVariantCount:4,variantImageUrls:[],parentImageUrls:[main]},
    {sku:item.sku,syncRunId:'old',variantImageUrls:[main]}
  ]);
  const snapshot={orders:[{items:[item,{...item,variant:'紅色'}, {...item,name:name.replace('黃色','白色')},
    {...item,name:name.replace('08','08-Pro')},{...item,name:name.replace('AROMA','Other')},
    {...item,sku:'2040930-1'},{...item,image:original},{...item,image:main,imageSource:'商品主圖'}]}]};
  await f.api.updateSnapshot(f.agent,snapshot);
  const {token}=await f.api.login('test-only-password','ip');
  for(let i=0;i<2;i++){
    const items=(await f.api.orders(token)).orders[0].items;
    assert.equal(items[0].imageSource,'參考圖');
    assert.match(items[0].image,/^https:\/\/melodicamusicstore\.com\/cdn\/shop\/files\/4_48e4f9da/);
    assert.equal(items[0].imageVariant,'黃色');
    assert.equal(items[0].variant,'');
    assert.ok(items.slice(1,6).every(row=>row.image===''));
    assert.equal(items[6].image,original);
    assert.equal(items[7].image,items[0].image);
  }
  assert.equal(f.queries.length,2);
  assert.deepEqual(f.rows.get('shippingDeskPrivate/state').snapshot,snapshot);
});

test('missing internal SKU uses only unique current store variants or a single-option main',async()=>{
  const image='https://shop.test/variant.jpg',main='https://shop.test/parent.jpg';
  const current={syncRunId:'current',variantImageUrls:[image],productVariantCount:4,parentImageUrls:[main]};
  const f=photoFixture(()=>[{internalSku:'DISABLED',enabled:false},{internalSku:'EMPTY'}],()=>[
    ...['exact','dup','dup','disabled','empty'].map(sku=>({...current,sku})),
    {...current,sku:'stale',syncRunId:'old'},
    {...current,sku:'multi',variantImageUrls:[placeholder]},
    {...current,sku:'single',variantImageUrls:[],productVariantCount:1},
    {...current,sku:'2040930-4',productName:'AROMA TG-08',variantName:'黑色'}
  ].map(r=>({...r,sku:r.sku.toUpperCase()})));
  const items=['exact','dup','disabled','stale','multi','single','empty','2040930-4'].map(sku=>({sku,name:'AROMA TG-08 音箱-黃色'}));
  await f.api.updateSnapshot(f.agent,{orders:[{items}]});
  const {token}=await f.api.login('test-only-password','ip');
  assert.deepEqual((await f.api.orders(token)).orders[0].items.map(i=>i.image),[image,'','','','',main,image,'']);
});

test('orders and refresh recover exact variant then labeled main without modifying saved data',async()=>{
  const variant='https://shop.test/yellow.jpg', main='https://shop.test/mallet.jpg';
  const f=photoFixture(()=>[
    {internalSku:'2040930-1',variantImageUrls:['https://shop.test/black.jpg']},
    {internalSku:'2040930-4',variantImageUrls:[placeholder,variant],imageUrl:main,averageCost:99},
    {internalSku:'2380224',variantImageUrl:placeholder,parentImageUrls:[placeholder,main]}
  ]);
  const snapshot={updated:'before',orders:[
    {key:'EasyStore:11',items:[{sku:'2040930-4',image:placeholder+'?x=1',quantity:1}]},
    {key:'EasyStore:12',handled:true,items:[{sku:'2380224',image:placeholder}]},
    {key:'EasyStore:13',items:[{sku:'2040930-1',image:'https://shop.test/order.jpg'}]}
  ]};
  await f.api.updateSnapshot(f.agent,snapshot);
  await assert.rejects(f.api.orders('invalid'));
  assert.equal(f.queries.length,0);
  const {token}=await f.api.login('test-only-password','ip');
  const first=await f.api.orders(token);
  assert.deepEqual(f.queries,[{field:'internalSku',op:'in',skus:['2040930-4','2380224']}]);
  assert.deepEqual(first.orders[0].items[0],{sku:'2040930-4',image:variant,imageSource:'規格圖',quantity:1});
  assert.deepEqual(first.orders[1].items[0],{sku:'2380224',image:main,imageSource:'商品主圖'});
  assert.deepEqual(first.orders[2],snapshot.orders[2]);
  const {jobId}=await f.api.enqueue(token,{command:'refresh',requestId:'test-photos-refresh-1'});
  const {job}=await f.api.poll(f.agent);
  await f.api.complete(f.agent,jobId,job.claim,snapshot);
  assert.deepEqual((await f.api.result(token,jobId)).result.orders,first.orders);
  assert.equal(f.queries.length,1);
  assert.deepEqual(f.rows.get('shippingDeskPrivate/state').snapshot,snapshot);
  assert.deepEqual(f.rows.get('shippingDeskJobs/'+jobId).result,snapshot);
});

test('no guessed sibling, duplicate, disabled, archived or unsafe image on the packing desk',async()=>{
  const picture='https://shop.test/image.jpg';
  const f=photoFixture(()=>[
    {internalSku:'2040930-1',imageUrl:picture},
    {internalSku:'A',imageUrl:picture},{internalSku:'A',imageUrl:picture},
    {internalSku:'B',imageUrl:picture,easyStoreMatchStatus:'duplicate-sku'},
    {internalSku:'C',enabled:false,imageUrl:picture},
    {internalSku:'D',archivedProductImageUrls:[picture],variantImageUrls:[picture],imageUrl:picture},
    {internalSku:'E',variantImageUrl:'javascript:alert(1)',imageUrls:['http://shop.test/x.jpg',placeholder]}
  ]);
  const items=['2040930-4','A','B','C','D','E',''].map(sku=>({sku,image:placeholder.toUpperCase()}));
  await f.api.updateSnapshot(f.agent,{orders:[{items}]});
  const {token}=await f.api.login('test-only-password','ip');
  const result=await f.api.orders(token);
  assert.ok(result.orders[0].items.every(item=>item.image===''&&item.imageSource===''));
});

test('catalog outage does not block orders or cache failed lookups',async()=>{
  let failed=true;
  const f=photoFixture(()=>{
    if(failed)throw Error('offline');
    return [{internalSku:'2380224',imageUrl:'https://shop.test/valid.jpg'}];
  });
  await f.api.updateSnapshot(f.agent,{orders:[{key:'EasyStore:1',items:[{sku:'2380224',image:placeholder}]}]});
  const {token}=await f.api.login('test-only-password','ip');
  const read=async()=>(await f.api.orders(token)).orders[0].items[0].image;
  assert.equal(await read(),'');
  failed=false;
  assert.equal(await read(),'https://shop.test/valid.jpg');
});
