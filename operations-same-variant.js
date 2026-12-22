(function(root){
  'use strict';
  const initial={version:1,revision:1,automatic:true,mode:'profit',two:70,three:60,scope:'new',exclude:[]};
  const statusKey='easyStoreSameVariantStatus',configKey='easyStoreSameVariantDeals';
  function validate(c){
    if(!c || c.version!==1 || !Number.isSafeInteger(c.revision)||c.revision<1 || typeof c.automatic!=='boolean'||
      !['profit','percent'].includes(c.mode)||!['new','all'].includes(c.scope)||!Array.isArray(c.exclude)||
      c.exclude.length>1000||c.exclude.some(x=>typeof x!=='string'||!x||x.length>80)) throw Error('設定格式有誤，請重新載入');
    if(![c.two,c.three].every(x=>Number.isInteger(x)&&x>0&&x<100))throw Error('請輸入 1 到 99 的整數百分比');
    if(c.mode==='profit'?c.two<c.three:c.two>c.three)throw Error('第 3 件不能比第 2 件貴，請檢查比例');
    return c;
  }
  function quote(price,cost,c){
    if(!Number.isSafeInteger(price)||price<1)return {hold:'售價待核對'};
    // An existing campaign outside the band is left untouched, even on renewal.
    if(price<150)return {hold:'未滿 150 元，不做優惠',skip:true};
    if(price>2000)return {hold:'改查 5 款加價購',skip:true};
    if(!Number.isFinite(cost)||cost<=0)return {hold:'成本待核對'};
    const net=price*85, cents=Math.ceil(cost*100-1e-7);
    if(net<=cents)return {hold:'未達保本'};
    const unit=r=>c.mode==='profit'?Math.ceil((r*net+(100-r)*cents)/8500):Math.ceil(price*(100-r)/100);
    const b=unit(c.two),d=unit(c.three);
    if(d*85<=cents || b*85<=cents)return {hold:'折後未達保本'};
    if(d>b||b>=price||d<1)return {hold:'折額不足'};
    return {b,d,total2:price+b,total3:price+b+d};
  }
  function variant(x){return String(x.platformListingStatus?.easyStore?.variantId||x.sourceVariantId||'')}
  function summarize(x,c,live){
    const sku=x.internalSku,price=Number(x.easyStorePrice),cost=Math.max(Number(x.averageCost||0),Number(x.latestPurchaseCost||0));
    const hold=c.exclude.includes(sku)?'已排除':x.productArchived||x.enabled===false?'已停用':
      x.platformListingStatus?.easyStore?.status!=='active'||!/^\d+$/.test(variant(x))?'刊登待核對':
      c.scope==='new'&&!live&&Number(variant(x))<83173679?'範圍外':'';
    return hold?{hold}:quote(price,cost,c);
  }
  const api={initial,validate,quote,configKey,statusKey,variant,summarize};
  if(typeof module!=='undefined'&&module.exports) module.exports=api;
  else root.YouziSameVariant={...api,open};
  async function open({db,products,authorize,actor}){
    if(document.getElementById('yz-deal'))return;
    await authorize();
    const ref=db.collection('opsSettings').doc(configKey),checks=db.collection('opsSettings').doc(statusKey);
    const [config,results]=await Promise.all([ref.get({source:'server'}),checks.get({source:'server'})]);
    if(!config.exists)throw Error('尚未啟用官網優惠管理');
    const old=validate(config.data()),report=results.exists?results.data():{},active=report.active||{};
    const panel=document.createElement('dialog');
    panel.id='yz-deal';panel.setAttribute('aria-labelledby','yz-title');
    panel.innerHTML=`<form>
      <header><div><small>官網 EasyStore　／　限相同規格</small><h2 id="yz-title">同款多件優惠</h2></div><button type="button" data-close aria-label="關閉">✕</button></header>
      <section><div class="yz-rule">
      <label>計價方式<select name="mode"><option value="profit">保留原利潤比例</option><option value="percent">依單件售價折抵</option></select></label>
      <label><span data-two></span><input name="two" type="number" min="1" max="99" required></label>
      <label><span data-three></span><input name="three" type="number" min="1" max="99" required></label>
      <label>套用範圍<select name="scope"><option value="new">2026/12/19 起的新品</option><option value="all">全店符合條件的規格</option></select></label>
      </div><p data-hint></p>
      <label class="yz-auto"><input name="automatic" type="checkbox">定期同步新品及規則變動</label>
      <p>官網同款多件優惠限單價 150～2,000 元，含兩端。未滿 150 元排除，超過 2,000 元另查 5 款合適的加價購品。這裡只同步官網多件優惠，不會建立加購活動或改動其他平台。</p>
      <p>每天 09:00、15:00、21:00 由本機 Codex 分批處理，需保持電腦開機、Codex 運作及 EasyStore 登入。關閉同步或排除貨號會停止後續更新，已生效活動仍依原期限執行。</p>
      <details><summary>排除指定貨號</summary><label>完整貨號，用空格或逗號分隔<textarea name="exclude" rows="2"></textarea></label></details>
      <div class="yz-bar"><strong data-count></strong><input type="search" name="search" placeholder="搜尋貨號或商品名稱" aria-label="搜尋優惠商品"></div>
      <div class="yz-scroll"><table><thead><tr><th>商品及規格</th><th>首件</th><th>第 2 件加付</th><th>第 3 件加付</th><th>2 件合計</th><th>3 件合計</th><th>官網核對</th></tr></thead><tbody></tbody></table></div>
      <div class="yz-bar"><span data-when></span><button type="button" data-more>顯示更多</button></div>
      <p>首件照原價，表內為試算，只有按下儲存並確認後才會排入同步。單次最多 8 款。只更新同款組合價，庫存不足時需等補貨。已有加價購、跨規格優惠、價格不一致或資料不完整的品項會留待核對。既有活動不自動展期。</p>
      <div data-msg role="status"></div></section>
      <footer><a href="https://admin.easystore.co/promotions/v2/discounts" target="_blank" rel="noopener">EasyStore 所有折扣 ↗</a><button type="button" data-reset>還原</button><button type="submit">儲存並排入同步</button></footer>
      </form>`;
    const find=s=>panel.querySelector(s),form=find('form'),f=form.elements,save=find('[type=submit]'),msg=find('[data-msg]');
    let max=40,shown=0;
    const items=products.filter(x=>x.internalSku&&x.enabled!==false&&!x.productArchived&&x.platformListingStatus?.easyStore?.status==='active');
    const read=()=>validate({version:1,revision:old.revision+1,mode:f.mode.value,two:Number(f.two.value),three:Number(f.three.value),scope:f.scope.value,automatic:f.automatic.checked,
      exclude:[...new Set(f.exclude.value.split(/[\s,，、]+/).filter(Boolean))]});
    const money=n=>n?Number(n).toLocaleString('zh-TW'):'—';
    const tbody=find('tbody');
    function draw(){
      const profits=f.mode.value==='profit';
      for(const [k,n] of [['two',2],['three',3]])find('[data-'+k+']').textContent='第 '+n+' 件'+(profits?'保留利潤':'折抵')+' %';
      find('[data-hint]').textContent=profits?'扣除 15% 費用與進貨成本後，按設定比例保留利潤。每件無條件進位至元。':'填 10 代表折抵 10%，即打九折。扣除 15% 費用後未達保本的商品會跳過。';
      save.textContent=f.automatic.checked?'儲存並排入同步':'儲存並暫停同步';
      save.disabled=false;msg.textContent='';tbody.replaceChildren();
      let c;try{c=read()}catch(e){save.disabled=true;msg.textContent=e.message;find('[data-count]').textContent='請確認規則';return}
      let rows=[],count=0;
      for(const x of items){
        const sku=x.internalSku,v=variant(x),live=Object.hasOwn(active,v)&&active[v].sku===sku?active[v]:null,q=summarize(x,c,live);
        if(q.hold==='範圍外'||(c.scope==='new'&&!(Number(v)>=83173679)))continue;
        if(!q.hold)count++;
        const label=x.internalName+' '+sku;
        if(!label.toLowerCase().includes(f.search.value.trim().toLowerCase()))continue;
        const same=live&&Number(live.unit)===Number(x.easyStorePrice)&&live.total2===q.total2&&live.total3===q.total3;
        const state=q.hold||((report.unverified||[]).includes(v)?'待複核':!live?'待核對':live.end<new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'})?'已到期':same?'已核對':'金額不同');
        rows.push({x,sku,q,state,live,same});
      }
      rows.sort((a,b)=>Number(!!b.live)-Number(!!a.live)||Number(variant(b.x))-Number(variant(a.x)));
      shown=count;find('[data-count]').textContent='可試算 '+count+' 款　搜尋結果 '+rows.length+' 款';
      find('[data-more]').hidden=rows.length<=max;
      for(const {x,sku,q,state,live,same} of rows.slice(0,max)){
        const r=tbody.insertRow(),a=r.insertCell();a.textContent=x.internalName;const sub=document.createElement('small');sub.textContent=sku;a.append(sub);
        for(const amount of [x.easyStorePrice,q.b,q.d,q.total2,q.total3])r.insertCell().textContent=money(amount);
        const tag=r.insertCell();tag.textContent=state;tag.className=state==='已核對'?'yz-ok':'yz-hold';
        if(live){const detail=document.createElement('small');detail.textContent=(same?'':'上次 '+money(live.total2)+'／'+money(live.total3)+' ・ ')+live.end;tag.append(detail)}
      }
      if(!rows.length)tbody.insertRow().insertCell().textContent='沒有符合的商品';
      find('[data-when]').textContent='上次核對 '+(report.checkedAt||'尚無紀錄')+(report.revision===old.revision?'':'　規則待同步')+(report.pending?'　待處理 '+report.pending+' 筆':'')+(report.held?'　待核對 '+report.held+' 筆':'');
    }
    function reset(){for(const k of ['mode','two','three','scope'])f[k].value=old[k];f.exclude.value=old.exclude.join(', ');f.automatic.checked=old.automatic;f.search.value='';max=40;draw()}
    form.oninput=()=>{max=40;draw()};
    f.mode.onchange=()=>{const def=f.mode.value===old.mode?[old.two,old.three]:f.mode.value==='profit'?[70,60]:['',''];f.two.value=def[0];f.three.value=def[1];draw()};
    find('[data-close]').onclick=()=>panel.close();find('[data-reset]').onclick=reset;
    find('[data-more]').onclick=()=>{max+=80;draw()};
    form.onsubmit=async e=>{
      e.preventDefault();e.stopPropagation();if(save.disabled)return;
      try{
        const next=read();
        if(['mode','two','three','scope','automatic','exclude'].every(k=>JSON.stringify(old[k])===JSON.stringify(next[k]))){msg.textContent='設定沒有變動。';return}
        if(next.automatic&&!shown)throw Error('沒有可試算的商品，請檢查條件');
        if(!root.confirm(next.automatic?'確認將這組規則套用至'+(next.scope==='all'?'全店':'新品')+'？目前有 '+shown+' 款可試算，搜尋不限制套用範圍。通過核對後，EasyStore 結帳優惠將分批變更。':'確認暫停同步？已生效的活動仍會保留。'))return;
        save.disabled=true;form.inert=true;await authorize();
        await db.runTransaction(async t=>{
          const current=await t.get(ref);if(!current.exists||current.data().revision!==old.revision)throw Error('設定已在其他裝置更新，請關閉再開啟');
          const data={...next,updatedBy:actor(),updatedAt:new Date().toISOString()};
          t.set(ref,data);t.set(ref.collection('history').doc(String(next.revision)),data);
        });
        Object.assign(old,next);reset();msg.textContent=next.automatic?'已儲存，等待下次同步。':'已儲存，定期同步已暫停。';
      }catch(err){msg.textContent=err.message||'儲存失敗';save.disabled=false}finally{form.inert=false}
    };
    form.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT')e.preventDefault()});
    panel.onclose=()=>panel.remove();reset();document.body.append(panel);panel.showModal();
  }
})(typeof window==='undefined'?{}:window);
