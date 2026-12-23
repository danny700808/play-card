(function (global) {
  'use strict';

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
  const money = value => 'NT$' + Number(value || 0).toLocaleString('zh-TW');
  const periodLabel = p => (p.subjectName || '課程') + ' · 第 ' + (p.systemPeriodNo || p.periodNo || 1) + ' 期';
  const label = row => row?.status === 'pending' && !row.checked ? '待確認' :
    ({open:'待核對', forgot:'未帶證', pending:'審核中', photo:'待補照片', returned:'已退回', done:'已核對'})[row?.status] || '查看進度';
  const button = (action, text, style = '') =>
    '<button type="button" class="pr-btn ' + style + '" data-pr="' + action + '">' + esc(text) + '</button>';
  const asStudent = row => ({id: row.studentId || row.id, name: row.studentName || row.name});
  const reminderTitle = '今日核對課表提醒';
  const reminderIntro = '請對照實體上課證，將核對結果送交教室審核。審核通過後，就能邀請家長綁定。';
  const feedback = {
    forgot:'下次上課請提醒學生攜帶上課證。',
    done:'教室已核准。請點「邀請家長綁定」，取得專屬連結後私訊家長。',
    bound:'已完成綁定，之後不再提醒。',
    pending:'已送交教室審核。審核結果會顯示在「課表」和「我的學生」，通過後即可邀請家長綁定。'
  };
  const currentDay = () => new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Taipei'}).format(new Date());
  const displayDate = date => String(date || '').replaceAll('-','/');
  function lessonText(lesson) {
    const kind = ({leave:'請假',absent:'曠課',cancelled:'取消',correction_pending:'待補登'})[lesson.status] ||
      (lesson.late ? '補簽到' : ['attended','present','checked_in','normal'].includes(lesson.status) ? '已簽到' : '未簽到');
    return [lesson.startTime,kind,lesson.deducted===false?'不扣堂':''].filter(Boolean).join(' ');
  }
  function wireDateLookup(root,history,lines) {
    const input=root.querySelector('input'),result=root.querySelector('[role=status]');
    const showMatches=()=>{
      const value=input.value;
      result.replaceChildren();
      for(const line of lines)line.el.classList.remove('pr-hit');
      if(!value)return;
      if(value<input.min||value>input.max){
        result.textContent='請選擇核對期間內的日期。';
        return;
      }
      const add=(text,el)=>{
        const item=document.createElement(el?'button':'p');
        if(el){
          el.classList.add('pr-hit');
          item.type='button';
          item.onclick=()=>el.scrollIntoView({block:'center'});
        }
        item.textContent=text+(el?' ↓':'');
        result.append(item);
      };
      for(const {p,el} of lines){
        const events=history.lessons.filter(l=>l.periodId===p.id&&l.date===value).map(lessonText);
        if(p.transactions?.some(t=>t.date===value&&t.type!=='refund'))events.push('已繳費');
        if(events.length)add(periodLabel(p)+'　'+events.join('、'),el);
      }
      for(const lesson of history.otherLessons||[])if(lesson.date===value)add(lessonText(lesson)+'（未連結期別）');
      if(!result.childElementCount)result.textContent='當天查無上課或繳費紀錄。請再比對實體證，舊資料可能不完整。';
    };
    input.onchange=showMatches;
    input.oninput=showMatches;
  }

  function task(row, day) {
    if (row.status === 'done') return row.canInvite && !row.bound ? 'invite' : '';
    if (row.status === 'forgot' && row.forgotDate === day) return '';
    if (row.status === 'pending' && row.checked) return '';
    return ['open','forgot','pending','returned','photo'].includes(row.status) ? 'review' : '';
  }
  // Only today's actual teacher schedule can generate a popup. Multiple lessons
  // for one student still produce just one item, at the first applicable time.
  function scheduled(rows, events, day, closed) {
    if (closed) return [];
    const available = new Map(rows.map(row => [row.studentId, row]));
    const result = [];
    const lessons = events.filter(e => e.own && e.date === day && e.active !== false &&
      ['scheduled','attended','present','normal','checked_in'].includes(e.status || 'scheduled') && e.type !== 'rental');
    lessons.sort((a,b) => String(a.startTime).localeCompare(String(b.startTime)));
    for (const lesson of lessons) {
      for (const id of lesson.studentIds || []) {
        const row = available.get(id);
        if (row && task(row, day)) {
          result.push({...row, startTime:lesson.startTime, subjectName:lesson.subjectName});
          available.delete(id);
        }
      }
    }
    return result;
  }

  // Strip camera metadata. Never cache this photo in localStorage or in a list.
  async function encodePhoto(file) {
    const url = URL.createObjectURL(file), img = new Image();
    try {
      img.src = url;
      try { await img.decode(); } catch (_) { throw Error('照片無法讀取，請改選 JPG 或 PNG。'); }
      const canvas = document.createElement('canvas');
      for (const size of [1800, 1440, 1100, 900, 640]) {
        const scale = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        const value = canvas.toDataURL('image/jpeg', .84);
        if (value.length <= 800000 && value.startsWith('data:image/jpeg;base64,')) return value;
      }
      throw Error('照片太大，請重新拍攝。');
    } finally { URL.revokeObjectURL(url); }
  }

  function create({api, openBinding, onChange, rehearsal=false, live=false, today = currentDay, account = () => '', readOnly = () => false}) {
    const modal = document.createElement('dialog');
    modal.className = 'pr-dialog';
    modal.setAttribute('aria-labelledby', 'pr-title');
    document.body.append(modal);
    const find = query => modal.querySelector(query);
    let rows = new Map(), listVersion = 0, sequence = 0, busy = false;
    let context, day, queue, owner, preview = false;
    const locked = () => preview || readOnly() || account() === 'readonly-preview';
    // Only warm one likely selection. Scope it to this tab, teacher and revision.
    // No student history or photos are written to browser storage.
    let upcoming=null, warmTimer;
    const reusable=id=>upcoming && upcoming.id===id && upcoming.owner===account() &&
      upcoming.expires>Date.now() && upcoming.version===rows.get(id)?.version;
    function warm(id) {
      // An approval may replace the whole card while the roster is open.
      if(live || !id || !account() || document.hidden || reusable(id))return;
      const slot={id,owner:account(),version:rows.get(id)?.version,expires:Date.now()+18000};
      upcoming=slot;
      slot.read=Promise.resolve().then(()=>api({action:'detail',studentId:id})).catch(()=>null);
      global.setTimeout(()=>{if(upcoming===slot)upcoming=null;},18000);
    }
    function intend(btn,id){
      global.clearTimeout(warmTimer);
      warmTimer=global.setTimeout(()=>{
        if(btn.isConnected&&!modal.open&&!busy)warm(id);
      },200);
    }
    async function readPass(studentId){
      global.clearTimeout(warmTimer);
      const slot=reusable(studentId)?upcoming:null;
      upcoming=null;
      if(slot){
        const cached=await slot.read;
        if(slot.owner!==account())throw Error('請重新登入。');
        if(cached && cached.row?.studentId===studentId && cached.today===(day||today()) &&
          (cached.row.version??0)>=(rows.get(studentId)?.version??0))return cached;
      }
      return api({action:'detail',studentId});
    }

    function close() {
      if (busy && account()===owner) return;
      sequence++;
      global.clearTimeout(warmTimer);
      upcoming=null;
      if (modal.open) modal.close();
      modal.replaceChildren();
      context = queue = null;
    }
    modal.addEventListener('cancel', event => { event.preventDefault(); close(); });
    modal.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });

    function show(title, sub, html, compact = false) {
      modal.classList.toggle('pr-compact', compact);
      modal.innerHTML = '<header class="pr-head"><div><small>' + esc(sub) +
        '</small><h2 id="pr-title" tabindex="-1">' + esc(title) + '</h2></div>' +
        '<button type="button" aria-label="關閉" class="pr-close" data-pr="close">×</button></header>' +
        '<div class="pr-content">' + html + '</div><div role="alert" class="pr-error"></div>';
      if (!modal.open) modal.showModal();
      modal.scrollTop = 0;
      find('#pr-title').focus({preventScroll:true});
    }
    function message(text) {
      const box = find('.pr-error');
      if (!box) return;
      box.textContent = text;
      if (text) box.scrollIntoView?.({block:'nearest'});
    }
    function paint(list) {
      if (Array.isArray(list)) rows = new Map(list.map(row => [row.studentId, row]));
      const roster=document.querySelectorAll('#rosterList [data-student-action]');
      roster.forEach(binding => {
        const id = binding.dataset.studentAction, row = rows.get(id);
        let btn = binding.parentElement.querySelector('[data-pass-review]');
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.dataset.passReview = id;
          btn.className = 'btn pr-roster';
          binding.before(btn);
        }
        const student = {id, name:row?.studentName || binding.parentElement.querySelector('strong')?.textContent || ''};
        btn.onclick = () => open(student);
        btn.onpointerenter = e => {if(e.pointerType==='mouse')intend(btn,id);};
        btn.onpointerleave = () => global.clearTimeout(warmTimer);
        if(roster.length===1 && document.getElementById('rosterSearch')?.value.trim() && !modal.open)intend(btn,id);
        const caption = rehearsal ? '試用' : locked() ? '唯讀試用' :
          live && row?.status==='done' ? '已通過' : live && row?.status==='pending' ? '審核中' : label(row);
        btn.dataset.status = row?.status || '';
        const action = live && row?.status==='done' ? '上課證' : '核對課表';
        btn.innerHTML = '<span>' + action + '</span><small>' + esc(caption) + ' ›</small>';
        btn.setAttribute('aria-label', student.name + '，' + action + '，' + caption);
        binding.dataset.reviewLocked = row?.canInvite === false ? 'yes' : 'no';
      });
    }
    async function refresh() {
      const version = ++listVersion, key = account();
      const result = await api({action:'list'});
      if (version !== listVersion || key !== account()) return null;
      if ((result.enabled === true || result.readOnly === true) && Array.isArray(result.rows)) {
        preview = result.readOnly === true;
        day = result.today;
        paint(result.rows);
        // Refresh a waiting receipt when the classroom decides, never a draft.
        if(live && !busy && modal.open && context?.row?.status==='pending' && owner===key){
          const latest=rows.get(context.row.studentId);
          if(latest && ['done','returned'].includes(latest.status))open(latest);
        }
      }
      return result;
    }
    function saveRow(row) {
      listVersion++;
      rows.set(row.studentId, row);
      paint();
    }
    function invite(row) {
      if (rehearsal || locked() || !row.canInvite || row.status !== 'done' || account() !== owner) return;
      close();
      openBinding(asStudent(row));
    }
    function back() {
      return queue ? button('queue','回今日名單','pr-link') : button('close','關閉','pr-link');
    }
    function nextRow(id) {
      const pool = queue ? queue.map(item => rows.get(item.studentId) || item) : [...rows.values()];
      const index = pool.findIndex(r => r.studentId===id);
      return pool.slice(index+1).concat(pool.slice(0,index)).find(r => r.studentId!==id && task(r,day)==='review');
    }
    function queueGroups(visible,sample=false) {
      const groups = [['review','待核對'], ['invite','待綁定']];
      return groups.map(([kind,title]) => {
        const selected = visible.filter(row => task(row, day || today()) === kind);
        if (!selected.length) return '';
        const entries = selected.map(row => {
          const desc = kind === 'invite' ? '邀請家長' : label(row);
          const start = sample ? '<div class="pr-student">' :
            '<button type="button" class="pr-student" data-pr-student="' + esc(row.studentId) + '">';
          return start +
            '<span><b>' + esc(row.studentName) + '</b><small>' + esc([row.startTime,row.subjectName].filter(Boolean).join(' · ')) +
            '</small></span><span>' + esc(desc) + (sample ? '</span></div>' : ' ›</span></button>');
        });
        return '<section class="pr-group pr-' + kind + '"><h3>' + title + ' <span>' + selected.length +
          '</span></h3>' + entries.join('') + '</section>';
      }).join('');
    }
    // An independent example, even on a day with no classes. It neither reads
    // a student nor consumes the daily reminder or creates an invitation.
    function previewMessages() {
      if (busy || modal.open) return;
      const sample = [
        {studentName:'範例學生甲',startTime:'16:00',subjectName:'鋼琴',status:'open'},
        {studentName:'範例學生乙',startTime:'17:00',subjectName:'吉他',status:'done',canInvite:true}
      ];
      const responses = [['未帶證','forgot'],['等待教室審核','pending'],['核對完成','done'],['已綁定','bound']]
        .map(([title,key])=>'<dt>'+title+'</dt><dd>'+esc(feedback[key])+'</dd>').join('');
      show(reminderTitle, '預覽 · 以下為範例，不會送出訊息',
        '<p>'+reminderIntro+'</p>'+queueGroups(sample,true)+
        '<details class="pr-example"><summary>核對後，老師會看到什麼？</summary><dl>'+responses+'</dl></details>'+
        '<details class="pr-example"><summary>家長綁定邀請範例</summary><p>'+esc(global.previewRosterInvite())+'</p></details>'+
        button('close','關閉預覽','pr-primary')+
        '<small class="pr-foot">有當日課程待核對或待綁定時，課表每天提醒一次。</small>',true);
    }
    function showQueue() {
      const visible = queue.map(item => ({...item, ...rows.get(item.studentId)}))
        .filter(row => task(row, day || today()) && !(rehearsal && row.status==='done'));
      const html = queueGroups(visible);
      if (!html) { close(); return false; }
      show(reminderTitle, (day || today()).replaceAll('-','/') + '　今日課表',
        '<p>'+(rehearsal?'核對試用中，填寫結果不會送出。':reminderIntro)+'</p>' +
        html + button('close','稍後處理','pr-link') + '<small class="pr-foot">今天不再彈出，可從「我的學生」繼續。</small>', true);
      modal.querySelectorAll('[data-pr-student]').forEach(btn => {
        btn.onclick = () => {
          const row = visible.find(r => r.studentId === btn.dataset.prStudent);
          if (row.status === 'done') invite(row);
          else open(row, true);
        };
      });
      return true;
    }
    function remind(list) {
      if (busy || modal.open || locked()) return false;
      owner = account();
      queue = list;
      list.forEach(row => rows.set(row.studentId, row));
      return showQueue();
    }
    async function open(input, fromQueue = false) {
      if (busy) return;
      if (!fromQueue) queue = null;
      const student = asStudent(input), seq = ++sequence;
      owner = account();
      context = {student,unpaid:new Set()};
      show(student.name, '核對課表', '<p role="status">正在查詢上課與繳費紀錄…</p>', true);
      try {
        const detail = await readPass(student.id);
        if (seq !== sequence || owner !== account()) return;
        if (detail.row?.studentId !== student.id || !Array.isArray(detail.history?.periods) || !Array.isArray(detail.history.lessons)) throw Error('上課證資料不完整，請重新讀取。');
        if(live && (detail.row.version??0)<(rows.get(student.id)?.version??0))throw Error('上課證已更新，請重新讀取。');
        day = detail.today || today();
        if (detail.readOnly === true) preview = true;
        context.row = detail.row;
        context.history = detail.history;
        context.student = asStudent(detail.row);
        saveRow(detail.row);
        if (rehearsal) {
          if (!global.PassReviewTrial?.openCard) throw Error('核對畫面載入失敗，請重新整理。');
          show(detail.row.studentName + ' · 核對課表', '試用 · 近半年 · 不會送出', '<div class="pr-rehearsal"></div>');
          global.PassReviewTrial.openCard(find('.pr-rehearsal'),detail,close);
          return;
        }
        if(live)renderLive(detail);
        else render();
      } catch (error) {
        if (seq !== sequence || owner !== account()) return;
        show(student.name,'無法開啟上課證','<p>' + esc(error.message) + '</p>' + button('reload','重新讀取','pr-primary') + back(),true);
      }
    }

    function reportSummary(request) {
      if(!request)return '';
      const lines=[];
      for(const [item,name,unit] of [[request.fee,'學費','次'],[request.lesson,'上課','堂']]){
        if(!item||item.type==='same')continue;
        const dates=(item.dates||[]).map(date=>date.replace(/^\d{4}-0?(\d+)-0?(\d+)$/,'$1/$2'));
        if(item.unknown)dates.push('找不到日期 '+item.unknown+' '+unit);
        lines.push(name+' · '+(item.type==='paper'?'實體證漏記':
          '線上'+(item.type==='extra'?'多記':'少記')+' '+((item.dates||[]).length+(item.unknown||0))+' '+unit+'（'+dates.join('、')+'）'));
      }
      if(request.fee?.type==='same'&&request.lesson?.type==='same')lines.push('核對無誤');
      const summary=[request.subjectName,...lines].filter(Boolean).join('\n');
      return (summary?'<p>'+esc(summary)+'</p>':'')+
        (request.note?'<details><summary>補充說明</summary><p>'+esc(request.note)+'</p></details>':'');
    }
    function renderLive({row,history,historyKey}) {
      const done=row.status==='done',pending=row.status==='pending',returned=row.status==='returned';
      const request=(row.requests||[]).slice().reverse().find(r=>r.kind==='report' && r.status===row.status);
      const writable=['open','forgot','returned'].includes(row.status)&&!locked()&&!!historyKey;
      const title=done?(row.bound?'核對已通過 · 已綁定':'核對已通過'):pending?'等待教室審核':returned?'教室退回，請重新核對':'正式核對 · 近半年';
      const intro=returned?'<div class="pr-returned"><p>'+esc(request?.reason||'請核對後重新送出。')+'</p>'+reportSummary(request)+'</div>':
        pending?'<section class="pr-sent"><strong>下方為原上課證，回報尚未寫入</strong>'+reportSummary(request)+'</section>':'';
      const next=pending ? nextRow(row.studentId) : null;
      const controls=done&&row.canInvite&&!row.bound&&!locked()?button('invite','邀請家長綁定','pr-primary'):
        pending?(next?button('next','核對下一位 · '+next.studentName,'pr-outline'):'')+button('reload','更新審核進度','pr-link'):'';
      show(row.studentName+(done||pending?' · 上課證':' · 核對課表'),title,intro+
        '<div class="prb-card"></div>'+controls+
        (writable?'<div class="pr-live-form"></div>':
          (!done&&!pending?'<p>目前無法送審，請重新開啟上課證或聯絡教室。</p>':'')+(!done||queue?back():'')));
      global.PassReviewCard.render(find('.prb-card'),{student:asStudent(row),history});
      if(!writable)return;
      const value=item=>item?{type:item.type,dates:item.dates,unknown:item.unknown}:{type:'same',dates:[],unknown:0};
      const send=({group,fee,lesson,note}={})=>write({action:'report',confirmed:true,
        reviewFrom:history.reviewFrom,reviewThrough:history.reviewThrough,historyKey,subjectId:group?.id||'',
        fee:value(fee),lesson:value(lesson),note:note||''});
      global.PassReviewBottom.mount(find('.pr-live-form'),{groups:global.PassReviewTrial.subjects({row,history}),
        through:history.reviewThrough,onForgot:()=>write({action:'forgot'}),onOk:()=>send(),onReport:send});
      find('[data-ok]').textContent='核對無誤，送交教室審核';
      find('.pr-live-form [type=submit]').textContent='送交教室審核';
    }

    function render(notice = '') {
      const {student,row,history,unpaid} = context;
      const requests = row.requests || [];
      const waiting = requests.filter(r => r.status === 'pending');
      const missing = requests.some(r => r.status === 'photo');
      const returned = requests.filter(r => r.status === 'returned');
      const done = row.status === 'done';
      const periods = history.periods.slice().sort((a,b) =>
        String(b.startDate || '').localeCompare(String(a.startDate || '')) ||
        Number(b.systemPeriodNo || b.periodNo) - Number(a.systemPeriodNo || a.periodNo));
      const lines = periods.map((p,index) => {
        const req = requests.find(r => r.periodId === p.id);
        const signed = history.lessons.filter(r => r.periodId === p.id && r.date && r.deducted !== false &&
          ['attended','present','normal','checked_in','absent'].includes(r.status)).sort((a,b)=>a.date.localeCompare(b.date));
        const year = String(signed[0]?.date || p.startDate || day).slice(0,4);
        const short = date => String(date).slice(String(date).startsWith(year+'-') ? 5 : 0).replaceAll('-','/');
        const dates = signed.map(s => short(s.date) + (s.status === 'absent' ? ' 曠' : s.late ? ' 補' : '')).join('、');
        const paidDate = (p.transactions || []).filter(t => t.active !== false && t.type !== 'refund' &&
          (!t.status || t.status==='confirmed') && t.date).map(t=>t.date).sort().at(-1);
        const partial = Number(p.paidAmount)>0 && Number(p.outstandingAmount)>0;
        const held = ['pending_review','onsite_pending'].includes(p.paymentState);
        const question = req?.status==='returned';
        const photo = req?.status==='photo';
        const due = Number(p.outstandingAmount)>0 && !Number(p.paidAmount) && !held &&
          (!req || question) && !done;
        const paid = paidDate ? '已繳 ' + short(paidDate) : '已繳清';
        const state = ({pending:'補登審核中',approved:'已補登 '+short(req?.paidDate),photo:'待補照片',returned:'已退回'})[req?.status] ||
          (partial ? '部分繳費' : held ? (p.paymentState==='onsite_pending'?'待現場繳費':'匯款待確認') :
            Number(p.outstandingAmount)>0 ? '未繳費' : Number(p.expectedAmount)===0 ? '免繳費' : paid);
        const action = photo ? '補上照片' : question ? '修改後重送' : '實體已蓋章，申請補登';
        const actions = photo || due ? '<div class="pr-decisions">' +
          (due ? '<button type="button" class="pr-btn" data-pr="unpaid" aria-pressed="false">確實未繳</button>' : '') +
          button('apply',action,'pr-outline') + '</div>' : '';
        const html = '<article class="pr-period" data-pr-index="' + index + '">' +
          '<div><b>' + esc(periodLabel(p)) + '</b><strong class="' + (photo || due ? 'pr-due' : '') + '">' + esc(state) + '</strong></div>' +
          '<div><small>' + esc(year) + ' 年 · ' + esc(money(p.expectedAmount)) + '</small><small>全期已用 ' +
          esc(p.usedCount || 0) + '／' + esc(p.lessonCount || 4) + ' 堂</small></div>' +
          '<p>' + esc(dates || '近半年查無簽到日期') + '</p>' +
          (p.spansBoundary ? '<small>本期跨越核對起日，只列近半年的日期。</small>' :
            p.partialHistory ? '<small>舊紀錄可能不完整，請比對實體證。</small>' : '') +
          (req?.reason && (photo || question) ? '<p class="pr-due">教室回覆　' + esc(req.reason) + '</p>' : '') +
          actions + '</article>';
        return {p,req,due,photo,html};
      });
      const from=history.reviewFrom, through=history.reviewThrough;
      const periodRange=from&&through?esc(displayDate(from)+' 至 '+displayDate(through)):'';
      const lookup=periodRange ? '<section class="pr-lookup"><b>近半年　'+periodRange+'</b>'+
        '<label>查日期<input type="date" aria-label="查詢上課或繳費日期" min="'+esc(from)+'" max="'+esc(through)+'"></label>'+
        '<div role="status" aria-live="polite"></div>'+
        (history.standardFrom&&from<history.standardFrom?'<small>'+esc(displayDate(history.standardFrom))+' 前的舊資料可能不完整。</small>':'')+
        '</section>' : '';
      const more=(history.otherLessons||[]).map(l=>displayDate(l.date)+' '+lessonText(l));
      const intro = done ? (row.bound ? '核對與綁定都已完成。' : '已完成課表核對。') :
        '實體證漏寫日期，請依簽到紀錄補寫。已蓋收費章但線上未繳，請申請補登。';
      const confirmable = !done && (!row.checked || returned.length || missing);
      const finishText=waiting.length?'確認其餘紀錄，等候審核':periods.length?'近半年核對無誤，確認送出':'以目前線上課表為準，完成核對';
      const submit = confirmable && (periods.length||periodRange) ? '<div class="pr-checks"><small data-pr-remaining></small>' +
        button('finish',finishText,'pr-primary') + '</div>' : '';
      show(student.name + ' · 核對課表', locked() ? '唯讀預覽 · ' + label(row) : label(row),
        (notice ? '<p role="status" class="pr-success">' + esc(notice) + '</p>' : '') +
        (locked() ? '<small>主管預覽僅供檢視，請由授課老師登入後送出。</small>' : '') +
        lookup +
        '<p>' + esc(intro) + '</p>' +
        (more.length?'<p class="pr-info">未連結期別的簽到紀錄<br>'+more.map(esc).join('<br>')+'</p>':'')+
        '<div class="pr-tools">' + button('jump','未繳 0 期','pr-outline') +
          (!done && !row.checked && !requests.length && !locked() ? button('forgot','今天未帶上課證','pr-link') : '') + '</div>' +
        (periods.length ? '<div class="pr-periods">' + lines.map(l=>l.html).join('') + '</div>' +
          '<details class="pr-full"><summary>查看完整上課證</summary><div class="pr-pass"></div></details>' :
          '<p class="pr-warn">近半年查無上課證期別。請確認目前線上課表，無誤即可完成核對。</p>') +
        (missing ? '<p class="pr-warn">請補上教室指定的照片，再完成核對。</p>' : '') +
        (waiting.length ? '<p class="pr-info">' + waiting.length + ' 筆學費補登審核中。' +
          (row.checked ? '全部核准後自動完成核對。' : '請確認其餘紀錄，全部核准後才開放邀請。') + '</p>' : '') +
        (done && !row.bound && row.canInvite && !locked() ? button('invite','邀請家長綁定','pr-primary') : '') +
        back() + submit);
      const full = find('.pr-full');
      if (full) full.ontoggle = () => {
        const host = full.querySelector('.pr-pass');
        if (full.open && !host.firstElementChild) global.StudentClassPass.render(host,
          {student,payload:history,readOnly:true,onAll:async()=>history});
      };
      const jump = find('[data-pr=jump]'), finish = find('[data-pr=finish]');
      const pending = () => lines.filter(l=>l.photo || (l.due && !unpaid.has(l.p.id)));
      const update = () => {
        const count = pending().length;
        jump.hidden = !count;
        jump.textContent = '未繳 ' + lines.filter(l=>l.due && !unpaid.has(l.p.id)).length + ' 期' + (missing ? ' · 待補照片' : '') + ' ↓';
        if (finish) {
          finish.disabled = locked() || !!count;
          finish.textContent = count ? '還有 '+count+' 筆待處理' : finishText;
          find('[data-pr-remaining]').textContent = count ? '請先確認未繳期別或補齊照片。' :
            returned.length ? '送出後，已選「確實未繳」的退回申請將結束。' :
              (periods.length?'請核對日期、堂數與學費。':'')+'半年前的差異由教室吸收，以線上課表為準。';
        }
      };
      jump.onclick = () => pending()[0]?.el.scrollIntoView({block:'center'});
      lines.forEach((line,i) => {
        const el = line.el = find('[data-pr-index="'+i+'"]');
        const apply = el.querySelector('[data-pr=apply]');
        if (apply) apply.onclick = () => form(line.p,line.req);
        const yes = el.querySelector('[data-pr=unpaid]');
        if (yes) {
          const paintChoice = () => {
            const selected=unpaid.has(line.p.id);
            yes.setAttribute('aria-pressed', String(selected));
            yes.textContent = selected ? '✓ 確實未繳' : '確實未繳';
          };
          paintChoice();
          yes.disabled = locked();
          yes.onclick = () => {
            if (locked()) return;
            if (!unpaid.delete(line.p.id)) unpaid.add(line.p.id);
            paintChoice();
            update();
          };
        }
      });
      if(lookup)wireDateLookup(find('.pr-lookup'),history,lines);
      update();
      if (finish) finish.onclick = () => {
        if (pending().length || locked()) return;
        write({action:'finish',datesChecked:true,feesChecked:true,
          ...(periodRange?{reviewFrom:from,reviewThrough:through}:{}),
          ...(!periods.length?{useOnlineRecord:true}:{}),
          unpaidPeriodIds:lines.filter(l=>l.due&&unpaid.has(l.p.id)).map(l=>l.p.id),
          ...(returned.length ? {dismissReturned:true} : {})});
      };
    }
    function form(period, req) {
      const {student} = context;
      const photoRequired = req?.status === 'photo';
      show('學費補登申請',student.name + ' · ' + periodLabel(period),
        '<div class="pr-summary"><span>本期學費</span><b>' + esc(money(period.expectedAmount)) + '</b></div>' +
        (req?.reason ? '<p class="pr-warn">教室回覆　' + esc(req.reason) + '</p>' : '') +
        '<form class="pr-request"><label>實體上課證收費日期<input type="date" required name="paidDate" max="' +
        esc(day) + '" value="' + esc(req?.paidDate) + '"></label>' +
        '<label>備註（選填）<textarea name="note" rows="2" maxlength="500" placeholder="如有需要，補充說明">' +
        esc(req?.note) + '</textarea></label><label>上課證照片（' + (photoRequired ? '必填' : '選填') + '）' +
        '<input type="file" name="photo" accept="image/*"' + (photoRequired ? ' required' : '') + '></label>' +
        '<small>只拍攝這位學生的上課證，請拍清楚收費日期與印章。</small>' +
        '<p>請確認實體證已蓋收費章，本期學費已繳清。</p>' +
        '<button type="submit" class="pr-btn pr-primary">確認已蓋章，送出補登</button>' +
        button('back','返回上課證','pr-link') + '</form>',true);
      const form = find('form');
      if (locked()) {
        form.querySelectorAll('input,textarea,button[type="submit"]').forEach(el => el.disabled = true);
        find('.pr-summary').insertAdjacentHTML('afterend','<p class="pr-info">主管預覽僅供檢視，請由授課老師登入後送出。</p>');
      }
      form.onsubmit = event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        const fields = form.elements;
        write({action:'submit', periodId:period.id, confirmed:true, note:fields.note.value.trim(),
          paidDate:fields.paidDate.value}, fields.photo.files[0]);
      };
    }
    async function write(fields, file) {
      if (rehearsal || busy || account() !== owner || locked()) return;
      if (live && (!['report','forgot'].includes(fields.action) || !['open','forgot','returned'].includes(context.row.status))) return;
      busy = true;
      const {row} = context;
      const active = [...modal.querySelectorAll('button:enabled,input:enabled,textarea:enabled,select:enabled')];
      active.forEach(el => el.disabled = true);
      message('正在儲存…');
      try {
        if (file) fields.photoData = await encodePhoto(file);
        if (account() !== owner) return;
        const response = await api({...fields, studentId:row.studentId, version:row.version});
        if (account() !== owner) return;
        if (response.row?.studentId !== row.studentId || (fields.action==='report' && response.row?.status!=='pending')) throw Error('無法確認進度，請重新讀取。');
        day = response.today || today();
        context.row = response.row;
        saveRow(response.row);
        if (live && fields.action === 'report') {
          // Show the submitted differences beside the unchanged ledger. Only
          // the server's subsequent approval detail supplies a corrected card.
          renderLive(context);
        } else if (fields.action === 'submit') {
          context.unpaid.delete(fields.periodId);
          context.history = {...context.history, periods:context.history.periods.map(p=>p.id===fields.periodId ?
            {...p, passPaymentPending:true, paymentState:'pending_review'} : p)};
          render(response.row.checked ? '已補件，等待教室審核。' : '已送出補登申請。請繼續核對其他期別並確認。');
        } else {
          const done = response.row.status === 'done', forgot = fields.action === 'forgot';
          const text = forgot ? feedback.forgot : done ?
            (response.row.bound ? feedback.bound : feedback.done) : feedback.pending;
          const next = nextRow(row.studentId);
          if(next&&!locked()) warm(next.studentId);
          show(forgot ? '已記錄未帶證' : done ? '核對完成' : '等待教室審核', row.studentName,
            '<p>' + esc(text) + '</p>' + (done && !response.row.bound && response.row.canInvite ?
            button('invite','邀請家長綁定','pr-primary') : '') +
            (next ? button('next','核對下一位 · ' + next.studentName,'pr-outline') : '') + back(), true);
        }
        onChange?.(response.row);
      } catch (error) {
        message(error.message || '資料未能儲存，請再試一次。');
        if (!find('[data-pr="reload"]')) find('.pr-error')?.insertAdjacentHTML('beforeend',button('reload','重新讀取上課證','pr-link'));
      } finally {
        busy = false;
        active.forEach(el => el.disabled = false);
        if (owner !== account()) close();
      }
    }
    modal.addEventListener('click', event => {
      if (busy) return;
      const action = event.target.closest('[data-pr]')?.dataset.pr;
      if (action === 'close') close();
      if (action === 'back' && !rehearsal && !live) render();
      if (action === 'queue') showQueue();
      if (action === 'next') {
        const next = nextRow(context.row.studentId);
        if (next) open(next, Boolean(queue));
      }
      if (action === 'invite' && context?.row) invite(context.row);
      if (action === 'reload') open(context.student, Boolean(queue));
      if (action === 'forgot') write({action:'forgot'});
    });
    return {paint, refresh, open, remind, previewMessages, close};
  }
  global.TeacherPassReview = Object.freeze({create, scheduled, task});
})(window);
