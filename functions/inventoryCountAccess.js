const averageCostModel=require('./inventoryAverageCost');
'use strict';
const crypto=require('node:crypto');
const clean=v=>String(v==null?'':v).trim(),num=v=>{const n=Number(v);return Number.isFinite(n)?n:null;};
function normalizeLayers(value){return (Array.isArray(value)?value:[]).map((l,i)=>({layerId:clean(l.layerId)||'L'+i,qtyRemaining:Math.max(0,Number(l.qtyRemaining||l.qty||0)),originalQty:Math.max(0,Number(l.originalQty||l.qty||0)),unitCost:num(l.unitCost),costKnown:l.costKnown!==false&&num(l.unitCost)!=null,receivedAt:l.receivedAt||'',referenceType:clean(l.referenceType)||'unknown',referenceId:clean(l.referenceId)})).filter(l=>l.qtyRemaining>0).sort((a,b)=>new Date(a.receivedAt||0)-new Date(b.receivedAt||0));}
function materialize(raw){const target=Math.max(0,Number(raw.currentStock||0));let layers=normalizeLayers(raw.costLayers),total=layers.reduce((s,l)=>s+l.qtyRemaining,0);if(total<target){const fallback=num(raw.averageCost)!=null?num(raw.averageCost):num(raw.latestPurchaseCost);layers.push({layerId:'mobile-fallback',qtyRemaining:target-total,originalQty:target-total,unitCost:fallback,costKnown:fallback!=null,receivedAt:'1970-01-01T00:00:00.000Z',referenceType:'fallback',referenceId:'LEGACY'});}if(total>target){let extra=total-target;for(let i=layers.length-1;i>=0&&extra>0;i--){const take=Math.min(extra,layers[i].qtyRemaining);layers[i].qtyRemaining-=take;extra-=take;}layers=layers.filter(l=>l.qtyRemaining>0);}return layers;}
function stats(layers){layers=normalizeLayers(layers);const qty=layers.reduce((s,l)=>s+l.qtyRemaining,0),known=layers.filter(l=>l.costKnown&&l.unitCost!=null),knownQty=known.reduce((s,l)=>s+l.qtyRemaining,0),value=known.reduce((s,l)=>s+l.qtyRemaining*l.unitCost,0);return {layers,averageCost:qty>0&&knownQty===qty?value/qty:null,inventoryValue:value,costIncomplete:qty>knownQty};}
function adjustLayers(raw,target){return averageCostModel.snapshot(raw,target);}

function createInventoryCountAccess({db,FieldValue,requireManager,now=Date.now}){
  const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
  const rememberedLifetime=90*24*3600000;
  async function login(data){
    if(data.action==='logout'){
      if(/^[A-Za-z0-9_-]{40,100}$/.test(clean(data.token)))await db.collection('inventoryCountSessions').doc(hash(data.token)).set({revoked:true,expiresAtMs:0,expiresAt:new Date(now())},{merge:true});
      return {ok:true};
    }
    const doc=await db.collection('opsSettings').doc('inventoryCount').get(),setting=doc.exists?doc.data():{};
    if(setting.enabled===false)throw Error('盤點入口目前已停用。');
    if(!/^[a-f0-9]{64}$/i.test(clean(setting.pinHash)))throw Error('請管理者先在庫存作業設定盤點密碼。');
    const actual=hash(clean(data.pin)),expected=clean(setting.pinHash).toLowerCase();
    if(!crypto.timingSafeEqual(Buffer.from(actual),Buffer.from(expected)))throw Error('盤點密碼不正確。');
    const token=crypto.randomBytes(32).toString('base64url');
    const remember=data.remember===true,expiresAtMs=now()+(remember?rememberedLifetime:8*3600000);
    await db.collection('inventoryCountSessions').doc(hash(token)).set({expiresAtMs,expiresAt:new Date(expiresAtMs),pinVersion:expected,remember});
    return {ok:true,token};
  }
  async function session(token){
    if(!/^[A-Za-z0-9_-]{40,100}$/.test(clean(token)))throw Error('請重新輸入盤點密碼。');
    const ref=db.collection('inventoryCountSessions').doc(hash(token));
    await db.runTransaction(async tx=>{
      const [doc,settings]=await Promise.all([tx.get(ref),tx.get(db.collection('opsSettings').doc('inventoryCount'))]);
      if(!doc.exists||doc.data().revoked||doc.data().expiresAtMs<=now()||!settings.exists||settings.data().enabled===false||doc.data().pinVersion!==clean(settings.data().pinHash).toLowerCase())throw Error('盤點登入已失效，請重新輸入密碼。');
      if(doc.data().remember===true&&doc.data().expiresAtMs<now()+rememberedLifetime-24*3600000){
        const expiresAtMs=now()+rememberedLifetime;
        tx.update(ref,{expiresAtMs,expiresAt:new Date(expiresAtMs)});
      }
    });
  }
  async function authorize(data,req){
    if(req && req.headers && req.headers.authorization){
      if(!requireManager)throw Error('管理者登入尚未啟用。');
      const identity=await requireManager(req);
      const settings=await db.collection('opsSettings').doc('inventoryCount').get();
      if(settings.exists && settings.data().enabled===false)throw Error('盤點入口目前已停用。');
      return identity;
    }
    await session(data.token);return null;
  }
  async function products(data,req){
    await authorize(data,req);
    // Look up the existing uploads only for the product the employee opened.
    if (data.action === 'mobile-uploads') {
      const id = clean(data.productId);
      if (!id || id.includes('/') || id.length > 1500) throw Error('請重新選取商品。');
      const raw = (await db.collection('opsInternalProducts').doc(id).get()).data();
      if (!raw || raw.enabled === false) throw Error('找不到這項商品，請重新搜尋。');
      const videos = Array.isArray(raw.productVideos) ? raw.productVideos : [];
      return {
        ok: true, id,
        physicalImageUrls: Array.isArray(raw.physicalImageUrls) ? raw.physicalImageUrls : [],
        productVideos: videos.filter(Boolean).map(v => Object.fromEntries(
          ['url','originalUrl','fileName','videoBrandStatus'].filter(k => v[k] !== undefined).map(k => [k,v[k]])))
      };
    }
    const fields=['internalName','originalName','onlineName','name','internalSku','sku','code','barcode','model','brand','category','variantName','alternateNames','searchKeywords','imageUrl','imageUrls','variantImageUrl','variantImageUrls','parentImageUrls','enabled','currentStock','physicalImageUrls','productVideos'];
    if(data.action==='barcode')fields.push('storePrice','originalSalePrice','salePrice','retailPrice','status');
    const compact = data.action === 'mobile-count' || data.action === 'mobile-media';
    const mobileFields = ['internalName','originalName','onlineName','name','internalSku','sku','code',
      'barcode','model','brand','category','variantName','currentStock'];
    const readFields = compact ? [...mobileFields,'enabled','imageUrl','imageUrls','variantImageUrl',
      'variantImageUrls','parentImageUrls'] : fields;
    function projection(collection,selected){const query=db.collection(collection);return (typeof query.select==='function'?query.select(...selected):query).limit(10000).get();}
    const [products,listingCases]=await Promise.all([projection('opsInternalProducts',readFields),projection('opsProductListingCases',['productId','variantGroupEnabled','variantGroupPrimaryImageUrl','variantGroupItems','listingIntent','listingMode','variantChildImageUrl','updatedAt'])]);
    const {detailImageMap,thumbnail}=require('./productThumbnail'),details=detailImageMap(listingCases.docs);
    // Mobile search uses one thumbnail per SKU. Never send entire galleries for a stock count.
    if (compact) {
      const result = [];
      for (const doc of products.docs) {
        const raw = doc.data();
        if (raw.enabled === false) continue;
        const thumb = thumbnail(raw,doc.id,details);
        const item = {id:doc.id, detailThumbnailUrl:thumb.detailThumbnailUrl || thumb.groupThumbnailUrl};
        for (const field of mobileFields) {
          if (raw[field] !== undefined && raw[field] !== '') item[field] = raw[field];
        }
        result.push(item);
      }
      return {ok:true,products:result};
    }
    return {ok:true,products:products.docs.map(doc=>({id:doc.id,raw:doc.data()})).filter(row=>row.raw.enabled!==false).map(({id,raw})=>({id,...Object.fromEntries(fields.filter(key=>key!=='productVideos'&&raw[key]!==undefined).map(key=>[key,raw[key]])),...thumbnail(raw,id,details),productVideos:(Array.isArray(raw.productVideos)?raw.productVideos:[]).map(video=>Object.fromEntries(['url','originalUrl','fileName','videoBrandStatus','youtubeStatus','youtubeUrl'].filter(key=>video[key]!==undefined).map(key=>[key,video[key]])))}))};
  }
  async function save(data,req){
    const identity=await authorize(data,req);
    const id=clean(data.productId),operationId=clean(data.operationId),operator=clean(identity?(identity.name||identity.email||identity.employeeId):data.operator).slice(0,100),target=Number(data.target),expected=Number(data.expectedStock);
    if(!id||id.includes('/')||!/^[A-Za-z0-9_-]{16,100}$/.test(operationId)||!operator||!Number.isSafeInteger(target)||target<0||target>1000000||!Number.isFinite(expected))throw Error('盤點資料不完整。');
    const productRef=db.collection('opsInternalProducts').doc(id),operationRef=db.collection('inventoryCountOperations').doc(operationId),inventoryRef=db.collection('opsInventoryTransactions').doc('COUNT-'+operationId),queueRef=db.collection('opsPlatformInventoryQueue').doc(id);
    const fingerprint=hash(JSON.stringify([id,target,expected,operator,clean(data.note)]));
    return db.runTransaction(async tx=>{
      const prior=await tx.get(operationRef);if(prior.exists){if(prior.data().fingerprint!==fingerprint)throw Error('這筆盤點操作已使用，請重新確認。');return prior.data().result;}
      const doc=await tx.get(productRef);if(!doc.exists)throw Error('商品主檔不存在。');const raw=doc.data(),before=Number(raw.currentStock||0);
      if(before!==expected)throw Error('庫存已被其他銷售或盤點更新，請重新搜尋商品並確認數量。');
      const adjusted=adjustLayers(raw,target),sku=clean(raw.internalSku||raw.sku),result={ok:true,before,after:target};
      tx.update(productRef,{currentStock:target,costLayers:adjusted.layers,averageCost:adjusted.averageCost,inventoryValue:adjusted.inventoryValue,costIncomplete:adjusted.costIncomplete,updatedAt:FieldValue.serverTimestamp(),updatedBy:operator});
      tx.set(queueRef,{productId:id,sku,targetStock:target,status:'pending',reason:'mobileStocktake',updatedAt:FieldValue.serverTimestamp(),updatedBy:operator,version:'mobile-count-server-v1'},{merge:true});
      tx.set(inventoryRef,{type:'adjustment',productId:id,productName:clean(raw.internalName||raw.originalName||raw.onlineName),sku,qtyChange:target-before,beforeStock:before,afterStock:target,unitCost:averageCostModel.unit(raw),costMethod:'MANUAL_AVERAGE',referenceType:'stocktake',referenceId:'COUNT-'+operationId,stocktakeNo:'COUNT-'+operationId,counterName:operator,source:'mobile',note:clean(data.note)||'手機庫存盤點',occurredAt:new Date(),createdAt:FieldValue.serverTimestamp(),createdBy:operator,version:'mobile-count-server-v1'});
      tx.create(operationRef,{fingerprint,result,createdAt:FieldValue.serverTimestamp()});return result;
    });
  }
  return {login,products,save,session};
}
module.exports={createInventoryCountAccess,adjustLayers};
