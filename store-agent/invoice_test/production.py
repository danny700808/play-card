"""Process invoices from the live operations POS on the authorized Turnkey workstation."""
import argparse
import json
import os
import re
import sqlite3
import time
from pathlib import Path
from xml.etree import ElementTree as ET

from google.cloud import firestore
from worker import CONSUMER, TYPES, Worker, xml_for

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
        self.seller = config["seller"]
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
        self.status = self.db.collection("opsSettings").document("posInvoiceTransport")
        # One monotonically increasing cursor per seller, period and prefix across all POS devices.
        self.sequence = self.db.collection("posInvoiceSequences").document(self.seller["Identifier"] + self.period + self.prefix)

    def assert_environment(self):
        if os.environ.get("FIRESTORE_EMULATOR_HOST"):
            raise RuntimeError("正式傳輸不可使用測試資料庫")
        if ET.parse(self.root / "einvUserConfig.xml").findtext(".//execute-environment") != "P":
            raise RuntimeError("指定的 Turnkey 不是正式環境")
        for kind in set(TYPES.values()):
            if not (self.root / "UpCast" / "B2SSTORAGE" / kind / "SRC").is_dir():
                raise RuntimeError("正式 Turnkey 存證目錄未備妥")

    def reserve(self, snap, sale, job, ident, now):
        source = self.db.collection("posInvoiceReservations").document(ident)
        kind = TYPES[job["action"]]
        if job.get("environment") != "production":
            raise ValueError("發票環境不符")
        if not job.get("buyerName") or (job.get("buyer") != CONSUMER and not re.fullmatch(r"\d{8}",job["buyer"])):
            raise ValueError("買方資料不完整")

        @firestore.transactional
        def allocate(tx):
            current = snap.reference.get(transaction=tx).to_dict() or {}
            latest = current.get(self.invoice_field, {})
            if not current.get(self.pending_field) or latest != job:
                raise RuntimeError("原單已更新，重新讀取")
            existing = source.get(transaction=tx)
            if existing.exists:
                saved = existing.to_dict()
                if saved["station"] != self.station:
                    raise RuntimeError("待原傳輸主機確認回執")
                return saved["number"], saved["date"], saved["payload"]
            if kind == "F0401":
                cursor = self.sequence.get(transaction=tx).to_dict() or {}
                n = max(self.first,cursor.get("next",self.first))
                if n > self.last: raise ValueError("正式字軌已用完")
                number = f"{self.prefix}{n:08}"
                used = self.db.collection("posInvoiceNumbers").document(self.seller["Identifier"] + self.period + number)
                if used.get(transaction=tx).exists: raise ValueError("正式發票號碼重複，請核對配號")
                tx.create(used, {"saleId":snap.id,"reservation":ident})
                tx.set(self.sequence, {"next":n+1})
            else:
                number = "A" + ident[:15].upper() if kind == "G0401" else job["number"]
            date = now.strftime("%Y%m%d")
            payload = xml_for(current, job, number, now, self.seller)
            tx.create(source, {"number":number,"date":date,"payload":payload,"station":self.station})
            return number,date,payload
        return allocate(self.db.transaction())

    def heartbeat(self):
        from datetime import datetime
        today = datetime.now()
        period = f"{today.year}{(today.month+1)//2:02}"
        seq = self.sequence.get().to_dict() or {}
        enabled = period == self.period and seq.get("next",self.first) <= self.last
        public_status = {"environment":"production", "enabled":enabled,
                         "availableUntil":int((time.time()+120)*1000)}
        if time.monotonic() >= getattr(self, "audit_due", 0):
            from audit import reconcile, unmatched_local
            from datetime import timedelta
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
        self.status.set(public_status, merge=True)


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
            time.sleep(3)
