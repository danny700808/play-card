// Parent portal. The URL identifies a lesson, never an authorization.
// Restore it only in this tab if the normal login redirects to the portal.
(function (w) {
  'use strict';
  const key='youzi.student.lesson.v1';
  const q=new URLSearchParams(location.search);
  let intent;
  try{
    if(/^[a-f0-9]{64}$/.test(q.get('feedback')||'')&&q.get('studentId')){
      intent={id:q.get('feedback'),studentId:q.get('studentId'),time:Date.now()};
      sessionStorage.setItem(key,JSON.stringify(intent));
    }else{
      const cached=JSON.parse(sessionStorage.getItem(key)||'null');
      if(cached&&Date.now()-cached.time<15*60*1000)intent=cached;
    }
  }catch(_){}
  const fmt=d=>d.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/,'$1 年 $2 月 $3 日');
  const label=a=>a==='absent'?'這天沒上課':'這天有上課';
  function elem(tag,content,cls){
    const el=document.createElement(tag);
    if(cls)el.className=cls;
    if(content)el.textContent=content;
    return el;
  }
  function button(title,run,cls){
    const b=elem('button',title,cls||'sf-alt');
    b.type='button';b.onclick=run;return b;
  }
  function forget(){
    intent=null;
    try{sessionStorage.removeItem(key);}catch(_){}
  }
  let stop=null;
  function reset(){
    if(stop)stop();stop=null;
    const host=document.getElementById('studentLessonFeedback');
    host.hidden=true;host.replaceChildren();
  }
  function start({studentId,call,current,refreshCard}){
    reset();
    const host=document.getElementById('studentLessonFeedback');
    const initial=intent?.studentId===studentId?intent.id:'';
    forget();
    let alive=true,seq=0,rows=[],selected=initial,picked='',busy=false,open=!!initial;
    let timer;
    const active=()=>alive&&current();
    const check=()=>{if(!document.hidden&&active()&&!busy&&!picked&&rows.some(r=>['pending','reviewing'].includes(r.status)))load(true);};
    stop=()=>{alive=false;clearInterval(timer);document.removeEventListener('visibilitychange',check);};
    function error(e){
      if(!active())return;
      host.hidden=false;
      host.replaceChildren(elem('p',e.message||'無法讀取上課紀錄，請重新整理。','sf-error'),
        button('重新讀取',()=>load()));
    }
    function paint(){
      if(!active())return;
      host.hidden=!rows.length&&!selected;host.replaceChildren();
      if(host.hidden)return;
      const item=rows.find(r=>r.id===selected);
      const count=rows.filter(r=>['pending','reviewing'].includes(r.status)).length;
      const head=button((count?'上課回報・'+count+' 筆核對中':'上課紀錄核對與回報')+(open?'　▴':'　▾'),()=>{
        open=!open;picked='';paint();
      },'sf-head');
      head.setAttribute('aria-expanded',String(open));head.disabled=busy;host.append(head);
      if(!open)return;
      if(!item){
        if(selected)host.append(elem('p','這筆紀錄目前無法查看，請確認所選的學生或聯絡教室。'));
        for(const r of rows)host.append(button(fmt(r.date)+'・'+r.subjectName+'　'+
          ({signed:'查看',pending:'核對中',reviewing:'等候審核',resolved:'查看結果'}[r.status]||'查看'),()=>{
            selected=r.id;picked='';paint();
          }));
        return;
      }
      const r=item;
      host.append(elem('p',r.studentName+' ｜ '+r.subjectName,'sf-name'),elem('h2',fmt(r.date)));
      if(r.status==='pending'||r.status==='reviewing'){
        const status=elem('div','','sf-note');
        status.setAttribute('role','status');
        status.append(elem('strong',r.status==='reviewing'?'已送交教室審核':'已回報給授課老師'),
         elem('p','您回報「'+label(r.answer)+'」。'),
         elem('p','上課紀錄尚未變更。核對完成後，會再通知您。'));
        host.append(status,button('查看最新進度',()=>load()));
      }else{
        if(r.status==='resolved'){
          const result=elem('div','','sf-note');
          result.append(elem('strong','核對完成'),elem('p',r.resultText));host.append(result);
        }else host.append(elem('p',r.attended?'老師已簽到':'已取消簽到','sf-badge'));
        host.append(elem('p','紀錄正確就不必回覆。如有疑問，請選擇這天的實際情況。'));
        const choices=elem('div','','sf-choices');
        for(const a of ['absent','present']){
          const b=button(label(a),()=>{picked=a;paint();host.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});});
          b.setAttribute('aria-pressed',String(picked===a));b.disabled=busy;choices.append(b);
        }
        choices.setAttribute('role','group');choices.setAttribute('aria-label','這天有沒有上課？');
        const send=button(busy?'正在送出…':'送出給授課老師',()=>submit(r),'sf-send');
        send.disabled=!picked||busy;
        host.append(choices,send);
      }
      const back=button('查看其他上課紀錄',()=>{selected='';picked='';paint();},'sf-back');
      back.disabled=busy;if(rows.length>1)host.append(back);
    }
    async function submit(row){
      if(busy||!picked)return;
      const n=++seq;busy=true;paint();
      try{
        const res=await call({action:'report',id:row.id,version:row.version,answer:picked});
        if(!active()||n!==seq)return;
        if(!res.ok||res.row?.id!==row.id)throw Error('請重新確認回報進度。');
        rows=rows.map(r=>r.id===row.id?res.row:r);
        picked='';busy=false;paint();
      }catch(e){if(n===seq){busy=false;picked='';error(e);}}
    }
    async function load(silent=false){
      if(!active()||busy)return;
      const n=++seq;
      if(!silent&&selected){host.hidden=false;host.replaceChildren(elem('p','正在讀取上課紀錄…'));}
      try{
        const res=await call({action:'list',id:selected});
        if(!active()||n!==seq||busy||silent&&picked)return;
        const old=rows;rows=res.rows||[];
        if(!silent&&!selected&&rows.some(r=>r.status==='pending'))open=true;
        if(!silent||JSON.stringify(old)!==JSON.stringify(rows))paint();
        if(rows.some(r=>r.status==='resolved'&&old.some(o=>o.id===r.id&&o.version!==r.version)))refreshCard();
        if(!silent&&initial&&selected===initial)host.scrollIntoView({block:'center'});
      }catch(e){if(n===seq&&!silent)error(e);}
    }
    document.addEventListener('visibilitychange',check);timer=setInterval(check,60000);
    load();
  }
  w.StudentLessonFeedback={reset,start,target:()=>intent?.studentId||''};
})(window);
