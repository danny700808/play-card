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
    return {"localShopeePrintEvent":bool(payload.get("localShopeePrintEvent")), "pendingReceipts":payload.get("pendingReceipts", []),
            "dismissedReceipts":payload.get("dismissedReceipts", []), "orders": rows, "updated": payload.get("updated"), "days": 3, "queuePolicy":POLICY,
            "errors": payload.get("errors", {}), "connectors": []}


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
    current = next((r for r in packing_snapshot(workbench)["orders"] if r["key"] == key),None)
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
                self.stop.wait(1.5)
            except Exception:
                # Do not log customer data, platform responses or bearer credentials.
                self.stop.wait(15)

    def start(self):
        thread = threading.Thread(target=self.run, name="packing-relay", daemon=True)
        thread.start()
        return thread


