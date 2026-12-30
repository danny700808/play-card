'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {database}=require('./helpers/security-fixtures.cjs');
const {createInventoryCountAccess}=require('../functions/inventoryCountAccess');
const {createInventoryPasskeys}=require('../functions/inventoryPasskeys');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const pin='example-only';
const caller={headers:{origin:'https://danny700808.github.io'}};
const manager={headers:{authorization:'fake-admin'}};
function fixture(){
  const settings='opsSettings/inventoryCount';
  const f=database({[settings]:{enabled:true,pinHash:hash(pin)}});
  let clock=Date.now();
  const now=()=>clock;
  const access=createInventoryCountAccess({...f,now});
  const api=createInventoryPasskeys({
    ...f,now,access,rateLimit:async()=>{},
    requireManager:async req=>{if(req!==manager)throw Error('unauthorized');return {uid:'admin'};},
    verifier:{
      generateRegistrationOptions:async options=>{
        assert.equal(options.authenticatorSelection.userVerification,'required');
        assert.equal(options.authenticatorSelection.residentKey,'required');
        return {challenge:'new-key',user:{id:'fixture-handle'}};
      },
      verifyRegistrationResponse:async o=>{
        assert.equal(o.expectedOrigin,caller.headers.origin);
        assert.equal(o.expectedChallenge,'new-key');
        assert.equal(o.requireUserVerification,true);
        return {verified:true,registrationInfo:{credential:{id:o.response.id,publicKey:Buffer.from('fixture'),counter:0}}};
      },
      generateAuthenticationOptions:async o=>{
        assert.equal(o.userVerification,'required');
        return {challenge:'login'};
      },
      verifyAuthenticationResponse:async o=>{
        assert.equal(o.expectedChallenge,'login');
        assert.equal(o.expectedRPID,'danny700808.github.io');
        assert.equal(o.requireUserVerification,true);
        return {verified:!o.response.cancel,authenticationInfo:{newCounter:o.credential.counter+1}};
      }
    }
  });
  const post=(action,data={},req=caller)=>api({action,...data},req);
  const start=async()=> (await post('passkeyPin',{pin,manualEnrollment:true})).token;
  const reg=(token,id='idA',label='門市 A')=>post('passkeyRegister',{token,label,response:{id,rawId:id}});
  const challenge=async()=> (await post('passkeyBegin')).ticket;
  const login=async(id='idA',ticket=null,fields={})=>post('passkeyFinish',{ticket:ticket||await challenge(),response:{id,rawId:id,...fields}});
  const revoke=(id='idA')=>post('passkeyRevoke',{id:hash(id)},manager);
  return {f,access,post,start,reg,challenge,login,revoke,advance:ms=>clock+=ms,setting:f.rows.get(settings)};
}
test('cached pre-manual pages can use the PIN but never get auto-prompt options',async()=>{
  const x=fixture();
  x.f.rows.set('shippingDeskPrivate/config',{enabled:true,version:'v1'});
  const desk=require('../functions/shippingDeskAccess').createAccess(x.f);
  for(const scope of ['inventory','packing']){
    const r=await x.post('passkeyPin',{pin,scope});
    assert.ok(r.token);
    assert.equal(r.enrollment,undefined);
    await (scope==='packing'?desk:x.access).session(r.token);
    await assert.rejects(x.post('passkeyRegister',{scope,token:r.token,label:'測試',response:{id:'x',rawId:'x'}}),/逾時/);
  }
});
test('PIN required for enrollment, correct site only, fresh and one time',async()=>{
  const x=fixture();
  await assert.rejects(x.post('passkeyPin',{pin:'wrong'}),/不正確/);
  await assert.rejects(x.post('passkeyPin',{pin},{headers:{origin:'https://example.com'}}),/入口/);
  await assert.rejects(x.reg((await x.access.login({pin})).token),/逾時/);
  const token=await x.start();
  await assert.rejects(x.reg(token,'idA',' '),/辨識名稱/);
  await x.reg(token);
  await assert.rejects(x.reg(token,'idB'),/逾時/);
  const second=await x.start();
  await assert.rejects(x.reg(second),/已登記/);
  x.advance(301000);
  await assert.rejects(x.reg(second,'idB'),/逾時/);
  await x.access.session(second);
});
test('challenge cannot be replayed, forged or used after expiration',async()=>{
  const x=fixture();await x.reg(await x.start());
  const ticket=await x.challenge();
  await assert.rejects(x.login('idA',ticket,{cancel:true}),/無法使用/);
  await assert.rejects(x.login('idA',ticket),/逾時/);
  await assert.rejects(x.login('idA',null,{response:{userHandle:'wrong'}}),/無法使用/);
  const t=await x.challenge();
  const result=await Promise.allSettled([x.login('idA',t),x.login('idA',t)]);
  assert.equal(result.filter(z=>z.status==='fulfilled').length,1);
  const expired=await x.challenge();x.advance(181000);
  await assert.rejects(x.login('idA',expired),/逾時/);
  await assert.rejects(x.login('other'),/無法使用/);
});
test('manager can list and revoke a single key, including open key sessions',async()=>{
  const x=fixture();const token=await x.start();
  await x.reg(token);await x.reg(await x.start(),'idB','門市 B');
  const a=await x.login(),b=await x.login('idB');
  await x.access.session(a.token);
  await assert.rejects(x.reg(a.token,'idC'),/逾時/);
  await assert.rejects(x.post('passkeyList',{token}),/unauthorized/);
  await assert.rejects(x.post('passkeyRevoke',{token,id:hash('idA')}),/unauthorized/);
  const {items}=await x.post('passkeyList',{},manager);
  assert.equal(items.length,2);
  assert.deepEqual(Object.keys(items[0]).sort(),['createdAtMs','current','id','label','lastUsedAtMs']);
  await x.revoke();await x.revoke();
  await assert.rejects(x.access.session(a.token),/失效/);
  await assert.rejects(x.login(),/無法使用/);
  await x.access.session(b.token);await x.access.session(token);
  assert.equal((await x.post('passkeyList',{},manager)).items.length,1);
});
test('PIN rotation, disabled portal and session expiry remain effective',async()=>{
  const x=fixture();await x.reg(await x.start());
  const {token}=await x.login();
  x.advance(8*3600000+1);
  await assert.rejects(x.access.session(token),/失效/);
  const t=await x.challenge();
  x.setting.enabled=false;
  await assert.rejects(x.login('idA',t),/啟用/);
  x.setting.enabled=true;
  const open=(await x.login()).token,unsaved=await x.start();
  x.setting.pinHash=hash('changed');
  await assert.rejects(x.reg(unsaved,'idD'),/逾時/);
  await assert.rejects(x.login(),/無法使用/);
  await assert.rejects(x.access.session(open),/失效/);
});
test('shared credential enters packing only with a fresh desk challenge and an enabled desk',async()=>{
  const x=fixture(), path='shippingDeskPrivate/config';
  const scope='packing';
  const desk=require('../functions/shippingDeskAccess').createAccess(x.f);
  const begin=async()=>(await x.post('passkeyBegin',{scope})).ticket;
  const finish=async(ticket)=>x.post('passkeyFinish',{scope,ticket,response:{id:'idA',rawId:'idA'}});
  await x.reg(await x.start());
  await assert.rejects(begin(),/包貨入口/);
  x.f.rows.set(path,{enabled:true,version:1});
  await assert.rejects(finish(await x.challenge()),/逾時/);
  await assert.rejects(x.login('idA',await begin()),/逾時/);
  let ticket=await begin();
  x.f.rows.get(path).version=2;
  await assert.rejects(finish(ticket),/逾時/);
  const a=await finish(await begin()),b=await x.login();
  assert.equal((await desk.session(a.token)).scope,'packing');
  await assert.rejects(x.access.session(a.token),/失效/);
  await assert.rejects(desk.session(b.token),/失效/);
  await x.revoke();
  await assert.rejects(x.access.session(b.token),/失效/);
  await assert.rejects(desk.session(a.token),/失效/);
});
test('enrollment from the packing login uses the desk PIN and respects disabled and logged-out sessions',async()=>{
  const x=fixture(),path='shippingDeskPrivate/config';
  const scope='packing',desk=require('../functions/shippingDeskAccess').createAccess(x.f);
  const initial=()=>x.post('passkeyPin',{pin,scope,manualEnrollment:true});
  const finish=token=>x.post('passkeyRegister',{token,scope,label:'包貨',response:{id:'idA',rawId:'idA'}});
  await assert.rejects(initial(),/尚未開放/);
  x.f.rows.set(path,{enabled:true,version:'v1'});
  await assert.rejects(x.post('passkeyPin',{pin:'wrong',scope}),/不正確/);
  const a=await initial();
  await assert.rejects(x.reg(a.token),/逾時/);
  await desk.logout(a.token);
  await assert.rejects(finish(a.token),/逾時/);
  const b=await initial();
  await finish(b.token);
  await x.access.session((await x.login()).token);
  assert.equal((await desk.session(b.token)).scope,'packing');
  assert.equal((await x.post('passkeyList',{},manager)).items[0].label,'包貨');
});
test('mobile requests return SKU, stock and thumbnail without all galleries or private costs',async()=>{
  const x=fixture();
  x.f.rows.set('opsInternalProducts/i',{internalSku:'S',currentStock:0,internalName:'測試',latestPurchaseCost:45,physicalImageUrls:['A'],imageUrls:['B'],variantImageUrls:['C'],productVideos:[{url:'V',private:'hidden'}]});
  const token=await x.start();
  await assert.rejects(x.access.products({action:'mobile-count'},caller),/密碼/);
  for(const action of ['mobile-count','mobile-media']){
    const [item]=(await x.access.products({action,token},caller)).products;
    const want={internalSku:'S',id:'i',currentStock:0,internalName:'測試',detailThumbnailUrl:'C'};
    assert.deepEqual(item,want);
  }
  const query={action:'mobile-uploads',productId:'i'};
  await assert.rejects(x.access.products(query,caller),/密碼/);
  await assert.rejects(x.access.products({...query,token,productId:'a/b/c'},caller),/選取/);
  assert.deepEqual(await x.access.products({...query,token},caller),
    {ok:true,id:'i',physicalImageUrls:['A'],productVideos:[{url:'V'}]});
  assert.deepEqual((await x.access.products({token},caller)).products[0].physicalImageUrls,['A']);
  x.f.rows.get('opsInternalProducts/i').enabled=false;
  await assert.rejects(x.access.products({...query,token},caller),/找不到/);
});
