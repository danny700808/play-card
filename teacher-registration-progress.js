/* The personnel tree supplies manager-authorized records. Keep only display fields in memory. */
(function(root){
  'use strict';
  const stages = {verify:'等待驗證', form:'資料填寫中', review:'等待審核', approved:'已核准'};
  const clean = v => String(v ?? '').trim();
  const bound = v => ['bound','verified','已綁定','已驗證'].includes(clean(v));
  function stageOf(row) {
    if (row.registrationOnly !== true || row.deleted || row.archived || row.deletedAt || row.archivedAt ||
        row.hiddenFromActiveLists || row.revoked || row.revokedAt || row.active === false) return '';
    const status = clean(row.status || row.profileStatus);
    if (['approved','active','已核准'].includes(status)) return 'approved';
    if (status === 'submitted_pending_admin') return 'review';
    if (!['waiting_bindings','waiting_email_link','waiting_contract','needs_revision','draft'].includes(status)) return '';
    return bound(row.emailBindStatus) || bound(row.lineBindStatus) || status === 'needs_revision' ? 'form' : 'verify';
  }
  function timeOf(v) {
    if (typeof v?.toMillis === 'function') return v.toMillis();
    if (Number.isFinite(v?.seconds)) return v.seconds * 1000;
    return new Date(v || 0).getTime() || 0;
  }
  function summarize(rows) {
    const grouped = new Map();
    for (const row of rows) {
      const stage = stageOf(row);
      if (!stage) continue;
      const id = clean(row.id || row.__id);
      const name = clean(row.name || row.teacherName);
      const mobile = clean(row.mobile || row.phone).replace(/\D/g,'').replace(/^8869/,'09');
      const email = clean(row.email).toLowerCase();
      // Collapse duplicate attempts for display only. Never match by name alone or alter source records.
      const key = name && mobile && email ? JSON.stringify([name,mobile,email]) : 'id:'+id;
      const info = {
        id, name, stage, lineOnly:row.bindingMethod==='line', emailBound:bound(row.emailBindStatus),
        revision:row.status==='needs_revision', loginReady:row.courseLoginReady===true,
        subjects:clean(row.teachingItemsText) || (Array.isArray(row.teachingAbilities) ? row.teachingAbilities : []).map(a=>a?.item || a?.subjectName).filter(Boolean).join('、'),
        updated:timeOf(row.updatedAt || row.createdAt)
      };
      if (!grouped.has(key)) grouped.set(key,[]);
      grouped.get(key).push(info);
    }
    const result = {verify:[],form:[],review:[],approved:[]};
    // A later duplicate draft must not hide an already verified or submitted application.
    const priority = {verify:1,form:2,approved:3,review:4};
    for (const attempts of grouped.values()) {
      attempts.sort((a,b)=>priority[b.stage]-priority[a.stage] || b.updated-a.updated);
      const current = attempts[0];
      result[current.stage].push({...current, attempts:attempts.length});
    }
    for (const list of Object.values(result)) list.sort((a,b)=>b.updated-a.updated);
    return result;
  }
  function guidance(r) {
    const hello = (r.name || '').replace(/老師$/,'')+'老師您好，';
    const step3 = '請填完第 3 步的正式資料、上傳證件，再按「送出老師資料，等待審核」。';
    if (r.stage==='verify') {
      if (r.lineOnly) return ['第 2 步 · 等待 LINE 驗證',hello+'請回到註冊頁面，複製第 2 步的完整綁定文字，用您本人的 LINE 傳給柚子樂器官方帳號。收到綁定完成的回覆後，'+step3];
      return ['第 2 步 · 等待 Email 驗證',hello+'我們已收到您的基本資料。\n請開啟最新一封「柚子樂器外聘老師資料驗證」，點信內的連結完成驗證，不用回信或重新註冊。\n接著'+step3+'\n若找不到信，請先查看垃圾郵件，仍找不到再告訴我，謝謝！'];
    }
    if (r.stage==='form') {
      const back = r.emailBound ? '請從原本的驗證信連結回到註冊頁面，' : '請回到原本的註冊頁面，';
      if (r.revision) return ['第 3 步 · 退回補件',hello+back+'依照補件通知修改第 3 步的資料，再按「送出老師資料，等待審核」。若不清楚要補哪些資料，請跟我聯絡，謝謝！'];
      return ['第 3 步 · 已驗證，尚未送出資料',hello+'您已完成驗證。'+back+'不用重新註冊。'+step3+'謝謝！'];
    }
    if (r.stage==='review') return ['已送出 · 等待管理者審核',hello+'我們已收到您送出的老師資料，正在審核中。您暫時不用再填寫，審核結果會另行通知，謝謝！'];
    if (!r.loginReady) return ['已核准 · 登入權限待確認',hello+'您的老師資料已核准，課表登入權限仍待確認，請等候登入通知，不用重新註冊。'];
    return ['已核准 · 課表已開通',hello+'您的老師資料已核准，請從下方連結登入課表。首次使用 LINE 登入時，請用註冊信箱收取驗證碼，完成身分確認。\nhttps://danny700808.github.io/play-card/login.html?next=teacher-home.html'];
  }
  if (typeof module==='object' && module.exports) {
    module.exports={stageOf,summarize,guidance};
    return;
  }

  let host, lists, selected='', state='loading';
  const node=(tag,cls,text)=>{
    const el=document.createElement(tag);
    if (cls) el.className=cls;
    if (text) el.textContent=text;
    return el;
  };
  function button(label,cls,action) {
    const el=node('button',cls,label);
    el.type='button';
    el.addEventListener('click',action);
    return el;
  }
  function person(row) {
    const item=node('article','trp-person');
    const title=node('div','trp-title');
    title.append(node('strong','',row.name || '未填姓名'),node('span','',row.subjects));
    const [step,message]=guidance(row);
    const updated=row.updated ? new Date(row.updated).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}) : '';
    const meta=[updated && '更新於 '+updated,row.attempts>1 ? row.attempts+' 筆登記合計 1 人' : ''].filter(Boolean);
    item.append(title,node('div','trp-step',step),node('div','trp-meta',meta.join(' · ')));
    const preview=node('details','trp-preview');
    const field=node('textarea');
    field.readOnly=true;
    field.setAttribute('aria-label','給老師的訊息');
    field.rows=4;
    field.value=message;
    preview.append(node('summary','','預覽訊息'),field);
    preview.addEventListener('toggle',()=>{
      if (preview.open && !root.CSS?.supports('field-sizing','content')) field.style.height=(field.scrollHeight+2)+'px';
    });
    const feedback=node('div','trp-feedback');
    feedback.setAttribute('role','status');
    const actions=node('div','trp-actions');
    const copy=button('複製訊息','trp-copy',async()=>{
      try {
        await navigator.clipboard.writeText(message);
        feedback.textContent='已複製，可貼到 LINE 傳給老師。';
      } catch {
        preview.open=true;
        field.focus();
        field.select();
        field.setSelectionRange(0,message.length);
        feedback.textContent='瀏覽器無法自動複製，請長按上方文字，選擇「複製」。';
      }
    });
    if (row.id) {
      const link=node('a','trp-record',row.stage==='review'?'前往審核':'查看紀錄');
      const query=new URLSearchParams({reviewType:'registration',contractId:row.id,source:'teacher-hub'});
      if (row.stage==='review') query.set('from','approval');
      link.href='external-teacher-admin.html?'+query;
      actions.append(link);
    }
    actions.append(copy);
    item.append(preview,actions,feedback);
    return item;
  }
  function render() {
    if (!host) return;
    host.replaceChildren();
    const top=node('div','trp-head');
    top.append(node('h2','','外聘老師申請進度'));
    const refresh=button(state==='loading'?'讀取中…':'重新整理','trp-refresh',()=>root.PersonalPendingCounts.refresh());
    refresh.disabled=state==='loading';
    top.append(refresh);
    host.append(top);
    if (state==='error') {
      host.append(node('div','trp-meta','申請進度讀取失敗，請重新整理。'));
      return;
    }
    const choices=node('div','trp-choices');
    const list=node('div','trp-list');
    list.id='teacherProgressList';
    const show=()=>{
      for (const el of choices.children) el.setAttribute('aria-expanded',String(el.dataset.stage===selected));
      list.replaceChildren();
      if (!selected || !lists) return;
      if (!lists[selected].length) list.append(node('div','trp-meta','目前沒有「'+stages[selected]+'」的老師。'));
      else lists[selected].forEach(r=>list.append(person(r)));
    };
    for (const [key,label] of Object.entries(stages)) {
      const tab=button('', 'trp-choice',()=>{selected=selected===key?'':key;show();});
      tab.dataset.stage=key;
      tab.setAttribute('aria-controls',list.id);
      tab.disabled=!lists;
      tab.append(node('span','',label),node('b','',lists ? lists[key].length+' 人' : '—'));
      choices.append(tab);
    }
    host.append(choices,list);
    show();
  }
  let openFirst=new URLSearchParams(location.search).get('teacherProgress')==='1';
  root.TeacherRegistrationProgress={
    mount(parent,id) {
      host=null;
      if (!['people','external','external-approvals'].includes(id)) return;
      host=node('section','teacher-progress');
      host.setAttribute('aria-label','外聘老師申請進度');
      parent.append(host);
      render();
    },
    loading(){lists=null;state='loading';render();},
    failed(){lists=null;state='error';render();},
    update(rows){
      lists=summarize(rows);
      state='ready';
      if (openFirst && host) {
        selected=Object.keys(stages).find(key=>lists[key].length) || '';
        openFirst=false;
      }
      render();
    }
  };
})(typeof window==='object'?window:this);
