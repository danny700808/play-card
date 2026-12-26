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
