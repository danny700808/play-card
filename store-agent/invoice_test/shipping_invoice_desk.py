"""Manager queue for matching the current and past shipping desk to immutable invoice records."""
from datetime import datetime
import json
import re
import time
import uuid

from google.cloud import firestore
from google.cloud.firestore_v1.base_query import FieldFilter
import manual
import shipping_history
import shipping_correction
from shipping_invoice import TZ, Review, doc_id, reconcile, original_bytes, new_request, dispatched_original
from worker import CONSUMER, checked_text


VOID_REASONS = ("誤開發票","未成交誤開","重複開立","統編或抬頭錯誤","品項或金額錯誤")


def void_eligible(sale, key, now):
    """Only the current accepted invoice may be voided, never an allowance or an old replaced number."""
    job = sale["posInvoice"]
    history = job["history"]
    if (sale.get("shippingOrigin") != key or sale.get("source") != "manual"
            or sale.get("posVoidPending") or sale.get("invoicePending") is not False
            or sale.get("reported") or sale.get("testInvoice") or sale.get("status") == "voided"
            or sale.get("returnedAmount") or sale.get("returnRevision") or job.get("reported")
            or job.get("donation") or job.get("state") != "accepted" or job.get("environment") != "production"
            or any(k in job for k in ("change","newBuyer","newBuyerName","reason","refund","returnId",
                                       "items","allowanceNumber","stockProcessed","stockReview","voidProtocol"))
            or [h.get("action") for h in history] not in (["issue"],["issue","cancel","reissue"])
            or job["action"] != history[-1]["action"] or job["revision"] != len(history)
            or history[-1].get("number") != job["number"] or history[-1].get("date") != job["date"]
            or any(h.get("code") != "00000" or not h.get("receipt") for h in history)):
        return False
    if len(history)==3 and (history[0]["number"]!=history[1]["number"] or history[0]["number"]==job["number"]):
        return False
    try:
        shipping_correction.check_period(job["date"],now)
    except (TypeError,ValueError):
        return False
    return True


def void_request(sale, b, operator):
    job = sale["posInvoice"]
    if (not void_eligible(sale,b["key"],datetime.now(TZ)) or b.get("confirm") is not True
            or b.get("reason") not in VOID_REASONS or type(b.get("total")) is not int or b["total"]!=sale["total"]
            or b.get("paperCollected") is not (not bool(job.get("carrier")))):
        raise Review("請核對原發票、作廢原因與紙本收回狀態")
    return dict(invoicePending=False,posVoidPending=True,posInvoice=dict(job,
        action="voidOnly",state="pending",revision=job["revision"]+1,voidProtocol=1,voidConfirmed=True,
        cancelSale=False,voidBy=checked_text(operator,180,"經辦人"),reason=b["reason"],
        paperCollected=b["paperCollected"],stockChoices=[]))


def remaining(sale):
    lines = [dict(name=i["name"],qty=i["qty"],value=i["lineTotal"]) for i in sale["items"]]
    for entry in sale["posInvoice"]["history"]:
        if entry["action"] == "allowance":
            for credit in entry["change"]["lines"]:
                row = lines[int(credit["lineId"])-1]
                row["value"] -= credit["lineAmount"]
                row["qty"] -= credit["returnedQty"]
    return lines


def returned(sale, b, operator):
    job = sale["posInvoice"]
    available = remaining(sale)
    lines = []
    quantities = b.get("quantities")
    discounts = b.get("discounts", [0]*len(available))
    if (b.get("consent") is not True or type(b.get("refund")) is not int
            or type(b.get("printSlip", False)) is not bool
            or any(not isinstance(data,list) or len(data)!=len(available)
                   for data in (quantities,discounts))):
        raise Review("請核對買方合意及折讓品項")
    for i,(n,price,line) in enumerate(zip(quantities,discounts,available),1):
        left, balance = line["qty"], line["value"]
        if type(n) is not int or not 0 <= n <= left:
            raise Review("退貨數量超出可退範圍")
        if type(price) is not int or not 0 <= price <= balance or (n and price):
            raise Review("請核對折讓金額，同一品項只能退貨或折價")
        if not n and not price:
            continue
        # A price reduction applies to the remaining units but returns none.
        # Future returns use the reduced, uncredited balance and round only once.
        amount = price or (2*balance*n+left)//(2*left)
        if not left or not amount:
            raise Review("此品項沒有可折讓金額")
        lines.append(dict(lineId=str(i),name=line["name"],qty=n or left,returnedQty=n,lineAmount=amount))
    refund = sum(i["lineAmount"] for i in lines)
    if not refund or refund != b["refund"]:
        raise Review("折讓金額與可退明細不符")
    kind = ("mixed" if any(quantities) else "price") if any(discounts) else "return"
    c = dict(kind=kind,number=job["number"],date=job["date"],revision=job["revision"],
             operator=operator,reason=b["reason"],at=datetime.now(TZ).isoformat(timespec="seconds"),
             evidence=b["evidence"],ref=b["ref"],lines=lines,refund=refund)
    if b.get("printSlip") is True:
        c["printSlip"] = True
    return dict(invoicePending=True,posInvoice=dict(job,state="pending",revision=job["revision"]+1,
                action="allowance",refund=refund,items=lines,returnId=c["ref"],change=c))


class InvoiceDesk:
    def __init__(self,w):
        self.w,self.sync = w,w.shipping_sync
        self.history_refs = {}
        self.offers = {}
        self.checked_until = {}
        self.queue = w.db.collection("shippingInvoiceDeskRequests")
        self.docs = w.status.collection("manualInvoices")
        with w.sql:
            w.sql.execute("""CREATE TABLE IF NOT EXISTS shipping_choice (
              id TEXT PRIMARY KEY, ref TEXT, channel TEXT, version TEXT, expires INTEGER, selection TEXT)""")

    def search(self,query,*,resolve=False):
        missing = []
        def index():
            return shipping_history.search(self.sync.events.path,query,
                invoice_db=self.w.data/"production-outbox.sqlite3",verified_refs=self.history_refs,
                unresolved=missing)
        rows = index()
        if not resolve or not missing:
            return rows
        # Resolve only unindexed handled keys, never IDs supplied in the query.
        # Keep only order numbers in memory. Limit the time spent on older gaps.
        deadline = time.monotonic()+12
        for pair in missing:
            if time.monotonic()>=deadline:
                break
            if self.checked_until.get(pair,0)>time.monotonic():
                continue
            self.checked_until[pair] = time.monotonic()+300
            try:
                found=shipping_history.identify(self.sync.core,self.sync.read,*pair)
            except Exception:
                continue
            if found:
                self.history_refs[pair] = found
        missing.clear()
        rows = index()
        if not rows and missing:
            raise Review("部分舊單尚未對回原紀錄，請稍後再用完整單號查詢。")
        return rows

    def choice(self,row):
        c = self.w.sql.execute("SELECT ref,channel,expires,selection FROM shipping_choice WHERE id=?",
                               (row["key"],)).fetchone()
        if not c or (c[0],c[1]) != (row["orderNo"],row["channel"]) or c[2] < time.time():
            raise Review("找不到近期已核對的二聯或三聯選擇，未自動開票")
        return json.loads(c[3])

    def quote(self,b,doc,actor):
        from shipping_invoice import invoice_quote
        if (not getattr(self.w,"shipping_strict",False) or b["channel"]!="蝦皮"
                or b["channel"] not in self.sync.cod_channels):
            raise Review("這筆訂單無法調整發票")
        self.sync.events.before_selection(b["key"])
        raw = self.sync.read(b["key"])
        row = self.sync.core.normalize_es(raw)
        if any(row[k]!=b[k] for k in ("key","orderNo","channel")) or row["stage"]!="pending":
            raise Review("請更新待出貨訂單")
        if doc.get().exists:
            raise Review("已有開票紀錄，請查原發票")
        return invoice_quote(raw,row,reconcile(raw,row),actor)

    def select(self,b,doc,manager=None):
        raw = self.sync.read(b["key"])
        r = self.sync.core.normalize_es(raw)
        if any(r[k] != b[k] for k in ("key","orderNo","channel")) or r["stage"] != "pending":
            raise Review("訂單資料已變更，請重新核對")
        if b["kind"] not in ("company","personal"):
            raise Review("請選二聯或三聯")
        choice = {k:b.get(k,"") for k in ("kind","buyer","title")}
        if choice["kind"] == "personal" and (choice["buyer"] or choice["title"]):
            raise Review("請清除二聯的統編及抬頭")
        amounts = reconcile(raw,r)
        from shipping_invoice import payable_basis, dollars
        strict = getattr(self.w,"shipping_strict",False)
        previous = b.get("version")
        snap = doc.get()
        if strict:
            choice["basis"] = payable_basis(raw,r,amounts)
            choice["afterEvent"] = self.sync.events.before_selection(r["key"])
            if r["channel"] == "蝦皮":
                # Save the pre-fulfillment snapshot, not a newly generated timestamp.
                # The existing 900s lease records when the manager selected this invoice.
                choice["labelBinding"] = self.sync.core.Workbench.handling_binding(r)
                choice["awaitingTracking"] = not r.get("tracking") and not raw.get("fulfillments")
        extra = {}
        if "adjustment" in b:
            if not strict or not manager or r["channel"]!="蝦皮" or snap.exists:
                raise Review("僅能在蝦皮原單開票前調整明細，請先核對原發票")
            choice.update(adjustment=b["adjustment"],adjustedBy=manager)
        if snap.exists:
            sale = self.verified(snap,b)
            inv = sale["posInvoice"]
            if (sale["total"] != amounts[1] or (inv["buyer"] != CONSUMER and inv["buyer"] != choice["buyer"])
                    or (inv["buyer"] == CONSUMER and choice["kind"] != "personal")):
                raise Review("已有不同金額或買方的發票，請先核對原發票再更正")
            if strict:
                if inv["action"] != "issue" or inv["revision"]!=1 or (choice["buyer"] and inv["buyerName"]!=choice["title"]):
                    raise Review("原發票已更正、折讓或抬頭不同，請先核對")
                choice["existing"] = inv["number"]
        else:
            if strict:
                if self.w.anchor(snap).get().exists or (r["orderNo"].startswith("#") and
                        self.docs.document(doc_id(r["orderNo"][1:])).get().exists):
                    raise Review("另有相符的原票紀錄，請先核對，未另開發票")
                paid = r["paidAmountStatus"]=="confirmed"
                discount = dollars(raw["total_discount"])
                if paid or discount:
                    choice["approvedBasis"] = choice["basis"]
            preview = new_request(raw,r,amounts,self.sync.cod_channels,choice)
            if "adjustment" in choice:
                extra["invoiceTotal"] = preview["total"]
            # Shopee saves the validated selection in one step for both prepaid
            # and COD orders. The storefront desk exchanges a bound token automatically.
            if strict and r["channel"] != "蝦皮" and (paid or discount):
                now = time.monotonic()
                self.offers = {k:v for k,v in self.offers.items() if v[0]>now}
                scope = (manager,choice["basis"],choice["kind"],choice["buyer"],choice["title"],choice.get("labelBinding"))
                scope += (manual.fingerprint(choice.get("adjustment")),)
                if str(previous).startswith("review-"):
                    offer = self.offers.pop(previous,None)
                    if not offer or offer[1]!=scope:
                        raise Review("確認已過期或金額、買方有變動，請重新核對")
                    previous = offer[2]
                else:
                    challenge = "review-"+str(uuid.uuid4())
                    self.offers[challenge] = (now+120,scope,previous)
                    return dict(saved=False,review=True,version=challenge,amount=amounts[1],discount=discount,paid=paid,**extra)
        if strict and str(previous).startswith("review-"):
            raise Review("訂單狀態已變動，請重新核對發票")
        token = str(uuid.uuid4())
        with self.w.sql:
            prev = self.w.sql.execute("SELECT version,expires,selection FROM shipping_choice WHERE id=?",(b["key"],)).fetchone()
            if prev and prev[1]>time.time() and prev[0]!=previous and json.loads(prev[2])!=choice:
                raise Review("另一個視窗已確認不同的發票選擇，請核對，勿重複出貨")
            self.w.sql.execute("INSERT OR REPLACE INTO shipping_choice VALUES(?,?,?,?,?,?)",
                (r["key"],r["orderNo"],r["channel"],token,int(time.time()+900),json.dumps(choice)))
        if strict and r["channel"]=="蝦皮":
            # Permit the packing PC to skip the read-only seller lookup only
            # after this selection checked the fresh order, not the list snapshot.
            if not snap.exists:
                extra["awaitingTracking"] = choice["awaitingTracking"]
            # Wake the existing relay briefly. No invoice choice or order data leaves this database.
            try:
                (self.sync.events.path.parent/"invoice-ready.signal").touch()
            except OSError:
                pass
        return dict(saved=True,version=token,amount=amounts[1],**extra)

    def verified(self,snap,b):
        sale = snap.to_dict()
        job = sale["posInvoice"]
        guard = self.w.anchor(snap).get().to_dict() or {}
        if (sale.get("posVoidPending") or sale["sourceRef"] != b["orderNo"] or sale["orderKey"] != snap.id or
                sale.get("shippingOrigin",b["key"]) != b["key"] or
                guard.get("shippingOrigin") != sale.get("shippingOrigin") or
                guard.get("accepted") != manual.seal(sale,job) or sale.get("invoicePending") is not False or
                job["state"]!="accepted" or job["action"] not in ("issue","reissue","allowance") or
                job["environment"]!="production" or not job["history"] or job["revision"]!=len(job["history"]) or
                job["history"][-1]["action"] != job["action"] or
                any(h["code"]!="00000" or not h["receipt"] for h in job["history"])):
            raise Review("原單、買方或平台回執未通過核對，請查原紀錄")
        return sale

    def void_online(self):
        status = self.w.status.get().to_dict() or {}
        return (status.get("manualVoidProtocol")==1 and type(status.get("manualVoidUntil")) is int
                and status["manualVoidUntil"]>int(time.time()*1000))

    def void_detail(self,snap,b):
        sale = snap.to_dict()
        job = sale["posInvoice"]
        if (sale.get("sourceRef")!=b["orderNo"] or sale.get("shippingOrigin")!=b["key"]
                or sale.get("orderKey")!=snap.id or job.get("environment")!="production"):
            raise Review("請重新核對原訂單及發票")
        history = job.get("history") or []
        state,message = "review","作廢結果待核對，請勿重送。"
        if job.get("state")=="voided":
            guard = self.w.anchor(snap).get().to_dict() or {}
            if (not sale.get("posVoidPending") and sale.get("invoicePending") is False and history
                    and history[-1].get("action")=="voidOnly" and history[-1].get("code")=="00000"
                    and history[-1].get("receipt") and history[-1].get("number")==job["number"]
                    and guard.get("shippingOrigin")==b["key"] and guard.get("voided")==manual.seal(sale,job)):
                state,message = "voided","已作廢，未重開。"
        elif job.get("state")=="pending" and sale.get("posVoidPending") is True:
            state,message = "pending","作廢處理中，請勿重送。"
        elif job.get("state")=="failed":
            state,message = "failed","作廢失敗，請核對原發票。"
        return dict(state=state,action="voidOnly",number=job["number"],total=sale["total"],
                    message="發票 "+job["number"]+" "+message)

    def packing_fields(self,snap,b,*,pending_number=None):
        """Only expose a sealed or dispatched agreement, never the operator's draft."""
        sale = snap.to_dict()
        edit = sale.get("shippingAdjustment")
        if (not edit or b["channel"]!="蝦皮" or sale.get("shippingOrigin")!=b["key"]
                or sale.get("sourceRef")!=b["orderNo"] or sale.get("orderKey")!=snap.id):
            return {}
        if pending_number is not None:
            # The spool receipt alone cannot authenticate the prices. Re-check the
            # reservation command, number and XML against this exact shipment.
            if sale["posInvoice"]["state"]!="pending" or not self.w.sql.execute(
                    "SELECT 1 FROM shipping_invoice WHERE order_key=? AND ref=? AND state='submitted'",
                    (b["key"],b["orderNo"])).fetchone():
                return {}
            expected = dict(sale,shippingOrigin=b["key"],sourceRef=b["orderNo"],orderKey=doc_id(b["orderNo"]))
            try:
                dispatched = dispatched_original(self.w,snap,expected)
            except (ValueError,KeyError,TypeError,OSError):
                return {}
            if not dispatched or dispatched[0]["number"]!=pending_number:
                return {}
        # Accepted sales arrive here only after verified() checks the receipt seal.
        original,agreed = edit["original"],edit["agreed"]
        if agreed["total"]!=sale["total"]:
            return {}
        fields = ("id","name","qty","unitPrice")
        return {"packingAdjustment": {
            "original": dict(amount=original["amount"],discount=original["discount"],freight=original["freight"],
                             items=[{k:i[k] for k in (*fields,"sku")} for i in original["items"]]),
            "agreed": dict(total=agreed["total"],items=[{k:i[k] for k in fields} for i in agreed["items"]])
        }}

    def print_one(self,snap,invoice,total,copy,operator,*,channel):
        raw = original_bytes(self.w,snap,invoice,total,copy=copy,channel=channel)
        opened = snap.reference.collection("invoiceProofs").document(invoice["number"]+"-opened")
        @firestore.transactional
        def reserve(tx):
            if snap.reference.get(transaction=tx).update_time != snap.update_time:
                raise Review("發票已異動，請重新查詢")
            log = opened.get(transaction=tx)
            if log.exists != copy:
                raise Review("列印狀態已變更，請重新核對")
            prior = log.to_dict() or {}
            now = time.time()
            reserved = prior.get("reservedAt",prior.get("requestedAt",now))
            if ((prior.get("delivery")=="reserved" and now-reserved<120)
                    or now-prior.get("requestedAt",0)<20):
                raise Review("前次送印尚待核對，請先檢查副機佇列")
            tx.set(opened,dict(format="thermal",count=prior.get("count",0)+1,openedBy=operator,
                openedAt=firestore.SERVER_TIMESTAMP,delivery="reserved",requestedAt=now,reservedAt=now))
        with self.sync.printer() as submit:
            reserve(self.w.db.transaction())
            try:
                result = submit(raw)
                opened.update({"delivery":"submitted","spoolId":result})
            except Exception as exc:
                opened.update({"delivery":"uncertain"})
                raise Review("送印結果不確定，請檢查副機，勿連續補印") from exc
        return {"message":("補印聯" if copy else "發票原聯")+"已送交副機 Q90EC，請確認出紙。"}

    def handle(self,action,b,operator,uid=None):
        if action=="printAllowance":
            import allowance_delivery
            return allowance_delivery.handle(self.w,b,operator,uid)
        if action=="search":
            return dict(rows=self.search(b["query"],resolve=True))
        ref,channel,key = b["orderNo"],b["channel"],b["key"]
        if (not re.fullmatch(r"EasyStore:[0-9]{1,30}",key) or channel not in ("蝦皮","官網")
                or not re.fullmatch(r"[A-Z0-9]{14}" if channel=="蝦皮" else r"#[0-9]{1,30}",ref)):
            raise Review("僅支援蝦皮及官網原始單號")
        doc = self.docs.document(doc_id(ref))
        if action in ("quote","select"):
            actor=manual.fingerprint([uid,operator])
            if action=="quote":
                return self.quote(b,doc,actor)
            return self.select(b,doc,actor)
        exact_query = "YZES"+key.split(":")[1] if len(key.split(":")[1])<=26 else ref
        rows=self.search(exact_query)
        if action=="detail" and not rows:
            rows=self.search(exact_query,resolve=True)
        if not any((row["key"],row["channel"],row["orderNo"])==(key,channel,ref) for row in rows):
            raise Review("尚未找到可核對的已處理訂單，請更新紀錄")
        snap = doc.get()
        tracking = self.w.sql.execute(
            "SELECT state,detail FROM shipping_invoice WHERE order_key=? AND (ref=? OR ref IS NULL)",
            (key,ref)).fetchone()
        state, detail = tracking or ("","")
        if not snap.exists:
            if state in ("new","waiting"):
                return dict(state="pending",message=detail or "貨運單已送印，主機正在核對開票資料，請勿重送。")
            return dict(state="missing",message=detail or "未找到相符發票，請查原開票紀錄。")
        job = snap.to_dict()["posInvoice"]
        if job["action"]=="voidOnly":
            if action=="detail":
                return self.void_detail(snap,b)
            raise Review("發票已進入作廢流程，請查詢原單，勿重送或補印")
        if (action=="detail" and job["action"]=="issue" and job["state"]!="accepted"
                and snap.to_dict().get("shippingOrigin")==key and snap.to_dict().get("sourceRef")==ref):
            record = self.w.sql.execute("SELECT number FROM outbox WHERE id=? AND kind='F0401' AND dispatched=1",
                                        (snap.id+"-1-issue",)).fetchone()
            if record:
                log = doc.collection("invoiceProofs").document(record[0]+"-opened").get().to_dict() or {}
                if log.get("delivery") in ("submitted","uncertain","reserved"):
                    sent = log["delivery"]=="submitted"
                    paper = "已送至副機 Q90EC，請確認出紙。" if sent else "送印結果待確認，請檢查副機佇列與出紙。"
                    status = ("平台回執在背景處理中。" if job["state"]=="pending"
                              else "回傳異常，請立即核對原票與回執。")
                    extra = self.packing_fields(snap,b,pending_number=record[0]) if sent else {}
                    return dict(state="pending",paper=True,printed=sent,number=record[0],total=snap.to_dict()["total"],
                                message="發票 "+record[0]+" "+paper+status+"請勿重開或重印。",**extra)
        if action=="detail" and job["action"]=="issue" and job["state"]=="pending":
            if state=="review":
                return dict(state="pending",message=detail or "開票資料待人工核對，請勿重送。")
            if state=="waiting" and detail=="等待原始回執":
                return dict(state="pending",message="貨運單已送印，發票仍待核對成功回執，請勿重送。")
        if action=="detail" and job["state"]!="accepted":
            return dict(state="pending",message=("開票資料待人工核對，請勿重送。" if job["state"]!="pending"
                else {"cancel":"等待作廢回執，尚未重開。","reissue":"原聯已作廢，等待三聯開立回執。",
                      "allowance":"等待退貨折讓回執。"}.get(job["action"],"等待開票回執。")))
        sale = self.verified(snap,b)
        items = remaining(sale)
        paper = not (job.get("carrier") or job.get("donation"))
        company = job["buyer"] != CONSUMER
        if action=="detail":
            extra = self.packing_fields(snap,b)
            log = doc.collection("invoiceProofs").document(job["number"]+"-opened").get()
            if paper and job["action"]=="issue" and state=="waiting" and not log.exists:
                return dict(state="pending",message="發票已開立，主機正在核對送印資料，請勿重印。",**extra)
            can_correct = self.w.buyer_corrections_enabled and paper and not company and job["revision"]==1
            alert = "已開啟或送印，請確認出紙。" if log.exists else "尚未列印原聯"
            delivery = (log.to_dict() or {}).get("delivery")
            if delivery=="submitted":
                alert = "發票已送至副機 Q90EC，請確認出紙。"
            elif delivery in ("reserved","uncertain"):
                alert = "送印結果待確認。請先檢查副機佇列與出紙，確認沒有印出後再補印。"
            elif not log.exists and state=="review" and detail and job["action"]=="issue":
                alert = "尚未列印原聯。" + detail
            if can_correct:
                try:
                    shipping_correction.check_period(job["date"],datetime.now(TZ))
                except ValueError:
                    can_correct=False
                    alert+="。跨期更正請交由會計核對。"
            eligible = (delivery not in ("reserved","uncertain") and void_eligible(sale,key,datetime.now(TZ)))
            can_void = eligible and self.void_online()
            return dict(number=job["number"],date=job["date"],revision=job["revision"],state="accepted",
                kind="company" if company else "personal",buyer=job["buyer"] if company else "",
                title=job["buyerName"] if company else "",total=sale["total"],paper=paper,printed=log.exists,
                canVoid=can_void,voidOffline=eligible and not can_void,
                canCorrect=can_correct,canReturn=any(i["value"] and i["qty"] for i in items),
                items=items,message=alert,
                credits=[dict(id=snap.id,number=h["number"],amount=sum(
                             row["lineAmount"] for row in h["change"]["lines"]))
                         for h in job["history"] if h["action"]=="allowance"] if uid and not uid.startswith("packing-") else [],
                **extra)
        if (job["number"],job["revision"]) != (b["number"],b["revision"]):
            raise Review("發票版本已變更，請重新核對")
        if action=="voidOnly":
            if not uid or uid.startswith("packing-") or not self.void_online():
                raise Review("請由管理者登入並確認作廢服務已連線")
            log = doc.collection("invoiceProofs").document(job["number"]+"-opened").get().to_dict() or {}
            if log.get("delivery") in ("reserved","uncertain"):
                raise Review("請先核對副機送印結果與紙本收回狀態")
            update = void_request(sale,b,operator)
            # This is a separate queue. Never pass a void through the cancel-and-reissue path.
            doc.update(update,option=self.w.db.write_option(last_update_time=snap.update_time))
            return {"message":"已送出作廢，等待確認。不重開、不退款、不回補庫存。"}
        if action in ("reprint","retry") and b["confirm"] is True and paper:
            return self.print_one(snap,job,sale["total"],action=="reprint",operator,channel=channel)
        if action=="correct" and self.w.buyer_corrections_enabled:
            update = shipping_correction.correction_request(sale,buyer=b["buyer"],title=b["title"],
                reason=b["reason"],evidence=b["evidence"],operator=operator,paper_recovered=b["paperRecovered"],
                never_delivered=b["neverDelivered"],queue_clear=b["queueClear"],
                consent=b["consent"],unreported=b["unreported"])
            message = "已送出作廢申請，原單作廢成功後才會改開三聯。請更新狀態，確認新號碼後列印。"
        elif action=="return":
            update = returned(sale,b,operator)
            message = "已送出發票折讓申請，請確認回執。平台退款與入庫請分別處理。"
        else:
            raise Review("這筆發票無法執行所選操作")
        manual.validate(snap.id,dict(sale,**update),self.w.anchor(snap).get().to_dict())
        doc.update(update,option=self.w.db.write_option(last_update_time=snap.update_time))
        return {"message":message}

    def poll(self):
        # Claim once. A timeout must never re-run an ambiguous fiscal/print command.
        for snap in self.queue.where(filter=FieldFilter("status","==","pending")).limit(4).stream():
            req=snap.to_dict()
            try:
                snap.reference.update({"status":"processing"},option=self.w.db.write_option(last_update_time=snap.update_time))
            except Exception:
                continue
            try:
                if (req["requestId"]!=snap.id or not req["uid"] or not req["createdAtMs"]<=int(time.time()*1000)<req["expiresAtMs"]
                        or req["expiresAtMs"]-req["createdAtMs"]>120000):
                    raise Review("操作逾時，請核對原始狀態")
                result=self.handle(req["action"],req["body"],checked_text(req["operator"],180,"經辦人"),req["uid"])
                status={"status":"done","result":result}
            except ValueError as err:
                status={"status":"error","error":str(err)[:180] if isinstance(err,Review) else "原單或操作內容需重新核對。"}
            except Exception:
                status={"status":"error","error":"主機未確認結果，請查詢原發票及佇列，勿重複送出。"}
            snap.reference.update(status)
