const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const code=require('node:fs').readFileSync(require.resolve('../operations-phase1.js'),'utf8');
const render=vm.runInNewContext(code.slice(code.indexOf('  function catalogPhotoSpecHtml('),code.indexOf('  function productDisplayImage('))+'\ncatalogPhotoSpecHtml',{clean:s=>String(s||'').trim(),escapeHtml:s=>s.replaceAll('<','&lt;')});
test('internal photo labels match only the verified SKU, name and image',()=>{
 const row=(sku,name='中阮弦')=>({sku,internal:{internalName:name,catalogPhotoSpec:{sku:'2580104-1',name:'中阮弦',url:'picture',label:'一弦'}}});
 const item=row('2580104-1');
 assert.match(render(item,'picture'),/>一弦</);
 assert.doesNotMatch(render(item,'picture'),/2580104/);
 for(const x of [row('2580104-2'),row('2580104-1','二弦'),null,{}])assert.equal(render(x,'picture'),'');
 assert.equal(render(item,'old'),'');
 item.internal.catalogPhotoSpec.label='<test>';
 assert.doesNotMatch(render(item,'picture'),/<test>/);
 item.sku=item.internal.catalogPhotoSpec.sku='00001';
 assert.equal(render(item,'picture'),'');
});
