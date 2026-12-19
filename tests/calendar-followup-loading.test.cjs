'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('fs');const vm=require('vm');
const source=fs.readFileSync('operations-course-inline-runtime.js','utf8');
function harness(){
 let finish,calls=0;const nodes={};
 const ctx={currentView:"calendar",followupStopsCache:[],clean:String,esc:String,followupRows:()=>[],state:{irregularCourses:[],stoppedCourseReceivables:[]},calendarBootstrapLoading:false,calendarPartial:()=>true,desktopCalendar:()=>true,Date,Promise,renderCalendar:()=>{},renderFollowupCounts:()=>{},$:id=>nodes[id]||(nodes[id]={value:'',classList:{remove(){}}}),afterWorkspaceReady:()=>{throw Error('unexpected full history load');},irregularRows:()=>[],openModal:()=>{},window:{location:{hash:'#course-calendar'},document:{hidden:false},YouziCoursePreviewData:{loadCalendarFollowupState:()=>{calls++;return new Promise(resolve=>finish=resolve);}}}};
 vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('  var followupMonthFilter='),source.indexOf('  function weekStartKey')),ctx);
 return {ctx,resolve:x=>finish(x),calls:()=>calls};
}
test('partial calendar opens irregular list without requesting full workspace',()=>{const {ctx}=harness();ctx.openFollowupList('day');ctx.openFollowupList('week');});
test('concurrent refresh shares request and updates only followup state',async()=>{
 const h=harness();h.ctx.state.tuitionPeriods=[{id:'keep-history'}];const first=h.ctx.refreshIrregularList(),second=h.ctx.refreshIrregularList();assert.equal(first,second);assert.equal(h.calls(),1);
 h.resolve({irregularCourses:[{id:'new'}],stoppedCourseReceivables:[{id:'stop'}]});await first;
 assert.equal(h.ctx.state.irregularCourses[0].id,'new');assert.equal(h.ctx.state.stoppedCourseReceivables[0].id,'stop');assert.equal(h.ctx.state.tuitionPeriods[0].id,'keep-history');
 await h.ctx.refreshIrregularList();assert.equal(h.calls(),1);
 h.ctx.irregularLoadedAt=0;const next=h.ctx.refreshIrregularList();assert.equal(h.calls(),2);h.resolve({irregularCourses:[],stoppedCourseReceivables:[]});await next;assert.equal(h.ctx.state.irregularCourses.length,0);
});
test('failed refresh can retry without replacing existing data',async()=>{
 const h=harness();h.ctx.window.YouziCoursePreviewData.loadCalendarFollowupState=async()=>{throw Error('offline');};await h.ctx.refreshIrregularList();assert.equal(h.ctx.irregularLoadPromise,null);assert.equal(h.ctx.irregularLoadedAt,0);
});
test('opening stopped students during a counts refresh waits for attended balances and keeps them across months',async()=>{
 const {ctx}=harness(),calls=[];
 Object.assign(ctx,{studentById:()=>({}),subjectById:()=>({}),teacherById:()=>({}),money:String,toast:()=>{}});
 ctx.followupRows=()=>ctx.followupStopsCache;
 const rows=[{kind:'stopped',studentId:'s',balanceVerified:true,unpaidBalance:0,effectiveDate:'2026-12-01'},
   {kind:'stopped',studentId:'b',balanceVerified:true,unpaidBalance:750,effectiveDate:'2026-11-01'}];
 ctx.window.YouziCoursePreviewData.loadCalendarFollowupState=async countsOnly=>{
   calls.push(countsOnly);
   return countsOnly ? {followupStops:[]} : {balanceBasis:'attended',followupStops:rows};
 };
 const counts=ctx.refreshIrregularList(),balances=ctx.refreshIrregularList(true,true);
 await counts;assert.equal(await balances,true);assert.deepEqual(calls,[true,false]);
 ctx.openFollowupList('day-stopped');
 await ctx.refreshIrregularList(true);
 ctx.openFollowupList('day-stopped','2026-12');
 assert.doesNotMatch(ctx.$('calendarIssuesBody').innerHTML,/尚有未收款|前往收款|尚欠|tag red/);
 ctx.openFollowupList('day-stopped','2026-11');
 assert.match(ctx.$('calendarIssuesBody').innerHTML,/尚有未收款.*已上課尚欠 750/);
 ctx.window.YouziCoursePreviewData.loadCalendarFollowupState=async()=>({followupStops:rows});
 assert.equal(await ctx.refreshIrregularList(true,true),false,'never show old whole-period balances');
});
test('stopped months do not filter the ongoing irregular list',()=>{
 const {ctx}=harness();Object.assign(ctx,{studentById:()=>({}),subjectById:()=>({}),teacherById:()=>({}),money:String});
 ctx.followupRows=()=>[{kind:'irregular',studentId:'ongoing',studentName:'不定時甲',effectiveDate:'2026-07-01'},{kind:'stopped',studentId:'old',studentName:'八月乙',effectiveDate:'2026-08-02',balanceVerified:true,unpaidBalance:0},{kind:'stopped',studentId:'new',studentName:'九月丙',effectiveDate:'2026-09-02',balanceVerified:true,unpaidBalance:2800}];
 ctx.openFollowupList('day-stopped','2026-09');let html=ctx.$('calendarIssuesBody').innerHTML;
 assert.match(html,/九月丙/);assert.doesNotMatch(html,/八月乙|不定時甲/);assert.match(html,/data-followup-month/);
 ctx.openFollowupList('day');html=ctx.$('calendarIssuesBody').innerHTML;
 assert.match(html,/不定時甲/);assert.doesNotMatch(html,/九月丙|八月乙|data-followup-month|<h3>/);
 ctx.openFollowupList('day-stopped','all');html=ctx.$('calendarIssuesBody').innerHTML;assert.match(html,/八月乙/);assert.match(html,/九月丙/);
});
