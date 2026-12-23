(function(global){
  'use strict';
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const choices={
    lesson:[['same','相符'],['missing','線上少記上課'],['extra','線上多記上課'],['paper','實體證漏蓋，已補寫']],
    fee:[['same','相符'],['missing','線上少記繳費'],['extra','線上多記繳費'],['paper','實體證漏記收費，請教室核對']]
  };
  function part(kind,through){
    const word=kind==='fee'?'繳費':'上課',unit=kind==='fee'?'次':'堂';
    return `<div data-kind="${kind}"><label><span>${kind==='fee'?'學費':'上課'}</span>
        <select name="${kind}">${choices[kind].map(([v,text])=>`<option value="${v}">${text}</option>`).join('')}</select></label>
      <div class="prb-extra" hidden>
        <label><span>相差</span><select name="${kind}Count"><option value="1">1 ${unit}</option><option value="2">2 ${unit}</option></select></label>
        ${[1,2].map(i=>`<div class="prb-date" role="group" aria-label="${word}紀錄 ${i}"><label><span>${word}日<em> ${i}</em></span><input type="date" min="1900-01-01" max="${esc(through)}" name="${kind}Day${i}"></label>
          <label class="prb-undated"><input type="checkbox" name="${kind}Unknown${i}">
            <span data-single>近半年紙本和線上紀錄相符，但累計仍差 1 ${unit}</span>
            <span data-pair>已核對近半年紙本和線上紀錄，仍查不到這${kind==='fee'?'筆繳費':'堂課'}的日期</span>
          </label></div>`).join('')}
        <small class="prb-earlier">差異可能在半年前，勾選後免填日期，由教室核對。</small>
      </div></div>`;
  }
  // No storage, network or session access. The caller provides the endpoint
  // appropriate to this surface, including the local-only rehearsal.
  function mount(host,{groups,through,trial=false,onOk,onReport,onForgot}){
    const prefix=trial?'模擬':'';
    host.classList.add('prb');
    host.innerHTML=`<div class="prb-actions">
        <button type="button" class="prb-ok" data-ok>核對無誤，${prefix}送出</button>
        <button type="button" data-issue aria-expanded="false">有差異，回報</button>
      </div>
      <form hidden autocomplete="off">
        <b>哪裡有差異？</b>
        ${groups.length>1?`<label><span>科目</span><select required name="course"><option value="">請選擇</option>${groups.map((g,i)=>`<option value="${i}">${esc(g.name)}</option>`).join('')}</select></label>`:''}
        ${part('fee',through)}${part('lesson',through)}
        <label class="prb-note">補充說明（選填）<textarea name="note" rows="5" maxlength="500" placeholder="例如：實體證 3/25 有收費章，線上少一筆。"></textarea></label>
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
        const show=['missing','extra'].includes(fields[k].value);
        extra.hidden=count.disabled=!show;
        extra.querySelectorAll('.prb-date').forEach((item,i)=>{
          const stamp=fields[k+'Day'+(i+1)],unknown=fields[k+'Unknown'+(i+1)];
          item.hidden=unknown.disabled=!show || i>=Number(count.value);
          const pair=count.value==='2';
          item.querySelector('em').hidden=!pair;
          item.querySelector('[data-pair]').hidden=!pair;
          item.querySelector('[data-single]').hidden=pair;
          stamp.closest('label').hidden=unknown.checked;
          stamp.disabled=item.hidden || unknown.checked;
          stamp.required=!stamp.disabled;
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
        else dates.push(fields[k+'Day'+i].value);
      }
      return {type,dates,unknown,n:dates.length+unknown,label:choices[k].find(o=>o[0]===type)[1]};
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
