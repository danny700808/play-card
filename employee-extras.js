(async function(){
 'use strict';
 const el=id=>document.getElementById(id),form=el('add'),month=el('month'),person=el('person');
 const user=requireLogin();
 if(!user)return;
 const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Taipei'});
 el('date').value=today;month.value=today.slice(0,7);
 const money=n=>n.toLocaleString('zh-TW')+' 元';
 const api=(action,data)=>YZProtectedData.call('personalWorkspace',{action,expectedEmployeeId:user.id,...data});
 let people=[],pending=null,busy=false,selectedRecord=null;
 const lineLabels={sent:'LINE 已送出',unsent:'LINE 尚未傳送',pending:'LINE 待傳送',sending:'LINE 傳送中，請稍後更新紀錄',
  failed:'LINE 未送出，請確認發送設定',unbound:'未送出，請確認本人已綁定並啟用 LINE 通知',
  conflict:'未送出，請確認員工身分及 LINE 綁定是否一致',uncertain:'LINE 發送結果待確認，請先更新紀錄',
  review:'LINE 發送結果待確認，請與本人核對，避免重複傳送'};
 const lineLabel=status=>lineLabels[status]||'請更新紀錄確認 LINE 狀態';
 const dialog=el('lineDialog');
 function delivery(r){
  const box=document.createElement('div'),label=document.createElement('span');
  box.className='delivery';label.className=r.lineStatus==='sent'?'accepted':'warning';
  label.textContent=lineLabel(r.lineStatus);box.append(label);
  if(r.linePreview&&r.requestId&&!['sent','sending','review'].includes(r.lineStatus)){
   const send=document.createElement('button');send.type='button';send.textContent='傳送 LINE';
   send.onclick=()=>{
    if(busy)return;
    selectedRecord=r;el('lineTitle').textContent='傳送 LINE 給'+r.name;
    el('linePreview').textContent=r.linePreview;
    dialog.showModal();
   };
   box.append(send);
  }
  return box;
 }
 el('lineCancel').onclick=()=>dialog.close();
 dialog.onclose=()=>{selectedRecord=null;el('linePreview').textContent='';};
 el('lineSend').onclick=async()=>{
  const r=selectedRecord;
  if(!r||busy)return;
  selectedRecord=null;dialog.close();lock(true);message('正在傳送 LINE 給'+r.name+'…');
  try{
   await ensureHrSession(user);
   const {requestId,employeeDocId,name,date,note,type,amount}=r;
   const result=await api('extras-notify',{requestId,employeeDocId,name,date,note,type,amount});
   const status=name+'　'+lineLabel(result.lineStatus);
   message(status,result.lineStatus!=='sent');
   try{await load();}catch{message(status+'。請按更新紀錄核對。',true);}
  }catch(e){message('請先更新紀錄確認 LINE 狀態。'+e.message,true);}finally{lock(false);}
 };
 function message(text,error=false){el('message').textContent=text;el('message').classList.toggle('error',error);}
 function lock(value){
  busy=value;
  for(const node of [...form.elements,month,el('refresh'),...document.querySelectorAll('.delivery button')])node.disabled=value;
  el('save').disabled=value||!people.length;
 }
 function showRows(rows){
  const total=type=>rows.filter(r=>r.type===type).reduce((n,r)=>n+r.amount,0);
  el('totals').textContent='獎金 '+money(total('reward'))+'　額外扣款 '+money(total('deduction'))+'　共 '+rows.length+' 筆';
  const list=el('records');
  list.replaceChildren();
  for(const r of rows){
   const item=document.createElement('div'),reward=r.type==='reward';
   item.className='entry';
   for(const value of [r.date,r.name+'（'+(r.identityType==='staff'?'專職':'工讀生')+'）',(reward?'獎金':'額外扣款')+' · '+r.note]){
    const cell=document.createElement('span');cell.textContent=value;item.append(cell);
   }
   const amount=document.createElement('strong');amount.className=reward?'plus':'minus';
   amount.textContent=(reward?'＋':'−')+money(r.amount);item.append(amount);if(r.lineStatus)item.append(delivery(r));list.append(item);
  }
  if(!rows.length)list.textContent='本月尚無紀錄。';
 }
 async function load(){
  if(!month.value)month.value=today.slice(0,7);
  el('records').replaceChildren();el('totals').textContent='讀取中…';
  try{
   await ensureHrSession(user);
   const result=await api('extras-admin',{month:month.value});
   const selected=person.value;people=result.people;
   person.replaceChildren(new Option('請選擇專職人員或工讀生',''));
   for(const p of people)person.add(new Option(p.name+'（'+p.identityLabel+'）',p.id));
   person.value=people.some(p=>p.id===selected)?selected:'';
   showRows(result.rows);
  }catch(error){el('totals').textContent='紀錄讀取失敗，請按更新紀錄。';throw error;}
 }
 async function refresh(){
  if(busy)return;
  lock(true);
  try{await load();message(people.length?'':'目前沒有啟用的專職人員或工讀生。');}
  catch(e){message(e.message,true);}finally{lock(false);}
 }
 function mode(){
  const fee=form.elements.type.value==='deduction';
  el('save').textContent=fee?'確認額外扣款':'確認獎金';
  el('save').classList.toggle('fee',fee);
  el('reason').placeholder=fee?'例如，代購課本費':'例如，課本銷售獎金';
 }
 form.addEventListener('change',mode);
 month.onchange=el('refresh').onclick=refresh;
 form.onsubmit=async event=>{
  event.preventDefault();if(busy||!form.reportValidity())return;
  const p=people.find(p=>p.id===person.value);if(!p)return;
  const type=form.elements.type.value,note=el('reason').value.trim(),date=el('date').value,amount=el('amount').valueAsNumber;
  if(!note){message('請填寫事由。',true);return;}
  const kind=type==='reward'?'獎金 ＋':'額外扣款 −';
  if(!confirm([p.name+'（'+p.identityLabel+'）',date+'　'+kind+money(amount),note,'確認登記後，會透過 LINE 將本筆日期、事由和金額傳給'+p.name+'本人。',p.identityType==='parttime'?'確認後會顯示在本人的「薪資 → 額外項目」，不會更動薪資結算。':'確認後會顯示在本人的「增減」，不會更動薪資。'].join('\n')))return;
  const entry={employeeDocId:p.id,employeeId:p.employeeId,date,type,amount,note},key=JSON.stringify(entry);
  if(pending?.key!==key)pending={key,requestId:crypto.randomUUID()};
  lock(true);message('正在登記並通知本人…');
  try{
   await ensureHrSession(user);
   const saved=await api('extras-add',{...entry,requestId:pending.requestId});
   pending=null;
   form.reset();el('date').value=today;month.value=date.slice(0,7);mode();
   const result='已登記 '+p.name+' 的'+kind+money(amount)+'。'+lineLabel(saved.lineStatus)+'。';
   message(result,saved.lineStatus!=='sent');
   if(type==='reward'&&window.BroadcastChannel){
    const channel=new BroadcastChannel('youzi-store-rewards');channel.postMessage('updated');channel.close();
   }
   try{await load();}catch(e){message(result+'請按更新紀錄核對，無須重送。',true);}
  }catch(e){message(e.message+' 請先更新紀錄核對。',true);}finally{lock(false);}
 };
 await refresh();
})();
