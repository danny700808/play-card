'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const script = fs.readFileSync(path.join(__dirname, '../inventory-passkeys.js'), 'utf8');
const ios = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
const safari = ios + ' Safari/604.1';
const chrome = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/139 Mobile Safari/537.36';

function fixture(userAgent, packing = true, saved = false) {
  const nodes = {}, messages = [], storage = new Map();
  let now = 0, probes = 0, attempts = 0, note = '';
  if (saved) storage.set('youzi-inventory-credential-v1', 'existing');
  const el = id => nodes[id] ??= {
    hidden:true, open:false, classList:{add(){}}, append(){}, focus(){},
    querySelector:el, after(p){note=p.textContent;}, insertAdjacentHTML(){},
    addEventListener(){}, showModal(){this.open=true;}, close(){this.open=false;}
  };
  const document = {getElementById:el, querySelector:el, createElement:()=>({}), body:el('body')};
  const window = {
    navigator:{userAgent, maxTouchPoints:5}, innerWidth:375, isSecureContext:true,
    HTMLDialogElement:class {showModal(){}},
    SimpleWebAuthnBrowser:{
      browserSupportsWebAuthn(){probes++;return true;},
      async startRegistration(){attempts++;throw Object.assign(Error('cancel'),{name:'NotAllowedError'});}
    }
  };
  window.top = window.self = window;
  const localStorage = {
    getItem:key=>storage.get(key), setItem:(key,value)=>storage.set(key,value), removeItem:key=>storage.delete(key)
  };
  vm.runInNewContext(script, {window, document, localStorage, Date:{now:()=>now},
    location:{origin:'https://danny700808.github.io'}});
  const ui = window.createInventoryPasskeyUI({packing, message:m=>messages.push(m)});
  return {ui, el, note, probes, messages, attempts:()=>attempts, expire:()=>{now+=300001;}};
}

const offer = {enrollment:{user:{id:'test'}}};
test('touch desktops and tablets use the original password path even with a saved key',()=>{
  for (const ua of ['Windows NT 10.0; Win64; x64', 'Macintosh; Intel Mac OS X', 'iPad Mobile Safari/604.1', 'Android 13 Safari/537.36']) {
    for (const packing of [false,true]) {
      const t = fixture(ua,packing,true);
      assert.equal(t.ui,null);
      assert.equal(t.note,'');
      assert.equal(t.probes,0);
    }
  }
});
test('LINE and embedded browsers get a password-only login and an external browser hint',()=>{
  for (const ua of [ios, safari+' Line/16.0', chrome+' Line/16.0', chrome+'; wv)']) {
    const t = fixture(ua,true,true);
    assert.equal(t.ui,null);
    assert.equal(t.probes,0);
    assert.match(t.note,ua.includes('iPhone') ? /Safari/ : /Chrome/);
  }
});
test('fresh, returning and repeat PIN logins never auto-open setup in any phone tool',async()=>{
  for (const ua of [safari,chrome]) for (const packing of [false,true]) for (const saved of [false,true]) {
    const t=fixture(ua,packing,saved);
    for (let i=0; i<2; i++){
      t.ui.offer(offer);
      assert.equal(t.el('pkOpen').hidden,false);
      assert.equal(t.el('pkDialog').open,false);
      t.el('pkName').value='手機';
      await t.el('pkForm').onsubmit({preventDefault(){}});
      assert.equal(t.attempts(),0);
      t.el('pkOpen').onclick();
      assert.equal(t.el('pkDialog').open,true);
      t.el('pkSkip').onclick();
      assert.equal(t.el('pkDialog').open,false);
    }
    t.ui.offer({token:'authenticated-with-passkey'});
    assert.equal(t.el('pkOpen').hidden,true);
    assert.equal(t.el('pkDialog').open,false);
  }
});
test('phone verification cancellation returns to work and still allows manual setup',async()=>{
  for (const ua of [safari,chrome]) {
    const t = fixture(ua);
    t.ui.offer(offer);
    assert.equal(t.el('pkDialog').open,false);
    t.el('pkOpen').onclick();
    assert.equal(t.el('pkDialog').open,true);
    t.el('pkName').value = '門市測試';
    await t.el('pkForm').onsubmit({preventDefault(){}});
    assert.equal(t.attempts(),1);
    assert.equal(t.el('pkDialog').open,false);
    assert.match(t.messages.at(-1),/可繼續操作/);
    t.ui.offer(offer);
    assert.equal(t.el('pkDialog').open,false);
    assert.equal(t.el('pkOpen').hidden,false);
    t.el('pkOpen').onclick();
    assert.equal(t.el('pkDialog').open,true);
    t.el('pkSkip').onclick();
    t.ui.offer(offer);
    assert.equal(t.el('pkDialog').open,false);
  }
});
test('a stale enrollment is closed before invoking the OS prompt',async()=>{
  const t = fixture(safari,false);
  t.ui.offer(offer);
  t.el('pkOpen').onclick();
  t.el('pkName').value = '手機';
  t.expire();
  await t.el('pkForm').onsubmit({preventDefault(){}});
  assert.equal(t.attempts(),0);
  assert.equal(t.el('pkDialog').open,false);
  assert.equal(t.el('pkOpen').hidden,true);
  assert.match(t.messages.at(-1),/重新用密碼登入/);
});
