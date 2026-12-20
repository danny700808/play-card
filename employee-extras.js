(async function(){
 'use strict';
 const el=id=>document.getElementById(id),form=el('add'),month=el('month'),person=el('person');
 const user=requireLogin();
 if(!user)return;
 const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Taipei'});
 el('date').value=today;month.value=today.slice(0,7);
 const money=n=>n.toLocaleString('zh-TW')+' 元';
 const api=(action,data)=>YZProtectedData.call('personalWorkspace',{action,expectedEmployeeId:user.id,...data});
 let people=[],pending=null,busy=false;
 function message(text,error=false){el('message').textContent=text;el('message').classList.toggle('error',error);}
 function lock(value){
  busy=value;
  for(const node of [...form.elements,month,el('refresh')])node.disabled=value;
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
   amount.textContent=(reward?'＋':'−')+money(r.amount);item.append(amount);list.append(item);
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
  if(!confirm([p.name+'（'+p.identityLabel+'）',date+'　'+kind+money(amount),note,p.identityType==='parttime'?'確認後會顯示在本人的「薪資 → 額外項目」，不會更動薪資結算。':'確認後會顯示在本人的「增減」，不會更動薪資。'].join('\n')))return;
  const entry={employeeDocId:p.id,employeeId:p.employeeId,date,type,amount,note},key=JSON.stringify(entry);
  if(pending?.key!==key)pending={key,requestId:crypto.randomUUID()};
  lock(true);message('正在儲存…');
  try{
   await ensureHrSession(user);
   await api('extras-add',{...entry,requestId:pending.requestId});
   pending=null;
   form.reset();el('date').value=today;month.value=date.slice(0,7);mode();
   message('已登記 '+p.name+' 的'+kind+money(amount)+'。');
   if(type==='reward'&&window.BroadcastChannel){
    const channel=new BroadcastChannel('youzi-store-rewards');channel.postMessage('updated');channel.close();
   }
   try{await load();}catch(e){message('已儲存，請按更新紀錄核對，無須重送。',true);}
  }catch(e){message(e.message+' 請先更新紀錄核對。',true);}finally{lock(false);}
 };
 await refresh();
})();
