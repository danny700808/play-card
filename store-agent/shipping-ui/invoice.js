/* Limited to the authenticated embedded operations desk. No label endpoints in this module. */
(function(W){
'use strict';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dollars=x=>'NT$'+Number(x).toLocaleString('zh-TW');
const sleep=n=>new Promise(r=>setTimeout(r,n));
const validBan=s=>/^\d{8}$/.test(s)&&s!=='00000000';
const check=(v,msg)=>{if(!v)throw Error(msg)};
const identity=r=>({key:r.key,orderNo:r.orderNo,channel:r.channel});
const id=r=>JSON.stringify(identity(r));
const validSource=r=>r?.platform==='EasyStore'&&['蝦皮','官網'].includes(r.channel)&&/^EasyStore:\d+$/.test(r.key)&&!!r.orderNo;
const button=(act,label,cls='')=>`<button type="button" data-si="${act}" class="${cls}">${label}</button>`;
const hint='<p class="si-msg" role="status" aria-live="polite"></p>';
const field=(label,name,max=80,placeholder='',value='')=>`<label>${label}<input name="${name}" maxlength="${max}" autocomplete="off" placeholder="${esc(placeholder)}" value="${esc(value)}"></label>`;
const confirmBox=(name,msg)=>`<label class="si-check"><input type="checkbox" name="${name}">${msg}</label>`;
const formValue=(root,k)=>root.querySelector('[name="'+k+'"]')?.value.trim()||'';
const checked=(root,k)=>!!root.querySelector('[name="'+k+'"]')?.checked;
function msg(root,text,bad=false){
 const p=root.querySelector('.si-msg');
 if(p){p.textContent=text;p.classList.toggle('si-error',bad)}
}
function companyFields(s={}){
 return `<div class="si-fields"><label>公司統編<input name="buyer" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="8 碼統編" value="${esc(s.buyer)}"></label>${button('lookup','依統編查詢') }${field('公司抬頭','title',60,'可查詢或自行輸入',s.title)}</div>`;
}
function readCompany(root){
 const buyer=formValue(root,'buyer'),title=formValue(root,'title');
 check(validBan(buyer),'請填妥 8 碼統編。');
 check(title&&!/^\d{8}$/.test(title)&&title.length<=60,'請核對公司完整抬頭。');
 return {buyer,title};
}
function install(api,lookup,mode=()=>'live'){
 const drafts=new Map(),saved=new Map(),cache=new Map();
 const available=()=>mode()==='live';
 const statusText=()=>({waiting:'待核准啟用',checking:'核對啟用狀態中',offline:'開票主機未連線',unknown:'無法確認開票狀態'}[mode()]||'尚未啟用');
 let version=0;
 const dialog=document.createElement('dialog');
 dialog.className='si si-dialog';dialog.setAttribute('aria-labelledby','si-title');
 document.body.append(dialog);
 let pending=false;
 dialog.addEventListener('cancel',e=>{if(pending)e.preventDefault()});
 dialog.addEventListener('close',()=>{version++;dialog.replaceChildren()});
 function frame(title,r,body,back){
   const epoch=++version;
   dialog.innerHTML=`<header>${back?button('back','← 返回','si-link'):''}<h2 id="si-title">${esc(title)}</h2>${button('close','關閉','si-link')}</header>
    ${r?`<div class="si-id"><b>${esc(r.channel)}</b>${esc(r.orderNo)}</div>`:''}
    <div class="si-body">${body}${hint}</div>`;
   dialog.querySelector('[data-si=close]').onclick=()=>dialog.close();
   if(back)dialog.querySelector('[data-si=back]').onclick=back;
   if(!dialog.open)dialog.showModal();
   return ()=>epoch===version&&dialog.open;
 }
 function bindCompany(root,s){
   const buyer=root.querySelector('[name=buyer]'),title=root.querySelector('[name=title]'),btn=root.querySelector('[data-si=lookup]');
   let token=0;
   buyer.oninput=()=>{token++;s.buyer=buyer.value.trim();s.title=title.value='';msg(root,'')};
   title.oninput=()=>{token++;s.title=title.value.trim();msg(root,'')};
   btn.onclick=async()=>{
     const ban=buyer.value.trim(),request=++token;
     if(!validBan(ban)){msg(root,'請輸入 8 碼統編。',true);buyer.focus();return}
     btn.disabled=true;msg(root,'正在查詢公司抬頭…');
     try{
       const found=await lookup(ban);
       if(!buyer.isConnected||!title.isConnected||!root.isConnected||request!==token||buyer.value!==ban)return;
       check(found?.ban===ban&&found.name,'查無相符的公司。');
       title.value=s.title=found.name;msg(root,'已帶入抬頭，請核對後再送出。');
     }catch(e){if(request===token)msg(root,'查無相符資料或連線失敗，請確認統編或手動輸入抬頭。',true)}
     finally{btn.disabled=false}
   };
 }
 const ready=(d)=>d?.state==='accepted'&&d.number;
 function actions(d){
   if(!ready(d))return button('detail','查看發票狀態');
   return [d.paper?button(d.printed?'reprint':'retry',d.printed?'補印發票':'列印原發票','si-main'):'',
     d.canCorrect?button('correct','作廢改開三聯'):'',
     d.canReturn?button('return','退貨／折讓'):'',button('detail','更新狀態','si-link')].join('');
 }
 function summary(d){
   if(!d)return '正在讀取發票…';
   if(!ready(d))return esc(d.message||'尚未找到已開立的發票');
   return `<strong>${d.kind==='company'?'三聯發票':'二聯發票'} ・ ${esc(d.number)}</strong>　${dollars(d.total)}
   <div class="si-help">${esc([d.date,d.buyer,d.title,d.paper?d.message||'紙本發票':'載具或捐贈，不印紙本'].filter(Boolean).join('　'))}</div>`;
 }
 function mount(r,done,locked){
   const before=document.querySelector('#detail .actions');
   if(!validSource(r)||!before)return;
   const k=id(r),box=document.createElement('section');
   box.className='si si-panel';box.setAttribute('aria-label','發票處理');
   before.before(box);
   if(!available()){
     box.classList.add('si-standby');
     box.innerHTML='<div class="si-row"><div><b>'+(done?'發票處理':'隨單發票')+'</b> <span class="si-dot">'+statusText()+'</span></div>'+
       (done?'':'<div class="si-switch"><button type="button" disabled aria-pressed="true">二聯發票</button><button type="button" disabled>改成三聯發票</button></div>')+
       '</div><div class="si-help">'+(mode()==='offline'?'已暫停隨單開票。請核對原發票與主機連線，勿重複操作。':
         done?'啟用後可核對原聯、補印、更正或退貨折讓。補印貨運單不會重開發票。':'目前只列印出貨文件，不會開發票。啟用後預設二聯，可改開三聯並查詢公司抬頭。')+'</div>';
     return;
   }
   if(done){
     const paint=d=>{
       if(!box.isConnected)return;
       box.innerHTML=`<div class="si-row"><div>${summary(d)}</div></div><div class="si-actions">${actions(d)}</div>${hint}`;
       box.onclick=e=>{const act=e.target.closest('[data-si]')?.dataset.si;if(act)open(r,act)};
     };
     box.dataset.invoiceKey=k;box.paint=paint;paint(cache.get(k));
     if(!cache.has(k)||!ready(cache.get(k)))fetchDetail(r).then(paint).catch(e=>paint({message:e.message}));
     return;
   }
   const s=drafts.get(k)||{kind:'personal',buyer:'',title:''};
   drafts.set(k,s);
   const paint=()=>{
     const company=s.kind==='company';
     box.innerHTML=`<fieldset ${locked?'disabled':''}><div class="si-row">
       <div><b>隨單發票</b> <span class="si-dot">${company?'三聯':'預設二聯'}</span></div>
       <div class="si-switch"><button type="button" data-si="personal" aria-pressed="${!company}">二聯發票</button><button type="button" data-si="company" aria-pressed="${company}">${company?'三聯發票':'改成三聯發票'}</button></div></div>
       ${company?companyFields(s):''}<div class="si-help">${company?'請核對統編和抬頭。':'一般消費者使用二聯。'}貨運單送印後核對發票，已開立的訂單只查原單。</div>${hint}</fieldset>`;
     for(const b of box.querySelectorAll('.si-switch button'))b.onclick=()=>{
       if(s.kind===b.dataset.si)return;
       s.kind=b.dataset.si;paint();box.querySelector('[name=buyer]')?.focus();
     };
     if(company)bindCompany(box,s);
   };
   paint();
 }
 async function prepare(r){
   if(!validSource(r))return;
   check(available(),'尚未確認開票主機狀態，請重新核對。');
   const k=id(r),s=drafts.get(k)||{kind:'personal'};
   if(s.kind==='company'){
     check(validBan(s.buyer)&&s.title&&!/^\d{8}$/.test(s.title),'三聯發票須填寫 8 碼統編和公司抬頭，尚未取單。');
   }
   const b=Object.assign(identity(r),{kind:s.kind,buyer:s.kind==='company'?s.buyer:'',title:s.kind==='company'?s.title:''});
   if(saved.has(k))b.version=saved.get(k);
   const receipt=await api('select',b);
   check(receipt?.saved===true,'尚未確認發票選擇，請先重新核對。');
   saved.set(k,receipt.version);
 }
 async function fetchDetail(r){
   const d=await api('detail',identity(r));
   cache.set(id(r),d);return d;
 }
 function historyButton(work,channel){
   const bar=document.getElementById('workTabs');if(!bar)return;
   let b=document.getElementById('si-history');
   if(work!=='done'||!['全部','蝦皮','官網'].includes(channel)){b?.remove();return}
   if(!b){
     b=document.createElement('button');b.id='si-history';b.className='si-history';
     bar.after(b);b.onclick=()=>{if(available())history('')};
   }
   b.disabled=!available();
   b.textContent='搜尋歷史訂單與發票'+(b.disabled?'（'+statusText()+'）':'');
 }
 function history(q){
   const active=frame('搜尋歷史訂單與發票',null,`<p class="si-help">查詢蝦皮與官網歷史紀錄，不受已處理清單的 24 小時限制。</p><form class="si-search">${field('訂單號或發票號碼','q',60,'輸入至少 3 碼',q)}<button class="si-main">搜尋</button></form><div class="si-results"></div>`);
   const f=dialog.querySelector('form'),results=dialog.querySelector('.si-results');
   f.onsubmit=async e=>{
     e.preventDefault();const term=formValue(f,'q');results.replaceChildren();
     if(term.length<3&&!/^#[0-9]+$/.test(term)){msg(dialog,'請輸入至少 3 碼。',true);return}
     f.querySelector('button').disabled=true;msg(dialog,'查詢中…');
     try{
       const {rows}=await api('search',{query:term});
       if(!active())return;
       msg(dialog,rows.length?'':'查無可核對的歷史資料，請試完整訂單號。');
       for(const r of rows.filter(validSource)){
         const b=document.createElement('button');b.type='button';
         b.innerHTML=`<span><b>${esc(r.channel)}　${esc(r.orderNo)}</b><small>${esc(String(r.handledAt||'').slice(0,10))}</small></span><span>${esc(r.invoiceNumber||'核對發票')}　›</span>`;
         b.onclick=()=>open(r,'detail',()=>history(term));results.append(b);
       }
     }catch(e){if(active())msg(dialog,e.message,true)}finally{f.querySelector('button').disabled=false}
   };
   f.elements.q.focus();if(q)f.requestSubmit();
 }

 async function open(r,act='detail',back){
   const active=frame('發票處理',r,'<p>核對原發票中…</p>',back);
   try{
     const d=await fetchDetail(r);
     if(!active())return;
     refreshPanel(r,d);
     const goBack=()=>open(r,'detail',back);
     if(act==='detail'||!ready(d)){
       frame('發票處理',r,`<div class="si-summary">${summary(d)}</div>${(d.items||[]).map(i=>`<div class="si-line"><span>${esc(i.name)}</span><span>可退 ${i.qty} 件</span></div>`).join('')}<div class="si-actions">${actions(d)}</div>`,back);
       for(const b of dialog.querySelectorAll('.si-actions button'))b.onclick=()=>open(r,b.dataset.si,back);
       return;
     }
     let body='',label='';
     if(act==='correct'){
       check(d.canCorrect,'請先核對原單、申報期別與更正資格。');
       label='確認作廢並改開三聯';
       body=`<p class="si-caution">原二聯作廢成功後才會開新發票。商品與含稅總額不變。</p>${companyFields()}
       ${field('更正原因','reason',20,'','買方需改開統編發票')}
       <label>原紙本處理<select name="paper"><option value="">請選擇</option><option value="back">已收回原發票</option><option value="none">未交付，已確認無待印工作</option></select></label>
       ${field('合意紀錄','evidence',80,'例如聯繫日期及對話紀錄編號')}
       ${confirmBox('unreported','已確認原發票尚未申報') }${confirmBox('consent','已與買方確認更正，並核對新統編及抬頭')}`;
     }else if(act==='return'){
       check(d.canReturn,'此發票目前無可退明細。');
       label='確認送出退貨折讓';
       body=`<p class="si-caution">只處理發票折讓，平台退款及商品入庫須另行核對。</p>
        ${d.items.map((i,n)=>`<label class="si-line"><span>${esc(i.name)}<small>可退 ${i.qty} 件 ・ ${dollars(i.value)}</small></span><input aria-label="第 ${n+1} 項退貨件數" name="qty${n}" type="number" value="0" min="0" max="${i.qty}" step="1" ${i.qty?'':'disabled'}></label>`).join('')}
        <div class="si-total">本次折讓 <strong id="si-refund">NT$0</strong></div>
        ${field('退貨單號','ref')}${field('退貨原因','reason',80,'','商品退貨')}${field('合意紀錄','evidence',80,'例如平台退貨紀錄編號')}
        ${confirmBox('consent','已確認退貨明細、折讓金額及買方同意紀錄')}`;
     }else{
       check(d.paper&&act===(d.printed?'reprint':'retry'),'列印狀態已更新，請重新核對。');
       label=d.printed?'確認補印發票':'確認列印原發票';
       body=`<p class="si-caution">${d.printed?'使用同一張發票號碼，紙本標示「補印」。':'只列印已開立的原發票。'}不會重新開票或重印貨運單。</p>
        <p>副機 YOUZI-2　／　發票機 Q90EC</p>${confirmBox('confirm','已檢查印表機與待印工作，確定需要列印')}`;
     }
     const current=frame(({correct:'二聯改開三聯',return:'退貨／折讓',reprint:'補印發票',retry:'列印原發票'})[act],r,
       `<div class="si-summary">${summary(d)}</div><form class="si-form">${body}<button type="submit" class="${['return','correct'].includes(act)?'si-risk':'si-main'}">${label}</button></form>`,goBack);
     const f=dialog.querySelector('form'),val=k=>formValue(f,k),has=k=>checked(f,k);
     if(act==='correct')bindCompany(dialog,{});
     function quote(){
       const quantities=d.items.map((i,n)=>Number(val('qty'+n)));
       let refund=0;
       d.items.forEach((i,n)=>{
         const q=quantities[n];check(Number.isInteger(q)&&q>=0&&q<=i.qty,'請核對每個品項可退的件數。');
         if(q)refund+=Number((2n*BigInt(i.value)*BigInt(q)+BigInt(i.qty))/(2n*BigInt(i.qty)));
       });
       return {quantities,refund};
     }
     if(act==='return')f.oninput=()=>{
       try{f.querySelector('#si-refund').textContent=dollars(quote().refund);msg(dialog,'')}
       catch(e){f.querySelector('#si-refund').textContent='—';msg(dialog,e.message,true)}
     };
     f.onsubmit=async e=>{
       e.preventDefault();if(pending)return;
       try{
         const data={...identity(r),number:d.number,revision:d.revision};
         if(['correct','return'].includes(act)){
           if(act==='correct'){
             Object.assign(data,readCompany(f));
             check(val('paper')&&has('unreported'),'請核對紙本狀態及申報情況。');
             Object.assign(data,{paperRecovered:val('paper')==='back',neverDelivered:val('paper')==='none',queueClear:val('paper')==='none',unreported:true});
           }else{
             Object.assign(data,quote(),{ref:val('ref')});
             check(data.ref&&data.refund>0,'請選擇退貨數量並填入退貨單號。');
           }
           check(val('reason')&&val('evidence')&&has('consent'),'請填寫原因、合意紀錄並勾選確認。');
           Object.assign(data,{reason:val('reason'),evidence:val('evidence'),consent:true});
         }else{check(has('confirm'),'請先檢查副機佇列及出紙情況。');data.confirm=true}
         pending=true;dialog.querySelectorAll('button').forEach(b=>b.disabled=true);
         msg(dialog,'主機核對中，請勿重複操作。');
         const result=await api(act,data);
         if(!current())return;
         cache.delete(id(r));
         frame('處理結果',r,`<div class="si-summary">${esc(result.message)}</div>${button('again','查看發票狀態','si-main')}`,back);
         dialog.querySelector('[data-si=again]').onclick=goBack;
         fetchDetail(r).then(x=>refreshPanel(r,x)).catch(()=>{});
       }catch(e){if(current())msg(dialog,e.message,true)}
       finally{pending=false;if(current())dialog.querySelectorAll('button').forEach(b=>b.disabled=false)}
     };
   }catch(e){if(active())msg(dialog,e.message,true)}
 }
 function refreshPanel(r,d){
   const node=document.querySelector('#detail .si-panel');
   if(node?.dataset.invoiceKey===id(r)&&node.paint)node.paint(d);
 }
 function submitted(r){
   if(!validSource(r))return;
   drafts.delete(id(r));saved.delete(id(r));cache.delete(id(r));
 }
 function reset(){
   drafts.clear();saved.clear();cache.clear();if(dialog.open)dialog.close();
   document.querySelector('#detail .si-panel')?.remove();document.getElementById('si-history')?.remove();
 }
 return {eligible:validSource,historyButton,mount,prepare,submitted,reset,available,
   needsCheck:()=>available()||mode()==='offline',
   invalidate:()=>{cache.clear();if(!pending&&dialog.open)dialog.close()},
   destroy:()=>{reset();dialog.remove()}};
}
// The preview generator replaces this bootstrap with an isolated simulator.
function start(){
 if(W.parent===W||new URLSearchParams(location.search).get('embedded')!=='1')return;
 try{if(W.parent.location.origin!==location.origin)return}catch{return}
 const fb=W.parent.firebase;
 if(!fb?.auth||!fb?.firestore)return;
 let unsub=null,expiry;
 fb.auth().onAuthStateChanged(user=>{
   unsub?.();clearTimeout(expiry);W.YouziShippingInvoice?.destroy();delete W.YouziShippingInvoice;
   if(!user)return;
   let mode='checking',wasLive=false;
   const fn=name=>fb.app().functions('asia-east1').httpsCallable(name);
   async function api(action,body){
     check(mode==='live','開票主機未連線，請先核對原單。');
     const requestId=crypto.randomUUID(),call=fn('shippingInvoiceDesk');
     for(let i=0;i<100;i++){
       check(fb.auth().currentUser===user,'請重新登入系統。');
       const {data:p}=await call(i?{action:'result',requestId}:{action,requestId,body});
       check(fb.auth().currentUser===user,'請重新登入系統。');
       if(p.status==='done')return p.result;
       check(p.status==='pending',p.error||'主機尚未確認結果，請重新查詢。');await sleep(900);
     }
     throw Error('主機尚未回覆，請查詢原單，勿重複送出。');
   }
   const desk=install(api,async ban=>(await fn('invoiceBusinessName')({ban})).data,()=>mode);
   W.YouziShippingInvoice=desk;
   function update(next){
     if(fb.auth().currentUser!==user||desk!==W.YouziShippingInvoice||mode===next)return;
     mode=next;desk.invalidate();
     if(typeof render==='function'&&document.getElementById('packingApp')?.hidden===false)render();
   }
   unsub=fb.firestore().collection('opsSettings').doc('posInvoiceTransport').onSnapshot({includeMetadataChanges:true},snap=>{
     if(fb.auth().currentUser!==user||desk!==W.YouziShippingInvoice)return;
     const p=snap.data(),ms=p?.shippingDeskAvailableUntil-Date.now();
     if(snap.metadata?.fromCache||snap.metadata?.hasPendingWrites){
       if(mode==='checking')update('unknown');return;
     }
     clearTimeout(expiry);
     if(p?.shippingDeskEnabled===true&&Number.isSafeInteger(p.shippingDeskAvailableUntil)&&ms>0){
       wasLive=true;update('live');expiry=setTimeout(()=>update('offline'),Math.min(125000,ms));
     }else update(wasLive||p?.shippingDeskEnabled===true?'offline':'waiting');
   },()=>update(wasLive?'offline':'unknown'));
 });
}
start();
})(window);
