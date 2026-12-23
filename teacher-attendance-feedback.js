(function(global){
  'use strict';
  const node=(tag,text,cls)=>{
    const el=document.createElement(tag);
    if(text)el.textContent=text;
    if(cls)el.className=cls;
    return el;
  };
  function button(text,action,primary=false){
    const b=node('button',text,'btn'+(primary?' primary':''));
    b.type='button';
    b.dataset.feedbackAction=action;
    return b;
  }
  function mount(host,{api,active,visible,locate,target,resize}){
    let rows=[],loaded=false,stale=false,busy=false,prompt='',reading=0,disposed=false,lastRead=0;
    let focusId=target,expanded=true,historyOpen=false,feedbackMessage='',errorMessage='';
    const current=()=>!disposed && active();
    function draw(){
      if(!current())return;
      host.replaceChildren();
      host.hidden=!rows.length && !errorMessage && !feedbackMessage && !focusId;
      resize();
      if(host.hidden)return;
      const open=rows.filter(r=>r.status!=='resolved');
      const completed=rows.filter(r=>r.status==='resolved');
      const section=node('details');
      section.open=expanded;
      section.ontoggle=()=>{if(section.isConnected){expanded=section.open;resize();}};
      const head=node('summary','家長簽到回報','tf-title');
      head.append(node('span',open.length?'待處理 '+open.length+' 筆':'已處理 '+completed.length+' 筆'));
      section.append(head);
      const top=node('div','','tf-bar');
      top.append(node('span','請先核對學生、日期與時段。'),button('重新整理','reload'));
      section.append(top);
      const message=node('p',errorMessage||feedbackMessage,errorMessage?'tf-warning':'tf-info');
      message.setAttribute('role',errorMessage?'alert':'status');
      if(message.textContent)section.append(message);
      const resolved=node('details','','tf-completed');
      resolved.open=historyOpen;
      resolved.ontoggle=()=>{if(resolved.isConnected){historyOpen=resolved.open;resize();}};
      resolved.append(node('summary','已處理（'+completed.length+'）'));
      let targetCard=null;
      for(const row of rows){
        const card=node('article','','tf-card tf-'+row.status);
        card.dataset.feedbackId=row.id;
        const status={pending:'待老師核對',reviewing:'等待主管審核',resolved:'已處理'}[row.status];
        const heading=node('header');
        heading.append(node('strong',row.studentName+' · '+row.subjectName),node('span',status));
        card.append(heading,node('div',row.date.replaceAll('-','/')+'　'+row.startTime+'–'+row.endTime,'tf-when'));
        const comparisons=node('dl');
        comparisons.append(node('dt','系統紀錄'),node('dd',row.attended?'已簽到':'已取消簽到'),
          node('dt','家長回報'),node('dd',row.answer==='present'?'有上課':'沒有上課'));
        card.append(comparisons);
        if(row.reportedAtText)card.append(node('small','回報時間　'+row.reportedAtText));
        if(row.resultText)card.append(node('p',row.resultText,'tf-info'));
        if(row.status==='reviewing')card.append(node('p','取消簽到申請審核中，請等待主管處理。'));
        if(row.status==='pending'&&!stale){
          if(prompt===row.id){
            const confirm=node('div','','tf-confirm');
            confirm.append(node('strong','確定維持原紀錄嗎？'),
              node('p','將保留「'+(row.attended?'已簽到':'已取消簽到')+'」，結案並通知家長。這個動作不會更改簽到或堂數。'),
              button(busy?'正在送出…':'確認原紀錄正確，通知家長','confirm',true),button('返回核對','cancel'));
            card.append(confirm);
          }else{
            const actions=node('div','','tf-actions');
            actions.append(button('前往當日課表核對','locate',true),button('原紀錄正確','ask'));
            card.append(actions);
          }
        }
        (row.status==='resolved'?resolved:section).append(card);
        if(focusId===row.id){
          targetCard=card;
          if(row.status==='resolved')resolved.open=historyOpen=true;
        }
      }
      if(completed.length)section.append(resolved);
      if(focusId&&loaded&&!targetCard&&!errorMessage)section.append(node('p','未查到這則回報，請確認登入的老師帳號。','tf-warning'));
      host.append(section);
      for(const b of section.querySelectorAll('button'))b.disabled=busy;
      if(focusId&&(loaded||errorMessage)){
        section.open=expanded=true;
        const el=errorMessage?message:targetCard||head;
        if(!errorMessage)focusId='';
        el.tabIndex=-1;
        requestAnimationFrame(()=>{
          if(!current()||!visible()||!el.isConnected)return;
          el.focus({preventScroll:true});
          el.scrollIntoView({block:'nearest'});
          resize();
        });
      }
    }
    async function refresh(force=false){
      if(!current()||busy||!visible()||(!force&&(prompt||reading||Date.now()-lastRead<5000)))return;
      const seq=++readingVersion;
      reading=seq;
      try{
        const result=await api({action:'list',...(target?{id:target}:{})});
        if(!current()||seq!==readingVersion)return;
        if(result.enabled!==true){
          rows=[];prompt=feedbackMessage=errorMessage=focusId='';draw();return;
        }
        if(!Array.isArray(result.rows))throw Error();
        const changed=!loaded||stale||errorMessage||focusId||prompt||JSON.stringify(rows)!==JSON.stringify(result.rows);
        rows=result.rows;
        prompt=errorMessage=feedbackMessage='';
        loaded=true;stale=false;lastRead=Date.now();
        if(changed)draw();
      }catch(_){
        if(!current()||seq!==readingVersion)return;
        stale=true;prompt='';errorMessage='回報更新失敗，請重新整理後再處理。';
        draw();
      }finally{if(seq===reading)reading=0;}
    }
    let readingVersion=0;
    async function click(event){
      const b=event.target.closest('button[data-feedback-action]');
      if(!current()||busy||!visible()||!b||!host.contains(b))return;
      const action=b.dataset.feedbackAction;
      if(action==='reload')return refresh(true);
      const row=rows.find(item=>item.id===b.closest('[data-feedback-id]')?.dataset.feedbackId);
      if(!row||row.status!=='pending'||stale)return;
      reading=0;++readingVersion;
      errorMessage=feedbackMessage='';
      if(action==='ask'||action==='cancel'){
        prompt=action==='ask'?row.id:'';
        draw();
        const card=[...host.querySelectorAll('article')].find(el=>el.dataset.feedbackId===row.id);
        card?.querySelector(prompt?'[data-feedback-action=cancel]':'[data-feedback-action=ask]')?.focus();
        return;
      }
      if(action==='confirm'&&prompt!==row.id)return;
      busy=true;
      draw();
      try{
        if(action==='locate'){
          await locate(row);
        }else if(action==='confirm'){
          const result=await api({action:'confirm',id:row.id,version:row.version});
          if(!current())return;
          if(!result.ok||result.row?.id!==row.id||result.row.status!=='resolved')throw Error();
          rows=rows.map(r=>r.id===row.id?result.row:r);
          prompt='';
          feedbackMessage='已確認原紀錄正確。';
          focusId=row.id;
          lastRead=Date.now();
        }
      }catch(e){
        if(!current())return;
        if(action==='confirm'){
          stale=true;prompt='';
          errorMessage='無法確認送出結果。請先重新整理，查看最新狀態。';
        }else errorMessage=e.message||'無法定位課程，請重新整理。';
        focusId=row.id;
      }finally{
        busy=false;
        if(current())draw();
      }
    }
    host.addEventListener('click',click);
    const timer=global.setInterval(()=>refresh(),60000);
    refresh();
    return {
      refresh,
      destroy(){
        disposed=true;
        global.clearInterval(timer);
        host.removeEventListener('click',click);
        host.hidden=true;
        host.replaceChildren();
        resize();
      }
    };
  }
  global.TeacherAttendanceFeedback=Object.freeze({mount});
})(window);
