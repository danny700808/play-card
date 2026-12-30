'use strict';
const {test}=require('node:test');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');

test('standalone staff pages offer only password entry on both phone and desktop',()=>{
  for(const file of ['shipping-desk.html','product-photos.html','inventory-count.html']){
    const html=read(file);
    assert.match(html,/type="password"/);
    assert.match(html,/>登入<\/button>/);
    assert.doesNotMatch(html,/webauthn|passkey|通行密鑰|pkOpen|lineStart|openExternalBrowser/i);
  }
  for(const file of ['shipping-desk.js','mobile-product-entry.js']) {
    assert.doesNotMatch(read(file),/passkey|webauthn|lineStart|openExternalBrowser/i);
  }
});

test('retired sign-in and enrollment requests cannot issue keys or sessions',async()=>{
  const source=read('functions/index.js'), calls=[];
  const ctx={exports:{},httpEndpoint:fn=>fn,db:{},
    inventoryCountAccess:{login:data=>{calls.push(['inventory',data.pin]);return {token:'inventory'};}},
    rateLimitPublicForm:async()=>{calls.push('limited');},
    require:name=>{assert.equal(name,'./shippingDeskAccess');return {createAccess:()=>({
      login:(pin,ip)=>{calls.push(['packing',pin,ip]);return {token:'packing'};}
    })};}};
  vm.runInNewContext(source.slice(source.indexOf('exports.inventoryCountLoginHttp ='),source.indexOf('const productPhotoAccess=')),ctx);
  const login=ctx.exports.inventoryCountLoginHttp, req={headers:{origin:'https://danny700808.github.io'},ip:'test'};
  for(const scope of ['inventory','packing']){
    for(const action of ['passkeyRegister','passkeyBegin','passkeyFinish']){
      await assert.rejects(login({action,scope},req),/密碼登入/);
    }
  }
  assert.deepEqual(calls,[]);
  assert.equal((await login({pin:'test'},req)).token,'inventory');
  assert.equal((await login({action:'passkeyPin',scope:'packing',pin:'test'},req)).token,'packing');
  assert.equal((await login({action:'passkeyPin',pin:'test'},req)).token,'inventory');
  assert.deepEqual(calls,['limited',['inventory','test'],['packing','test','test'],'limited',['inventory','test']]);
});
