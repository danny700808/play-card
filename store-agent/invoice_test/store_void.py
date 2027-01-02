"""Terminal void queues. Only a POS sale may explicitly request a stock reversal."""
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
from worker import Worker, TYPES, CONSUMER, checked_text, original_buyer, seller_profile, xml_for
import manual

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


def validate_manual(docid, sale):
    """Check the independent command, not the POS stock/cancel or reissue protocols."""
    try:
        job = sale["posInvoice"]
        require(sale["source"] == "manual" and sale["orderKey"] == docid
                and sale["posVoidPending"] is True and sale["invoicePending"] is False
                and not any(sale.get(k) for k in ("reported", "returnedAmount", "returnRevision", "testInvoice"))
                and sale.get("status") != "voided", "其他發票原單已異動。")
        require(job["environment"] == "production" and job["action"] == ACTION and job["state"] == "pending"
                and job["reason"] in REASONS and type(job["voidProtocol"]) is int and job["voidProtocol"] == 1
                and job["voidConfirmed"] is True and job["cancelSale"] is False and job["stockChoices"] == []
                and not job.get("reported") and not job.get("donation")
                and (job.get("carrier") or job.get("paperCollected") is True)
                and not any(k in job for k in ("change", "refund", "returnId", "allowanceNumber", "items",
                                               "newBuyer", "newBuyerName", "stockProcessed", "stockReview")),
                "其他發票只允許整張作廢。")
        checked_text(job["voidBy"], 180, "作廢經辦人")
        history = job["history"]
        require(isinstance(history, list) and [h["action"] for h in history] in
                (["issue"], ["issue", "cancel", "reissue"])
                and all(h["code"] == "00000" and h["receipt"] and
                        re.fullmatch("[A-Z]{2}[0-9]{8}", h["number"]) and
                        re.fullmatch("[0-9]{8}", h["date"]) for h in history)
                and type(job["revision"]) is int and job["revision"] == len(history)+1
                and history[-1]["number"] == job["number"] and history[-1]["date"] == job["date"],
                "請核對歷次回執，已折讓的發票不能直接作廢。")
        if len(history) == 3:
            from shipping_correction import validate_history
            first, cancelled, replacement = history
            change = cancelled["change"]
            require(first["number"] != replacement["number"] and change["newBuyer"] == job["buyer"]
                    and change["newBuyerName"] == job["buyerName"], "新發票買方不符。")
            validate_history(sale, dict(job, action="reissue", history=history[:2], buyer=CONSUMER,
                number=first["number"], date=first["date"], change=change, reason=change["reason"],
                newBuyer=job["buyer"], newBuyerName=job["buyerName"]))
        if "shippingOrigin" in sale:
            require(re.fullmatch(r"EasyStore:[0-9]{1,30}", sale["shippingOrigin"]) and sale["method"] == 0
                    and re.fullmatch(r"(?:[0-9A-Z]{14}|#[0-9]{1,30})", sale["sourceRef"]), "出貨來源不符。")
        if "shippingAdjustment" in sale:
            # The complete audit and the net line items are also bound by manual.seal.
            audit = sale["shippingAdjustment"]
            agreed, original = audit["agreed"], audit["original"]
            require("shippingOrigin" in sale and re.fullmatch("[0-9A-Z]{14}",sale["sourceRef"])
                    and agreed["confirmed"] is True and agreed["basis"] == original["basis"]
                    and agreed["total"] == sale["total"] == original["amount"] + audit["difference"],
                    "出貨協議與開票金額不符。")
        # Reuse the issue validator for the document ID, UUID, line sums, buyer and delivery.
        issue = {k:job[k] for k in ("buyer","buyerName","carrier","donation","environment")}
        issue.update(state="pending", action="issue", revision=1, history=[])
        manual.validate(docid, dict(sale, invoicePending=True, posInvoice=issue), None)
        return job
    except (KeyError, TypeError, AttributeError, IndexError, UnicodeError) as exc:
        raise ValueError("其他發票作廢資料不完整。") from exc


def request_id(key):
    return hashlib.sha256(key.encode()).hexdigest()[:24]


def verify_reply(worker, ident, kind, payload, receipt_name):
    batch = worker.sent_batch("POS_"+ident+".xml", kind, payload)
    require(batch, "找不到原發票的傳送批次。")
    token,count = batch.name.split("_")[-2:]
    name = token+".ProcessResult"
    reply = next((worker.root/"Unpack/BAK/ProcessResult").rglob(name),None)
    require(reply and name == receipt_name, "找不到原發票回覆。")
    receipt = ET.parse(reply)
    require(all(receipt.findtext(".//{*}"+k)==v for k,v in
                (("Code","00000"),("MessageType",kind),("Id",token),("Parameter0",count))),
            "請核對原票的財政部回覆。")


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
        self.manual = ManualVoidService(self) if cfg.get("manualInvoicesEnabled") is True else None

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
        original_id = request_id(key)
        verify_reply(self, original_id, "F0401", payload, job["history"][-1]["receipt"])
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


class ManualVoidService(Worker):
    """An independent F0501 consumer, sharing the existing spool and its process lock."""
    invoice_field = "posInvoice"
    pending_field = "posVoidPending"

    def __init__(self, owner):
        self.db, self.sql, self.root = owner.db, owner.sql, owner.root
        self.station, self.seller = owner.station, owner.seller
        self.assert_environment = owner.assert_environment
        self.queue = owner.status.collection("manualInvoices")
        self.requests = self.db.collection("posInvoiceReservations")

    def index(self, entry):
        day = datetime.strptime(entry["date"], "%Y%m%d")
        return self.seller["Identifier"] + f"{day.year:04}{(day.month+1)//2:02}" + entry["number"]

    def originals(self, docid, sale, job):
        """Bind each issue, and any previous correction, to this machine's actual receipts."""
        records = []
        for rev, entry in enumerate(job["history"], 1):
            key = f"{docid}-{rev}-{entry['action']}"
            ident, kind = request_id(key), TYPES[entry["action"]]
            row = self.sql.execute("SELECT kind,number,date,payload FROM outbox WHERE id=? AND dispatched=1",
                                   (key,)).fetchone()
            require(row and row[:3] == (kind, entry["number"], entry["date"]), "找不到本機原始發票紀錄。")
            payload = row[3]
            root = ET.fromstring(payload)
            if kind == "F0401":
                current = rev == len(job["history"])
                buyer = job["buyer"] if current else CONSUMER
                title = original_buyer(payload, dict(entry, buyer=buyer), self.seller["Identifier"])
                carrier = job["carrier"] if current else ""
                require((buyer == CONSUMER or title == job["buyerName"])
                        and root.findtext("./{*}Amount/{*}TotalAmount") == str(sale["total"])
                        and root.findtext("./{*}Main/{*}DonateMark") == "0"
                        and root.findtext("./{*}Main/{*}PrintMark") == ("N" if carrier else "Y")
                        and root.findtext("./{*}Main/{*}CarrierId1", "") == carrier,
                        "原票買方、金額或交付方式不符。")
            else:
                require(kind == "F0501" and root.findtext("{*}CancelInvoiceNumber") == entry["number"]
                        and root.findtext("{*}InvoiceDate") == job["history"][0]["date"]
                        and root.findtext("{*}CancelDate") == entry["date"]
                        and root.findtext("{*}BuyerId") == CONSUMER
                        and root.findtext("{*}SellerId") == self.seller["Identifier"], "更正作廢紀錄不符。")
            verify_reply(self, ident, kind, payload, entry["receipt"])
            records.append((ident, kind, entry, payload))
        return records

    def claim(self, snap, sale, job, ident, local):
        check_period(job["date"])
        records = self.originals(snap.id, sale, job)
        origin = sale.get("shippingOrigin")
        command = manual.command(sale)
        seal = manual.seal(sale, job)
        anchor = self.requests.document("confirmed-"+snap.id)
        guard = self.requests.document("pos-void-"+self.index(job))
        request = self.requests.document(ident)

        @firestore.transactional
        def allocate(tx):
            current = snap.reference.get(transaction=tx).to_dict() or {}
            require(validate_manual(snap.id,current) == job and current.get("shippingOrigin") == origin
                    and manual.command(current) == command, "原申請已異動。")
            protected = anchor.get(transaction=tx).to_dict() or {}
            require(protected.get("shippingOrigin") == origin, "原單來源不符。")
            prior = guard.get(transaction=tx)
            saved = request.get(transaction=tx)
            if prior.exists or saved.exists or local:
                old = saved.to_dict() or {}
                require(prior.exists and prior.to_dict().get("request") == ident
                        and protected.get("voidPending") == ident and protected.get("originalSeal") == seal
                        and old.get("command") == command and old.get("shippingOrigin") == origin
                        and old.get("station") == self.station and old.get("number") == job["number"],
                        "這張發票已有其他作廢申請。")
                return old["number"], old["date"], old["payload"]
            require(protected.get("accepted") == seal, "原始回執與主機封存不符。")
            for previous_id, kind, entry, payload in records:
                original = self.requests.document(previous_id).get(transaction=tx).to_dict() or {}
                require(original.get("station") == self.station and original.get("shippingOrigin") == origin
                        and original.get("number") == entry["number"] and original.get("date") == entry["date"]
                        and original.get("payload") == payload, "原單主機、來源或傳輸檔不符。")
                if kind == "F0401":
                    used = self.db.collection("posInvoiceNumbers").document(self.index(entry)).get(transaction=tx)
                    require(used.exists and used.to_dict().get("saleId") == snap.id
                            and used.to_dict().get("reservation") == previous_id, "原始配號不符。")
            for action in ("allowance", "cancel"):
                other = request_id(f"{snap.id}-{job['revision']}-{action}")
                require(not self.requests.document(other).get(transaction=tx).exists, "原票另有折讓或更正申請。")
            now = datetime.now(TZ)
            check_period(job["date"])
            day = now.strftime("%Y%m%d")
            xml = xml_for(current, job, job["number"], now, self.seller)
            tx.create(guard, {"request":ident})
            tx.create(request, dict(station=self.station, number=job["number"], date=day, payload=xml,
                                    command=command, shippingOrigin=origin))
            # Consume accepted before sending. A stale allowance can no longer reuse that seal.
            tx.set(anchor, dict(voidPending=ident, originalSeal=seal, shippingOrigin=origin))
            return job["number"], day, xml
        return allocate(self.db.transaction())

    def reserve(self, snap, sale, job, ident, now):
        # Firestore/file checks are done before Worker takes the shared SQLite write lock.
        require(self.prepared and self.prepared[0] == ident, "缺少作廢申請。")
        check_period(job["date"])
        return self.prepared[1]

    def process(self, snap):
        sale = snap.to_dict()
        job = validate_manual(snap.id, sale)
        key = f"{snap.id}-{job['revision']}-{ACTION}"
        ident = request_id(key)
        local = self.sql.execute("SELECT number,date,payload,dispatched,kind FROM outbox WHERE id=?",
                                 (key,)).fetchone()
        require(not local or (local[4] == "F0501" and local[3] in (0,1) and local[0] == job["number"]),
                "本機作廢申請類別或號碼不符。")
        require(not self.sql.execute("SELECT 1 FROM outbox WHERE kind='F0501' AND number=? AND id<>?",
                                     (job["number"], key)).fetchone(), "已有其他作廢紀錄。")
        require(not self.sql.execute("SELECT 1 FROM outbox WHERE id=?",
                                     (f"{snap.id}-{job['revision']}-allowance",)).fetchone(), "已有折讓紀錄。")
        if local and local[3]:
            # Receipt recovery remains possible across a period boundary, never a second dispatch.
            saved = self.requests.document(ident).get().to_dict() or {}
            require(saved.get("station") == self.station and saved.get("command") == manual.command(sale)
                    and saved.get("shippingOrigin") == sale.get("shippingOrigin")
                    and local[:3] == (saved.get("number"), saved.get("date"), saved.get("payload")),
                    "作廢申請已變更，請核對回執。")
            self.prepared = None
        else:
            record = self.claim(snap, sale, job, ident, local)
            require(not local or local[:3] == record, "本機保留的作廢檔與原申請不符。")
            check_period(job["date"])
            self.prepared = (ident, record)
        try:
            super().process(snap)
        finally:
            self.prepared = None

    def save(self, snap, new, pending):
        require(not pending and new["action"] == ACTION, "不得接續開票。")
        if new["state"] != "accepted":
            require(new["state"] in ("review", "failed"), "作廢狀態不符。")
            return super().save(snap, new, False)
        sale = snap.to_dict()
        job = validate_manual(snap.id, sale)
        last = new["history"][-1]
        require(new["history"][:-1] == job["history"] and last["action"] == ACTION and last["receipt"]
                and last["code"] == "00000" and last["number"] == job["number"], "作廢回執不符。")
        new = dict(new, state="voided", printFormats=[])
        ident = request_id(f"{snap.id}-{job['revision']}-{ACTION}")
        anchor = self.requests.document("confirmed-"+snap.id)
        origin = sale.get("shippingOrigin")
        @firestore.transactional
        def complete(tx):
            current = snap.reference.get(transaction=tx).to_dict() or {}
            protected = anchor.get(transaction=tx).to_dict() or {}
            require(validate_manual(snap.id,current) == job and current.get("shippingOrigin") == origin
                    and manual.command(current) == manual.command(sale)
                    and protected.get("shippingOrigin") == origin and protected.get("voidPending") == ident
                    and protected.get("originalSeal") == manual.seal(sale,job), "作廢回執與保留資料不符。")
            tx.set(anchor, dict(voided=manual.seal(current,new), shippingOrigin=origin))
            tx.update(snap.reference, dict(posInvoice=new, posVoidPending=False, invoicePending=False,
                                           updatedAt=firestore.SERVER_TIMESTAMP))
        complete(self.db.transaction())

    def tick(self):
        queue = self.queue.where(filter=FieldFilter("posVoidPending", "==", True))
        for snap in queue.stream(retry=None, timeout=12):
            sale = snap.to_dict()
            job = sale.get("posInvoice")
            if (not isinstance(job, dict) or job.get("action") != ACTION or job.get("state") != "pending"
                    or sale.get("invoicePending") is not False):
                logging.warning("Conflicting manual void request; skipped")
                continue
            try:
                self.process(snap)
            except (ValueError, ET.ParseError):
                logging.warning("Manual void requires review")
                self.finish(snap, job, "review", "請核對原發票、期別與作廢紀錄，勿重複送出。")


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
                publish=manual_publish=0
                while (data/"settings.json").stat().st_mtime_ns==stamp:
                    service.tick()
                    if time.monotonic()>=publish:
                        service.status.set({"posVoidProtocol":1,"posVoidUntil":int((time.time()+100)*1000)},merge=True)
                        if not publish:logging.info("Store void-only queue ready")
                        publish=time.monotonic()+30
                    if service.manual:
                        try:
                            service.manual.tick()
                            if time.monotonic() >= manual_publish:
                                service.status.set({"manualVoidProtocol":1,
                                    "manualVoidUntil":int((time.time()+100)*1000)},merge=True)
                                manual_publish=time.monotonic()+30
                        except Exception as exc:
                            # A missing permission or failed read here must not stop POS processing.
                            logging.warning("Manual void queue unavailable %s", type(exc).__name__)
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
