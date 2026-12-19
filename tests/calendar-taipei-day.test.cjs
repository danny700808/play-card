'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'), fs=require('node:fs'), path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../operations-course-inline-runtime.js'),'utf8').replace(/\r\n/g,'\n');
function section(a,b){
  const start=src.indexOf(a),end=src.indexOf(b,start+1);
  assert.ok(start>=0&&end>start,a);
  return src.slice(start,end);
}

function fixture(useInline=true){
  let now=Date.parse('2026-12-18T17:00:00Z'),timer,resolveCloud;
  const events={},renders=[],requests=[],snapshot={version:3,currentDate:'2026-12-18',events:[{date:'2026-12-18'}]};
  class Clock extends Date{
    constructor(...args){super(...(args.length?args:[now]));}
    static now(){return now;}
  }
  const listen=(name,fn)=>{(events[name]??=[]).push(fn);};
  const fire=(name,e={})=>events[name].forEach(fn=>fn(e));
  const noop=()=>{},node={classList:{add:noop,remove:noop,toggle:noop},addEventListener:noop};
  const document={hidden:false,body:{isConnected:true,classList:node.classList},addEventListener:listen};
  const window={document,location:{origin:'https://example.test'},__YOUZI_COURSE_INLINE_MODE__:true,
    __YOUZI_COURSE_INLINE_BOOTSTRAP_STATE__:useInline?snapshot:null,
    addEventListener:listen,clearTimeout:noop,setTimeout:(fn,ms)=>{timer={fn,ms};},setInterval:noop,scrollTo:noop,
    YouziCoursePreviewData:{loadPublished:opts=>{requests.push(opts.anchorDate);return new Promise(r=>{resolveCloud=r;});}}};
  const c={window,document,Date:Clock,localStorage:{removeItem:noop},$:()=>node,$$:()=>[],clearTimeout:noop,
    clone:structuredClone,normalizeState:x=>x,preserveWorkspaceConfiguration:x=>x,loadFormalCache:()=>structuredClone(snapshot),
    currentView:'calendar',weekMode:false,weekAnchor:'',mobileAdmin:()=>false,requestedView:()=> 'calendar',
    state:null,formalState:null,embeddedMode:true,workspaceSaveTimer:0,operationRunning:false,loadingMigration:false,
    calendarBootstrapLoading:false,workspaceLoadPromise:null,calendarPartial:()=>false,refreshIrregularList:noop,
    payrollEntryOnly:false,closeModal:noop,loadMigrationFromMirror:noop,bindMobileCalendar:noop,bindEvents:noop,
    refreshFormOptions:noop,updateModeUI:noop,requestPersistentStorage:noop,watchRoomOrder:noop,clean:String,
    setWeekMode:flag=>{c.weekMode=flag;},renderCalendar:()=>renders.push(c.state.currentDate)};
  vm.runInNewContext([
    section('  var taipeiDate=', '  function shiftDate('),
    section('  var calendarDay=', '  function isReadOnly('),
    section('  function switchView(', '  function slotPolicy('),
    section('  function calendarRangeReady(', '  function bindEvents('),
    section("    window.addEventListener('message',function(event){","\n  }\n\n  function init(){"),
    section('  function init(){', '  if(window.__YOUZI_COURSE_INLINE_MODE__)init();'),
    'init();'
  ].join('\n'),c);
  return {c,fire,renders,requests,snapshot,clock:t=>{now=Date.parse(t);},timer:()=>timer,
    finish:async date=>{resolveCloud({currentDate:date,dataMeta:{partial:true},events:[]});await c.workspaceLoadPromise;}};
}
for(const inline of [true,false])test((inline?'workspace':'formal cache')+' opens and requests the Taiwan day before navigation messages',async()=>{
  const f=fixture(inline);
  assert.deepEqual(f.requests,['2026-12-19']);
  assert.deepEqual(f.renders,['2026-12-19']);
  await f.finish('2026-12-18');
  assert.equal(f.c.state.currentDate,'2026-12-19');
  assert.equal(f.snapshot.events[0].date,'2026-12-18');
});
test('manual browsing survives a late response and same-day focus until calendar re-entry',async()=>{
  const f=fixture();f.c.state.currentDate='2026-12-21';await f.finish('2026-12-19');
  f.fire('focus');assert.equal(f.c.state.currentDate,'2026-12-21');
  f.c.weekMode=true;
  const data={type:'youzi-course-view',view:'calendar'};
  f.fire('message',{origin:'https://other.test',data});
  assert.equal(f.c.state.currentDate,'2026-12-21');
  f.fire('message',{origin:f.c.window.location.origin,data});
  assert.equal(f.c.state.currentDate,'2026-12-19');
  assert.equal(f.c.weekMode,false);assert.equal(f.c.weekAnchor,'2026-12-19');
  f.c.state.currentDate='2026-12-15';f.fire('pageshow',{persisted:true});
  assert.equal(f.renders.at(-1),'2026-12-19');
});
test('Taiwan midnight rolls the open day forward even during an in-flight request',async()=>{
  const f=fixture();assert.equal(f.timer().ms,23*3600000+50);
  f.clock('2026-12-19T15:59:59.999Z');f.fire('focus');assert.equal(f.c.state.currentDate,'2026-12-19');
  f.clock('2026-12-19T16:00:00.050Z');f.timer().fn();assert.equal(f.renders.at(-1),'2026-12-20');
  await f.finish('2026-12-19');assert.equal(f.c.state.currentDate,'2026-12-20');
});
test('sleep, hidden tabs, detached workspace and year rollover',()=>{
  const f=fixture();f.c.document.hidden=true;f.clock('2026-12-31T16:01:00Z');f.timer().fn();
  assert.equal(f.renders.length,1);
  f.c.document.hidden=false;f.fire('visibilitychange');assert.equal(f.renders.at(-1),'2027-01-01');
  f.c.document.body.isConnected=false;f.clock('2027-01-01T16:01:00Z');f.fire('focus');assert.equal(f.renders.length,2);
  f.c.document.body.isConnected=true;f.c.switchView('calendar',true);assert.equal(f.renders.at(-1),'2027-01-02');
});
