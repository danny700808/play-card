'use strict';
// Local PDFs stay on the packing PC. This module never requests a shipment.
(function () {
  const BASE = 'http://127.0.0.1:18182';
  const LAYOUT = 'packing-footer-v1';
  const SHEET = 'packing-sheet-v1';
  const SELLER = 'shopee-address-v1';
  const sellerSupported = health => health?.service === 'youzi-shipping-print' &&
    Array.isArray(health.printProfiles) && health.printProfiles.includes(SELLER);
  function sellerContact(row, links) {
    if (row.channel !== '蝦皮' || row.platform !== 'EasyStore' || row.documentType !== SELLER ||
        row.shippingMethod !== 'seller-home' || (row.tracking ?? '') !== '' ||
        typeof row.key !== 'string' || !/^EasyStore:[0-9]{1,30}$/.test(row.key) ||
        typeof row.orderNo !== 'string' || !/^[A-Z0-9]{14}$/.test(row.orderNo) ||
        row.stage === 'cancelled' || row.handlingAction === 'cancelled' || links.print || links.label)
      throw Error('賣家宅配的訂單或物流方式不符，請重新讀取訂單，尚未送印。');
    const {recipient, phone = '', address} = links.sellerAddress || {};
    if ([recipient, address, ...(phone === '' ? [] : [phone])].some(value => typeof value !== 'string' || !value.trim() ||
        /[*＊●•○〇◯■□…⋯？?�█✱✳]|[xXｘＸ]{2,}|未提供|待確認|已隱藏|已遮蔽|不提供|未知/.test(value)))
      throw Error('賣家宅配請填完整姓名與地址，電話可留空，請勿填入遮碼資料。尚未送印。');
    return {recipient:recipient.trim(), phone:phone.trim(), address:address.trim()};
  }
  let generation = 0, inFlight = false, currentButton = null;
  const $ = id => document.getElementById(id);
  async function local(path, body) {
    let response;
    try {
      response = await fetch(BASE + path, {
        method: body ? 'POST' : 'GET',
        headers: body ? {'Content-Type': 'application/json', 'X-Youzi-Print': '1'} : {},
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(120000), cache: 'no-store',
      });
    } catch {
      throw Error(path === '/print'
        ? '送印結果尚未確認。請先查看印表機，勿連續重按。'
        : '列印助手未連線；請在這台電腦開啟出貨列印助手，或從「更多」開啟原單。');
    }
    const result = await response.json();
    if(!response.ok && path==='/cached-document' && response.status===422){
      if(result.code==='not_ready'||(!body.tracking&&result.code==='order_changed'))return null;
      if(result.code==='peer_unavailable')throw Object.assign(Error('主機無法讀取副機的原單共用資料夾，請確認副機已開機且已完成唯讀共用設定。尚未送印。'),{code:'peer_unavailable'});
      if(result.code==='multiple_parcels')throw Error('這筆訂單有多個原物流號碼，請先核對要補印的包裹。');
    }
    if (!response.ok) throw Error(result.error || '本機列印未完成。');
    return result;
  }
  async function documentBase64(url) {
    const response = await fetch(url, {cache: 'no-store', signal: AbortSignal.timeout(60000)});
    if (!response.ok) throw Error('原單連結已失效，請關閉單據後重新開啟。');
    const blob = await response.blob();
    if (blob.size > 15 * 1024 * 1024) throw Error('原單超過本機列印大小限制。');
    const head = await blob.slice(0, 5).text();
    if (head !== '%PDF-') throw Error('這張原單是網頁格式，請使用「開啟原單列印」。');
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(Error('無法讀取原單。'));
      reader.readAsDataURL(blob);
    });
  }
  function reset() {
    generation++;
    $('localPrintControls')?.remove();
    currentButton = null;
  }
  async function packingSheet(row) {
    window.ShippingModel.packingLabel(row);
    const grouped = new Map(), photos = new Map();
    for (const item of row.items) {
      const quantity = Number(row.stage === 'partial' ? item.remaining : item.quantity);
      if (!quantity) continue;
      const name = String(item.name || '').trim(), variant = String(item.variant || '').trim();
      const sku = window.ShippingModel.formatSku(item.sku), key = JSON.stringify([name, variant, sku]);
      if (grouped.has(key)) grouped.get(key).quantity += quantity;
      else grouped.set(key, {name, variant, sku, quantity, image: item.image || ''});
    }
    const items = [...grouped.values()];
    if (items.length > 120) throw Error('這筆訂單超過包貨明細的單次列印數量。');
    async function photo(url) {
      if (!url) return '';
      if (!photos.has(url)) photos.set(url, (async () => {
        if (!url.startsWith('https:')) throw Error('商品圖片網址不正確。');
        const response = await fetch(url, {credentials:'omit', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(15000)});
        if (!response.ok) throw Error('商品圖片讀取失敗。');
        const blob = await response.blob();
        if (blob.size > 8 * 1024 * 1024) throw Error('商品圖片過大。');
        const image = await createImageBitmap(blob);
        try {
          const scale = Math.min(1, 600 / Math.max(image.width, image.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.width * scale));
          canvas.height = Math.max(1, Math.round(image.height * scale));
          const context = canvas.getContext('2d');
          context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          return canvas.toDataURL('image/jpeg', .8).split(',')[1];
        } finally { image.close(); }
      })());
      return photos.get(url);
    }
    // Bound concurrent decoding; every supplied photo must be ready before paper is sent.
    for (let start = 0; start < items.length; start += 3) await Promise.all(items.slice(start, start + 3).map(async item => {
      try { item.imageBase64 = await photo(item.image); }
      catch { throw Error(`商品 ${item.sku || item.name} 的照片尚未讀取完成，尚未送印，請稍後再試。`); }
      delete item.image;
    }));
    return {version:SHEET, orderNo:row.orderNo, channel:row.channel, items,
      recipient:/^(未提供|未知|待確認|不提供|—|-|無)$/.test(String(row.recipient || '').trim())?'':String(row.recipient || '').trim(), buyer:String(row.buyerAccount || row.buyerUsername || '').trim(),
      carrier:String(row.carrier || ''), tracking:String(row.tracking || '')};
  }
  function attach(row, links, recordPrint, recordSubmitted, options = {}) {
    reset();
    if (!row || !links || !['MOMO', '蝦皮', '酷澎', '官網', 'LINE'].includes(row.channel)) {
      if(options.silent)throw Error('此訂單尚未提供可列印的貨運單。');
      return;
    }
    const own = generation;
    const box = document.createElement('div');
    box.id = 'localPrintControls';
    box.className = 'local-print-controls';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'primary';
    const carrierMethod = /7-11/.test(row.carrier || '') ? 'seven' : /全家/.test(row.carrier || '') ? 'family' : '';
    const shippingMethod = row.shippingMethod || carrierMethod;
    const momoStore = row.channel === 'MOMO' && ['seven', 'family'].includes(shippingMethod);
    const vendor=row.channel==='MOMO' && shippingMethod==='vendor' && row.documentType==='momo-address-v1';
    const postal = vendor || row.documentType === 'postal-address-v1' && shippingMethod === 'postal' && ['官網','LINE'].includes(row.channel);
    const seller = row.documentType === SELLER || shippingMethod === 'seller-home' || links.sellerAddress !== undefined;
    const printProfile = seller ? SELLER : vendor ? 'momo-address-v1' : postal ? 'postal-address-v1' : momoStore ? 'momo-cvs-v1' : '';
    // Use the saved invoice choice only for the two shop-created print areas.
    // Seller address, tracking, the carrier PDF and the shipment event always use row.
    function packingData(){
      if(options.invoicePacking===undefined)return {row,footer:window.ShippingModel.packingLabel(row)};
      if(row.platform!=='EasyStore'||row.channel!=='蝦皮'||typeof options.invoicePacking!=='function')
        throw Error('無法核對本次包貨明細，尚未送印。');
      const agreed=options.invoicePacking(row);
      if(!Number.isSafeInteger(agreed?.total)||agreed.total<1||agreed.total>999999999)
        throw Error('開票金額有誤，尚未送印。');
      const packingRow={...row,items:agreed.items};
      // The v1 helper calls the footer's number paidAmount. Do not assign
      // either this number or its display status to the actual payment.
      const footer={...window.ShippingModel.packingLabel(packingRow),
        paidAmount:agreed.total,paidCurrency:'TWD',paidAmountStatus:'confirmed'};
      return {row:packingRow,footer};
    }
    const prepareBody = () => ({channel: row.channel, ...(seller ? {sellerAddress:sellerContact(row, links)} : {pdfBase64}),
      orderKey: row.key, orderNo: row.orderNo, tracking: row.tracking || '',
      packingFooter: packingData().footer,
      ...(sheet ? {packingSheet:sheet} : {}),
      ...(printProfile ? {printProfile, shippingMethod} : {})});
    function checkPrepared(job) {
      if (job.layoutVersion !== (postal || seller ? printProfile : LAYOUT) || !job.preview?.startsWith('data:image/png;base64,'))
        throw Error('副機尚未回傳新版商品標籤與預覽，尚未送印。');
      if (options.packingSheet && (job.packingSheetVersion !== SHEET || job.packingPages !== Math.ceil(sheet.items.length / 3) ||
          !Number.isInteger(job.shippingPages) || job.shippingPages < 1 || job.pages !== job.packingPages + job.shippingPages))
        throw Error('包貨明細與貨運單尚未完整合併，尚未送印。');
      if (momoStore && (job.printProfile !== printProfile || (job.shippingPages ?? job.pages) !== 1 ||
          !Array.isArray(job.paperMm) || job.paperMm.length !== 2 || job.paperMm[0] !== 100 || job.paperMm[1] !== 150))
        throw Error('副機未回傳正確的超商單張版型，尚未送印。請更新副機列印助手。');
      if (postal && (job.printProfile !== printProfile || job.barcodeCount !== 0 ||
          !Array.isArray(job.paperMm) || job.paperMm.join(',') !== '100,150'))
        throw Error('副機未回傳正確的郵局寄件標籤，請更新列印助手。');
      if (seller && (job.printProfile !== SELLER || job.barcodeCount !== 0 ||
          (options.packingSheet ? job.shippingPages : job.pages) !== 1 ||
          !Array.isArray(job.paperMm) || job.paperMm.length !== 2 || job.paperMm[0] !== 100 || job.paperMm[1] !== 150))
        throw Error('賣家宅配標籤的版型、頁數或紙張尺寸不符，尚未送印。');
      return job;
    }
    function showPrepared(job) {
      if(options.silent)return;
      const image = $('documentPreviewImage'), zoom = $('zoomDocumentPreview');
      if (!image || !zoom) return;
      image.src = job.preview; image.hidden = false; zoom.hidden = false;
      $('documentPlaceholder').hidden = true;
      $('previewCaption').hidden = false;
      $('previewCaption').textContent = `實際列印版面 · 100 × 150 mm · 共 ${job.pages} 張`;
      zoom.onclick = () => {
        $('largeImage').src = job.preview;
        $('largeImage').alt = '實際列印第一張預覽';
        $('imageTitle').textContent = '實際列印第一張預覽';
        $('imageDialog').showModal();
      };
    }
    let reprint = window.ShippingModel.wasPrinted(row);
    let pdfBase64, preparedJob, sheet, ready = false;
    const label = () => reprint ? '再次列印貨運單' : '列印貨運單';
    const active = () => generation === own && (options.silent ? options.isActive?.() !== false : $('documentDialog').open);
    button.textContent = label();
    button.disabled = true;
    currentButton = button;
    const status = document.createElement('p');
    status.className = 'muted';
    status.setAttribute('role', 'status');
    status.textContent = '檢查本機列印服務…';
    box.append(button, status);
    if(!options.silent)($('localPrintSlot') || $('documentControls')).prepend(box);
    function report(message,step){status.textContent=message;if(active())options.onStatus?.(message,step);}
    // Prepare without submitting paper. Resolve the persisted local print state
    // before enabling the action, so a reprint never needs a discovery click.
    async function preparePreview() {
      if (seller) sellerContact(row, links);
      report('正在確認本機列印助手與版型支援…',3);
      const result = await local('/health');
      if (!active()) return;
      if (result.service !== 'youzi-shipping-print') throw Error('本機連線服務不符。');
      if (seller && !sellerSupported(result)) throw Error('請更新這台電腦的出貨列印助手以支援賣家宅配，尚未送印。');
      if (!result.packingLayouts?.includes(LAYOUT))
        throw Error('副機列印助手需要更新商品標籤版型，尚未送印。');
      if (options.packingSheet && !result.packingSheets?.includes(SHEET))
        throw Error('副機列印助手需要更新包貨明細合併列印功能，尚未送印。');
      if (row.channel === 'MOMO' && carrierMethod && carrierMethod !== shippingMethod)
        throw Error('物流方式與列印版型不一致，請先重新讀取最新訂單。');
      if (postal && !result.printProfiles?.includes(printProfile))
        throw Error('副機列印助手需要更新郵局寄件標籤版型，尚未送印。');
      $('printerHint').textContent = seller ? '賣家宅配 · 100 × 150 mm · 姓名、地址，電話選填' : vendor ? '自訂物流寄件單 · 100 × 150 mm' : postal ? '郵局寄件標籤 · 100 × 150 mm；郵件條碼由郵局交寄時提供。' : row.channel === 'MOMO'
        ? momoStore ? 'MOMO 超商單：單張原單，100 × 150 mm；底部放品名、貨號、數量。'
          : 'MOMO：左右雙聯共兩張 100 × 150 mm；第一張底部放商品資料，第二張底部留白。'
        : '100 × 150 mm；原單置中，底部放品名、貨號、數量。';
      if (momoStore && (!Array.isArray(result.printProfiles) || !result.printProfiles.includes(printProfile)))
        throw Error('副機列印助手需要更新 MOMO 超商單版型，尚未送印。');
      if (momoStore && !links.print)
        throw Error('主機尚未完成這張超商原單的版型與條碼核對，尚未送印。請重新讀取訂單。');
      if (!seller) {
        report('正在下載正式貨運單 PDF…',3);
        pdfBase64 = await documentBase64(links.print || links.label);
      }
      if (options.packingSheet) {report('正在讀取商品圖片並整理包貨明細…',4);sheet = await packingSheet(packingData().row);}
      if (!active()) return;
      report(seller ? '本機助手正在製作賣家宅配標籤、核對收件資料與頁數…' : '本機助手正在轉換列印版面、核對條碼與頁數…',4);
      preparedJob = checkPrepared(await local('/prepare', prepareBody()));
      if (!active()) return;
      if (!['prepared', 'preview', 'submitted'].includes(preparedJob.status))
        throw Error('這份單據正在處理或送印結果不明，請先查看印表機。');
      if (preparedJob.alreadySubmitted || preparedJob.status === 'submitted') reprint = true;
      showPrepared(preparedJob);
      ready = true;
      button.textContent = label();
      report(`貨運單已備妥，共 ${preparedJob.pages} 張。`);
    }
    let preparationError;
    const preparation = preparePreview().catch(error => {
      preparationError=error;
      if (active()) status.textContent = error.message;
    }).finally(() => {
      if (active()) button.disabled = inFlight;
    });
    button.onclick = async () => {
      if (inFlight) return;
      inFlight = true;
      button.disabled = true;
      let phase = '副機準備標籤';
      try {
        await preparation;
        if (!active()) return;
        if (!ready) {
          if(options.silent)throw preparationError||Error('貨運單尚未備妥，未送印。');
          await preparePreview();
        }
        if (!active() || !ready) return;
        // This explicit button click authorizes one copy, including a reprint.
        // Preparation and network retries never call /print automatically.
        report(reprint ? '正在準備重印並核對列印工作…' : '正在完成版面核對並建立列印工作…',4);
        let job = checkPrepared(await local('/prepare', {...prepareBody(), reprint}));
        if (!active()) return;
        if (job.status === 'submitted' && !reprint) {
          reprint = true;
          job = checkPrepared(await local('/prepare', {...prepareBody(), reprint: true}));
          if (!active()) return;
        }
        if (job.status !== 'prepared') throw Error('這份單據正在處理或送印結果不明，請先查看印表機。');
        showPrepared(job);
        // Recheck the same selection after asynchronous rendering. Never fall
        // back to the original contents if the selection expired in the meantime.
        if(options.invoicePacking!==undefined)packingData();
        report(`${postal||seller?'寄件資料核對完成':'條碼檢查通過'}，正在送交印表機 ${job.pages} 張…`,5);
        phase = '副機送交印表機';
        const submission = local('/print', {jobId: job.jobId});
        // Only an explicit direct print of a newly prepared label may start
        // the separate invoice request. Never couple the two responses.
        if (options.silent && options.onFirstPrint && !seller && !reprint &&
            row.platform === 'EasyStore' && row.channel === '蝦皮' && !row.handled &&
            preparedJob.status === 'prepared' && !preparedJob.alreadySubmitted &&
            !job.alreadySubmitted && job.jobId && job.jobId === preparedJob.jobId) {
          void Promise.resolve().then(options.onFirstPrint).catch(() => {
            if (generation === own) status.textContent = '發票請求未確認，請在「已處理」核對。';
          });
        }
        const result = await submission;
        if (result.status !== 'submitted') throw Error('送印結果不明，請先查看印表機。');
        // Submitted to Windows is not proof that labels physically printed.
        if (generation === own) {
          report(`已送出 ${job.pages} 張，正在更新處理紀錄…`,6);
          reprint = true;
          button.textContent = '再次列印貨運單';
        }
        phase = '保存送印紀錄（已送出，請勿重複列印）';
        await (recordSubmitted || recordPrint)();
      } catch (error) {
        if (generation === own) status.textContent = `訂單 ${row.orderNo} · ${phase}：${error.message}`;
        if(options.silent)throw Error(`訂單 ${row.orderNo} · ${phase}：${error.message}`);
      } finally {
        inFlight = false;
        if (currentButton) currentButton.disabled = false;
      }
    };
    return {print:button.onclick};
  }
  async function printDocument(row,links,recordSubmitted,options={}){
    if(inFlight)throw Error('另一張貨運單正在送印，請等待。');
    return attach(row,links,async()=>{},recordSubmitted,{...options,silent:true}).print();
  }
  async function savedShopeeDocument(row){
    const result=await local('/cached-document',{channel:'蝦皮',mode:'reprint',orderNo:row.orderNo,tracking:row.tracking||''});
    if(!result)return null;
    if(result.source!=='saved_original'||!result.tracking||(row.tracking&&result.tracking!==row.tracking)||!result.pdfBase64?.startsWith('JVBERi0'))
      throw Error('保存的原貨運單未通過物流號碼或文件核對，已停止補印。');
    return {pdf:Uint8Array.from(atob(result.pdfBase64),c=>c.charCodeAt(0)),tracking:result.tracking,preview:result.previewDataUrl};
  }
  async function sellerDocument(row,link){
    const url=new URL(link);
    if(url.origin!=='https://asia-east1-youzi-c1b74.cloudfunctions.net'||url.pathname!=='/shippingDeskApi'||
       url.username||url.password||url.searchParams.get('kind')!=='label'||!url.searchParams.get('ticket'))
      throw Error('賣家中心文件連結無效，已停止送印。');
    const pdfBase64=await documentBase64(url.href);
    const expected=row.tracking||row.savedOriginalTracking||'';
    const result=await local('/preview',{channel:'蝦皮',orderNo:row.orderNo,tracking:expected,pdfBase64});
    if(!result?.tracking||(expected&&result.tracking!==expected)||!(result.barcodeCount>0)||
        !result.previewDataUrl?.startsWith('data:image/png;base64,'))
      throw Error('賣家中心寄件單未通過單號或條碼核對，已停止送印。');
    return {tracking:result.tracking,pdf:Uint8Array.from(atob(pdfBase64),c=>c.charCodeAt(0)),preview:result.previewDataUrl};
  }
  window.YouziLocalPrint = {attach, reset, printDocument, savedShopeeDocument, sellerDocument,
    async supportsSellerAddress(){try{return sellerSupported(await local('/health'));}catch{return false;}},
    async supportsMomoAddress(){try{return (await local('/health')).printProfiles?.includes('momo-address-v1')===true;}catch{return false;}}};
})();





