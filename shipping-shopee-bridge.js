'use strict';
// The extension acquires official documents; this bridge never prints or logs in.
(function(){
  const namespace='youzi-shipping-helper',version=1;
  const pending=new Map();let connected=false,connecting=null,cancelEpoch=0;
  let lastProbe=0,canCreate=false,printPriority=false,needsLineUpdate=false;
  function showVersion(value){
    const status=document.getElementById('shopeeHelperStatus');
    if(!status)return;
    status.hidden=!value;
    const label=document.getElementById('shopeeHelperVersion');
    label.textContent=value;
    label.dataset.state=needsLineUpdate?'warning':'ready';
    document.getElementById('shopeeHelperUpdate').style.display=needsLineUpdate?'inline-flex':'none';
  }
  const fresh=()=>connected&&Date.now()-lastProbe>=0&&Date.now()-lastProbe<15000;
  const progress={checking_login:'正在連接這台電腦的 EasyStore 並讀取訂單…',reading_order:'正在核對蝦皮訂單及可用的出貨方式…',
    getting_document:'正在取得貨運單…',preparing_preview:'正在準備預覽…',waiting_document:'已確認出貨，正在等待平台提供貨運單；不會重複申請出貨。'};
  const errors={login_required:'本機 EasyStore 登入已失效，請由店主重新登入一次。',
    order_header:'EasyStore 訂單號碼或出貨狀態尚未載入，請先查看原訂單。',
    order_lines:'EasyStore 商品明細不完整，請查看原訂單的品名、數量、單價和小計。',
    order_recipient:'EasyStore 尚未顯示完整的蝦皮取貨資料，請先查看原訂單。',
    shipment_label_pending:'平台已確認出貨，但貨運單尚未備妥。稍後只需取回原單，不要再次申請出貨。',
    not_ready:'目前未能取得這筆貨運單，請稍後重新開啟；若持續發生，請到平台後台確認。',
    order_changed:'訂單內容或物流已變更，請讀取最新訂單後再核對。',
    unsupported:'副機取單助手需要更新，請依接續說明更新助手。'};
  // Map only known stages to messages. Do not
  // display arbitrary strings from the page or transmit the local diagnostics.
  function failureMessage(code,item){
    if(code!=='failed'&&errors[code])return errors[code];
    const stage=item.stage;
    if(stage==='preparing_preview')return '已取得貨運單，但本機列印助手無法處理檔案。請檢查列印助手並核對原單，勿重複出貨。';
    if(stage==='waiting_document'||stage==='getting_document'||item.confirmed)
      return '取回寄件單失敗。請先在蝦皮核對出貨狀態與原單，勿重複申請。';
    if(stage==='reading_order')return 'EasyStore 未完成出貨資料核對，請檢查訂單是否仍可安排出貨。';
    if(stage==='checking_login')return needsLineUpdate
      ?'取單助手 1.2.10 可能讀不到沒有官網連結的商品。請按上方「更新取單助手」並重新載入助手。'
      :'取單助手尚未讀到完整的 EasyStore 訂單，請先確認這台電腦能開啟原訂單。';
    return '蝦皮取單助手無法開始工作，請確認助手已啟用，且沒有其他取單作業進行中。';
  }
  function send(message){window.postMessage({namespace,version,direction:'desk',...message},location.origin);}
  function finish(id,error,value){
    const item=pending.get(id);if(!item)return;
    item.formElement?.remove();
    clearTimeout(item.timer);pending.delete(id);
    if(error)item.reject(error);else item.resolve(value);
  }
  function showShipmentForm(item,m){
    const dialog=document.getElementById('documentDialog');
    if((!item.direct&&!dialog?.open)||!['options','confirm'].includes(m.phase)||!Array.isArray(m.fields)||m.fields.length>10)return;
    const valid=m.fields.every(f=>f&&/^[a-z_0-9]{1,50}$/.test(f.id)&&typeof f.label==='string'&&f.label.length<=100&&
      (f.type==='text'&&typeof f.value==='string'&&f.value.length<=100||f.type==='select'&&Array.isArray(f.options)&&f.options.length>0&&f.options.length<=20&&f.options.every(o=>/^\d{1,3}$/.test(o.id)&&typeof o.label==='string'&&o.label.length<=180)));
    if(!valid)return;
    const renew=()=>{clearTimeout(item.timer);item.timer=setTimeout(()=>{send({type:'cancel',requestId:m.requestId});finish(m.requestId,Error('出貨結果尚未確認，請核對平台狀態；不會自動重送。'));},180000);};
    item.formSeen=true;renew();
    if(item.direct){
      const values={};let complete=true;
      for(const field of m.fields){
        const value=field.type==='select'
          ?field.options.some(option=>option.id===field.value)?field.value:field.options.length===1?field.options[0].id:''
          :field.value.trim();
        if(!value)complete=false;
        values[field.id]=value;
      }
      const signature=JSON.stringify([m.phase,values]);
      if(complete&&!item.choices.has(signature)){
        item.choices.add(signature);
        if(m.phase==='confirm')item.confirmed=true;
        send({type:'shipment-choice',requestId:m.requestId,phase:m.phase,values});
        item.onProgress?.('正在取得貨運單，請等待…');
        return;
      }
    }
    item.formElement?.remove();
    const form=document.createElement('form');form.dataset.shipmentRequest=m.requestId;
    const title=document.createElement('p');title.textContent=m.phase==='confirm'?'確認這筆新訂單的出貨資料；確認後會向蝦皮申請出貨並取回貨運單。':'選擇這筆新訂單的出貨方式。';form.append(title);
    for(const field of m.fields){
      const label=document.createElement('label');label.style.display='block';label.style.margin='12px 0';label.append(document.createTextNode(field.label+' '));
      const input=document.createElement(field.type==='select'?'select':'input');input.name=field.id;input.required=true;
      if(field.type==='select'){
        for(const option of field.options){const el=document.createElement('option');el.value=option.id;el.textContent=option.label;input.append(el);}
        if(typeof field.value==='string'&&field.options.some(option=>option.id===field.value))input.value=field.value;
      }
      else{input.type='text';input.maxLength=100;input.value=field.value;}
      label.append(input);form.append(label);
    }
    const button=document.createElement('button');button.type='submit';button.className='primary';button.textContent=m.phase==='confirm'?'確認出貨並取得貨運單':'繼續';form.append(button);
    form.addEventListener('submit',e=>{
      e.preventDefault();if(!pending.has(m.requestId)||(!item.direct&&!dialog.open)||button.disabled)return;
      const values={};for(const field of m.fields)values[field.id]=form.elements.namedItem(field.id).value;
      if(m.phase==='confirm')item.confirmed=true;
      button.disabled=true;send({type:'shipment-choice',requestId:m.requestId,phase:m.phase,values});
      renew();
      form.remove();item.formElement=null;
      const status=m.phase==='confirm'?'正在重新核對訂單，確認後申請出貨並取回貨運單…':'正在讀取出貨確認資料，尚未送出…';
      item.onProgress?.(status);
      const placeholder=document.getElementById('documentPlaceholder');
      if(placeholder)placeholder.textContent=status;
    });
    item.formElement=form;
    const target=item.direct?document.getElementById('directShipmentOptions'):(document.getElementById('documentSummary')||dialog);
    if(!target){send({type:'cancel',requestId:m.requestId});finish(m.requestId,Error('缺少出貨方式，請重新選取訂單後核對。'));return;}
    target.append(form);
    item.onProgress?.(m.phase==='confirm'?'等待你確認出貨；目前尚未送出。':'等待你選擇出貨方式；目前尚未送出。');
    const placeholder=document.getElementById('documentPlaceholder');
    if(placeholder){
      placeholder.hidden=false;
      placeholder.textContent=m.phase==='confirm'?'確認左側出貨資料後，才會申請出貨並顯示正式貨運單。':'請先在左側選擇出貨方式，尚未取得貨運單。';
    }
  }
  function request(type,row,onProgress,options={}){
    return new Promise((resolve,reject)=>{
      const requestId=crypto.randomUUID();
      const reprint=!!(row&&(options.reprint||row.handled||row.tracking||row.stage==='shipped'||row.canDownload));
      // Limit only the first read. With complete official defaults the helper
      // may enter final verification without ever opening a choice form.
      const initial=type!=='probe'&&!reprint&&printPriority;
      const timeout=()=>{
        send({type:'cancel',requestId});
        const error=Error(type==='probe'?'這台電腦的瀏覽器未連上蝦皮取單助手。請確認已啟用助手，並允許它在營運中心執行。':reprint?'平台未在時限內回傳原貨運單，請按「查看平台原單」核對。尚未送印。':'取單結果尚未確認，請讀取最新訂單核對；不會自動重送出貨。');
        if(type==='probe'){error.code='helper_unavailable';connected=false;showVersion('');}
        else if(initial&&!pending.get(requestId)?.formSeen){
          const item=pending.get(requestId);
          if(item&&(!item.stage||['reading_order','checking_login'].includes(item.stage)))
            error.message=failureMessage('failed',item)+' 已逾時，不會自動重送。';
        }
        finish(requestId,error);
      };
      const timer=setTimeout(timeout,type==='probe'?2000:reprint?30000:initial?25000:180000);
      pending.set(requestId,{resolve,reject,timer,timeout,initial,row,onProgress,type,direct:options.direct===true,reprint,choices:new Set()});
      send({type,requestId,...(row?{order:{key:row.key,orderNo:row.orderNo,externalId:row.externalId,
        tracking:row.tracking||'',mode:reprint?'reprint':'create'}}:{})});
    });
  }
  function decodePdf(value){
    if(typeof value!=='string'||value.length>21000000||!/^JVBERi0[A-Za-z0-9+/]*={0,2}$/.test(value))throw Error('取單助手沒有回傳有效 PDF。');
    const binary=atob(value);if(!binary.startsWith('%PDF-'))throw Error('貨運單格式不正確。');
    return Uint8Array.from(binary,c=>c.charCodeAt(0));
  }
  window.addEventListener('message',event=>{
    const m=event.data;
    if(event.source!==window||event.origin!==location.origin||!m||m.namespace!==namespace||m.version!==version||m.direction!=='helper')return;
    const item=pending.get(m.requestId);if(!item)return;
    if(item.type==='probe'){
      if(m.type!=='ready'||m.capabilities?.unifiedDocument!==true)return;
      const versionParts=String(m.helperVersion||'').match(/^1\.2\.(\d+)$/);
      canCreate=m.capabilities.createShipment===true;
      printPriority=canCreate&&!!versionParts&&Number(versionParts[1])>=10;
      needsLineUpdate=m.helperVersion==='1.2.10';
      showVersion(versionParts?versionParts[0]:'');
      connected=true;lastProbe=Date.now();finish(m.requestId,null,true);
      window.dispatchEvent(new Event('youzi-shopee-helper-ready'));return;
    }
    if(m.key!==item.row.key||m.orderNo!==item.row.orderNo)return;
    if(m.type==='shipment-form'){
      if(item.reprint){send({type:'cancel',requestId:m.requestId});finish(m.requestId,Error('平台未提供原貨運單，已停止補印。'));return;}
      showShipmentForm(item,m);return;
    }
    if(m.type==='progress'){
      if(!item.formElement&&progress[m.stage]){
        // 1.2.10+ emits reading_order on entering the form, then again for
        // verifyBeforeSubmission. Automatic choices send no form to this page.
        const verifying=m.stage==='reading_order'&&item.stage==='reading_order';
        item.stage=m.stage;
        if(item.initial&&!item.formSeen&&(verifying||['getting_document','preparing_preview','waiting_document'].includes(m.stage))){
          // A verified request could already be in flight. Never retry it or
          // interrupt it with the initial connection timeout.
          item.initial=false;clearTimeout(item.timer);item.timer=setTimeout(item.timeout,180000);
        }
        item.onProgress?.(verifying?'正在核對出貨狀態並取得貨運單，請勿重複送出。':progress[m.stage]);
        if(m.stage==='waiting_document'){
          const placeholder=document.getElementById('documentPlaceholder');
          if(placeholder)placeholder.textContent=progress[m.stage];
        }
      }
      return;
    }
    if(m.type==='error'){
      const existing=item.reprint||item.row.tracking||item.row.stage==='shipped'||item.row.canDownload;
      const message=m.code==='not_ready'&&existing
        ?'目前無法取回這筆已處理訂單的原貨運單。已處理不代表這台電腦已保存原單，請到 EasyStore／蝦皮後台確認是否仍可下載。'
        :failureMessage(m.code,item);
      finish(m.requestId,Error(message));return;
    }
    if(m.type!=='document')return;
    try{
      if(!m.tracking||(item.row.tracking&&m.tracking!==item.row.tracking))throw Error('貨運單物流號碼不一致，請更新訂單後重新核對。');
      if(typeof m.previewDataUrl!=='string'||m.previewDataUrl.length>12000000||!/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(m.previewDataUrl))throw Error('取單助手未提供有效預覽圖片。');
      finish(m.requestId,null,{pdf:decodePdf(m.pdfBase64),preview:m.previewDataUrl,tracking:m.tracking,
        ...(m.reprint===true?{reprint:true}:{}),...(m.alreadySubmitted===true?{alreadySubmitted:true}:{})});
    }catch(e){finish(m.requestId,e);}
  });
  function connect(){
    if(fresh())return Promise.resolve(true);
    if(!connecting)connecting=request('probe').finally(()=>{connecting=null;});
    return connecting;
  }
  function cancel(){
    cancelEpoch++;
    for(const [id,item] of pending){if(item.type==='probe')continue;send({type:'cancel',requestId:id});finish(id,Error('已關閉貨運單。'));}
  }
  window.YouziShopeeBridge={version,available:()=>connected,connect,cancel,
    prioritizesPrint:()=>fresh()&&printPriority,
    async canStartNew(){
      try{await connect();return canCreate;}catch{return false;}
    },
    async getDocument(row,onProgress,options={}){
      if(row.platform!=='EasyStore'||row.channel!=='蝦皮'||row.stale||['cancelled','review','partial'].includes(row.stage)||
        !/^\d+$/.test(String(row.externalId))||row.key!=='EasyStore:'+row.externalId)throw Error('此訂單需先更新並核對。');
      const own=cancelEpoch;
      await connect();if(own!==cancelEpoch)throw Error('已關閉貨運單。');
      return request('get-document',row,onProgress,options);
    }};
  // Discovery only. Loading the page can never acquire a label or create a shipment.
  connect().catch(()=>{});
})();

