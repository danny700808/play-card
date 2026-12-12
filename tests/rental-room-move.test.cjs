const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const backend=fs.readFileSync('functions/coursePortal.js','utf8');
function fixture({online=true,conflict=false,stale=false,status='scheduled',closed=false}={}){
 const writes=[],date='2026-12-12',event={id:'booking',sourceId:'booking',date,roomId:'old',type:'rental',status,startTime:'14:30',endTime:'16:00',teacherId:'',active:true,amount:300};
 const snapshot=data=>({exists:true,data:()=>data});
 const ctx={clean:v=>String(v||'').trim(),dateKey:v=>v,readScheduleVersion:async()=>1,hash:v=>v,
 resourceEvent:x=>x,normalizeScheduleStatus:v=>v,eventBlocksResource:e=>e.active!==false&&!['cancelled','leave'].includes(e.status),
 sourceId:r=>r.id,sourceActive:r=>r.active!==false,timeMinutes:t=>Number(t.slice(0,2))*60+Number(t.slice(3)),businessWindow:()=>({}),roomWithinOpeningHours:()=>!closed,roomAllowsInterval:()=>true,rentalPolicySettings:async()=>({}),overlaps:(a,b,c,d)=>a<d&&c<b,
 scheduleBundle:async()=>({rooms:[{id:'new',name:'新教室',active:true}],resourceEvents:[event,...(conflict?[{id:'other',roomId:'new',startTime:'15:30',endTime:'16:30',active:true}]:[])]}),
 scheduleVersionRef:()=>({version:true}),assertScheduleWritable(){},FieldValue:{serverTimestamp:()=>123},require:()=>({assertOpen:async()=>{}}),HttpsError:class extends Error{},
 db:{collection:name=>({doc:id=>({name,id,get:async()=>snapshot(name==='coursePortalRoomBookings'?event:{})})}),runTransaction:async fn=>fn({get:async ref=>snapshot(ref.version?{version:stale?2:1}:ref.name==='coursePortalRoomBookings'?event:{}),set:(ref,data)=>writes.push({ref,data})})}};
 vm.createContext(ctx);const start=backend.indexOf('async function adminSaveLessonSettings(');vm.runInContext(backend.slice(start,backend.indexOf('\n}',start)+2),ctx);
 return {writes,event,run:(extra={})=>ctx.adminSaveLessonSettings({kind:'rentalRoom',date,sourceEventId:'booking',bookingId:online?'booking':'',sourceRoomId:'old',roomId:'new',...extra})};
}
test('online room move updates booking, occupancy overlay and lesson settings atomically without touching money/time',async()=>{
 const f=fixture();await f.run();assert.equal(f.writes.length,4);
 assert.equal(f.writes[0].data.fields.roomId,'new');assert.equal(f.writes[1].data.roomId,'new');assert.equal(f.writes[2].data.event.roomId,'new');
 for(const {data} of f.writes)for(const key of ['amount','paymentStatus','status','startTime','endTime','date']){if(key==='date')continue;assert.equal(Object.hasOwn(data,key),false);assert.equal(Object.hasOwn(data.event||{},key),false);}
 assert.equal(f.event.amount,300);assert.equal(f.event.roomId,'old');
});
test('legacy rental moves through the same occupancy settings without inventing a booking',async()=>{const f=fixture({online:false});await f.run();assert.equal(f.writes.length,2);assert.equal(f.writes[0].data.fields.roomId,'new');});
test('occupied rooms, closed hours, completed rentals and concurrent changes do not write',async()=>{
 for(const options of [{conflict:true},{closed:true},{status:'attended'},{status:'cancelled'},{stale:true}]){const f=fixture(options);await assert.rejects(f.run());assert.equal(f.writes.length,0);}
 const f=fixture();await assert.rejects(f.run({sourceRoomId:'stale'}));assert.equal(f.writes.length,0);
});
for(const file of ['course-scheduler.js','operations-course-inline-runtime.js']){
 const text=fs.readFileSync(file,'utf8');
 test(file+': save preserves identity, time and money; failed save leaves original room unchanged',async()=>{
  for(const fail of [false,true]){
   const source={id:'x',portalBookingId:'booking',type:'rental',date:'2026-12-12',start:'14:30',duration:90,roomId:'old',rentalFee:300,status:'scheduled'},jobs=[],requests=[];
   const ctx={state:{clipboard:{}},writable:()=>true,findEvent:()=>source,rentalRoomMoveAllowed:()=>true,roomKindOf:()=> 'normal',roomById:()=>({}),eventConflictReasons:()=>[],toast(){},storedMigrationPin:()=>'',runUiOperation:(l,b,fn)=>jobs.push(fn),window:{YouziCoursePreviewData:{saveLessonSettings:async p=>{requests.push(p);if(fail)throw Error('offline');return {ok:true,fields:{roomId:'new'}};}}},materializeEvent:x=>x,renderCalendar(){},scheduleWorkspaceSave(){}};
   vm.createContext(ctx);vm.runInContext(text.slice(text.indexOf('  function moveRentalRoom('),text.indexOf('  function bindRentalRoomDrag(')),ctx);
   ctx.moveRentalRoom(source,'new',{querySelector:()=>({}),remove(){}});assert.equal(source.roomId,'old');
   if(fail)await assert.rejects(jobs[0]());else await jobs[0]();
   assert.equal(source.roomId,fail?'old':'new');assert.equal(source.rentalFee,300);assert.equal(source.duration,90);assert.equal(source.start,'14:30');assert.equal(requests[0].bookingId,'booking');assert.equal(requests[0].sourceRoomId,'old');
  }
 });
}

for(const file of ['course-scheduler.js','operations-course-inline-runtime.js'])test(file+': dragging selects a room without changing time and ignores unrelated drags',()=>{
 const text=fs.readFileSync(file,'utf8'),handlers={},moves=[],source={id:'x',roomId:'old',start:'14:30'};
 const ctx={$:()=>({addEventListener:(name,fn)=>handlers[name]=fn}),state:{clipboard:{mode:'rental-room',eventId:'x',event:source}},findEvent:()=>source,moveRentalRoom:(event,room)=>moves.push([event.start,room])};
 vm.createContext(ctx);vm.runInContext(text.slice(text.indexOf('  function bindRentalRoomDrag('),text.indexOf('  function eventAction(')),ctx);ctx.bindRentalRoomDrag();
 const drop={target:{closest:selector=>selector==='[data-slot-room]'?{dataset:{slotRoom:'new',slotTime:'18:00'}}:null},preventDefault(){}};
 handlers.drop(drop);assert.equal(moves.length,0);
 handlers.dragstart({target:{closest:()=>({dataset:{eventId:'x'}})},dataTransfer:{setData(){}}});handlers.drop(drop);assert.deepEqual(moves,[['14:30','new']]);
});
