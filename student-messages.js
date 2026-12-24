(function(global){
  'use strict';
  const call = data => global.CoursePortal.call('coursePortalStudentMessages',data);
  const node = (tag,cls,text) => {
    const e=document.createElement(tag);
    if(cls) e.className=cls;
    if(text) e.textContent=text;
    return e;
  };
  const date = new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const stamp = value => {
    const t=node('time','msg-muted',date.format(value));
    t.dateTime=new Date(value).toISOString();
    return t;
  };
  function showStatus(el,text,error=false) {
    el.textContent=text;
    el.classList.toggle('msg-error',error);
  }
  function problem(e) {
    return /[\u3400-\u9fff]/.test(e?.message||'') ? e.message : '暫時無法連線，請稍後再試。';
  }
  const requestKey=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  const imageIdPattern=/^[a-f0-9]{64}$/;
  function preview(button,src) {
    const dialog=node('dialog','msg-viewer'),picture=node('img'),close=node('button','','關閉');
    picture.src=src;
    picture.alt=button.getAttribute('aria-label');
    close.type='button';
    dialog.setAttribute('aria-label',picture.alt);
    dialog.append(picture,close);
    button.closest('.yz-messages').append(dialog);
    close.onclick=()=>dialog.close();
    dialog.onclick=e=>{if(e.target===dialog)dialog.close();};
    dialog.onclose=()=>dialog.remove();
    dialog.showModal();
    return dialog;
  }
  function attachedImages(item,context) {
    const grid=node('div','msg-grid');
    const read=async button=>{
      if(!button.isConnected||button.disabled)return;
      button.disabled=true;
      button.textContent='讀取中…';
      try{
        const result=await call({...context,action:'image',id:item.id,imageId:button.dataset.imageId});
        if(!button.isConnected)return;
        if(!/^data:image\/jpeg;base64,/.test(result.image))throw Error();
        const img=node('img');
        img.alt='';
        img.src=result.image;
        await img.decode();
        button.replaceChildren(img);
        button.setAttribute('aria-label',button.dataset.label);
        button.onclick=()=>preview(button,img.src);
      }catch(_){
        button.textContent='重新讀取';
        button.setAttribute('aria-label','重新讀取'+button.dataset.label);
        button.onclick=()=>read(button);
      }finally{button.disabled=false;}
    };
    const queue=[];
    let reading=0;
    function advance(){
      while(queue.length&&reading<2){
        reading++;
        read(queue.shift()).finally(()=>{reading--;advance();});
      }
    }
    const observe='IntersectionObserver' in global?new IntersectionObserver(entries=>{
      for(const entry of entries)if(entry.isIntersecting){
        observe.unobserve(entry.target);
        entry.target.disabled=false;
        queue.push(entry.target);
      }
      advance();
    },{rootMargin:'120px'}):null;
    grid.dispose=()=>{observe?.disconnect();queue.length=0;};
    item.imageIds.forEach((id,i)=>{
      const b=node('button','msg-photo','查看圖片');
      b.type='button';
      b.dataset.imageId=id;
      b.dataset.label='留言圖片 '+(i+1);
      b.setAttribute('aria-label',b.dataset.label);
      grid.append(b);
      if(observe){observe.observe(b);b.disabled=true;}
      else b.onclick=()=>read(b);
    });
    return grid;
  }
  // Decode one image at a time. Drawing the oriented image on a fresh surface
  // strips metadata and preserves transparency as white when exporting JPEG.
  async function preparePhoto(file){
    const img=new Image(),canvas=document.createElement('canvas');
    const url=URL.createObjectURL(file);
    try{
      img.src=url;
      await img.decode();
      const size=Math.max(img.naturalWidth,img.naturalHeight);
      const draw=length=>{
        const scale=Math.min(1,length/size);
        canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
        canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='#fff';
        ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
      };
      for(const [length,quality] of [[2560,0.91],[2240,0.85],[1800,0.8],[1400,0.75],[1000,0.7]]){
        draw(length);
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
        if(blob?.type==='image/jpeg'&&blob.size>0&&blob.size<=1800000){
          draw(280);
          return {blob,thumbnail:canvas.toDataURL('image/jpeg',0.85)};
        }
      }
      throw Error('無法讀取圖片。');
    }finally{
      URL.revokeObjectURL(url);
      img.src='';
      canvas.width=canvas.height=0;
    }
  }
  function dataUrl(blob){
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result);
      reader.onerror=reader.onabort=()=>reject(Error('請重新加入圖片。'));
      reader.readAsDataURL(blob);
    });
  }
  function render(item,admin,context) {
    const card=node('article','msg-card');
    const title=node('div','msg-row');
    title.append(node('strong','',item.topic),node('span','msg-badge '+item.status,item.reply?'已回覆':'待回覆'));
    card.append(title);
    if (admin) {
      card.append(node('h2','',item.studentName+' · '+item.relationship),
        node('div','msg-muted','留言人　'+item.sender+' · 帳號代碼 '+item.accountCode));
    }
    card.append(stamp(item.sentAt));
    if(item.body)card.append(node('p','msg-body',item.body));
    if(item.imageIds?.length)card.append(attachedImages(item,admin?{admin:true}:context));
    if (item.reply) {
      const answer=node('div','msg-answer');
      answer.append(node('b','','柚子樂器回覆'),node('p','msg-body',item.reply),stamp(item.repliedAt));
      card.append(answer);
    }
    return card;
  }
  function history(root,read,draw,empty) {
    const list=root.querySelector('.msg-list'),progress=root.querySelector('.msg-progress');
    const more=root.querySelector('.msg-more'),refresh=root.querySelector('.msg-refresh');
    let next='',version=0;
    function emptyList(){
      for(const grid of list.querySelectorAll('.msg-grid'))grid.dispose();
      list.replaceChildren();
    }
    function clear() {
      ++version;
      next='';
      emptyList();
      progress.textContent='';
      more.hidden=true;
      refresh.disabled=false;
    }
    async function load(append=false) {
      const v=++version;
      refresh.disabled=true;
      more.hidden=true;
      showStatus(progress,'正在讀取留言…');
      try {
        const result=await read(append?next:'');
        if(v!==version)return;
        const items=result.items.map(draw);
        if(!append)emptyList();
        list.append(...items);
        next=result.next;
        showStatus(progress,list.childElementCount?'':empty());
        return result;
      } catch(error) {
        if(v===version)showStatus(progress,problem(error)+' 可按「重新整理」再試。',true);
      } finally {
        if(v===version){refresh.disabled=false;more.hidden=!next;}
      }
    }
    return {load,clear,refresh,more};
  }

  function student() {
    const root=document.querySelector('[data-panel=messages]');
    const form=root.querySelector('form'),input=form.elements.body,submit=form.querySelector('[type=submit]');
    const identity=root.querySelector('#messageSender'),result=root.querySelector('#messageResult');
    const count=root.querySelector('#messageLength'),hint=root.querySelector('#messageHint');
    const files=root.querySelector('#messageFiles'),pick=root.querySelector('#messagePick');
    const photos=root.querySelector('#messagePhotos'),grid=root.querySelector('#messagePreviews');
    const defaultHint=hint.textContent,defaultPhotos=photos.textContent;
    const jump=root.querySelector('#messageJump');
    jump.onclick=()=>root.querySelector('.msg-history').scrollIntoView({block:'start'});
    let context=null,attempt=null,pickerOwner=null,sending=false,ready=false;
    let attachments=[],preparing=Promise.resolve();
    const log=history(root,cursor=>call({...context,action:'mine',cursor}),
      item=>render(item,false,context),()=> '目前還沒有留言。');
    function sync(){
      const waiting=attachments.some(a=>!a.blob&&!a.failed);
      const failed=attachments.some(a=>a.failed);
      photos.textContent=!attachments.length?defaultPhotos:failed?'請移除無法讀取的圖片':waiting?'正在處理圖片…':'已加入 '+attachments.length+' 張';
      photos.classList.toggle('msg-error',failed);
      for(const control of form.elements)control.disabled=sending;
      pick.disabled=!context||sending;
      submit.disabled=sending||!ready||waiting||failed;
      submit.textContent=sending?'送出中…':'送出留言';
    }
    function clearForm() {
      attempt=null;
      attachments=[];
      root.querySelector('.msg-viewer')?.close();
      grid.replaceChildren();
      form.reset();
      count.textContent='0 / 1000';
      input.rows=4;
    }
    function reset() {
      context=null;
      ready=sending=false;
      log.clear();
      jump.hidden=true;
      clearForm();
      sync();
      hint.textContent=defaultHint;
      identity.textContent='正在確認留言帳號…';
      showStatus(result,'');
    }
    async function load(append=false) {
      if (!context) return;
      const who=context,rows=await log.load(append);
      if(!rows||context!==who)return;
      if (!append)jump.hidden=!rows.items.length;
      identity.textContent='留言人　'+rows.sender+'（'+rows.relationship+'）';
      hint.textContent='留言及圖片會傳到門市主管的 LINE，請勿提供密碼或驗證碼。'+
        (rows.notify==='line'?'您可直接在 LINE 閱讀門市的回覆。':rows.notify?'回覆時會用 Email 通知您。':'可在下方查看回覆。');
      ready=true;
      sync();
    }
    function open(studentId,sessionToken) {
      if (!context || context.studentId!==studentId || context.sessionToken!==sessionToken) {
        reset();
        context={studentId,sessionToken};
        const params=new URLSearchParams(location.search), code=params.get('stopped');
        if (params.get('studentId')===studentId && /^[0-9a-f]{14}$/.test(code||'')) {
          input.value='【停課繳費 '+code+'】\n轉帳日期與時間：\n金額：\n轉出帳號末五碼：';
          count.textContent=input.value.length+' / 1000';
          input.rows=6;
          context.report=code;
        }
        sync();
      }
      if(!sending)load();
    }
    function addFiles(incoming) {
      const who=context;
      if(!who||sending)return;
      for(const file of incoming){
        const entry={uploadId:requestKey()};
        attachments.push(entry);
        const tile=node('div','msg-tile'),view=node('button','msg-photo','處理中…');
        const remove=node('button','msg-remove');
        remove.type=view.type='button';
        const alt=file.name||'截圖';
        remove.setAttribute('aria-label','移除 '+alt);
        remove.append(node('span','','×'));
        view.setAttribute('aria-label','預覽 '+alt);
        tile.append(view,remove);
        grid.append(tile);
        remove.onclick=()=>{
          if(sending||context!==who)return;
          tile.remove();
          attachments=attachments.filter(a=>a!==entry);
          sync();
        };
        preparing=preparing.then(async()=>{
          if(context!==who||!tile.isConnected)return;
          try{
            const {blob,thumbnail}=await preparePhoto(file);
            if(context!==who||!tile.isConnected)return;
            entry.blob=blob;
            const img=node('img');
            img.src=thumbnail;
            img.alt='';
            view.replaceChildren(img);
            view.onclick=()=>{
              const url=URL.createObjectURL(blob);
              const dialog=preview(view,url);
              dialog.addEventListener('close',()=>URL.revokeObjectURL(url),{once:true});
            };
          }catch(_){
            entry.failed=true;
            view.classList.add('msg-file-error');
            view.textContent='無法讀取';
          }
          if(context===who)sync();
        });
      }
      sync();
    }
    pick.onclick=()=>{pickerOwner=context;files.click();};
    files.onchange=()=>{
      if(!pickerOwner||pickerOwner===context)addFiles(Array.from(files.files));
      pickerOwner=null;
      files.value='';
    };
    document.addEventListener('paste',event=>{
      if(!root.getClientRects().length||!context||sending||
          !(event.target===document.body||form.contains(event.target)))return;
      const images=Array.from(event.clipboardData?.files||[]).filter(file=>file.type.startsWith('image/'));
      if(images.length){event.preventDefault();addFiles(images);}
    });
    log.refresh.onclick=()=>load();
    log.more.onclick=()=>load(true);
    form.oninput=()=>showStatus(result,'');
    input.oninput=()=>{count.textContent=input.value.length+' / 1000';};
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(!context||sending||submit.disabled)return;
      const who=context,body=input.value.trim();
      if(!body&&!attachments.length){showStatus(result,'請輸入留言或加入圖片。',true);return;}
      const report=who.report&&body.startsWith('【停課繳費 '+who.report+'】');
      const topic=report?'學費與繳款':'留言';
      if(report&&(!/轉帳日期與時間：[ \t]*\S/.test(body)||!/金額：[ \t]*[0-9]/.test(body)||!/轉出帳號末五碼：[ \t]*\d{5}[ \t]*$/m.test(body))) {
        showStatus(result,'請確認轉帳日期與時間、金額及帳號末五碼。請勿提供完整帳號。',true);return;
      }
      const keys=attachments.map(a=>a.uploadId).join(',');
      if(!attempt||attempt.body!==body||attempt.keys!==keys)attempt={body,keys,requestId:requestKey()};
      sending=true;
      sync();
      showStatus(result,'');
      try {
        for(const [i,entry] of attachments.entries()){
          if(entry.id)continue;
          const image=await dataUrl(entry.blob);
          if(context!==who)return;
          submit.textContent='上傳圖片 '+(i+1)+' / '+attachments.length;
          const {id}=await call({...who,action:'upload',uploadId:entry.uploadId,image});
          if(context!==who)return;
          if(!imageIdPattern.test(id))throw Error('圖片上傳失敗，請再試一次。');
          entry.id=id;
        }
        submit.textContent='送出中…';
        await call({...who,action:'send',body,topic,requestId:attempt.requestId,imageIds:attachments.map(a=>a.id)});
        if(context!==who)return;
        clearForm();
        showStatus(result,'已送出留言。您可以在下方查看回覆。');
        load();
      } catch(error) {
        if(context===who)showStatus(result,problem(error)+' 留言內容已保留。',true);
      } finally {
        if(context===who){sending=false;sync();}
      }
    });
    return {reset,open};
  }

  function manager() {
    const root=document.querySelector('.msg-admin main'),result=root.querySelector('.msg-result');
    const filters=[...root.querySelectorAll('[data-status]')];
    const requested=new URLSearchParams(location.search).get('id');
    let selected=imageIdPattern.test(requested)?requested:'';
    let status='pending';
    if(selected)filters.forEach(b=>b.setAttribute('aria-pressed','false'));
    const drafts=new Map();
    const log=history(root,async cursor=>{
      const id=selected,scope=status;
      const next='student-messages-admin.html'+(id?'?id='+id:'');
      await global.YZManagerAuth.requireManager({next});
      if(id){
        const {item}=await call({action:'detail',id});
        if(item?.id!==id)throw Error('找不到這則留言。');
        return {items:[item],next:''};
      }
      return call({action:'inbox',status:scope,cursor});
    },draw,()=>status==='pending'?'目前沒有待回覆的留言。':'目前沒有已回覆的留言。');
    function draw(item) {
      const card=render(item,true);
      if(item.reply)return card;
      const form=node('form','msg-response');
      const label=node('label','','回覆留言'),input=node('textarea');
      input.rows=3;
      input.maxLength=1000;
      input.required=true;
      input.placeholder='輸入給留言人的回覆';
      input.value=drafts.get(item.id)||'';
      input.oninput=()=>drafts.set(item.id,input.value);
      label.append(input);
      const submit=node('button','msg-primary',item.notify?'回覆並通知留言人':'送出回覆');
      submit.type='submit';
      const error=node('p','msg-result msg-error');
      error.setAttribute('role','alert');
      const replyHint=item.notify==='line'?'回覆全文會傳到留言人的 LINE，並附上再次留言的連結。':
        item.notify?'回覆會顯示在留言人的入口，並透過 Email 通知對方查看。':'回覆會顯示在原留言帳號的「留言給柚子」。';
      form.append(label,node('p','msg-muted',replyHint),submit,error);
      card.append(form);
      form.onsubmit=async event=>{
        event.preventDefault();
        const reply=input.value.trim();
        if(!reply){error.textContent='請填寫回覆內容。';return;}
        if(submit.disabled)return;
        error.textContent='';
        submit.disabled=input.disabled=true;
        submit.textContent='送出中…';
        try {
          const {queued}=await call({action:'reply',id:item.id,reply});
          drafts.delete(item.id);
          if(!card.isConnected)return;
          showStatus(result,queued?'已回覆，通知已排入發送。':'已回覆，留言人可在入口查看。');
          card.querySelector('.msg-grid')?.dispose();
          card.remove();
          await log.load();
          result.scrollIntoView({block:'nearest'});
        } catch(e) {
          error.textContent=problem(e);
          submit.disabled=input.disabled=false;
          submit.textContent=item.notify?'回覆並通知留言人':'送出回覆';
        }
      };
      return card;
    }
    filters.forEach(button=>button.onclick=()=>{
      if(selected){
        selected='';
        window.history.replaceState(null,'',location.pathname);
      }
      status=button.dataset.status;
      filters.forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
      showStatus(result,'');
      log.clear();
      log.load();
    });
    log.refresh.onclick=()=>log.load();
    log.more.onclick=()=>log.load(true);
    window.addEventListener('pagehide',()=>{root.querySelector('.msg-viewer')?.close();drafts.clear();log.clear();});
    window.addEventListener('pageshow',e=>{if(e.persisted)log.load();});
    log.load();
  }
  global.StudentMessages={student,manager};
})(window);
