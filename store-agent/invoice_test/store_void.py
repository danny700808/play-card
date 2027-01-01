"""Storefront-only void queue. No invoice allocation, refunds, stock changes or reissue."""
import hashlib
import json
import logging
import re
import sqlite3
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.etree import ElementTree as ET

from google.cloud import firestore
from google.cloud.firestore_v1.base_query import FieldFilter
if __name__=="__main__":
    sys.path.insert(0,str(Path(sys.prefix).resolve().parent/"app"))
from worker import Worker, TYPES, original_buyer, seller_profile, xml_for

TZ = timezone(timedelta(hours=8))
ACTION = "voidOnly"
REASONS = {"誤開發票", "統編或抬頭錯誤", "品項或金額錯誤", "重複開立", "未成交誤開"}


def require(value, message):
    if not value:
        raise ValueError(message)


def validate(sale):
    job = sale.get("posInvoice") or {}
    require(sale.get("posVoidPending") is True and sale.get("invoicePending") is False
            and "shippingOrigin" not in sale and sale.get("status") != "voided"
            and not sale.get("returnedAmount") and not sale.get("returnRevision")
            and not sale.get("testInvoice"), "原銷售單已有異動，請核對。")
    require(job.get("environment") == "production" and job.get("action") == ACTION
            and job.get("state") == "pending" and job.get("reason") in REASONS
            and job.get("voidProtocol") == 1 and job.get("voidConfirmed") is True
            and type(job.get("cancelSale")) is bool and job.get("voidBy") and "newBuyer" not in job and "newBuyerName" not in job
            and not job.get("allowanceNumber") and not job.get("donation")
            and (job.get("carrier") or job.get("paperCollected") is True)
            and re.fullmatch("[A-Z]{2}[0-9]{8}", job.get("number",""))
            and re.fullmatch("[0-9]{8}",job.get("date","")), "作廢確認資料不足。")
    history = job.get("history") or []
    require(history and history[-1].get("action") in ("issue","reissue")
            and history[-1].get("code") == "00000" and history[-1].get("receipt")
            and history[-1].get("number") == job["number"] and history[-1].get("date") == job["date"]
            and type(job.get("revision")) is int and job["revision"] >= 2
            and not any(h.get("action") in ("allowance",ACTION) for h in history), "請核對原發票狀態。")
    sale_selection(sale,job)
    return job


def check_period(day):
    original = datetime.strptime(day,"%Y%m%d").date()
    today = datetime.now(TZ).date()
    require(original <= today and (original.year,(original.month-1)//2)==(today.year,(today.month-1)//2),
            "原發票跨期或日期異常，請交由會計核對。")


def sale_selection(sale,job):
    choices=job.get("stockChoices")
    items=sale.get("items")
    require(items and isinstance(choices,list) and len(choices)==len(items),"請核對商品清單。")
    for item,line in zip(items,choices):
        n=line.get("restock")
        require(item.get("productId")==line.get("id") and item.get("qty")==line.get("qty")
                and type(n) is int and 0<=n<=item["qty"] and (job["cancelSale"] or not n),"回補數量不符。")
    return choices


def sale_key(sale):
    keys=("items","total","saleNo","status","paymentStatus","customerId","pointsEarned","pointsRedeemed","saleType","installment")
    return hashlib.sha256(json.dumps([sale.get(k) for k in keys],sort_keys=True,default=str).encode()).hexdigest()


def inventory_fields(product, qty):
    # Same moving-average snapshot as functions/inventoryAverageCost.js.
    before=product.get("currentStock",0)
    require(type(before) in (int,float) and int(before)==before, "請核對商品庫存。")
    after=int(before)+qty
    cost=product.get("averageCost")
    if cost in (None,""):
        cost=None
    else:
        cost=float(cost)
        require(0<=cost<float("inf"), "請核對平均成本。")
    n=max(0,after)
    layers=[dict(layerId="MANUAL-AVERAGE",qtyRemaining=n,originalQty=n,unitCost=cost,
                 costKnown=cost is not None,receivedAt="1970-01-01T00:00:00.000Z",
                 referenceType="manualAverageCost",referenceId="")] if n else []
    return dict(currentStock=after,costLayers=layers,averageCost=cost,inventoryValue=n*(cost or 0),
                costIncomplete=n>0 and cost is None)


def stock_plan(db,tx,snap,sale):
    require(sale.get("saleType")=="sale" and sale.get("status")=="completed"
            and sale.get("paymentStatus")=="paid" and not sale.get("installment"),
            "分期或未收清訂單請先核對帳款。")
    groups={}
    for item,line in zip(sale["items"],sale_selection(sale,sale["posInvoice"])):
        pid=item.get("productId")
        qty=item.get("qty")
        require(isinstance(pid,str) and pid and "/" not in pid and type(qty) is int and qty>0,"請核對原單品項。")
        group=groups.setdefault(pid,[item,0,0])
        group[1]+=line["restock"]
        group[2]+=qty-line["restock"]
    require(0<len(groups)<=150,"請核對原單品項數量。")
    writes=[]
    by=sale["posInvoice"]["voidBy"]
    common=dict(updatedAt=firestore.SERVER_TIMESTAMP,updatedBy=by)
    for pid,(item,qty,skipped) in groups.items():
        ref=db.collection("opsInternalProducts").document(pid)
        product=ref.get(transaction=tx)
        require(product.exists,"找不到原商品。")
        fields=inventory_fields(product.to_dict(),qty)
        after=fields["currentStock"]
        sku=item.get("sku","")
        if qty:
            writes.append((ref,dict(fields,**common)))
            writes.append((db.collection("opsPlatformInventoryQueue").document(pid),
                       dict(productId=pid,sku=sku,targetStock=max(0,after),status="pending",reason="saleVoid",**common)))
        writes.append((db.collection("opsInventoryTransactions").document(),
                       dict(type="saleVoid",productId=pid,productName=item.get("name",""),sku=sku,
                            qtyChange=qty,notRestockedQty=skipped,beforeStock=after-qty,afterStock=after,referenceType="storeSaleVoid",
                            referenceId=sale["saleNo"],note="發票作廢並取消銷售",occurredAt=firestore.SERVER_TIMESTAMP,
                            createdAt=firestore.SERVER_TIMESTAMP,createdBy=by)))
    delta=(sale.get("pointsRedeemed") or 0)-(sale.get("pointsEarned") or 0)
    if delta:
        cid=sale.get("customerId")
        require(cid and "/" not in cid, "請核對會員資料。")
        ref=db.collection("opsCustomers").document(cid)
        customer=ref.get(transaction=tx)
        require(customer.exists,"找不到原會員。")
        balance=customer.to_dict().get("pointBalance",0)+delta
        require(balance>=0, "會員點數不足，請先核對。")
        writes.append((ref,dict(pointBalance=balance,**common)))
        writes.append((db.collection("opsPointTransactions").document(),
                       dict(customerId=cid,saleId=snap.id,type="saleVoid",points=delta,balanceAfter=balance,
                            note="作廢 "+sale["saleNo"],createdAt=firestore.SERVER_TIMESTAMP,createdBy=by)))
    return writes


class VoidService(Worker):
    invoice_field = "posInvoice"
    pending_field = "posVoidPending"

    def __init__(self, data):
        from store_cloud import store_scope_enabled, store_client
        cfg = json.loads((data/"settings.json").read_text(encoding="utf-8-sig"))
        require(sys.flags.isolated and cfg.get("approvedForProduction") is True
                and cfg.get("storeOnly") is True and store_scope_enabled(cfg)
                and all(cfg.get(k) for k in ("stationId","approvalReference","allocationReference")),
                "未啟用門市正式環境")
        self.data = data
        self.root = Path(cfg["turnkeyDirectory"]).resolve(strict=True)
        self.seller = seller_profile(cfg["seller"],live=True)
        self.station = cfg["stationId"]
        self.store_only = True
        self.assert_environment()
        self.db = store_client()
        self.status = self.db.collection("opsSettings").document("posInvoiceTransport")
        self.sql = sqlite3.connect((data/"production-outbox.sqlite3").as_uri()+"?mode=rw",uri=True,timeout=6)

    def assert_environment(self):
        from production import ProductionWorker
        ProductionWorker.assert_environment(self)

    def original(self, docid, sale, job):
        # Accept only a local issue with its own matching successful signed batch and reply.
        row = self.sql.execute("SELECT id,payload FROM outbox WHERE kind='F0401' AND number=? AND date=? AND dispatched=1",
                               (job["number"],job["date"])).fetchone()
        require(row and row[0].rsplit("-",2)[0]==docid, "本機找不到原始開票檔。")
        key,payload = row
        original_buyer(payload, job, self.seller["Identifier"])
        root = ET.fromstring(payload)
        require(root.findtext("./{*}Amount/{*}TotalAmount") == str(sale.get("total"))
                and root.findtext("./{*}Main/{*}DonateMark") in (None,"0")
                and (root.findtext("./{*}Main/{*}PrintMark") != "Y" or job.get("paperCollected") is True),
                "原票金額或紙本回收狀態不符。")
        original_id = hashlib.sha256(key.encode()).hexdigest()[:24]
        batch = self.sent_batch("POS_"+original_id+".xml","F0401",payload)
        require(batch, "找不到原發票的傳送批次。")
        token,count = batch.name.split("_")[-2:]
        name = token+".ProcessResult"
        reply = next((self.root/"Unpack/BAK/ProcessResult").rglob(name),None)
        require(reply and name==job["history"][-1]["receipt"],"找不到原發票回覆。")
        receipt = ET.parse(reply)
        require(all(receipt.findtext(".//{*}"+k)==v for k,v in
                    (("Code","00000"),("MessageType","F0401"),("Id",token),("Parameter0",count))),
                "請核對原票的財政部回覆。")
        return original_id,payload

    def reserve(self,snap,sale,job,ident,now):
        # No call to the invoice sequence. Persist only the F0501 request.
        require(validate(sale)==job, "作廢內容異動。")
        check_period(job["date"])
        original_id,payload = self.original(snap.id,sale,job)
        period = job["date"][:4]+f"{(int(job['date'][4:6])+1)//2:02}"
        index = self.seller["Identifier"]+period+job["number"]
        requests = self.db.collection("posInvoiceReservations")
        ref = requests.document(ident)
        guard = requests.document("pos-void-"+index)
        @firestore.transactional
        def claim(tx):
            current = snap.reference.get(transaction=tx).to_dict() or {}
            require(validate(current)==job and current.get("total")==sale.get("total"),"原單已變更。")
            if job["cancelSale"]:
                stock_plan(self.db,tx,snap,current)
            used = self.db.collection("posInvoiceNumbers").document(index).get(transaction=tx).to_dict() or {}
            saved = requests.document(original_id).get(transaction=tx).to_dict() or {}
            require(used.get("saleId")==snap.id and used.get("reservation")==original_id
                    and saved.get("station")==self.station and saved.get("payload")==payload,
                    "原發票與門市配號不符。")
            prior = guard.get(transaction=tx)
            record = ref.get(transaction=tx)
            if prior.exists or record.exists:
                old = record.to_dict() or {}
                require(prior.exists and prior.to_dict().get("request")==ident and old.get("station")==self.station
                        and old.get("number")==job["number"] and old.get("command")==job and old.get("saleKey")==sale_key(current), "這張發票已有作廢申請。")
                return old["number"],old["date"],old["payload"]
            xml = xml_for(current,job,job["number"],now,self.seller)
            day = now.strftime("%Y%m%d")
            tx.create(guard,{"request":ident})
            tx.create(ref,dict(station=self.station,number=job["number"],date=day,payload=xml,command=job,saleKey=sale_key(current)))
            return job["number"],day,xml
        return claim(self.db.transaction())

    def process(self,snap):
        sale = snap.to_dict()
        job = validate(sale)
        key = f"{snap.id}-{job['revision']}-{ACTION}"
        local = self.sql.execute("SELECT number,date,payload,dispatched FROM outbox WHERE id=? AND kind='F0501'",(key,)).fetchone()
        if local:
            ident = hashlib.sha256(key.encode()).hexdigest()[:24]
            old = self.db.collection("posInvoiceReservations").document(ident).get().to_dict() or {}
            require(old.get("station")==self.station and old.get("command")==job
                    and local[:3]==(old.get("number"),old.get("date"),old.get("payload")), "作廢申請與原始紀錄不符。")
            if not local[3]:
                require(old.get("saleKey")==sale_key(sale),"原單已變更。")
                check_period(job["date"])
        else:
            require(not self.sql.execute("SELECT 1 FROM outbox WHERE number=? AND kind='F0501'",(job["number"],)).fetchone(),
                    "已有作廢紀錄，請核對。")
        super().process(snap)

    def save(self,snap,new,pending):
        require(not pending and new["action"]==ACTION, "只允許作廢，不得接續開票。")
        if new.get("state")=="accepted":
            last = new["history"][-1]
            require(last["action"]==ACTION and last["code"]=="00000" and last["number"]==new["number"],
                    "請核對作廢回覆。")
            new = dict(new,state="voided",printFormats=[])
            if new["cancelSale"]:
                self.apply_stock(snap,new)
                return
        snap.reference.update({"posInvoice":new,"posVoidPending":False},
                              option=self.db.write_option(last_update_time=snap.update_time))

    def apply_stock(self,snap,new):
        ident=hashlib.sha256(f"{snap.id}-{new['revision']}-{ACTION}".encode()).hexdigest()[:24]
        @firestore.transactional
        def apply(tx):
            current=snap.reference.get(transaction=tx).to_dict() or {}
            if not current.get("posVoidPending"):
                return
            job=current.get("posInvoice")
            if job!=snap.to_dict()["posInvoice"]:
                raise RuntimeError("作廢申請已變更")
            reservation=self.db.collection("posInvoiceReservations").document(ident).get(transaction=tx).to_dict() or {}
            try:
                validate(current)
                require(reservation.get("saleKey")==sale_key(current),"銷售單已異動。")
                writes=stock_plan(self.db,tx,snap,current)
            except (ValueError,KeyError,TypeError):
                tx.update(snap.reference,{"posInvoice":dict(new,stockReview=True),"posVoidPending":False})
                return
            for ref,fields in writes:
                tx.set(ref,fields,merge=True)
            tx.update(snap.reference,dict(posInvoice=dict(new,stockProcessed=True),posVoidPending=False,
                      status="voided",voidedAt=firestore.SERVER_TIMESTAMP,voidedBy=new["voidBy"],
                      voidReason=new["reason"],updatedAt=firestore.SERVER_TIMESTAMP,updatedBy=new["voidBy"]))
        apply(self.db.transaction())

    def tick(self):
        self.assert_environment()
        queue = self.db.collection("opsStoreSales").where(filter=FieldFilter("posVoidPending","==",True))
        for snap in queue.stream(timeout=12):
            job = snap.to_dict().get("posInvoice") or {}
            if job.get("action")!=ACTION or job.get("state")!="pending":
                logging.warning("Conflicting request; skipped")
                continue
            try:
                self.process(snap)
            except ValueError:
                logging.warning("Review required")
                self.finish(snap,job,"review","請核對原發票、期別與作廢紀錄，勿重複送出。")


def monitor():
    import msvcrt
    from logging.handlers import RotatingFileHandler
    data=Path(sys.prefix).resolve().parent/"data"
    with (data/"pos-void.lock").open("a+b") as lock:
        lock.seek(0)
        msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
        logging.basicConfig(level=logging.INFO,format="%(asctime)s %(message)s",handlers=[
            RotatingFileHandler(data/"pos-void.log",maxBytes=256000,backupCount=2,encoding="utf-8")])
        # Private to this process. The legacy 'cancel' action is never used.
        TYPES[ACTION]="F0501"
        while True:
            service=None
            try:
                service=VoidService(data)
                stamp=(data/"settings.json").stat().st_mtime_ns
                publish=0
                while (data/"settings.json").stat().st_mtime_ns==stamp:
                    service.tick()
                    if time.monotonic()>=publish:
                        service.status.set({"posVoidProtocol":1,"posVoidUntil":int((time.time()+100)*1000)},merge=True)
                        if not publish:logging.info("Store void-only queue ready")
                        publish=time.monotonic()+30
                    time.sleep(5)
            except Exception as exc:
                logging.warning("Queue unavailable %s",type(exc).__name__)
                time.sleep(20)
            finally:
                if service:
                    service.sql.close()
                    service.db.close()


if __name__=="__main__" and sys.argv[1:]==["--monitor"]:
    monitor()
