(function(){
  'use strict';
  function init(){
    if(window.top!==window || document.getElementById('managerMobileNav'))return;
    let user;
    try{user=JSON.parse(localStorage.getItem('employeeUser')||'null');}catch{return;}
    if(!user || user.portalSessionBridge || user.identityType==='external')return;
    const manager=typeof window.hasSettingsZoneAccess==='function'?window.hasSettingsZoneAccess(user):user.showSettingsZone||String(user.role).toLowerCase()==='admin';
    if(!manager)return;
    const entryLength=history.length;
    const home=new URL('settings.html',location.href);
    function internal(url){
      if(!url)return false;
      const target=new URL(url,location.href);
      return target.origin===location.origin && target.pathname.startsWith(new URL('.',home).pathname);
    }
    function previousPage(){
      if(document.body.classList.contains('rental-case-open') && typeof window.returnToRentalList==='function'){
        window.returnToRentalList();return;
      }
      if(document.querySelector('#opsDrawer.open')){
        document.getElementById('opsDrawerClose')?.click();return;
      }
      if(window.OperationsCenterV1?.backFromProductEditor?.())return;
      const nav=window.navigation;
      const previous=nav?.entries?.().find(item=>item.index===nav.currentEntry?.index-1);
      if(previous ? internal(previous.url) : history.length>1 && (internal(document.referrer)||history.length>entryLength)){
        history.back();return;
      }
      location.assign(location.pathname===home.pathname && !location.hash && !location.search?'portal.html#overview':home.href);
    }
    const style=document.createElement('link');
    style.rel='stylesheet';style.href='manager-mobile-nav.css?v=1';document.head.appendChild(style);
    const reserve=document.createElement('div');reserve.className='manager-nav-reserve';
    const bar=document.createElement('nav');bar.id='managerMobileNav';bar.setAttribute('aria-label','管理頁面導覽');
    const back=document.createElement('button');back.type='button';back.textContent='回到上一頁';back.onclick=previousPage;
    const first=document.createElement('a');first.href=home.href;first.textContent='回到管理首頁';
    bar.append(back,first);reserve.append(bar);document.body.append(reserve);
    document.documentElement.classList.add('has-manager-nav');
    function keyboardPosition(){
      const v=window.visualViewport;
      const editing=document.activeElement?.matches('input,textarea,[contenteditable=true]');
      const inset=editing&&v&&v.scale<=1.01?Math.max(0,window.innerHeight-v.height-v.offsetTop):0;
      document.documentElement.style.setProperty('--manager-keyboard',inset+'px');
    }
    window.visualViewport?.addEventListener('resize',keyboardPosition);
    window.visualViewport?.addEventListener('scroll',keyboardPosition);
    document.addEventListener('focusin',keyboardPosition);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
