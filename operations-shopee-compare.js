/* Shopee 價格及庫存範本。只在本機比對及產檔，不呼叫賣家 API。 */
(function(global){
  'use strict';
  const sourceFiles=new WeakMap();
  const sheetPath='xl/worksheets/sheet1.xml',stringsPath='xl/sharedStrings.xml';
  const headers=['et_title_product_id','et_title_product_name','et_title_variation_id','et_title_variation_name','et_title_parent_sku','et_title_variation_sku','et_title_variation_price','ps_gtin_code','et_title_variation_stock','ps_minimum_purchase_quantity','et_title_reason'];
  const allowed=new Set([sheetPath,stringsPath,'xl/workbook.xml','xl/_rels/workbook.xml.rels','xl/styles.xml','xl/theme/theme1.xml','docProps/app.xml','docProps/core.xml','[Content_Types].xml','_rels/.rels']);
  const clean=v=>v==null?'':String(v).trim();
  const identity=v=>/^[1-9]\d*$/.test(clean(v))&&(typeof v!=='number'||Number.isSafeInteger(v));
  const quantity=v=>/^\d+$/.test(clean(v))&&Number.isSafeInteger(Number(v))?Number(v):null;
  const amount=v=>{const n=quantity(v);return n>0&&n<=499999?n:null;};
  const pair=row=>row.shopeeId+'/'+row.modelId;
  function ensure(ok,message){
    if(!ok)throw Error(message||'無法辨識蝦皮價格及庫存原始範本，請重新下載未編輯的 Excel 檔。');
  }
  function count(rows,key){
    const map=new Map();
    for(const row of rows){const k=key(row);map.set(k,(map.get(k)||0)+1);}
    return map;
  }
  function matchRows(source,catalog){
    ensure(Array.isArray(catalog),'缺少可比對的商品資料。');
    const ids=count(source,pair),skus=count(source,r=>r.sku),parents=count(source,r=>r.shopeeId);
    const products=new Map(),duplicates=new Set(),mapping=new Set(),conflicts=new Set();
    for(const item of catalog){
      const sku=clean(item?.sku);
      if(!sku)continue;
      if(products.has(sku))duplicates.add(sku);
      products.set(sku,item);
      if(item.shopeeId&&item.modelId){
        const id=clean(item.shopeeId)+'/'+clean(item.modelId);
        if(mapping.has(id))conflicts.add(id);
        mapping.add(id);
      }
    }
    const rows=[],reasons={};
    const skip=key=>{reasons[key]=(reasons[key]||0)+1;};
    for(const row of source){
      const sku=row.sku,item=products.get(sku);
      if(!sku||!identity(row.shopeeId)||!identity(row.modelId)){skip('invalidId');continue;}
      if(skus.get(sku)!==1||duplicates.has(sku)||ids.get(pair(row))!==1||conflicts.has(pair(row))){skip('duplicate');continue;}
      if(!item){skip('unmatched');continue;}
      if((row.parentOnly&&(parents.get(row.shopeeId)>1||row.option))||item.onlinePack||item.packSize>1||
         /(?:^|[-_])(?:\d+(?:P|PK|PCS|PACK|入|件組)|PACK\d+)$/i.test(sku)){
        skip('ambiguous');continue;
      }
      if(['shopeeId','modelId'].some(k=>clean(item[k])&&(!identity(item[k])||clean(item[k])!==row[k]))){
        skip('idMismatch');continue;
      }
      const price=amount(row.price),stock=quantity(row.stock);
      if(price===null||stock===null){skip('invalidValues');continue;}
      const newPrice=amount(item.price),newStock=quantity(item.stock);
      rows.push({sku,name:clean(item.name)||row.name,shopeeId:row.shopeeId,modelId:row.modelId,
        price,stock,newPrice,newStock,priceChanged:newPrice!==null&&price!==newPrice,stockChanged:newStock!==null&&stock!==newStock});
    }
    return {rows,total:source.length,matched:rows.length,skipped:source.length-rows.length,reasons};
  }
  function checkedSelection(rows,selection){
    ensure(Array.isArray(selection),'請先勾選要匯出的欄位。');
    const index=new Map(rows.map(row=>[row.sku,row])),picked=new Map();
    for(const entry of selection){
      ensure(entry&&[entry.price,entry.stock].every(x=>x===undefined||typeof x==='boolean'),'勾選格式不正確。');
      if(!entry.price&&!entry.stock)continue;
      const row=index.get(entry.sku);
      ensure(row&&!picked.has(entry.sku),'有重複或未核對的商品，請重新選擇。');
      ensure((!entry.price||row.priceChanged)&&(!entry.stock||row.stockChanged),'無法匯出未查驗或沒有差異的欄位。');
      picked.set(row.sku,{G:entry.price?row.newPrice:null,I:entry.stock?row.newStock:null});
    }
    ensure(picked.size,'請先勾選要匯出的欄位。');
    return picked;
  }

  // 只接受單一原始工作表，不保留巨集、圖片、外部連結、額外附件或其他商品的隱藏資料。
  function openArchive(input){
    const CFB=global.XLSX?.CFB;
    ensure(CFB,'尚未載入 Excel 元件，請重新整理頁面。');
    const bytes=new Uint8Array(input);
    ensure(bytes.length>=22&&bytes.length<=16*1024*1024&&bytes[0]===80&&bytes[1]===75);
    const view=new DataView(bytes.buffer),end=bytes.length-22;
    ensure(view.getUint32(end,true)===0x06054b50);
    const entries=view.getUint16(end+10,true);
    ensure(entries>0&&entries<=32);
    let pos=view.getUint32(end+16,true),size=0;
    for(let i=0;i<entries;i++){
      ensure(pos+46<=end&&view.getUint32(pos,true)===0x02014b50);
      size+=view.getUint32(pos+24,true);
      pos+=46+view.getUint16(pos+28,true)+view.getUint16(pos+30,true)+view.getUint16(pos+32,true);
    }
    ensure(size<=64*1024*1024&&pos===end);
    const archive=CFB.read(bytes,{type:'array'}),files=new Map();
    const decoder=new TextDecoder('utf-8',{fatal:true});
    archive.FullPaths.forEach((path,i)=>{
      const key=path.slice(path.indexOf('/')+1);
      if(key.endsWith('/')||!key||key==='\x01Sh33tJ5')return;
      ensure(allowed.has(key)&&!files.has(key));
      const data=archive.FileIndex[i].content;
      const xml=decoder.decode(new Uint8Array(data));
      ensure(!/<!DOCTYPE|<!ENTITY|TargetMode\s*=\s*["']External|<externalReferences\b|<definedNames\b/i.test(xml));
      files.set(key,data);
    });
    ensure(files.has(sheetPath)&&files.has(stringsPath)&&files.has('xl/workbook.xml'));
    return {CFB,files,parse(path){
      const doc=new DOMParser().parseFromString(decoder.decode(new Uint8Array(files.get(path))),'application/xml');
      ensure(!doc.getElementsByTagName('parsererror').length);
      return doc;
    }};
  }
  const children=node=>Array.from(node.childNodes).filter(x=>x.nodeType===1);
  function only(node,tag){
    const list=node.getElementsByTagName(tag);
    ensure(list.length===1);
    return list[0];
  }
  function compare(input,catalog){
    const archive=openArchive(input);
    only(archive.parse('xl/workbook.xml'),'sheet');
    const sheet=archive.parse(sheetPath),strings=archive.parse(stringsPath);
    ensure(sheet.documentElement.nodeName==='worksheet'&&strings.documentElement.nodeName==='sst');
    const data=only(sheet,'sheetData'),nodes=children(data),si=children(strings.documentElement);
    ensure(nodes.length>6&&nodes.length<=50006&&si.every(x=>x.nodeName==='si'));
    ensure(!sheet.getElementsByTagName('f').length&&!sheet.getElementsByTagName('hyperlink').length);
    const values=si.map(x=>Array.from(x.getElementsByTagName('t')).map(t=>t.textContent).join(''));
    const raw=[];
    // 蝦皮原檔 dimension 常只有 A1。直接讀取 sheetData，保留隱藏的第 1–6 列。
    nodes.forEach((node,i)=>{
      ensure(node.nodeName==='row'&&node.getAttribute('r')===String(i+1));
      const record={};
      for(const cell of children(node)){
        const ref=cell.getAttribute('r')||'',column=ref[0],type=cell.getAttribute('t')||'n';
        ensure(cell.nodeName==='c'&&/^[A-K]$/.test(column)&&ref===column+(i+1)&&!(column in record));
        const value=cell.getElementsByTagName('v');
        ensure(value.length<=1&&(type==='s'||type==='n'));
        const text=value.length?value[0].textContent:'';
        if(type==='s'){
          const index=quantity(text);
          ensure(index!==null&&index<values.length);
          record[column]=values[index];
        }else record[column]=text;
      }
      if(i===0)ensure(headers.every((x,j)=>record[String.fromCharCode(65+j)]===x));
      else if(i===1)ensure(record.A==='sales_info'&&record.B&&identity(record.D));
      else if(i===2)ensure(record.A==='商品ID'&&record.G==='價格'&&record.I==='庫存');
      else if(i<6)ensure(!record.A&&!record.C&&!record.E&&!record.F);
      else raw.push({sku:clean(record.F)||clean(record.E),parentOnly:!clean(record.F),option:clean(record.D),
        name:clean(record.B),shopeeId:clean(record.A),modelId:clean(record.C),price:record.G,stock:record.I,node});
    });
    const result=matchRows(raw,catalog);
    const originals=result.rows.map(row=>({...row}));
    const selected=new Set(originals.map(r=>r.sku));
    data.textContent='';
    strings.documentElement.textContent='';
    sourceFiles.set(result,{archive,sheet,strings,si,head:nodes.slice(0,6),rows:originals,raw:raw.filter(r=>selected.has(r.sku))});
    return result;
  }

  function generate(result,selection){
    const src=sourceFiles.get(result);
    ensure(src,'請先匯入原始檔再比對。');
    const picks=checkedSelection(src.rows,selection);
    const {archive}=src,document=src.sheet.cloneNode(true),strings=src.strings.cloneNode(true);
    const data=only(document,'sheetData'),sst=strings.documentElement,indices=new Map();
    let refs=0,number=0;
    function addRow(node,changes){
      const row=document.importNode(node,true);
      number++;
      row.setAttribute('r',String(number));
      for(const cell of children(row)){
        const col=cell.getAttribute('r')[0],value=changes?.[col];
        cell.setAttribute('r',col+number);
        if(value!=null){
          cell.setAttribute('t','n');
          only(cell,'v').textContent=String(value);
        }else if(cell.getAttribute('t')==='s'){
          const ref=only(cell,'v'),old=Number(ref.textContent);
          if(!indices.has(old)){
            indices.set(old,indices.size);
            sst.appendChild(strings.importNode(src.si[old],true));
          }
          ref.textContent=String(indices.get(old));
          refs++;
        }
      }
      data.appendChild(row);
    }
    src.head.forEach(node=>addRow(node));
    for(const r of src.raw)if(picks.has(r.sku))addRow(r.node,picks.get(r.sku));
    ensure(number===6+picks.size);
    only(document,'dimension').setAttribute('ref','A1:K'+number);
    // 原始範本的 bottom_left 不是合法的 OOXML 列舉值，位置保持左下窗格。
    for(const pane of Array.from(document.getElementsByTagName('pane'))){
      if(pane.getAttribute('activePane')==='bottom_left')pane.setAttribute('activePane','bottomLeft');
    }
    sst.setAttribute('count',String(refs));
    sst.setAttribute('uniqueCount',String(indices.size));
    const serialize=doc=>new TextEncoder().encode(new XMLSerializer().serializeToString(doc));
    const zip=archive.CFB.utils.cfb_new();
    for(const [path,original] of archive.files){
      const content=path===sheetPath?serialize(document):path===stringsPath?serialize(strings):original;
      archive.CFB.utils.cfb_add(zip,path,content);
    }
    return new Uint8Array(archive.CFB.write(zip,{fileType:'zip',type:'array',compression:true}));
  }
  global.YouziShopeeCompare=Object.freeze({compare,generate});
})(window);
