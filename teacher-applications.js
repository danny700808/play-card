(function(global){
  'use strict';
  const byId = id => document.getElementById(id);
  const valid = v => /^[0-9]+$/.test(v) && Number(v)>0 && Number(v)<=1000000;
  const money = n => 'NT$'+Number(n).toLocaleString('zh-TW');
  const states = {pending:'待審核',approved:'已核准',rejected:'已退回'};
  const kind = item => item.type==='deduction'?'扣款':'獎勵';
  function node(tag, cls, text){
    const el=document.createElement(tag);
    el.className=cls;
    el.textContent=text;
    return el;
  }
  function record(item, manage){
    const card=node('article','edu-record','');
    card.dataset.eduType=item.type==='deduction'?'deduction':'reward';
    const head=node('div','edu-head','');
    head.append(node('b','',[item.teacherName,kind(item),item.studentName].filter(Boolean).join(' · ')),
      node('span','edu-badge '+item.status,states[item.status]));
    card.append(head,node('p','edu-desc',item.description));
    const amount=item.status==='approved'?'核定 '+money(item.approvedAmount):
      item.requestedAmount?'申請 '+money(item.requestedAmount):item.status==='pending'?'待教室核定':'由教室核定';
    card.append(node('strong',item.status==='pending'&&!item.requestedAmount?'edu-wait':'',amount));
    if(item.status==='approved'&&item.requestedAmount&&item.requestedAmount!==item.approvedAmount)
      card.append(node('small','','原申請金額　'+money(item.requestedAmount)));
    if(item.returnReason)card.append(node('p','edu-desc','退回原因　'+item.returnReason));
    const dates=node('div','edu-dates','');
    dates.append(node('small','','申請　'+item.createdAtText));
    if(item.reviewedAtText)dates.append(node('small','','審核　'+item.reviewedAtText));
    card.append(dates);
    if(manage){
      const btn=node('button',item.status==='pending'?'edu-primary':'edu-link',item.status==='pending'?'審核':'查看紀錄');
      btn.type='button';
      btn.onclick=()=>manage(item);
      card.append(btn);
    }
    return card;
  }
  function history(read,manage){
    const list=byId('eduList'),result=byId('eduResult'),more=byId('eduMore');
    let revision=0,cursor='';
    function clear(){
      revision++;
      cursor='';
      list.replaceChildren();
      more.hidden=true;
      result.textContent='';
    }
    async function load(append=false,message=''){
      if(!append)clear();
      const seq=++revision;
      more.disabled=true;
      result.textContent='讀取中…';
      try{
        const page=await read(cursor);
        if(seq!==revision)return;
        page.requests.forEach(row=>list.append(record(row,manage)));
        cursor=page.cursor;
        more.hidden=!cursor;
        result.textContent=message || (list.childElementCount ? (manage?'共 '+page.total+' 筆':'') : '目前沒有申請紀錄。');
      }catch(error){
        if(seq===revision)result.textContent=(message?message+'　':'')+error.message;
      }finally{if(seq===revision)more.disabled=false;}
    }
    more.onclick=()=>load(true);
    return {load,clear};
  }

  // Downsize phone photos before transmission. Only the re-encoded image is sent.
  async function photoData(file){
    if(!file)throw Error('請選擇商品照片。');
    const url=URL.createObjectURL(file),img=new Image();
    try{
      img.src=url;
      try{await img.decode();}catch(_){throw Error('無法讀取照片，請改用 JPG 或 PNG。');}
      const canvas=document.createElement('canvas');
      for(const side of [1600,1200,900,640]){
        const scale=Math.min(1,side/Math.max(img.naturalWidth,img.naturalHeight));
        canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
        canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='#fff';
        ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        const data=canvas.toDataURL('image/jpeg',0.83);
        if(data.length<900000&&data.startsWith('data:image/jpeg;base64,'))return data;
      }
      throw Error('照片太大，請重新拍攝。');
    }finally{URL.revokeObjectURL(url);}
  }

  function teacher({invoke,session}){
    const modal=byId('bonusRequestModal'),form=byId('bonusRequestForm'),fields=form.elements;
    const past=byId('eduPast'),toggle=byId('eduHistory'),notice=byId('eduNotice'),submit=byId('eduSubmit');
    const preview=()=>session()==='readonly-preview';
    let student,account,type,busy=false,requestId;
    const rpc=payload=>invoke('coursePortalTeacherBonusRequest',{sessionToken:account,...payload});
    const log=history(cursor=>rpc({action:'history',cursor}));
    const impact=node('p','edu-effect','');
    impact.setAttribute('role','status');
    form.querySelector('.edu-switch').after(impact);
    const submitLabel=()=> '送出'+kind({type})+'申請';
    function setDeferred(){
      const off=type==='reward'&&fields.deferAmount.checked;
      fields.amount.disabled=off;
      fields.amount.required=!off;
      if(off)fields.amount.value='';
      fields.amount.placeholder=off?'待教室核定':type==='reward'?'請輸入應得獎金':'請輸入扣款金額';
      byId('eduExample').hidden=off;
      byId('eduDeferred').hidden=!off;
    }
    function changeKind(next){
      if(busy)return;
      type=next;
      const reward=type==='reward';
      form.reset();
      requestId=crypto.randomUUID();
      form.dataset.eduType=type;
      submit.textContent=submitLabel();
      impact.textContent=reward?'獎勵核准後，會加計當月薪資。':'扣款核准後，會從當月薪資扣除。';
      form.querySelectorAll('[data-kind]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.kind===type)));
      byId('eduPerson').hidden=byId('eduReward').hidden=!reward;
      byId('eduChoice').hidden=byId('eduAmountHelp').hidden=!reward;
      if(reward)fields.amount.setAttribute('aria-describedby','eduAmountHelp');
      else fields.amount.removeAttribute('aria-describedby');
      byId('bonusStudentName').textContent=reward?student.name:'';
      byId('eduDescLabel').textContent=reward?'獎勵項目':'扣款事由';
      fields.description.placeholder=reward?'請簡述商品名稱，例如課本、移調夾':'請填寫扣款事由，例如自購教材';
      byId('eduAmountLabel').textContent=kind({type})+'金額';
      fields.photo.required=reward;
      fields.photo.disabled=!reward||preview();
      byId('eduPhotoText').textContent='拍照或選擇照片';
      setDeferred();
      notice.textContent=preview()?'唯讀預覽，請用授課老師帳號送出申請。':'';
      submit.disabled=preview();
    }
    function showRecords(show,message=''){
      form.hidden=show;
      past.hidden=!show;
      byId('eduTitle').textContent=show?'申請紀錄':'教務申請';
      toggle.hidden=!student||preview();
      toggle.textContent=show?'返回申請':'申請紀錄';
      modal.scrollTop=0;
      if(show){
        if(preview()){byId('eduResult').textContent='請使用老師帳號查看個人申請。';return;}
        log.load(false,message);
      }else log.clear();
    }
    function open(target){
      account=session();
      student=target;
      if(student)changeKind('reward');
      showRecords(!student);
      modal.showModal();
    }
    fields.deferAmount.onchange=setDeferred;
    fields.photo.onchange=()=>{byId('eduPhotoText').textContent=fields.photo.files.length?'已選擇照片，點此更換':'拍照或選擇照片';};
    form.querySelectorAll('[data-kind]').forEach(b=>b.onclick=()=>{if(type!==b.dataset.kind)changeKind(b.dataset.kind);});
    toggle.onclick=()=>showRecords(!form.hidden);
    byId('closeBonusRequest').onclick=()=>{if(!busy)modal.close();};
    modal.oncancel=e=>{if(busy)e.preventDefault();};
    modal.onclose=()=>{form.reset();log.clear();student=null;account=null;};
    form.onsubmit=async e=>{
      e.preventDefault();
      if(busy||preview()||form.hidden||!student)return;
      const reward=type==='reward',deferAmount=reward&&fields.deferAmount.checked;
      const description=fields.description.value.trim(),value=fields.amount.value;
      if(!description){notice.textContent=reward?'請填寫商品名稱。':'請填寫扣款事由。';return;}
      if(!deferAmount&&!valid(value)){notice.textContent='請填寫 1 至 1,000,000 元的整數。';return;}
      busy=toggle.disabled=byId('eduFields').disabled=byId('closeBonusRequest').disabled=true;
      submit.textContent='送出中…';
      notice.textContent='';
      try{
        const payload={action:'submit',type,requestId,description,deferAmount,amount:deferAmount?null:Number(value)};
        if(reward){
          payload.studentId=student.id;
          payload.photoData=await photoData(fields.photo.files[0]);
        }
        if(!account||session()!==account)throw Error('登入狀態已變更，請重新開啟。');
        const response=await rpc(payload);
        if(session()!==account){modal.close();return;}
        busy=false;
        changeKind(type);
        showRecords(true,response.message);
      }catch(error){notice.textContent=error.message;}
      finally{
        busy=toggle.disabled=byId('eduFields').disabled=byId('closeBonusRequest').disabled=false;
        submit.textContent=submitLabel();
      }
    };
    return {open};
  }

  function manager(){
    const modal=byId('eduReview'),form=byId('eduDecision'),reject=byId('eduRejectForm');
    const input=form.elements.amount,approve=byId('eduApprove'),proof=byId('eduProof'),image=byId('eduImage');
    const tabs=document.querySelectorAll('[data-status]'),notice=byId('eduReviewNotice');
    let status='pending',current=null,busy=false;
    async function call(name,data){
      await global.YZManagerAuth.requireManager({next:'teacher-applications-admin.html'});
      return global.CoursePortal.call(name,data);
    }
    const log=history(cursor=>call('coursePortalAdminBonusRequests',{status,cursor}),inspect);
    function updateAmount(){
      const ok=valid(input.value);
      approve.disabled=busy||!ok;
      byId('eduImpact').textContent=ok?'核准後將從當月薪資扣除 '+money(input.value)+'。':'請輸入 1 至 1,000,000 元的整數。';
      if(!input.value)byId('eduImpact').textContent='填寫核定金額後才可核准。';
      if(ok&&current.type==='reward')byId('eduImpact').textContent='核准後將加計當月獎勵 '+money(input.value)+'，並透過 LINE 通知老師本人。';
    }
    function inspect(item){
      current=item;
      byId('eduTitle').textContent=item.status==='pending'?'審核申請':'申請紀錄';
      byId('eduSummary').replaceChildren(record(item));
      notice.textContent='';
      image.hidden=true;
      image.removeAttribute('src');
      byId('eduProofMessage').textContent='';
      proof.open=false;
      proof.hidden=!item.hasPhoto;
      form.hidden=item.status!=='pending';
      reject.hidden=true;
      reject.reset();
      input.value=item.requestedAmount||'';
      updateAmount();
      modal.showModal();
      if(!form.hidden&&!input.value)input.focus();
    }
    proof.ontoggle=async()=>{
      if(!proof.open||!current||image.hasAttribute('src'))return;
      const source=current;
      const progress=byId('eduProofMessage');
      progress.textContent='照片讀取中…';
      try{
        const response=await call('coursePortalAdminBonusRequests',{action:'photo',id:source.id});
        if(current!==source)return;
        if(!response.photoData){progress.textContent='此筆申請沒有附照片。';return;}
        image.src=response.photoData;
        image.hidden=false;
        progress.textContent='';
      }catch(error){if(current===source)progress.textContent=error.message;}
    };
    async function decide(event){
      event.preventDefault();
      const accept=event.currentTarget===form;
      if(busy||current?.status!=='pending'||event.currentTarget.hidden)return;
      if(accept&&!valid(input.value)){updateAmount();return;}
      const decision=accept?{action:'approve',amount:Number(input.value)}:
        {action:'reject',returnReason:reject.elements.reason.value.trim()};
      busy=byId('eduCancel').disabled=byId('eduReviewFields').disabled=byId('eduReject').disabled=byId('eduBack').disabled=true;
      notice.textContent='處理中…';
      try{
        const res=await call('coursePortalAdminApproveBonus',{id:current.id,...decision});
        modal.close();
        log.load(false,res.message);
      }catch(error){notice.textContent=error.message;}
      finally{
        busy=byId('eduCancel').disabled=byId('eduReviewFields').disabled=byId('eduReject').disabled=byId('eduBack').disabled=false;
      }
    }
    byId('eduCancel').onclick=()=>{if(!busy)modal.close();};
    modal.oncancel=e=>{if(busy)e.preventDefault();};
    modal.onclose=()=>{current=null;image.removeAttribute('src');};
    form.onsubmit=reject.onsubmit=decide;
    input.oninput=updateAmount;
    byId('eduReturn').onclick=()=>{form.hidden=true;reject.hidden=false;notice.textContent='';reject.elements.reason.focus();};
    byId('eduBack').onclick=()=>{form.hidden=false;reject.hidden=true;notice.textContent='';updateAmount();};
    byId('eduRefresh').onclick=()=>log.load();
    tabs.forEach(button=>button.onclick=()=>{
      status=button.dataset.status;
      tabs.forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
      log.load();
    });
    log.load();
  }
  global.TeacherApplications={teacher,manager};
})(window);
