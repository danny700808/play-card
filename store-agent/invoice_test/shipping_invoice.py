"""Match confirmed shipment intents and label submissions exactly once. No shipping, payment or stock writes."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
import json
import os
from pathlib import Path
import re
import sqlite3
import time
import unicodedata
from urllib.parse import quote
import uuid

from google.cloud import firestore
import invoice_printer
import manual
from worker import CONSUMER, checked_text

CHANNELS = {"蝦皮", "官網"}
TZ = timezone(timedelta(hours=8))


class Review(ValueError):
    pass


class AwaitShipment(Review):
    """A newly assigned Shopee parcel has only partially synchronized."""


def dollars(v):
    try:
        n = Decimal(str(v))
        if n.is_finite() and 0 <= n <= 999999999 and n == int(n):
            return int(n)
    except InvalidOperation:
        pass
    raise Review("訂單金額不是有效整數新臺幣")


def reconcile(raw, row):
    """Do not use settlement, margins, or COD receivables in place of an invoice basis."""
    if (row["platform"] != "EasyStore" or row["channel"] not in CHANNELS
            or row["key"] != "EasyStore:"+str(raw["id"]) or row["stage"] not in {"pending","shipped"}
            or raw.get("is_deleted") or raw.get("is_cancelled") or raw.get("cancelled_at")
            or raw.get("refunds") or dollars(raw.get("total_refund_amount") or 0)):
        raise Review("訂單來源、取消、退款或分批狀態需核對")
    if (row.get("paidCurrency") != "TWD" or row.get("paidScopeKey") != row["key"]
            or row.get("paidAmountStatus") not in ("confirmed","pending_collection")
            or raw.get("taxes_included") is not True):
        raise Review("尚未核定付款方式或含稅金額")
    ref = unicodedata.normalize("NFKC", row["orderNo"]).strip().upper()
    pattern = r"[0-9A-Z]{14}" if row["channel"] == "蝦皮" else r"#[0-9]{1,30}"
    if not re.fullmatch(pattern, ref):
        raise Review("無法核對原始訂單編號")
    items = []
    def add(name, qty, amount):
        if not qty or not amount or amount % qty:
            raise Review("單價或數量需要核對")
        items.append(dict(lineId=str(len(items)+1), name=checked_text(name,100,"品名"),
                          qty=qty, unitPrice=amount//qty, lineTotal=amount))
    lines = [i for i in raw["line_items"] if not i.get("is_deleted")]
    if not lines or len({i.get("id") for i in lines}) != len(lines):
        raise Review("缺少商品或商品明細重複")
    for item in lines:
        if (not item.get("id") or item.get("returns") or item.get("exchanged_quantity")
                or item.get("returned_quantity") or item.get("deleted_at")):
            raise Review("有退換貨或商品異動紀錄")
        title = item.get("product_name") or item.get("title") or ""
        qty, amount = dollars(item["quantity"]), dollars(item["final_line_price"])
        if dollars(item["price"])*qty != amount:
            raise Review("品項另有折讓，請核對明細")
        add(title, qty, amount)
    freight = dollars(raw["total_shipping_fee"])
    discount = dollars(raw["total_discount"])
    if freight:
        add("運費",1,freight)
    paid = dollars(row["paidAmount"] if row["paidAmountStatus"] == "confirmed" else row["payableAmount"])
    gross = sum(i["lineTotal"] for i in items) - discount
    if (not 0 < gross <= 999999999 or paid != gross or
            any(dollars(raw[k]) != gross for k in ("total_amount","total_amount_include_transaction","total_price"))):
        raise Review("商品、折扣、運費及平台金額不一致")
    return ref, gross, items


def payable_basis(raw, row, amounts):
    # Payment facts must survive label handling and a fresh read before number reservation.
    ref, gross, items = amounts
    return manual.fingerprint([row["key"], row["channel"], ref, gross, items,
        row["paidAmountStatus"], raw.get("cod_type"), dollars(raw["total_discount"]),
        raw.get("discount_codes"), raw.get("discount_applications")])


def net_lines(items, discount, gross):
    """Allocate one verified order discount in whole TWD. Never discount freight twice."""
    result = []
    base = sum(i["lineTotal"] for i in items)
    if not 0 < discount < base or base-discount != gross:
        raise Review("折扣與實付不一致，請核對原單")
    # Largest remainders preserve the exact net amount across lines.
    allocations = [discount * i["lineTotal"] // base for i in items]
    ordered = sorted(range(len(items)),key=lambda n: -(discount*items[n]["lineTotal"] % base))
    for n in ordered[:discount-sum(allocations)]:
        allocations[n] += 1
    for item,off in zip(items, allocations):
        price, extra = divmod(item["lineTotal"]-off, item["qty"])
        if price < 1:
            raise Review("折後有零元商品，請人工核對")
        for qty, unit in ((item["qty"]-extra,price),(extra,price+1)):
            if qty:
                result.append(dict(item,lineId=str(len(result)+1),qty=qty,unitPrice=unit,lineTotal=qty*unit))
    if len(result)>999 or sum(i["lineTotal"] for i in result)!=gross:
        raise Review("折後發票明細需人工核對")
    return result


def invoice_quote(raw, row, amounts, actor):
    """A read-only view of order prices, before the order-wide voucher."""
    if row["channel"] != "蝦皮" or not actor:
        raise Review("請重新核對蝦皮訂單及操作身分")
    lines = [i for i in raw["line_items"] if not i.get("is_deleted")]
    freight = dollars(raw["total_shipping_fee"])
    items = [dict(id=str(i["id"]), sku=str(i.get("sku") or ""), name=src["name"],
                  qty=src["qty"], unitPrice=src["unitPrice"])
             for i,src in zip(lines,amounts[2])]
    if (not 0 < len(items) <= 999 or len(items)!=len(lines)
            or len({i["id"] for i in items})!=len(items)
            or any(not re.fullmatch(r"[0-9]{1,30}",i["id"]) for i in items)):
        raise Review("蝦皮品項編號或明細需核對")
    basis = manual.fingerprint([actor, payable_basis(raw,row,amounts), items, freight])
    return dict(basis=basis,amount=amounts[1],discount=dollars(raw["total_discount"]),freight=freight,items=items)


def adjusted_items(raw, row, amounts, choice):
    """Reconstruct from fresh source rows at selection, reservation and printing."""
    actor = choice.get("adjustedBy")
    source = invoice_quote(raw,row,amounts,actor)
    edit = choice["adjustment"]
    if (not isinstance(edit,dict) or set(edit)!={"basis","items","total","reason","confirmed"}
            or edit["confirmed"] is not True or edit["basis"]!=source["basis"]
            or not isinstance(edit["items"],list) or len(edit["items"])!=len(source["items"])):
        raise Review("原訂單或協議內容已變動，請重新載入明細並核對成交金額")
    def label(value,limit):
        if (not isinstance(value,str) or value!=value.strip() or not 0<len(value)<=limit
                or re.search(r"[\x00-\x1f\x7f\ufffe\uffff\ud800-\udfff]",value)):
            raise Review("請確認發票品名與調整原因")
        return value
    label(edit["reason"],80)
    changed = False
    lines = []
    for src,data in zip(source["items"],edit["items"]):
        if (not isinstance(data,dict) or set(data)!={"id","name","qty","unitPrice"} or data["id"]!=src["id"]
                or type(data["qty"]) is not int or not 0<=data["qty"]<=src["qty"]
                or type(data["unitPrice"]) is not int or not 1<=data["unitPrice"]<=999999999):
            raise Review("調整的品項、數量或單價不符原單")
        name,qty,price = label(data["name"],100), data["qty"], data["unitPrice"]
        changed |= (name,qty,price)!=(src["name"],src["qty"],src["unitPrice"])
        if qty:
            lines.append(dict(lineId=str(len(lines)+1),name=name,qty=qty,unitPrice=price,lineTotal=qty*price))
        elif (name,price)!=(src["name"],src["unitPrice"]):
            raise Review("不出貨品項請保留原品名與單價")
    subtotal = sum(i["lineTotal"] for i in lines)
    gross = subtotal + source["freight"] - source["discount"]
    if (not changed or subtotal<=source["discount"] or type(edit["total"]) is not int
            or gross!=edit["total"] or not 0<gross<=999999999):
        raise Review("請核對實際成交金額，原折扣只扣一次，運費沿用原單")
    if source["freight"]:
        lines.append(dict(amounts[2][-1],lineId=str(len(lines)+1)))
    audit = dict(original=source,agreed=edit,actor=actor,difference=gross-source["amount"])
    return lines,gross,audit


def new_request(raw, row, amounts, cod_channels, choice=None):
    """Bind prepaid and discounted orders to the exact payment facts checked at selection."""
    if (not isinstance(choice,dict) or choice.get("kind") not in ("personal","company")
            or (choice["kind"] == "personal" and (choice.get("buyer") or choice.get("title")))):
        raise Review("請先在出貨工作台確認二聯或三聯，未自動開票")
    ref, gross, items = amounts
    if row["channel"] not in cod_channels:
        raise Review("尚未確認該通路的開票方式")
    paid = row["paidAmountStatus"] == "confirmed"
    discount = dollars(raw["total_discount"])
    if not paid and (row["paidAmountStatus"]!="pending_collection" or raw.get("cod_type")!=1):
        raise Review("請先核對原單付款狀態")
    if ((paid or discount) and choice.get("approvedBasis") != payable_basis(raw,row,amounts)):
        raise Review("已收款或折扣訂單需先確認未開票與實付金額")
    if (any(dollars(raw.get(k) or 0) for k in ("shipping_discount","total_credit_used",
            "total_transaction_fee","total_rounding","point_redemption","total_tax",
            "platform_subsidy","platform_discount","platform_voucher","subsidy_amount"))
            or (not discount and (raw.get("discount_codes") or raw.get("discount_applications")))
            or sum(i["lineTotal"] for i in items) - discount != gross):
        raise Review("平台補貼或其他調整需核對開票金額")
    audit = None
    if "adjustment" in choice:
        items,gross,audit = adjusted_items(raw,row,amounts,choice)
    if discount:
        if any(d.get("target_type") not in (None,"order") for d in raw.get("discount_applications") or []):
            raise Review("折扣適用範圍需核對")
        if raw.get("discount_codes") and sum(dollars(d["amount"]) for d in raw["discount_codes"]) != discount:
            raise Review("折扣代碼金額與實際折扣不符")
        if row["channel"]=="蝦皮" and not paid:
            # The imported fixed order voucher must agree with the COD discount.
            apps = raw.get("discount_applications") or []
            if (not apps or any(d.get("target_type")!="order" or d.get("value_type","amount")!="amount"
                               for d in apps) or sum(dollars(d.get("value")) for d in apps)!=discount):
                raise Review("蝦皮整單折扣明細與應收金額需核對")
        # Keep separately stated shipping unchanged.
        freight = dollars(raw["total_shipping_fee"])
        merchandise = items[:-1] if freight else items
        items = net_lines(merchandise,discount,gross-freight)
        if freight:
            items.append(dict(amounts[2][-1],lineId=str(len(items)+1)))
    company = choice["kind"] == "company"
    notes = str(raw.get("note") or "")+" "+str(raw.get("remark") or "")
    if (any(raw.get(k) for k in ("invoice","invoices","tax_filing","invoice_number","note_attributes",
                                  "carrier_id","donation_code","tax_id","buyer_id","invoice_info"))
            or (raw.get("billing_address") or {}).get("company")
            or re.search(r"載具|捐贈|愛心碼|代開|已開|/[A-Z0-9.+-]{7}",notes,re.I)
            or (not company and (raw.get("remark") or re.search(r"發票|統編|抬頭|統一編號|公司|三聯|[0-9]{8}|invoice|VAT",notes,re.I)))):
        raise Review("請核對代開紀錄、統編、載具、捐贈或備註")
    if row["channel"] == "官網" and raw.get("note") and not company:
        raise Review("官網留言需確認發票需求")
    job = dict(buyer=CONSUMER,buyerName="消費者",carrier="",donation="",environment="production",
               action="issue",state="pending",revision=1,history=[])
    if company:
        from worker import business_name, buyer_id
        buyer = buyer_id(choice["buyer"])
        if (buyer == CONSUMER or any(ban != buyer for ban in re.findall(r"(?<![0-9])[0-9]{8}(?![0-9])",notes))):
            raise Review("買方備註與所選統編不符")
        job.update(buyer=buyer,buyerName=business_name(buyer,choice["title"],""))
    doc = dict(source="manual",sourceRef=ref,requestId=str(uuid.uuid4()),orderKey=doc_id(ref),
               shippingOrigin=row["key"],
               operator="出貨工作台／"+row["channel"],items=items,total=gross,method=0,
               invoicePending=True,posInvoice=job,createdAt=firestore.SERVER_TIMESTAMP)
    if audit:
        doc["shippingAdjustment"] = audit
    manual.validate(doc["orderKey"],doc,None)
    return doc


def doc_id(ref):
    return "manual-ref-"+quote(ref, safe="~()*!.'-")


class Events:
    """Read committed label acknowledgements and parcel-bound dispatch requests."""
    def __init__(self, path):
        self.path = Path(path).resolve()
        self.uri = Path(path).resolve().as_uri()+"?mode=ro"
        # Do not replay a label printed while the worker/desk was disabled, even if the
        # previous cursor and a still-valid short-lived selection survived a restart.
        with closing(sqlite3.connect(self.uri,uri=True,timeout=1)) as db:
            self.start_id = db.execute("SELECT COALESCE(MAX(id),0) FROM events").fetchone()[0]

    def before_selection(self, key):
        with closing(sqlite3.connect(self.uri,uri=True,timeout=2)) as db:
            if db.execute("""SELECT 1 FROM events WHERE order_key=? AND action IN
                ('invoice-dispatch','handling-print_requested','handling-printed','handling-processed',
                 'handling-shipped','handling-reopen') LIMIT 1""",(key,)).fetchone():
                raise Review("這筆訂單已有處理紀錄，請查原發票，勿再次開立")
            return db.execute("SELECT COALESCE(MAX(id),0) FROM events").fetchone()[0]

    def next(self, sql):
        with closing(sqlite3.connect(self.uri,uri=True,timeout=1)) as db, sql:
            sql.execute("CREATE TABLE IF NOT EXISTS shipping_cursor(id INTEGER PRIMARY KEY, last_id INTEGER)")
            sql.execute("CREATE TABLE IF NOT EXISTS shipping_tracking_lock(order_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL)")
            sql.execute("""CREATE TABLE IF NOT EXISTS shipping_invoice(
                order_key TEXT PRIMARY KEY, event_id INTEGER UNIQUE, created TEXT, binding TEXT,
                state TEXT, detail TEXT, ref TEXT, attempts INTEGER DEFAULT 0, due REAL DEFAULT 0)""")
            sql.execute("""CREATE TABLE IF NOT EXISTS shipping_parallel(
                event_id INTEGER PRIMARY KEY, tracking TEXT NOT NULL, version TEXT NOT NULL)""")
            latest = db.execute("SELECT COALESCE(MAX(id),0) FROM events").fetchone()[0]
            sql.execute("INSERT OR IGNORE INTO shipping_cursor VALUES (1,?)",(latest,))
            pos = sql.execute("SELECT last_id FROM shipping_cursor WHERE id=1").fetchone()[0]
            pos = max(pos,self.start_id)
            if latest < pos:
                raise Review("工作台紀錄已還原，請核對同步起點")
            sql.execute("""UPDATE shipping_invoice SET state='review',detail='主機重啟前的送印紀錄，請查原發票'
                           WHERE event_id<=? AND state IN ('new','waiting')""",(self.start_id,))
            for ident,key,created,action in db.execute("""SELECT id,order_key,created,action FROM events
                    WHERE id>? AND id<=? AND action IN ('invoice-dispatch','handling-print_requested')
                    AND order_key LIKE 'EasyStore:%' ORDER BY id""",(pos,latest)):
                if not re.fullmatch(r"EasyStore:[0-9]{1,30}",key):
                    continue
                prior = db.execute("""SELECT 1 FROM events WHERE order_key=? AND id<? AND
                     action IN ('handling-print_requested','handling-printed','handling-processed',
                                'handling-shipped','handling-reopen') LIMIT 1""",(key,ident)).fetchone()
                if action=="invoice-dispatch":
                    intent = db.execute("""SELECT order_no,tracking,selection,binding FROM invoice_dispatch
                        WHERE event_id=? AND order_key=?""",(ident,key)).fetchone()
                    if prior or not intent or not sql.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shipping_choice'").fetchone():
                        continue
                    chosen = sql.execute("""SELECT selection FROM shipping_choice WHERE id=? AND ref=?
                        AND channel='蝦皮' AND version=? AND expires>=?""",(key,intent[0],intent[2],time.time())).fetchone()
                    if not chosen:
                        continue
                    choice = json.loads(chosen[0])
                    if (choice.get("labelBinding")!=intent[3] or choice.get("awaitingTracking") is not True
                            or choice.get("existing") or not re.fullmatch(r"[A-Za-z0-9-]{4,64}",intent[1])):
                        continue
                    added = sql.execute("INSERT OR IGNORE INTO shipping_invoice VALUES (?,?,?,?,'new','',NULL,0,0)",
                                        (key,ident,created,intent[3]))
                    if added.rowcount:
                        sql.execute("INSERT INTO shipping_parallel VALUES(?,?,?)",(ident,intent[1],intent[2]))
                    continue
                current = db.execute("SELECT binding,print_count,action FROM handling WHERE order_key=?",(key,)).fetchone()
                if prior or not current or current[1:] != (1,"print_requested"):
                    continue
                sql.execute("INSERT OR IGNORE INTO shipping_invoice VALUES (?,?,?,?,'new','',NULL,0,0)",
                            (key,ident,created,current[0]))
            sql.execute("UPDATE shipping_cursor SET last_id=? WHERE id=1",(latest,))
            return sql.execute("""SELECT order_key,created,binding,ref,attempts FROM shipping_invoice
                WHERE state IN ('new','waiting') AND due<=? ORDER BY due,event_id LIMIT 1""",(time.time(),)).fetchone()


def check_binding(core, row, binding):
    if core.Workbench.handling_binding(row) == binding:
        return
    # Fulfillment can populate tracking after sending a label. Do not ignore other changes.
    if (row["channel"] == "官網" and row["stage"] == "shipped" and row.get("tracking")
            and core.Workbench.handling_binding(dict(row,tracking="")) == binding):
        return
    raise Review("物流、地址或明細與送印時不一致")


def open_source(settings):
    import sys
    from importlib import import_module
    folder = Path(settings["shippingDirectory"]).resolve(strict=True)
    if str(folder) not in sys.path:
        sys.path.append(str(folder))
    core = import_module("shipping_core")
    if Path(core.__file__).resolve() != folder / "shipping_core.py":
        raise Review("出貨工作台來源不符")
    def read(key):
        cfg = json.loads((folder.parent/"config.json").read_text(encoding="utf-8-sig"))["easystore"]
        url = cfg["store_url"].rstrip("/")
        if url != "https://www.mingtinghuang.com":
            raise Review("官網商店來源不符")
        raw = core.order_read(core.source,"GET",url+"/api/3.0/orders/"+key.split(":")[1]+".json",
                              cfg["access_token"],timeout=5)["order"]
        if "EasyStore:"+str(raw["id"]) != key:
            raise Review("平台回傳訂單編號不符")
        return raw
    return core, read


def accepted_job(worker, snap, gross, ref):
    sale = snap.to_dict()
    job = sale["posInvoice"]
    if (sale["sourceRef"] != ref or sale["orderKey"] != doc_id(ref) or sale["total"] != gross
            or job["environment"] != "production" or job["action"] != "issue"):
        raise Review("原發票來源、狀態或總額不同，請人工核對")
    if job["state"] == "pending" and sale.get("invoicePending"):
        return None
    history = job["history"]
    if (job["state"] != "accepted" or sale.get("invoicePending") or job["revision"] != 1
            or len(history) != 1 or history[0].get("action") != "issue" or history[0].get("code") != "00000"
            or not history[0].get("receipt") or history[0]["number"] != job["number"]
            or history[0]["date"] != job["date"]
            or (worker.anchor(snap).get().to_dict() or {}).get("accepted") != manual.seal(sale,job)):
        raise Review("尚無相符的成功回執，或已有退貨異動")
    return job


def dispatched_original(worker, snap, expected):
    """Paper can precede a receipt only for the same newly issued, durably queued F0401."""
    import hashlib
    from track_guard import check_issue
    sale = snap.to_dict()
    key = snap.id+"-1-issue"
    record = worker.sql.execute("SELECT number,date,payload FROM outbox WHERE id=? AND kind='F0401' AND dispatched=1",
                                (key,)).fetchone()
    if not record:
        return None
    number,date,payload = record
    expected["requestId"] = sale["requestId"]
    ident = hashlib.sha256(key.encode()).hexdigest()[:24]
    index = worker.seller["Identifier"]+worker.period+number
    # One batch read instead of three round trips. Replies may be unordered.
    anchor = worker.anchor(snap)
    reservation = worker.db.collection("posInvoiceReservations").document(ident)
    allocation = worker.db.collection("posInvoiceNumbers").document(index)
    refs = [anchor,reservation,allocation]
    records = {d.reference.path:d.to_dict() for d in worker.db.get_all(refs)}
    if set(records)!={ref.path for ref in refs}:
        raise Review("開票核對資料不完整，請查原票，勿重開")
    manual.validate(snap.id,sale,records[anchor.path])
    reserved,used = records[reservation.path] or {},records[allocation.path] or {}
    if (sale.get("shippingOrigin")!=expected["shippingOrigin"] or reserved.get("shippingOrigin")!=sale["shippingOrigin"]
            or manual.command(sale)!=manual.command(expected) or reserved.get("command")!=manual.command(sale)
            or reserved.get("station")!=worker.station or used.get("saleId")!=snap.id or used.get("reservation")!=ident
            or tuple(record)!=(reserved.get("number"),reserved.get("date"),reserved.get("payload"))):
        raise Review("配號、訂單或原始開票檔不一致，請核對後再列印")
    check_issue(worker,key,number,date,payload,datetime.now(TZ))
    name = "POS_"+ident+".xml"
    work = worker.root/"UpCast/B2SSTORAGE/F0401"
    if any((work/"ERR").rglob(name)):
        raise Review("開票檔檢核失敗，請核對原單，勿重開")
    src = work/"SRC"/name
    if src.exists():
        if src.read_bytes()!=payload:
            raise Review("傳輸中的開票檔與配號不符")
    elif (not any(p.read_bytes()==payload for p in (work/"BAK").rglob(name))
          and not worker.sent_batch(name,"F0401",payload)):
        raise Review("找不到已保存的傳輸檔，請核對原單")
    # Do not write an accepted state, invent a receipt or grant reprint permission.
    return dict(sale["posInvoice"],number=number,date=date),payload


def original_bytes(worker, snap, job, gross, *, copy=False, channel=None):
    issuance = next((f"{index}-{entry['action']}" for index,entry in enumerate(job["history"],1)
                    if entry["action"] in ("issue","reissue") and entry["number"]==job["number"]
                    and entry["date"]==job["date"] and entry["code"]=="00000" and entry.get("receipt")),None)
    if not issuance:
        raise Review("缺少當前發票的開立回執")
    record = worker.sql.execute("SELECT number,date,payload FROM outbox WHERE id=? AND kind='F0401' AND dispatched=1",
                                (snap.id+"-"+issuance,)).fetchone()
    # A missing proof export after issue must not prevent regeneration from
    # the authenticated, accepted F0401. Never substitute a different layout.
    if not record or tuple(record[:2]) != (job["number"],job["date"]):
        raise Review("主機沒有相符原始開票檔")
    return render_original(worker,job,gross,record[2],copy=copy,channel=channel)


def render_original(worker,job,gross,payload,*,copy=False,channel=None):
    from xml.etree import ElementTree as ET
    from proof import render
    from worker import original_buyer
    if worker.proof_config.get("thermalProfile") != "Q90EC" or job.get("carrier") or job.get("donation"):
        raise Review("此發票不可使用目前的紙本列印設定")
    buyer = original_buyer(payload, job, worker.seller["Identifier"])
    root = ET.fromstring(payload)
    if (root.findtext("./{*}Main/{*}PrintMark")!="Y"
            or (job["buyer"]!=CONSUMER and buyer!=job["buyerName"])):
        raise Review("原始開票檔的紙本設定或抬頭不符")
    if root.findtext("./{*}Amount/{*}TotalAmount") != str(gross):
        raise Review("原始開票檔總金額不符")
    pdf = render(payload,"thermal",worker.proof_config,copy=copy)
    pages = invoice_printer.raster_pages(pdf,job["number"],gross,job["buyer"])
    # The shop confirmed the consumer detail waiver for these two channels.
    # Verify the complete original first. Only the optional second slip is
    # omitted from the physical job. POS and manual sales pass no channel.
    if channel in ("官網","蝦皮") and job["buyer"] == CONSUMER:
        pages = pages[:1]
    return invoice_printer.native_job(pages)


def claim(worker,snap,job):
    """Use the same original/copy ledger as the manual invoice window."""
    ledger = snap.reference.collection("invoiceProofs").document(job["number"]+"-opened")

    @firestore.transactional
    def reserve(tx):
        current = snap.reference.get(transaction=tx)
        if current.update_time != snap.update_time:
            raise Review("開票資料已變更")
        if ledger.get(transaction=tx).exists:
            return False
        tx.create(ledger,dict(count=1,format="thermal",openedAt=firestore.SERVER_TIMESTAMP,
                              openedBy="出貨工作台",delivery="reserved",reservedAt=time.time()))
        return True
    return ledger if reserve(worker.db.transaction()) else None


class ShippingSync:
    def __init__(self,worker,events,core,reader,cod_channels=(),printer=invoice_printer.printer):
        self.worker,self.events,self.core,self.read = worker,events,core,reader
        self.cod_channels = set(cod_channels)
        self.printer = printer
        if (self.cod_channels - CHANNELS or not worker.manual_enabled or
                worker.proof_config.get("thermalProfile") != "Q90EC"):
            raise Review("請核對其他發票、通路及副機 Q90EC 設定")

    def choice(self, row):
        desk = getattr(self.worker,"invoice_desk",None)
        if not desk:
            raise Review("出貨發票選擇尚未啟用，未自動開票")
        return desk.choice(row)

    def selected(self, raw, row, amounts):
        selection = self.choice(row)
        if getattr(self.worker,"shipping_strict",False):
            event = self.worker.sql.execute("SELECT event_id FROM shipping_invoice WHERE order_key=?",
                                            (row["key"],)).fetchone()
            if (not event or type(selection.get("afterEvent")) is not int
                    or selection["afterEvent"] >= event[0]
                    or selection.get("basis") != payable_basis(raw,row,amounts)):
                raise Review("發票選擇、金額或送印順序已變更，未自動開票")
        return selection

    def check_shipment(self, raw, row, binding, selection, created):
        """Match the fresh order at intake, immediately before issue, and before paper."""
        if row["channel"] != "蝦皮" or not getattr(self.worker,"shipping_strict",False):
            check_binding(self.core,row,binding)
            if row["channel"] == "蝦皮" and row["stage"] != "pending":
                raise Review("蝦皮已出貨，請先核對原發票")
            return
        # Only a selection made while the order was pending can authorize this event.
        sql = self.worker.sql
        key = row["key"]
        fp = self.core.Workbench.handling_binding
        current = fp(row)
        original = selection.get("labelBinding")
        if not original:
            raise Review("找不到出貨前的訂單資料，請核對原發票。")
        lock = sql.execute("SELECT fingerprint FROM shipping_tracking_lock WHERE order_key=?", (key,)).fetchone()
        new_tracking = selection.get("awaitingTracking") is True
        tracking = row.get("tracking")
        shipments = raw.get("fulfillments") or []
        dispatch = sql.execute("""SELECT p.tracking,p.version,c.version FROM shipping_invoice i
                JOIN shipping_parallel p ON i.event_id=p.event_id
                LEFT JOIN shipping_choice c ON c.id=i.order_key WHERE i.order_key=?""",(key,)).fetchone()
        if dispatch and (not new_tracking or dispatch[1]!=dispatch[2] or (tracking and dispatch[0]!=tracking)):
            raise Review("蝦皮託運單號或發票選擇有變動，請核對原單。")
        # The independent route has no label acknowledgement to rely on. Never
        # allocate against it until the exact new tracking and shipment are live.
        if not dispatch and row["stage"] == "pending" and current == original and not (new_tracking and shipments):
            if lock:
                raise Review("蝦皮出貨狀態已變更，請核對原貨運單與發票。")
            if current != binding:
                raise Review("蝦皮待出貨資料已改變，請核對原貨運單與訂單。")
            return
        if (row["stage"],raw.get("fulfillment_status")) not in {("shipped","fulfilled"),("pending","unfulfilled")}:
            raise Review("蝦皮訂單不是整筆出貨，請核對訂單。")
        # Only the first, newly created tracking number may fill an empty slot.
        if not new_tracking or len(shipments) > 1:
            raise Review("蝦皮物流單號或出貨筆數需核對，請查看原貨運單。")
        if original != fp(dict(row,tracking="")) or binding not in (original,current):
            raise Review("出貨資料與原訂單不同，請核對收件地址、配送方式及商品明細。")
        def settling():
            age = (datetime.now(TZ)-datetime.fromisoformat(created)).total_seconds()
            if -5 <= age <= 45:
                raise AwaitShipment("正在等蝦皮更新物流單號與出貨狀態。")
            raise Review("蝦皮物流單號與出貨狀態未同步，請核對原貨運單。")
        if not tracking and not lock:
            settling()
        if not tracking or len(shipments) != 1:
            raise Review("蝦皮物流單號或出貨筆數需核對，請查看原貨運單。")
        f = shipments[0]
        if (not f.get("id") or f.get("cancelled_at") or f.get("status") not in {"pending","success","fulfilled","shipped"}
                or str(f.get("order_id")) != str(raw["id"]) or f.get("tracking_number") != tracking
                or not tracking.strip()):
            raise Review("蝦皮物流單號與出貨紀錄無法核對，請查看原貨運單。")
        pick = sql.execute("SELECT expires FROM shipping_choice WHERE id=?", (key,)).fetchone()
        try:
            event_at = datetime.fromisoformat(created)
            issued_at = datetime.fromisoformat(f["created_at"].replace("Z","+00:00"))
            if not pick or not event_at.tzinfo or not issued_at.tzinfo:
                raise ValueError()
            event_s, issued_s = event_at.timestamp(), issued_at.timestamp()
            if not (pick[0]-900 <= event_s <= pick[0] and
                    pick[0]-900-5 <= issued_s <= event_s+30):
                raise ValueError()
        except (KeyError,TypeError,AttributeError,ValueError,OverflowError):
            raise Review("蝦皮出貨時間與本次送印不符，請先核對原發票。")
        fingerprint = manual.fingerprint([original,current,str(f["id"]),f["created_at"],f.get("tracking_company")])
        if not lock:
            with sql:
                sql.execute("INSERT OR IGNORE INTO shipping_tracking_lock VALUES (?,?)",(key,fingerprint))
            lock = sql.execute("SELECT fingerprint FROM shipping_tracking_lock WHERE order_key=?", (key,)).fetchone()
        if not lock or lock[0] != fingerprint:
            raise Review("蝦皮物流單號或出貨紀錄再次變更，請核對原貨運單。")
        if row["stage"] != "shipped":
            settling()

    def before_issue(self, sale):
        # A posted request can wait during a restart. Check it again before allocating a number.
        key = sale["shippingOrigin"]
        if not isinstance(key,str) or not re.fullmatch(r"EasyStore:[0-9]{1,30}",key):
            raise Review("來源單號無效")
        stored = self.worker.sql.execute(
            "SELECT created,binding,ref FROM shipping_invoice WHERE order_key=? AND state='waiting' AND event_id>?",
            (key,self.events.start_id)).fetchone()
        if not stored or sale["sourceRef"] != stored[2] or not -5 <= (
                datetime.now(TZ)-datetime.fromisoformat(stored[0])).total_seconds() <= 300:
            raise Review("沒有近期符合的出貨送印紀錄，請核對後再開立")
        try:
            raw = self.read(key)
            row = self.core.normalize_es(raw)
            if row.get("key") != key or (row["channel"] == "官網" and row["stage"] != "shipped"):
                raise Review("出貨狀態已改變")
            amounts = reconcile(raw,row)
            selection = self.selected(raw,row,amounts)
            self.check_shipment(raw,row,stored[1],selection,stored[0])
            expected = new_request(raw,row,amounts,self.cod_channels,selection)
            expected["requestId"] = sale["requestId"]
            if manual.command(sale) != manual.command(expected):
                raise Review("出貨金額、商品或發票需求已變更")
        except Review:
            raise
        except Exception as exc:
            raise Review("配號前無法重新核對原單，未開票") from exc

    def tick(self):
        w = self.worker
        event = self.events.next(w.sql)
        if not event:
            return
        key,created,binding,ref,attempts = event
        def finish(state,detail="",delay=5):
            with w.sql:
                w.sql.execute("""UPDATE shipping_invoice SET state=?,detail=?,ref=?,attempts=attempts+1,due=?
                         WHERE order_key=?""",(state,detail,ref,time.time()+delay,key))
            if state == "review":
                print("出貨發票待確認",key,detail,flush=True)
            return state
        try:
            age = (datetime.now(TZ)-datetime.fromisoformat(created)).total_seconds()
            if not -5 <= age <= 1800:
                raise Review("送印時間超過半小時，請核對原單")
            raw = self.read(key)
            row = self.core.normalize_es(raw)
            if row["key"] != key:
                raise Review("即時訂單編號不符")
            if row["channel"] not in CHANNELS:
                return finish("excluded")
            amounts = reconcile(raw,row)
            if ref and ref != amounts[0]:
                raise Review("來源單號已變更")
            ref,gross,_ = amounts
            doc = w.status.collection("manualInvoices").document(doc_id(ref))
            snap = doc.get()
            selection = None
            if getattr(w,"shipping_strict",False):
                selection = self.selected(raw,row,amounts)
            self.check_shipment(raw,row,binding,selection,created)
            if not snap.exists:
                if selection and selection.get("existing"):
                    raise Review("原發票已變動，請重新核對")
                if w.anchor(snap).get().exists:
                    raise Review("已有開立回執，請查原單")
                if ref.startswith("#") and doc.parent.document(doc_id(ref[1:])).get().exists:
                    raise Review("另有同號官網發票，請人工核對")
                if row["channel"] == "官網" and row["stage"] != "shipped":
                    return finish("waiting","等待官網確認整筆出貨")
                if age > 300:
                    raise Review("貨運單送印已超過五分鐘，請先核對原發票")
                # Atomic create only. A request that raced another desk is read back, never overwritten.
                request = new_request(raw,row,amounts,self.cod_channels,selection or self.choice(row))
                doc.create(request)
                if not (selection and getattr(w,"shipping_immediate",False)):
                    return finish("waiting","等待原始回執")
                # Persist the label link first so the normal before_issue guard can re-read it.
                finish("waiting","正在核對配號與開票檔，請勿重送。")
                snap = doc.get()
                if (snap.to_dict().get("requestId")!=request["requestId"] or not snap.to_dict().get("invoicePending")
                        or manual.command(snap.to_dict())!=manual.command(request)
                        or snap.to_dict().get("shippingOrigin")!=key):
                    raise Review("開票申請已變動，請核對原單")
                w.process_one(snap)
                snap = doc.get()
            if snap.to_dict().get("shippingOrigin",key) != key:
                raise Review("同一來源單號已有其他訂單使用")
            saved = snap.to_dict()
            if selection and "adjustment" in selection:
                expected = new_request(raw,row,amounts,self.cod_channels,selection)
                if (saved.get("shippingAdjustment")!=expected["shippingAdjustment"]
                        or saved["items"]!=expected["items"] or saved.get("shippingOrigin")!=key):
                    raise Review("發票與本次協議明細不符，請查原單")
                gross = expected["total"]
            elif "shippingAdjustment" in saved:
                raise Review("原單已有協議版發票，請核對原票")
            job = accepted_job(w,snap,gross,ref)
            dispatched = None
            if (not job and selection and not selection.get("existing") and getattr(w,"shipping_immediate",False)):
                expected = new_request(raw,row,amounts,self.cod_channels,selection)
                dispatched = dispatched_original(w,snap,expected)
                if not dispatched:
                    return finish("waiting","正在核對配號與開票檔，請勿重送。")
                job,payload = dispatched
            if not job:
                return finish("waiting","等待原始回執")
            if selection:
                original = selection.get("existing")
                if ((original and job["number"]!=original)
                        or (not original and snap.to_dict().get("shippingOrigin")!=key)
                        or job["buyer"]!=(selection.get("buyer") or CONSUMER)
                        or (selection.get("buyer") and job["buyerName"]!=selection.get("title"))):
                    raise Review("原票資料或買方有異動，未自動送印")
            if job.get("carrier") or job.get("donation"):
                return finish("digital")
            if row["channel"] == "官網" and row["stage"] != "shipped":
                return finish("waiting","等待官網確認整筆出貨")
            data = (render_original(w,job,gross,payload,channel=row["channel"]) if dispatched
                    else original_bytes(w,snap,job,gross,channel=row["channel"]))
            with self.printer() as submit:
                ledger = claim(w,snap,job)
                if not ledger:
                    return finish("already_opened","原發票已開啟或送印，未重印")
                try:
                    result = submit(data)
                    ledger.update({"delivery":"submitted","spoolId":result})
                except Exception:
                    # No automated retry once the driver may have accepted bytes.
                    # Keep the ledger even if updating it fails during a network outage.
                    try:
                        ledger.update({"delivery":"uncertain","requestedAt":time.time()})
                    except Exception:
                        pass
                    return finish("review","送印結果不確定，請核對副機，不自動重印")
            return finish("submitted")
        except AwaitShipment as e:
            return finish("waiting",str(e),delay=(0.5,1,2)[min(attempts,2)])
        except Review as e:
            return finish("review",str(e))
        except (KeyError,IndexError,TypeError,ValueError):
            return finish("review","訂單、回執或感熱列印內容需核對")
        except Exception:
            if attempts < 3:
                return finish("waiting","主機暫時無法核對，稍後重試")
            return finish("review","請核對平台、回執及副機連線，未重送原單")


def configured(worker,config):
    cfg = config.get("shippingInvoiceSync",{})
    if cfg.get("enabled") is not True or cfg.get("deskEnabled") is not True:
        return None
    core,read = open_source(cfg)
    events = Events(Path(os.environ["LOCALAPPDATA"])/"YouziShipping"/"shipping.sqlite3")
    return ShippingSync(worker,events,core,read,cfg.get("verifiedCodPaperChannels",[]))
