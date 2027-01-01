(function(global){
  'use strict';
  let started=false,selected='',running=false,checked=0,request,session;
  const icons=new WeakMap();
  const $=id=>document.getElementById(id);
  // Only sort the navigation's direct children. A disclosure and all its links travel together.
  function setupSorting(nav,uid){
    const sidebar=$('opsSidebar'),defaults=Array.from(nav.children);
    const id=row=>row.id||row.dataset.view||row.getAttribute('href').split('?')[0];
    const byId=new Map(defaults.map(row=>[id(row),row]));
    const key='youzi.ops.sidebarOrder.v1:'+uid;
    const header=row=>row.matches('a')?row:row.querySelector('.ops-sales-row > a, .ops-nav-group-toggle');
    let drag,blocked=false,notice,timer,enabled=!!uid;
    function read(){
      try{
        const list=JSON.parse(global.localStorage.getItem(key));
        if(Array.isArray(list))return [...new Set(list.filter(x=>typeof x==='string'&&x.length<=80))];
      }catch(_){}
      return [];
    }
    function restore(){
      const saved=enabled?read():[];
      const rows=saved.map(x=>byId.get(x)).filter(Boolean);
      // Place newly introduced entries near their default neighbours without reordering saved items.
      defaults.forEach((row,i)=>{
        if(!rows.includes(row))rows.splice(i,0,row);
      });
      rows.forEach((row,i)=>{if(row!==nav.children[i])nav.insertBefore(row,nav.children[i]);});
    }
    function move(row,before){
      if(row===before||row.nextElementSibling===before)return;
      nav.insertBefore(row,before);
      const order=Array.from(nav.children,id);
      // One portal also has a private calendar. Keep its saved slot when sorting from the other.
      read().forEach((x,i)=>{if(!byId.has(x))order.splice(i,0,x);});
      let saved=false;
      try{global.localStorage.setItem(key,JSON.stringify(order));saved=true;}catch(_){}
      clearTimeout(timer);
      notice?.remove();
      notice=document.createElement('div');
      notice.className='ops-toast '+(saved?'success':'warning');
      notice.textContent=saved?row.querySelector('b').textContent+'已移到第 '+(Array.from(nav.children).indexOf(row)+1)+' 位，順序已儲存':'瀏覽器無法儲存，這次排序只在本頁有效。';
      $('opsToastStack')?.append(notice);
      timer=setTimeout(()=>notice.remove(),saved?1800:4500);
    }
    function update(){
      const {row,y,ghost}=drag;
      const bounds=sidebar.getBoundingClientRect();
      ghost.style.top=Math.min(bounds.bottom-42,Math.max(bounds.top,y-21))+'px';
      const others=Array.from(nav.children).filter(item=>item!==row);
      const sourceTop=row.getBoundingClientRect().top;
      const before=others.find(item=>{
        const r=item.getBoundingClientRect();
        // A drop at the centre of a neighbour should swap in either direction.
        return y<r.top+r.height/2+(r.top<sourceTop?2:-2);
      })||null;
      if(drag.before===before)return;
      drag.marker?.classList.remove('ops-sort-before','ops-sort-after');
      drag.before=before;
      drag.marker=before||others[others.length-1];
      drag.marker?.classList.add(before?'ops-sort-before':'ops-sort-after');
    }
    function scrollEdges(){
      if(!drag?.ghost)return;
      const box=sidebar.getBoundingClientRect();
      const speed=drag.y<box.top+38?-9:drag.y>box.bottom-38?9:0;
      if(speed){sidebar.scrollTop+=speed;update();}
      drag.frame=global.requestAnimationFrame(scrollEdges);
    }
    function finish(commit=false){
      if(!drag)return;
      const d=drag;
      drag=null;
      if(!d.ghost)return;
      blocked=true;
      global.cancelAnimationFrame(d.frame);
      if(nav.hasPointerCapture?.(d.pointer))nav.releasePointerCapture(d.pointer);
      d.ghost.remove();
      d.row.classList.remove('ops-sort-source');
      d.marker?.classList.remove('ops-sort-before','ops-sort-after');
      nav.classList.remove('ops-sorting');
      if(commit)move(d.row,d.before);
    }
    defaults.forEach(row=>{
      const link=header(row);
      link.classList.add('ops-sort-header');
      link.draggable=false;
      link.setAttribute('aria-keyshortcuts','Alt+ArrowUp Alt+ArrowDown');
      const grip=document.createElement('span');
      grip.className='ops-sort-grip';
      grip.title='按住上下拖曳排序，放開自動儲存。也可用 Alt ＋ ↑ 或 ↓';
      grip.setAttribute('aria-hidden','true');
      link.append(grip);
      link.addEventListener('keydown',e=>{
        if(!enabled||drag||!e.altKey||e.ctrlKey||e.metaKey||!['ArrowUp','ArrowDown'].includes(e.key))return;
        e.preventDefault();
        const up=e.key==='ArrowUp',next=up?row.previousElementSibling:row.nextElementSibling;
        if(!next)return;
        move(row,up?next:next.nextElementSibling);
        link.focus({preventScroll:true});
        link.scrollIntoView?.({block:'nearest'});
      });
      link.addEventListener('pointerdown',e=>{
        if(!enabled||drag||e.button!==0||e.isPrimary===false||e.ctrlKey||e.altKey||e.shiftKey||e.metaKey)return;
        if(e.pointerType==='touch'&&e.target!==grip)return;
        if(link.matches('.ops-nav-group-toggle')&&e.clientX>row.getBoundingClientRect().right-46)return;
        drag={row,pointer:e.pointerId,start:e.clientY,y:e.clientY};
        if(e.target===grip)e.preventDefault();
      });
    });
    // A browser may dispatch a click after pointerup, even after moving to another link.
    global.addEventListener('pointerdown',e=>{
      if(e.pointerId===drag?.pointer)finish();
      blocked=false;
    },true);
    nav.addEventListener('click',e=>{
      if(e.target.closest('.ops-sort-grip')||(blocked&&e.detail!==0)){
        blocked=false;e.preventDefault();e.stopImmediatePropagation();
      }
    },true);
    global.addEventListener('pointermove',e=>{
      if(!drag||e.pointerId!==drag.pointer)return;
      if(e.pointerType==='mouse'&&e.buttons===0){finish();return;}
      drag.y=e.clientY;
      if(!drag.ghost){
        if(Math.abs(drag.y-drag.start)<6)return;
        nav.setPointerCapture?.(e.pointerId);
        nav.classList.add('ops-sorting');
        drag.row.classList.add('ops-sort-source');
        const ghost=drag.ghost=document.createElement('div'),rect=nav.getBoundingClientRect();
        ghost.className='ops-sort-preview';
        ghost.setAttribute('aria-hidden','true');
        ghost.textContent=drag.row.querySelector('b').textContent;
        ghost.style.left=(rect.left+16)+'px';ghost.style.width=rect.width+'px';
        document.body.append(ghost);
        drag.frame=global.requestAnimationFrame(scrollEdges);
      }
      update();
    },true);
    global.addEventListener('pointerup',e=>{
      if(!drag||e.pointerId!==drag.pointer)return;
      if(drag.ghost){drag.y=e.clientY;update();}
      finish(true);
    },true);
    global.addEventListener('pointercancel',e=>{if(e.pointerId===drag?.pointer)finish();},true);
    nav.addEventListener('lostpointercapture',e=>{if(e.target===nav&&e.pointerId===drag?.pointer)finish();});
    global.addEventListener('keydown',e=>{
      if(drag&&e.key==='Escape'){e.preventDefault();e.stopPropagation();finish();}
    },true);
    global.addEventListener('blur',()=>finish());
    global.addEventListener('pagehide',()=>finish());
    global.addEventListener('pageshow',e=>{if(e.persisted)restore();});
    global.addEventListener('storage',e=>{if(e.key===key||e.key===null){finish();restore();}});
    restore();
    return user=>{
      const same=!!uid&&user?.uid===uid;
      if(enabled!==same){enabled=same;finish();restore();}
    };
  }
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
    try { global.YouziInvoiceStatus?.start(session); } catch (_) { /* Independent of checkout. */ }
    const syncOrder=setupSorting($('opsNav'),session);
    global.firebase.auth().onAuthStateChanged(user=>{
      syncOrder(user);
      if(!user||user.uid!==session)paint(null);
    });
    global.addEventListener('focus',refresh);
    global.addEventListener('pageshow',refresh);
    global.addEventListener('hashchange',refresh);
    document.addEventListener('visibilitychange',refresh);
    global.setInterval(refresh,90000);
    refresh();
  }
  global.YouziSidebar={start,showView};
})(window);
