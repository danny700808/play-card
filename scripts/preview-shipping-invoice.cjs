// Produce an offline sample of the actual shipping-desk invoice component.
// node scripts/preview-shipping-invoice.cjs <output.html>
const fs=require('node:fs'),path=require('node:path');
const ui=path.resolve(__dirname,'../store-agent/shipping-ui');
const css=fs.readFileSync(path.join(ui,'invoice.css'),'utf8');
const code=fs.readFileSync(path.join(ui,'invoice.js'),'utf8').split('// The preview generator');
if(code.length!==2 || !process.argv[2]?.endsWith('.html'))throw Error('Expected destination.html and separable bootstrap');
const html=`<!doctype html>
<html lang="zh-Hant-TW"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline';form-action 'none';base-uri 'none'">
<title>柚子樂器｜出貨發票試用</title><style>
*{box-sizing:border-box}
body{margin:0;background:#f3f6f5;color:#17372e;font:15px/1.55 system-ui,"Microsoft JhengHei",sans-serif;font-variant-numeric:tabular-nums}
button,input,select{font:inherit;color:inherit}button{border:0;border-radius:9px;cursor:pointer;background:white;font-weight:650}
button:disabled{opacity:.56;cursor:wait}button:focus-visible{outline:3px solid #e8ad46;outline-offset:3px}
.wrap{width:min(1160px,94%);margin:auto}.top{background:#123e34;color:#fff}.top .wrap,.row,.head,.product,#workTabs,.brand{display:flex;align-items:center;gap:12px}
.top .wrap,.row,.head{justify-content:space-between}.top .wrap{padding:15px 0}.brand{font-weight:750;letter-spacing:1px;font-size:18px}.brand svg{width:35px;height:35px}.brand span{border-left:1px solid #fff5;padding-left:13px;font-weight:500;font-size:15px;color:#e1f0e8}
#reset{background:transparent;color:white;border:1px solid #ffffff60;padding:6px 14px;font-size:14px}
.intro{display:flex;align-items:center;gap:10px 16px;flex-wrap:wrap;padding:20px 0 18px;color:#51665f;font-size:14px}
.intro b{color:#875017;background:#ffedc4;border-radius:6px;padding:4px 11px}.intro span{margin-left:auto}kbd{font:600 14px system-ui;color:#1a5947}
main{display:grid;grid-template-columns:minmax(300px,34%) 1fr;gap:20px;align-items:start;padding-bottom:30px}
.queue,#detail{border:1px solid #d7e2dd;box-shadow:0 3px 10px #1f392d05;background:white;border-radius:16px;min-width:0;overflow:hidden}
h1,h2,p{margin:0}h1{font-size:21px}#workTabs{border-bottom:1px solid #e0e7e4;gap:0;padding:0 12px}#workTabs button{flex:1;padding:17px 0;border-radius:0;border-bottom:3px solid transparent;color:#647770}
#workTabs button[aria-pressed=true]{color:#0d644a;border-color:#147653}#workTabs span{font-size:13px;font-weight:600;margin-left:5px;padding:1px 7px;background:#eef4f1;border-radius:12px}
#cards{display:grid;gap:9px;padding:14px}
.pick{text-align:left;border:1px solid #e0e7e4;padding:14px;font-weight:500;line-height:1.6;overflow-wrap:anywhere}
.pick:hover{background:#f7faf8}.pick[aria-pressed=true]{border-color:#25805c;box-shadow:inset 0 0 0 1px #25805c;background:#f2faf6}
.pick .row{font-size:14px;font-weight:700;justify-content:flex-start;gap:8px}.pick p{font-size:15px;margin:8px 0}.pick .row:last-child{color:#637871;font-size:13px;font-weight:500;justify-content:space-between}
.badge{display:inline-block;font-size:13px;padding:2px 8px;background:#e6f1fd;color:#275588;border-radius:5px;font-weight:700;white-space:nowrap}.shop{background:#ffebe1;color:#ae3e1b}
.head{padding:18px 22px;border-bottom:1px solid #e1e9e5;flex-wrap:wrap}.head h1{display:flex;align-items:center;gap:10px}.state{font-size:14px;color:#8e5816}.state.ok{color:#14654b}
.product{padding:21px 22px;gap:18px}.product svg{width:79px;height:79px;flex-shrink:0}.product p{color:#60716b;margin-top:4px;font-size:14px}.product h2{font-size:18px}.price{margin-left:auto;text-align:right;white-space:nowrap;font-size:19px}
.details{font-size:14px;padding:14px 0;border-top:1px dashed #c8d6ce;margin:0 22px;display:grid;grid-template-columns:auto 1fr;gap:8px 20px}
.details span{color:#667974}.details b{font-weight:500;overflow-wrap:anywhere}.actions{margin:8px 20px 0}
#print{width:100%;background:#155e49;color:white;font-size:17px;min-height:52px}#print:hover{background:#104838}#print.secondary{color:#185442;background:#fff;border:1px solid #b6ccc2}
#feedback{color:#196748;font-weight:600;margin:10px 20px 18px;font-size:14px}#feedback.bad{color:#ab3528}.tip{font-size:13px;color:#5a7068;padding:0 16px 16px}.empty{color:#60706b;text-align:center;padding:30px 5px}
@media(max-width:820px){main{grid-template-columns:1fr;gap:14px}.intro{padding:11px 0;gap:4px 10px}.intro span{margin-left:0;width:100%}#cards{display:flex;overflow-x:auto;padding:10px}.pick{min-width:220px;flex:1;padding:10px}.pick p{margin:3px 0;font-size:14px}#workTabs button{padding:10px 0}.tip{display:none}.brand{font-size:16px;gap:7px}.brand span{font-size:14px;padding-left:8px}.top .wrap{padding:10px 0}.brand svg{width:27px}.head{padding:12px}.head h1,.product h2,.price{font-size:15px}.head{gap:5px}.product{padding:12px;gap:10px}.product svg{width:49px;height:49px}.product p,.details{font-size:13px}.details{margin:0 12px;gap:4px 12px;padding:8px 0}.actions,#feedback{margin-inline:10px}}
${css}
</style></head><body>
<div class="top"><div class="wrap"><div class="brand"><svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="19" cy="23" r="13" fill="none" stroke="#dceca1" stroke-width="3"/><path d="M22 24V8l12-5v6l-10 4v11a6 4.5 -16 1 1-2-3z" fill="#dceca1"/></svg>柚子樂器<span>出貨工作台</span></div><button id="reset">重新試用</button></div></div>
<div class="wrap"><div class="intro"><b>設計預覽</b>全程使用模擬資料，不會開票或送印。<span>試用統編　<kbd>12345675</kbd>　・　歷史訂單　<kbd>#8001</kbd></span></div>
<main><aside class="queue"><div id="workTabs"></div><div id="cards"></div><p class="tip" id="tip"></p></aside><section id="detail"></section></main></div>
<script>
function make(key,channel,orderNo,name,qty,total,n,printed,old){
 const r={platform:'EasyStore',key:'EasyStore:'+key,channel,orderNo,name,qty,total,done:!!n,old:!!old,handledAt:old?'2026-09-12':'2026-12-26',numbers:[]};
 if(n)issue(r,n,{},printed);
 return r;
}
function issue(r,n,s,printed){
 const number='ZZ'+String(n).padStart(8,'0');r.numbers.push(number);r.invoiceNumber=number;
 r.d={state:'accepted',kind:s.kind||'personal',number,revision:r.numbers.length===1?1:3,buyer:s.buyer||'',title:s.title||'',total:r.total,printed,paper:true,canCorrect:!r.old&&!s.buyer,canReturn:true,items:[{name:r.name,qty:r.qty,value:r.total}],date:r.handledAt,message:r.old?'跨期更正請交由會計核對。':printed?'模擬送印完成':'已開立，尚未列印原聯'};
}
const orders=[
 make(101,'蝦皮','261226DEMO0011','木吉他弦・磷青銅 012',2,720),
 make(102,'官網','#9012','原木鼓棒・5A',1,380),
 make(105,'蝦皮','261226DEMO0015','吉他移調夾・霧黑',1,450),
 make(103,'蝦皮','261226DEMO0013','吉他移調夾・霧黑',1,450,13,true),
 make(104,'官網','#9014','木吉他弦・磷青銅 012',2,720,14,false),
 make(1,'官網','#8001','原木鼓棒・5A',2,760,1,true,true)];
let serial=20,done=false,selected=orders[0],locked=false;
window.mockLookup=async ban=>ban==='12345675'?{ban,name:'示範樂器有限公司'}:null;
window.mockApi=async(action,b)=>{
 if(action==='search'){
   const q=b.query.toUpperCase().replace(/-/g,'');
   return {rows:orders.filter(x=>x.done&&[x.orderNo,...x.numbers].some(v=>v.includes(q)))};
 }
 const r=orders.find(x=>x.key===b.key&&x.orderNo===b.orderNo&&x.channel===b.channel);
 if(!r)throw Error('請選擇試用訂單。');
 if(action==='select'){
   if(r.key==='EasyStore:105'&&b.buyer!=='12345675')throw Error('買家備註要求三聯，請核對統編 12345675。');
   r.choice=b;return {saved:true,version:'v1'};
 }
 const d=r.d;
 if(action==='detail')return {...d,items:d.items.map(i=>({...i}))};
 if(d.number!==b.number||d.revision!==b.revision)throw Error('請重新核對發票。');
 let message;
 if(action==='correct'&&d.canCorrect){
    issue(r,++serial,b,false);message='模擬作廢成功，已改開三聯 '+r.d.number+'。請查看發票狀態後列印新原聯。';
 }else if(action==='return'&&d.canReturn){
    d.items.forEach((i,j)=>{i.value-=b.refund;i.qty-=b.quantities[j]});d.revision++;d.canReturn=d.items.some(i=>i.qty>0);d.canCorrect=false;
    d.message='本次模擬折讓 NT$'+b.refund+'，尚可退 '+d.items[0].qty+' 件。';message=d.message+'未變更平台退款或庫存。';
 }else if(action===(d.printed?'reprint':'retry')){
    message=d.number+' 已模擬'+(d.printed?'補印':'列印原聯')+'，貨運單未變動。';d.message=message;d.printed=true;
 }else throw Error('請重新核對發票。');
 list();return {message};
};
</script>
<script>${code[0]}
W.YouziShippingInvoice=install(W.mockApi,W.mockLookup);
})(window);</script>
<script>
const desk=window.YouziShippingInvoice,el=id=>document.getElementById(id);
const money=v=>'NT$'+v.toLocaleString('zh-TW');
function badge(r){return '<span class="badge '+(r.channel==='蝦皮'?'shop':'')+'">'+r.channel+'</span>'}
function art(r){
 const shape=r.name.includes('弦')?'<rect x="12" y="7" width="56" height="66" rx="4" fill="#244e50"/><path d="M12 20h56" stroke="#cdb182" stroke-width="3"/><g stroke="#e6ba75" stroke-width="1.5" fill="none"><circle cx="40" cy="45" r="19"/><circle cx="40" cy="45" r="16"/><circle cx="40" cy="45" r="13"/></g><text x="29" y="49" fill="white" font-family="sans-serif" font-size="12">012</text>':
 r.name.includes('鼓棒')?'<g transform="rotate(35 40 40)" fill="#bf874c"><rect x="30" y="9" width="7" height="65" rx="3.5"/><rect x="44" y="9" width="7" height="65" rx="3.5"/><circle cx="33.5" cy="7" r="3.5"/><circle cx="47.5" cy="7" r="3.5"/></g>':
 '<g transform="rotate(-24 40 40)" stroke-linecap="round" fill="none"><path d="M15 19h45q10 0 1 12L27 65M22 37l36 27" stroke="#273133" stroke-width="9"/><path d="M19 25h38M23 32h31" stroke="#666f70" stroke-width="3"/><circle cx="44" cy="48" r="5" fill="#bbc9c7"/></g>';
 return '<svg viewBox="0 0 80 80" aria-hidden="true"><rect width="80" height="80" rx="11" fill="#f1f1ec"/>'+shape+'</svg>';
}
function group(d){return orders.filter(r=>!r.old&&r.done===d)}
function list(){
 const shown=group(done);
 el('workTabs').innerHTML=[false,true].map(d=>'<button aria-pressed="'+(d===done)+'">'+(d?'已處理':'未處理')+'<span>'+group(d).length+'</span></button>').join('');
 Array.from(el('workTabs').children).forEach((b,i)=>b.onclick=()=>{if(!locked){done=!!i;selected=group(done)[0];draw()}});
 desk.historyButton(done?'done':'pending','全部');
 el('cards').innerHTML=shown.map(r=>'<button class="pick" aria-pressed="'+(r===selected)+'"><div class="row">'+badge(r)+r.orderNo+'</div><p>'+r.name+'</p><div class="row"><span>'+r.qty+' 件 ・ '+money(r.total)+'</span><span>'+(done?r.d.printed?'已送印':'原聯待印':'待出貨')+'</span></div></button>').join('')||'<p class="empty">目前沒有待出貨訂單</p>';
 Array.from(el('cards').querySelectorAll('button')).forEach((b,i)=>b.onclick=()=>{if(!locked){selected=shown[i];draw()}});
 el('tip').textContent=done?'清單顯示近 24 小時。更早的訂單請按上方「搜尋歷史訂單與發票」。':'切到「已處理」，就能試用補印、更正與退貨。';
}
function draw(note){
 list();const r=selected,host=el('detail');
 if(!r){host.innerHTML='<p class="empty">請切換到已處理，或重新試用。</p>';return}
 host.innerHTML='<div class="head"><h1>'+badge(r)+r.orderNo+'</h1><b class="state '+(done?'ok':'')+'">'+(done?'已處理':'待出貨')+'</b></div>'+
 '<div class="product">'+art(r)+'<div><h2>'+r.name+'</h2><p>'+money(r.total/r.qty)+'　×　'+r.qty+' 件</p></div><strong class="price">'+money(r.total)+'</strong></div>'+
 '<div class="details"><span>配送方式</span><b>'+(r.channel==='蝦皮'?'蝦皮店到店':'宅配')+' ・ 貨到付款</b><span>買家備註</span><b>'+(r.key==='EasyStore:105'?'請開三聯，統編 12345675（試用）':'無')+'</b></div>'+
 '<div class="actions"><button id="print" class="'+(done?'secondary':'')+'">'+(done?'補印貨運單':'列印貨運單')+'</button></div><p id="feedback" role="status"></p>';
 desk.mount(r,done,false);
 el('feedback').textContent=note||(done?'補印貨運單僅處理物流。發票請使用上方按鈕。':'試用時按下按鈕，會模擬出貨並切到「已處理」。');
 el('print').onclick=async()=>{
   if(locked)return;
   if(done){el('feedback').textContent='已模擬補印貨運單，發票未變動。';return}
   locked=true;
   try{
     await desk.prepare(r);issue(r,++serial,r.choice,true);r.done=done=true;
     desk.submitted(r);draw('已模擬送印貨運單和發票。請核對上方發票號碼及類別。');
   }catch(e){el('feedback').className='bad';el('feedback').textContent=e.message}
   finally{locked=false}
 };
}
el('reset').onclick=()=>location.reload();draw();
</script></body></html>`;
fs.mkdirSync(path.dirname(process.argv[2]),{recursive:true});
fs.writeFileSync(process.argv[2],html,'utf8');
