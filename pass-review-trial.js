// The manager trial receives two read functions. Drafts live only in this dialog.
(function (global) {
  'use strict';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const date = d => String(d || '').replaceAll('-','/');
  const money = n => 'NT$' + Number(n || 0).toLocaleString('zh-TW');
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
      if(!keys.has(key)) keys.set(key,{id:id||'',name:name||'科目待確認',periods:[],lessons:[],other:[]});
      return keys.get(key);
    }
    const own = r=>(!r.teacherId||r.teacherId===row.teacherId) && (!r.studentId||r.studentId===row.studentId);
    const within = l=>own(l) && (l.date>=h.reviewFrom || l.passRestored===true) && l.date<=h.reviewThrough;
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
        const host=show('核對上課證',data.row.teacherName+' · 近半年');
        openCard(host,data,close);
      } catch(e) {
        if(!dead && current===request) show('核對上課證','無法顯示').textContent=e.message||'無法開啟，請稍後再試。';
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

  // Only receive the selected pass and a close handler. Neither the teacher
  // portal nor the manager trial passes a submission client into this view.
  function openCard(host,data,close){
    const {history:h,row}=data;
    if(!row?.studentId || !Array.isArray(h?.periods) || !Array.isArray(h.lessons) ||
       !h.reviewFrom || !h.reviewThrough)throw Error('這筆上課證資料不完整，請重新讀取。');
    const groups=subjects(data);
    const dlg=host.closest('dialog');
    let origin=0;
    host.innerHTML='<div class="prt-edit"><div class="prb-card"></div><div class="prt-bottom"></div></div><div class="prt-review" hidden></div>';
    const $=s=>host.querySelector(s),edit=$('.prt-edit'),result=$('.prt-review');
    global.PassReviewCard.render($('.prb-card'),{student:{id:row.studentId,name:row.studentName},history:h});
    function stage(html,back=true){
      if(!edit.hidden)origin=dlg.scrollTop;
      edit.hidden=true;
      result.hidden=false;
      result.innerHTML=html+(back?'<button type="button" data-back>返回修改</button>':'')+
        '<button type="button" data-end>結束試用</button>';
      if(back)$('[data-back]').onclick=()=>{
        result.hidden=true;edit.hidden=false;dlg.scrollTop=origin;
        dlg.querySelector('h2').focus({preventScroll:true});
      };
      $('[data-end]').onclick=close;
      dlg.scrollTop=0;
      result.querySelector('h3').tabIndex=-1;
      result.querySelector('h3').focus({preventScroll:true});
    }
    global.PassReviewBottom.mount($('.prt-bottom'),{groups,through:h.reviewThrough,trial:true,
      onForgot:()=>stage('<h3>本次暫緩核對</h3><p>下次上課再核對。試用中不會發出提醒。</p>'),
      onOk:()=>stage('<h3>核對無誤</h3><p>模擬完成，原收費與上課紀錄不變。</p>'),
      onReport:report});
    function summaryLine(kind,item,unit){
      if(item.type==='same')return '';
      const earlier=item.unknown && (item.unknown===item.n
        ? `近半年紙本和線上紀錄相符，仍找不到${item.type==='extra'?'多記':'少記'}的日期。`
        : `另有 ${item.unknown} ${unit}已核對近半年紙本和線上紀錄，仍找不到日期。`);
      return `<div class="prt-summary"><small>${kind}</small><b>${esc(item.label)}</b>
        ${item.dates.length?`<p>${esc(item.dates.map(date).join('、'))}</p>`:''}
        ${earlier?`<p>${esc(earlier)}差異可能在半年前，交由教室核對。</p>`:''}</div>`;
    }
    function report({group:g,lesson,fee,note},error){
      const plan=global.PassReviewPlan.project(g.periods,fee.type==='missing'?{dates:fee.dates,unknown:fee.unknown,through:h.reviewThrough}:{});
      const warnings=plan.warnings.slice();
      if(fee.type==='extra')warnings.push('請教室核對收款，保留原交易。');
      if(fee.type==='paper')warnings.push('請由教室核對實體收費章。');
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
      const display=d=>d===global.PassReviewPlan.unknownDate?'補列於近半年紀錄前':esc(date(d));
      const fees=plan.changes.length?`<section class="prt-diff"><h3>學費順移試算</h3><small>日期按先後順序補入，各期學費維持原價。</small>
        ${plan.changes.map(c=>`<div><b>第 ${esc(c.number)} 期 · ${esc(money(c.amount))}</b>
        <p>${display(c.before)} → <strong>${display(c.after)}</strong></p></div>`).join('')}</section>`:'';
      const direction=lesson.type==='extra'?'多':'少';
      const corrections=lesson.n?`<section class="prt-diff"><h3>堂數調整試算</h3>
        <p>線上已用堂數${direction==='少'?'增加':'減少'} ${lesson.n} 堂</p>
        ${lesson.unknown?`<p>其中 ${lesson.unknown} 堂先列在近半年紀錄前，待教室核對。</p>`:''}
        <small>不補造簽到時間，不更動老師薪資。</small></section>`:'';
      const summary='<b>'+esc(g.name)+'</b>'+summaryLine('學費',fee,'次')+summaryLine('上課',lesson,'堂')+(note?`<div class="prt-summary"><small>補充說明</small><p>${esc(note)}</p></div>`:'');
      const review=`<h3>${changed?'教室審核預覽':'核對結果預覽'}</h3>
        <p class="prt-tip">模擬送出完成，沒有建立申請或通知任何人。</p>${summary}${fees}${corrections}`;
      stage(review+(manual?`<div class="prt-warn"><b>待人工核對</b><p>${esc(warnings.join(' '))}</p></div>`:
        `<button type="button" data-simulate class="pra-primary">${changed?'模擬核准':'模擬完成核對'}</button>`));
      if(!manual)$('[data-simulate]').onclick=()=>stage(`<h3>${changed?'模擬核准完成':'模擬核對完成'}</h3>
        <p class="prt-tip">下一步可由老師向家長提供上課資訊。試用中不開放傳送，也不會保留本次調整。</p>${summary}${fees}${corrections}`);
    }
  }
  global.PassReviewTrial=Object.freeze({mount,openCard,subjects});
})(window);
