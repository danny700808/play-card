(function (global) {
  'use strict';

  const text = value => String(value ?? '').trim();
  const esc = value => text(value).replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const money = value => Number.isFinite(Number(value)) ? 'NT$' + Number(value).toLocaleString('zh-TW') : '—';
  const date = value => /^\d{4}-\d{2}-\d{2}$/.test(text(value)) ? text(value).replaceAll('-', '/') : '—';
  const states = {
    fees: {pending:'待審核',photo:'待補照片',returned:'已退回',approved:'已核准',all:'全部申請'},
    students: {all:'全部進度',open:'尚未核對',forgot:'未帶上課證',pending:'審核中',photo:'待補照片',returned:'已退回',done:'已核對',invite:'待綁定',bound:'已綁定'}
  };
  const icon = (kind) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
    <path d="${({refresh:'M20 4v6h-6 M4 20v-6h6 M4.5 9a8 8 0 0 1 15-1L20 10 M4 14l.5 2a8 8 0 0 0 15-1',
      search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',close:'M6 6l12 12M6 18L18 6',
      check:'M5 12l4 4L19 6',next:'M9 6l6 6-6 6'})[kind]}"/></svg>`;
  const badge = (status, section) => {
    const label = Object.hasOwn(states[section],status) ? states[section][status] : '';
    return `<span class="pra-tag pra-${label?status:'unknown'}">${label || '待確認'}</span>`;
  };
  const periodNo = period => Number(period?.systemPeriodNo || period?.periodNo) || '—';
  const invites = row => row.status === 'done' && row.canInvite && !row.bound;
  const binding = row => row.bound ? '已綁定' : invites(row) ? '待綁定' : row.canInvite ? '尚未綁定' : '尚未開放綁定';
  const hasPhoto = data => typeof data === 'string' && /^data:image\/(?:jpeg|png|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(data);

  const report = q=>q?.kind==='report';
  const dayLabel = value => date(value)==='—' ? '找不到日期' :
    text(value).slice(5).split('-').map(Number).join('/');
  function reported(item,kind,approved) {
    if (!item || item.type==='same') return '';
    if (item.type==='paper') return kind==='fee'?'紙本漏記收費':'紙本漏蓋，已補寫';
    const dates=(item.dates||[]).map(dayLabel);
    const count=dates.length+Number(item.unknown||0);
    if (item.unknown) dates.push('找不到日期');
    return (kind==='fee'?'繳費':'上課')+(approved ? (item.type==='extra'?'已扣回':'已補登') : (item.type==='extra'?'多記':'少記'))+' '+count+
      (kind==='fee'?' 次':' 堂')+'・'+dates.join('、');
  }
  function reportTitle(q) {
    const approved=q.status==='approved';
    return [reported(q.fee,'fee',approved),reported(q.lesson,'lesson',approved)].filter(Boolean).join('<br>') || '核對無誤';
  }

  // Only render the server's card. Do not approve a clipped or missing preview.
  function markChanges(host,history,plan) {
    const tables=new Map([...host.querySelectorAll('.yc-term')].map(t=>[t.dataset.periodId,t]));
    const contains=(cell,day)=>[...cell.querySelectorAll('time')].some(t=>t.dateTime===day);
    for (const fee of plan.changes) {
      const table=tables.get(fee.id);
      if (!table || (date(fee.after)!=='—'&&!contains(table.querySelector('.yc-paid'),fee.after))) return false;
      const stamped=!!table.querySelector('.yc-img');
      if (stamped!==(fee.after!=='未繳')) return false;
      table.querySelector('.yc-values').classList.add('pra-changed');
    }
    for (const term of plan.lessons) {
      const table=tables.get(term.id), period=history.periods.find(p=>p.id===term.id);
      if (!table || period?.usedCount!==term.after) return false;
      const rows=[...table.querySelectorAll('tbody tr')];
      for (const day of term.added) {
        if (day==='日期不詳') continue;
        const row=rows.find(tr=>contains(tr,day));
        if (!row) return false;
        row.classList.add('pra-changed');
      }
      if (term.removed.some(day=>rows.some(tr=>contains(tr,day)))) return false;
      if (term.before!==term.after) table.querySelector('.yc-progress').classList.add('pra-changed');
    }
    return true;
  }

  function mount({root,api,preview=false,canTry=()=>false}) {
    if (!root || typeof api !== 'function') throw Error('上課證核對服務尚未就緒。');
    root.innerHTML = `<div class="pra">
      <div class="pra-heading">
        <h1>上課證核對管理</h1>
        <button type="button" class="pra-refresh">${icon('refresh')}重新整理</button>
      </div>
      <div class="pra-period"></div>
      <a class="prt-entry" hidden href="pass-review-admin.html?mode=teacher-preview">試用老師核對畫面 <span aria-hidden="true">→</span></a>
      <div class="pra-stats"></div>
      <p class="pra-notice" role="status"></p>
      <section class="pra-panel" hidden>
        <div class="pra-tabs" role="group" aria-label="管理項目">
          <button type="button" data-tab="fees">核對申請</button>
          <button type="button" data-tab="students">學生進度</button>
        </div>
        <div class="pra-controls">
          <label class="pra-find">${icon('search')}<input type="search" aria-label="搜尋學生或老師" placeholder="搜尋學生或老師" autocomplete="off" maxlength="80"></label>
          <select class="pra-teachers" aria-label="篩選老師"></select>
          <select class="pra-filter" aria-label="篩選狀態"></select>
        </div>
        <div class="pra-list"></div>
        <div class="pra-tail"><span></span><button type="button" hidden>顯示更多</button></div>
      </section>
      <dialog aria-label="上課證核對明細">
        <header><h2></h2><button type="button" aria-label="關閉明細">${icon('close')}</button></header>
        <div class="pra-detail"></div>
      </dialog></div>`;
    const app = root.firstElementChild, $ = selector => app.querySelector(selector);
    const modal = $('dialog'), close = $('dialog header button'), detail = $('.pra-detail');
    const query = $('.pra-find input'), teacher = $('.pra-teachers'), filter = $('.pra-filter');
    const panel = $('.pra-panel'), list = $('.pra-list'), notice = $('.pra-notice');
    const tabs = app.querySelectorAll('[data-tab]'), reload = $('.pra-refresh');
    const stats = $('.pra-stats'), more = $('.pra-tail button');
    let rows = [], tab = 'fees', limit = 30, dead = false, sending = false;
    let revision = 0, opened = 0, teacherId = '';
    const modes = {fees:'pending',students:'all'};

    function message(value, error=false) {
      notice.textContent = text(value);
      notice.classList.toggle('pra-error',error);
    }

    function changeTab(next, mode) {
      tab = next;
      if (mode) modes[tab] = mode;
      tabs.forEach(t=>t.setAttribute('aria-pressed',String(t.dataset.tab === tab)));
      filter.innerHTML = Object.entries(states[tab]).map(([id,label]) =>
        `<option value="${id}">${label}</option>`).join('');
      filter.value = modes[tab];
      render();
    }

    function render(extend=false) {
      const fee = tab === 'fees';
      const scope = rows.filter(r=>!teacher.value || r.teacherId === teacher.value);
      const waiting = scope.reduce((n,r)=>n + r.requests.filter(s=>s.status==='pending').length,0);
      const done = scope.filter(r=>r.status==='done').length;
      const collecting = scope.filter(invites).length;
      const bound = scope.filter(r=>r.bound).length;
      stats.innerHTML = `<div class="pra-progress"><div><span>核對完成</span><strong>${done}<small> / ${scope.length}</small></strong></div>
        <progress aria-label="授課名單核對進度" value="${done}" max="${scope.length || 1}"></progress>
        <small>同一學生由不同老師授課時，分開計算進度。</small></div>` +
        [['fees','pending','待審核',waiting,'筆'],['students','invite','待綁定',collecting,'組'],['students','bound','已綁定',bound,'組']].map(
          ([target,mode,label,count,unit])=>`<button type="button" data-go="${mode}" aria-pressed="${tab===target&&filter.value===mode}">
          <span>${label}${icon('next')}</span><strong>${count}<small> ${unit}</small></strong></button>`).join('');
      const term = text(query.value).toLowerCase();
      const found = scope.filter(r=>[r.teacherName,r.studentName].some(name=>text(name).toLowerCase().includes(term)));
      const entries = fee ? found.flatMap(r=>r.requests.map(req=>({r,req}))) : found.map(r=>({r}));
      const key = filter.value;
      const result = entries.filter(({r,req})=> key==='all' || (fee ? req.status===key :
        key==='invite' ? invites(r) : key==='bound' ? r.bound : r.status===key));
      if (fee) result.sort((a,b)=>text(b.req.createdAtText).localeCompare(text(a.req.createdAtText)));
      limit = extend ? limit+30 : 30;
      const page = result.slice(0,limit);
      list.classList.toggle('pra-students',!fee);
      list.innerHTML = page.length ? `<div class="pra-labels">
        <span>學生／老師</span>${fee?'<span>科目／類型</span><span>核對內容</span><span>申請狀態</span>':
        '<span>核對狀態</span><span>綁定狀態</span><span>核對申請</span>'}<span></span></div>` +
        page.map(({r,req},index)=>`<article class="pra-entry">
          <div class="pra-person"><b>${esc(r.studentName)}</b><small>${esc(r.teacherName)}</small></div>
          ${report(req)?`<div class="pra-field">${esc(req.subjectName||'全部科目')}</div>
          <div class="pra-field">${reportTitle(req)}<small>${esc(req.createdAtText)}</small></div>
          <div class="pra-state">${badge(req.status,'fees')}</div>`:
          fee?`<div class="pra-field">${esc(req.subjectName)}<small>第 ${periodNo(req)} 期</small></div>
          <div class="pra-field">${date(req.paidDate)}<small>${money(req.amount)}</small></div>
          <div class="pra-state">${badge(req.status,'fees')}${req.hasPhoto?'<small>有附照片</small>':''}</div>`:
          `<div class="pra-state">${badge(r.status,'students')}</div>
          <div class="pra-field">${binding(r)}</div>
          <div class="pra-field">${r.requests.length ? '申請 '+r.requests.length+' 筆':'無申請'}</div>`}
          <button type="button" data-open="${index}" class="${req?.status==='pending'?'pra-primary':''}">${req?.status==='pending'?'審核':'查看'}${icon('next')}</button>
        </article>`).join('') :
        `<div class="pra-empty">${term?'找不到符合條件的紀錄':key==='pending'&&fee?'目前沒有待審核的申請':'目前沒有符合條件的紀錄'}</div>`;
      list.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>inspect(page[Number(b.dataset.open)]));
      $('.pra-tail span').textContent = `顯示 ${page.length} / ${result.length} ${fee?'筆申請':'組授課資料'}`;
      more.hidden = limit>=result.length;
    }

    function clearDetail(){
      opened++;
      modal.close();
      detail.replaceChildren();
      $('dialog h2').textContent='';
    }

    async function refresh(feedback='') {
      if (dead || sending) return;
      const version = ++revision;
      clearDetail();
      rows = [];
      list.replaceChildren();
      teacher.replaceChildren();
      panel.hidden = true;
      $('.prt-entry').hidden = true;
      stats.replaceChildren();
      reload.disabled = true;
      $('.pra-period').replaceChildren();
      message(feedback ? feedback+'　正在更新名單…' : '正在讀取核對進度…');
      try {
        const data = await api({action:'list'});
        if (dead || revision!==version) return;
        if (!Array.isArray(data?.rows)) throw Error('讀取核對名單失敗，請重新整理。');
        rows = data.rows.map(r=>({...r,requests:r.requests||[]}));
        const teachers = new Map(rows.map(r=>[r.teacherId,r.teacherName]));
        teacher.innerHTML = '<option value="">全部老師</option>' + Array.from(teachers)
          .sort((a,b)=>text(a[1]).localeCompare(text(b[1]),'zh-TW')).map(([id,name])=>
            `<option value="${esc(id)}">${esc(name)}</option>`).join('');
        teacher.value = teachers.has(teacherId) ? teacherId : '';
        $('.prt-entry').hidden = !canTry();
        const phase = data.pilotTeacherName ? '僅開放'+esc(data.pilotTeacherName)+'老師送審' : data.reminders===true ? '老師提醒中' : '全體老師提醒已關閉';
        $('.pra-period').innerHTML = `<span>提醒期間　${date(data.start)} – ${date(data.end)}</span><b>${preview?'試用資料 · ':''}${phase}</b>`;
        changeTab(tab);
        panel.hidden = false;
        message(feedback);
      } catch (error) {
        if (!dead && revision===version) message([feedback,error.message||'讀取失敗，請重試。'].filter(Boolean).join('　'),true);
      } finally { if (!dead && revision===version) reload.disabled=false; }
    }

    function showHistory(host, row, history, req) {
      const periods = (history?.periods||[]).filter(p=>
        (!p.studentId || p.studentId===row.studentId) && (!p.teacherId || p.teacherId===row.teacherId));
      const own = new Set(periods.map(p=>p.id));
      const lessons = (history?.lessons||[]).filter(l=>own.has(l.periodId));
      const thisPeriod = req && periods.find(p=>p.id===req.periodId);
      const related = periods.filter(p=>!thisPeriod || p.subjectId===thisPeriod.subjectId)
        .sort((a,b)=>periodNo(a)-periodNo(b) || text(a.startDate).localeCompare(text(b.startDate)));
      const i = related.indexOf(thisPeriod);
      const compare = i<0 ? related : related.slice(Math.max(0,i-1),i+2);
      const hasLedger = global.StudentClassPass && global.YouziLessonUnits;
      const summary = compare.map(p=>{
        const paidDay = (p.transactions||[]).filter(t=>t.type!=='refund' && t.active!==false && (!t.status||t.status==='confirmed'))
          .map(t=>t.date).filter(Boolean).sort().at(-1);
        const state = p.passPaymentPending ? '補登待核對' : p.paymentState==='pending_review' ? '匯款待核對' :
          p.outstandingAmount>0 ? p.paidAmount>0?'部分繳費':'未繳費' :
          p.paidAmount>0?'已繳清':Number(p.expectedAmount)===0?'免繳費':'待確認';
        const dates = lessons.filter(l=>l.periodId===p.id && l.status==='attended' && l.date).map(l=>date(l.date)).sort();
        return `<div class="pra-term ${p===thisPeriod?'pra-current':''}">
          <span>${esc(p.subjectName)} · 第 ${periodNo(p)} 期</span>
          <span>${state}</span><span>${date(paidDay)}</span>
          ${!hasLedger && dates.length ? `<small>簽到日　${dates.join('、')}</small>` : ''}</div>`;
      }).join('');
      const summaryHtml = `<div class="pra-terms"><div class="pra-term"><span>期別</span><span>線上紀錄</span><span>收費日期</span></div>${summary}</div>`;
      if (!periods.length) {
        host.textContent = '目前沒有上課證紀錄。';
        return;
      }
      host.innerHTML = (thisPeriod || !hasLedger ? summaryHtml : '') +
        (hasLedger ? `<details ${!req?'open':''}><summary>完整數位上課證</summary><div class="pra-pass"></div></details>` : '');
      if (hasLedger) {
        const payload = {periods,lessons};
        const ledger = host.querySelector('.pra-pass');
        const draw = () => {
          if (!ledger.childNodes.length && ledger.isConnected) {
            global.StudentClassPass.render(ledger, {student:{id:row.studentId,name:row.studentName},payload,
              readOnly:true,preferredSubject:thisPeriod?.subjectId,onAll:async()=>payload});
          }
        };
        const box = host.querySelector('details');
        box.ontoggle = ()=>{if(box.open) draw();};
        if (box.open) draw();
      }
      return thisPeriod;
    }

    const readDetail=(row,req)=>api({action:'detail',teacherId:row.teacherId,studentId:row.studentId,...(req?{id:req.id}:{})});

    async function inspect({r,req}) {
      if (dead || sending) return;
      const current = ++opened;
      const active = ()=>!dead && current===opened && modal.open;
      $('dialog h2').textContent = report(req)?'上課證核對申請':req?'學費補登明細':'學生核對進度';
      detail.innerHTML = '<p role="status">正在核對最新紀錄…</p>';
      if (!modal.open) modal.showModal();
      modal.scrollTop = 0;
      try {
        const data = await readDetail(r,req);
        if (!active()) return;
        const row = data.row;
        const request = req && row?.requests?.find(q=>q.id===req.id);
        if (row?.teacherId!==r.teacherId || row?.studentId!==r.studentId || (req && !request)) {
          throw Error('這筆資料已有異動，請關閉並重新整理。');
        }
        const range = row.reviewFrom && row.reviewThrough ?
          `<div class="pra-range"><b>核對期間　${date(row.reviewFrom)} – ${date(row.reviewThrough)}</b></div>` : '';
        const title = `<div class="pra-pair"><div><strong>${esc(row.studentName)}</strong>
          <span>${esc(row.teacherName)}</span></div>${request?badge(request.status,'fees'):badge(row.status,'students')}</div>${range}`;
        if (!request) {
          detail.innerHTML = title + `<p>${binding(row)}</p>
            <section class="pra-related">${(row.requests||[]).map((q,i)=>`<button type="button" data-request="${i}">
            <span>${esc(q.subjectName||'全部科目')} · ${report(q)?reportTitle(q):'第 '+periodNo(q)+' 期'}</span>${badge(q.status,'fees')}${icon('next')}</button>`).join('')}</section>
            <section class="pra-history"></section>`;
          detail.querySelectorAll('[data-request]').forEach(b=>b.onclick=()=>inspect({r:row,req:row.requests[Number(b.dataset.request)]}));
          if(row.requests?.some(report))drawPass($('.pra-history'),row,data.history);
          else showHistory($('.pra-history'),row,data.history);
          return;
        }
        if(report(request)){
          showReport(data,request,active);
          return;
        }
        detail.innerHTML = title + `<div class="pra-ticket">
          <div><span>申請補登</span><b>${esc(request.subjectName)} · 第 ${periodNo(request)} 期</b></div>
          <div><span>原繳費日期</span><strong>${date(request.paidDate)}</strong></div>
          <div><span>補登金額</span><strong>${money(request.amount)}</strong></div>
        </div>
        ${request.createdAtText?`<small>申請時間　${esc(request.createdAtText)}</small>`:''}
        ${request.reviewedAtText?`<small>處理時間　${esc(request.reviewedAtText)}</small>`:''}
        ${request.note?`<p class="pra-note">老師備註　${esc(request.note)}</p>`:''}
        ${request.reason?`<p class="pra-note">審核說明　${esc(request.reason)}</p>`:''}
        ${request.hasPhoto ? '<details class="pra-attachment"><summary>查看實體上課證照片</summary><div></div></details>' : '<p class="pra-absent">老師未附照片</p>'}
        <section class="pra-history"></section><section class="pra-choices"></section>`;
        if (request.hasPhoto) {
          const attachment = $('.pra-attachment div');
          if (hasPhoto(data.photoData)) {
            const image = new Image();
            image.alt = '老師提供的實體上課證';
            image.onerror=()=>{ attachment.textContent='無法顯示照片，請重新整理或請老師補拍。'; };
            image.src = data.photoData;
            attachment.append(image);
          } else attachment.textContent = '無法顯示照片，請重新整理或請老師補拍。';
        }
        const target = showHistory($('.pra-history'),row,data.history,request);
        if (request.status==='pending') {
          const reason = !target ? '找不到對應的期別。' :
            ['pending_review','onsite_pending','checkout_pending'].includes(target.paymentState) && !target.passPaymentPending ? '本期另有繳款待核對。' :
            request.subjectId && request.subjectId!==target.subjectId ? '本期上課科目已變更。' :
            Number(target.paidAmount)>0 || Number(target.outstandingAmount)!==Number(request.amount) || !(request.amount>0) ?
              '本期已收款或應收金額有異動。' : '';
          decision(request,reason,active);
        }
      } catch (error) {
        if (active()) detail.textContent=error.message||'讀取申請失敗，請關閉並重試。';
      }
    }

    function drawPass(host,row,history) {
      host.classList.add('prb-card');
      global.PassReviewCard.render(host,{student:{id:row.studentId,name:row.studentName},history});
    }

    function showReport({row,history,previewHistory},q,active) {
      const approved=q.status==='approved', pending=q.status==='pending';
      const valid=Array.isArray(q.plan?.changes)&&Array.isArray(q.plan?.lessons)&&Array.isArray(q.plan?.warnings);
      const ids=new Set(valid?[...q.plan.changes,...q.plan.lessons].map(p=>p.id):[]);
      let block=valid?q.plan.warnings.join(' '):'未取得完整核對結果。';
      $('dialog h2').innerHTML=`${esc(row.studentName)}<small>${esc(row.teacherName)}老師</small>`;
      detail.innerHTML=`<section class="pra-report">
          <b>${esc(q.subjectName||'全部科目')}</b><strong>${reportTitle(q)}</strong>
        </section>
        ${q.note?`<p class="pra-note">老師備註　${esc(q.note)}</p>`:''}
        ${q.reason?`<p class="pra-note">退回原因　${esc(q.reason)}</p>`:''}
        <div class="pra-card-title"><b></b>${approved?`<span class="pra-next">已核准 · ${binding(row)}</span>`:badge(q.status,'fees')}</div>
        <section class="pra-pass"></section>
        ${q.fee?.type==='extra' && (pending||approved)?
          '<p class="pra-error"><b>待教室核帳</b>　移除收費章不會退款、作廢交易或新增繳費單。收費前請先核帳。</p>':''}
        <section class="pra-choices pra-actions"></section>`;
      const host=$('.pra-pass');
      const draw=card=>{
        if (!Array.isArray(card?.periods)||!Array.isArray(card.lessons)) throw Error('未取得完整上課證。');
        const periods=card.periods.filter(p=>(!p.studentId||p.studentId===row.studentId) &&
          (!p.teacherId||p.teacherId===row.teacherId) && (!ids.size||ids.has(p.id)));
        const selected=new Set(periods.map(p=>p.id));
        drawPass(host,row,{...card,periods,lessons:card.lessons.filter(l=>selected.has(l.periodId)),
          otherLessons:ids.size?[]:card.otherLessons});
      };
      if (pending&&!block) {
        const card=previewHistory || (!ids.size?history:null);
        try {
          draw(card);
          if (!markChanges(host,card,q.plan)) block='核准後上課證不完整，請重新整理。';
        } catch {block='未取得完整預覽，請重新整理。';}
      }
      if (!pending||block) {
        try {draw(history);}
        catch {host.textContent='無法讀取上課證，請重新整理。';}
      }
      $('.pra-card-title b').textContent=approved?'最新上課證':pending&&!block?'核准後上課證':'目前上課證';
      if (pending) decision(q,block,active,row);
    }

    function decision(req,block,active,row) {
      const area = $('.pra-choices');
      const live=report(req);
      const controls=live ? `${block?`<p class="pra-error" role="alert">${esc(block)}</p>`:''}
          <div class="pra-options"><button type="button" data-mode="reject">退回修正</button>
            ${block?'':`<button class="pra-primary" type="submit">${icon('check')}核准</button>`}
          </div>` : `${block?`<p class="pra-error">${esc(block)} 請先查帳，暫時無法核准。</p>`:
            `<p>核准後將依原繳費日補登，不會再次收款或開立收據。</p>
            <label class="pra-confirm"><input type="checkbox" name="confirmed">我已核對原收款紀錄、日期及金額</label>
            <button class="pra-primary" type="submit" disabled>${icon('check')}確認補登</button>`}
          <div class="pra-options"><button type="button" data-mode="photo">請老師補照片</button>
          <button type="button" data-mode="reject">退回申請</button></div>`;
      area.innerHTML = `<form><fieldset>
        <div class="pra-decide">${controls}</div>
        <div class="pra-comment" hidden>
          <label><b></b><textarea name="reason" rows="3" maxlength="200" autocomplete="off"></textarea></label>
          <div class="pra-options"><button type="button" data-mode="approve">返回</button>
          <button type="submit" class="pra-primary"></button></div>
        </div>
        <p role="status"></p>
      </fieldset></form>`;
      const form = area.querySelector('form'), fields = form.elements;
      const status = form.querySelector('[role="status"]');
      const note = $('.pra-comment'), original = $('.pra-decide');
      const approve = original.querySelector('[type="submit"]'), submit = note.querySelector('[type="submit"]');
      let action = 'approve';
      if (approve && !live) fields.confirmed.onchange = ()=>{approve.disabled=!fields.confirmed.checked;};
      fields.reason.oninput = ()=>{submit.disabled=!fields.reason.value.trim();};
      form.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{
        if (sending) return;
        action = b.dataset.mode;
        status.textContent = '';
        original.hidden = action!=='approve';
        note.hidden = !original.hidden;
        fields.reason.required = original.hidden;
        if (action==='approve') {
          if (approve && !live) {fields.confirmed.checked=false;approve.disabled=true;}
          return;
        }
        note.querySelector('b').textContent = action==='photo'?'補拍說明（必填）':'退回原因（必填）';
        fields.reason.value = action==='photo'?'請補拍實體上課證，清楚拍到本期收費章及繳費日期。':'';
        submit.textContent = action==='photo'?'確認請補照片':'確認退回';
        fields.reason.oninput();
        fields.reason.focus();
        submit.scrollIntoView({block:'nearest'});
      });
      form.onsubmit = async e=>{
        e.preventDefault();
        if (sending || !active()) return;
        const reason = action==='approve'?'':fields.reason.value.trim();
        if (action==='approve' ? block || (live ? !approve || e.submitter!==approve : !fields.confirmed?.checked) : !reason) return;
        sending = close.disabled = form.querySelector('fieldset').disabled = true;
        status.textContent = '正在送出…';
        try {
          // Another manager may have returned or approved this exact report
          // while this dialog was open. Keep the transaction guard as well.
          if (live) {
            const latest=await readDetail(row,req);
            if (!active()) return;
            const current=latest.row?.requests?.find(item=>item.id===req.id);
            if (latest.row?.teacherId!==row.teacherId || latest.row?.studentId!==row.studentId ||
                !report(current) || current.status!=='pending' || current.version!==req.version ||
                (action==='approve' && (!latest.previewHistory || current.plan?.warnings?.length))) {
              sending=close.disabled=false;
              await refresh('申請已變動，未送出。請重新查看。');
              return;
            }
          }
          const response = await api({action,id:req.id,version:req.version,reason,confirmed:true});
          if (!active()) return;
          if (!response?.ok) throw Error('無法確認結果，請關閉並重新整理。');
          const answer = live ? (action==='approve'?'核對已通過。老師可於課務入口查看結果。':'已退回，老師可依原因修正後重送。') :
            {approve:'已依原繳費日補登。',photo:'已請老師補充上課證照片。',reject:'已退回申請。'}[action];
          sending = close.disabled = false;
          const expected=revision+1;
          await refresh(answer);
          // Read the committed card from the server, not a local simulation.
          if(live && action==='approve' && !dead && revision===expected && !modal.open){
            const fresh=rows.find(r=>r.teacherId===row.teacherId&&r.studentId===row.studentId);
            const approved=fresh?.requests.find(q=>q.id===req.id&&q.status==='approved');
            if(approved) await inspect({r:fresh,req:approved});
            else if(!notice.classList.contains('pra-error')) message('已核准，尚未取得最新上課證。請重新整理後查看已核准的申請。',true);
          }
        } catch (error) {
          if (!active()) return;
          status.className='pra-error';
          status.textContent=error.message||'無法確認結果，請重新整理。';
          sending = close.disabled = false;
          // A timeout can mean that the write already succeeded. Reopen for a fresh version.
          const verify = document.createElement('button');
          verify.type='button';
          verify.textContent='關閉並重新整理';
          verify.onclick=()=>refresh();
          form.append(verify);
        }
      };
    }

    stats.onclick = event=>{
      const mode = event.target.closest('[data-go]')?.dataset.go;
      if (mode) {query.value='';changeTab(mode==='pending'?'fees':'students',mode);}
    };
    tabs.forEach(t=>t.onclick=()=>changeTab(t.dataset.tab));
    teacher.onchange = ()=>{teacherId=teacher.value;render();};
    query.oninput = ()=>render();
    filter.onchange = ()=>{modes[tab]=filter.value;render();};
    reload.onclick = ()=>refresh();
    more.onclick = ()=>render(true);
    close.onclick = ()=>{if(!sending) clearDetail();};
    modal.oncancel = e=>{e.preventDefault();if(!sending) clearDetail();};
    // On returning to the queue, update the count and rows without closing
    // a manager's open card or clearing a draft return reason.
    function resume() {
      if (!dead&&!sending&&!document.hidden&&!modal.open&&!reload.disabled) refresh();
    }
    global.addEventListener('focus',resume);
    document.addEventListener('visibilitychange',resume);
    function destroy() {
      dead = true;
      global.removeEventListener('focus',resume);
      document.removeEventListener('visibilitychange',resume);
      clearDetail();
      rows = [];
      root.replaceChildren();
    }
    const ready = refresh();
    return {ready,refresh,destroy};
  }

  function start(root) {
    const trial = new URLSearchParams(global.location.search).get('mode')==='teacher-preview';
    const next = 'pass-review-admin.html' + (trial?'?mode=teacher-preview':'');
    let app, userId, unsubscribe, ended = false, owner = false;
    function stop() {
      if (ended) return;
      ended = true;
      unsubscribe?.();
      app?.destroy();
      root.textContent='登入狀態已變更，請重新整理。';
    }
    async function api(payload) {
      try {
        const session = await global.YZManagerAuth.requireManagerSession({next});
        // Use the authenticated owner claim or the existing primary manager email
        // policy alone. Never rely on the locally cached employee or URL for access.
        const claims = session.claims || {};
        owner = claims.owner===true || claims.role==='owner' ||
          global.YZManagerAuth.managerClaims?.({email:claims.email || session.user.email})===true;
        if (trial && (!owner || !['list','detail'].includes(payload.action))) {
          throw Error('請使用店主的管理者帳號進入試用。');
        }
        if (!userId) {
          userId = session.user.uid;
          unsubscribe = session.auth.onAuthStateChanged(user=>{ if (user?.uid!==userId) stop(); });
        }
        if (ended || session.user.uid!==userId) {
          stop();
          throw Error('請重新登入。');
        }
        const response = await global.CoursePortal.call('coursePortalPassReviewAdmin',payload);
        if (session.auth.currentUser?.uid!==userId) {
          stop();
          throw Error('請重新登入。');
        }
        return response;
      } catch(error) {
        if (/permission-denied|unauthenticated|^auth\//.test(error.code||'')) stop();
        throw error;
      }
    }
    if (trial) {
      document.title='試用老師核對畫面｜柚子樂器';
      // No approval controls or writable client are mounted on this route.
      app = global.PassReviewTrial.mount({root, list:()=>api({action:'list'}),
        detail:(teacherId,studentId)=>api({action:'detail',teacherId,studentId})});
    } else {
      app = mount({root,api,canTry:()=>owner});
    }
    global.addEventListener('pagehide',stop,{once:true});
    global.addEventListener('pageshow',event=>{if(event.persisted) global.location.reload();});
    return app;
  }
  global.PassReviewAdmin = {mount,start};
})(window);
