'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const runtime = fs.readFileSync(require.resolve('../operations-course-inline-runtime.js'), 'utf8');
const section = (from,to) => runtime.slice(runtime.indexOf(from), runtime.indexOf(to,runtime.indexOf(from)));
const ordering = section('  var roomOrderRef=', '  function bindRoomReorder')
  + runtime.match(/  function activeRooms\(\)\{[^\n]+/)[0]
  + section('  function calendarRooms()', '  function desktopCalendar');

test('desktop seeds shared order once, and a drag updates open and new phones', async () => {
  let data = null;
  const listeners = [];
  const snapshot = () => ({exists:!!data, data:()=>data, metadata:{fromCache:false}});
  const ref = {
    onSnapshot(options,receive){listeners.push(receive);receive(snapshot());return ()=>{};},
    firestore:{async runTransaction(update){
      let next;
      await update({get:async()=>snapshot(),set:(_,value)=>{next=value;}});
      if(next){data=next;listeners.forEach(receive=>receive(snapshot()));}
    }}
  };
  function device(mobile,previous){
    const rooms=['A','B','C','video'].map((id,index)=>({id,name:id,sort:index}));
    const firebase={apps:[{}],auth:()=>({onAuthStateChanged:fn=>fn({uid:'manager'})}),
      firestore:()=>({collection:()=>({doc:()=>ref})})};
    const ctx={state:{rooms},window:{firebase},currentView:'calendar',desktopCalendar:()=>!mobile,
      mobileAdmin:()=>mobile,isSandbox:()=>true,roomKindOf:r=>r.id==='video'?'video':'normal',
      clean:String,bySort:(a,b)=>a.sort-b.sort,unique:values=>Array.from(new Set(values)),
      renderCalendar(){},toast(){},ROOM_ORDER_KEY:'order',readSavedOrder:()=>previous,
      localStorage:{setItem:(_,json)=>{previous=JSON.parse(json);}}};
    vm.runInNewContext(ordering,ctx);
    ctx.watchRoomOrder();
    return ctx;
  }
  const ids=device=>Array.from(device.calendarRooms(),r=>r.id);
  const phone=device(true,['B','A','C']);
  assert.equal(data,null);
  const desktop=device(false,['C','A','B','video']);
  await new Promise(setImmediate);
  assert.deepEqual(ids(phone),['C','A','B']);
  assert.equal(await desktop.reorderRoomColumns('B','C',false),true);
  assert.deepEqual(ids(desktop),['B','C','A','video']);
  assert.deepEqual(ids(phone),['B','C','A']);
  assert.deepEqual(ids(device(true,['A','C','B'])),['B','C','A']);
});
