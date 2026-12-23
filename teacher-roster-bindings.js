(function (global) {
  'use strict';
  function inviteMessage(expires,link,inviteHours) {
    const title='【柚子樂器｜數位上課證綁定邀請】';
    const note=(inviteHours===48?'連結自建立起 48 小時內有效，':'')+'請於 '+expires+' 前完成綁定。限用一次，請勿轉傳。';
    return {title,note,text:[title,'請開啟連結，選擇 LINE、Email 或兩者一起綁定，並填寫學生全名。',note,link].join('\n')};
  }
  global.previewRosterInvite = () => inviteMessage('〔有效期限〕','〔專屬邀請連結〕',48).text;
  global.createRosterBindings = function ({invoke,session,week,roster,showQuick,current,escapeHtml:esc,toast,openReview,reviewEnabled}) {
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
        title.textContent='綁定權限';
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
        button.setAttribute('aria-label',name.title+'，綁定權限，'+text+(waiting?'，待處理':''));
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
      showQuick(ctx.student.name+' · 綁定權限',subtitle,'<div class="binding-sheet">'+html+'</div>',ctx);
    }
    // Only keep this tab's live links. The server stores a digest, never the invitation secret.
    const issued=new Map();
    function forgetOldLinks(ctx) {
      for(const [key,entry] of issued){
        if(entry.account!==ctx.account || entry.result.expires<=Date.now() ||
           (entry.studentId===ctx.student.id && (ctx.detail.readOnly || !ctx.detail.invites.some(r=>r.key===key)))) issued.delete(key);
      }
    }
    function showInvite(ctx,result,mode='invite') {
      if (!/^[a-f0-9]{64}$/.test(result.raw)) throw new Error('請重新查看邀請狀態。');
      if(result.key)issued.set(result.key,{account:ctx.account,studentId:ctx.student.id,result});
      const link=new URL('student-binding-invite.html#'+result.raw,document.baseURI).href;
      const {title,note,text}=inviteMessage(at(result.expires),link,result.inviteHours);
      ctx.inviteText=text;
      ctx.expires=result.expires;
      const heading=mode==='replace'?'已換發，原連結已失效':mode==='reopen'?'原連結仍有效，未新增名額':'新增 1 人，原有帳號和連結仍有效';
      sheet(ctx,heading,
        '<strong>'+esc(title)+'</strong><p>複製連結後，請私訊給'+(mode==='invite'?'要新增的那一位':'原本要邀請的那一位')+'。</p><p>'+esc(note)+'</p>'+
        '<input id="bindingLink" aria-label="專屬邀請連結" readonly value="'+esc(link)+'">'+
        btn('copy','複製邀請連結','','primary')+
        '<div class="binding-pair">'+(navigator.share ? btn('share','直接分享') : '')+btn('reload','返回綁定權限')+'</div>');
    }
    function who(person){
      return person.name+(person.relationship?' · '+person.relationship:'')+(person.code?' · '+person.code:'');
    }
    function requestCard(row, locked){
      const add=row.kind==='add';
      return '<article class="binding-review"><strong>'+(add?'新增查看帳號':'解除綁定')+'</strong>'+
        '<small>'+esc(at(row.requestedAt))+' · 申請人 '+esc(who(row.applicant))+'</small>'+
        '<p>'+(add?'希望新增':'解除對象')+'　'+esc(who(row.target))+'</p>'+
        '<p>理由　'+esc(row.reason)+'</p><div class="binding-pair">'+
        btn('review-reject','退回',row.key)+(locked && add ? '<span>待核對課表</span>' :
          btn('review-approve',add?'同意並產生邀請':'同意解除',row.key,'primary'))+
        '</div></article>';
    }
    function accountName(row){
      return row.relation+' · '+row.label+(row.code?' · '+row.code:'');
    }
    const shortName=row=>row.relation+' · '+(row.method||row.label.split(' · ')[0]);
    const inviteLabel=(row,i)=>'連結 '+(i+1)+' · '+at(row.expires)+' 到期';
    function details(ctx) {
      const {limit,count,accounts,invites,readOnly}=ctx.detail;
      const locked=ctx.detail.canInvite===false;
      const requests=readOnly?[]:ctx.detail.requests||[];
      const free=Math.max(0,limit-count-invites.length);
      const rows=accounts.map(row=>{
        const pending=row.code && requests.some(r=>r.kind==='remove'&&r.target.code===row.code);
        // Add a masked identifier only if the short labels would be indistinguishable.
        const same=accounts.some(other=>other!==row&&shortName(other)===shortName(row));
        return '<div class="binding-row"><strong>'+esc(same?accountName(row):shortName(row))+'</strong>'+
          (readOnly?'':pending?'<span>待審核</span>':btn('ask-remove','解除此帳號',row.key,'danger'))+'</div>';
      }).join('');
      let html=requests.map(row=>requestCard(row,locked)).join('')+(rows ? '<strong>可查看課程與學費的帳號</strong>'+rows : '<p>目前尚無綁定帳號。</p>');
      if (readOnly) {
        html+='<p>'+(session()==='readonly-preview'?'唯讀預覽，請以授課老師帳號管理綁定。':'此筆課程僅供查看，請洽門市協助綁定。')+'</p>';
        if (reviewEnabled?.() && openReview) html+=btn('review-pass','查看「核對課表」','','primary');
      } else {
        if(locked)html+='<p>請先核對課表，再新增或換發邀請。既有綁定仍可查看與解除。</p>' +
          (openReview ? btn('review-pass','核對課表','','primary') : '');
        else if(free)html+=(ctx.detail.inviteHours===48?'<p>新連結自建立起 48 小時內有效，限 1 人綁定一次。</p>':'')+btn('invite','＋ 新增 1 人，取得邀請連結','','primary');
        else if(count>=limit)html+='<p>已滿 '+limit+' 人，請先解除要更換的帳號。</p>';
        else html+='<p>剩餘名額已保留給下方連結。要另邀 1 人，請先停用不再使用的連結。</p>';
        if(invites.length){
          html+='<details class="binding-unused"'+(!free?' open':'')+'><summary>管理未使用的連結（'+invites.length+'）</summary>'+
            invites.map((row,i)=>'<div class="binding-pending"><b>'+esc(inviteLabel(row,i))+'</b>'+
              (!locked&&issued.has(row.key)?btn('reopen','查看並複製原連結',row.key):'')+
              '<div class="binding-pair">'+(!locked&&count<limit?btn('ask-replace','換發新連結',row.key):'')+
              btn('ask-cancel','停用此連結',row.key)+'</div></div>').join('')+'</details>';
        }
      }
      const quota=readOnly||count>=limit||locked?'':' · '+(invites.length?invites.length+' 人待綁定 · ':'')+'可再邀請 '+free+' 人';
      sheet(ctx,label(count,limit)+quota,html);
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
        ctx.detail.invites=[...(result.invites||[])].sort((a,b)=>a.expires-b.expires);
        forgetOldLinks(ctx);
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
      if (action==='review-pass') return openReview?.(student);
      if (ctx.detail?.readOnly) return;
      if (ctx.detail?.canInvite===false && ['invite','ask-replace','replace','reopen','copy','share'].includes(action)) return;
      if(action==='reopen'){
        const entry=issued.get(key);
        if(!entry||entry.account!==ctx.account||entry.studentId!==student.id||entry.result.expires<=Date.now())return open(student);
        return showInvite(ctx,entry.result,'reopen');
      }
      if(['copy','share'].includes(action)&&(!ctx.inviteText||ctx.expires<=Date.now())){
        toast('連結已到期，請建立新的邀請。','error');
        return open(student);
      }
      if (action==='copy') {
        try {
          await navigator.clipboard.writeText(ctx.inviteText);
          if(current()===ctx){
            button.textContent='已複製，可貼到 LINE 私訊';
            toast('已複製，請只傳給一位學生或家長。');
          }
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
        catch(error) {if(error.name!=='AbortError')toast('請改用「複製邀請連結」','error');}
        return;
      }
      if(['review-approve','review-reject'].includes(action)) {
        const row=ctx.detail.requests.find(r=>r.key===key);
        if(!row)return;
        const approve=action==='review-approve', add=row.kind==='add';
        if (approve && add && ctx.detail.canInvite===false) return;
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
        if(!['remove','replace','cancel'].includes(op))return;
        const account=ctx.detail.accounts.find(row=>row.key===key);
        const index=ctx.detail.invites.findIndex(row=>row.key===key);
        if(!key || (op==='remove'?!account:index<0))return;
        const target=op==='remove'?accountName(account):inviteLabel(ctx.detail.invites[index],index);
        const msg=op==='remove' ? '只有這個帳號會失去查看權限，無法再進入「'+student.name+'」的上課證或查看學費。其他帳號和其他學生不受影響。' :
          (op==='replace'?'這條舊連結將立即失效，請將新連結傳給原收件人。':'只有這條連結會失效，收件人無法再用它綁定。')+
          '其他連結和已綁定的帳號不受影響。';
        const verb={remove:'解除此帳號',replace:'換發新連結',cancel:'停用此連結'}[op];
        ctx.confirmation={op,key};
        sheet(ctx,'確定要'+verb+'嗎？','<strong>'+esc(target)+'</strong><p>'+esc(msg)+'</p><div class="binding-pair">'+
          btn('reload','保持原狀')+btn(op,{remove:'確認解除',replace:'確認換發',cancel:'確認停用'}[op],key,'danger')+'</div>');
        return;
      }
      if (!['remove','replace','cancel','invite'].includes(action)) return;
      if (action!=='invite' && (!key || ctx.confirmation?.op!==action || ctx.confirmation.key!==key))return;
      ctx.confirmation=null;
      busy=true;
      button.disabled=true;
      try {
        const result=await call(action,student.id,key);
        if (ctx.account!==session()) return;
        if (action==='remove') load(true);
        if (action==='replace'||action==='cancel') issued.delete(key);
        if (current()!==ctx) return;
        if (action==='invite'||action==='replace') {
          showInvite(ctx,result,action);
        } else {
          toast(action==='remove'?'已解除此帳號，其他帳號不受影響':'已停用此連結，已綁定的帳號不受影響');
          await open(student);
        }
      } catch(error) {
        if(current()===ctx) sheet(ctx,'請確認目前狀態','<p>'+esc(error.message)+'</p>'+btn('reload','重新查看綁定'));
      } finally {busy=false;button.disabled=false;}
    }
    return {open,load,click};
  };
})(window);
