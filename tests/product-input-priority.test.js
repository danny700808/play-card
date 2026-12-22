const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('operations-phase1.js','utf8');
function code(name){const start=source.indexOf('  function '+name+'(');assert.ok(start>=0);const end=source.indexOf('\n  function ',start+1);return source.slice(start,end);}
function inputHarness(){
  let now=0,id=0;const timers=new Map(),frames=new Map(),rendered=[];
  const input={value:''};const ctx={state:{},PRODUCT_PAGE_SIZE:24,LIVE_SEARCH_INPUT_IDLE_MS:240,liveSearchJobs:{},document:{activeElement:null},byId:()=>input,closeProductEditorForListChange:()=>true,renderLiveSearchResults:()=>{rendered.push(input.value);return true;},rerenderKeepingFocus:()=>assert.fail('full render'),global:{setTimeout:(fn,ms)=>{timers.set(++id,{fn,at:now+ms});return id;},clearTimeout:i=>timers.delete(i),requestAnimationFrame:fn=>{frames.set(++id,fn);return id;},cancelAnimationFrame:i=>frames.delete(i)}};
  vm.createContext(ctx);vm.runInContext(['cancelLiveSearchRender','scheduleLiveSearchRender','searchInputSelection','nextSearchKeyValue','applySearchKeyInput'].map(code).join('\n'),ctx);
  function advance(ms){now+=ms;for(const [i,t] of [...timers])if(t.at<=now){timers.delete(i);t.fn();}}
  function paint(){for(const [i,fn] of [...frames]){frames.delete(i);fn();}}
  return {ctx,input,timers,frames,rendered,advance,paint,key:k=>ctx.applySearchKeyInput('productSearch',k)};
}
test('six-digit SKU updates immediately; 300ms taps do not trigger intermediate searches',()=>{
  const h=inputHarness();let expected='';for(const k of '120111'){h.key(k);expected+=k;assert.equal(h.input.value,expected);assert.equal(h.ctx.state.productSearch,expected);h.advance(300);h.paint();h.paint();assert.equal(h.rendered.length,0);}
  h.advance(200);h.paint();assert.equal(h.rendered.length,0);h.paint();assert.deepEqual(h.rendered,['120111']);
});
test('delete and clear replace pending work; stale frame cannot restore old results',()=>{
  const h=inputHarness();h.key('1');h.advance(500);h.paint();const stale=[...h.frames.values()][0];h.key('back');assert.equal(h.input.value,'');h.key('2');stale();assert.equal(h.rendered.length,0);h.key('clear');assert.equal(h.input.value,'');h.advance(500);h.paint();h.paint();assert.deepEqual(h.rendered,['']);
});
test('Enter bypasses the pause while POS keeps its existing 240ms delay',()=>{
  const h=inputHarness();h.input.value='12';h.ctx.scheduleLiveSearchRender('productSearch','12',true);assert.equal(h.timers.size,0);h.paint();h.paint();assert.deepEqual(h.rendered,['12']);h.ctx.scheduleLiveSearchRender('posSearch','12',false);h.advance(239);assert.equal(h.frames.size,0);h.advance(1);assert.equal(h.frames.size,1);
});
test('recent-listing search checks platform status only for matching SKUs across 6000 products',()=>{
  const rows=Array.from({length:6000},(_,i)=>({sku:String(100000+i),currentStock:1,internal:{}}));let checked=0,compared=0;
  const ctx={state:{productSearch:'105999',productSeries:'all',productFilter:'all',productRecentOnly:true,productRecentSort:'created'},lower:s=>String(s).toLowerCase(),clean:s=>String(s),catalogRowsInSkuOrder:()=>rows,hasListingSku:()=>true,catalogMatchesSearch:(p,s)=>p.sku.includes(s),productAppearsInRecentListing:()=>{checked++;return true;},productCreatedTime:()=>0,compareCatalogSku:(a,b)=>{compared++;return a.sku.localeCompare(b.sku);}};
  vm.createContext(ctx);vm.runInContext(code('productFiltered'),ctx);assert.equal(ctx.productFiltered()[0].sku,'105999');assert.equal(checked,1);
  ctx.state.productRecentOnly=false;ctx.state.productSearch='';ctx.state.productSort='sku-asc';assert.deepEqual(Array.from(ctx.productFiltered(),p=>p.sku),rows.map(p=>p.sku));assert.equal(compared,0,'cached SKU order must not be sorted again');
});

test('inventory direction applies to the full filtered list before paging without reversing the catalog index',()=>{
  const state={productSeries:'all',productSearch:'',productFilter:'all',productSort:'sku-asc',productVisible:24,matchingStats:{central:32}};
  const indexed=['500-10','500-2','0007','500',...Array.from({length:28},(_,i)=>String(510+i))].map(sku=>({sku}));
  const ctx={state,clean:x=>String(x||'').trim(),lower:x=>x.toLowerCase(),hasListingSku:()=>true,
    catalogRowsInSkuOrder:()=>indexed,catalogMatchesSearch:(p,q)=>p.sku.includes(q),
    productCard:p=>'['+p.sku+']',productTextRow:p=>'['+p.sku+']'};
  vm.createContext(ctx);
  vm.runInContext(['compareCatalogSku','productFiltered','productSortSelectHtml','productSearchResultsHtml'].map(code).join('\n'),ctx);
  Object.freeze(indexed.sort(ctx.compareCatalogSku));
  const skus=()=>Array.from(ctx.productFiltered(),p=>p.sku);
  assert.deepEqual(skus().slice(0,4),['0007','500','500-2','500-10']);
  assert.equal(ctx.productSortSelectHtml().match(/<option /g).length,2);
  assert.match(ctx.productSortSelectHtml(),/selected>貨號由小到大/);
  state.productSort='sku-desc';
  assert.match(ctx.productSortSelectHtml(),/selected>貨號由大到小/);
  assert.match(ctx.productSearchResultsHtml(),/\[537\].*\[514\]<\/div>.*load-more-products/);
  state.productVisible=48;
  state.productDisplayMode='text';
  assert.match(ctx.productSearchResultsHtml(),/\[537\].*\[500-10\]\[500-2\]\[500\]\[0007\]<\/div>$/);
  state.productSearch='500';
  assert.deepEqual(skus(),['500-10','500-2','500']);
  state.productSort='sku-asc';
  assert.deepEqual(skus(),['500','500-2','500-10']);
  const mixed=['琴譜','500-10','0007','500-2','A12','500'].map(sku=>({sku})).sort(ctx.compareCatalogSku);
  ctx.catalogRowsInSkuOrder=()=>Object.freeze(mixed);
  state.productSearch='';
  assert.deepEqual(skus().slice(0,4),['0007','500','500-2','500-10']);
  state.productSort='sku-desc';
  assert.deepEqual(skus().slice(0,4),['500-10','500-2','500','0007']);
  assert.deepEqual(new Set(skus().slice(4)),new Set(['琴譜','A12']));
});

test('newly unlisted products keep date order until an explicit SKU choice, independent of the main catalog',()=>{
  const state={productRecentOnly:true,productRecentSort:'created',productSort:'sku-desc',productSeries:'all',productSearch:''};
  const ctx={state,lower:x=>x,hasListingSku:()=>true,productAppearsInRecentListing:()=>true,productCreatedTime:p=>p.created,
    catalogRowsInSkuOrder:()=>[{sku:'10',created:2},{sku:'11',created:1},{sku:'12',created:3}]};
  vm.createContext(ctx);
  vm.runInContext(['productFiltered','productSortSelectHtml'].map(code).join('\n'),ctx);
  const skus=()=>Array.from(ctx.productFiltered(),p=>p.sku);
  assert.deepEqual(skus(),['12','10','11']);
  assert.match(ctx.productSortSelectHtml(),/selected disabled hidden>最新建立優先/);
  state.productRecentSort='sku-asc';
  assert.deepEqual(skus(),['10','11','12']);
  state.productRecentOnly=false;
  assert.deepEqual(skus(),['12','11','10']);
});
