(function (global) {
  'use strict';
  global.createRosterBindings = function ({invoke,session,week,roster,showQuick,current,escapeHtml:esc,toast}) {
    let request = 0, state, busy = false;
    const status = (count,limit) => count >= limit ? '已滿' : count ? '已綁定' : '未綁定';
    const label = (count,limit) => status(count,limit)+' '+count+'/'+limit;
    function paint() {
      document.querySelectorAll('#rosterList [data-student-action]').forEach(button => {
        const count = state?.counts?.get(button.dataset.studentAction);
        const ready = Number.isInteger(count);
        const text = ready ? label(count,state.limit) : state?.pending ? '讀取綁定中' : '查看綁定';
        button.textContent = ready ? status(count,state.limit) : state?.pending ? '讀取中' : '查看綁定';
        if (ready) {
          const tally = document.createElement('span');
          tally.className = 'teacher-binding-count';
          tally.textContent = ' '+count+'/'+state.limit;
          button.append(tally);
        }
        button.append(' ›');
        button.dataset.bound = ready ? count ? 'yes' : 'no' : '';
        const name = button.parentNode.querySelector('strong');
        if (!name.title) name.title = name.textContent;
        button.setAttribute('aria-label',name.title+'，'+text+'，管理綁定');
      });
    }
    function call(action,studentId,key) {
      return invoke('coursePortalTeacherData',{
        sessionToken:session(),studentBindings:true,weekStart:week(),
        ...(action ? {action,studentId,key:key||'',confirmed:action!=='detail'} : {})
      });
    }
    async function load(force=false) {
      const account=session(), start=week(), ids=JSON.stringify(roster().map(s=>s.id));
      if (!account || !roster().length) return;
      if (!force && state?.account===account && start===state.start && ids===state.ids &&
          (state.pending || Date.now()-state.time<30000)) return paint();
      const seq=++request;
      state={account,start,ids,pending:true};
      paint();
      try {
        const result=await call();
        if (seq!==request || account!==session() || week()!==start) return;
        state.limit=result.limit;
        state.counts=new Map(result.counts.map(row=>[String(row.id),row.count]));
        state.time=Date.now();
      } catch (_) {
        // Never report zero where the status is unknown.
      } finally {
        if (seq===request) {state.pending=false;paint();}
      }
    }
    const at = value=>new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',
      hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(value);
    const btn=(action,text,key='',style='')=>'<button type="button" class="'+style+'" data-binding="'+action+'" data-key="'+esc(key)+'">'+esc(text)+'</button>';
    function sheet(ctx,subtitle,html) {
      showQuick(ctx.student.name+' · 綁定管理',subtitle,'<div class="binding-sheet">'+html+'</div>',ctx);
    }
    function showInvite(ctx,result) {
      if (!/^[a-f0-9]{64}$/.test(result.raw)) throw new Error('請重新查看邀請狀態。');
      const name=ctx.student.name.replace(/\s+/g,' ').trim();
      const title='【柚子樂器】'+name+'的綁定邀請';
      const note='請於 '+at(result.expires)+' 前完成綁定。限用一次，請勿轉傳。';
      const link=new URL('student-binding-invite.html#'+result.raw,document.baseURI).href;
      // Share a single message so chat apps keep the student's name with the link.
      ctx.inviteText=[title,note,link].join('\n');
      sheet(ctx,'請核對姓名，個別傳給學生或家長',
        '<div><strong>'+esc(title)+'</strong><small>'+esc(note)+'</small></div>'+
        '<input id="bindingLink" aria-label="專屬邀請連結" readonly value="'+esc(link)+'">'+
        (navigator.share ? btn('share','分享姓名與連結','','primary') : '')+
        btn('copy','複製姓名與連結','',navigator.share?'':'primary')+
        '<p class="muted">關閉後如需再次分享，請重新產生連結。</p>'+btn('reload','返回綁定管理'));
    }
    function details(ctx) {
      const {limit,count,accounts,invites,readOnly}=ctx.detail;
      const rows=accounts.map(row=>'<div class="binding-row"><div><strong>'+esc(row.relation)+'</strong><small>'+esc(row.label)+'</small></div>'+
        (readOnly?'':btn('ask-remove','取消綁定',row.key,'danger'))+'</div>').join('');
      let html=rows || '<p>目前尚無綁定帳號。</p>';
      if (readOnly) {
        html+='<p class="muted">'+(session()==='readonly-preview'?'目前為唯讀檢視。授課老師登入後可邀請或取消綁定。':'此筆課程僅供查看，請洽門市協助綁定。')+'</p>';
      } else {
        if (count+invites.length<limit) html+=btn('invite','產生 LINE 綁定邀請','','primary');
        if (count>=limit) html+='<p>綁定人數已滿。如需更換，請先取消一個綁定。</p>';
        if (invites.length) html+='<strong>待使用的邀請</strong>'+invites.map((row,i)=>
          '<div class="binding-pending"><small>邀請 '+(i+1)+' · '+esc(at(row.expires))+' 到期</small><div class="binding-pair">'+
          (count<limit ? btn('ask-replace','重新產生',row.key) : '')+btn('ask-cancel','撤銷邀請',row.key)+'</div></div>').join('');
        if (count<limit) html+='<p class="muted">每位學生或家長各用一條連結，24 小時內有效，只能使用一次。請用自己的 LINE 個別傳送。</p>';
      }
      sheet(ctx,label(count,limit),html);
    }
    async function open(student) {
      if (!student) return;
      const ctx={type:'roster-bindings',student,account:session()};
      sheet(ctx,'正在查看綁定狀態…','');
      try {
        const result=await call('detail',student.id);
        if (current()!==ctx || session()!==ctx.account) return;
        if (!Array.isArray(result.accounts)) throw new Error('目前無法取得綁定資料。');
        ctx.detail=result;
        if (state?.account===ctx.account && state.counts) {
          state.counts.set(String(student.id),result.count);
          paint();
        }
        details(ctx);
      } catch(error) {
        if (current()===ctx) sheet(ctx,'無法讀取綁定','<p>'+esc(error.message)+'</p>'+btn('reload','重新讀取'));
      }
    }
    async function click(event,ctx) {
      const button=event.target.closest('[data-binding]');
      if (!button || busy || session()!==ctx.account) return;
      const {binding:action,key}=button.dataset;
      const student=ctx.student;
      if (action==='reload') return open(student);
      if (ctx.detail?.readOnly) return;
      if (action==='copy') {
        try {
          await navigator.clipboard.writeText(ctx.inviteText);
          if (current()===ctx) toast('已複製姓名與連結，請貼到對方的 LINE 聊天室');
        } catch (_) {
          if (current()!==ctx || session()!==ctx.account) return;
          const field=document.createElement('textarea');
          field.id='bindingLink';
          field.readOnly=true;
          field.rows=5;
          field.setAttribute('aria-label','姓名與邀請連結');
          field.value=ctx.inviteText;
          document.getElementById('bindingLink').replaceWith(field);
          field.focus();
          field.select();
          toast('請長按複製整則邀請');
        }
        return;
      }
      if (action==='share') {
        try {await navigator.share({text:ctx.inviteText});}
        catch(error) {if(error.name!=='AbortError')toast('請改用「複製姓名與連結」','error');}
        return;
      }
      if (action.startsWith('ask-')) {
        const op=action.slice(4);
        const account=ctx.detail.accounts.find(row=>row.key===key);
        const msg=op==='remove' ? '取消後，這個帳號將無法再進入「'+student.name+'」的課表。其他綁定帳號不受影響。' :
          '原來的連結將立即失效。'+(op==='replace'?'請將新連結傳給對方。':'');
        const verb={remove:'取消綁定',replace:'重新產生',cancel:'撤銷邀請'}[op];
        sheet(ctx,'確定要'+verb+'嗎？',(account?'<strong>'+esc(account.relation+' · '+account.label)+'</strong>':'')+
          '<p>'+esc(msg)+'</p><div class="binding-pair">'+btn('reload','返回')+btn(op,'確定'+verb,key,'danger')+'</div>');
        return;
      }
      if (!['remove','replace','cancel','invite'].includes(action)) return;
      busy=true;
      button.disabled=true;
      try {
        const result=await call(action,student.id,key);
        if (ctx.account!==session()) return;
        if (action==='remove') load(true);
        if (current()!==ctx) return;
        if (action==='invite'||action==='replace') {
          showInvite(ctx,result);
        } else {
          toast(action==='remove'?'已取消這個帳號的綁定':'已撤銷邀請');
          await open(student);
        }
      } catch(error) {
        if(current()===ctx) sheet(ctx,'請確認目前狀態','<p>'+esc(error.message)+'</p>'+btn('reload','重新查看綁定'));
      } finally {busy=false;button.disabled=false;}
    }
    return {open,load,click};
  };
})(window);
