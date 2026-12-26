(function(global){
  'use strict';
  let started=false,selected='',running=false,checked=0,request,session;
  const icons=new WeakMap();
  const $=id=>document.getElementById(id);
  function expand(open){
    $('opsSalesGroup')?.classList.toggle('open',open);
    $('opsSalesMenuToggle')?.setAttribute('aria-expanded',String(open));
  }
  function showView(view){
    if(view!==selected&&view==='other-invoices')expand(true);
    selected=view;
  }
  function paint(values){
    const groups={courses:['stopped','messages','passes','applications'],salesGroup:['sales','manual']};
    document.querySelectorAll('#opsNav [data-pending]').forEach(el=>{
      const icon=el.querySelector(':scope > span');
      if(!icon)return;
      if(!icons.has(icon))icons.set(icon,icon.textContent);
      const key=el.dataset.pending,parts=groups[key]||[key];
      const ready=parts.filter(k=>Number.isSafeInteger(values?.[k])&&values[k]>=0);
      const count=ready.reduce((n,k)=>n+values[k],0);
      const missing=values&&ready.length!==parts.length;
      const title=el.querySelector('b').textContent;
      const desc=(count?'待處理 '+count+' 件':'')+(missing?(count?'，部分數字未更新':'待處理件數暫時無法讀取'):'');
      if(count){
        const dot=document.createElement('span');
        dot.textContent=count>999?'999+':String(count);
        icon.replaceChildren(dot);
      }else icon.textContent=icons.get(icon);
      icon.setAttribute('aria-hidden','true');
      icon.classList.toggle('ops-pending-count',count>0);
      icon.classList.toggle('is-wide',count>=100);
      el.setAttribute('aria-label',title+(desc?'，'+desc:''));
      if(desc)el.title=desc;else el.removeAttribute('title');
      if(key==='enrollment')el.setAttribute('href',count?'enrollment-admin.html?filter=pending':'enrollment-admin.html');
    });
  }
  async function refresh(){
    if(!started||document.hidden||running||Date.now()-checked<15000)return;
    const current=global.firebase.auth().currentUser;
    if(!current||current.uid!==session){paint(null);return;}
    running=true;
    try{
      if(!request)request=global.firebase.app().functions('asia-east1').httpsCallable('operationsSidebarCounts',{timeout:65000});
      const result=await request({});
      if(global.firebase.auth().currentUser?.uid===session)paint(result.data||{});
      else paint(null);
    }catch(_){paint({});}
    finally{running=false;checked=Date.now();}
  }
  function start(){
    if(started||!$('opsNav'))return;
    started=true;
    $('opsSalesMenuToggle')?.addEventListener('click',()=>{
      expand(!$('opsSalesGroup').classList.contains('open'));
    });
    session=global.firebase.auth().currentUser?.uid;
    global.firebase.auth().onAuthStateChanged(user=>{if(!user||user.uid!==session)paint(null);});
    global.addEventListener('focus',refresh);
    global.addEventListener('pageshow',refresh);
    global.addEventListener('hashchange',refresh);
    document.addEventListener('visibilitychange',refresh);
    global.setInterval(refresh,90000);
    refresh();
  }
  global.YouziSidebar={start,showView};
})(window);
