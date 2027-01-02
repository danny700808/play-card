"""Process invoices from the live operations POS on the authorized Turnkey workstation."""
import argparse
import hashlib
import json
import os
import re
import sqlite3
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from xml.etree import ElementTree as ET

from google.cloud import firestore
import manual
from track_guard import TrackError, check_range, load_ranges, ensure_unused
from worker import TYPES, Worker, buyer_id, original_buyer, seller_profile, xml_for

PROJECT = "youzi-c1b74"


class ProductionWorker(Worker):
    invoice_field = "posInvoice"
    pending_field = "invoicePending"

    def __init__(self, settings):
        config = json.loads(settings.read_text(encoding="utf-8-sig"))
        # A dedicated, reconciled number range for this workstation is required.
        if not all(config.get(key) for key in ("approvalReference", "allocationReference", "stationId")):
            raise ValueError("請先確認上線核准及本櫃台可獨占使用的正式字軌")
        self.root = Path(config["turnkeyDirectory"]).resolve(strict=True)
        self.data = settings.parent.resolve()
        self.seller = seller_profile(config.get("seller"), live=True)
        self.prefix, self.period = config["prefix"], config["period"]
        self.first, self.last = config["firstUnused"], config["last"]
        if not (re.fullmatch("[A-Z]{2}",self.prefix) and re.fullmatch(r"\d{4}0[1-6]",self.period)
                and 0 <= self.first <= self.last <= 99999999
                and re.fullmatch(r"\d{8}",self.seller["Identifier"])
                and all(self.seller.get(key) for key in ("Name","Address"))):
            raise ValueError("正式字軌、期別或賣方資料不完整")
        self.proof_config=config.get("print",{})
        key = self.proof_config.get("qrKeyHex", "")
        if (not re.fullmatch(r"[0-9A-Fa-f]{32}", key) or key == "0" * 32
                or not re.fullmatch(r"[0-9]{2}", self.proof_config.get("businessFormat",""))):
            raise ValueError("請先設定營業人的電子發票條碼金鑰及申報格式")
        self.station = config["stationId"]
        self.assert_environment()
        self.db = firestore.Client(project=PROJECT)
        self.sql = sqlite3.connect(self.data / "production-outbox.sqlite3")
        self.sql.execute("CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, kind TEXT, number TEXT, date TEXT, payload BLOB, dispatched INTEGER DEFAULT 0)")
        self.sql.execute("CREATE UNIQUE INDEX IF NOT EXISTS issued_numbers ON outbox(number) WHERE kind='F0401'")
        self.manual_enabled = config.get("manualInvoicesEnabled") is True
        self.status = self.db.collection("opsSettings").document("posInvoiceTransport")
        try:
            self.ranges=load_ranges(self.data / "invoice-ranges.csv", self.seller["Identifier"], self.period, "正式")
        except TrackError as exc:
            self.report_track_error(exc)
            raise
        # One monotonically increasing cursor per seller, period and prefix across all POS devices.
        self.sequence = self.db.collection("posInvoiceSequences").document(self.seller["Identifier"] + self.period + self.prefix)
        self.shipping_sync = None
        self.shipping_strict = config.get("shippingInvoiceSync", {}).get("enabled") is True
        self.shipping_immediate = self.shipping_strict
        if config.get("shippingInvoiceSync", {}).get("enabled") is True:
            from shipping_invoice import configured
            self.shipping_sync = configured(self,config)
        self.buyer_corrections_enabled = (self.shipping_sync is not None and
            config["shippingInvoiceSync"].get("buyerCorrectionsEnabled") is True)
        self.invoice_desk = None
        if self.shipping_sync and config["shippingInvoiceSync"].get("deskEnabled") is True:
            from shipping_invoice_desk import InvoiceDesk
            self.invoice_desk = InvoiceDesk(self)

    def assert_environment(self):
        if os.environ.get("FIRESTORE_EMULATOR_HOST"):
            raise RuntimeError("正式傳輸不可使用測試資料庫")
        if ET.parse(self.root / "einvUserConfig.xml").findtext(".//execute-environment") != "P":
            raise RuntimeError("指定的 Turnkey 不是正式環境")
        for kind in set(TYPES.values()):
            if not (self.root / "UpCast" / "B2SSTORAGE" / kind / "SRC").is_dir():
                raise RuntimeError("正式 Turnkey 存證目錄未備妥")

    def anchor(self, snap):
        return self.db.collection("posInvoiceReservations").document("confirmed-" + snap.id)

    def process(self, snap):
        if snap.reference.parent.id == "manualInvoices":
            sale = snap.to_dict()
            if not self.manual_enabled:
                raise ValueError("其他發票尚未啟用")
            manual.validate(snap.id, sale, self.anchor(snap).get().to_dict())
            job = sale["posInvoice"]
            key = f"{snap.id}-{job['revision']}-{job['action']}"
            local = self.sql.execute("SELECT dispatched,number,date,payload FROM outbox WHERE id=?",(key,)).fetchone()
            # A reservation is not proof of dispatch. Recheck before any first write to Turnkey,
            # including a restart between committing the outbox and writing SRC.
            sent = local is not None and local[0] == 1
            if job["action"] in ("cancel","reissue") and not sent:
                if not getattr(self,"buyer_corrections_enabled",False):
                    raise ValueError("出貨發票更正尚未啟用")
                from shipping_correction import check_period, TZ
                check_period(job["date"],datetime.now(TZ))
            if job["action"] == "issue" and "shippingOrigin" in sale and not sent:
                if not getattr(self,"shipping_sync",None) or not getattr(self,"invoice_desk",None):
                    raise ValueError("出貨發票連動尚未啟用")
                from shipping_invoice import AwaitShipment
                try:
                    self.shipping_sync.before_issue(sale)
                except AwaitShipment:
                    # The order may arrive in two updates. Leave the same request pending.
                    # Do not reserve or dispatch; the next queue cycle rechecks the order.
                    return
            if local:
                ident = hashlib.sha256(key.encode()).hexdigest()[:24]
                saved = self.db.collection("posInvoiceReservations").document(ident).get().to_dict() or {}
                if (saved.get("station") != self.station or saved.get("command") != manual.command(sale)
                        or (not sent and saved.get("shippingOrigin") != sale.get("shippingOrigin"))
                        or local[1:] != (saved.get("number"),saved.get("date"),saved.get("payload"))):
                    raise ValueError("傳輸中原單異動，請核對已保留的開票檔")
        super().process(snap)

    def save(self, snap, new, pending):
        if snap.reference.parent.id != "manualInvoices":
            return super().save(snap, new, pending)
        sale = snap.to_dict()
        if (new.get("action")=="issue" and new.get("state") in ("failed","review")
                and sale.get("shippingOrigin") and getattr(self,"shipping_immediate",False)):
            # Record a late rejection independently of whether paper has already left the printer.
            detail = "開票或回傳異常，請核對原票與回執，勿重開或重印。"
            super().save(snap,dict(new,error=detail+str(new.get("error",""))),pending)
            with self.sql:
                self.sql.execute("""UPDATE shipping_invoice SET state='review',detail=?
                    WHERE order_key=? AND ref=?""",(detail,sale["shippingOrigin"],sale["sourceRef"]))
            print("出貨發票待確認",sale["shippingOrigin"],detail,flush=True)
            return
        if pending and new.get("action") == "reissue" and sale[self.invoice_field]["action"] == "cancel":
            # Worker.process reaches this transition only after the matching F0501 success.
            # Replace the accepted seal: an old snapshot cannot cancel or refund the same invoice.
            new = dict(new,revision=len(new["history"])+1)
            new.pop("printFormats",None)
            new.pop("printError",None)
            from shipping_correction import validate_history
            validate_history(sale,new)
            guard = {"cancelled":manual.command(dict(sale,posInvoice=new))}
        elif new.get("state") == "accepted":
            if new["action"] == "reissue":
                new.pop("change",None)
                new.pop("reason",None)
            guard = {"accepted":manual.seal(sale,new)}
        else:
            return super().save(snap, new, pending)
        # Publish a success only if the trusted snapshot and visible receipt commit together.
        guard["shippingOrigin"] = sale.get("shippingOrigin")
        batch = self.db.batch()
        batch.set(self.anchor(snap), guard)
        batch.update(snap.reference, {self.invoice_field: new, self.pending_field: pending},
                     option=self.db.write_option(last_update_time=snap.update_time))
        batch.commit()

    def reserve(self, snap, sale, job, ident, now):
        other = snap.reference.parent.id == "manualInvoices"
        if other and not self.manual_enabled:
            raise ValueError("其他發票尚未啟用")
        correction = other and job["action"] in ("cancel","reissue")
        if correction:
            if not getattr(self,"buyer_corrections_enabled",False):
                raise ValueError("出貨發票更正尚未啟用")
            from shipping_correction import check_period
            check_period(job["date"],now)
            check_range(self,now)
        source = self.db.collection("posInvoiceReservations").document(ident)
        kind = TYPES[job["action"]]
        if job.get("environment") != "production":
            raise ValueError("發票環境不符")
        buyer_id(job.get("buyer"))

        @firestore.transactional
        def allocate(tx):
            current = snap.reference.get(transaction=tx).to_dict() or {}
            latest = current.get(self.invoice_field, {})
            if not current.get(self.pending_field) or latest != job:
                raise RuntimeError("原單已更新，重新讀取")
            if other:
                manual.validate(snap.id, current, self.anchor(snap).get(transaction=tx).to_dict())
                if manual.command(current) != manual.command(sale) or current.get("shippingOrigin") != sale.get("shippingOrigin"):
                    raise ValueError("草稿已異動，請重新核對")
            existing = source.get(transaction=tx)
            if existing.exists:
                saved = existing.to_dict()
                if other and (saved.get("command") != manual.command(current)
                        or saved.get("shippingOrigin") != current.get("shippingOrigin")):
                    raise ValueError("本次申請與已保留的原始單據不一致")
                if saved["station"] != self.station:
                    raise RuntimeError("待原傳輸主機確認回執")
                return saved["number"], saved["date"], saved["payload"]
            allowance_name = None
            if kind == "G0401" or correction:
                # The original reservation is shared across counters. Never mint a new
                # consumer code for an allowance or take it from an editable sale field.
                date = datetime.strptime(job["date"], "%Y%m%d")
                period = f"{date.year:04}{(date.month+1)//2:02}"
                index = self.seller["Identifier"] + period + job["number"]
                used = self.db.collection("posInvoiceNumbers").document(index).get(transaction=tx).to_dict() or {}
                if used.get("saleId") != snap.id or not used.get("reservation"):
                    raise ValueError("找不到原單配號，請核對原發票")
                saved = self.db.collection("posInvoiceReservations").document(used["reservation"]).get(transaction=tx).to_dict() or {}
                if not saved.get("payload"):
                    raise ValueError("無原發票可供核對")
                allowance_name = original_buyer(saved["payload"], job, self.seller["Identifier"])
                if not other and kind == "G0401" and ("lines" in (job.get("change") or {}) or
                        (job.get("change") or {}).get("kind") in ("price","mixed") or
                        (job.get("change") or {}).get("printSlip") is True):
                    from pos_credit_guard import validate
                    validate(current,job,saved["payload"])
                if correction:
                    root = ET.fromstring(saved["payload"])
                    if (root.findtext("./{*}Main/{*}PrintMark") != "Y" or
                            root.findtext("./{*}Amount/{*}TotalAmount") != str(current["total"])):
                        raise ValueError("原始開票檔與紙本或總計不符")
            if kind == "F0401" or correction:
                # Check that a replacement could be issued before voiding the old one.
                # Only the actual F0401 reserves a number, after F0501 was accepted.
                cursor = self.sequence.get(transaction=tx).to_dict() or {}
                n = max(self.first,cursor.get("next",self.first))
                if n > self.last: raise TrackError("exhausted","正式字軌已用完")
                number = f"{self.prefix}{n:08}"
                used = self.db.collection("posInvoiceNumbers").document(self.seller["Identifier"] + self.period + number)
                ensure_unused(used.get(transaction=tx).exists)
                if kind == "F0401":
                    tx.create(used, {"saleId":snap.id,"reservation":ident})
                    tx.set(self.sequence, {"next":n+1})
            if kind != "F0401":
                number = "A" + ident[:15].upper() if kind == "G0401" else job["number"]
            date = now.strftime("%Y%m%d")
            payload = xml_for(current, job, number, now, self.seller, allowance_buyer=allowance_name)
            reservation = {"number":number,"date":date,"payload":payload,"station":self.station}
            if other:
                reservation["command"] = manual.command(current)
                reservation["shippingOrigin"] = current.get("shippingOrigin")
            tx.create(source, reservation)
            return number,date,payload
        return allocate(self.db.transaction())

    def run(self):
        super().run()
        if self.manual_enabled:
            self.process_queue(self.status.collection("manualInvoices"))
        if getattr(self,"shipping_sync",None):
            self.shipping_sync.tick()
        if getattr(self,"invoice_desk",None):
            self.invoice_desk.poll()

    def heartbeat(self):
        today = datetime.now(timezone(timedelta(hours=8)))
        seq = self.sequence.get().to_dict() or {}
        enabled = True
        try:
            check_range(self, today)
            if seq.get("next", self.first) > self.last:
                raise TrackError("exhausted", "正式字軌已用完")
            self.heartbeat_alert = None
        except TrackError as err:
            enabled = False
            previous = getattr(self, "heartbeat_alert", None)
            if not previous or previous["code"] != err.code:
                self.heartbeat_alert = self.log_track_error(err)
        # A merged leaf clears only this station's transient alarm, including after restart.
        # Do not expose the station name or touch the separate transaction alert.
        station_key = "s" + hashlib.sha256(str(self.station).encode("utf-8")).hexdigest()[:32]
        public_status = {"environment":"production", "enabled":enabled,
                         "heartbeatAlerts":{station_key:self.heartbeat_alert},
                         "manualAvailableUntil":int((time.time()+120)*1000),
                         "manualProtocol": 1, "manualInvoicesEnabled": getattr(self, "manual_enabled", False) and enabled,
                         "availableUntil":int((time.time()+120)*1000)}
        if getattr(self,"invoice_desk",None):
            public_status.update(shippingDeskEnabled=enabled,shippingDeskAvailableUntil=int((time.time()+120)*1000))
        if not enabled:
            # Publish the block even when the independent audit cannot be read.
            self.status.set(public_status, merge=True)
        if time.monotonic() >= getattr(self, "audit_due", 0):
            from audit import reconcile, unmatched_local
            rows = []
            for day in (today - timedelta(days=1), today):
                rows.extend(reconcile(self.root, day.strftime("%Y%m%d")))
            overdue = unmatched_local(self.root,self.sql,(today-timedelta(days=1)).strftime("%Y%m%d"))
            public_status["audit"] = {
                "missing":overdue,
                "review": sum("需核對" in item["status"] for item in rows),
                "waiting": sum(item["status"].startswith("待") for item in rows),
                "checkedAt": int(time.time()*1000),
            }
            self.status.collection("dailyAudit").document(today.strftime("%Y%m%d")).set(public_status["audit"])
            self.audit_due = time.monotonic() + 300
        if enabled or "audit" in public_status:
            self.status.set(public_status, merge=True)


def _shipping_due(station, deadline):
    """Observe only committed work. Events.next remains the sole intake and replay guard."""
    events = station.shipping_sync.events
    # The worker alone advances these two tables, so read them once per wait.
    cursor = station.sql.execute("SELECT last_id FROM shipping_cursor WHERE id=1").fetchone()
    if not cursor:
        return False
    after = max(cursor[0],events.start_id)
    due = station.sql.execute("""SELECT MIN(due) FROM shipping_invoice
        WHERE event_id>? AND state IN ('new','waiting')""",(events.start_id,)).fetchone()[0]
    with closing(sqlite3.connect(events.uri,uri=True,timeout=0.02,isolation_level=None)) as source:
        while (left := deadline-time.monotonic())>0:
            time.sleep(min(0.12,left))
            if time.monotonic()>=deadline:
                break
            if due is not None and time.time()>=due:
                return True
            if source.execute("""SELECT 1 FROM events WHERE id>? AND order_key LIKE 'EasyStore:%'
                    AND action IN ('handling-print_requested','invoice-dispatch') LIMIT 1""",
                    (after,)).fetchone():
                return True
    return False


def wait_for_shipping(station, seconds=3):
    """Use only idle time for shipping, without polling the cloud queues any faster."""
    deadline = time.monotonic()+seconds
    if getattr(station,"shipping_immediate",False) and station.shipping_sync:
        while time.monotonic()<deadline:
            try:
                if not _shipping_due(station,deadline):
                    break
            except sqlite3.Error:
                # Busy or not initialized: fall back to the regular guarded pass.
                break
            station.assert_environment()
            try:
                # A duplicate label acknowledgement can advance the cursor without
                # producing another invoice. Keep watching for the next parcel.
                cursor = "SELECT last_id FROM shipping_cursor WHERE id=1"
                before = station.sql.execute(cursor).fetchone()
                if not station.shipping_sync.tick() and station.sql.execute(cursor).fetchone()==before:
                    break
            except Exception as err:
                station.shipping_healthy = False
                print("出貨發票處理異常，請核對狀態。",type(err).__name__,flush=True)
                break
    left = deadline-time.monotonic()
    if left>0:
        time.sleep(left)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--settings", type=Path, required=True)
    station = ProductionWorker(parser.parse_args().settings)
    # The Windows file lock prevents two processes using the same station at once.
    import msvcrt
    with (station.data / "production-worker.lock").open("a+b") as lock:
        lock.seek(0)
        msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
        refresh = 0
        while True:
            station.assert_environment()
            try:
                if time.monotonic() >= refresh:
                    station.heartbeat()
                    refresh = time.monotonic()+30
                station.run()
            except Exception as err:
                print(f"{type(err).__name__}: {err}",flush=True)
            wait_for_shipping(station)
