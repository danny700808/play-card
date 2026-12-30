const {test}=require('node:test');
const {JSDOM}=require('jsdom');
const assert=require('node:assert/strict');
const read=f=>require('node:fs').readFileSync(f,'utf8');
for(const file of ['portal.html','operations-hub.html']){
 test(file+' main navigation, accessible disclosure and live badges',async()=>{
  const dom=new JSDOM(read(file),{url:'https://danny700808.github.io/play-card/'+file+'#sales',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,d=w.document,$=s=>d.querySelector(s);
  try{
   const labels=[...$('#opsNav').children].map(el=>el.querySelector('b').textContent);
   assert.deepEqual(labels.slice(0,7),['營運總覽','客戶管理','現場銷售','商品資訊','平台訂單','招生／線上報名','課務管理']);
   assert.deepEqual(labels.slice(-2),['營運支出','管理工作']);
   assert.equal($('#opsNav').children[1].hash,'#customers');
   assert.equal(labels.filter(x=>x==='客戶管理').length,1);
   assert.equal($('#opsNav > a[href="settings.html"]').className,'');
   assert.equal($('.ops-sidebar-footer'),null);
   assert.equal($('#opsSalesGroup a').hash,'#sales');
   assert.equal($('#opsSalesSubmenu a').hash,'#other-invoices');
   assert.ok($('#opsOrderSubmenu a[href="#shipping"]'));
   assert.ok(!labels.includes('其他發票'));
   let calls=0,authChange;
   const auth={currentUser:{uid:'manager'},onAuthStateChanged:fn=>authChange=fn};
   const counts={enrollment:2,manual:3,sales:1,management:5,rentals:0,shipping:13,receivables:0,stopped:0,passes:1,messages:2,applications:0};
   w.firebase={auth:()=>auth,app:()=>({functions:()=>({httpsCallable:()=>async()=>{calls++;return {data:counts}}})})};
   w.eval(read('operations-sidebar.js'));
   const nav=w.YouziSidebar;
   nav.start();nav.start();nav.showView('sales');
   const toggle=$('#opsSalesMenuToggle'),group=$('#opsSalesGroup');
   const check=open=>{assert.equal(group.classList.contains('open'),open);assert.equal(toggle.getAttribute('aria-expanded'),String(open))};
   check(false);toggle.click();check(true);assert.equal(w.location.hash,'#sales');toggle.click();check(false);
   nav.showView('other-invoices');check(true);toggle.click();check(false);nav.showView('other-invoices');check(false);
   nav.showView('sales');nav.showView('other-invoices');check(true);
   await new Promise(r=>setImmediate(r));
   assert.equal(calls,1);
   const badge=id=>$('[data-pending="'+id+'"] > span').textContent;
   assert.equal(badge('management'),'5');assert.equal(badge('shipping'),'13');assert.equal(badge('enrollment'),'2');
   assert.equal(badge('courses'),'3');assert.equal(badge('salesGroup'),'4');assert.equal(badge('manual'),'3');assert.equal(badge('rentals'),'♫');
   assert.equal($('[data-pending="enrollment"]').search,'?filter=pending');
   authChange(null);assert.equal(badge('management'),'管');assert.equal(badge('enrollment'),'報');
  }finally{w.close();}
 });
}

function openMenu(t,file='portal.html',saved={},uid='manager'){
 const {window:w}=new JSDOM(read(file),{url:'https://danny700808.github.io/play-card/'+file,runScripts:'outside-only',pretendToBeVisual:true});
 const errors=[];
 w.addEventListener('error',event=>errors.push(event.message));
 t.after(()=>{w.close();assert.deepEqual(errors,[]);});
 Object.assign(w.localStorage,saved);
 const auth={currentUser:{uid},onAuthStateChanged(){}};
 w.firebase={auth:()=>auth,app:()=>({functions:()=>({httpsCallable:()=>async()=>({data:{}})})})};
 const $=s=>w.document.querySelector(s),nav=$('#opsNav'),rows=()=>Array.from(nav.children);
 const rect=(top,height)=>({top,bottom:top+height,height,left:0,right:220,width:220});
 $('#opsSidebar').getBoundingClientRect=nav.getBoundingClientRect=()=>rect(0,rows().length*48);
 for(const el of rows())el.getBoundingClientRect=()=>rect(rows().indexOf(el)*48,48);
 w.eval(read('operations-sidebar.js'));
 w.YouziSidebar.start();
 const pointer=(target,type,y,pointerType='mouse')=>{
  const event=new w.MouseEvent(type,{bubbles:true,cancelable:true,button:0,buttons:type==='pointerup'?0:1,clientX:pointerType==='touch'?12:62,clientY:y});
  Object.defineProperties(event,{pointerId:{value:1},pointerType:{value:pointerType},isPrimary:{value:true}});
  target.dispatchEvent(event);
 };
 const key=(target,key,altKey=false)=>target.dispatchEvent(new w.KeyboardEvent('keydown',{bubbles:true,cancelable:true,key,altKey}));
 return {w,$,pointer,key,labels:()=>rows().map(el=>el.querySelector('b').textContent),save:()=>({...w.localStorage})};
}

for(const file of ['portal.html','operations-hub.html']){
 test(file+' opens the desktop calendar with the sidebar collapsed until manually expanded',async t=>{
  const {w,$}=openMenu(t,file);
  await new Promise(resolve=>setImmediate(resolve));
  w.matchMedia=()=>({matches:false});
  let mounted;
  w.YouziOperationsCourseInline={mount:(_,view)=>{mounted=view;}};
  // Exercise the actual route, disclosure handlers and render path without reading live data.
  const boot="if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();";
  w.eval(read('operations-phase1.js').replace(boot,'selectManagerLandingView();bindEvents();render();'));
  const toggle=$('#opsCourseMenuToggle'),group=$('#opsCourseGroup');
  const check=open=>{
   assert.equal(group.classList.contains('open'),open);
   assert.equal(toggle.getAttribute('aria-expanded'),String(open));
  };
  assert.equal(w.location.hash,'#course-calendar');
  assert.equal(mounted,'calendar');
  assert.ok($('#opsNav a.active[data-view="course-calendar"]'));
  assert.equal($('#opsNav .ops-nav-group.open'),null);
  check(false);
  const refresh=()=>w.dispatchEvent(new w.HashChangeEvent('hashchange'));
  refresh();check(false);
  toggle.click();check(true);
  w.history.replaceState(null,'',$('#opsCourseSubmenu a[data-view="course-students"]').hash);
  refresh();check(true);
  assert.equal(mounted,'students');
  toggle.click();refresh();check(false);
 });
}

test('sidebar drag persists the last order across both entry points for only the signed-in account',t=>{
 const {$,pointer,labels,save}=openMenu(t);
 const original=labels(),order=$('#opsOrderMenuToggle');
 pointer(order,'pointerdown',216);
 pointer(order,'pointermove',6);
 pointer(order,'pointerup',6);
 assert.equal(labels()[0],'平台訂單');
 assert.ok($('#opsNav > #opsOrderGroup:first-child #opsOrderSubmenu a[href="#shipping"]'));
 const grip=$('#opsNav > a[href="#customers"] .ops-sort-grip');
 pointer(grip,'pointerdown',120,'touch');
 pointer(grip,'pointermove',6,'touch');
 pointer(grip,'pointerup',6,'touch');
 assert.deepEqual(labels().slice(0,3),['客戶管理','平台訂單','營運總覽']);
 assert.deepEqual(openMenu(t,'portal.html',save()).labels(),labels());
 const hub=openMenu(t,'operations-hub.html',save()).labels();
 assert.ok(hub.includes('私人行事曆'));
 assert.deepEqual(hub.filter(x=>x!=='私人行事曆'),labels());
 assert.deepEqual(openMenu(t,'portal.html',save(),'another-manager').labels(),original);
});

test('sidebar clicks and cancelled drags keep the order and keyboard moves save it',t=>{
 const {$,pointer,key,labels,save}=openMenu(t);
 const original=labels(),saved=save(),customer=$('#opsNav > a[href="#customers"]');
 for(const action of ['click','Escape','pointercancel']){
  pointer(customer,'pointerdown',72);
  pointer(customer,'pointermove',action==='click'?70:6);
  if(action==='Escape')key(customer,'Escape');
  pointer(customer,action==='pointercancel'?'pointercancel':'pointerup',action==='click'?70:6);
  assert.deepEqual(labels(),original);
  assert.deepEqual(save(),saved);
 }
 key(customer,'ArrowUp',true);
 assert.equal(labels()[0],'客戶管理');
 assert.deepEqual(openMenu(t,'portal.html',save()).labels(),labels());
 key(customer,'ArrowDown',true);
 assert.deepEqual(labels(),original);
 assert.deepEqual(openMenu(t,'portal.html',save()).labels(),original);
});
