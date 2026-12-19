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
  function render(item,admin) {
    const card=node('article','msg-card');
    const title=node('div','msg-row');
    title.append(node('strong','',item.topic),node('span','msg-badge '+item.status,item.reply?'已回覆':'待回覆'));
    card.append(title);
    if (admin) {
      card.append(node('h2','',item.studentName+' · '+item.relationship),
        node('div','msg-muted','留言人　'+item.sender+' · 帳號代碼 '+item.accountCode));
    }
    card.append(stamp(item.sentAt),node('p','msg-body',item.body));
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
    function clear() {
      ++version;
      next='';
      list.replaceChildren();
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
        if(!append)list.replaceChildren();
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
    const defaultHint=hint.textContent;
    const jump=root.querySelector('#messageJump');
    jump.onclick=()=>root.querySelector('.msg-history').scrollIntoView({block:'start'});
    let context=null,attempt=null,sending=false;
    const log=history(root,cursor=>call({...context,action:'mine',cursor}),
      item=>render(item,false),()=> '目前還沒有留言。');
    function clearForm() {
      attempt=null;
      form.reset();
      count.textContent='0 / 1000';
    }
    function reset() {
      context=null;
      sending=false;
      log.clear();
      jump.hidden=true;
      clearForm();
      setBusy(false);
      submit.disabled=true;
      hint.textContent=defaultHint;
      identity.textContent='正在確認留言帳號…';
      showStatus(result,'');
    }
    function setBusy(busy) {
      sending=busy;
      for(const control of form.elements)control.disabled=busy;
      submit.textContent=busy?'送出中…':'送出留言';
    }
    async function load(append=false) {
      if (!context) return;
      const rows=await log.load(append);
      if(!rows)return;
      if (!append)jump.hidden=!rows.items.length;
      identity.textContent='留言人　'+rows.sender+'（'+rows.relationship+'）';
      hint.textContent='門市人員會在這裡回覆您。'+(rows.notify?'回覆時會用 '+(rows.notify==='line'?'LINE':'Email')+' 通知您。':'')+'請勿填寫密碼或驗證碼。';
      if(!sending)submit.disabled=false;
    }
    function open(studentId,sessionToken) {
      if (!context || context.studentId!==studentId || context.sessionToken!==sessionToken) {
        reset();

        context={studentId,sessionToken};
        const params=new URLSearchParams(location.search), code=params.get('stopped');
        if (params.get('studentId')===studentId && /^[0-9a-f]{14}$/.test(code||'')) {
          form.elements.topic.value='學費與繳款';
          input.value='【停課繳費 '+code+'】\n轉帳日期與時間：\n金額：\n轉出帳號末五碼：';
          count.textContent=input.value.length+' / 1000';
          input.rows=6;
          context.report=code;
        }
      }
      if(!sending)load();
    }
    log.refresh.onclick=()=>load();
    log.more.onclick=()=>load(true);
    form.oninput=()=>showStatus(result,'');
    input.oninput=()=>{count.textContent=input.value.length+' / 1000';};
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(!context || sending || submit.disabled)return;
      const who=context,body=input.value.trim(),topic=form.elements.topic.value;
      if(!body || !topic) {showStatus(result,'請選擇問題類別並填寫問題描述。',true);return;}
      if(who.report && body.startsWith('【停課繳費 '+who.report+'】') &&
         (topic!=='學費與繳款'|| !/轉帳日期與時間：[ \t]*\S/.test(body) || !/金額：[ \t]*[0-9]/.test(body) || !/轉出帳號末五碼：[ \t]*\d{5}[ \t]*$/m.test(body))) {
        showStatus(result,'請確認學費與繳款類別、轉帳日期與時間、金額及帳號末五碼。請勿提供完整帳號。',true);return;
      }
      if (!attempt || attempt.body!==body || attempt.topic!==topic) {
        const requestId=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
        attempt={body,topic,requestId};
      }
      setBusy(true);
      showStatus(result,'');
      try {
        await call({...who,action:'send',...attempt});
        if(context!==who)return;
        clearForm();
        showStatus(result,'已送出留言。您可以在下方查看回覆。');
        load();
      } catch(error) {
        if(context===who)showStatus(result,problem(error)+' 留言內容已保留。',true);
      } finally {
        if(context===who)setBusy(false);
      }
    });
    return {reset,open};
  }

  function manager() {
    const root=document.querySelector('.msg-admin main'),result=root.querySelector('.msg-result');
    const filters=[...root.querySelectorAll('[data-status]')];
    let status='pending';
    const drafts=new Map();
    const log=history(root,async cursor=>{
      await global.YZManagerAuth.requireManager({next:'student-messages-admin.html'});
      return call({action:'inbox',status,cursor});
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
      form.append(label,node('p','msg-muted',item.notify?'回覆會顯示在留言人的入口，並透過 '+(item.notify==='line'?'LINE':'Email')+' 通知對方查看。':'回覆會顯示在原留言帳號的「留言給柚子」。'),submit,error);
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
      status=button.dataset.status;
      filters.forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
      showStatus(result,'');
      log.clear();
      log.load();
    });
    log.refresh.onclick=()=>log.load();
    log.more.onclick=()=>log.load(true);
    window.addEventListener('pagehide',()=>{drafts.clear();log.clear();});
    window.addEventListener('pageshow',e=>{if(e.persisted)log.load();});
    log.load();
  }
  global.StudentMessages={student,manager};
})(window);
