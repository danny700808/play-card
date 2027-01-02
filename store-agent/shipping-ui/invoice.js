/* Shared manager invoice dialog for embedded shipping and order overview. No label endpoints. */
(function(W){
'use strict';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dollars=x=>'NT$'+Number(x).toLocaleString('zh-TW');
const sleep=n=>new Promise(r=>setTimeout(r,n));
const validBan=s=>/^\d{8}$/.test(s)&&s!=='00000000';
const selectionVersion=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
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
const voidReasons=['誤開發票','未成交誤開','重複開立','統編或抬頭錯誤','品項或金額錯誤'];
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
function expectedAmount(r){
 const n=Number(r.paidAmountStatus==='confirmed'?r.paidAmount:
   r.paidAmountStatus==='pending_collection'?r.payableAmount:null);
 return Number.isSafeInteger(n)&&n>0?n:0;
}
function install(api,lookup,mode=()=>'live',recheck=()=>{},overview=false,packingOnly=false){
 const drafts=new Map(),saved=new Map(),cache=new Map(),reads=new Map(),printedPacking=new Map();
 function forget(k){cache.delete(k);reads.delete(k)}
 const available=()=>mode()==='live';
 // The official shipment and COD stay unchanged. Only a host-accepted
 // adjustment may supply a separate set of lines for our packing printouts.
 const whole=(n,min=0)=>Number.isSafeInteger(n)&&n>=min&&n<=999999999;
 const validText=(v,max)=>typeof v==='string'&&v.trim()&&[...v].length<=max&&!/[\x00-\x1f\x7f\ufffe\uffff\ud800-\udfff]/u.test(v);
 const changeKey=r=>'youziInvoiceDraft:'+r.key;
 function markEdit(r,value){
   // Remember only a warning on reload, never amounts, buyer data or an approval.
   try{
     if(value)W.sessionStorage.setItem(changeKey(r),'1');
     else W.sessionStorage.removeItem(changeKey(r));
   }catch{}
 }
 function needsRestore(r){
   try{return r.channel==='蝦皮'&&W.sessionStorage.getItem(changeKey(r))==='1'}catch{return false}
 }
 function canQuote(r){
   return r.channel==='蝦皮'&&r.stage==='pending'&&!r.stale&&!r.handlingChanged&&!r.handled&&
     !(Number(r.printCount)>0)&&!r.handlingAction&&!r.platformAcquired&&!r.platformPrinted&&
     expectedAmount(r)>0&&(!r.paidCurrency||r.paidCurrency==='TWD')&&
     Array.isArray(r.items)&&r.items.length>0&&r.items.length<=999&&r.items.every(i=>/^\d{1,30}$/.test(i.id));
 }
 function signature(r){
   return JSON.stringify([id(r),r.paidAmountStatus,expectedAmount(r),
     r.items.map(i=>[String(i.id),i.name,i.sku,i.variant,i.quantity])]);
 }
 function validateSourceLines(q,r){
   const bad='原單明細或金額已變動，請更新清單後重試。';
   check(q&&whole(q.amount,1)&&q.amount===expectedAmount(r)&&(!r.paidCurrency||r.paidCurrency==='TWD')&&
     whole(q.discount)&&whole(q.freight)&&Array.isArray(q.items)&&Array.isArray(r.items)&&q.items.length===r.items.length,bad);
   const rows=new Map(r.items.map(i=>[String(i.id),i]));
   let sum=0;
   for(const item of q.items){
     const original=rows.get(item.id);
     check(original&&validText(item.name,100)&&item.name===original.name&&
       String(item.sku||'').trim()===String(original.sku||'').trim()&&
       whole(item.qty,1)&&item.qty===original.quantity&&whole(item.unitPrice,1),bad);
     rows.delete(item.id);
     sum+=item.qty*item.unitPrice;
   }
   check(!rows.size&&Number.isSafeInteger(sum)&&sum+q.freight-q.discount===q.amount,bad);
 }
 function validateQuote(q,r){
   check(typeof q?.basis==='string'&&/^[0-9a-f]{64}$/.test(q.basis),'原單明細已變動，請更新清單後重試。');
   validateSourceLines(q,r);
   return q;
 }
 function getQuote(r,s){
   const key=signature(r);
   if(s.quote?.key===key&&s.quote.until>Date.now())return s.quote;
   const entry=s.quote={key,until:Infinity};
   entry.request=(async()=>{
     try{
       const q=await api('quote',identity(r));
       check(signature(r)===key,'訂單已變更，請更新清單。');
       entry.value=validateQuote(q,r);
     }catch(e){entry.error=e.message||'無法取得原單明細，請重試。'}
     entry.until=Date.now()+(entry.value?300000:60000);
   })();
   return entry;
 }
 function displayPrices(box,q){
   const lines=new Map(q?.items.map(i=>[i.id,i]));
   for(const node of box.closest('#detail').querySelectorAll('.packing-section [data-line-id]')){
     const i=lines.get(node.dataset.lineId);
     node.querySelector('.si-price')?.remove();
     if(i)node.insertAdjacentHTML('beforeend',`<div class="si-price"><span>原單單價 <b>${dollars(i.unitPrice)}</b></span><span>小計 <b>${dollars(i.unitPrice*i.qty)}</b></span></div>`);
   }
 }
 function calculate(edit){
   const {source,items}=edit;
   const lines=[];
   let subtotal=0,changed=false;
   for(const [index,original] of source.items.entries()){
     const line=items[index],name=line.name.trim(),qty=Number(line.qty),unitPrice=Number(line.unitPrice);
     check(line.id===original.id&&validText(name,100),`第 ${index+1} 項請填寫品名，最多 100 字。`);
     check(/^\d+$/.test(line.qty)&&whole(qty)&&qty<=original.qty,`第 ${index+1} 項數量需為 0 到 ${original.qty} 的整數。`);
     check(/^\d+$/.test(line.unitPrice)&&whole(unitPrice,1),`第 ${index+1} 項請填寫正整數單價。`);
     lines.push({id:original.id,qty,name:qty?name:original.name,unitPrice:qty?unitPrice:original.unitPrice});
     changed||=qty!==original.qty||unitPrice!==original.unitPrice||name!==original.name;
     subtotal+=qty*unitPrice;
   }
   const total=subtotal+source.freight-source.discount;
   check(subtotal>source.discount&&whole(total,1),'請保留出貨品項，商品合計扣除折扣後須大於零，開票金額不得超過 999,999,999 元。');
   return {lines,total,subtotal,changed};
 }
 function adjustment(edit){
   const {lines,total,changed}=calculate(edit),reason=edit.reason.trim();
   check(changed,'明細尚未修改，如要依原單開票請按「恢復原單」。');
   check(validText(reason,80),'請填寫修改原因，最多 80 字。');
   check(edit.confirmed,'請先確認買家已同意，且已安排差額處理。');
   return {basis:edit.source.basis,items:lines,total,reason,confirmed:true};
 }
 function totals(source,result){
   const diff=result?result.total-source.amount:0;
   const cell=(name,value,cls='')=>`<div class="${cls}"><span>${name}</span><b>${value}</b></div>`;
   return cell('原應收',dollars(source.amount))+cell('商品合計',result?dollars(result.subtotal):'—')+
     cell('原運費','＋'+dollars(source.freight))+cell('整單折扣','−'+dollars(source.discount))+
     cell('與原單差額',result?(diff>0?'＋':diff<0?'−':'')+dollars(Math.abs(diff)):'—',diff?'si-diff':'')+
     cell('最終開票',result?dollars(result.total):'—','si-final');
 }
 function renderBill(area,s,r,locked,repaint){
   if(!area?.isConnected||drafts.get(id(r))!==s)return;
   const edit=s.edit,quote=canQuote(r)?(!locked?getQuote(r,s):s.quote):null;
   const q=quote&&quote.key===signature(r)?quote.value:null;
   const reset=button('restore','恢復原單','si-link'),label='修改'+(s.kind==='company'?'三聯':'二聯')+'發票';
   const bind=(name,fn)=>{const b=area.querySelector(`[data-si="${name}"]`);if(b)b.onclick=fn};
   const paint=()=>renderBill(area,s,r,locked,repaint);
   displayPrices(area,q);
   const entries=area.closest('.si-panel').querySelector('.si-edits');
   const changed=edit&&q&&(edit.source.basis!==q.basis||edit.key!==quote.key);
   const failed=quote?.error||(!canQuote(r)&&'訂單狀態已變更，請更新清單。');
   entries.replaceChildren();
   if(!failed&&!changed){
     entries.innerHTML=button('edit','修改二聯發票')+button('edit-company','修改三聯發票');
     for(const entry of entries.querySelectorAll('button')){
       entry.disabled=locked||!q;
       entry.onclick=()=>{
         if(locked||!q||!entry.isConnected||s.quote!==quote)return;
         s.kind=entry.dataset.si==='edit-company'?'company':'personal';
         if(!edit){
           s.edit={source:q,key:quote.key,items:q.items.map(({id,name,qty,unitPrice})=>({id,name,qty,unitPrice})),reason:'',confirmed:false};
           markEdit(r,true);
         }else if(edit.applied){
           delete edit.applied;edit.confirmed=false;
         }
         repaint();
       };
     }
   }
   if(!q){
     area.innerHTML=`<div class="si-row"><span class="si-help">${failed?esc(failed):'正在核對原單單價…'}</span>`+
       (failed?button('reload','重查明細','si-link'):'')+
       (edit||needsRestore(r)?reset:'')+'</div>';
     if(!failed&&!locked)quote?.request.then(()=>{if(s.quote===quote)paint()});
     bind('reload',()=>{delete s.quote;paint()});
   }else if(!edit){
     const missing=needsRestore(r);
     area.innerHTML=`<div class="si-row"><span class="si-help">原應收 <strong>${dollars(q.amount)}</strong>　含運費 ${dollars(q.freight)}，已扣折扣 ${dollars(q.discount)}</span></div>`+
       (missing?`<div class="si-caution">上次的修改內容已不在此頁，請重新修改或明確恢復原單。${reset}</div>`:'');
   }else if(changed){
     area.innerHTML=`<div class="si-caution">原訂單已變更，草稿已暫停。請恢復原單後重新核對。${reset}</div>`;
   }else if(edit.applied){
     area.innerHTML=`<div class="si-row"><b>已套用開票明細</b>${reset}</div>`+
       edit.applied.items.map(i=>`<div class="si-line"><span>${esc(i.name)}</span><b>${i.qty?i.qty+' × '+dollars(i.unitPrice):'不出貨'}</b></div>`).join('')+
       `<div class="si-balance">${totals(q,calculate(edit))}</div><div class="si-help">修改原因　${esc(edit.reason)}。包貨明細與貨運單底端會同步更新。蝦皮原單與代收金額不變，差額須另行處理。</div>`;
   }else{
     const input=(name,value,qty=false)=>`<input data-field="${name}" autocomplete="off" value="${esc(value)}" `+
       (name==='name'?'maxlength="100"':`inputmode="numeric" maxlength="9" aria-label="${qty?'開票數量':'開票單價'}"`)+'>';
     area.innerHTML=`<div class="si-row"><b>${label}</b>${reset}</div>
       <p class="si-caution">發票、包貨明細與貨運單底端會同步更新。蝦皮原單與代收金額不變，不會自動退款。運費與整單折扣固定。</p>`+
       edit.items.map((i,n)=>{
         const original=q.items[n],sku=W.ShippingModel?.formatSku(original.sku)||original.sku;
         return `<div class="si-product" data-line="${n}">
           <div class="si-row"><strong>${n+1}　${esc(sku||original.name)}</strong>
           <span>原單 ${original.qty} × ${dollars(original.unitPrice)} ＝ ${dollars(original.qty*original.unitPrice)}</span></div>
           <label>開票品名${input('name',i.name)}</label>
           <div class="si-pricing"><label>數量${input('qty',i.qty,true)}</label><label>單價（元）${input('unitPrice',i.unitPrice)}</label>
           <label>小計<output></output></label>${button('omit','不出貨')}</div></div>`;
       }).join('')+`<div class="si-balance" aria-live="polite"></div>
       <div class="si-row si-reason"><b>修改原因（必填）</b>${button('short','缺貨')}${button('price','議價')}</div>
       <input aria-label="修改原因" name="adjustReason" maxlength="80" value="${esc(edit.reason)}" placeholder="選擇原因或輸入說明，最多 80 字" autocomplete="off">
       <label class="si-check"><input type="checkbox" name="agreed" ${edit.confirmed?'checked':''}>已與買家協議開票內容，並已安排差額處理。</label>
       <div class="si-row"><span class="si-feedback" role="status"></span>${button('apply','套用開票明細','si-main')}</div>`;
     const feedback=area.querySelector('.si-feedback'),consent=area.querySelector('[name=agreed]');
     function update(changed=true){
       if(changed)consent.checked=edit.confirmed=false;
       let result;
       try{result=calculate(edit);feedback.textContent='套用後再列印貨運單。'}
       catch(e){feedback.textContent=e.message}
       area.querySelector('.si-balance').innerHTML=totals(q,result);
     }
     for(const row of area.querySelectorAll('[data-line]')){
       const n=Number(row.dataset.line),line=edit.items[n],original=q.items[n];
       const omit=row.querySelector('[data-si=omit]');
       const refresh=()=>{
         const removed=/^0+$/.test(line.qty);
         omit.textContent=removed?'恢復出貨':'不出貨';
         omit.setAttribute('aria-pressed',String(removed));
         if(removed)Object.assign(line,{unitPrice:original.unitPrice,name:original.name});
         for(const el of row.querySelectorAll('[data-field]')){
           if(el.dataset.field!=='qty'){el.disabled=removed;if(removed)el.value=line[el.dataset.field]}
         }
         const sub=line.qty*line.unitPrice;
         row.querySelector('output').textContent=/^\d+$/.test(line.qty)&&line.qty<=original.qty&&/^\d+$/.test(line.unitPrice)&&whole(+line.unitPrice,1)&&Number.isSafeInteger(sub)?dollars(sub):'—';
       };
       for(const el of row.querySelectorAll('[data-field]'))el.oninput=()=>{line[el.dataset.field]=el.value;refresh();update()};
       omit.onclick=()=>{line.qty=/^0+$/.test(line.qty)?original.qty:0;row.querySelector('[data-field=qty]').value=line.qty;refresh();update()};
       refresh();
     }
     const reason=area.querySelector('[name=adjustReason]');
     reason.oninput=()=>{edit.reason=reason.value;update()};
     for(const [name,text] of [['short','缺貨'],['price','議價']])bind(name,()=>{reason.value=text;reason.oninput()});
     consent.onchange=()=>{edit.confirmed=consent.checked;update(false)};
     bind('apply',()=>{
       try{edit.applied=adjustment(edit);paint()}
       catch(e){feedback.textContent=e.message}
     });
     update(false);
   }
   bind('restore',()=>{delete s.edit;markEdit(r,false);paint()});
 }
 const statusText=()=>({waiting:'待核准啟用',checking:'核對啟用狀態中',offline:'開票主機未連線',unknown:'無法確認開票狀態'}[mode()]||'尚未啟用');
 let version=0;
 const dialog=document.createElement('dialog');
 dialog.className='si si-dialog';dialog.setAttribute('aria-labelledby','si-title');
 document.body.append(dialog);
 let pending=false;
 dialog.addEventListener('cancel',e=>{if(pending)e.preventDefault()});
 dialog.addEventListener('close',()=>{version++;dialog.replaceChildren()});
 function frame(title,r,body,back,footer=''){
   const epoch=++version;
   const link=back&&!footer?button('back','← 返回','si-link'):'';
   const order=r?'<div class="si-id"><b>'+esc(r.channel)+'</b>'+esc(r.orderNo)+'</div>':'';
   dialog.innerHTML='<header>'+link+'<div><h2 id="si-title">'+esc(title)+'</h2>'+order+'</div>'+
     '<button type="button" data-si="close" aria-label="關閉" class="si-close">×</button></header>'+
     '<div class="si-body">'+body+(footer?'':hint)+'</div>'+
     (footer?'<footer class="si-foot">'+hint+footer+'</footer>':'');
   dialog.querySelector('[data-si=close]').onclick=()=>{if(!pending)dialog.close()};
   if(back)dialog.querySelector('[data-si=back]').onclick=()=>{if(!pending)back()};
   if(!dialog.open)dialog.showModal();
   return ()=>epoch===version&&dialog.open;
 }
 function bindCompany(root,s,row){
   const buyer=root.querySelector('[name=buyer]'),title=root.querySelector('[name=title]'),btn=root.querySelector('[data-si=lookup]');
   let token=0;
   buyer.oninput=()=>{token++;s.buyer=buyer.value.trim();s.title=title.value='';msg(root,'')};
   title.oninput=()=>{token++;s.title=title.value.trim();msg(root,'')};
   btn.onclick=async()=>{
     const ban=buyer.value.trim(),request=++token;
     if(!validBan(ban)){msg(root,'請輸入 8 碼統編。',true);buyer.focus();return}
     btn.disabled=true;msg(root,'正在查詢公司抬頭…');
     try{
       const found=packingOnly?await lookup(ban,identity(row)):await lookup(ban);
       if(!buyer.isConnected||!title.isConnected||!root.isConnected||request!==token||buyer.value!==ban)return;
       check(found?.ban===ban&&found.name,'查無相符的公司。');
       title.value=s.title=found.name;msg(root,'已帶入抬頭，請核對後再送出。');
     }catch(e){if(request===token)msg(root,'查無相符資料或連線失敗，請確認統編或手動輸入抬頭。',true)}
     finally{btn.disabled=false}
   };
 }
 const ready=(d)=>d?.state==='accepted'&&d.number;
 function actions(d,detail=false){
   const refresh=detail?'':button('detail','更新狀態','si-link');
   if(!ready(d)||packingOnly)return refresh;
   const credit=d.canReturn?button('return',detail?'部分退貨／折讓':'退貨／折讓','si-main'):'';
   const cancel=d.canVoid===true?button('voidOnly',detail?'整張作廢':'作廢發票','si-void'):
     d.voidOffline?'<button type="button" disabled>作廢服務離線</button>':'';
   const main=credit||cancel?'<div class="si-primary-actions">'+credit+cancel+'</div>':'';
   if(overview)return main+refresh;
   const print=d.paper?button(d.printed?'reprint':'retry',d.printed?'補印發票':'列印原發票'):'';
   const correct=d.canCorrect?button('correct','作廢並改開三聯'):'';
   return main+(print||correct?'<details class="si-secondary"><summary>列印與更正</summary>'+print+correct+'</details>':'')+refresh;
 }
 function summary(d){
   if(!d)return '正在讀取發票…';
   if(!ready(d))return esc(d.message||'尚未找到已開立的發票');
   const left=Array.isArray(d.items)?d.items.reduce((sum,i)=>sum+i.value,0):d.total;
   const credit=left<d.total?'<div>已折讓 '+dollars(d.total-left)+'　剩餘可退 '+dollars(left)+'</div>':'';
   return `<strong>${d.kind==='company'?'三聯發票':'二聯發票'} ・ ${esc(d.number)}</strong>　${dollars(d.total)}${credit}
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
     if(mode()!=='waiting'){
       box.querySelector('.si-help').textContent=packingOnly?'請確認主機開票程式已連線，再重新查詢。':'請先重新查詢開票主機。若無讀取權限，請重新登入管理者帳號。';
       box.insertAdjacentHTML('beforeend',button('check','重新查詢開票狀態'));
       box.querySelector('[data-si=check]').onclick=recheck;
     }
     return;
   }
   if(done){
     // The local optimistic update precedes the host's print-event acknowledgement.
     if(packingOnly&&locked){
       box.textContent='正在更新出貨紀錄，完成後可在「已處理」查看發票。';
       return;
     }
     const paint=d=>{
       if(!box.isConnected)return;
       if(packingOnly){
         box.innerHTML='<div class="si-row"><div>'+summary(d)+'</div>'+button('refresh','更新狀態','si-link')+'</div>'+
           (ready(d)?'<div class="si-help">發票異動請由管理者至出貨工作台辦理。</div>':'');
         const refresh=box.querySelector('[data-si=refresh]');
         refresh.onclick=async()=>{
           refresh.disabled=true;
           try{paint(await fetchDetail(r,true))}catch(e){if(!e.superseded)paint({message:e.message})}
         };
         return;
       }
       box.innerHTML=`<div class="si-row"><div>${summary(d)}</div></div><div class="si-actions">${actions(d)}</div>${hint}`;
       box.onclick=e=>{const act=e.target.closest('[data-si]')?.dataset.si;if(act)open(r,act)};
     };
     const hit=cache.get(k);
     const fresh=hit&&ready(hit.value)&&Date.now()<hit.until;
     box.dataset.invoiceKey=k;box.paint=paint;paint(fresh?hit.value:null);
     if(!fresh)fetchDetail(r).then(paint).catch(e=>{if(!e.superseded)paint({message:e.message})});
     return;
   }
   const amount=expectedAmount(r);
   for(const b of before.querySelectorAll('#prepare,#shopeeDirectPrint,#showProvidedDocument,#packing')){
     if(!locked&&!b.disabled&&!b.textContent.includes('補印')&&!b.textContent.includes('發票')){
       if(b.id==='packing'){b.textContent='包貨明細＋貨運單＋發票';b.title='包貨明細與貨運單合併列印，發票另送發票機';}
       else if(b.textContent.includes('列印'))b.textContent+='＋發票';
     }
   }
   const s=drafts.get(k)||{kind:'personal',buyer:'',title:''};
   drafts.set(k,s);
   const paint=()=>{
     const company=s.kind==='company';
     const showBill=canQuote(r)||s.edit||needsRestore(r);
     const kinds=`<div class="si-switch"><button type="button" data-si="personal" aria-pressed="${!company}">二聯發票</button><button type="button" data-si="company" aria-pressed="${company}">${company?'三聯發票':'改成三聯發票'}</button></div>`;
     box.innerHTML=`<fieldset ${locked?'disabled':''}><div class="si-row">
       <div><b>隨單發票</b> <span class="si-dot">${company?'三聯':'預設二聯'}</span></div>
       ${showBill?`<div class="si-kinds">${kinds}<div class="si-edits" role="group" aria-label="修改發票明細"></div></div>`:kinds}</div>
       ${company?companyFields(s):''}
       ${showBill?'<div class="si-bill"></div>':''}
       <div class="si-help">${!showBill&&amount?'<strong>預計開票 '+dollars(amount)+'</strong>（'+(r.paidAmountStatus==='confirmed'?'實付':'貨到付款應收')+'）　':''}${company?'請核對統編與抬頭。':''}${W.YouziDeskLayout?.compact()?'':'二聯經買方同意免附明細時只印證明聯，三聯含明細。貨運單與發票分別送印，補印貨運單不會重開發票。'}</div>${hint}</fieldset>`;
     for(const b of box.querySelectorAll('.si-switch button'))b.onclick=()=>{
       if(s.kind===b.dataset.si)return;
       s.kind=b.dataset.si;paint();box.querySelector('[name=buyer]')?.focus();
     };
     if(company)bindCompany(box,s,r);
     if(showBill)renderBill(box.querySelector('.si-bill'),s,r,locked,paint);
   };
   paint();
 }
 function packingLines(row,{original,agreed}){
   validateSourceLines(original,row);
   const bad='請核對包貨明細與開票總額，尚未送印。';
   check(Array.isArray(agreed?.items)&&agreed.items.length===row.items.length&&whole(agreed.total,1),bad);
   // Match immutable source line IDs, not position or SKU. The same SKU can
   // appear multiple times. Keep each original variant and product image.
   const byId=new Map(agreed.items.map(line=>[line.id,line]));
   const items=[];
   let subtotal=0;
   for(const item of row.items){
     const line=byId.get(String(item.id));
     check(line&&whole(line.qty)&&line.qty<=item.quantity&&whole(line.unitPrice,1)&&validText(line.name,100),
       '商品或數量與已確認明細不符，尚未送印。');
     byId.delete(line.id);
     subtotal+=line.qty*line.unitPrice;
     if(line.qty)items.push({...item,name:line.name,quantity:line.qty,remaining:line.qty});
   }
   check(!byId.size&&items.length&&Number.isSafeInteger(subtotal)&&subtotal>original.discount&&
     subtotal+original.freight-original.discount===agreed.total,bad);
   return {items,total:agreed.total};
 }
 async function reprintPacking(r){
   if(!validSource(r)||r.channel!=='蝦皮'||!(r.handled||W.ShippingModel?.wasPrinted(r)))return;
   const k=id(r),tracking=r.tracking;
   let savedPrint=printedPacking.get(k);
   if(!savedPrint){
     if(mode()==='waiting')return;
     check(available(),'暫時無法核對原發票品項，請重新查詢開票主機後再補印。');
     const hit=cache.get(k);
     const detail=hit&&ready(hit.value)&&Date.now()<hit.until?hit.value:await fetchDetail(r);
     if(!detail?.packingAdjustment)return;
     check((detail.state==='accepted'||(detail.state==='pending'&&detail.printed===true))&&
       detail.total===detail.packingAdjustment.agreed?.total,
       '原發票與包貨紀錄無法核對，尚未補印。');
     savedPrint={tracking,data:detail.packingAdjustment};
     packingLines(r,savedPrint.data);
     printedPacking.set(k,savedPrint);
   }
   if(!savedPrint.data)return;
   const render=row=>{
     check(printedPacking.get(k)===savedPrint&&validSource(row)&&id(row)===k&&
       !row.stale&&!row.handlingChanged&&!['partial','cancelled','review'].includes(row.stage)&&
       (!tracking||tracking===row.tracking)&&(!savedPrint.tracking||!row.tracking||savedPrint.tracking===row.tracking),
       '原貨運單或包貨紀錄已變更，尚未補印。');
     return packingLines(row,savedPrint.data);
   };
   render(r);
   return render;
 }
 async function prepare(r,onSavedVersion){
   if(!validSource(r))return;
   check(available(),'尚未確認開票主機狀態，請按「重新查詢開票狀態」，尚未取單。');
   const k=id(r),draft=drafts.get(k),s=draft||{kind:'personal'};
   const amount=expectedAmount(r),status=r.paidAmountStatus,currency=r.paidCurrency;
   delete s.packing;
   if(s.kind==='company'){
     check(validBan(s.buyer)&&s.title&&!/^\d{8}$/.test(s.title),'三聯發票須填寫 8 碼統編和公司抬頭，尚未取單。');
   }
   const b=Object.assign(identity(r),{kind:s.kind,buyer:s.kind==='company'?s.buyer:'',title:s.kind==='company'?s.title:''});
   const edit=s.edit;
   check(edit||!needsRestore(r),'這筆訂單有未完成的修改，請重新修改或恢復原單。尚未取單。');
   if(edit){
     check(edit.applied,'發票明細尚未套用，請先套用或恢復原單。尚未取單。');
     check(canQuote(r)&&signature(r)===edit.key,'原訂單已變更，請核對發票明細。尚未取單。');
     const quote=getQuote(r,s);
     await quote.request;
     check(available()&&drafts.get(k)===s&&s.edit===edit&&s.quote===quote&&quote.value?.basis===edit.source.basis,
       '無法核對最新原單，請更新明細。尚未取單。');
     b.adjustment=adjustment(edit);
     check(JSON.stringify(b.adjustment)===JSON.stringify(edit.applied),'開票內容已變更，請重新套用。');
   }
   if(saved.has(k))b.version=saved.get(k);
   const applied=edit?.applied,tracking=r.tracking,started=Date.now();
   const unchanged=()=>validSource(r)&&id(r)===k&&r.paidAmountStatus===status&&
     r.paidCurrency===currency&&expectedAmount(r)===amount&&drafts.get(k)===draft&&
     saved.get(k)===b.version&&s.kind===b.kind&&s.edit===edit&&
     (!b.buyer||s.buyer===b.buyer&&s.title===b.title);
   check(unchanged(),'訂單或發票選擇已變動，請重新核對。');
   let receipt=await api('select',b);
   const invoiceTotal=b.adjustment?.total??amount;
   const matches=p=>(!amount||p?.amount===amount)&&(edit?(p?.invoiceTotal===invoiceTotal&&
     drafts.get(k)===s&&s.edit===edit&&edit.applied===applied&&signature(r)===edit.key):
     p?.invoiceTotal===undefined||p.invoiceTotal===amount);
   check(matches(receipt),'訂單金額已變動，請重新讀取並核對。尚未取單。');
   if(receipt?.review===true){
     // The initial print click covers this exact order and buyer. A storefront
     // or older Shopee host may require one bound token before saving it.
     check(available()&&unchanged()&&receipt.saved===false&&typeof receipt.version==='string'&&
       receipt.version.startsWith('review-')&&selectionVersion.test(receipt.version.slice(7))&&
       amount>0&&(!currency||currency==='TWD')&&receipt.paid===(status==='confirmed')&&
       Number.isSafeInteger(receipt.discount)&&receipt.discount>=0&&(!edit||receipt.discount===edit.source.discount),
       '發票選擇或收款資料已變動，請重新核對。');
     receipt=await api('select',{...b,version:receipt.version});
     check(matches(receipt),'訂單金額已變動，請重新核對。尚未取單。');
     check(receipt?.review!==true&&typeof receipt?.version==='string'&&selectionVersion.test(receipt.version),
       '尚未確認發票選擇，請先重新核對。');
   }
   check(available(),'開票主機狀態已變更，請先重新核對，尚未取單。');
   check(unchanged(),'訂單或發票選擇已變動，請重新核對。');
   check(receipt?.saved===true&&!String(receipt.version).startsWith('review-'),
     '尚未確認發票選擇，請先重新核對。');
   saved.set(k,receipt.version);
   // Only expose this submission's final saved choice, never a review token
   // or a previously cached version belonging to a different attempt.
   if(r.channel==='蝦皮'&&typeof receipt.version==='string'&&selectionVersion.test(receipt.version))
     onSavedVersion?.(receipt.version,receipt.awaitingTracking);
   if(!edit)return;
   const {amount:originalAmount,discount,freight,items}=edit.source;
   const packing={original:{amount:originalAmount,discount,freight,items},
     agreed:{items:b.adjustment.items,total:invoiceTotal}};
   s.packing=packing;
   // Keep the 15-minute host lease scoped to this preparation. A tracking
   // number may be filled in by Shopee after select, before composing the PDF.
   const invoicePacking=row=>{
     check(available()&&drafts.get(k)===s&&s.packing===packing&&
       s.edit===edit&&edit.applied===applied&&s.kind===b.kind&&
       (b.kind!=='company'||s.buyer===b.buyer&&s.title===b.title)&&
       Date.now()-started<900000&&validSource(row)&&canQuote(row)&&
       signature(row)===edit.key&&(!tracking||row.tracking===tracking),
       '訂單或開票明細已變更或逾時，請重新核對，尚未送印。');
     return packingLines(row,packing);
   };
   return invoicePacking;
 }
 function fetchDetail(r,force=false){
   const k=id(r);
   if(!force&&reads.has(k))return reads.get(k);
   const latest=()=>{
     if(reads.get(k)!==read)throw Object.assign(Error('發票資料已更新，請重新查詢。'),{superseded:true});
   };
   const read=api('detail',identity(r)).then(d=>{
     latest();
     cache.set(k,{value:d,until:Date.now()+15000});return d;
   },e=>{
     latest();cache.delete(k);throw e;
   }).finally(()=>{if(reads.get(k)===read)reads.delete(k)});
   reads.set(k,read);return read;
 }
 function historyButton(work,channel){
   if(packingOnly)return;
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

 async function openOrder(orderId){
   if(packingOnly||pending||!/^\d{1,26}$/.test(orderId))return;
   const active=frame('訂單發票',null,'<p>正在核對原訂單與發票…</p>');
   try{
     check(available(),'開票主機尚未連線，請稍後重新查詢。');
     const {rows}=await api('search',{query:'YZES'+orderId});
     if(!active())return;
     const hits=rows.filter(r=>validSource(r)&&r.key==='EasyStore:'+orderId);
     check(hits.length===1,'這筆訂單尚無可核對的蝦皮或官網出貨發票。請確認出貨狀態與開票紀錄。');
     return open(hits[0]);
   }catch(e){if(active())frame('訂單發票',null,'<p class="si-caution">'+esc(e.message)+'</p>')}
 }
 async function open(r,act='detail',back){
   if(packingOnly||pending)return;
   const active=frame('發票處理',r,'<p>核對原發票中…</p>',back);
   try{
     const d=await fetchDetail(r,true);
     if(!active())return;
     refreshPanel(r,d);
     const goBack=()=>open(r,'detail',back);
     if(act==='detail'||!ready(d)){
       const slips=ready(d)?(d.credits||[]).map((c,i)=>`<div class="si-line si-slip"><span><b>第 ${i+1} 次折讓　− ${dollars(c.amount)}</b><small>折讓單 ${esc(c.number)}</small></span><button type="button" data-slip="${i}">列印折讓單</button></div>`).join(''):'';
       const items=(d.items||[]).map(i=>`<div class="si-line"><div>${esc(i.name)}<small>${i.value?'可退 '+esc(i.qty)+' 件':'已全額折讓'}</small></div><b>${dollars(i.value)}</b></div>`).join('');
       const controls=actions(d,true);
       frame('發票明細'+(ready(d)?' · '+d.number:''),r,
         (controls?'<div class="si-actions">'+controls+'</div>':'')+
         '<div class="si-summary">'+summary(d)+'</div>'+(items?'<div>'+items+'</div>':'')+slips,back,
         (back?button('back','返回清單'):'')+button('detail','更新狀態','si-link')+button('done','關閉'));
       dialog.querySelector('[data-si=done]').onclick=()=>{if(!pending)dialog.close()};
       for(const b of dialog.querySelectorAll('.si-actions [data-si],[data-si=detail]'))b.onclick=()=>open(r,b.dataset.si,back);
       for(const b of dialog.querySelectorAll('[data-slip]'))b.onclick=async()=>{
         const c=d.credits[Number(b.dataset.slip)];
         try{await printAllowance('manual',c.id,d.number,c.number)}
         catch(e){msg(dialog,e.message,true)}
       };
       return;
     }
     let body='',label='';
     if(act==='voidOnly'){
       check(d.canVoid===true,'這張發票目前無法作廢，請核對最新狀態。');
       label='核對整張作廢';
       body=`<p class="si-caution">整張作廢，不重開。退款與商品入庫請另行辦理。</p>
         <label>作廢原因<select name="reason" required><option value="">請選擇</option>${voidReasons.map(s=>'<option>'+s+'</option>').join('')}</select></label>
         ${d.paper?confirmBox('paperCollected','紙本發票已收回'):''}`;
     }else if(act==='correct'){
       check(d.canCorrect,'請先核對原單、申報期別與更正資格。');
       label='確認作廢並改開三聯';
       body=`<p class="si-caution">原二聯作廢成功後才會開新發票。商品與含稅總額不變。</p>${companyFields()}
       ${field('更正原因','reason',20,'','買方需改開統編發票')}
       <label>原紙本處理<select name="paper"><option value="">請選擇</option><option value="back">已收回原發票</option><option value="none">未交付，已確認無待印工作</option></select></label>
       ${field('合意紀錄','evidence',80,'例如聯繫日期及對話紀錄編號')}
       ${confirmBox('unreported','已確認原發票尚未申報') }${confirmBox('consent','已與買方確認更正，並核對新統編及抬頭')}`;
     }else if(act==='return'){
       check(d.canReturn&&Array.isArray(d.items)&&d.items.length&&d.items.every(i=>
         validText(i.name,100)&&whole(i.qty)&&whole(i.value)&&(!i.value||i.qty))&&whole(d.total,1)&&
         d.items.reduce((sum,i)=>sum+i.value,0)<=d.total,'此發票目前無可退明細，請重新查詢原單。');
       label='核對折讓';
       body=`<div><div class="si-actions si-return-tools"><b>可折讓 ${dollars(d.items.reduce((sum,i)=>sum+i.value,0))}</b>${button('clear','清空','si-link')}${button('all','全部退貨','si-link')}</div>
        ${d.items.map((i,n)=>!i.qty||!i.value?`<div class="si-line"><span>${esc(i.name)}</span>已全額折讓</div>`:
          `<div class="si-return-line"><div><b>${esc(i.name)}</b><small>可退 ${i.qty} 件 · ${dollars(i.value)}</small></div>
          <div class="si-amounts"><label>退貨數量（件）<input aria-label="第 ${n+1} 項退貨件數" name="qty${n}" type="number" inputmode="numeric" placeholder="0" min="0" max="${i.qty}" step="1"></label><span>或</span>
            <label>折讓金額（元）<input aria-label="第 ${n+1} 項折讓金額" name="discount${n}" type="number" inputmode="numeric" placeholder="0" min="0" max="${i.value}" step="1"></label></div></div>`).join('')}</div>
        <div class="si-credit-totals" aria-live="polite"><div class="si-total">本次折讓金額 <strong id="si-refund">NT$0</strong></div>
        <div class="si-row">折讓後餘額 <b id="si-balance">${dollars(d.items.reduce((sum,i)=>sum+i.value,0))}</b></div></div>
        <div class="si-credit-info">${field('退貨／折讓原因','reason',80)}${field('買方同意紀錄','evidence',80,'平台訊息日期或退款紀錄編號')}</div>
        ${field('平台單號（選填）','ref',80,'退貨或退款單號')}
        ${confirmBox('consent','已與買方確認內容與金額')}`;
     }else{
       check(d.paper&&act===(d.printed?'reprint':'retry'),'列印狀態已更新，請重新核對。');
       label=d.printed?'確認補印發票':'確認列印原發票';
       body=`<p class="si-caution">${d.printed?'使用同一張發票號碼，紙本標示「補印」。':'只列印已開立的原發票。'}不會重新開票或重印貨運單。</p>
        <p>副機 YOUZI-2　／　發票機 Q90EC</p>${confirmBox('confirm','已檢查印表機與待印工作，確定需要列印')}`;
     }
     const adjustment=act==='return'||act==='voidOnly';
     const title=({voidOnly:'整張作廢',correct:'二聯改開三聯',return:'退貨／折讓',reprint:'補印發票',retry:'列印原發票'})[act];
     const submit=`<button type="submit" ${adjustment?'form="si-adjust-form"':''} class="${['correct','voidOnly'].includes(act)?'si-risk':'si-main'}">${label}</button>`;
     const current=frame(title+(adjustment?' · '+d.number:''),r,
       (act==='return'?'':'<div class="si-summary">'+summary(d)+'</div>')+
       `<form class="si-form" ${adjustment?'id="si-adjust-form"':''}>${body}${adjustment?'':submit}</form>`,goBack,
       adjustment?button('back','回原單')+submit:'');
     const f=dialog.querySelector('form'),val=k=>formValue(f,k),has=k=>checked(f,k);
     if(act==='correct')bindCompany(dialog,{});
     const balance=act==='return'?d.items.reduce((sum,i)=>sum+i.value,0):0;
     // Use the original revision as a stable fallback for a negotiated
     // reduction that has no separate platform return document.
     const defaultRef='R-'+d.number+'-'+d.revision;
     const lineCredit=(i,q,off)=>q?Number((2n*BigInt(i.value)*BigInt(q)+BigInt(i.qty))/(2n*BigInt(i.qty))):off;
     function quote(){
       const read=name=>{
         const val=f.elements[name];
         check(!val?.validity.badInput&&/^[0-9]*$/.test(val?.value||''),'請輸入整數。');
         return Number(val?.value||0);
       };
       const quantities=d.items.map((i,n)=>read('qty'+n)),discounts=d.items.map((i,n)=>read('discount'+n));
       let refund=0;
       d.items.forEach((i,n)=>{
         const q=quantities[n],off=discounts[n];
         check(whole(q)&&q<=i.qty,'請核對每個品項可退的件數。');
         check(whole(off)&&off<=i.value,'折讓金額不可超過該品項餘額。');
         check(!q||!off,'第 '+(n+1)+' 項請擇一填寫退貨數量或折讓金額。');
         const amount=lineCredit(i,q,off);
         check(!q||amount>0,'該數量可退金額為零，請核對數量。');
         refund+=amount;
       });
       return discounts.some(Boolean)?{quantities,discounts,refund}:{quantities,refund};
     }
     if(act==='return'){
       let customReason=false;
       for(const action of ['all','clear'])f.querySelector('[data-si='+action+']').onclick=()=>{
         d.items.forEach((item,n)=>{
           if(!f.elements['qty'+n])return;
           f.elements['qty'+n].value=action==='all'?item.qty:'';
           f.elements['discount'+n].value='';
         });
         f.dispatchEvent(new W.Event('input',{bubbles:true}));
       };
       f.oninput=e=>{
         if(e.target===f.elements.reason)customReason=true;
         if(e.target!==f.elements.consent)f.elements.consent.checked=false;
         d.items.forEach((item,n)=>{
           const qty=f.elements['qty'+n],off=f.elements['discount'+n];
           if(!qty)return;
           qty.disabled=Number(off.value)>0&&!Number(qty.value);
           off.disabled=Number(qty.value)>0&&!Number(off.value);
         });
         const refund=f.querySelector('#si-refund'),left=f.querySelector('#si-balance');
         try{
           const q=quote();
           if(!customReason)f.elements.reason.value=!q.refund?'':!q.discounts?'商品退貨':q.quantities.some(Boolean)?'商品退貨及退差價':'協議退差價';
           refund.textContent=dollars(q.refund);left.textContent=dollars(balance-q.refund);msg(dialog,'');
         }catch(e){refund.textContent=left.textContent='—';msg(dialog,e.message,true)}
       };
     }
     let printSlip=false;
     function review(data){
       const isReturn=act==='return';
       const before=dialog.querySelector('.si-body'),foot=dialog.querySelector('.si-foot');
       const heading=dialog.querySelector('#si-title'),oldTitle=heading.textContent;
       const state=JSON.stringify([...new W.FormData(f)]);
       const pane=document.createElement('div'),buttons=document.createElement('footer');
       pane.className='si-body si-review';buttons.className='si-foot si-review-buttons';
       const row=(name,value)=>'<div class="si-row"><span>'+esc(name)+'</span><b>'+esc(value)+'</b></div>';
       const lines=isReturn?d.items.map((i,n)=>{
         const qty=data.quantities[n],off=data.discounts?.[n]||0;
         return qty||off?row(i.name+(qty?' × '+qty:'（退差價）'),'− '+dollars(lineCredit(i,qty,off))):'';
       }).join(''):'';
       const buyer=[d.buyer,d.title].filter(Boolean).join('　')||'消費者';
       pane.innerHTML='<div><b>原單　'+esc(d.number)+'</b> · '+esc(buyer)+'</div>'+
         (isReturn?'<div class="si-review-lines">'+lines+'</div>'+
          '<div class="si-summary">'+row('原單可折金額',dollars(balance))+row('本次折讓',dollars(data.refund))+row('折讓後餘額',dollars(balance-data.refund))+'</div>'+
          '<div>'+esc(data.reason)+'<small>買方同意紀錄　'+esc(data.evidence)+'</small>'+
          (val('ref')?'<small>平台單號　'+esc(data.ref)+'</small>':'')+'</div>'+
          confirmBox('printSlip','列印折讓單')+
          '<p class="si-caution">只送出折讓，平台退款與商品入庫另行辦理。</p>':
          '<div class="si-summary">'+row('發票總額',dollars(data.total))+row('作廢原因',data.reason)+
            (d.paper?row('紙本發票','已收回'):'')+'</div><p class="si-caution">整張作廢，不重開、不退款、不回補庫存。</p>');
       buttons.innerHTML=hint+button('edit','返回修改')+button('commit',isReturn?'確認送出折讓':'確認整張作廢',isReturn?'si-main':'si-risk');
       if(isReturn)pane.querySelector('[name=printSlip]').checked=printSlip;
       before.hidden=foot.hidden=true;
       heading.textContent=isReturn?'核對本次折讓':'確認整張作廢？';
       before.before(pane,buttons);
       const edit=buttons.querySelector('[data-si=edit]');
       edit.onclick=()=>{
         if(pending||!current()||!pane.isConnected)return;
         printSlip=checked(pane,'printSlip');
         pane.remove();buttons.remove();heading.textContent=oldTitle;
         before.hidden=foot.hidden=false;
         foot.querySelector('[type=submit]').focus();
       };
       buttons.querySelector('[data-si=commit]').onclick=async()=>{
         if(pending||!current()||!pane.isConnected)return;
         if(!available()||data.number!==d.number||data.revision!==d.revision||id(r)!==id(data)||
            state!==JSON.stringify([...new W.FormData(f)])){
           msg(buttons,'原單、連線或填寫內容已變動，請返回核對。',true);return;
         }
         const submit=isReturn&&checked(pane,'printSlip')?{...data,printSlip:true}:data;
         await send(submit);
       };
       edit.focus({preventScroll:true});
     }
     f.onsubmit=async e=>{
       e.preventDefault();if(pending||!current()||!f.isConnected||f.closest('[hidden]'))return;
       try{
         const data={...identity(r),number:d.number,revision:d.revision};
         if(act==='voidOnly'){
           check(voidReasons.includes(val('reason')),'請選擇作廢原因。');
           check(!d.paper||has('paperCollected'),'請先確認紙本發票已收回。');
           Object.assign(data,{reason:val('reason'),paperCollected:has('paperCollected'),total:d.total,confirm:true});
         }else if(['correct','return'].includes(act)){
           if(act==='correct'){
             Object.assign(data,readCompany(f));
             check(val('paper')&&has('unreported'),'請核對紙本狀態及申報情況。');
             Object.assign(data,{paperRecovered:val('paper')==='back',neverDelivered:val('paper')==='none',queueClear:val('paper')==='none',unreported:true});
           }else{
             Object.assign(data,quote(),{ref:val('ref')||defaultRef});
             check(data.refund>0,'請填入退貨數量或折讓金額。');
           }
           check(val('reason')&&val('evidence')&&has('consent'),'請填寫原因、合意紀錄並勾選確認。');
           Object.assign(data,{reason:val('reason'),evidence:val('evidence'),consent:true});
         }else{check(has('confirm'),'請先檢查副機佇列及出紙情況。');data.confirm=true}
         if(adjustment){
           msg(dialog,'');
           return review(data);
         }
         await send(data);
       }catch(e){if(current())msg(dialog,e.message,true)}
     };
     async function send(data){
       if(pending||!current())return;
       const controls=[...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled)')];
       try{
         pending=true;controls.forEach(el=>el.disabled=true);
         msg(dialog,'主機核對中，請勿重複操作。');
         const result=await api(act,data);
         if(!current())return;
         forget(id(r));
         if(act==='voidOnly')refreshPanel(r,{message:result.message});
         frame('處理結果',r,`<div class="si-summary">${esc(result.message)}</div>${button('again','查看發票狀態','si-main')}`,back);
         dialog.querySelector('[data-si=again]').onclick=goBack;
         fetchDetail(r).then(x=>refreshPanel(r,x)).catch(()=>{});
       }catch(e){
         if(current()&&e.uncertain){
           forget(id(r));
           refreshPanel(r,{message:e.message});
           frame('請核對原發票',r,'<p class="si-caution">'+esc(e.message)+'</p>'+button('again','重新查詢原發票','si-main'),back);
           dialog.querySelector('[data-si=again]').onclick=goBack;
         }else if(current())msg(dialog,e.message,true);
       }
       finally{pending=false;if(current())controls.forEach(el=>el.disabled=false)}
     }
   }catch(e){if(active())msg(dialog,e.message,true)}
 }
 function refreshPanel(r,d){
   const node=document.querySelector('#detail .si-panel');
   if(node?.dataset.invoiceKey===id(r)&&node.paint)node.paint(d);
 }
 function submitted(r){
   if(!validSource(r))return;
   const k=id(r);
   if(r.channel==='蝦皮'){
     markEdit(r,false);
     if(saved.has(k))printedPacking.set(k,{tracking:r.tracking,data:drafts.get(k)?.packing});
   }
   drafts.delete(k);saved.delete(k);forget(k);
 }
 function reset(){
   drafts.clear();saved.clear();cache.clear();reads.clear();printedPacking.clear();if(dialog.open)dialog.close();
   document.querySelectorAll('#detail .si-price').forEach(el=>el.remove());
   document.querySelector('#detail .si-panel')?.remove();document.getElementById('si-history')?.remove();
 }
 async function printAllowance(scope,id,number,allowanceNumber){
   check(!packingOnly&&!pending&&available(),'請先確認開票主機連線與權限。');
   if(!W.confirm('列印折讓單 '+allowanceNumber+'？\n原發票 '+number+'　副機 Q90EC'))return;
   pending=true;
   try{
     const body={scope,id,number,allowanceNumber,copy:false};
     let result=await api('printAllowance',body);
     if(result.confirmCopy){
       if(!W.confirm(result.message))return;
       result=await api('printAllowance',{...body,copy:true});
     }
     W.alert(result.message);
   }finally{pending=false}
 }
 return {openOrder,printAllowance,eligible:validSource,historyButton,mount,prepare,reprintPacking,submitted,reset,available,statusText,
   needsCheck:r=>mode()!=='waiting'||!!(r&&(drafts.get(id(r))?.edit||needsRestore(r))),
   invalidate:()=>{cache.clear();reads.clear();for(const s of drafts.values())delete s.quote;if(!pending&&dialog.open)dialog.close()},
   destroy:()=>{reset();dialog.remove()}};
}
// The preview generator replaces this bootstrap with an isolated simulator.
function start(overview=false){
 if(!overview&&(W.parent===W||new URLSearchParams(location.search).get('embedded')!=='1'))return;
 try{if(W.parent.location.origin!==location.origin)return}catch{return}
 const fb=W.parent.firebase;
 if(!fb?.auth||!fb?.firestore)return;
 let unsub=null,expiry,stopView;
 fb.auth().onAuthStateChanged(user=>{
   stopView?.();unsub?.();clearTimeout(expiry);W.YouziShippingInvoice?.destroy();delete W.YouziShippingInvoice;
   if(!user)return;
   let mode='checking',wasLive=false,generation=0;
   const fn=name=>fb.app().functions('asia-east1').httpsCallable(name,{timeout:20000});
   async function api(action,body){
     check(mode==='live','開票主機未連線，請先核對原單。');
     const requestId=crypto.randomUUID(),call=fn('shippingInvoiceDesk');
     const deadline=Date.now()+110000;
     const authenticated=()=>fb.auth().currentUser===user&&desk===W.YouziShippingInvoice;
     const uncertain=message=>Object.assign(Error(message||'主機尚未確認結果，請重新查詢原發票及待印工作，勿重複送出。'),{uncertain:true});
     // The initial call may have reached the host even if the response was lost.
     // Only query the same request ID thereafter. Never enqueue the action again.
     for(let i=0;i<125&&Date.now()<deadline;i++){
       if(!authenticated())throw uncertain('請重新登入，核對原發票與待印工作。');
       let p,timer;
       try{
         const limit=Math.min(20000,deadline-Date.now());
         const expiry=new Promise((_,reject)=>{timer=setTimeout(()=>reject(uncertain()),limit)});
         const response=await Promise.race([call(i?{action:'result',requestId}:{action,requestId,body}),expiry]);
         p=response?.data;
       }catch(e){
         if(/(permission-denied|unauthenticated|invalid-argument|already-exists)$/.test(e.code||'')){
           if(i)throw uncertain();
           throw e;
         }
         if(i>=3&&/not-found$/.test(e.code||''))throw uncertain();
       }finally{clearTimeout(timer)}
       if(!authenticated()||Date.now()>=deadline)throw uncertain();
       if(p?.status==='done')return p.result;
       if(p?.status==='error')throw uncertain(p.error);
       await sleep(Math.min(900,deadline-Date.now()));
     }
     throw uncertain();
   }
   const desk=install(api,async ban=>(await fn('invoiceBusinessName')({ban})).data,()=>mode,watch,overview);
   W.YouziShippingInvoice=desk;
   function update(next){
     if(fb.auth().currentUser!==user||desk!==W.YouziShippingInvoice||mode===next)return;
     mode=next;desk.invalidate();
     if(!overview&&typeof render==='function'&&document.getElementById('packingApp')?.hidden===false)render();
   }
   function watch(){
    if(fb.auth().currentUser!==user||desk!==W.YouziShippingInvoice)return;
    const own=++generation;
    unsub?.();clearTimeout(expiry);update('checking');
    unsub=fb.firestore().collection('opsSettings').doc('posInvoiceTransport').onSnapshot({includeMetadataChanges:true},snap=>{
     if(own!==generation||fb.auth().currentUser!==user||desk!==W.YouziShippingInvoice)return;
     const p=snap.data(),ms=p?.shippingDeskAvailableUntil-Date.now();
     if(snap.metadata?.fromCache||snap.metadata?.hasPendingWrites){
       update(wasLive?'offline':'unknown');return;
     }
     clearTimeout(expiry);
     if(p?.shippingDeskEnabled===true&&Number.isSafeInteger(p.shippingDeskAvailableUntil)&&ms>0){
       wasLive=true;update('live');expiry=setTimeout(()=>update('offline'),Math.min(125000,ms));
     }else if(wasLive||p?.shippingDeskEnabled===true||p?.shippingDeskAvailableUntil!=null)update('offline');
     else update(p?.shippingDeskEnabled===undefined||p?.shippingDeskEnabled===false?'waiting':'unknown');
    },()=>{if(own===generation)update(wasLive?'offline':'unknown')});
   }
   if(overview){
     const route=()=>{
       if(location.hash.slice(1).split('?')[0]==='sync')watch();
       else{
         generation++;unsub?.();unsub=null;clearTimeout(expiry);
         mode='waiting';desk.invalidate();
       }
     };
     W.addEventListener('hashchange',route);
     stopView=()=>W.removeEventListener('hashchange',route);
     route();
   }else watch();
 });
}
// The manager portal initializes Firebase only after its login and access checks.
const packing=W.parent===W&&W.ShippingTransport?.packingInvoices;
if(packing){
  const recheck=async()=>{
    try{await W.ShippingTransport.api('/api/orders')}catch{}
    if(W.ShippingTransport.loggedIn()&&typeof render==='function')render();
  };
  W.YouziShippingInvoice=install(packing.call,(ban,order)=>packing.call('lookup',{ban,order}),
    ()=>packing.ready()?'live':'offline',recheck,false,true);
}else if(W.parent===W&&document.currentScript?.hasAttribute('data-order-invoices')){
 let started=false;
 W.YouziStartOrderInvoices=()=>{
   if(started)return;
   start(true);
   started=true;
 };
}else start();
})(window);
