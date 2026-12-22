const {test}=require('node:test'),assert=require('node:assert/strict');
const {quote,initial,validate,summarize}=require('../operations-same-variant.js');
test('V3 website price band is inclusive, independent of scope, cost and previous offers',()=>{
 for(const scope of ['new','all'])for(const price of [40,149,150,2000,2001,2350,2650,3000,3001]){
   const x={internalSku:'SKU-1',platformListingStatus:{easyStore:{variantId:'83173679',status:'active'}},easyStorePrice:price,latestPurchaseCost:45,averageCost:50};
   const row=summarize(x,{...initial,scope},{sku:'SKU-1'});
   if(price<150||price>2000){assert.equal(row.skip,true);assert.equal(row.total2,undefined)}
   else assert.deepEqual(row,quote(price,50,initial));
 }
});
test('published reference, all three new products and exact rounding',()=>{
 for(const [p,c,a,b] of [[940,605,1812,2661],[680,250,1245,1771],[1000,400,1842,2631],[400,210,755,1094]]){
  let r=quote(p,c,initial);assert.deepEqual([r.total2,r.total3],[a,b]);
 }
 for(let s=150;s<8000;s+=17)for(let c=5;c<s*.85;c+=33){
   let {b,d,hold}=quote(s,c,initial);if(hold)continue;
   for(let [u,k]of [[b,70],[d,60]]){let f=u=>(85*u-100*c)*100-k*(85*s-100*c);assert.ok(f(u)>=0&&f(u-1)<0)}
 }
});
test('discount applies to incremental units only, guards invalid percentages and cost',()=>{
 let v=validate({...initial,mode:'percent',two:10,three:15});assert.deepEqual(quote(400,210,v),{b:360,d:340,total2:760,total3:1100});
 assert.ok(quote(400,320,v).hold);assert.ok(quote(400,0,v).hold);assert.ok(quote(400,NaN,v).hold);
 for(let change of [{two:100},{two:0},{three:-1},{two:20},{mode:'x'},{three:10.9}])assert.throws(()=>validate({...v,...change}));
});
test('exclusions and inactive products stay out',()=>{
 let x={internalSku:'5000244-1',platformListingStatus:{easyStore:{variantId:'83173679',status:'active'}},easyStorePrice:1000,latestPurchaseCost:400,averageCost:350};
 assert.equal(summarize(x,initial).total3,2631);
 assert.ok(summarize(x,{...initial,exclude:[x.internalSku]}).hold);assert.ok(summarize({...x,enabled:false},initial).hold);
});
