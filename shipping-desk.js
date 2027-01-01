'use strict';
(function(){
  const ENDPOINT='https://asia-east1-youzi-c1b74.cloudfunctions.net/shippingDeskApi';
  const KEY='youziPackingSessionV1';
  const embedded=new URLSearchParams(location.search).get('embedded')==='1'&&window.parent!==window;
  let systemAuth=null,systemUser=null;
  let token='',generation=0,start,invoiceUntil=0;
  // The password form opens just this desk. The server checks the packing
  // session and shipment independently for each choice and result.
  const desktop=()=>window.parent===window&&!window.YouziMobilePicking?.active()&&
    !/Android|iPhone|iPod|iPad/i.test(window.navigator?.userAgent||'')&&
    !(window.navigator?.platform==='MacIntel'&&window.navigator.maxTouchPoints>1);
  const $=id=>document.getElementById(id);
  function locked(message=''){
    generation++;token='';invoiceUntil=0;
    if(!embedded)window.YouziShippingInvoice?.reset();
    if(!embedded)try{localStorage.removeItem(KEY);sessionStorage.removeItem(KEY);}catch(e){}
    $('packingLogin').hidden=false;$('packingApp').hidden=true;
    $('loginError').textContent=message;
    if($('packingPassword'))$('packingPassword').value='';
    document.querySelectorAll('dialog[open]').forEach(d=>d.close());
    if($('documentFrame'))$('documentFrame').src='about:blank';
  }
  async function request(action,body={},auth=token,timeout=120000){
    // Race each wait, not the whole operation: a late token must never resume a write.
    const deadline=Date.now()+timeout,signal=AbortSignal.timeout(timeout),session=generation;
    const uncertain=action==='enqueue'?' 請先讀取最新訂單確認結果，勿重複送出。':'';
    const expired=()=>signal.aborted||Date.now()>=deadline;
    const notSent=()=>Object.assign(Error('等待登入憑證逾時，本次請求尚未送出。'),{retryable:action==='result'});
    let onAbort,response,payload;
    const timeoutPromise=new Promise((_,reject)=>{
      onAbort=()=>reject(signal.reason);
      signal.addEventListener('abort',onAbort,{once:true});
    });
    try{
      if(embedded){
        const user=systemAuth&&systemAuth.currentUser;
        if(!user||user!==systemUser)throw Error('系統登入已失效，請重新登入系統。');
        try{auth=await Promise.race([user.getIdToken(),timeoutPromise]);}
        catch(error){throw expired()?notSent():error;}
        if(session!==generation||systemAuth.currentUser!==user||systemUser!==user)throw Error('系統登入已變更，請重新開啟出貨工作台。');
      }
      const options={method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},
        body:JSON.stringify({action,...body}),signal,cache:'no-store'};
      if(expired())throw notSent();
      try{
        response=await Promise.race([fetch(ENDPOINT,options),timeoutPromise]);
        if(expired())throw signal.reason;
        payload=await Promise.race([response.json(),timeoutPromise]);
        if(expired()||!payload||typeof payload!=='object'||(response.ok&&action==='enqueue'&&!payload.jobId))throw Error();
      }catch(cause){
        const message=expired()?'等待主機回應逾時，尚未確認結果。':response?'未收到完整的主機回應。':'連線暫時中斷，尚未確認主機結果。';
        const error=Error(message+uncertain);
        error.retryable=action==='result'&&(!response||response.ok||[408,429,500,502,503,504].includes(response.status));throw error;
      }
    }finally{signal.removeEventListener('abort',onAbort);}
    if(!response.ok){
      if(response.status===401&&action!=='login')locked(embedded?'系統登入已失效，請重新登入系統。':'登入已失效，請重新輸入密碼。');
      const transient=[408,429,500,502,503,504].includes(response.status);
      const error=Error((payload.error||'連線失敗。')+(transient?uncertain:''));
      error.retryable=action==='result'&&transient;
      error.status=response.status;throw error;
    }
    return payload;
  }
  async function packingCommand(action,body){
    const owner=generation,requestId=crypto.randomUUID(),deadline=Date.now()+110000;
    const current=()=>owner===generation&&token&&desktop();
    const uncertain=()=>Object.assign(Error('尚未確認發票處理結果，請核對訂單，勿重複送印。'),{uncertain:true});
    if(!current())throw Error('請重新登入包貨工作台。');
    if(action==='lookup'){
      const result=await request('packingInvoice',{command:{action,ban:body.ban,body:body.order}},token,12000);
      if(!current())throw uncertain();
      return result;
    }
    if(!['quote','select','detail'].includes(action))throw Error('包貨工作台僅能確認出貨發票。');
    // A lost response is ambiguous. Query only the original ID, never resubmit.
    for(let i=0;i<125&&Date.now()<deadline;i++){
      if(!current())throw uncertain();
      const command=i?{action:'result',requestId}:{action,requestId,body};
      let reply;
      try{
        reply=await request('packingInvoice',{command},token,Math.min(20000,deadline-Date.now()));
      }catch(error){
        if(!current()||i&&error.status===404&&i>=3)throw uncertain();
        if(error.status&&error.status<500&&!(i&&error.status===404))throw error;
        if(!i&&error.status===503)throw error;
      }
      if(!current()||Date.now()>=deadline)throw uncertain();
      if(reply?.status==='done')return reply.result;
      if(reply?.status==='error')throw Error(reply.error||'請核對訂單的發票狀態。');
      await new Promise(resolve=>setTimeout(resolve,900));
    }
    throw uncertain();
  }
  function status(data){
    if(!embedded)invoiceUntil=Number.isSafeInteger(data.invoiceReadyMs)&&data.agentOnline?
      Date.now()+Math.min(125000,data.invoiceReadyMs):0;
    const el=$('hostStatus');
    if(data.agentOnline!==undefined){el.textContent=data.agentOnline?'主機已連線':'主機未連線';el.classList.toggle('offline',!data.agentOnline);}
  }
  window.ShippingTransport={
    get managesInvoices(){return embedded||!!token&&desktop();},
    get packingInvoices(){return desktop()?{call:packingCommand,ready:()=>!!token&&Date.now()<invoiceUntil}:null;},
    loggedIn:()=>!!token,
    async api(path,body){
      const ownGeneration=generation;
      if(!token)throw Error('請先登入包貨窗口。');
      if(path==='/api/orders'){const r=await request('orders',{},token,20000);if(generation!==ownGeneration)throw Error('已登出。');status(r);return r;}
      if(window.YouziMobilePicking?.active())throw Error('手機揀貨僅供查看，請使用電腦版進行出貨及列印。');
      const command=path.replace('/api/','');
      const {jobId}=await request('enqueue',{command,body,requestId:crypto.randomUUID()},token,30000);
      const until=Date.now()+180000;
      let polls=0,connectionFailures=0;
      while(Date.now()<until){
        // Detect short jobs promptly; back off for longer platform operations.
        await new Promise(r=>setTimeout(r,polls++===0?300:polls<=8?600:1200));
        if(generation!==ownGeneration)throw Error('已登出。');
        let r;
        try{r=await request('result',{jobId},token,Math.max(1,Math.min(15000,until-Date.now())));connectionFailures=0;}
        catch(error){
          if(generation!==ownGeneration)throw Error('已登出。');
          // Retry only the read of this job. Never enqueue or execute shipping again.
          if(!error.retryable)throw error;
          if(++connectionFailures>=5)throw Error('主機結果查詢連續中斷；工作可能仍在處理，請讀取最新訂單確認，勿重複申請出貨。');
          await new Promise(resolve=>setTimeout(resolve,Math.min(connectionFailures*1000,4000)));
          continue;
        }
        if(generation!==ownGeneration)throw Error('已登出。');
        if(r.status==='error')throw Error(r.error||'操作未完成。');
        if(r.status==='done')return r.result;
      }
      throw Error('主機仍在處理，請重新讀取訂單確認結果，勿重複申請出貨。');
    },
    ready(fn){
      start=fn;
      if(embedded){
        $('packingLogin').innerHTML='<div><h1>出貨工作台</h1><p id="loginError" role="status">正在讀取系統登入狀態…</p><button id="systemRetry" type="button">重新讀取</button></div>';
        $('packingLogout').hidden=true;
        $('systemRetry').onclick=()=>location.reload();
        try{
          if(window.parent.location.origin!==location.origin)throw Error('請從系統開啟出貨工作台。');
          systemAuth=window.parent.firebase.auth();
          const unsubscribe=systemAuth.onAuthStateChanged(async user=>{
            systemUser=user;locked(user?'正在讀取訂單…':'系統登入已失效，請重新登入系統。');
            if(!user)return;
            token='system';
            $('packingLogin').hidden=true;$('packingApp').hidden=false;
            try{await start();}catch(e){if(systemUser===user)locked(e.message);}
          });
          window.addEventListener('pagehide',unsubscribe,{once:true});
        }catch(e){locked('無法讀取系統登入狀態，請重新整理系統後再試。');}
        return;
      }
      $('packingLoginForm').addEventListener('submit',async e=>{
        e.preventDefault();const button=$('packingLoginButton');if(button.disabled)return;button.disabled=true;$('loginError').textContent='';
        try{
          const r=await request('login',{password:$('packingPassword').value,...(desktop()?{client:'desktop'}:{})},'');
          if(!r?.token)throw Error('請重新登入包貨工作台。');
          generation++;token=r.token;$('packingPassword').value='';
          $('packingLogin').hidden=true;$('packingApp').hidden=false;await start();
        }catch(e){$('loginError').textContent=e.message;}
        finally{button.disabled=false;}
      });
      $('packingLogout').addEventListener('click',async()=>{
        const old=token;locked();
        try{await request('logout',{},old);}catch(e){$('loginError').textContent='此電腦已登出。';}
      });
      window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
      locked();
    }
  };
})();
