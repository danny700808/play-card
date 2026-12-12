/* Desktop display privacy only; database authorization remains unchanged. */
(function(global){
  'use strict';
  const desktop=()=>global.matchMedia('(min-width: 1100px)').matches;
  const restricted=new Set(['overview','purchases','purchase-entry','stocktake']);
  const sensitive=/成本|毛利|損益|淨利|賺多少|庫存價值/;
  let activeView='',grantedView='',dialog=null;
  const masks=new Map();
  function ask(done){
    if(dialog)return;
    dialog=document.createElement('dialog');dialog.className='ops-privacy-dialog';
    dialog.innerHTML='<form><h2>輸入查看密碼</h2><label>密碼<input type="password" name="privacyPassword" inputmode="numeric" autocomplete="off" required autofocus></label><p role="alert"></p><div><button type="button">取消</button><button type="submit">確認</button></div></form>';
    const current=dialog,close=()=>{current.close();current.remove();dialog=null;};
    current.querySelector('button[type="button"]').onclick=close;
    current.addEventListener('cancel',event=>{event.preventDefault();close();});
    current.addEventListener('submit',event=>{event.preventDefault();event.stopPropagation();if(current.querySelector('input').value!=='0000'){current.querySelector('[role="alert"]').textContent='密碼不正確，請重新輸入';current.querySelector('input').select();return;}close();done();},true);
    document.body.append(current);current.showModal();
  }
  function mask(element){
    if(!element||element.closest('[data-privacy-masked]')||masks.has(element))return;
    if(element.matches('input,select,textarea')){const wrapper=document.createElement('span');element.replaceWith(wrapper);wrapper.append(element);element=wrapper;}
    const saved=[...element.childNodes],hidden=document.createElement('span'),button=document.createElement('button');
    hidden.className='ops-private-value';saved.forEach(node=>hidden.append(node));
    button.type='button';button.className='ops-private-reveal';button.textContent='輸入密碼查看';
    button.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();ask(()=>{hidden.hidden=false;button.hidden=true;});});
    hidden.hidden=true;element.dataset.privacyMasked='true';element.append(hidden,button);masks.set(element,{hidden,button});
  }
  function restore(){masks.forEach(({hidden,button},element)=>{if(element.isConnected){hidden.replaceWith(...hidden.childNodes);button.remove();delete element.dataset.privacyMasked;}});masks.clear();}
  function protect(root){
    if(!root||!desktop()||(restricted.has(activeView)&&grantedView===activeView))return;
    for(const [element] of masks)if(!element.isConnected)masks.delete(element);
    root.querySelectorAll('table').forEach(table=>{
      const headers=[...table.querySelectorAll('thead tr:first-child th')];
      headers.forEach((header,index)=>{if(sensitive.test(header.textContent)&&!header.textContent.includes('明細'))table.querySelectorAll('tbody tr').forEach(row=>{const cell=row.children[index];if(cell&&cell.tagName==='TD'&&Number(cell.getAttribute('colspan')||1)===1)mask(cell);});});
    });
    root.querySelectorAll('.ops-kpi,.ops-summary-line,.ops-product-detail-grid>div,.ops-product-text-value,.ops-order-money-grid>div,.ops-preorder-finance-grid>div,.ops-product-title-stat,.ops-field').forEach(box=>{
      if(box.closest('[data-privacy-masked]'))return;
      const label=box.querySelector('label,.ops-kpi-head,span,small');
      if(!sensitive.test(label?label.textContent:box.textContent))return;
      if(box.matches('.ops-field')){[...box.children].filter(node=>node.tagName!=='LABEL').forEach(mask);return;}
      if(box.matches('.ops-product-title-stat')){mask(box.querySelector('b'));return;}
      const values=box.querySelectorAll('b,strong');if(values.length)values.forEach(mask);
    });
    // Inline cost notes share a line with public SKU, quantity and subtotal.
    root.querySelectorAll('small,span').forEach(element=>{
      if(element.closest('[data-privacy-masked]')||element.children.length)return;
      const text=element.textContent,match=/(?:原成本|平均成本|成本)\s*(?:NT\$\s*)?[\d,]+(?:\.\d+)?(?:（[^）]*）)?/.exec(text);
      if(!match)return;
      const value=document.createElement('span');value.textContent=match[0];element.replaceChildren(document.createTextNode(text.slice(0,match.index)),value,document.createTextNode(text.slice(match.index+match[0].length)));mask(value);
    });
  }
  function guardView(view,content,render){
    if(activeView!==view){restore();grantedView='';activeView=view;}
    if(!desktop()||!restricted.has(view)||grantedView===view)return true;
    content.innerHTML='<section class="ops-card ops-privacy-gate"><h2>此頁需要密碼</h2><form><label>密碼<input class="ops-input" type="password" inputmode="numeric" autocomplete="off" required></label><p role="alert"></p><button type="submit" class="ops-button">確認進入</button></form></section>';
    content.querySelector('form').addEventListener('submit',event=>{event.preventDefault();event.stopPropagation();if(content.querySelector('input').value!=='0000'){content.querySelector('[role="alert"]').textContent='密碼不正確，請重新輸入';return;}grantedView=view;render();},true);return false;
  }
  function scan(){if(!desktop()){restore();return;}protect(document.getElementById('opsContent'));protect(document.getElementById('opsDrawerBody'));}
  const observer=new MutationObserver(scan);
  function start(){observer.observe(document.body,{childList:true,subtree:true});scan();}
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
  global.addEventListener('hashchange',()=>{grantedView='';restore();});
  global.matchMedia('(min-width: 1100px)').addEventListener('change',()=>{grantedView='';restore();global.dispatchEvent(new HashChangeEvent('hashchange'));});
  global.YouziFinancialPrivacy={protect,guardView};
})(window);
