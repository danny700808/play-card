'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
process.env.GCLOUD_PROJECT='youzi-c1b74';
const functions=require('../functions/courseLoginIndexV3');
test('every website HTTP and callable handler has a Taiwan deployment',()=>{
  let count=0, legacy=0;
  for(const [name,fn] of Object.entries(functions)){
    const endpoint=JSON.parse(JSON.stringify(fn.__endpoint));
    if(!endpoint?.httpsTrigger&&!endpoint?.callableTrigger)continue;
    count++;
    assert(endpoint.region.includes('asia-east1'),name);
    assert(!endpoint.minInstances||endpoint.minInstances===0,name+' must not enable paid idle instances');
    if(endpoint.region.includes('us-central1'))legacy++;
    assert(endpoint.region.every(r=>['asia-east1','us-central1'].includes(r)),name);
  }
  assert(count>=199);
  assert.equal(legacy,149,'retain current compatibility routes during the staged rollout');
});
test('all scheduled jobs and document triggers execute only in Taiwan',()=>{
  for(const [name,fn] of Object.entries(functions)){
    const endpoint=JSON.parse(JSON.stringify(fn.__endpoint));
    if(endpoint&&!endpoint.httpsTrigger&&!endpoint.callableTrigger)assert.deepEqual(endpoint.region,['asia-east1'],name);
  }
});
