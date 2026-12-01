'use strict';
const byId = id => document.getElementById(id);
const note = byId('status'), search = byId('search'), refresh = byId('refresh'), login = byId('login');
let orders = [], version = 0, currentUser = null;
function element(tag,text,style) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (style) node.className = style;
  return node;
}
const channels=['全部','蝦皮','酷澎','MOMO','官網','LINE','來源待確認'];
const groups=[['pending','未處理'],['done','已處理'],['all','全部'],['expired','時間到未處理']];
const logistics=[['all','全部物流'],['hct','新竹物流／貨運'],['other','其他物流'],['unknown','物流待確認']];
let channel='全部', progress='pending', shipping='all', expanded='';
function buttons(id, options, selected, choose) {
  const box=byId(id);
  box.replaceChildren(...options.map(([key,label])=>{
    const b=element('button',label,key===selected?'active':'');
    b.setAttribute('aria-pressed',String(key===selected)); b.onclick=()=>{choose(key);render()};return b;
  }));
}
function matchesProgress(row,key) {
  const done=ShippingModel.isHandled(row), expired=ShippingModel.deadlineExpired(row);
  if(key==='expired') return expired && !done;
  return !expired && (key==='all' || (key==='done' ? done : !done));
}
function render() {
  const list=byId('orders'), term=search.value.trim().toLowerCase();
  const visible=orders.filter(row=>ShippingModel.visibleInQueue(row));
  const source=visible.filter(r=>channel==='全部'||r.channel===channel);
  buttons('channels',channels.map(c=>[c,c]),channel,k=>channel=k);
  buttons('progress',groups.map(([k,l])=>[k,l+' '+source.filter(r=>matchesProgress(r,k)).length]),progress,k=>progress=k);
  const rows=source.filter(r=>matchesProgress(r,progress));
  byId('logistics').hidden=progress!=='pending';
  buttons('logistics',logistics.map(([k,l])=>[k,l+' '+rows.filter(r=>k==='all'||ShippingModel.logisticsGroup(r)===k).length]),shipping,k=>shipping=k);
  const compact=ShippingModel.searchCode(term);
  const filtered=rows.filter(r=>(progress!=='pending'||shipping==='all'||ShippingModel.logisticsGroup(r)===shipping) &&
    (!term||[r.orderNo,r.channel,...r.items.flatMap(i=>[i.name,i.variant,i.sku])].join(' ').toLowerCase().includes(term)||compact&&r.items.some(i=>ShippingModel.searchCode(i.sku).includes(compact))));
  filtered.sort((a,b)=>progress==='pending'?ShippingModel.compareShippingPriority(a,b):channels.indexOf(a.channel)-channels.indexOf(b.channel)||String(b.date||'').localeCompare(String(a.date||''))||String(b.orderNo).localeCompare(String(a.orderNo)));
  list.replaceChildren();byId('count').textContent=filtered.length+' 筆訂單';
  for(const r of filtered){
    const card=element('details','','pick-row'), summary=element('summary','','order-card'), top=element('div','','line');
    const key=[r.platform,r.channel,r.orderNo].join('/');card.name='orders';card.open=expanded===key;
    card.ontoggle=()=>{if(card.open)expanded=key;else if(expanded===key)expanded=''};
    top.append(element('span',r.channel,'badge '+({'蝦皮':'shopee','酷澎':'coupang','MOMO':'momo'}[r.channel]||'')),element('strong',r.orderNo,'order-no'));
    summary.append(top,element('span',[ShippingModel.status(r),r.deliveryMethod||r.carrier,ShippingModel.shippingDeadline(r).text].filter(Boolean).join(' · '),'order-meta'));
    card.append(summary);
    for(const item of r.items){
      const line=element('div','','pick-item'),desc=element('div','','desc');
      if(item.image){const img=element('img');img.alt='';img.loading='lazy';img.src=item.image;img.onerror=()=>img.remove();line.append(img)}
      desc.append(element('strong',item.name));if(item.variant)desc.append(element('small',item.variant));desc.append(element('small',item.sku||'貨號待核對'));
      const review=item.held||r.stale||r.handlingChanged||r.stage==='review';
      line.append(desc,element('span',review||item.quantity==null?'待核對':item.quantity+' 件','qty'));card.append(line);
    }
    list.append(card);
  }
  if(!filtered.length)list.append(element('p','目前沒有符合的訂單。','empty'));
}
async function load() {
  if (!currentUser) return;
  const id = ++version;
  refresh.disabled=true;
  try {
    const {data} = await firebase.app().functions('asia-east1').httpsCallable('shippingPickingList')({});
    if (id !== version) return;
    orders=data.deskOrders || data.orders.map(r=>({...r,orderNo:r.number})); render(); byId('panel').hidden=false; search.hidden=false;
    const time = data.updated ? new Date(data.updated).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
    note.textContent=['唯讀撿貨',time && '資料更新 '+time,
      data.review && data.review+' 筆待主管核對', data.incomplete && '部分平台讀取未完成',!data.online && '店內主機離線，顯示最後一次同步'].filter(Boolean).join(' · ');
  } catch(error) {
    if (id !== version) return;
    orders=[];render();byId('panel').hidden=true;search.hidden=true;
    const denied=['functions/permission-denied','functions/unauthenticated'].includes(error.code);
    note.textContent=denied?'請使用已啟用的門市員工或工讀生帳號登入。':'清單暫時讀取失敗，請重新整理。';
    login.hidden=!denied;
  } finally { if(id===version) refresh.disabled=false; }
}
search.oninput=render;refresh.onclick=load;
try {
  firebase.initializeApp(window.APP_CONFIG.FIREBASE_CONFIG);
  firebase.auth().onAuthStateChanged(user=>{
    version++;byId('panel').hidden=true;expanded='';currentUser=user;orders=[];render();search.value='';search.hidden=true;
    login.hidden=!!user;refresh.hidden=!user;
    note.textContent=user?'正在讀取待撿商品…':'請用自己的員工帳號登入，查看待撿商品。';
    if(user) load();
  });
  window.setInterval(()=>{if(!document.hidden && !refresh.disabled) load();},60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden && !refresh.disabled) load();});
} catch (_) {note.textContent='無法載入登入服務，請重新開啟頁面。';}


