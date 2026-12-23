(function(root){
  'use strict';
  const labels={arranged:'已安排出貨',acquired:'已取單',print_requested:'已開啟列印',printed:'已印單',shipped:'已出貨',processed:'已處理',cancelled:'已取消'};
  const model={
    packingLabel(row){
      if(row.stale||row.handlingChanged)throw Error('訂單資料待核對，尚未送印。');
      if(!Array.isArray(row.items)||!row.items.length)throw Error('尚未取得商品資料，尚未送印。');
      const items=[];
      for(const item of row.items){
        const quantity=row.stage==='partial'?item.remaining:item.quantity;
        if(quantity==null||typeof quantity==='boolean'||String(quantity).trim()===''||!Number.isInteger(Number(quantity))||Number(quantity)<0||item.heldQuantity>0)
          throw Error('商品數量待核對，尚未送印。');
        if(Number(quantity)===0)continue;
        const name=String(item.name||'').trim(),sku=model.formatSku(item.sku);
        if(!name)throw Error('品名不完整，尚未送印。');
        const variant=String(item.variant||'').trim();
        items.push({name:name+(variant&&!name.includes(variant)?' / '+variant:''),sku,quantity:Number(quantity)});
      }
      if(!items.length)throw Error('沒有可核對的出貨商品，尚未送印。');
      // The footer's customer number is the buyer's final order amount,
      // whether already paid or still due on delivery.
      const amount=row.paidAmountStatus==='pending_collection'?row.payableAmount:row.paidAmount;
      const known=['confirmed','pending_collection'].includes(row.paidAmountStatus)&&
        row.paidCurrency==='TWD'&&(typeof amount==='string'||typeof amount==='number')&&
        /^\d{1,12}(?:\.\d{1,2})?$/.test(String(amount))&&Number.isFinite(Number(amount));
      // Keep the installed v1 print helper's field names. "confirmed" here
      // validates the label number only; never mutate the order/payment state.
      return {version:'packing-footer-v1',orderNo:row.orderNo,items,
        paidAmount:known?amount:null,paidCurrency:row.paidCurrency,
        paidAmountStatus:known?'confirmed':'unconfirmed'};
    },
    paidAmount(row){
      if(row.stale)return {text:'實付金額：待更新',confirmed:false,note:'訂單資料尚未更新，請重新讀取後核對。'};
      if(row.paidAmountStatus==='review')return {text:'實付金額：需核對',confirmed:false,note:row.paidAmountNote||'請核對退款或拆單明細。'};
      if(row.paidAmountStatus==='pending_collection'&&row.paidCurrency==='TWD'&&
        typeof row.payableAmount==='string'&&/^\d{1,12}(?:\.\d{1,2})?$/.test(row.payableAmount)){
        return {text:`待收款：NT$${Number(row.payableAmount).toLocaleString('zh-TW',{maximumFractionDigits:2})}`,confirmed:false,note:row.paidAmountNote};
      }
      const raw=row.paidAmount;
      const valid=(typeof raw==='string'||typeof raw==='number')&&
        /^\d{1,12}(?:\.\d{1,2})?$/.test(String(raw))&&Number.isFinite(Number(raw));
      const currency=String(row.paidCurrency||'');
      if(row.paidAmountStatus!=='confirmed'||!valid||!/^[A-Z]{3}$/.test(currency)){
        return {text:'實付金額：待確認',confirmed:false,note:row.paidAmountNote||'尚未取得可確認的實付金額，請核對平台付款明細。'};
      }
      const amount=Number(raw).toLocaleString('zh-TW',{maximumFractionDigits:2});
      return {text:`${row.paidAmountScope==='parcel'?'本包裹實付':'實付金額'}：${currency==='TWD'?'NT$':currency+' '}${amount}`,
        confirmed:true,note:row.paidAmountNote||'平台回傳的實付金額'};
    },
    formatSku(value){
      const raw=String(value||'').trim().replace(/\s+/g,'');
      if(/^\d{3}-/.test(raw))return raw;
      return raw.replace(/^(\d{3})(\d{4})(.*)$/,'$1-$2$3');
    },
    deliveryMethod(row){
      const names={TWL_HCT:'新竹物流',TWL_KERRY:'嘉里大榮',TWL_FM:'全家',TWL_711:'7-11'};
      const value=String(row.deliveryMethod||names[row.carrierCode]||row.carrier||'').trim();
      if(!value||['shipping fee','shipping','運費','預設物流','預設物流 (一般包裹)'].includes(value.toLowerCase()))return row.deliveryMethodNote?'配送資料未讀取':'配送方式待平台提供';
      return value.replace(/^第三方物流-/,'')+(row.deliveryMethodNote?'（上次核對）':'');
    },
    metadataBinding(row){return JSON.stringify([row.key,row.externalId,row.orderNo,row.stage,row.tracking,row.recipient,row.address,row.items]);},
    parseShippingDeadline(raw,verifiedAt,dayFirst=false){
      if(typeof raw!=='string'||raw.length>100||/[\x00-\x1f<>]/.test(raw))return null;
      let value=raw.normalize('NFKC').trim();
      const relative=value.match(/^(今天|今日|明天|明日)(.*)$/);
      if(relative){
        if(!Number.isFinite(Date.parse(verifiedAt)))return null;
        const local=new Date(Date.parse(verifiedAt)+8*3600000+(/明/.test(relative[1])?86400000:0));
        value=local.toISOString().slice(0,10)+relative[2];
      }
      let m=value.match(/^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(.*)$/);
      if(!m&&dayFirst){const d=value.match(/^(\d{1,2})-(\d{1,2})-(\d{4})(.*)$/);if(d)m=[d[0],d[3],d[2],d[1],d[4]];}
      if(!m)return null;
      const [year,month,day]=m.slice(1,4).map(Number);
      const rest=m[4].trim().replace(/^[,T]\s*/,'').replace(/\s*前$/,'').trim();
      let hour=0,minute=0,second=0;
      if(rest){
        const t=rest.match(/^(上午|早上|凌晨|下午|晚上|AM|PM)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(上午|早上|凌晨|下午|晚上|AM|PM)?$/i);
        if(!t||t[1]&&t[5])return null;
        hour=Number(t[2]);minute=Number(t[3]);second=Number(t[4]||0);
        const period=t[1]||t[5];
        if(period){if(hour<1||hour>12)return null;hour=hour%12+(/下午|晚上|PM/i.test(period)?12:0);}
      }
      const date=new Date(Date.UTC(year,month-1,day,hour,minute,second));
      if(year<1000||date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day||date.getUTCHours()!==hour||date.getUTCMinutes()!==minute||date.getUTCSeconds()!==second)return null;
      return {at:date.toISOString().slice(0,19)+'+08:00',precision:rest?'minute':'date'};
    },
    localLogistics(row,observation,verifiedAt){
      if(!row||row.platform!=='EasyStore'||row.channel!=='蝦皮'||row.stale||row.key!==observation?.key||String(row.externalId)!==String(observation.externalId)||row.orderNo!==observation.orderNo||
        !/^https:\/\/admin\.easystore\.co\/channels\/shopee\/taiwan\/orders\/\d+$/.test(observation.evidenceUrl||'')||
        typeof observation.deliveryMethod!=='string'||!observation.deliveryMethod.trim()||observation.deliveryMethod.length>100||/[\x00-\x1f<>]/.test(observation.deliveryMethod)||!Number.isFinite(Date.parse(verifiedAt)))return null;
      const source='本機 EasyStore 蝦皮通路後台';
      const patch={shippingDeadlineText:'',shippingDeadlineAt:'',shippingDeadlinePrecision:'',shippingDeadlineSource:source,shippingDeadlineVerifiedAt:verifiedAt,shippingDeadlineNote:''};
      if(!row.deliveryMethod||row.deliveryMethodSource)Object.assign(patch,{deliveryMethod:observation.deliveryMethod,deliveryMethodSource:source,deliveryMethodVerifiedAt:verifiedAt,deliveryMethodNote:''});
      let value=observation.shippingDeadlineText;
      if(typeof value!=='string'||!value.trim()||value.length>100||/[\x00-\x1f<>]/.test(value))return patch;
      value=value.trim();patch.shippingDeadlineText=value;
      const relative=value.match(/^(今天|今日|明天|明日)(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?(?:\s*前)?$/);
      if(relative){
        const local=new Date(Date.parse(verifiedAt)+8*3600000+(relative[1]==='明天'||relative[1]==='明日'?86400000:0));
        value=local.toISOString().slice(0,10)+(relative[2]?' '+relative[2]:'');
        patch.shippingDeadlineText=value+'（平台原文：'+patch.shippingDeadlineText+'）';
      }
      const parsed=model.parseShippingDeadline(value,verifiedAt,true);
      if(!parsed)return patch;
      patch.shippingDeadlineAt=parsed.at;
      patch.shippingDeadlinePrecision=parsed.precision;
      return patch;
    },
    logisticsGroup(row){
      const name=String(row.deliveryMethod||row.carrier||'').trim();
      if(row.carrierCode==='TWL_HCT'||/新竹(?:物流|貨運)|\bHCT\b/i.test(name))return 'hct';
      if(row.carrierCode||name&&!['shipping fee','shipping','運費','預設物流','預設物流 (一般包裹)','-'].includes(name.toLowerCase()))return 'other';
      return 'unknown';
    },
    shippingDeadline(row,now=new Date()){
      const raw=String(row.shippingDeadlineText||'').trim();
      const verified=String(row.shippingDeadlineVerifiedAt||'');
      const note=String(row.shippingDeadlineNote||'');
      const source=String(row.shippingDeadlineSource||'');
      const parsed=model.parseShippingDeadline(raw,verified,/EasyStore.*蝦皮/.test(source));
      const at=String(row.shippingDeadlineAt||parsed?.at||'');
      const precision=row.shippingDeadlinePrecision||parsed?.precision;
      const valid=source&&verified&&['date','minute'].includes(precision)&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(at)&&Number.isFinite(Date.parse(at));
      const stale=!!(row.stale||note||!Number.isFinite(Date.parse(verified))||now-Date.parse(verified)>86400000||Date.parse(verified)>now.getTime()+60000);
      if(!raw||!source||!verified)return {text:'最晚出貨：待確認',tone:'unknown',sort:Infinity,note:note||'尚未取得平台出貨期限，請核對平台。'};
      const day=value=>new Date(value).toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'});
      const expired=valid&&(precision==='date'?day(at)<day(now):Date.parse(at)<now.getTime());
      const today=valid&&day(at)===day(now);
      const pending=!model.isHandled(row)&&!['shipped','cancelled'].includes(row.stage);
      let display=raw;
      if(valid){
        const local=new Date(Date.parse(at)+8*3600000).toISOString();
        const clock=precision==='minute'&&local.slice(11,16)!=='23:59'?' '+local.slice(11,16):'';
        display=pending&&today&&!stale?`今日截止${clock}`:
          `${local.slice(0,4)}年${local.slice(5,7)}月${local.slice(8,10)}日${clock}`;
      }
      return {text:`最晚出貨：${display}${stale?'（待更新）':pending&&expired&&!today?'（已逾期）':''}`,
        tone:stale?'unknown':pending&&today?'today':pending&&expired?'overdue':'normal',
        sort:valid&&!stale?Date.parse(at):Infinity,
        note:`${source} · 核對 ${verified} · 平台原文：${raw}${note?' · '+note:''}${precision==='date'?' · 平台未提供確切時分':''}${!valid?' · 平台原文，無法確認絕對時間':''}`};
    },
    compareShippingPriority(a,b,now=new Date()){
      const aDeadline=model.shippingDeadline(a,now),bDeadline=model.shippingDeadline(b,now);
      const urgency=Number(bDeadline.tone==='today')-Number(aDeadline.tone==='today');
      if(urgency)return urgency;
      const left=aDeadline.sort,right=bDeadline.sort;
      if(left!==right)return left<right?-1:1;
      return String(a.date||'').localeCompare(String(b.date||''))||String(a.orderNo||'').localeCompare(String(b.orderNo||''));
    },
    searchCode(value){return String(value||'').toLowerCase().replace(/[^a-z0-9]/g,'');},
    shopeePrintUrl(row){
      if(row.platform!=='EasyStore'||row.channel!=='蝦皮'||!/^\d+$/.test(String(row.externalId||'')))return '';
      if(row.stage!=='shipped'&&!row.tracking&&!(row.handled&&row.handlingAction==='processed'))return '';
      return `https://admin.easystore.co/channels/shopee/taiwan/orders/awb?store_order_ids=${row.externalId}`;
    },
    async obtainDocument(api,row,options,onReview=()=>{}){
      const fresh=await api('/api/preview',{key:row.key,options});
      // A reprint must never silently turn into a new shipment.
      if((model.wasPrinted(row)||row.handled||row.canDownload||row.documentReady)&&fresh.action!=='download')throw Error('平台貨運單狀態已變更，請重新讀取訂單；這次未申請新出貨。');
      if(fresh.key!==row.key||!fresh.fingerprint)throw Error('未能核對這筆訂單，請重新讀取。');
      onReview(fresh);
      return api('/api/process',{key:row.key,options,fingerprint:fresh.fingerprint});
    },
    savedDocumentAvailable(row){
      return !!(row.documentReady&&!row.stale&&!row.handlingChanged&&!['cancelled','review'].includes(row.stage));
    },
    websiteOriginal(row){
      return row.platform==='EasyStore'&&row.channel==='官網'&&!!row.websiteReprintReceipt;
    },
    websiteStatus(row){
      if(row.stale)return '官網待更新';
      return ({pending:'官網未出貨',partial:'官網部分出貨',shipped:'官網已出貨',cancelled:'官網已取消'})[row.stage]||'官網待核對';
    },
    wasPrinted(row){
      if(model.websiteOriginal(row))return true;
      if(row.platform==='EasyStore' && row.channel==='官網' && row.stage==='partial' && !row.handled)return false;
      return Number(row.printCount)>0 || ['printed','print_requested','shipped'].includes(row.handlingAction) || row.stage==='shipped' ||
        (row.platform==='EasyStore' && row.channel==='蝦皮' && row.handlingAction==='processed' && (!!row.tracking || row.handlingSource==='副機送印' || row.canDownload));
    },
    documentActionLabel(row){
      if(row.channel==='官網'&&model.wasPrinted(row))return '補印原貨運單';
      if(model.wasPrinted(row))return '再次列印貨運單';
      if(row.channel==='蝦皮'&&row.handled&&row.handlingAction==='processed')return '補印貨運單';
      if(row.documentReady||row.handlingAction==='acquired')return '列印貨運單';
      if(row.handlingAction==='arranged')return '取回原貨運單';
      return '取得貨運單';
    },
    isHandled(row){
      return model.websiteOriginal(row)||!!row.handled&&!['acquired','arranged'].includes(row.handlingAction);
    },
    visibleInQueue(row,now=Date.now()){
      if(row.recentWebsitePrint && row.channel==='官網' && row.stage==='shipped')return now-Date.parse(row.handledAt)<86400000;
      if(['shipped','cancelled'].includes(row.stage))return false;
      // Retention for a submitted original awaiting reconciliation is owned by the host.
      if(model.websiteOriginal(row))return true;
      if(!model.isHandled(row)||row.handlingAction==='reopen')return true;
      if(model.deadlineExpired(row,now))return false;
      const completed=Date.parse(row.handledAt);
      return Number.isFinite(completed)&&now-completed<86400000;
    },
    deadlineExpired(row,now=Date.now()){
      if(row.recentWebsitePrint||model.websiteOriginal(row))return false;
      const parsed=model.parseShippingDeadline(String(row.shippingDeadlineText||''),row.shippingDeadlineVerifiedAt,/EasyStore.*蝦皮/.test(row.shippingDeadlineSource||''));
      const at=Date.parse(row.shippingDeadlineAt||parsed?.at||''),precision=row.shippingDeadlinePrecision||parsed?.precision;
      if(!row.shippingDeadlineSource||!Number.isFinite(at)||!['date','minute'].includes(precision))return false;
      return now>=(precision==='date'?Math.floor((at+28800000)/86400000)*86400000-28800000+86400000:at);
    },
    status(row){
      if(row.handlingChanged)return '資料有變，需核對';
      if(row.platform==='EasyStore'&&row.channel==='官網'){
        if(model.websiteOriginal(row)||row.recentWebsitePrint||row.handlingAction==='print_requested'||row.handlingAction==='printed'||Number(row.printCount)>0&&model.wasPrinted(row))return '已送印';
        if(row.stage==='shipped'||row.handlingAction==='shipped')return '送印待確認';
      }
      if(row.handled)return labels[row.handlingAction]||'已處理';
      if(row.stage==='review')return '需核對';
      return row.stage==='partial'?'未處理 · 部分待出貨':'未處理';
    }
  };
  if(typeof module!=='undefined')module.exports=model;
  else root.ShippingModel=model;
})(typeof window!=='undefined'?window:this);



