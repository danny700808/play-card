// The manager trial receives two read functions. Drafts live only in this dialog.
(function (global) {
  'use strict';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const date = d => String(d || '').replaceAll('-','/');
  const money = n => 'NT$' + Number(n || 0).toLocaleString('zh-TW');
  const number = p => Number(p.systemPeriodNo || p.periodNo) || '—';
  const paidDays = p => (p.transactions || []).filter(t=>t.date && t.active!==false &&
    t.type!=='refund' && (!t.status || t.status==='confirmed')).map(t=>t.date).sort();
  const feeStatus = p => {
    if (p.passPaymentPending || ['pending_review','onsite_pending','checkout_pending'].includes(p.paymentState)) return '收費待確認';
    if (p.outstandingAmount>0) return p.paidAmount>0?'部分繳費':'未繳費';
    if (p.paidAmount>0) return '已繳費';
    return p.expectedAmount===0?'免繳費':'待確認';
  };
  const lessonStatus = l => {
    const status = ({leave:'請假',cancelled:'取消',correction_pending:'待補登',absent:'曠課'})[l.status] ||
      (['attended','present','checked_in','normal'].includes(l.status)?(l.late?'補簽到':'已簽到'):'未簽到');
    return [status,l.deducted===false?'不扣堂':l.lessonUnits && Number(l.lessonUnits)!==1?l.lessonUnits+' 堂':''].filter(Boolean).join(' · ');
  };
  const lessonLabel = l => [date(l.date),l.startTime,lessonStatus(l)].filter(Boolean).join(' ');
  const options = {
    lesson:[['same','上課紀錄相符'],['paper','實體證漏蓋，已依線上簽到補寫'],
      ['missing','線上少記上課'],['extra','線上多記上課']],
    fee:[['same','繳費紀錄相符，未繳的仍保留'],['missing','實體證有收費章，線上少記繳費'],
      ['older','已核對現有上課證，查不到舊收費章，但線上仍少記繳費'],
      ['extra','線上多記繳費，請教室查帳']]
  };
  function example() {
    const row={studentName:'範例學生',teacherName:'範例老師',studentId:'demo',teacherId:'demo'};
    const periods=[1,2,3].map((n,i)=>({
      id:'p'+n,teacherId:'demo',studentId:'demo',subjectName:'鋼琴',subjectId:'piano',periodNo:n,
      expectedAmount:n===1?2800:3000,startDate:['2026-03-01','2026-03-29','2026-04-26'][i],
      paidAmount:[2800,3000,0][i],outstandingAmount:i===2?3000:0,usedCount:i===2?2:4,lessonCount:4,
      transactions:i===2?[]:[{date:i===0?'2026-03-01':'2026-04-01',amount:i===0?2800:3000}]
    }));
    const lessons=Array.from({length:10},(_,i)=>({periodId:periods[Math.floor(i/4)].id,
      date:new Date(Date.UTC(2026,2,1+i*7)).toISOString().slice(0,10),startTime:'14:00',status:'attended'}));
    return {row,history:{periods,lessons,reviewFrom:'2025-11-03',reviewThrough:'2026-05-03'}};
  }

  // Keep the subject and teacher with the draft even when other subjects use
  // the same period numbers. Ambiguous records are never used to infer fees.
  function subjects({history:h,row}) {
    const keys=new Map();
    function group(id,name){
      const key=id || 'unknown:'+(name||'');
      if(!keys.has(key)) keys.set(key,{name:name||'科目待確認',periods:[],lessons:[],other:[]});
      return keys.get(key);
    }
    const own = r=>(!r.teacherId||r.teacherId===row.teacherId) && (!r.studentId||r.studentId===row.studentId);
    const within = l=>own(l) && l.date>=h.reviewFrom && l.date<=h.reviewThrough;
    for(const p of h.periods.filter(own)){
      const entry=group(p.subjectId,p.subjectName);
      entry.periods.push(p);
      entry.lessons.push(...h.lessons.filter(l=>l.periodId===p.id && within(l)));
    }
    for(const l of (h.otherLessons||[]).filter(within)) {
      const name=h.subjects?.find(s=>s.id===l.subjectId)?.name;
      group(l.subjectId,name).other.push(l);
    }
    if(!keys.size)group('','近半年無期別');
    return [...keys.values()];
  }

  function mount({root,list,detail}) {
    let dead=false, request=0, dialog;
    function close(){
      request++;
      dialog?.close();
      dialog?.replaceChildren();
    }
    function destroy(){
      dead=true;
      close();
      root.replaceChildren();
    }
    function show(title,meta){
      dialog.innerHTML=`<header><div><small>試用 · ${esc(meta)}</small><h2 tabindex="-1" id="prt-title">${esc(title)}</h2></div>
        <button type="button" aria-label="關閉試用視窗">×</button></header><div class="prt-body"></div>`;
      dialog.querySelector('header button').onclick=close;
      if(!dialog.open) dialog.showModal();
      dialog.scrollTop=0;
      dialog.querySelector('h2').focus({preventScroll:true});
      return dialog.querySelector('.prt-body');
    }
    async function open(r){
      const current=++request;
      const body=show(r?.studentName || '範例學生','老師核對');
      body.textContent='正在讀取近半年紀錄…';
      try {
        const data = r ? await detail(r.teacherId,r.studentId) : example();
        if(dead || current!==request) return;
        const h=data?.history;
        if(!data?.row || (r && (data.row.studentId!==r.studentId || data.row.teacherId!==r.teacherId)) ||
            !Array.isArray(h?.periods) || !Array.isArray(h.lessons) || !h.reviewFrom || !h.reviewThrough)
          throw Error('這筆上課證資料不完整，請重新讀取。');
        const groups=subjects(data);
        function choose(g){
          const host=show(data.row.studentName+' · '+g.name,data.row.teacherName+'／核對上課證');
          buildReview(host,{g,h,sample:!r,close});
        }
        if(groups.length===1) return choose(groups[0]);
        body.innerHTML='<p>請選擇要核對的科目。每次只比對同一位老師的一個科目。</p>';
        for(const g of groups){
          const b=document.createElement('button');
          b.textContent=g.name+' · '+g.periods.length+' 期';
          b.onclick=()=>choose(g);
          body.append(b);
        }
      } catch(e) {
        if(!dead && current===request) body.textContent=e.message||'無法開啟，請稍後再試。';
      }
    }
    async function start(){
      const data=await list();
      if(dead)return;
      if(!Array.isArray(data?.rows))throw Error('無法讀取授課名單。');
      const rows=data.rows.filter(r=>r.studentId && r.teacherId);
      root.innerHTML=`<div class="pra prt">
        <div class="pra-heading"><h1>老師核對上課證</h1><a href="pass-review-admin.html">回核對管理</a></div>
        <p class="prt-mode"><b>管理者試用</b>　不會發訊息或寫入紀錄。關閉核對視窗後，試填內容就會清除。</p>
        <section class="prt-example"><div><b>先用範例試一次</b>
          <p>線上已有 3/1 和 4/1 兩筆繳費。試著補入 3/25，看看收費日期怎麼順移。</p></div>
          <button type="button" class="pra-primary" data-demo>開啟範例</button></section>
        <section class="prt-roster"><h2>選擇學生</h2>
          <div class="prt-filters"><input type="search" placeholder="搜尋學生或老師" aria-label="搜尋學生或老師" autocomplete="off">
          <select aria-label="篩選老師"><option value="">全部老師</option></select></div>
          <div class="prt-rows"></div><div class="pra-tail"><span role="status"></span><button type="button" hidden>顯示更多</button></div>
        </section><dialog aria-labelledby="prt-title"></dialog></div>`;
      const $=s=>root.querySelector(s);
      dialog=$('dialog');
      dialog.oncancel=e=>{e.preventDefault();close();};
      $('[data-demo]').onclick=()=>open(null);
      const search=$('input'),teacher=$('select'),results=$('.prt-rows'),more=$('.pra-tail button');
      const teachers=new Map(rows.map(r=>[r.teacherId,r.teacherName]));
      [...teachers].sort((a,b)=>String(a[1]).localeCompare(String(b[1]),'zh-TW'))
        .forEach(([id,name])=>teacher.add(new Option(name,id)));
      let limit=24;
      function render(extend=false){
        limit=extend?limit+24:24;
        const q=search.value.trim().toLowerCase();
        const matches=rows.filter(r=>(!teacher.value||teacher.value===r.teacherId) &&
          [r.studentName,r.teacherName].some(n=>String(n).toLowerCase().includes(q)));
        const visible=matches.slice(0,limit);
        results.innerHTML=visible.map((r,i)=>`<button type="button" data-row="${i}"><span>
          <b>${esc(r.studentName)}</b><small>${esc(r.teacherName)}</small></span><span>核對上課證 ›</span></button>`).join('') ||
          '<p class="pra-empty">沒有符合的學生，請試試其他姓名或老師。</p>';
        results.querySelectorAll('button').forEach(b=>b.onclick=()=>open(visible[Number(b.dataset.row)]));
        $('.pra-tail span').textContent=`顯示 ${visible.length} / ${matches.length} 組授課資料`;
        more.hidden=matches.length<=limit;
      }
      search.oninput=teacher.onchange=()=>render();
      more.onclick=()=>render(true);
      render();
    }
    const ready=start().catch(e=>{if(!dead)root.textContent=e.message || '無法進入試用。';});
    return {ready,destroy};
  }

  function records(g,h) {
    const sorted=g.periods.slice().sort((a,b)=>String(b.startDate||'').localeCompare(String(a.startDate||'')));
    const dates=d=>date(d).slice(String(d).slice(0,4)===h.reviewThrough.slice(0,4)?5:0);
    return `<section class="prt-records"><h3>近半年線上紀錄</h3>
      <small>${esc(date(h.reviewFrom))} 至 ${esc(date(h.reviewThrough))}</small>
      <label class="prt-lookup">查日期<input type="date" aria-label="查詢上課或繳費日期" min="${esc(h.reviewFrom)}" max="${esc(h.reviewThrough)}"></label>
      <small role="status"></small>
      <div class="prt-scroll">${sorted.map(p=>{
        const items=g.lessons.filter(l=>l.periodId===p.id).sort((a,b)=>a.date.localeCompare(b.date));
        const paid=paidDays(p).map(dates).join('、');
        return `<article><div><b>第 ${esc(number(p))} 期</b><strong class="${p.outstandingAmount>0?'prt-due':''}">${esc(paid)} ${esc(feeStatus(p))}</strong></div>
          <div><small>全期已用 ${esc(p.usedCount||0)} / ${esc(p.lessonCount||4)} 堂</small>
          <small>${esc(money(p.expectedAmount))}${p.outstandingAmount>0?' · 尚欠 '+esc(money(p.outstandingAmount)):''}</small></div>
          <p>${esc(items.map(l=>dates(l.date)+(lessonStatus(l)==='已簽到'?'':' '+lessonStatus(l))).join('、') || '近半年無上課日期')}</p>
          ${p.spansBoundary||p.partialHistory?'<small>本期可能只列出部分日期，請對照實體證。</small>':''}</article>`;
      }).join('') || '<p>這段期間沒有期別，仍可回報舊紀錄差異。</p>'}
      ${g.other.length?`<article><b>未連結期別</b><p>${esc(g.other.map(lessonLabel).join('、'))}</p></article>`:''}</div></section>`;
  }
  function block(kind,h){
    const fee=kind==='fee', unit=fee?'次':'堂', word=fee?'繳費':'上課';
    return `<fieldset data-kind="${kind}"><legend>${fee?'02　學費核對':'01　上課核對'}</legend>
      <small>${fee?'對照實體收費章與線上繳費日。若只知道少記幾次，可選日期不詳。':'請對照日期和堂數。若只有實體證漏蓋，請依簽到紀錄補寫。'}</small>
      ${options[kind].map(([value,label])=>`<label class="prt-option"><input type="radio" name="${kind}" required value="${value}">${esc(label)}</label>`).join('')}
      <div class="prt-extra" hidden>
        <label>相差幾${unit}？<select name="${kind}Count"><option value="1">1 ${unit}</option><option value="2">2 ${unit}</option></select></label>
        ${[1,2].map(n=>`<div class="prt-stamp">
          <label>第 ${n} ${unit}的${word}日期<input name="${kind}Day${n}" type="date" min="1900-01-01" max="${esc(h.reviewThrough)}"></label>
          <label class="prt-option"><input name="${kind}Unknown${n}" type="checkbox">已核對現有上課證，查不到這次日期</label>
        </div>`).join('')}
        <small>若差異在半年前，可填已知日期或回報日期不詳，交由教室核對。</small>
      </div>
    </fieldset>`;
  }
  function buildReview(host,{g,h,sample,close}){
    const dlg=host.closest('dialog');
    host.innerHTML=`<div class="prt-edit">
      <p class="prt-tip">${sample?'範例練習 · 試填 2026/03/25 的收費章。':'管理者試用 · 只讀取原紀錄，填寫內容不會送出。'}</p>
      ${records(g,h)}
      <button type="button" data-forgot>今天沒帶上課證</button>
      <form autocomplete="off">${block('lesson',h)}${block('fee',h)}
        <label class="prt-note">補充說明（選填）
          <textarea name="note" rows="5" maxlength="500" placeholder="例如：新證的日期都相符，但上一張證少登一次繳費，已請家長協助確認。"></textarea>
          <small>0 / 500</small></label>
        <p role="alert"></p>
        <button type="submit" class="pra-primary">模擬送出核對結果</button>
      </form></div><div class="prt-review" hidden></div>`;
    const $=s=>host.querySelector(s),form=$('form'), fields=form.elements;
    const lookup=$('.prt-lookup input'), status=$('.prt-records [role=status]');
    lookup.oninput=()=>{
      const d=lookup.value;
      if(!d){status.textContent='';return;}
      if(!lookup.validity.valid){status.textContent='請選擇近半年的日期。';return;}
      const found=[];
      for(const p of g.periods){
        const matches=g.lessons.filter(l=>l.periodId===p.id && l.date===d).map(l=>[l.startTime,lessonStatus(l)].join(' '));
        if(paidDays(p).includes(d))matches.push('有繳費紀錄');
        if(matches.length)found.push('第 '+number(p)+' 期 · '+matches.join('、'));
      }
      for(const l of g.other.filter(l=>l.date===d))found.push('未連結期別 · '+lessonLabel(l));
      status.textContent=found.join('／') || '這天查無上課或繳費紀錄。';
    };
    for(const section of form.querySelectorAll('fieldset')){
      const kind=section.dataset.kind,extra=section.querySelector('.prt-extra'), count=fields[kind+'Count'];
      const update=()=>{
        const older=fields[kind].value==='older';
        const visible=older || ['missing','extra'].includes(fields[kind].value);
        extra.hidden=count.disabled=!visible;
        extra.querySelectorAll('.prt-stamp').forEach((item,i)=>{
          const dateInput=item.querySelector('[type=date]'),unknown=item.querySelector('[type=checkbox]');
          const active=visible && !older && i<Number(count.value);
          item.hidden=unknown.disabled=!active;
          dateInput.disabled=!active||unknown.checked;
          dateInput.required=!dateInput.disabled;
          dateInput.closest('label').hidden=unknown.checked;
          unknown.closest('label').lastChild.textContent=(Number(count.value)>1?'第 '+(i+1)+(kind==='fee'?' 次':' 堂')+' · ':'')+'已核對現有上課證，查不到這次日期';
        });
      };
      section.onchange=update;
      update();
    }
    fields.note.oninput=()=>$('.prt-note small').textContent=fields.note.value.length+' / 500';
    const edit=$('.prt-edit'), result=$('.prt-review'), error=$('[role=alert]');
    function stage(html,back=true){
      edit.hidden=true;
      result.hidden=false;
      result.innerHTML=html+(back?'<button type="button" data-back>返回修改</button>':'')+
        '<button type="button" data-end>結束試用</button>';
      if(back)$('[data-back]').onclick=()=>{
        result.hidden=true;edit.hidden=false;dlg.scrollTop=0;
        dlg.querySelector('h2').focus({preventScroll:true});
      };
      $('[data-end]').onclick=close;
      dlg.scrollTop=0;
      result.querySelector('h3').tabIndex=-1;
      result.querySelector('h3').focus({preventScroll:true});
    }
    $('[data-forgot]').onclick=()=>stage('<h3>本次暫緩核對</h3><p>請下次上課時再對照實體上課證。</p><p class="prt-tip">試用結果不會登記或發出提醒。</p>');
    function read(kind){
      const type=fields[kind].value;
      const dates=[];
      let unknown=type==='older'?Number(fields[kind+'Count'].value):0;
      if(['missing','extra'].includes(type)){
        for(let i=1;i<=Number(fields[kind+'Count'].value);i++){
          if(fields[kind+'Unknown'+i].checked)unknown++;
          else dates.push(fields[kind+'Day'+i].value);
        }
      }
      const n=dates.length+unknown;
      const label=kind==='fee' && type==='missing' && unknown?'線上少記繳費':options[kind].find(o=>o[0]===type)[1];
      const unit=kind==='fee'?'次':'堂';
      const text=label+(n?' '+n+' '+unit:'');
      const stamps=dates.map(date).concat(unknown?['日期不詳 '+unknown+' '+unit]:[]);
      return {type,dates,unknown,n,html:`<div class="prt-summary"><small>${kind==='fee'?'學費':'上課'}</small><b>${esc(text)}</b>
        ${stamps.length?`<p>${esc(stamps.join('、'))}</p>`:''}</div>`};
    }
    form.oninput=()=>{error.textContent='';};
    form.onsubmit=e=>{
      e.preventDefault();
      if(edit.hidden||!form.reportValidity())return;
      const lesson=read('lesson'),fee=read('fee');
      const plan=global.PassReviewPlan.project(g.periods,['missing','older'].includes(fee.type)?{dates:fee.dates,unknown:fee.unknown,through:h.reviewThrough}:{});
      const warnings=plan.warnings.slice();
      if(fee.type==='extra')warnings.push('請教室核對收款，保留原交易。');
      if(fee.type==='extra' && new Set(fee.dates).size!==fee.dates.length)plan.errors.push('請勿重複填寫同一繳費日期。');
      if(plan.errors.length){
        error.textContent=plan.errors.join(' ');
        error.scrollIntoView({block:'center'});
        return;
      }
      const lessons=[...g.lessons,...g.other];
      if(lesson.n){
        const recorded=d=>lessons.some(l=>l.date===d && l.deducted!==false &&
          ['attended','normal','present','checked_in','absent'].includes(l.status));
        if(new Set(lesson.dates).size!==lesson.dates.length ||
          lesson.dates.some(d=>d>=h.reviewFrom && recorded(d)===(lesson.type==='missing')))
          warnings.push('上課日期與線上紀錄有重疊或不符，請教室核對當天時段。');
      }
      const manual=warnings.length>0;
      const changed=fee.n || lesson.n;
      const display=d=>esc(date(d));
      const fees=plan.changes.length?`<section class="prt-diff"><h3>學費順移試算</h3><small>日期按先後順序補入，各期學費維持原價。</small>
        ${plan.changes.map(c=>`<div><b>第 ${esc(c.number)} 期 · ${esc(money(c.amount))}</b>
        <p>${display(c.before)} → <strong>${display(c.after)}</strong></p></div>`).join('')}</section>`:'';
      const direction=lesson.type==='extra'?'多':'少';
      const corrections=lesson.n?`<section class="prt-diff"><h3>堂數調整試算</h3>
        <p>線上已用堂數${direction==='少'?'增加':'減少'} ${lesson.n} 堂</p>
        ${lesson.unknown?`<p>在近半年紀錄前列出「核對時發現線上${direction}記 ${lesson.unknown} 堂」，日期不詳。</p>`:''}
        <small>不補造簽到時間，不更動老師薪資。</small></section>`:'';
      const note=fields.note.value.trim();
      const summary=lesson.html+fee.html+(note?`<div class="prt-summary"><small>補充說明</small><p>${esc(note)}</p></div>`:'');
      const review=`<h3>${changed?'教室審核預覽':'核對結果預覽'}</h3>
        <p class="prt-tip">模擬送出完成，沒有建立申請或通知任何人。</p>${summary}${fees}${corrections}`;
      stage(review+(manual?`<div class="prt-warn"><b>待人工核對</b><p>${esc(warnings.join(' '))}</p></div>`:
        `<button type="button" data-simulate class="pra-primary">${changed?'模擬核准':'模擬完成核對'}</button>`));
      if(!manual)$('[data-simulate]').onclick=()=>stage(`<h3>${changed?'模擬核准完成':'模擬核對完成'}</h3>
        <p class="prt-tip">下一步可由老師向家長提供上課資訊。試用中不開放傳送，也不會保留本次調整。</p>${summary}${fees}${corrections}`);
    };
  }
  global.PassReviewTrial={mount};
})(window);
