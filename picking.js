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
function render() {
  const list = byId('orders'), term = search.value.trim().toLowerCase();
  list.replaceChildren();
  for (const order of orders) {
    const matchesOrder = (order.channel+' '+order.number).toLowerCase().includes(term);
    const items = order.items.filter(item=>matchesOrder || [item.name,item.variant,item.sku].join(' ').toLowerCase().includes(term));
    if (!items.length) continue;
    const card = element('article');
    card.append(element('h2',order.channel+' · '+order.number));
    for (const item of items) {
      const line = element('div','','item'), description = element('div','','desc');
      if (item.image) {
        const image = element('img'); image.alt=''; image.loading='lazy'; image.referrerPolicy='no-referrer'; image.src=item.image;
        image.onerror=()=>image.remove(); line.append(image);
      }
      description.append(element('strong',item.name));
      if (item.variant && !item.name.includes(item.variant)) description.append(element('small',item.variant));
      description.append(element('small',item.sku ? '貨號 '+item.sku : '貨號待核對'));
      line.append(description,element('span',item.quantity+' 件','qty')); card.append(line);
    }
    list.append(card);
  }
  if (term && orders.length && !list.childElementCount) list.append(element('p','沒有符合的商品或訂單。'));
}
async function load() {
  if (!currentUser) return;
  const id = ++version;
  refresh.disabled=true;
  try {
    const {data} = await firebase.app().functions('asia-east1').httpsCallable('shippingPickingList')({});
    if (id !== version) return;
    orders=data.orders; render(); search.hidden=!orders.length;
    const time = data.updated ? new Date(data.updated).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
    note.textContent=[orders.length ? orders.length+' 筆待撿' : '目前沒有可撿的訂單',time && '資料更新 '+time,
      data.review && data.review+' 筆待主管核對', data.incomplete && '部分平台讀取未完成',!data.online && '店內主機離線，顯示最後一次同步'].filter(Boolean).join(' · ');
  } catch(error) {
    if (id !== version) return;
    orders=[];render();search.hidden=true;
    const denied=['functions/permission-denied','functions/unauthenticated'].includes(error.code);
    note.textContent=denied?'請使用已啟用的門市員工或工讀生帳號登入。':'清單暫時讀取失敗，請重新整理。';
    login.hidden=!denied;
  } finally { if(id===version) refresh.disabled=false; }
}
search.oninput=render;refresh.onclick=load;
try {
  firebase.initializeApp(window.APP_CONFIG.FIREBASE_CONFIG);
  firebase.auth().onAuthStateChanged(user=>{
    version++;currentUser=user;orders=[];render();search.value='';search.hidden=true;
    login.hidden=!!user;refresh.hidden=!user;
    note.textContent=user?'正在讀取待撿商品…':'請用自己的員工帳號登入，查看待撿商品。';
    if(user) load();
  });
  window.setInterval(()=>{if(!document.hidden && !refresh.disabled) load();},60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden && !refresh.disabled) load();});
} catch (_) {note.textContent='無法載入登入服務，請重新開啟頁面。';}

