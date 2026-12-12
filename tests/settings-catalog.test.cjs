const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const runtime=fs.readFileSync('operations-course-inline-runtime.js','utf8');
function harness(){
 const requests=[],statuses=[];
 const ctx={state:{dataMode:'migration',events:[{id:'keep'}]},currentView:'settings',Promise,
  isSandbox:()=>false,toast(){},clean:String,updateModeUI(){},refreshFormOptions(){},renderSettings(){},
  window:{YouziCoursePreviewData:{loadSettingsCatalog:()=>new Promise((resolve,reject)=>requests.push({resolve,reject}))}}};
 vm.createContext(ctx);
 vm.runInContext(runtime.slice(runtime.indexOf('  var settingsCatalogState='),runtime.indexOf('  function renderSettings(){')),ctx);
 ctx.settingsLoadStatus=(...args)=>statuses.push(args);
 return {ctx,requests,statuses};
}
test('settings load is shared, preserves lessons, and enables settings only after success',async()=>{
 const {ctx,requests}=harness();assert.equal(ctx.settingsWritable(),false);
 const a=ctx.loadSettingsView(),b=ctx.loadSettingsView();assert.equal(a,b);
 requests[0].resolve({rooms:[{id:'room'}],subjects:[],teachers:[],feePlans:[],leaveReasons:[]});
 assert.equal(await a,true);assert.equal(ctx.settingsWritable(),true);
 assert.equal(ctx.state.events[0].id,'keep');assert.equal(ctx.state.rooms[0].id,'room');
 await ctx.loadSettingsView();assert.equal(requests.length,1);
});
test('failed settings requests release pending state and can retry',async()=>{
 const {ctx,requests,statuses}=harness();const first=ctx.loadSettingsView();requests[0].reject(Error('timeout'));
 assert.equal(await first,false);assert.equal(ctx.settingsWritable(),false);assert.equal(statuses.at(-1)[1],true);
 const retry=ctx.loadSettingsView();requests[1].resolve({rooms:[],subjects:[],teachers:[],feePlans:[],leaveReasons:[]});
 assert.equal(await retry,true);
});
test('late responses never overwrite a newer calendar snapshot',async()=>{
 const {ctx,requests}=harness();const first=ctx.loadSettingsView();ctx.state={events:[{id:'new'}]};ctx.currentView='calendar';
 requests[0].resolve({rooms:[{id:'stale'}]});assert.equal(await first,false);assert.equal(ctx.state.rooms,undefined);
});
test('settings navigation does not request the full ledger',()=>{
 let fullLoads=0,settingsLoads=0;
 const ctx={currentView:'calendar',studentHistoryMode:false,payrollEntryOnly:false,embeddedMode:false,
  afterWorkspaceReady(){fullLoads++;return true;},$:()=>({}),$$:()=>[],
  renderSettings(){},loadSettingsView(){settingsLoads++;},window:{scrollTo(){}}};
 vm.createContext(ctx);vm.runInContext(runtime.slice(runtime.indexOf('  function switchView('),runtime.indexOf('  function slotPolicy(')),ctx);
 ctx.switchView('settings');assert.equal(fullLoads,0);assert.equal(settingsLoads,1);assert.equal(ctx.currentView,'settings');
});
test('settings backend reads catalogs and room overrides without course or payment history',async()=>{
 const source=fs.readFileSync('functions/coursePortal.js','utf8'),reads=[];
 const ctx={Promise,Map,clean:x=>String(x||''),jsonValue:x=>x,sourceId:x=>x.id,
 mirrorRows:async type=>{reads.push(type);return type==='rooms'?[{id:'r',name:'Old'}]:[];},
 db:{collection:name=>{reads.push(name);return {get:async()=>({docs:[{id:'r',data:()=>({publicName:'New',rentalFee:200,policies:{mon:{}}})}]}),doc:()=>({get:async()=>({data:()=>({leaveReasons:[{id:'leave'}]})})})};}}};
 vm.createContext(ctx);vm.runInContext(source.slice(source.indexOf('async function managerScheduleCatalog('),source.indexOf('async function enrollmentTeacherRoomUsage(')),ctx);
 const result=await ctx.managerScheduleCatalog({settingsOnly:true});assert.equal(result.rooms[0].name,'New');assert.equal(result.rooms[0].rentalFee,200);assert.equal(result.leaveReasons[0].id,'leave');
 assert.deepEqual(reads,['feePlans','subjects','teachers','rooms','coursePortalRoomSettings','coursePortalSettings']);
});
