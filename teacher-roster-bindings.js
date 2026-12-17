(function (global) {
  'use strict';
  global.createRosterBindings = function ({invoke,session,week,roster,showQuick,current,escapeHtml:esc,toast}) {
    let request = 0, state, busy = false;
    const status = count => count ? '已綁定' : '未綁定';
    const label = (count,limit) => status(count,limit)+' '+count+'/'+limit;
    function paint() {
      const inbox=document.getElementById('bindingInbox');
      if(inbox){
        inbox.replaceChildren();
        for(const student of roster().filter(r=>state?.waiting?.has(String(r.id)))){
          const link=document.createElement('button');
          link.className='btn soft';
          link.type='button';
          link.textContent='待處理 · '+student.name+' 的綁定申請';
          link.onclick=()=>open(student);
          inbox.append(link);
        }
        inbox.hidden=!inbox.childElementCount;
      }
      document.querySelectorAll('#rosterList [data-student-action]').forEach(button => {
        const count = state?.counts?.get(button.dataset.studentAction);
        const ready = Number.isInteger(count);
        const waiting=state?.waiting?.has(button.dataset.studentAction);
        const text = ready ? label(count,state.limit) : state?.pending ? '讀取中' : '查看帳號';
        const title=document.createElement('span');
        title.textContent='上課證查看權限';
        const line=document.createElement('span');
        line.className='teacher-access-status';
        line.textContent=ready ? status(count) : text;
        if(ready){
          const tally=document.createElement('span');
          tally.className='teacher-binding-count';
          tally.textContent=' '+count+'/'+state.limit;
          line.append(tally);
        }
        line.append(' ›');
        button.replaceChildren(title,line);
        button.dataset.pending=waiting?'yes':'no';
        button.dataset.bound = ready ? count ? 'yes' : 'no' : '';
        const name = button.parentNode.querySelector('strong');
        if (!name.title) name.title = name.textContent;
        button.setAttribute('aria-label',name.title+'，上課證查看權限，'+text+(waiting?'，待處理':''));
      });
    }
    function call(action,studentId,key,change={}) {
      return invoke('coursePortalTeacherData',{
        sessionToken:session(),studentBindings:true,weekStart:week(),
        ...(action ? {action,studentId,key:key||'',confirmed:action!=='detail',...change} : {})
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
        state.waiting=new Set(result.counts.filter(row=>row.pending).map(row=>String(row.id)));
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
      showQuick(ctx.student.name+' · 上課證查看權限',subtitle,'<div class="binding-sheet">'+html+'</div>',ctx);
    }
    function showInvite(ctx,result) {
      if (!/^[a-f0-9]{64}$/.test(result.raw)) throw new Error('請重新查看邀請狀態。');
      const title='【柚子樂器｜數位上課證綁定邀請】';
      const note='請於 '+at(result.expires)+' 前完成綁定。限用一次，請勿轉傳。';
      const link=new URL('student-binding-invite.html#'+result.raw,document.baseURI).href;
      // The teacher sees the student's name in the sheet header only.
      ctx.inviteText=[title,'請開啟連結，選擇 LINE、Email 或兩者一起綁定，並填寫學生全名。',note,link].join('\n');
      sheet(ctx,'請核對姓名，個別傳給學生或家長',
        '<div><strong>'+esc(title)+'</strong><small>邀請訊息不含學生姓名。'+esc(note)+'</small></div>'+
        '<input id="bindingLink" aria-label="專屬邀請連結" readonly value="'+esc(link)+'">'+
        (navigator.share ? btn('share','分享綁定邀請','','primary') : '')+
        btn('copy','複製綁定邀請','',navigator.share?'':'primary')+
        '<p class="muted">關閉後如需再次分享，請重新產生連結。</p>'+btn('reload','返回綁定管理'));
    }
    function who(person){
      return person.name+(person.relationship?' · '+person.relationship:'')+(person.code?' · '+person.code:'');
    }
    function requestCard(row){
      const add=row.kind==='add';
      return '<article class="binding-review"><strong>'+(add?'新增查看帳號':'解除綁定')+'</strong>'+
        '<small>'+esc(at(row.requestedAt))+' · 申請人 '+esc(who(row.applicant))+'</small>'+
        '<p>'+(add?'希望新增':'解除對象')+'　'+esc(who(row.target))+'</p>'+
        '<p>理由　'+esc(row.reason)+'</p><div class="binding-pair">'+
        btn('review-reject','退回',row.key)+btn('review-approve',add?'同意並產生邀請':'同意解除',row.key,'primary')+
        '</div></article>';
    }
    function accountName(row){
      return row.relation+' · '+row.label+(row.code?' · '+row.code:'');
    }
    function details(ctx) {
      const {limit,count,accounts,invites,readOnly}=ctx.detail;
      const requests=readOnly?[]:ctx.detail.requests||[];
      const rows=accounts.map(row=>{
        const pending=row.code && requests.some(r=>r.kind==='remove'&&r.target.code===row.code);
        return '<div class="binding-row"><div><strong>'+esc(row.relation)+' · '+esc(row.method || row.label.split(' · ')[0])+'</strong>'+
          '<small>'+esc([row.label.split(' · ').slice(1).join(' · '),row.code].filter(Boolean).join(' · '))+'</small></div>'+
          (readOnly?'':pending?'<small>待審核</small>':btn('ask-remove','取消綁定',row.key,'danger'))+'</div>';
      }).join('');
      let html=requests.map(requestCard).join('')+(rows ? '<strong>可查看課程與學費的帳號</strong>'+rows : '<p>目前尚無綁定帳號。</p>');
      if (readOnly) {
        html+='<p class="muted">'+(session()==='readonly-preview'?'目前為唯讀檢視。授課老師登入後可邀請或取消綁定。':'此筆課程僅供查看，請洽門市協助綁定。')+'</p>';
      } else {
        if (count+invites.length<limit) html+=btn('invite','產生綁定邀請','','primary');
        if (count>=limit) html+='<p>已達 '+limit+' 人上限，取消一位後即可邀請新帳號。</p>';
        if (invites.length) html+='<strong>待使用的邀請</strong>'+invites.map((row,i)=>
          '<div class="binding-pending"><small>邀請 '+(i+1)+' · '+esc(at(row.expires))+' 到期</small><div class="binding-pair">'+
          (count<limit ? btn('ask-replace','重新產生',row.key) : '')+btn('ask-cancel','撤銷邀請',row.key)+'</div></div>').join('');
        if (count<limit) html+='<p class="muted">一人一份邀請，24 小時內有效。LINE 和 Email 同時綁定也只算一人。</p>';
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
          if(result.requests?.length)state.waiting?.add(String(student.id));
          else state.waiting?.delete(String(student.id));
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
          if (current()===ctx) toast('已複製邀請，請個別傳給學生或家長');
        } catch (_) {
          if (current()!==ctx || session()!==ctx.account) return;
          const field=document.createElement('textarea');
          field.id='bindingLink';
          field.readOnly=true;
          field.rows=5;
          field.setAttribute('aria-label','綁定邀請');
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
        catch(error) {if(error.name!=='AbortError')toast('請改用「複製綁定邀請」','error');}
        return;
      }
      if(['review-approve','review-reject'].includes(action)) {
        const row=ctx.detail.requests.find(r=>r.key===key);
        if(!row)return;
        const approve=action==='review-approve', add=row.kind==='add';
        const title=approve?(add?'確認產生專屬邀請':'確認解除綁定'):'確認退回申請';
        const note=!approve?'保留目前的綁定。':add?'請私下傳送邀請，對方完成驗證後才能查看資料。':'只解除這位學生的查看權限，保留課程與繳費紀錄。';
        if(!confirm([title,'學生　'+student.name,'申請人　'+who(row.applicant),(add?'新增對象　':'解除對象　')+who(row.target),note].join('\n')))return;
        busy=true;button.disabled=true;
        try{
          const result=await call('review',student.id,key,{decision:approve?'approve':'reject',
            kind:row.kind,bindingId:row.target.id,requestId:row.requestId});
          if(ctx.account!==session())return;
          load(true);
          if(current()!==ctx)return;
          if(result.status==='stale')toast('綁定已變更，這筆申請已失效。','error');
          else if(result.raw)return showInvite(ctx,result);
          else toast(approve?'已解除指定帳號的綁定。':'已退回，原綁定不變。');
          await open(student);
        }catch(error){if(current()===ctx)toast(error.message,'error');}
        finally{busy=false;button.disabled=false;}
        return;
      }
      if (action.startsWith('ask-')) {
        const op=action.slice(4);
        const account=ctx.detail.accounts.find(row=>row.key===key);
        if(op==='remove'&&!account)return;
        ctx.confirmRemoval=op==='remove'?key:null;
        const msg=op==='remove' ? '這個帳號將無法再進入「'+student.name+'」的上課證或查看學費。其他帳號及其他學生不受影響。' :
          '原來的連結將立即失效。'+(op==='replace'?'請將新連結傳給對方。':'');
        const verb={remove:'取消綁定',replace:'重新產生',cancel:'撤銷邀請'}[op];
        sheet(ctx,'確定要'+verb+'嗎？',(account?'<strong>'+esc(accountName(account))+'</strong>':'')+
          '<p>'+esc(msg)+'</p><div class="binding-pair">'+btn('reload','返回')+btn(op,'確定'+verb,key,'danger')+'</div>');
        return;
      }
      if (!['remove','replace','cancel','invite'].includes(action)) return;
      if (action==='remove' && (!key || ctx.confirmRemoval!==key))return;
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
