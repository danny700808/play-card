(function(global){
  'use strict';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const choices={
    lesson:[['same','相符'],['missing','線上少記上課'],['extra','線上多記上課'],['paper','實體證漏蓋，已補寫']],
    fee:[['same','相符'],['missing','線上少記繳費'],['extra','線上多記繳費'],['paper','實體證漏記收費，請教室核對']]
  };
  const action=type=>type==='extra'?'多記':'少記';
  const unit=k=>k==='fee'?'次':'堂';
  const total=(k,type,n)=>`線上累計${action(type)} ${n} ${unit(k)}`;
  const pad=n=>String(n).padStart(2,'0');
  const options=(length,suffix)=>Array.from({length},(_,i)=>
    `<option value="${pad(i+1)}">${i+1} ${suffix}</option>`).join('');
  function part(kind,year,lastMonth){
    const word=kind==='fee'?'繳費':'上課';
    return `<div data-kind="${kind}"><label><span>${kind==='fee'?'學費':'上課'}</span>
        <select name="${kind}">${choices[kind].map(([v,text])=>`<option value="${v}">${text}</option>`).join('')}</select></label>
      <div class="prb-extra" hidden>
        <label><span data-count-label></span><select name="${kind}Count"><option value="1">1 ${unit(kind)}</option><option value="2">2 ${unit(kind)}</option></select></label>
        ${[1,2].map(i=>`<div class="prb-date" role="group" aria-label="${word}紀錄 ${i}">
          <b data-date-label></b>
          <div class="prb-ymd">
            <label><span>年份</span><select name="${kind}Year${i}" disabled><option value="${year}">${year} 年</option></select></label>
            <label><span>月份</span><select name="${kind}Month${i}"><option value="">請選月份</option>${options(lastMonth,'月')}</select></label>
            <label><span>日期</span><select name="${kind}Day${i}"><option value="">請選日期</option></select></label>
          </div>
          <label class="prb-undated"><input type="checkbox" name="${kind}Unknown${i}"><span></span></label>
        </div>`).join('')}
        <small class="prb-earlier">差異可能在半年前，勾選後免填日期，由教室核對。</small>
      </div></div>`;
  }
  // No storage, network or session access. The caller provides the endpoint
  // appropriate to this surface, including the local-only rehearsal.
  function mount(host,{groups,through,trial=false,onOk,onReport,onForgot}){
    // Use the review cutoff in Taipei, independent of the phone's calendar and time zone.
    const [year,lastMonth,lastDay]=through.split('-').map(Number);
    const prefix=trial?'模擬':'';
    host.classList.add('prb');
    host.innerHTML=`<div class="prb-actions">
        <button type="button" class="prb-ok" data-ok>核對無誤，${prefix}送出</button>
        <button type="button" data-issue aria-expanded="false">有差異，回報</button>
      </div>
      <form hidden autocomplete="off">
        <b>哪裡有差異？</b>
        ${groups.length>1?`<label><span>科目</span><select required name="course"><option value="">請選擇</option>${groups.map((g,i)=>`<option value="${i}">${esc(g.name)}</option>`).join('')}</select></label>`:''}
        ${part('fee',year,lastMonth)}${part('lesson',year,lastMonth)}
        <label class="prb-note">補充說明（選填）<textarea name="note" rows="5" maxlength="500" placeholder="可補充紙本和線上紀錄有哪些不同。"></textarea></label>
        <p role="alert"></p>
        <button type="submit" class="prb-ok">${prefix}送交教室核對</button>
        <button type="button" data-cancel>返回</button>
      </form>
      ${onForgot?'<button type="button" data-forgot>今天沒帶上課證</button>':''}`;
    const $=s=>host.querySelector(s), form=$('form'), fields=form.elements, issue=$('[data-issue]');
    const err=$('[role=alert]');
    function toggle(open){
      $('.prb-actions').hidden=open;
      form.hidden=!open;
      if(onForgot)$('[data-forgot]').hidden=open;
      issue.setAttribute('aria-expanded',String(open));
      (open?form:issue).scrollIntoView?.({block:'nearest'});
    }
    $('[data-ok]').onclick=()=>{if(form.hidden)onOk();};
    issue.onclick=()=>toggle(true);
    $('[data-cancel]').onclick=()=>toggle(false);
    if(onForgot)$('[data-forgot]').onclick=onForgot;
    for(const section of form.querySelectorAll('[data-kind]')){
      const k=section.dataset.kind,extra=section.querySelector('.prb-extra'),count=fields[k+'Count'];
      function update(){
        const type=fields[k].value,show=['missing','extra'].includes(type),n=Number(count.value);
        extra.hidden=count.disabled=!show;
        extra.querySelector('[data-count-label]').textContent=action(type)+(k==='fee'?'幾次？':'幾堂課？');
        extra.querySelectorAll('.prb-date').forEach((item,i)=>{
          const month=fields[k+'Month'+(i+1)],day=fields[k+'Day'+(i+1)],unknown=fields[k+'Unknown'+(i+1)];
          item.hidden=unknown.disabled=!show || i>=n;
          item.querySelector('[data-date-label]').textContent=action(type)+'的是哪一天？'+(n===2?`（${i+1}／2）`:'');
          item.querySelector('.prb-undated span').textContent=n===1
            ? `近半年紙本和線上紀錄相符，但${total(k,type,n)}，找不到日期`
            : `${total(k,type,n)}，核對近半年紙本和線上紀錄後，仍找不到這${k==='fee'?'筆':'堂課'}的日期`;
          item.querySelector('.prb-ymd').hidden=unknown.checked;
          month.disabled=item.hidden || unknown.checked;
          month.required=!month.disabled;
          const m=Number(month.value);
          const length=!m?0:m===lastMonth?lastDay:new Date(Date.UTC(year,m,0)).getUTCDate();
          // Keep a valid selection when changing month. Never roll an invalid day into the next month.
          if(day.options.length!==length+1){
            const previous=day.value;
            day.innerHTML='<option value="">請選日期</option>'+options(length,'日');
            day.value=Number(previous)<=length?previous:'';
          }
          day.disabled=month.disabled || !m;
          day.required=!day.disabled;
        });
      }
      section.onchange=update;
      update();
    }
    function read(k){
      const type=fields[k].value, dates=[];
      let unknown=0;
      if(['missing','extra'].includes(type))for(let i=1;i<=Number(fields[k+'Count'].value);i++){
        if(fields[k+'Unknown'+i].checked)unknown++;
        else dates.push([year,fields[k+'Month'+i].value,fields[k+'Day'+i].value].join('-'));
      }
      const n=dates.length+unknown;
      return {type,dates,unknown,n,label:n?total(k,type,n):choices[k].find(o=>o[0]===type)[1]};
    }
    form.oninput=()=>{err.textContent='';};
    form.onsubmit=e=>{
      e.preventDefault();
      if(form.hidden || !form.reportValidity())return;
      const fee=read('fee'),lesson=read('lesson');
      if(fee.type==='same' && lesson.type==='same'){
        err.textContent='請選擇學費或上課的差異。';
        return;
      }
      if(new Set(fee.dates).size!==fee.dates.length){
        err.textContent='繳費日期重複，請再核對一次。';
        return;
      }
      onReport({group:groups[Number(fields.course?.value||0)],lesson,fee,note:fields.note.value.trim()},err);
    };
  }
  global.PassReviewBottom={mount};
})(window);
