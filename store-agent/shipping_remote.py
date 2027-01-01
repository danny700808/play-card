"""Outbound-only relay for the password-protected packing desk.

No listening port, platform credentials, or general command execution is exposed.
The existing Workbench remains the sole owner of shipment and print state.
"""
import base64
import json
from pathlib import Path
import re
import threading
import time

import requests
from shipping_core import CvsPrintError, ShippingError, datetime, TZ, timedelta
from shipping_active_queue import POLICY, public_visible

ENDPOINT = "https://asia-east1-youzi-c1b74.cloudfunctions.net/shippingDeskApi"
KEY = re.compile(r"^(?:(?:EasyStore|Coupang):\d{1,30}|MOMO:\d{1,30}:\d{1,6}(?:,\d{1,6}){0,99})$")


def packing_snapshot(workbench):
    payload = workbench.snapshot()
    # Operational packing fields and explicitly normalized buyer payment only.
    # Never forward raw API responses, credentials, costs or settlement totals.
    fields = (
        "key platform channel orderNo externalId date stage status recipient phone address "
        "pickupStore note carrier carrierCode shippingMethod documentType deliveryMethod deliveryMethodSource deliveryMethodVerifiedAt deliveryMethodNote tracking items canCreate canDownload blockReason "
        "documentReady documentKinds canSelectMomoItems savedOriginalTracking canLookupShopeeOriginal momoTwoBoxes canSelectMomoBoxes stale jobError handled handlingAction handlingSource "
        "handledAt printCount recentWebsitePrint websiteReprintReceipt handlingChanged paidAmount paidCurrency paidAmountStatus paidAmountNote "
        "payableAmount paidAmountSource paidAmountScope paidScopeKey invoiceBuyerAmount "
        "shippingDeadlineText shippingDeadlineAt shippingDeadlinePrecision shippingDeadlineSource shippingDeadlineVerifiedAt shippingDeadlineNote"
    ).split()
    rows = []
    for row in payload["orders"]:
        if not public_visible(row):
            continue
        rows.append({k: row[k] for k in fields if k in row})
    if payload.get("localShopeePrintEvent") is True:
        remember_shopee(workbench,rows)
    return {"localShopeePrintEvent":bool(payload.get("localShopeePrintEvent")), "pendingReceipts":payload.get("pendingReceipts", []),
            "dismissedReceipts":payload.get("dismissedReceipts", []), "orders": rows, "updated": payload.get("updated"), "days": 3, "queuePolicy":POLICY,
            "errors": payload.get("errors", {}), "connectors": []}


def remember_shopee(workbench, rows):
    """Keep just the recent order identities, never addresses or label contents."""
    cutoff = time.monotonic()-900
    recent = {key: entry for key,entry in vars(workbench).get("_shopee_pending",{}).items()
              if entry[0]>=cutoff}
    for row in rows:
        if (row.get("platform")!="EasyStore" or row.get("channel")!="蝦皮"
                or row.get("stage")!="pending" or not row.get("items")
                or not re.fullmatch(r"[0-9A-Z]{14}",row.get("orderNo") or "")):
            continue
        key = row["key"]
        if (row.get("stale") or row.get("handlingChanged") or row.get("handled")
                or row.get("printCount") or row.get("handlingAction") or row.get("tracking")):
            continue
        recent[key] = (time.monotonic(),row["orderNo"],workbench.handling_binding(dict(row,tracking="")))
    workbench._shopee_pending = recent


def record_shopee_submission(workbench,key,current):
    """A label may leave the active queue while the packing PC is printing it.
    Handle only a submitted print. Never obtain a label, re-add a shipment or issue an
    invoice here. The invoice service still checks its own original selection and lease.
    """
    from shipping_core import now, normalize_es, order_read, source
    reject = "貨運單已送印，無法核對原訂單，請查發票，勿重印貨運單。"
    if current is not None:
        if (current.get("stage")!="pending" or current.get("stale") or current.get("handlingChanged")
                or current.get("recentWebsitePrint")):
            raise ShippingError(reject)
        row = current
    else:
        entry = vars(workbench).get("_shopee_pending",{}).get(key)
        if not entry or not 0 <= time.monotonic()-entry[0] <= 900:
            raise ShippingError(reject)
        # One read of the exact order, only for a recently visible Shopee parcel.
        cfg = workbench.config["easystore"]
        number = key.split(":")[1]
        raw = order_read(source,"GET",cfg["store_url"].rstrip("/")+"/api/3.0/orders/"+number+".json",
                         cfg["access_token"],timeout=8).get("order") or {}
        if str(raw.get("id"))!=number or raw.get("is_deleted") or raw.get("refunds") or raw.get("is_cancelled"):
            raise ShippingError(reject)
        row = normalize_es(raw)
        shipments = raw.get("fulfillments") or []
        if (row["channel"]!="蝦皮" or row["stage"]!="shipped" or row["orderNo"]!=entry[1]
                or row["key"]!=key or workbench.handling_binding(dict(row,tracking=""))!=entry[2]
                or not row.get("tracking") or len(shipments)!=1 or raw.get("cancelled_at")):
            raise ShippingError(reject)
        shipment = shipments[0]
        try:
            created = datetime.fromisoformat(shipment["created_at"].replace("Z","+00:00"))
            age = (datetime.now(TZ)-created).total_seconds()
        except (KeyError,ValueError,TypeError,AttributeError):
            raise ShippingError(reject)
        if (not -30<=age<=905 or not shipment.get("id") or shipment.get("cancelled_at")
                or str(shipment.get("order_id"))!=number or shipment.get("tracking_number")!=row["tracking"]
                or shipment.get("status") not in ("pending","success","fulfilled","shipped")):
            raise ShippingError(reject)
    binding = workbench.handling_binding(row)
    with workbench.lock, workbench.connect() as db:
        # Do not let a second acknowledgement increment print_count or wake the worker twice.
        db.execute("BEGIN IMMEDIATE")
        old = db.execute("SELECT * FROM handling WHERE order_key=?",(key,)).fetchone()
        if old and old["action"]=="print_requested" and old["print_count"]==1 and old["binding"]==binding:
            return
        if old or db.execute("SELECT 1 FROM events WHERE order_key=? AND action LIKE 'handling-%' LIMIT 1",
                             (key,)).fetchone():
            raise ShippingError(reject)
        live = workbench.rows.get(key)
        if live and (live.get("orderNo")!=row["orderNo"] or live.get("stage")!="pending" or
                     live.get("stale") or workbench.handling_binding(live)!=binding):
            raise ShippingError(reject)
        stamp = now()
        db.execute("INSERT INTO handling(order_key,action,binding,source,updated,print_count) VALUES (?,?,?,?,?,1)",
                   (key,"print_requested",binding,"包貨窗口",stamp))
        db.execute("INSERT INTO events(order_key,action,created) VALUES (?,?,?)",
                   (key,"handling-print_requested",stamp))


def request_shopee_invoice(workbench,body):
    """A separate invoice intent, never a claim that a label reached the printer.
    The fiscal worker must also match the selection version and real fulfillment.
    """
    from shipping_core import now
    key=body["key"]
    entry=vars(workbench).get("_shopee_pending",{}).get(key)
    reject="無法確認這次的蝦皮發票選擇，請查原單，勿重複開票。"
    if (not key.startswith("EasyStore:") or not entry or not 0<=time.monotonic()-entry[0]<=900
            or entry[1]!=body.get("orderNo") or not re.fullmatch(r"[A-Za-z0-9-]{4,64}",body.get("tracking",""))
            or not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",body.get("version",""))):
        raise ShippingError(reject)
    proof=(entry[1],body["tracking"],body["version"],entry[2])
    with workbench.lock, workbench.connect() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS invoice_dispatch(
            order_key TEXT PRIMARY KEY, event_id INTEGER UNIQUE, order_no TEXT NOT NULL,
            tracking TEXT NOT NULL, selection TEXT NOT NULL, binding TEXT NOT NULL)""")
        old=db.execute("SELECT order_no,tracking,selection,binding FROM invoice_dispatch WHERE order_key=?",(key,)).fetchone()
        if old:
            if tuple(old)!=proof:
                raise ShippingError(reject)
            return
        if db.execute("SELECT 1 FROM events WHERE order_key=? AND action LIKE 'handling-%' LIMIT 1",(key,)).fetchone():
            # A successful label report won the race and already woke the same invoice queue.
            return
        live=workbench.rows.get(key)
        if live and (live.get("orderNo")!=entry[1] or live.get("stage")!="pending" or live.get("stale")
                     or live.get("tracking") not in (None,"",body["tracking"])
                     or workbench.handling_binding(dict(live,tracking=""))!=entry[2]):
            raise ShippingError(reject)
        event=db.execute("INSERT INTO events(order_key,action,created) VALUES (?,?,?)",
                         (key,"invoice-dispatch",now())).lastrowid
        db.execute("INSERT INTO invoice_dispatch VALUES(?,?,?,?,?,?)",(key,event,*proof))


def execute(workbench, command, body):
    if command == "refresh":
        workbench.refresh(3)
        return packing_snapshot(workbench), None
    key = body.get("key", "")
    if command == "es-print-sync":
        from shipping_es_fulfill import fulfill
        return fulfill(workbench, body), None
    if not KEY.fullmatch(key):
        raise ShippingError("此訂單已不在包貨工作清單內，請重新讀取。")
    if command=="shopee-invoice":
        request_shopee_invoice(workbench,body)
        return {"ok":True},None
    current = next((r for r in packing_snapshot(workbench)["orders"] if r["key"] == key),None)
    if command=="print-event" and key.startswith("EasyStore:") and (
            current is None or (current.get("platform")=="EasyStore" and current.get("channel")=="蝦皮")):
        record_shopee_submission(workbench,key,current)
        return {"ok":True},None
    if current is None or (current.get("recentWebsitePrint") and (command != "document-link" or body.get("receipt"))):
        raise ShippingError("此訂單已不在待處理清單內；已送印的包裹只能取回原單。")
    if current.get("websiteReprintReceipt"):
        if command == "document-link" and not body.get("receipt"):
            # The original postal PDF is already print-ready. Fetch once, with one fresh order check.
            from shipping_es_fulfill import submitted_postal
            saved = submitted_postal(workbench, key, fetch=True)
            if not saved or saved[0] != current["websiteReprintReceipt"]:
                raise ShippingError("原寄件單已變更，請重新讀取訂單。")
            return {}, {"label":{"mime":"application/pdf","base64":base64.b64encode(saved[1]).decode("ascii")}}
        if command != "handling" or body.get("action") == "reopen":
            raise ShippingError("此包裹已送印，只能補印原寄件單。")
    if command in ("preview", "process"):
        options = body.get("options") or {}
        if any(k not in ("carrier", "outboundShippingPlaceCode", "returnCenterCode") for k in options):
            raise ShippingError("物流資料不正確。")
        if command == "preview":
            return (workbench.preview_for_desk(key, options) if current.get("canLookupShopeeOriginal") else workbench.preview(key, options)), None
        return workbench.process(key, options, body.get("fingerprint", "")), None
    if command == "momo-parcels":
        if "selectedSeqs" in body:
            return workbench.select_momo_items(key,body["selectedSeqs"]), None
        return workbench.set_momo_boxes(key, body.get("boxes")), None
    if command == "handling":
        if body.get("action") not in ("printed", "shipped", "processed", "reopen"):
            raise ShippingError("處理狀態不正確。")
        return workbench.mark_handled(key, body["action"], "包貨窗口"), None
    if command == "print-event":
        workbench.record_print_submission(key, "包貨窗口")
        return {"ok": True}, None
    if command == "document-link":
        if body.get("receipt"):
            from shipping_es_fulfill import prepare_parcel
            pdf = prepare_parcel(workbench, body)
            if pdf is not None:
                return {}, {"label":{"mime":"application/pdf","base64":base64.b64encode(pdf).decode("ascii")}}
        workbench.revalidate_queued_document(key)
        files = {}
        row = next(r for r in workbench.snapshot()["orders"] if r["key"] == key)
        kinds = ["label"] + (["combined"] if "combined" in row.get("documentKinds", []) else [])
        for kind in kinds:
            content, mime = workbench.document(key, kind)
            if len(content) > 10_000_000:
                raise ShippingError("貨運單超過可傳送大小，請由主機列印。")
            files[kind] = {"mime": mime, "base64": base64.b64encode(content).decode("ascii")}
        for kind in ("print", "preview"):
            try:
                content, mime = workbench.document(key, kind)
                if len(content) <= 10_000_000 and sum(len(f["base64"]) for f in files.values()) + len(content) * 4 / 3 < 25_000_000:
                    files[kind] = {"mime": mime, "base64": base64.b64encode(content).decode("ascii")}
                elif kind == "print" and row.get("shippingMethod") in ("family", "seven"):
                    raise CvsPrintError("已核對的超商列印檔超過工作台傳輸上限，尚未送印。")
            except CvsPrintError:
                if kind == "print":
                    raise
            except ShippingError:
                pass
        return {}, files
    raise ShippingError("此入口只能處理包貨與列印。")


class RemoteRelay:
    def __init__(self, workbench, config_path):
        self.workbench = workbench
        self.config = json.loads(Path(config_path).read_text(encoding="utf-8"))
        if self.config.get("endpoint") != ENDPOINT or not re.fullmatch(r"[A-Za-z0-9_-]{43}", self.config.get("agentKey", "")):
            raise ValueError("Invalid remote relay configuration")
        self.outbox = workbench.data_dir / "remote-outbox.json"
        self.stop = threading.Event()
        self.last_refresh = 0
        self.last_snapshot = ""
        self.last_publish = 0
        self.last_cleanup = 0
        self.session = requests.Session()

    def call(self, action, **payload):
        response = self.session.post(ENDPOINT, json={"action": action, **payload},
            headers={"Authorization": "Bearer " + self.config["agentKey"]},
            timeout=(10, 100), allow_redirects=False)
        response.raise_for_status()
        return response.json()

    def publish(self, force=False):
        snapshot = packing_snapshot(self.workbench)
        serialized = json.dumps(snapshot, ensure_ascii=False, sort_keys=True)
        if force or serialized != self.last_snapshot or time.monotonic() - self.last_publish > 60:
            self.call("agentSnapshot", snapshot=snapshot)
            self.last_snapshot = serialized
            self.last_publish = time.monotonic()

    def deliver_outbox(self):
        if not self.outbox.exists():
            return
        payload = json.loads(self.outbox.read_text(encoding="utf-8"))
        self.call("agentComplete", **payload)
        # agentComplete has already published this exact snapshot. Retry failures
        # still leave the outbox intact; no shipping action is executed again.
        if "snapshot" in payload:
            self.last_snapshot = json.dumps(payload["snapshot"], ensure_ascii=False, sort_keys=True)
            self.last_publish = time.monotonic()
        self.outbox.unlink()

    def run(self):
        # The outbox is retried; a completed shipping action is never executed again.
        while not self.stop.is_set():
            try:
                self.deliver_outbox()
                # User work may defer a due refresh briefly, never indefinitely.
                if not self.last_refresh or time.monotonic() - self.last_refresh > 330:
                    self.workbench.refresh(3)
                    self.last_refresh = time.monotonic()
                    self.publish()
                # Claim waiting user work before starting periodic maintenance.
                response = self.call("agentPoll")
                job = response.get("job")
                if job:
                    output = {"jobId": job["id"], "claim": job["claim"]}
                    try:
                        result, files = execute(self.workbench, job["command"], job["body"])
                        if job["command"] == "refresh":
                            self.last_refresh = time.monotonic()
                        output["result"] = result
                        if files:
                            output["files"] = files
                    except ShippingError as exc:
                        output["error"] = str(exc)
                    except Exception:
                        output["error"] = "操作未完成，請重新讀取訂單確認平台結果。"
                    output["snapshot"] = packing_snapshot(self.workbench)
                    temp = self.outbox.with_suffix(".tmp")
                    temp.write_text(json.dumps(output, ensure_ascii=False), encoding="utf-8")
                    temp.replace(self.outbox)
                    self.deliver_outbox()
                    continue  # Drain follow-up work without a fixed 3 second gap.
                if time.monotonic() - self.last_refresh > 300:
                    self.workbench.refresh(3)
                    self.last_refresh = time.monotonic()
                self.publish()
                if time.monotonic() - self.last_cleanup > 3600:
                    self.call("agentCleanup")
                    self.last_cleanup = time.monotonic()
                # After an explicit invoice choice, briefly prioritize the two
                # print requests over idle polling. The timestamp grants no authority.
                try:
                    age=time.time()-(self.workbench.data_dir/"invoice-ready.signal").stat().st_mtime
                except OSError:
                    age=999
                self.stop.wait(0.2 if 0<=age<65 else 1.5)
            except Exception:
                # Do not log customer data, platform responses or bearer credentials.
                self.stop.wait(15)

    def start(self):
        thread = threading.Thread(target=self.run, name="packing-relay", daemon=True)
        thread.start()
        return thread


