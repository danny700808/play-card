'use strict';
const {test}=require('node:test');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');

test('staff pages retain password entry, hide setup until eligible and never start LINE',()=>{
  for(const file of ['shipping-desk.html','product-photos.html','inventory-count.html']){
    const html=read(file);
    assert.match(html,/type="password"/);
    assert.match(html,/>密碼登入<\/button>/);
    assert.match(html,/<button(?=[^>]*\bid="pkOpen")(?=[^>]*\bhidden\b)[^>]*>/);
    assert.match(html,/inventory-passkeys\.js\?v=/);
    assert.doesNotMatch(html,/lineStart|openExternalBrowser/i);
  }
  for(const file of ['shipping-desk.js','mobile-product-entry.js']) {
    assert.match(read(file),/manualEnrollment:true/);
    assert.doesNotMatch(read(file),/lineStart|openExternalBrowser/i);
  }
});

test('plain PIN entry and logout are independent of the optional passkey service',async()=>{
  const source=read('functions/index.js'), calls=[];
  const ctx={exports:{},httpEndpoint:fn=>fn,
    inventoryCountAccess:{login:data=>{calls.push(data.action||'inventory');return {token:'inventory'};}},
    rateLimitPublicForm:async()=>{calls.push('limited');},
    inventoryPasskeys:async data=>{calls.push(data.action);return {token:'optional'};}};
  vm.runInNewContext(source.slice(source.indexOf('exports.inventoryCountLoginHttp ='),source.indexOf('const productPhotoAccess=')),ctx);
  const login=ctx.exports.inventoryCountLoginHttp;
  assert.equal((await login({pin:'test'},{})).token,'inventory');
  await login({action:'logout'},{});
  assert.deepEqual(calls,['limited','inventory','limited','logout']);
  assert.equal((await login({action:'passkeyPin',pin:'test',manualEnrollment:true},{})).token,'optional');
  assert.equal(calls.at(-1),'passkeyPin');
});
