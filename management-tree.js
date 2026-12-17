/* Navigation map only. Existing pages own permissions, reads and mutations. */
(function(){
 'use strict';
 const routes=window.InternalWorkspaceRoutes,host=document.querySelector('[data-management-tree]');
 if(!routes||!host)return;
 const counts={},expanded=new Set(),start=host.getAttribute('data-management-tree')||'root';let previous='';
 function element(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text)n.textContent=text;return n;}
 function hashNode(){const n=routes.treeNode(location.hash.slice(1)||start);return n&&n.children?n:routes.treeNode(start);}
 function localLink(n){return n.children?'#'+n.id:routes.treeLink(n);}
 function nodeLink(n,cls){
  const a=element('a',cls);a.href=localLink(n);a.dataset.nodeId=n.id;
  a.append(element('span','management-node-label',n.label));
  const b=element('span','management-count');b.id=n.badge||'node-count-'+n.id;b.dataset.countNode=n.id;paint(b,counts[b.id]);a.append(b);
  const arrow=element('span','management-node-arrow','›');arrow.setAttribute('aria-hidden','true');a.append(arrow);
  if(n.children)a.setAttribute('aria-label','查看'+n.label);
  return a;
 }
 function common(nodes){
  const details=element('details','management-common');details.append(element('summary','','共用功能'));
  details.append(children(nodes));return details;
 }
 function children(nodes){
  const list=element('ul','management-children');
  [...nodes.filter(n=>!n.children),...nodes.filter(n=>n.children)].forEach(n=>{
   const item=element('li',n.children?'management-row':'management-leaf');
   const link=nodeLink(n,'management-node '+(n.children?'is-branch':'is-leaf'));
   if(n.children){
    const heading=element('div','management-branch-heading');
    const body=element('div','management-descendants');
    body.id='management-children-'+n.id;
    const toggle=element('button','management-branch-toggle');
    toggle.type='button';
    toggle.setAttribute('aria-controls',body.id);
    const sync=()=>{
     const open=expanded.has(n.id);
     toggle.setAttribute('aria-expanded',String(open));
     toggle.setAttribute('aria-label',(open?'收合':'展開')+n.label+'的子項目');
     item.classList.toggle('is-expanded',open);
    };
    toggle.addEventListener('click',()=>{
     if(expanded.has(n.id))expanded.delete(n.id);else expanded.add(n.id);
     sync();
    });
    sync();
    heading.append(link,toggle);
    body.append(children(n.children));
    if(n.common?.length)body.append(common(n.common));
    item.append(heading,body);
   }else{item.append(link);}
   list.append(item);
  });return list;
 }
 function render(){
  const current=hashNode(),path=routes.treePath(current.id);host.replaceChildren();
  const toolbar=element('div','management-tree-toolbar');toolbar.append(element('h1','management-tree-title','管理樹狀圖'));
  if(path.length>1){const back=element('a','management-up','← 上一層');back.href=localLink(path[path.length-2]);toolbar.append(back);}host.append(toolbar);
  const crumbs=element('nav','management-ancestors');crumbs.setAttribute('aria-label','樹狀位置');
  path.forEach((n,i)=>{if(i){const sep=element('span','management-ancestor-line','›');sep.setAttribute('aria-hidden','true');crumbs.append(sep);}const a=element('a','management-ancestor'+(i===path.length-1?' is-current':''),n.label);a.href=localLink(n);if(i===path.length-1){a.setAttribute('aria-current','page');a.id='managementCurrentNode';a.tabIndex=-1;}crumbs.append(a);});host.append(crumbs);
  window.TeacherRegistrationProgress?.mount(host,current.id);
  const viewport=element('div','management-map-viewport');viewport.tabIndex=0;viewport.setAttribute('aria-label','管理功能導覽');
  const map=element('div','management-map'+(current.id==='root'?' is-root':''));
  map.append(nodeLink(current,'management-node management-origin'));
  const descendants=element('div','management-descendants');descendants.append(children(current.children));if(current.common?.length)descendants.append(common(current.common));map.append(descendants);viewport.append(map);host.append(viewport);
  const status=element('div','management-tree-live');status.setAttribute('role','status');status.textContent='目前位置：'+path.map(n=>n.label).join('，');host.append(status);
  document.title=current.id==='root'?'管理樹狀圖':current.label+'｜管理樹狀圖';
  if(previous&&previous!==current.id)document.getElementById('managementCurrentNode')?.focus({preventScroll:true});previous=current.id;
 }
 function paint(b,count){const n=Number.isSafeInteger(count)&&count>0?count:0;b.textContent=n?String(n):'';b.hidden=!n;b.setAttribute('aria-label',n?'待處理 '+n+' 件':'');b.title=n?'待處理 '+n+' 件':'';}
 function setCount(id,count){counts[id]=Number.isSafeInteger(count)&&count>=0?count:null;document.querySelectorAll('[id="'+id+'"]').forEach(b=>paint(b,counts[id]));}
 function clearCounts(){for(const id of Object.keys(counts))setCount(id,null);host.querySelectorAll('.management-count').forEach(b=>paint(b,null));setCount('badge-approval',null);}
 window.InternalManagementTree={setCount,clearCounts,setNodeCount(id,count){const node=routes.treeNode(id);if(node)setCount(node.badge||'node-count-'+id,count);}};
 window.addEventListener('hashchange',render);render();
})();
