'use strict';
const $ = id => document.getElementById(id);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stageNames = {pending:'待出貨',partial:'部分待出貨',label:'可印貨運單',shipped:'已出貨',cancelled:'已取消',review:'需核對'};
let data = {orders:[],errors:{},connectors:[]}, selected = '', activeChannel = '全部', activeWork = 'pending', activeLogistics = 'all', busy = false;
let documentGeneration=0,externalDocumentUrls=[];
let localMetadataBusy=false,localMetadataTask=null,refreshingOrders=false;
let metadataEpoch=0,snapshotEpoch=0,metadataBindings=null;
function currentHostLogistics(row){
  const age=Date.now()-Date.parse(row.shippingDeadlineVerifiedAt);
  if(row.shippingDeadlineSource!=='EasyStore 蝦皮通路後台'||!(age>=0&&age<300000)||
     !row.deliveryMethod||row.deliveryMethodNote||row.shippingDeadlineNote||!row.shippingDeadlineText)return false;
  // Older hosts retained the original day-first text but no parsed timestamp.
  const parsed=ShippingModel.parseShippingDeadline(row.shippingDeadlineText,row.shippingDeadlineVerifiedAt,true);
  if(!row.shippingDeadlineAt&&!row.shippingDeadlinePrecision)return !!parsed;
  return ['minute','date'].includes(row.shippingDeadlinePrecision)&&Number.isFinite(Date.parse(row.shippingDeadlineAt))&&
    (!parsed||(Date.parse(parsed.at)===Date.parse(row.shippingDeadlineAt)&&parsed.precision===row.shippingDeadlinePrecision));
}
let directPrintKey='',directPrintStatus='';
let printProgress=null;
const printSteps=['核對訂單中…','取得貨運單中…','讀取貨運單中…','準備列印中…','送交印表機中…','更新處理狀態中…'];
function printButtonContent(p){
  const label=p.state==='running'?(/等待你/.test(p.message)?'請確認下方出貨資料':printSteps[p.step-1]):p.state==='done'?'已送交印表機':p.submitted?'已送印，狀態更新未完成':'列印暫停，請查看提示';
  const width=p.state==='done'?100:Math.round(p.step/6*100);
  return `<span class="print-button-fill" aria-hidden="true" style="width:${width}%"></span><span class="print-button-label" role="status" aria-live="polite">${escapeHtml(p.batch?p.batch+' · ':'')}${escapeHtml(label)}</span>`;
}
function renderPrintProgress(){
  // Also hide the old panel when a cached HTML shell loads the newer script.
  const oldPanel=$('printProgress');if(oldPanel)oldPanel.hidden=true;
  const p=printProgress;if(!p||selected!==p.key)return;
  // Leave the original-only action visible once a website label has been submitted.
  const keepOriginalAction=p.submitted&&data.orders.some(r=>r.key===p.key&&(webShipment(r)||sellerHome(r))&&ShippingModel.wasPrinted(r));
  for(const id of keepOriginalAction?[]:['prepare','shopeeDirectPrint','showProvidedDocument']){
    const button=$(id);if(!button)continue;
    button.className=`primary print-button-progress ${p.state}`;
    button.innerHTML=printButtonContent(p);
    if(p.state==='running')button.disabled=true;
  }
  const hint=$('printActionHint');
  if(hint){
    const show=p.state==='error'||(p.state==='running'&&(p.reprint||p.shopee)&&!!p.message);
    hint.hidden=!show;hint.textContent=show?p.message:'';
  }
}
function startPrintProgress(row){
  printProgress={key:row.key,step:1,state:'running',message:'',shopee:row.channel==='蝦皮',reprint:row.channel==='蝦皮'&&row.handled,batch:batchRun?`第 ${batchRun.index}／${batchRun.total} 筆`:''};
  renderPrintProgress();
}
function finishPrintProgress(outcome){
  if(!printProgress)return;
  printProgress.submitted=!!outcome.submitted;printProgress.state=outcome.submitted&&outcome.recorded?'done':'error';
  printProgress.message=outcome.error||(outcome.submitted?'貨運單已送出，處理紀錄已保存。':'流程已停止，送印結果尚未確認，請先核對後再操作。');
  renderPrintProgress();
}
const checkedOrders=new Set();
const momoSelections=new Map();
function selectedMomoItems(row){
  const saved=momoSelections.get(row.key);
  return row.items.filter(i=>!saved || saved.has(i.id)).map(i=>i.id);
}
function canPickMomo(row){
  return row.canSelectMomoItems || (row.platform==='MOMO' && row.stage==='pending' && row.canCreate && !row.stale && !row.handled && !row.tracking && !row.momoTwoBoxes && row.items.length===1);
}
function momoItemControls(row){
  const checked=new Set(selectedMomoItems(row));
  return '<fieldset><legend>本次寄送商品（已選 '+checked.size+'／'+row.items.length+' 項）</legend>'+row.items.map(i=>
    `<label class="momo-parcel-item"><input type="checkbox" aria-label="本次寄送 ${escapeHtml(i.name)}，明細 ${escapeHtml(i.id)}" data-momo-seq="${escapeHtml(i.id)}" ${checked.has(i.id)?'checked':''} ${busy||batchRun?'disabled':''}>${itemHtml(i)}</label>`
  ).join('')+'</fieldset>';
}
let batchRun=null,batchSummary='';
const invoicePrintHint='發票核對開立後會立即送印，平台回執在背景處理。可到「已處理」查看進度。';
const localMetadataCache=new Map();
const sessionToken=document.querySelector('meta[name="youzi-session"]')?.content||'';
const remote=!!window.ShippingTransport;
const embedded=window.self!==window.top;
document.documentElement.classList.toggle('embedded',embedded);
if(embedded)window.parent.postMessage({type:'youzi-shipping-ready'},'https://danny700808.github.io');
const channels = ['全部','蝦皮','酷澎','MOMO','官網','LINE','來源待確認'];
const deskChannels = ['全部','蝦皮','酷澎','MOMO','官網','其他'];
const compactDesk = () => !!window.YouziDeskLayout?.compact();
function matchesChannel(row) {
  if (activeChannel==='其他') return row.channel==='LINE'||row.channel==='來源待確認';
  return activeChannel==='全部'||row.channel===activeChannel;
}
const carriers = {TWL_HCT:'新竹物流',TWL_KERRY:'嘉里大榮',TWL_FM:'全家',TWL_711:'7-11'};
function localDay(value) {
  if(!value)return '';
  const date=new Date(value);
  return Number.isNaN(date.getTime())?'':date.toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
}
async function api(path, body) {
  if(path!=='/api/orders')snapshotEpoch++;
  const snapshot=path==='/api/orders'||path==='/api/refresh';
  const result=remote?await window.ShippingTransport.api(path,body):await localApi(path,body,snapshot);
  if(!snapshot)return result;
  // Never clear the working list on a truncated response or a delayed older snapshot.
  if(!Array.isArray(result?.orders)||result.orders.some(r=>!r?.key||!Array.isArray(r.items)||r.items.some(i=>!i||typeof i!=='object')))
    throw Error('主機傳回的訂單資料不完整，請重新讀取。');
  if(result.updated&&!Number.isFinite(Date.parse(result.updated)))
    throw Error('主機傳回的更新時間不完整，請重新讀取。');
  if(data.updated&&(!result.updated||Date.parse(result.updated)<Date.parse(data.updated)))
    throw Error('主機傳回較舊的訂單，請稍後重新讀取。');
  return {...result,errors:result.errors||{}};
}
async function localApi(path,body,snapshot){
  const response = await fetch(path, {headers:{'X-Youzi-Session':sessionToken,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(snapshot?{cache:'no-store',signal:AbortSignal.timeout(body===undefined?30000:180000)}:{}),
    ...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || '連線失敗');
  return payload;
}
function notice(message, error=false) { $('notice').textContent=message;$('notice').hidden=!message;$('notice').classList.toggle('error',error); }
function badge(row) { return `<span class="badge ${row.channel==='MOMO'?'momo':row.channel==='蝦皮'?'shopee':row.channel==='酷澎'?'coupang':''}">${escapeHtml(row.channel)}</span>`; }
function amountHtml(row) {
  const paid=ShippingModel.paidAmount(row);
  return `<span class="paid-amount ${paid.confirmed?'confirmed':'unconfirmed'}" title="${escapeHtml(paid.note)}">${escapeHtml(paid.text)}</span>`;
}
function deliveryHtml(row) {
  const deliverySource=(row.deliveryMethodSource?`${row.deliveryMethodSource} · 核對 ${row.deliveryMethodVerifiedAt}`:'平台物流資料')+(row.deliveryMethodNote?` · ${row.deliveryMethodNote}`:'');
  return `<span class="delivery-method" title="${escapeHtml(deliverySource)}">${escapeHtml(ShippingModel.deliveryMethod(row))}</span>`;
}
function paidAmountHtml(row) { return amountHtml(row)+deliveryHtml(row); }
function deadlineHtml(row){
  const deadline=ShippingModel.shippingDeadline(row);
  const reason=deadline.tone==='unknown'&&row.shippingDeadlineNote
    ? `<span class="shipping-deadline-reason">${escapeHtml(row.shippingDeadlineNote)}</span>`:'';
  return `<span class="shipping-deadline ${deadline.tone}" title="${escapeHtml(deadline.note)}">${escapeHtml(deadline.text)}</span>${reason}`;
}
function applyLocalMetadata(){
  for(const row of data.orders){const saved=localMetadataCache.get(row.key);
    if(saved&&currentHostLogistics(row)&&Date.parse(row.shippingDeadlineVerifiedAt)>=Date.parse(saved.verifiedAt)){
      localMetadataCache.delete(row.key);continue;
    }
    if(saved&&saved.binding===ShippingModel.metadataBinding(row)&&Date.now()-Date.parse(saved.verifiedAt)<300000&&!row.stale){
      const patch={...saved.patch};
      if(row.deliveryMethod&&!row.deliveryMethodSource)for(const key of ['deliveryMethod','deliveryMethodSource','deliveryMethodVerifiedAt','deliveryMethodNote'])delete patch[key];
      Object.assign(row,patch);
    }
  }
}
function refreshLocalMetadata(covered){
  if(localMetadataTask)return localMetadataTask;
  localMetadataTask=readLocalMetadata(covered).finally(()=>{localMetadataTask=null;metadataBindings=null;});
  return localMetadataTask;
}
async function readLocalMetadata(covered){
  if(window.YouziMobilePicking?.active())return;
  if(localMetadataBusy||!window.YouziLocalMetadata)return;
  const epoch=metadataEpoch;
  const rows=data.orders.filter(r=>r.platform==='EasyStore'&&r.channel==='蝦皮'&&!currentHostLogistics(r)&&!ShippingModel.isHandled(r)&&!ShippingModel.deadlineExpired(r)&&!r.stale&&!['shipped','cancelled'].includes(r.stage)&&/^\d{1,20}$/.test(String(r.externalId))&&/^[A-Z0-9]{12,24}$/.test(r.orderNo)&&(!covered||covered.get(r.key)!==ShippingModel.metadataBinding(r))).slice(0,200);
  if(!rows.length)return;
  const bindings=new Map(rows.map(r=>[r.key,ShippingModel.metadataBinding(r)]));
  metadataBindings=bindings;
  const unconfirmed=(seen=new Set())=>{for(const row of data.orders){
    if(seen.has(row.key)||bindings.get(row.key)!==ShippingModel.metadataBinding(row)||row.shippingDeadlineSource!=='本機 EasyStore 蝦皮通路後台')continue;
    localMetadataCache.delete(row.key);row.shippingDeadlineNote='本次未能重新核對，請再次讀取本機 EasyStore。';
  }};
  localMetadataBusy=true;
  try{
    const response=await window.YouziLocalMetadata.read(rows.map(r=>({key:r.key,externalId:String(r.externalId),orderNo:r.orderNo})));
    if(epoch!==metadataEpoch)return;
    const seen=new Set();
    for(const observation of response.results){
      const row=data.orders.find(r=>r.key===observation.key);
      if(!row||row.stale||currentHostLogistics(row)||ShippingModel.isHandled(row)||!bindings.has(row.key)||bindings.get(row.key)!==ShippingModel.metadataBinding(row))continue;
      const patch=ShippingModel.localLogistics(row,observation,response.verifiedAt);if(!patch)continue;
      localMetadataCache.set(row.key,{binding:bindings.get(row.key),patch,verifiedAt:response.verifiedAt});Object.assign(row,patch);
      seen.add(row.key);
    }
    unconfirmed(seen);
  }catch(error){if(epoch===metadataEpoch)unconfirmed();}
  finally{
    localMetadataBusy=false;
    if(epoch===metadataEpoch&&!refreshingOrders&&canPaintSnapshot())render();
  }
}
function packingItems(row) {
  const grouped=new Map();
  for(const original of row.items) {
    const item={...original};
    if(row.stage==='partial') {
      item.quantity=item.remaining;
      if(item.quantity==null) continue;
    }
    if(item.quantity<=0) continue;
    const key=item.sku?JSON.stringify([item.sku,item.name,item.variant,item.properties||[]]):item.id;
    if(grouped.has(key))grouped.get(key).quantity+=item.quantity;
    else grouped.set(key,item);
  }
  return [...grouped.values()];
}
function itemHtml(item) {
  const isReference = item.imageSource === '參考圖';
  const label = isReference || item.imageSource === '商品主圖' ? item.imageSource : '';
  const photoTitle = escapeHtml(isReference ? [item.name, item.variant || item.imageVariant, label].filter(Boolean).join(' · ') : item.variant || item.name);
  const image = item.image && item.image.startsWith('https:')
    ? `<div class="photo-wrap"><button class="item-photo" type="button" data-image="${escapeHtml(item.image)}" data-title="${photoTitle}" aria-label="放大圖片：${photoTitle}"><img src="${escapeHtml(item.image)}" alt="${photoTitle}" referrerpolicy="no-referrer"></button>${label ? '<span class="image-kind">'+label+'</span>' : ''}</div>`
    : '<div class="image-placeholder">尚無圖片</div>';
  return `<div class="item">${image}<div class="item-info" data-line-id="${escapeHtml(item.id)}"><div class="sku"><span>SKU</span> ${escapeHtml(ShippingModel.formatSku(item.sku)||'未提供')}</div><div class="item-name">${escapeHtml(item.name)}</div><div class="item-variant">${escapeHtml(item.variant || (isReference && item.imageVariant) || '未提供規格')}</div>${item.heldQuantity ? '<div class="item-variant">有取消申請，請先核對</div>':''}</div><div class="qty">${Number(item.quantity)}<small>件</small></div></div>`;
}
function webShipment(row){return row.platform==='EasyStore'&&row.channel==='官網';}
const syncStorage='youzi-es-submitted-v1';
const shipmentSelections=new Map(), parcelTracking=new Map();
const sessionReceipts={};
function localReceipts(){try{return {...JSON.parse(globalThis.localStorage?.getItem(syncStorage)||'{}'),...sessionReceipts};}catch{return {...sessionReceipts};}}
function receipts(){
  // A browser may still have a local copy of a receipt dismissed on another PC.
  // Missing from pendingReceipts alone is NOT proof that the host ever received it.
  const pending={...localReceipts(),...Object.fromEntries((data.pendingReceipts||[]).map(r=>[r.receipt,r]))};
  for(const id of data.dismissedReceipts||[])delete pending[id];
  return pending;
}
function clearDismissedReceipts(){
  const ids=data.dismissedReceipts;
  if(!ids?.length)return;
  const local=localReceipts();
  let changed=false;
  for(const id of ids)if(Object.hasOwn(local,id)){
    delete sessionReceipts[id];delete local[id];changed=true;
  }
  if(changed)try{localStorage.setItem(syncStorage,JSON.stringify(local));}catch{}
}
function websiteStatusHtml(row){
  if(!webShipment(row))return '';
  const archived=row.websiteReprintReceipt&&data.dismissedReceipts?.includes(row.websiteReprintReceipt);
  const tone=archived?'archived':row.stage==='shipped'&&!row.stale?'done':'pending';
  return `<span class="status ${tone}">${escapeHtml(ShippingModel.websiteStatus(row))}${archived?' · 已封存':''}</span>`;
}
function saveReceipt(body){sessionReceipts[body.receipt]=body;try{localStorage.setItem(syncStorage,JSON.stringify(localReceipts()));}catch{}}
function clearReceipt(id){delete sessionReceipts[id];const all=localReceipts();delete all[id];try{localStorage.setItem(syncStorage,JSON.stringify(all));}catch{}}
function makeManifest(row){
  const lines=shipmentLines(row);
  if(!lines.some(l=>l.quantity>0))throw Error('請選擇本次出貨商品。');
  return {key:row.key,orderNo:row.orderNo,tracking:parcelTracking.get(row.key)??(row.stage==='partial'?'':row.tracking||''),receipt:crypto.randomUUID(),lines};
}
function validateInvoiceParcel(row,manifest){
  if(!webShipment(row)||!manifest)return;
  if(row.stage==='partial'||manifest.lines.some(l=>l.quantity!==l.total||l.before!==l.total))
    throw Error('官網分批出貨須另行核對發票，尚未取單或開票。請先核對整筆訂單及已出貨數量。');
}
function shipmentLines(row){
  const selected=shipmentSelections.get(row.key)||{};
  return row.items.map(i=>{
    const before=i.remaining??(row.stage==='pending'?i.quantity:row.stage==='shipped'?0:null);
    const quantity=selected[i.id]??before;
    if(!Number.isInteger(before)||!Number.isInteger(quantity)||quantity<0||quantity>before)throw Error('請重新核對本次包裹數量。');
    return {id:String(i.id),sku:String(i.sku||''),total:i.quantity,before,quantity};
  });
}
function renderShipmentOptions(row){
  if(!webShipment(row)||ShippingModel.wasPrinted(row))return '';
  return '<details><summary>本次出貨商品與數量</summary>'+row.items.map(i=>{
    const max=i.remaining??i.quantity;
    return '<label>'+escapeHtml(i.name)+' '+escapeHtml(i.sku)+' <input type="number" min="0" max="'+max+'" value="'+(shipmentSelections.get(row.key)?.[i.id]??max)+'" data-shipment-line="'+escapeHtml(i.id)+'" '+(busy?'disabled':'')+'></label>';
  }).join('')+'<label>本包裹物流單號（如有）<input id="parcelTracking" maxlength="150" value="'+escapeHtml(parcelTracking.get(row.key)??(row.stage==='partial'?'':row.tracking||''))+'"></label></details>';
}
function renderSyncRetries(){
  clearDismissedReceipts();
  let box=$('esSyncRetries');
  if(!box)return;
  box.textContent='';
  for(const body of Object.values(receipts())){
    const button=document.createElement('button');button.textContent=body.orderNo+' · 重試更新出貨狀態';button.disabled=busy||!!batchRun;
    button.onclick=async()=>{
      if(busy||batchRun||!receipts()[body.receipt])return;
      if(!window.confirm(`訂單 ${body.orderNo} 已送印。確定要在 EasyStore 登記這個包裹出貨嗎？\n若要補印，請取消並到「已處理」選擇「補印原貨運單」。`))return;
      busy=true;button.disabled=true;notice('正在重新核對官網出貨狀態…');
      try{await reconcileShipment(body);}catch(e){notice('已送印，官網出貨狀態更新失敗：'+e.message,true);}
      finally{busy=false;render();}};
    box.append(button);
  }
}
async function reconcileShipment(body){
  if(data.dismissedReceipts?.includes(body.receipt))throw Error('這筆送印紀錄已封存，未送出出貨資料。');
  let result;
  try{result=await api('/api/es-print-sync',body);}
  catch(error){
    // Packing progress is durable even when the platform update fails.
    try{data=await api('/api/orders');render();}catch{}
    throw error;
  }
  if(!result.ok||!['partial','shipped'].includes(result.stage))throw Error('官網尚未確認出貨。');
  data=await api('/api/orders');
  clearReceipt(body.receipt);data.pendingReceipts=(data.pendingReceipts||[]).filter(r=>r.receipt!==body.receipt);shipmentSelections.delete(body.key);parcelTracking.delete(body.key);
  if(result.stage==='shipped')data.orders=data.orders.filter(r=>r.key!==body.key || r.recentWebsitePrint);
  notice(result.stage==='shipped'?'已送印，官網已確認整筆出貨。':'已送印，官網已確認本次商品出貨，剩餘商品仍待出貨。');
}
function queueRows(){return data.orders.filter(r=>ShippingModel.visibleInQueue(r));}
function batchEligible(row){return !row.momoTwoBoxes&&!ShippingModel.isHandled(row)&&!row.stale&&!row.handlingChanged&&!['shipped','cancelled','review'].includes(row.stage);}
function batchMode(){
  return document.querySelector('input[name="batchMode"]:checked')?.value||$('batchMode')?.value||'label';
}
function updateOrderMarkup(markup){
  const list=$('orders');
  if(list.innerHTML===markup)return;
  const top=list.scrollTop;
  const focused=document.activeElement;
  const identity=list.contains?.(focused)?focused?.dataset:null;
  const check=identity?.check,key=identity?.key;
  list.innerHTML=markup;
  list.scrollTop=top;
  if(check||key){
    const replacement=[...list.querySelectorAll('[data-check],[data-key]')].find(el=>check?el.dataset.check===check:el.dataset.key===key);
    replacement?.focus({preventScroll:true});
  }
}
function renderBatch(){
  if(!batchRun){const available=new Set(queueRows().filter(batchEligible).map(r=>r.key));for(const key of checkedOrders)if(!available.has(key))checkedOrders.delete(key);}
  const rows=filtered().filter(batchEligible);
  $('selectVisible').checked=rows.length>0&&rows.every(r=>checkedOrders.has(r.key));
  $('selectVisible').indeterminate=rows.some(r=>checkedOrders.has(r.key))&&!$('selectVisible').checked;
  $('selectVisible').disabled=busy||!!batchRun||!rows.length;
  if($('batchMode'))$('batchMode').disabled=busy||!!batchRun;
  for(const input of $('batchModes')?.querySelectorAll?.('input')||[])input.disabled=busy||!!batchRun;
  for(const input of $('orders').querySelectorAll?.('[data-check]')||[])input.checked=checkedOrders.has(input.dataset.check);
  $('batchPrint').disabled=busy||!!batchRun||!checkedOrders.size;
  $('clearSelection').disabled=busy||!!batchRun||!checkedOrders.size;
  const hasInvoice=window.YouziShippingInvoice?.available?.()&&data.orders.some(r=>checkedOrders.has(r.key)&&window.YouziShippingInvoice.eligible(r)&&batchEligible(r));
  $('batchPrint').textContent=`批次列印（${checkedOrders.size} 筆）`+(hasInvoice?'含隨單發票':'');
  const labelMode=$('batchModes')?.querySelector?.('input[value="label"]')?.parentElement;
  if(labelMode?.lastChild?.nodeType===3)labelMode.lastChild.textContent=hasInvoice?'貨運單':'只印貨運單';
  $('batchStop').hidden=!batchRun;
  $('batchStop').disabled=!!batchRun?.stop;
  $('batchStatus').textContent=batchRun?`正在處理第 ${batchRun.index}／${batchRun.total} 筆 · ${batchRun.orderNo}${batchRun.stop?' · 本筆完成後停止':''}`:batchSummary;
}
async function printBatch(){
  if(compactDesk()||busy||batchRun||!checkedOrders.size)return;
  const keys=queueRows().filter(r=>checkedOrders.has(r.key)&&batchEligible(r)).sort(ShippingModel.compareShippingPriority).map(r=>r.key);
  if(!keys.length)return;
  const view={selected,activeChannel,activeWork,activeLogistics,search:$('search').value};
  const run={total:keys.length,index:0,orderNo:'',currentKey:'',stop:false,submitted:0,invoices:0};batchRun=run;batchSummary='';
  const packingSheet=batchMode()==='packing';
  let issue='';
  try{
    for(const key of keys){
      if(run.stop)break;
      if(remote&&!window.ShippingTransport.loggedIn())throw Error('已登出，批次列印已停止。');
      run.index++;run.currentKey=key;run.orderNo=data.orders.find(r=>r.key===key)?.orderNo||key;renderBatch();
      selected=key;render();
      startPrintProgress(data.orders.find(r=>r.key===key)||{key,orderNo:run.orderNo,channel:''});
      directProgress('正在讀取主機最新訂單，確認這一筆仍可列印…',1);
      // Refresh the host snapshot for each selected order; acquisition still
      // performs its normal platform validation. Never overlap print jobs.
      data=await api('/api/orders');
      if(run.stop)break;
      const row=data.orders.find(r=>r.key===key);
      if(!row||!batchEligible(row))throw Error(`訂單 ${run.orderNo} 的狀態已變更，請重新核對。`);
      selected=key;render();
      const result=await printOrder(row,{}, {packingSheet},run);
      if(result?.submitted){run.submitted++;checkedOrders.delete(key);}
      if(!result?.submitted||!result.recorded)throw Error(result?.error||`訂單 ${run.orderNo} 尚未確認送印，已停止。`);
      if(result.invoicePrepared&&!result.error)run.invoices++;
    }
  }catch(error){issue=error.message;}
  finally{
    if(printProgress?.state==='running')finishPrintProgress({submitted:false,recorded:false,error:issue||(run.stop?'本筆尚未送印，批次已停止。':'本筆尚未送印。')});
    batchRun=null;$('refresh').disabled=busy;batchSummary=`本批已送印 ${run.submitted}／${run.total} 筆。${issue?'已暫停：'+issue:run.stop?'已停止，尚未送印的訂單保留勾選。':'列印工作已依序送出。'}`;
    activeChannel=view.activeChannel;activeWork=view.activeWork;activeLogistics=view.activeLogistics;$('search').value=view.search;
    selected=issue?run.currentKey:view.selected;render();
    notice(batchSummary+(run.invoices?`已送印的貨運單中有 ${run.invoices} 筆需開票。${invoicePrintHint}`:''),!!issue);
  }
}
function compactCard(row,items,quantity) {
  const status=ShippingModel.status(row);
  const name=(items[0]?.name || row.items[0]?.name || '未取得商品明細')+(items.length>1?' 等 '+items.length+' 項':'');
  const state=status==='未處理'?'':`<span class="status ${ShippingModel.isHandled(row)?'done':'pending'}">${escapeHtml(status)}</span>`;
  return `<button type="button" class="order-card desk-card ${row.key===selected?'selected':''}" data-key="${escapeHtml(row.key)}" aria-pressed="${row.key===selected}">
    <span class="desk-id">${badge(row)}<span class="order-no">${escapeHtml(row.orderNo)}</span>${amountHtml(row)}
      <span class="desk-meta"><strong>${quantity} 件</strong><span>${escapeHtml(localDay(row.date))}</span></span></span>
    <span class="desk-delivery">${deliveryHtml(row)}${deadlineHtml(row)}${state}${websiteStatusHtml(row)}</span>
    <span class="order-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
  </button>`;
}
function filtered() {
  const term=$('search').value.toLowerCase().trim(), skuSearch=ShippingModel.searchCode(term);
  const compact=compactDesk();
  return queueRows().filter(r => matchesChannel(r) &&
    (activeWork==='expired'?ShippingModel.deadlineExpired(r)&&!ShippingModel.isHandled(r):
      (compact||!ShippingModel.deadlineExpired(r))&&(activeWork==='all'||(activeWork==='done'?ShippingModel.isHandled(r):!ShippingModel.isHandled(r)))) &&
    (activeWork!=='pending'||activeLogistics==='all'||ShippingModel.logisticsGroup(r)===activeLogistics) &&
    (!term||[r.orderNo,r.recipient,r.tracking,...r.items.map(i=>`${i.name} ${i.sku} ${i.variant}`)].join(' ').toLowerCase().includes(term)||
      (skuSearch&&r.items.some(i=>ShippingModel.searchCode(i.sku).includes(skuSearch)))))
    .sort((a,b)=>activeWork==='pending'?ShippingModel.compareShippingPriority(a,b):channels.indexOf(a.channel)-channels.indexOf(b.channel)||
      b.date.localeCompare(a.date)||b.orderNo.localeCompare(a.orderNo));
}
function render() {
  window.YouziHealth?.update(data);
  const picking=window.YouziMobilePicking?.active();
  if(!picking)renderSyncRetries();
  applyLocalMetadata();
  for(const [key,draft] of sellerPhones){
    const row=data.orders.find(r=>r.key===key);
    if(!sellerHome(row)||draft.binding!==sellerBinding(row))sellerPhones.delete(key);
  }
  const compact=compactDesk(), sources=compact?deskChannels:channels;
  // A change of window size must not leave an invisible filter selected.
  if (compact && (activeWork==='expired'||activeWork==='all')) activeWork='pending';
  if (compact && ['LINE','來源待確認'].includes(activeChannel)) activeChannel='其他';
  if (!compact && activeChannel==='其他') activeChannel='全部';
  $('channels').innerHTML=sources.map(c=>`<button data-channel="${escapeHtml(c)}" aria-pressed="${c===activeChannel}" class="${c===activeChannel?'active':''}">${escapeHtml(c)}</button>`).join('');
  const channelRows=queueRows().filter(matchesChannel);
  // Keep overdue orders accessible with their original warnings on the two-tab desktop.
  const normalRows=compact?channelRows:channelRows.filter(r=>!ShippingModel.deadlineExpired(r));
  const pendingRows=normalRows.filter(r=>!ShippingModel.isHandled(r));
  const tabs=[['pending','未處理',pendingRows.length],['done','已處理',normalRows.length-pendingRows.length]];
  if(!compact)tabs.push(['all','全部',normalRows.length],['expired','時間到未處理',channelRows.filter(r=>ShippingModel.deadlineExpired(r)&&!ShippingModel.isHandled(r)).length]);
  $('workTabs').innerHTML=tabs.map(([key,label,count])=>
    `<button data-work="${key}" class="${activeWork===key?'active':''}" aria-pressed="${activeWork===key}">${label} <strong>${count}</strong></button>`).join('');
  const logistics=[['all','全部物流'],['hct',picking?'新竹物流':'新竹物流／貨運'],['other','其他物流'],['unknown','物流待確認']];
  $('logisticsTabs').hidden=activeWork!=='pending';
  $('logisticsTabs').innerHTML=logistics.map(([key,label])=>`<button data-logistics="${key}" aria-pressed="${activeLogistics===key}" class="${activeLogistics===key?'active':''}">${label} <strong>${pendingRows.filter(r=>key==='all'||ShippingModel.logisticsGroup(r)===key).length}</strong></button>`).join('');
  const rows=filtered();
  const printingKey=directPrintKey||batchRun?.currentKey;
  if(printingKey&&data.orders.some(r=>r.key===printingKey))selected=printingKey;
  else if(!rows.some(r=>r.key===selected))selected=rows[0]?.key||'';
  $('resultCount').textContent=`${rows.length} 筆`;
  $('syncTime').textContent=data.updated?`更新 ${new Date(data.updated).toLocaleTimeString('zh-TW',{hour:'2-digit',minute:'2-digit'})}`:'';
  const groups=compact?[{label:activeWork==='done'?'已處理':'未處理',rows}]:activeWork==='pending'?(activeLogistics==='all'?[{label:'依出貨期限排序',rows}]:logistics.slice(1).map(([key,label])=>({label,rows:rows.filter(r=>ShippingModel.logisticsGroup(r)===key)}))):
    channels.slice(1).map(label=>({label,rows:rows.filter(r=>r.channel===label)}));
  if(picking){
    window.YouziMobilePicking.render(groups,{escapeHtml,packingItems,badge,deadlineHtml,websiteStatusHtml,paidAmountHtml,localDay});
    return;
  }
  updateOrderMarkup(rows.length?groups.map(({label,rows:group})=>{
    if(!group.length)return '';
    return `<section class="platform-group" aria-label="${escapeHtml(label)}訂單"><div class="group-heading"><strong>${escapeHtml(label)}</strong><span>${group.length} 筆</span></div>${group.map(r=>{
      const items=packingItems(r),quantity=items.reduce((n,i)=>n+i.quantity,0);
      if(compact)return compactCard(r,items,quantity);
      return `<div class="order-select-row"><label class="order-check"><input type="checkbox" data-check="${escapeHtml(r.key)}" aria-label="選取訂單 ${escapeHtml(r.orderNo)}" ${checkedOrders.has(r.key)?'checked':''} ${busy||batchRun||!batchEligible(r)?'disabled':''}></label><button class="order-card ${r.key===selected?'selected':''}" data-key="${escapeHtml(r.key)}" aria-pressed="${r.key===selected}"><div class="line"><span class="order-identity">${badge(r)}<span class="order-no">${escapeHtml(r.orderNo)}</span>${paidAmountHtml(r)}</span><span class="order-states"><span class="status ${ShippingModel.isHandled(r)?'done':'pending'}">${escapeHtml(ShippingModel.status(r))}</span>${websiteStatusHtml(r)}</span></div>${deadlineHtml(r)}<div class="order-name">${escapeHtml(items[0]?.name || r.items[0]?.name || '未取得商品明細')}${items.length>1?` 等 ${items.length} 項`:''}</div><div class="line order-meta"><strong>${quantity} 件</strong><span>${escapeHtml(localDay(r.date))}</span></div></button></div>`;
    }).join('')}</section>`;
  }).join(''):'<div class="empty">沒有符合條件的訂單</div>');
  window.YouziShippingInvoice?.historyButton(activeWork,activeChannel);
  if(!compact||batchRun)renderBatch();
  else {
    checkedOrders.clear();
    $('batchPrint').disabled=true;
  }
  renderDetail();
}
// This seller books the carrier separately. Never request a Shopee shipment or use a store label.
function sellerHome(row){
  if(row?.platform!=='EasyStore'||row.channel!=='蝦皮')return false;
  const method=String(row.deliveryMethod||row.carrier||'').normalize('NFKC').replace(/\s/g,'');
  return /^(?:第三方物流-)?賣家宅配(?::?大型[/、]超重物品運送)?$/.test(method);
}
function sellerStreet(value){
  const text=String(value||'').trim().replace(/\s+/g,' ');
  // EasyStore sometimes prepends ZIP, bilingual county and district to a complete address.
  const parts=text.match(/^(\d{3,6})([\u3400-\u9fff]{2,4}[市縣])(?:\s+[A-Za-z .'-]+)?([\u3400-\u9fff]{1,4}[區鄉鎮市])(\d{3,6}[\u3400-\u9fff].*)$/u);
  const sameTai=s=>s.replace(/臺/g,'台');
  return parts&&sameTai(parts[4]).startsWith(sameTai(parts[1]+parts[2]+parts[3]))?parts[4]:text;
}
const sellerPhones=new Map();
function sellerBinding(row){
  return JSON.stringify([row.key,row.orderNo,row.externalId,row.stage,row.status,row.tracking,row.recipient,row.phone,row.address,
    row.deliveryMethod||row.carrier,row.items?.map(i=>[i.id,i.sku,i.quantity,i.remaining,i.heldQuantity])]);
}
function sellerPhoneValid(value){
  return /^(?:0|\+?886)[2-9]\d{7,9}(?:(?:#|轉|分機|ext\.?)\d{1,10})?$/i.test(value.normalize('NFKC').replace(/[ ()-]/g,''));
}
function sellerContactFor(row){
  const draft=sellerPhones.get(row.key);
  const phone=String(row.phone||'').trim();
  return {recipient:String(row.recipient||'').trim(),address:sellerStreet(row.address),
    phone:draft?.binding===sellerBinding(row)?draft.phone.trim():sellerPhoneValid(phone)?phone:''};
}
function sellerIssue(row,contact){
  if(!sellerHome(row)||row.key!=='EasyStore:'+row.externalId||!/^\d+$/.test(row.externalId)||!/^[A-Z0-9]{14}$/.test(row.orderNo)||
      row.stale||row.handlingChanged||row.deliveryMethodNote||['cancelled','review'].includes(row.stage)||row.handlingAction==='cancelled'||
      row.tracking||row.savedOriginalTracking||row.canDownload||row.documentReady)
    return '物流方式或貨運單狀態需要核對，請重新讀取訂單。';
  if(!contact.recipient||contact.address.length<8||/[*＊●•○〇◯■□…⋯？?�█✱✳Ｏｏ]|[xXｘＸ]{2,}|未提供|待確認|已隱藏|已遮蔽|不提供|未知/.test(contact.recipient+contact.address))
    return '收件姓名或地址不完整，請先核對蝦皮訂單。';
  if(contact.phone&&!sellerPhoneValid(contact.phone))return '請核對電話或將電話留空。';
  return '';
}
function sellerPreview(row){
  const contact=sellerContactFor(row);
  return `<div class="detail-section seller-home">
    <strong>賣家宅配</strong><span>100 × 150 mm</span>
    <div><span>姓名</span> ${escapeHtml(contact.recipient||'待確認')}</div>
    <div><span>地址</span> ${escapeHtml(contact.address||'待確認')}</div>
    <label>電話（選填）<input id="sellerPhone" type="tel" autocomplete="off" maxlength="50" placeholder="留空即可印姓名和地址" value="${escapeHtml(contact.phone)}" ${busy||batchRun?'disabled':''}></label>
  </div>`;
}
async function verifySellerOrder(row){
  const issue=sellerIssue(row,sellerContactFor(row));
  if(issue)throw Error(issue+'尚未送印。');
  if(!await window.YouziLocalPrint?.supportsSellerAddress?.())
    throw Error('請啟動或更新這台電腦的出貨列印助手，或改從已更新的主機列印賣家宅配單。尚未送印。');
  const binding=sellerBinding(row),handled=ShippingModel.isHandled(row),printed=ShippingModel.wasPrinted(row);
  const snapshot=await api('/api/orders');
  const fresh=snapshot.orders.find(r=>r.key===row.key);
  // A browser-verified delivery method may not have reached the host snapshot yet.
  const saved=localMetadataCache.get(row.key);
  if(fresh&&!fresh.deliveryMethod&&saved&&saved.binding===ShippingModel.metadataBinding(fresh)&&
     Date.now()-Date.parse(saved.verifiedAt)<300000&&!fresh.stale&&!fresh.deliveryMethodNote)Object.assign(fresh,saved.patch);
  if(!fresh||binding!==sellerBinding(fresh)||sellerIssue(fresh,sellerContactFor(fresh))||
     handled!==ShippingModel.isHandled(fresh)||printed!==ShippingModel.wasPrinted(fresh))
    throw Error('賣家宅配資料或處理狀態已變動，請重新讀取訂單。尚未送印。');
  ShippingModel.packingLabel(fresh);
  return sellerContactFor(fresh);
}
function orderIssueText(row) {
  if(row.stale)return '資料尚未更新，請重新讀取。';
  const message=row.jobError||(row.platform==='EasyStore'?'':row.blockReason)||'';
  // The host can append this reminder to a real error. Keep the error and all pickup results.
  return row.platform==='MOMO'
    ? String(message).replace(/(?:^| )新竹貨運｜首次列印取號會一併叫件，即使未出紙也可能通知物流。補印不重叫。$/u,'')
    : message;
}
function renderDetail() {
  if(window.YouziMobilePicking?.active())return;
  const row=data.orders.find(r=>r.key===selected);
  const panel=$('detail');
  if(compactDesk() && panel.dataset.orderKey!==selected) {
    panel.dataset.orderKey=selected;
    panel.scrollTop=0;
  }
  if(!row) {$('detail').innerHTML='<div class="empty">選擇訂單查看包貨內容</div>';return;}
  const expired=ShippingModel.deadlineExpired(row)&&!ShippingModel.isHandled(row);
  const enabled=(row.canCreate||row.canDownload||ShippingModel.wasPrinted(row))&&!row.stale;
  const easyStoreOrder = row.platform==='EasyStore' && /^\d+$/.test(String(row.externalId||''))
    ? `https://admin.easystore.co/orders/${row.externalId}` : '';
  const shopeeViaEasyStore = !!easyStoreOrder && row.channel==='蝦皮';
  const seller=sellerHome(row);
  const sellerBlocked=seller&&sellerIssue(row,{...sellerContactFor(row),phone:''});
  const shopeePrintUrl=seller?'':ShippingModel.shopeePrintUrl(row);
  const externalAllowed = easyStoreOrder && !row.stale && !['cancelled','review'].includes(row.stage);
  // Preserve the installed helper's locator for ready AND new orders. Never
  // send the user back to the store order page as a visible fallback.
  const shopeeHelperTarget = !seller && externalAllowed && shopeeViaEasyStore
    ? `<a hidden aria-hidden="true" tabindex="-1" data-shopee-helper-target href="${shopeePrintUrl||easyStoreOrder}"></a>` : '';
  const originalOnly=webShipment(row)&&ShippingModel.wasPrinted(row);
  const printLabel=directPrintKey===row.key?directPrintStatus:row.documentType==='coupang-html'?'開啟原單列印':ShippingModel.wasPrinted(row)?ShippingModel.documentActionLabel(row):shopeeViaEasyStore&&row.handled?'補印貨運單':'列印貨運單';
  const externalAction = externalAllowed
    ? shopeeViaEasyStore ? shopeeHelperTarget + `<button id="shopeeDirectPrint" class="primary" ${busy?'disabled':''}>${escapeHtml(printLabel)}</button>`
    : `<a class="action-link primary" href="${easyStoreOrder}" target="_blank" rel="noopener noreferrer">開啟 EasyStore 對應訂單 ↗</a>` : '';
  const savedDocument=!seller&&ShippingModel.savedDocumentAvailable(row);
  const postal = row.documentType === 'postal-address-v1';
  const shippingAction = seller
    ? `<button id="prepare" class="primary" ${sellerBlocked||busy||batchRun?'disabled':''}>${ShippingModel.wasPrinted(row)||row.handled?'補印':'列印'}賣家宅配單</button>`
    : originalOnly&&!savedDocument ? '<button class="primary" disabled>原單待核對</button>'
    : row.platform==='EasyStore' ? (savedDocument?`<button id="showProvidedDocument" class="primary" ${busy?'disabled':''}>${escapeHtml(printLabel)}</button>`:postal?`<button id="prepare" class="primary" ${!enabled||busy?'disabled':''}>${escapeHtml(printLabel)}</button>`:externalAction)
    : `<button id="prepare" class="primary" ${(!enabled&&!savedDocument)||busy?'disabled':''}>${escapeHtml(printLabel)}</button>`;
  const shippingNote = seller ? sellerBlocked || '送印後記入工作台「已處理」。請另至蝦皮確認出貨。'
    : originalOnly ? (savedDocument?'只補印原貨運單，不會新增包裹或更新官網出貨狀態。':'目前無法核對原貨運單。請重新讀取訂單，確認原包裹資料。')
    : shopeeViaEasyStore&&row.handled ? '補印會查找已保存的原單或由平台取回原單。' : row.documentType==='momo-address-v1' ? '列印本批寄件單後，交寄時請依承運商提供的單號回填 momo。' : postal ? row.blockReason || '依原訂單產生郵局寄件標籤，郵件條碼由郵局交寄時提供。' : row.platform==='EasyStore' && !row.documentReady
    ? row.stale?'訂單資料尚未更新，請先讀取最新訂單。'
      : ['cancelled','review'].includes(row.stage)?'此訂單已取消或需要核對，暫不開啟出貨。'
      : shopeeViaEasyStore?''
      : externalAction?'這筆正式貨運單尚未接通，請在對應訂單使用原物流出貨與列印功能。'
      :'缺少對應訂單連結，請重新讀取訂單。'
    : '';
  // Identical SKUs may have different unit prices. Keep the original line IDs on screen.
  const items=row.channel==='蝦皮'&&row.stage==='pending'&&!ShippingModel.isHandled(row)?
    row.items.filter(i=>i.quantity>0):packingItems(row);
  const quantity=items.reduce((n,i)=>n+Number(i.quantity),0);
  const issue=orderIssueText(row);
  const packingNote=(row.note||'').split('\n').filter(line=>!/^買家帳號[：:]/.test(line.trim())).join('\n').trim();
  $('detail').innerHTML=`<div class="detail-header"><div>${badge(row)}<span class="status ${ShippingModel.isHandled(row)?'done':'pending'}">${escapeHtml(ShippingModel.status(row))}</span>${websiteStatusHtml(row)}</div><div class="packing-total">共 <strong>${quantity}</strong> 件</div></div>
    ${ShippingModel.isHandled(row)?`<div class="handling-summary">✓ 已處理 · ${escapeHtml(ShippingModel.status(row))}${row.handledAt?' · '+escapeHtml(new Date(row.handledAt).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})):''}<span>${escapeHtml(row.handlingSource)}</span></div>`:''}
    ${row.platform==='MOMO' && !['seven','family'].includes(row.shippingMethod)?`<div class="detail-section"><strong>收件地址</strong><div>${escapeHtml(row.address||'平台未提供地址')}</div>${!row.shippingMethod && row.carrier==='郵局'?'<small>廠商自寄郵局，請於 momo 店＋核對寄件資料。</small> <a class="action-link" href="https://3p.momo.com.tw/" target="_blank" rel="noopener noreferrer">開啟 momo 店＋</a>':''}${/[○◯●＊*]/.test(row.address||'')?'<small>momo 已遮蔽部分地址，寄件前請核對完整地址。</small>':''}</div>`:''}
    ${renderShipmentOptions(row)}
    <div class="detail-section packing-section">${canPickMomo(row)?momoItemControls(row):items.map(itemHtml).join('')||'<div class="empty">沒有可包貨的商品</div>'}</div>
    ${packingNote?`<div class="note order-note">${escapeHtml(packingNote)}</div>`:''}
    <div class="detail-order-summary"><div class="order-identity detail-identity"><h2>${escapeHtml(row.orderNo)}</h2>${paidAmountHtml(row)}</div>${deadlineHtml(row)}</div>
    ${seller?sellerPreview(row):''}
    ${shippingNote?`<p class="muted shipping-note">${escapeHtml(shippingNote)}</p>`:''}
    ${ShippingModel.isHandled(row)&&!originalOnly&&!['shipped','cancelled'].includes(row.stage)?'<div class="handling-actions"><button id="reopen" class="quiet">移回未處理</button></div>':''}
    ${issue?`<div class="block-note">${escapeHtml(issue)}</div>`:''}
    ${expired?'<p class="block-note">已超過平台出貨期限，仍可嘗試取得及列印貨運單；不需繼續追蹤時，可標記管理人已處理。</p>':''}
    ${row.momoTwoBoxes?'<div class="block-note"><strong>這筆訂單保留了先前的兩箱設定。</strong> 請按「恢復逐單列印」後勾選要印的訂單。</div>':''}
    <div class="actions">${row.momoTwoBoxes&&row.canSelectMomoBoxes?`<button id="momoBoxes" class="quiet" ${busy||batchRun?'disabled':''}>恢復逐單列印</button>`:''}${row.momoTwoBoxes?'':shippingAction}${shopeeViaEasyStore&&row.handled&&shopeePrintUrl?`<a class="action-link" target="_blank" rel="noopener noreferrer" href="${escapeHtml(shopeePrintUrl)}">查看平台原單</a>`:''}<button id="packing" ${row.momoTwoBoxes?'hidden disabled':''} title="包貨明細與同筆訂單的貨運單合併列印" ${busy||sellerBlocked||originalOnly&&!savedDocument||['cancelled','review'].includes(row.stage)?'disabled':''}>列印包貨明細</button>${savedDocument?'<button id="showDocument" '+(busy?'disabled':'')+'>預覽正式貨運單</button>':''}${!seller&&!remote&&row.platform==='EasyStore'&&!ShippingModel.websiteOriginal(row)?'<button id="provideDocument">提供貨運單給副機</button>':''}${expired?`<button id="resolveExpired" ${busy?'disabled':''}>管理人已處理</button>`:''}</div><p id="printActionHint" class="print-action-hint" role="alert" hidden></p><div id="directShipmentOptions"></div>`;
  if(compactDesk())$('packing')?.remove();
  window.YouziShippingInvoice?.mount(row,ShippingModel.isHandled(row),!!(busy||batchRun));
  renderPrintProgress();
  $('momoBoxes')?.addEventListener('click',async()=>{
    if(busy||batchRun)return;
    busy=true;renderDetail();
    try{
      await api('/api/momo-parcels',{key:row.key,boxes:1});
      data=await api('/api/orders');checkedOrders.delete(row.key);
      notice('包裹設定已儲存。');
    }catch(error){notice(error.message,true);}
    finally{busy=false;render();}
  });
  $('parcelTracking')?.addEventListener?.('change',e=>parcelTracking.set(row.key,e.target.value.trim()));
  $('detail').querySelectorAll('[data-shipment-line]').forEach(input=>input.onchange=()=>{
    const values=shipmentSelections.get(row.key)||{};values[input.dataset.shipmentLine]=input.valueAsNumber;
    shipmentSelections.set(row.key,values);
  });
  $('detail').querySelectorAll('[data-momo-seq]').forEach(input=>input.onchange=()=>{
    const ids=new Set(selectedMomoItems(row));
    if(input.checked)ids.add(input.dataset.momoSeq);else ids.delete(input.dataset.momoSeq);
    momoSelections.set(row.key,ids);renderDetail();
  });
  if(canPickMomo(row) && !selectedMomoItems(row).length){
    for(const id of ['prepare','packing'])if($(id))$(id).disabled=true;
  }
  if(seller)$('sellerPhone')?.addEventListener('input',e=>{
    sellerPhones.set(row.key,{binding:sellerBinding(row),phone:e.target.value});
  });
  $('prepare')?.addEventListener('click',()=>printOrder(row));
  $('shopeeDirectPrint')?.addEventListener('click',()=>printOrder(row));
  $('showProvidedDocument')?.addEventListener('click',()=>printOrder(row));
  $('provideDocument')?.addEventListener('click',()=>provideDocument(row));
  $('packing')?.addEventListener('click',()=>printPacking(row));
  $('resolveExpired')?.addEventListener('click',()=>markHandled(row.key,'processed'));
  $('showDocument')?.addEventListener('click',()=>showDocument(row.key).catch(e=>notice(e.message,true)));
  $('reopen')?.addEventListener('click',()=>markHandled(row.key,'reopen'));
  $('detail').querySelectorAll('.item-photo img').forEach(img=>img.addEventListener('error',()=>{
    const button=img.parentElement;
    button.replaceWith(Object.assign(document.createElement('div'),{className:'image-placeholder',textContent:'圖片無法載入'}));
  }));
}
async function markHandled(key,action){
  if(busy||batchRun)return;
  busy=true;renderDetail();
  try{
    await api('/api/handling',{key,action});
    data=await api('/api/orders');activeWork=action==='processed'?'expired':'pending';activeLogistics='all';selected='';$('search').value='';render();
    if(action==='printed'&&$('documentDialog').open)$('documentDialog').close();
    notice(action==='processed'?'已記錄管理人處理，並移除此筆訂單。':action==='reopen'?'已移回未處理。':'已保存處理紀錄。');
  }catch(e){notice(e.message,true);}
  finally{busy=false;render();}
}
const shopeeReportFailure='貨運單已送印，但處理紀錄未保存。請核對發票開立狀態，勿重開發票，請勿重印貨運單。';
async function recordLocalSubmission(printedRow,manifest,supportsShopeeEvent=data.localShopeePrintEvent){
  if(webShipment(printedRow)){
    const body=manifest||makeManifest(printedRow);
    saveReceipt(body);
    await reconcileShipment(body);
    return true;
  }
  // A confirmed Windows submission is enough for the packing work queue;
  // it does not assert that paper came out or that the parcel was handed over.
  // EasyStore may mark an order shipped and remove it from the pending list
  // between acquiring its PDF and the printer confirming submission.
  const helperDocument=printedRow.platform==='EasyStore'&&printedRow.channel==='蝦皮';
  const legacyShopee=helperDocument&&!supportsShopeeEvent;
  // An already completed parcel is a reprint. Do not generate a first-print
  // event for it, even if a stale page calls the submission hook directly.
  if(helperDocument&&printedRow.handled&&['printed','shipped'].includes(printedRow.handlingAction))return true;
  const latest=data.orders.find(r=>r.key===printedRow.key);
  if(!latest&&(!helperDocument||legacyShopee))return false;
  const row=latest||printedRow;
  if(row.orderNo!==printedRow.orderNo||(row.tracking&&printedRow.tracking&&row.tracking!==printedRow.tracking)||
     (helperDocument&&(row.platform!==printedRow.platform||row.channel!==printedRow.channel||row.stage==='cancelled'))){
    notice(helperDocument?shopeeReportFailure+'訂單或物流資料已變更。':'貨運單已送印，但目前訂單的物流資料已變更，請核對後再標記處理狀態。',true);return false;
  }
  const fields=['handled','handlingAction','handlingSource','handledAt','printCount'];
  const before=Object.fromEntries(fields.map(k=>[k,row[k]]));
  const stronger=!latest||['printed','shipped'].includes(row.handlingAction)||['shipped','cancelled'].includes(row.stage);
  const updateLocal=!stronger||!helperDocument;
  const action=legacyShopee?'processed':'print_requested';
  const submittedAt=new Date().toISOString();
  if(!stronger)Object.assign(row,{handled:true,handlingAction:action,handlingSource:'副機送印',handledAt:submittedAt});
  if(!legacyShopee&&updateLocal)row.printCount=(row.printCount||0)+1;
  const following=selected===row.key&&!batchRun&&!directPrintKey;
  if(following){activeWork='pending';activeLogistics='all';selected='';$('search').value='';}
  if(updateLocal)render();
  if(following&&$('documentDialog').open)$('documentDialog').close();
  notice('貨運單已送交印表機，正在保存處理紀錄。');
  try{
    if(legacyShopee){
      if(!stronger)await api('/api/handling',{key:row.key,action:'processed'});
    }else await api('/api/print-event',{key:printedRow.key});
    notice('貨運單已送印，處理紀錄已保存。');
    return true;
  }catch(e){
    // Do not let a failed save look durable. Never resend paper to retry a save.
    const current=data.orders.find(r=>r.key===row.key);
    if(updateLocal&&current===row&&(stronger||current.handledAt===submittedAt&&current.handlingSource==='副機送印')){
      Object.assign(current,before);if(selected===row.key){activeWork=before.handled?'done':'pending';}render();
    }
    notice(helperDocument?shopeeReportFailure+e.message:'貨運單已送印，但處理紀錄未保存：'+e.message+'。請勿重複列印，確認出紙後可重新開啟該單，按「已印好」補記。',true);
    return false;
  }
}
function provideDocument(row){
  if(busy||batchRun)return;
  const input=document.createElement('input');input.type='file';input.accept='application/pdf,.pdf';
  input.onchange=async()=>{
    const file=input.files?.[0];if(!file)return;
    if(file.size>8000000){notice('請選擇 8 MB 以內的平台正式 PDF。',true);return;}
    if(!window.confirm(`請確認 PDF 上的訂單編號是 ${row.orderNo}。\n\n檔案：${file.name}\n\n核對正確後，才提供給副機列印。`))return;
    try{
      const base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file);});
      await api('/api/provide-document',{key:row.key,base64,binding:row.documentBinding});
      data=await api('/api/orders');selected=row.key;render();notice('已提供貨運單，副機重新讀取即可列印。');
    }catch(e){notice(e.message||'提供文件失敗。',true);}
  };
  input.click();
}
function canPaintSnapshot(){
  // Replacing the whole detail panel would discard the caret or a company lookup in progress.
  return !busy&&!batchRun&&!document.hidden&&(!remote||window.ShippingTransport.loggedIn())&&
    !document.querySelector('dialog[open], #detail input:focus, #detail textarea:focus, #detail select:focus, #detail [data-si="lookup"]:disabled, #directShippingForm');
}
async function refresh() {
  if(busy||batchRun||refreshingOrders)return;
  if(window.YouziMobilePicking?.active()){
    $('refresh').disabled=true;
    $('refresh').textContent='更新中…';
    try{await pollSnapshot(true);}
    finally{$('refresh').disabled=false;$('refresh').textContent=window.YouziMobilePicking.active()?'更新清單':'更新讀取最新訂單';}
    return;
  }
  const session=metadataEpoch;
  const active=()=>session===metadataEpoch&&(!remote||window.ShippingTransport.loggedIn());
  refreshingOrders=true;
  busy=true;$('refresh').disabled=true;$('refresh').textContent='更新中，請等待…';
  let hostPending=true;
  try {
    renderDetail();notice('');
    // Read platform orders immediately. The helper fills display-only gaps.
    const latest=await api('/api/refresh',{});
    if(!active()){busy=false;return;}
    data=latest;
    const errors=Object.values(data.errors);
    notice(errors.length?errors.join(' '):'',!!errors.length);
    hostPending=false;busy=false;render();
    $('refresh').textContent='清單已更新，補查蝦皮配送中…';
    // Reuse a concurrent read only for exactly the same order bindings.
    const covered=metadataBindings;
    if(localMetadataTask)await localMetadataTask;
    if(active())await refreshLocalMetadata(covered);
  }catch(e){
    if(hostPending)busy=false;
    if(!active())return;
    notice((e.name==='TimeoutError'?'讀取主機逾時。':e.message)+(data.updated?' 目前保留上次讀取的清單。':''),true);
  }finally{
    refreshingOrders=false;$('refresh').disabled=busy||!!batchRun;
    $('refresh').textContent='更新讀取最新訂單';
    if(active()&&canPaintSnapshot())render();
  }
}
function directProgress(message,step){
  if(printProgress?.state==='running'){
    if(Number.isInteger(step)&&step>=1&&step<=6)printProgress.step=step;
    printProgress.message=String(message);renderPrintProgress();
  }
  directPrintStatus=/等待你/.test(message)?'請在下方確認出貨資料':'列印中，請等待…';
}
function sellerReady(){
  const h=data.deskHealth,age=Date.now()-Date.parse(h?.sellerAt);
  return !!(remote&&data.agentOnline!==false&&h?.seller==='ready'&&age>=-30000&&age<480000&&window.YouziLocalPrint?.sellerDocument);
}
function newShopeeParcel(row){
  return row.platform==='EasyStore'&&row.channel==='蝦皮'&&row.stage==='pending'&&
    row.key==='EasyStore:'+row.externalId&&/^\d{1,20}$/.test(row.externalId)&&/^[A-Z0-9]{14}$/.test(row.orderNo)&&
    !row.handled&&!row.handlingAction&&!row.handlingChanged&&!row.stale&&!row.tracking&&!row.savedOriginalTracking&&
    !row.documentReady&&!row.canDownload&&!row.canLookupShopeeOriginal&&!ShippingModel.wasPrinted(row)&&
    !sellerHome(row)&&!ShippingModel.deadlineExpired(row);
}
async function getShopeePrintDocument(row,reprinting,onProgress=message=>directProgress(message,2),direct=true,awaitingTracking){
  if(sellerHome(row))throw Error('請使用賣家宅配單列印，不需要向蝦皮申請物流單。');
  const own=documentGeneration;
  function checkActive(){
    if(own!==documentGeneration||(remote&&!window.ShippingTransport.loggedIn()))throw Error('作業已中止，尚未送印。');
  }
  reprinting=!!(reprinting||row.handled||row.tracking||row.canDownload||ShippingModel.wasPrinted(row));
  const savedTracking=row.savedOriginalTracking;
  if(savedTracking && row.tracking && savedTracking!==row.tracking)throw Error('原單與訂單物流號碼不一致，請核對包裹。');
  if(savedTracking){reprinting=true;row={...row,tracking:savedTracking};}
  // Only a fresh, saved invoice selection can establish that there is no fulfillment.
  // Probe capability only. Never race two routes or retry a shipment after handing it off.
  if(awaitingTracking===false)reprinting=true;
  let useHelperFirst=false;
  if(direct&&!reprinting&&awaitingTracking===true&&newShopeeParcel(row)&&sellerReady()){
    useHelperFirst=await window.YouziShopeeBridge?.canStartNew?.()===true;
    checkActive();
    if(!newShopeeParcel(row))throw Error('配送或出貨狀態已變更，請重新核對。尚未送印。');
  }
  if(!useHelperFirst&&sellerReady()){
    // A bound reprint needs no network round trip when its original is already here.
    if(savedTracking){
      const saved=await window.YouziLocalPrint.savedShopeeDocument?.(row).catch(e=>{if(e.code!=='peer_unavailable')throw e;return null;});
      if(saved)return saved;
    }
    checkActive();
    onProgress('正在向主機的蝦皮賣家中心取回寄件單…');
    const reply=await api('/api/document-link',{key:row.key});
    checkActive();
    if(reply?.label){
      onProgress('已取得蝦皮寄件單，正在核對訂單與條碼…');
      const label=await window.YouziLocalPrint.sellerDocument(row,reply.label);
      return {...label,newShipment:!reprinting&&reply.sellerAction!=='original'&&!reply.alreadySubmitted};
    }
    if(!['fallback','original'].includes(reply?.sellerAction)||reply.key!==row.key||reply.orderNo!==row.orderNo||
        (row.tracking&&reply.tracking&&reply.tracking!==row.tracking))
      throw Error('賣家中心回覆與包裹不符，已停止列印。');
    if(reply.sellerAction==='original'||reply.tracking)reprinting=true;
    if(reply.tracking)row={...row,tracking:reply.tracking};
    onProgress(reprinting?'改由 EasyStore 查找原單，不會重新申請。':'賣家中心尚無可下載的寄件單，改由 EasyStore 核對。');
  }
  if(reprinting && !savedTracking && row.canLookupShopeeOriginal){
    directProgress('正在向 EasyStore 核對原物流單號…',1);
    const reference=await api('/api/preview',{key:row.key});
    if(reference.action!=='original'||reference.key!==row.key||reference.orderNo!==row.orderNo)throw Error('無法核對原貨運單，請查看平台原單。');
    row={...row,tracking:reference.tracking};
  }
  if(reprinting && row.orderNo){
    directProgress('正在核對已保存的原貨運單…',2);
    let cached;
    try{cached=await window.YouziLocalPrint?.savedShopeeDocument?.(row);}
    catch(e){if(e.code!=='peer_unavailable'||!row.tracking||!row.canLookupShopeeOriginal)throw e;}
    if(cached)return cached;
    if(savedTracking){
      if(!row.canLookupShopeeOriginal)throw Error('找不到符合訂單與物流號碼的原貨運單，請核對副機保存的原單。尚未送印。');
      // A lost archive is recoverable only when the live parcel has the SAME tracking.
      const original=await api('/api/preview',{key:row.key});
      if(original.action!=='original'||original.key!==row.key||original.orderNo!==row.orderNo||original.tracking!==savedTracking)
        throw Error('副機保存的原單無法取回，平台單號無法核對，已停止補印。');
    }
  }
  if(!window.YouziShopeeBridge)throw Error('請先開啟蝦皮取單助手，再取回原貨運單。');
  if(!reprinting&&localMetadataTask&&!window.YouziShopeeBridge.prioritizesPrint?.()){
    onProgress('正在等待備援助手完成配送資料核對…');
    await localMetadataTask;
  }
  checkActive();
  if(!reprinting&&sellerHome(row))throw Error('配送方式已變成賣家宅配，請重新核對。尚未送印。');
  if(useHelperFirst)onProgress('正在透過 EasyStore 核對這筆蝦皮新單並取得寄件單…');
  if(reprinting)directProgress('正在向蝦皮取單助手查詢平台原單，尚未送交印表機。',2);
  const label=await window.YouziShopeeBridge.getDocument(row,onProgress,{direct,reprint:reprinting});
  return {...label,newShipment:!reprinting&&!label.reprint&&!label.alreadySubmitted};
}
async function printOrder(original,shipmentOptions={},printOptions={},batchOwner=null){
  if(busy||batchRun&&batchOwner!==batchRun)return;
  if(original.momoTwoBoxes){notice('已選分兩箱，請至 momo 店＋核對貨運單。',true);return;}
  if(original.stale||original.handlingChanged||['cancelled','review'].includes(original.stage)){
    notice('這筆訂單需要先更新並核對，尚未送印。',true);return;
  }
  if(original.documentType!=='momo-address-v1' && !window.YouziLocalPrint?.printDocument){
    if(!remote){window.location.replace('https://danny700808.github.io/play-card/'+(embedded?'shipping-desk.html?embedded=1':'portal.html#shipping'));return;}
    notice('列印元件載入失敗，請重新開啟營運中心的出貨工作台。',true);return;
  }
  busy=true;directPrintKey=original.key;directPrintStatus='正在取得貨運單，請等待…';
  if(!batchRun||printProgress?.key!==original.key||printProgress.state!=='running')startPrintProgress(original);
  $('refresh').disabled=true;notice('');releaseExternalDocument();window.YouziLocalPrint?.reset();renderBatch();renderDetail();
  const own=documentGeneration;
  const active=()=>own===documentGeneration&&(!remote||window.ShippingTransport.loggedIn());
  let row=original,links,needsOptions=false;
  const outcome={submitted:false,recorded:false,error:''};
  try{
    // Run read-only helper discovery while the invoice host validates the order.
    // The helper starts a shipment only in getShopeePrintDocument after that succeeds.
    if(newShopeeParcel(original))window.YouziShopeeBridge?.connect?.().catch(()=>{});
    if(!active())return;
    if(canPickMomo(row)){
      const seqs=selectedMomoItems(row);
      if(!seqs.length)throw Error('請勾選本次要印的商品。');
      if(seqs.length!==row.items.length){
        const group=await api('/api/momo-parcels',{key:row.key,selectedSeqs:seqs});
        data=await api('/api/orders');
        const parcel=data.orders.find(r=>r.key===group.key);
        if(!parcel || parcel.channel!=='MOMO' || parcel.items.length!==seqs.length || !parcel.items.every(i=>seqs.includes(i.id)))
          throw Error('請重新整理並核對分批後的訂單，尚未送印。');
        momoSelections.delete(row.key);checkedOrders.delete(row.key);
        original=row=parcel;selected=directPrintKey=row.key;
        if(printProgress)printProgress.key=row.key;
      }
    }
    // Validate items before creating or retrieving a shipment.
    directProgress('正在核對商品、數量與訂單狀態…',1);
    ShippingModel.packingLabel(row);
    let manifest=null,printRow=row,invoicePacking,invoiceVersion,invoiceRequest,awaitingTracking;
    const supportsShopeeEvent=data.localShopeePrintEvent===true;
    const seller=sellerHome(row);
    if(seller){
      directProgress('正在核對賣家宅配收件資料…',1);
      const sellerAddress=await verifySellerOrder(row);
      if(!active())return;
      links={sellerAddress};
      printRow={...row,...sellerAddress,documentType:'shopee-address-v1',shippingMethod:'seller-home',tracking:''};
    }
    const reprinting=ShippingModel.wasPrinted(row)||(row.channel==='蝦皮'&&row.handled);
    if(reprinting&&row.platform==='EasyStore'&&row.channel==='蝦皮'&&window.YouziShippingInvoice?.reprintPacking){
      invoicePacking=await window.YouziShippingInvoice.reprintPacking(row);
      if(!active())return;
    }
    if(!reprinting&&window.ShippingTransport?.managesInvoices&&row.platform==='EasyStore'&&
       ['官網','蝦皮'].includes(row.channel)&&!window.YouziShippingInvoice?.eligible(row))
      throw Error('尚未載入發票核對功能或訂單識別不完整，請重新開啟出貨工作台。尚未取單或送印。');
    if(!reprinting&&webShipment(row)){
      if(Object.values(receipts()).some(r=>r.key===row.key))throw Error('前次已送印，請按「重試更新出貨狀態」。');
      manifest=makeManifest(row);
    }
    if(!reprinting && window.YouziShippingInvoice?.eligible(row) && window.YouziShippingInvoice.needsCheck(row)){
      if(window.YouziShippingInvoice.available?.()){
        if(row.channel==='蝦皮'&&!supportsShopeeEvent)throw Error('主機尚未支援蝦皮送印回報，請更新主機。尚未取單或開票。');
        validateInvoiceParcel(row,manifest);
      }
      directProgress('正在核對這筆訂單的發票選擇…',1);
      invoicePacking=await window.YouziShippingInvoice.prepare(row,(version,fresh)=>{invoiceVersion=version;awaitingTracking=fresh;});
      if(!active())return;
      outcome.invoicePrepared=true;
    }
    if(seller){
      directProgress('正在製作賣家宅配單，無須申請物流單…',2);
    }else if(reprinting && webShipment(row)){
      if(!ShippingModel.savedDocumentAvailable(row))throw Error('原貨運單尚未通過核對，已停止補印。請重新讀取訂單。');
      directProgress('正在核對並取回原貨運單…',2);
      // Key only. A manifest would create another parcel and allow a fulfillment write.
      links=await api('/api/document-link',{key:row.key});
    }else if(webShipment(row)){
      links=await api('/api/document-link',manifest);
      printRow={...row,tracking:row.documentType==='postal-address-v1'?'':manifest.tracking,items:row.items.map((i,n)=>({...i,quantity:manifest.lines[n].quantity,remaining:manifest.lines[n].quantity}))};
    }else if(ShippingModel.savedDocumentAvailable(row)){
      directProgress('正在向主機取回已保存的貨運單連結…',2);
      links=await api('/api/document-link',{key:row.key});
    }else if(row.platform==='EasyStore'&&row.channel==='蝦皮'){
      directProgress('正在連接蝦皮取單助手…',2);
      const result=await getShopeePrintDocument(row,reprinting||row.handled,undefined,true,awaitingTracking);
      if(!active())return;
      const current=data.orders.find(r=>r.key===row.key);
      if(invoiceVersion&&supportsShopeeEvent&&result.newShipment&&!result.alreadySubmitted&&!reprinting&&
         /^EasyStore:\d{1,30}$/.test(row.key)&&/^[A-Z0-9]{14}$/.test(row.orderNo)&&
         (!current||current===row)&&row.stage==='pending'&&!row.handled&&!row.handlingAction&&!row.tracking&&!row.savedOriginalTracking&&
         !row.canDownload&&typeof result.tracking==='string'&&/^[A-Za-z0-9-]{4,64}$/.test(result.tracking)){
        invoiceRequest={key:row.key,orderNo:row.orderNo,tracking:result.tracking,version:invoiceVersion};
      }
      if(current===row)Object.assign(row,{tracking:result.tracking,canDownload:true,canCreate:false});
      row={...row,tracking:result.tracking};
      const url=URL.createObjectURL(new Blob([result.pdf],{type:'application/pdf'}));
      externalDocumentUrls.push(url);links={label:url,print:url};
    }else{
      if(row.platform==='EasyStore'&&row.documentType!=='postal-address-v1')throw Error('這筆訂單尚未提供正式貨運單，請先在對應平台完成物流資料。');
      if(!row.canCreate&&!row.canDownload)throw Error('這筆訂單尚未提供可列印的貨運單。');
      directProgress(`${row.channel}：等待主機核對平台最新訂單…`,1);
      await ShippingModel.obtainDocument(api,row,{...shipmentOptions,carrier:row.carrierCode||''},()=>directProgress(`${row.channel}：已請主機取得正式貨運單，等待主機／平台回應…`,2));
      if(!active())return;
      directProgress('貨運單取得流程已回覆，正在讀取最新訂單…',2);
      data=await api('/api/orders');
      const current=data.orders.find(r=>r.key===original.key);
      if(!current)throw Error('訂單已更新，請重新選取後核對。');
      row=current;
      directProgress('正在取回正式貨運單的下載連結…',2);
      links=await api('/api/document-link',{key:row.key});
    }
    if(!active())return;
    if(row.documentType==='coupang-html'){
      beginDocument(row);
      presentDocument(row,links,()=>{});
      outcome.manual=true;
      outcome.error='酷澎提供網頁原單，尚未送印。請開啟原單列印，確認出紙再按「已印好」。';
      notice(outcome.error);
      return outcome;
    }
    directProgress('正在連接本機列印助手…',3);
    if(row.documentType==='momo-address-v1' && !(await window.YouziLocalPrint?.supportsMomoAddress?.())){
      beginDocument(row);
      presentDocument(row,links,()=>{});
      outcome.manual=true;
      outcome.error='寄件單已備妥。請開啟 PDF 列印，確認出紙後按「已印好」。';
      notice(outcome.error);return outcome;
    }
    const submittedRow=row.channel==='蝦皮'?{...row}:row;
    // The host rechecks the new shipment and saved version independently.
    // Never await this optional path before local printing or the durable print event.
    const onFirstPrint=invoiceRequest?async()=>{
      if(!active()||outcome.invoiceRequested||!window.YouziShippingInvoice?.available?.())return;
      const latest=data.orders.find(r=>r.key===invoiceRequest.key);
      if(latest&&(latest.orderNo!==invoiceRequest.orderNo||latest.platform!=='EasyStore'||latest.channel!=='蝦皮'||
         (latest.tracking&&latest.tracking!==invoiceRequest.tracking)||latest.stale||latest.handlingChanged||
         !['pending','shipped'].includes(latest.stage)||latest.printCount>0))return;
      outcome.invoiceRequested=true;
      try{await api('/api/shopee-invoice',invoiceRequest);}
      catch{
        // A lost reply must never cause a second request. The original
        // print-event path remains authoritative and the host deduplicates.
        outcome.invoiceFallback=true;
      }
    }:undefined;
    await window.YouziLocalPrint.printDocument(manifest||seller?printRow:row,links,async()=>{
      if(outcome.submitted)return;
      outcome.submitted=true;
      if(reprinting){
        outcome.recorded=true;
        notice(seller?'賣家宅配單已補送印，蝦皮出貨狀態未變更。':webShipment(row)?'原貨運單已補送印，官網出貨狀態未變更。':'原貨運單已再次送印。');
      }else{
        directProgress(manifest?'已送印，正在更新並核對官網出貨狀態…':'已送交印表機，正在保存處理紀錄，請勿重複列印…',6);
        outcome.recorded=await recordLocalSubmission(submittedRow,manifest,supportsShopeeEvent);
        if(outcome.recorded)window.YouziShippingInvoice?.submitted(submittedRow);
      }
      if(!outcome.recorded)outcome.error=submittedRow.channel==='蝦皮'?shopeeReportFailure:'貨運單已送印，但處理紀錄未保存；請先核對，勿重複列印。';
    },{...printOptions,invoicePacking,onFirstPrint,isActive:active,onStatus:directProgress});
    if(outcome.invoicePrepared&&outcome.submitted&&outcome.recorded&&!batchRun)
      notice('貨運單已送印。'+(outcome.invoiceFallback?'發票同步請求未確認，主機會依送印紀錄接續核對。':'')+invoicePrintHint);
  }catch(error){
    outcome.error=outcome.submitted&&webShipment(row)?'已送印，官網出貨狀態更新失敗：'+error.message:error.message;
    if(outcome.invoiceRequested&&!outcome.submitted)
      outcome.error+=' 發票已另行送出請求。請先核對發票與貨運單狀態，勿重開發票或重印貨運單。';
    needsOptions=row.platform==='Coupang'&&/出貨地址代碼|退貨地址代碼/.test(error.message);
    notice(outcome.error,true);
    if(error.code==='helper_unavailable' && row.channel==='蝦皮' && row.handled && row.tracking){
      const url=ShippingModel.shopeePrintUrl(row);
      if(url){
        const link=document.createElement('a');
        link.href=url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='開啟 EasyStore 原貨運單';
        $('notice').append(' ',link);
      }
    }
  }
  finally{
    if(outcome.manual)printProgress=null;else finishPrintProgress(outcome);
    if(own===documentGeneration)releaseExternalDocument();
    busy=false;directPrintKey='';directPrintStatus='';$('refresh').disabled=refreshingOrders||!!batchRun;render();
    if(needsOptions&&selected===original.key)showDirectShippingOptions(original,printOptions);
  }
  return outcome;
}
function showDirectShippingOptions(row,printOptions={}){
  const home=['TWL_HCT','TWL_KERRY'].includes(row.carrierCode);
  const field=home?'outboundShippingPlaceCode':'returnCenterCode';
  const label=home?'酷澎出貨地址代碼':'酷澎退貨地址代碼';
  $('directShipmentOptions').innerHTML=`<form id="directShippingForm"><label class="option-row">${label}<input name="${field}" required ${home?'inputmode="numeric" pattern="[0-9]+"':''}></label><button class="primary" type="submit">確認資料並列印貨運單</button></form>`;
  $('directShippingForm').addEventListener('submit',event=>{
    event.preventDefault();if(busy||batchRun)return;
    printOrder(data.orders.find(r=>r.key===row.key)||row,{[field]:event.currentTarget.elements.namedItem(field).value},printOptions);
  });
}

async function prepare(row) {
  if(busy||batchRun)return;
  // Reuse the same saved-document route as "預覽正式貨運單". The host still
  // validates the saved document's binding against its current order snapshot.
  if(ShippingModel.savedDocumentAvailable(row)){
    return showDocument(row.key);
  }
  beginDocument(row);
  if(!row.canDownload&&row.platform==='Coupang'){
    if(!Object.hasOwn(carriers,row.carrierCode)){
      $('documentStatus').textContent='平台尚未提供可核對的配送方式，請先核對原訂單。';
      $('documentPlaceholder').textContent='尚未建立出貨。';
      return;
    }
    $('documentStatus').textContent='請填寫這筆出貨使用的物流資料。';
    $('documentPlaceholder').textContent='出貨成功後，貨運單會顯示在這裡。';
    $('shipmentOptions').hidden=false;
    $('shipmentOptions').innerHTML=`<div class="option-row">訂單配送方式：${escapeHtml(carriers[row.carrierCode])}</div><label id="outboundOption" class="option-row">宅配出貨地址代碼<input id="outbound" inputmode="numeric" pattern="[0-9]+" placeholder="酷澎已登記的出貨地址代碼"></label><label id="returnOption" class="option-row">超商退貨地址代碼<input id="returnCenter" placeholder="酷澎已登記的退貨地址代碼"></label><button type="submit" class="primary">確認出貨並取單</button>`;
    const chooseCarrier=()=>{
      const home=['TWL_HCT','TWL_KERRY'].includes(row.carrierCode);
      const store=['TWL_FM','TWL_711'].includes(row.carrierCode);
      $('outboundOption').hidden=!home;$('outbound').required=home;
      $('returnOption').hidden=!store;$('returnCenter').required=store;
    };
    chooseCarrier();
    $('shipmentOptions').onsubmit=e=>{
      e.preventDefault();
      if(busy||batchRun)return;
      obtainDocument(row,{carrier:row.carrierCode,outboundShippingPlaceCode:$('outbound').value,returnCenterCode:$('returnCenter').value});
    };
    // The host resolves a unique official shipping location. Keep the form
    // available only when a choice is required or that lookup fails.
    if(['TWL_HCT','TWL_KERRY'].includes(row.carrierCode)){
      $('shipmentOptions').hidden=true;
      if(await obtainDocument(row,{carrier:row.carrierCode})===false)$('shipmentOptions').hidden=false;
    }
  }else await obtainDocument(row,{carrier:row.carrierCode||''});
}
function documentSummary(row){
  const maskedMomo=row.channel==='MOMO'&&/[○◯●＊*]/.test(`${row.recipient||''}${row.address||''}`);
  $('documentSummary').innerHTML=`<div class="document-order">${badge(row)}<h3>${escapeHtml(row.orderNo)}</h3>${paidAmountHtml(row)}</div><div class="document-items">${packingItems(row).map(itemHtml).join('')}</div><div class="subline">${escapeHtml(row.recipient)}${row.pickupStore?' · '+escapeHtml(row.pickupStore):''}</div><div class="subline">${escapeHtml(row.address)}</div>${maskedMomo?'<p class="muted">MOMO 訂單資料已遮蔽部分姓名或地址；完整配送資訊請核對正式貨運單。</p>':''}${row.tracking?`<p class="tracking-number">物流單號：${escapeHtml(row.tracking)}</p>`:''}`;
  $('printerHint').textContent=['MOMO','酷澎','蝦皮','官網','LINE'].includes(row.channel)?'使用副機 XP-420B；正在確認本機列印助手。':'請選擇這張貨運單使用的印表機與紙張。';
  $('momoPasswordHint').hidden=row.channel!=='MOMO';
}
function beginDocument(row){
  releaseExternalDocument();
  window.YouziLocalPrint?.reset();
  if($('documentMore'))$('documentMore').open=false;
  documentSummary(row);
  $('documentControls').hidden=true;$('documentFrame').hidden=true;$('documentFrame').src='about:blank';
  $('documentPreviewImage').hidden=true;$('documentPreviewImage').removeAttribute('src');$('previewCaption').hidden=true;$('zoomDocumentPreview').hidden=true;
  $('documentPlaceholder').hidden=false;$('documentPlaceholder').textContent='正在取回貨運單…';
  $('documentStatus').textContent='正在核對訂單資料…';
  $('shipmentOptions').hidden=true;$('shipmentOptions').innerHTML='';
  if(!$('documentDialog').open)$('documentDialog').showModal();
}
function documentBusy(value){
  busy=value;$('refresh').disabled=value;
  $('shipmentOptions').querySelectorAll('input,select,button').forEach(el=>el.disabled=value);
  renderDetail();
}
function documentError(error){
  $('documentStatus').textContent=error.message;
  $('documentPlaceholder').textContent='未能開啟貨運單，請依左側訊息處理。';
  notice(error.message,true);
}
async function obtainDocument(row,options){
  documentBusy(true);
  try{
    await ShippingModel.obtainDocument(api,row,options,fresh=>{
      documentSummary({...row,...fresh});
      $('documentStatus').textContent=fresh.action==='download'?'正在取回原貨運單…':fresh.action==='postal'?'正在產生郵局寄件標籤…':'正在申請出貨，請勿重複操作…';
    });
    data=await api('/api/orders');selected=row.key;render();
    $('documentStatus').textContent='貨運單已取得，正在傳回預覽與列印檔…';
    await loadDocument(row.key);
    notice('已取得正式貨運單，可直接列印。');
  }catch(e){documentError(e);return false;}
  finally{documentBusy(false);}
}
async function loadDocument(key){
  const links=await api('/api/document-link',{key});
  // A logout can close the dialog while the remote document is being prepared.
  if(remote&&!window.ShippingTransport.loggedIn())return;
  const row=data.orders.find(r=>r.key===key);
  // Opening a PDF alone does not confirm printing. The local submission callback
  // or the explicit "已印好" confirmation records completion.
  presentDocument(row,links,async()=>{});
}
function presentDocument(row,links,recordPrint){
  const key=row.key;
  if(row)documentSummary(row);
  const url=links.label;
  $('openDocument').href=links.print||url;$('downloadDocument').href=url;
  $('momoPasswordHint').textContent=links.print?'列印副本已解密；下載的原檔保留平台密碼。':'MOMO 若要求 PDF 密碼，請輸入供應商公司統編。';
  const combined=row?.documentKinds?.includes('combined');
  $('combinedDocument').hidden=!combined;$('combinedDocument').href=links.combined;
  $('openDocument').onclick=recordPrint;$('combinedDocument').onclick=recordPrint;
  const invoicePreview=row?.channel==='蝦皮'&&window.YouziShippingInvoice?.eligible(row);
  if(webShipment(row)||invoicePreview){
    const button=$('localPrintSlot')||$('documentControls');button.querySelector('[data-es-print]')?.remove();
    const direct=document.createElement('button');direct.className='primary';direct.dataset.esPrint='1';direct.textContent=ShippingModel.wasPrinted(row)?ShippingModel.documentActionLabel(row):'列印貨運單';
    direct.onclick=()=>{
      const dialog=$('documentDialog'),epoch=metadataEpoch;
      if(!dialog.open||busy||batchRun)return;
      const original=data.orders.find(r=>r.key===key);
      // Closing a native dialog queues its close event. Wait for the existing
      // cleanup listener before starting the next document generation.
      dialog.addEventListener('close',()=>{
        if(dialog.open||epoch!==metadataEpoch||busy||batchRun)return;
        if(!original||!data.orders.includes(original)||original.orderNo!==row.orderNo||original.tracking!==row.tracking){
          notice('訂單或物流資料已變更，請重新核對，尚未送印。',true);return;
        }
        printOrder(original);
      },{once:true});
      dialog.close();
    };button.prepend(direct);
  }else if(!['momo-address-v1','coupang-html'].includes(row.documentType))window.YouziLocalPrint?.attach(row,links,recordPrint,()=>ShippingModel.wasPrinted(row)?notice('原貨運單已再次送印。'):recordLocalSubmission(row));
  const webLabel=row.documentType==='coupang-html';
  if($('downloadDocument'))$('downloadDocument').hidden=webLabel;
  if(webLabel){
    $('documentMore').open=true;
    $('printerHint').textContent='請確認原單圖片和條碼完整後再列印。未出紙前請勿按「已印好」。';
  }
  const vendor=row.documentType==='momo-address-v1';
  $('openDocument').textContent=vendor?'開啟寄件單列印':'開啟原單列印';
  $('confirmPrinted').textContent=vendor?'本批已印好':'已印好';
  $('momoPasswordHint').hidden=vendor || row.channel!=='MOMO';
  if(vendor){
    $('documentMore').open=true;$('momoPasswordHint').hidden=true;
    $('printerHint').textContent='寄件單含本批商品明細，請選擇 100 × 150 mm 紙張。';
  }
  const originalOnly=webShipment(row)&&ShippingModel.wasPrinted(row);
  $('confirmPrinted').hidden=originalOnly;
  $('confirmPrinted').onclick=originalOnly?null:()=>markHandled(key,'printed');
  $('shipmentOptions').hidden=true;$('documentStatus').textContent='貨運單已備妥。';
  if(window.YouziShippingInvoice?.eligible(row)&&!ShippingModel.wasPrinted(row)){
    $('documentStatus').textContent=window.YouziShippingInvoice.available()
      ?'請使用「列印貨運單」套用訂單上的發票選擇。自行開啟原單或按「已印好」不會連動開票。'
      :'隨單發票尚未啟用，目前只處理出貨文件。';
  }
  if(originalOnly)$('documentStatus').textContent=ShippingModel.websiteStatus(row)+'。補印原單不會更新出貨狀態。';
  if(webLabel)$('documentStatus').textContent='酷澎網頁原單尚未送印，請按「開啟原單列印」。';
  $('documentControls').hidden=false;
  if(links.preview){
    $('documentPreviewImage').src=links.preview;$('documentPreviewImage').hidden=false;
    $('zoomDocumentPreview').hidden=false;
    $('zoomDocumentPreview').onclick=()=>{$('largeImage').src=links.preview;$('largeImage').alt='貨運單預覽';$('imageTitle').textContent='貨運單第一頁預覽';$('imageDialog').showModal();};
    $('previewCaption').hidden=false;$('documentPlaceholder').hidden=true;
  }else{
    $('documentPlaceholder').hidden=false;
    $('documentPlaceholder').textContent=row?.channel==='MOMO'&&!vendor?'這張 PDF 有加密，請開啟原單並輸入公司統編。':'請按「開啟原單列印」查看完整貨運單。';
  }
}
function releaseExternalDocument(){
  documentGeneration++;window.YouziShopeeBridge?.cancel();
  for(const url of externalDocumentUrls)URL.revokeObjectURL(url);
  externalDocumentUrls=[];
}
async function prepareShopee(row){
  if(busy||batchRun)return;
  beginDocument(row);documentBusy(true);
  const own=documentGeneration;
  try{
    const result=await getShopeePrintDocument(row,row.handled,message=>{
      if(own===documentGeneration)$('documentStatus').textContent=message;
    },false);
    if(own!==documentGeneration||!$('documentDialog').open||(remote&&!window.ShippingTransport.loggedIn()))return;
    // Keep the verified logistics number for an immediate reprint in this view.
    // The host may not have published its next order snapshot yet.
    if(data.orders.find(r=>r.key===row.key)===row){
      Object.assign(row,{tracking:result.tracking,canDownload:true,canCreate:false});renderDetail();
    }
    const url=URL.createObjectURL(new Blob([result.pdf],{type:'application/pdf'}));
    externalDocumentUrls.push(url);
    // Acquisition alone does not finish packing. The local print callback moves
    // this order only after a confirmed submission, without claiming handover.
    presentDocument({...row,tracking:result.tracking},{label:url,print:url,preview:result.preview},async()=>{});
  }catch(e){if(own===documentGeneration)documentError(e);}
  finally{documentBusy(false);}
}
async function showDocument(key) {
  if(busy||batchRun)return;
  const row=data.orders.find(r=>r.key===key);
  if(!row)return;
  beginDocument(row);documentBusy(true);
  $('documentStatus').textContent='正在開啟已備妥的貨運單，無須重新向平台取單…';
  try{await loadDocument(key);}catch(e){documentError(e);}
  finally{documentBusy(false);}
}
async function printPacking(row) {
  return printOrder(row, {}, {packingSheet:true});
}
$('refresh').addEventListener('click',refresh);
$('packingLogout')?.addEventListener('click',()=>{snapshotEpoch++;metadataEpoch++;localMetadataCache.clear();sellerPhones.clear();printProgress=null;renderPrintProgress();});
$('batchPrint').addEventListener('click',printBatch);
$('batchStop').addEventListener('click',()=>{if(batchRun){batchRun.stop=true;renderBatch();}});
$('clearSelection').addEventListener('click',()=>{if(!busy&&!batchRun){checkedOrders.clear();renderBatch();}});
$('selectVisible').addEventListener('change',e=>{if(busy||batchRun)return;for(const row of filtered().filter(batchEligible)){if(e.target.checked)checkedOrders.add(row.key);else checkedOrders.delete(row.key);}renderBatch();});
$('orders').addEventListener('change',e=>{if(busy||batchRun||!e.target.dataset.check)return;const key=e.target.dataset.check;if(e.target.checked)checkedOrders.add(key);else checkedOrders.delete(key);renderBatch();});
// Keep the older installed helper usable until the packing PC is updated.
// Normalize its label, but never invoke its click handler automatically.
if(typeof MutationObserver!=='undefined')new MutationObserver(()=>{
  const fallback=$('shopeeDirectPrint');
  if(!fallback)return;
  const row=data.orders.find(r=>r.key===selected);
  const helpers=[...$('detail').querySelectorAll('button,a')].filter(el=>el!==fallback&&
    (el.dataset.youziLegacyShopee==='1'||/取得蝦皮貨運單/.test(el.textContent)&&/XP-420B/.test(el.textContent)));
  const modern=window.YouziShopeeBridge?.available();
  for(const el of helpers){
    el.dataset.youziLegacyShopee='1';
    const label=ShippingModel.documentActionLabel(row||{});
    if(el.textContent!==label)el.textContent=label;
    if(!el.hidden)el.hidden=true;
  }
  const hide=false;
  if(fallback.hidden!==hide)fallback.hidden=hide;
}).observe($('detail'),{childList:true,subtree:true,characterData:true});
window.addEventListener('youzi-shopee-helper-ready',()=>renderDetail());
$('documentDialog').addEventListener('close',()=>{releaseExternalDocument();window.YouziLocalPrint?.reset();});
$('channels').addEventListener('click',e=>{if(directPrintKey||batchRun)return;const b=e.target.closest('[data-channel]');if(b){activeChannel=b.dataset.channel;render();}});
$('logisticsTabs').addEventListener('click',e=>{if(directPrintKey||batchRun)return;const b=e.target.closest('[data-logistics]');if(b){activeLogistics=b.dataset.logistics;render();}});
$('orders').addEventListener('click',e=>{if(directPrintKey||batchRun)return;const b=e.target.closest('[data-key]');if(b){selected=b.dataset.key;render();}});
$('search').addEventListener('input',()=>{if(!directPrintKey&&!batchRun)render();});
$('workTabs').addEventListener('click',e=>{if(directPrintKey||batchRun)return;const b=e.target.closest('[data-work]');if(b){activeWork=b.dataset.work;render();}});
$('detail').addEventListener('click',e=>{
  const button=e.target.closest('[data-image]');
  if(!button)return;
  $('largeImage').src=button.dataset.image;
  $('largeImage').alt=button.dataset.title;
  $('imageTitle').textContent=button.dataset.title;
  $('imageDialog').showModal();
});
async function initializeWorkbench(){
  const own=++snapshotEpoch;
  return api('/api/orders').then(payload=>{
  if(own!==snapshotEpoch||busy||batchRun||(remote&&!window.ShippingTransport.loggedIn()))return;
  data=payload;
  if(!data.updated){data.orders=[];render();if(window.YouziMobilePicking?.active())notice('尚未取得訂單，請稍後更新清單。',true);else refresh();}
  else{render();notice(Object.values(data.errors).join(' '),!!Object.keys(data.errors).length);refreshLocalMetadata();}
}).catch(e=>{
  if(own!==snapshotEpoch)return;
  if(compactDesk())markHostDisconnected();
  notice(e.message,true);
});}
window.YouziMobilePicking?.onChange(render);
window.YouziDeskLayout?.onChange(()=>{
  if(!window.ShippingTransport?.loggedIn()||busy||batchRun)return;
  render();
});
if(remote)window.ShippingTransport.ready(initializeWorkbench);
else initializeWorkbench();
// Poll while this workbench is visible. Reading orders never creates shipments.
function markHostDisconnected(){
  // Selecting a different order must not restore a green light from the old snapshot.
  if(compactDesk())data={...data,agentOnline:false};
  window.YouziHealth?.update({...data,agentOnline:false});
}
let pollingSnapshot=false;
async function pollSnapshot(manual=false){
  if(pollingSnapshot||refreshingOrders||!canPaintSnapshot())return;
  // The host already refreshes platforms periodically. Each open browser only
  // reads the resulting snapshot; it must not enqueue another full refresh.
  const own=documentGeneration,prior=data,epoch=snapshotEpoch;
  const current=()=>!refreshingOrders&&canPaintSnapshot()&&own===documentGeneration&&prior===data&&epoch===snapshotEpoch;
  pollingSnapshot=true;
  try{
    const latest=await api('/api/orders');
    if(!current())return;
    const previousErrors=Object.values(prior.errors||{}).join(' ');
    data=latest;render();
    const errors=Object.values(data.errors).join(' ');
    if(manual||!$('notice').textContent||$('notice').textContent===previousErrors||
        (window.YouziMobilePicking?.active()&&data.updated))notice(errors,!!errors);
  }
  catch{if(current()){
    markHostDisconnected();
    if(manual||window.YouziMobilePicking?.active())notice('未能更新，請確認網路後再試。',true);
  }}
  finally{pollingSnapshot=false;}
}
// Both desktop entry points read the same host snapshot, regardless of login type.
setInterval(pollSnapshot,remote&&!window.YouziMobilePicking?.active()?15000:60000);
document.addEventListener?.('visibilitychange',()=>{if(!document.hidden&&remote)pollSnapshot();});







