"""Offline regression tests. All XML and simulated receipts stay in a temporary directory."""
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import Mock, patch
from xml.etree import ElementTree as ET

import worker


class LocalTime(datetime):
    @classmethod
    def now(cls, tz=None):
        # Still Dec 10 in UTC, already Dec 11 in Taipei.
        return cls(2026, 12, 10, 16, 30, tzinfo=timezone.utc).astimezone(tz)


@patch.object(worker, "datetime", LocalTime)
class ReissueTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        w = self.worker = worker.Worker.__new__(worker.Worker)
        w.root = Path(tmp.name)
        w.sql = sqlite3.connect(":memory:")
        self.addCleanup(w.sql.close)
        w.sql.execute("CREATE TABLE outbox(id TEXT PRIMARY KEY, kind TEXT, number TEXT, "
                      "date TEXT, payload BLOB, dispatched INTEGER DEFAULT 0)")
        w.prefix, w.first, w.last, w.period = "ZZ", 201, 210, "202606"
        w.ranges = [(w.prefix, w.first, w.last)]
        w.seller = {"Identifier": "12345675", "Name": "測試商店", "Address": "測試地址", "PersonInCharge": "測試員", "TelephoneNumber": "0200000000"}
        w.assert_environment = Mock()
        w.attach_proofs = Mock()
        w.sent_batch = lambda name, kind, payload: Path(f"mock_{kind}_1")
        self.results = w.root / "Unpack/BAK/ProcessResult"
        self.results.mkdir(parents=True)
        for kind in ("F0401", "F0501"):
            (w.root / "UpCast/B2SSTORAGE" / kind / "SRC").mkdir(parents=True)
        self.sale = dict(total=125, items=[dict(name="琴弦", qty=1, lineTotal=125)],
                         testInvoice=dict(action="cancel", revision=2, state="pending",
                                          number="ZZ00000200", date="20261208", reason="單價誤植",
                                          change=dict(originalTotal=105, newTotal=125)))
        self.snap = Mock(id="isolated-sale")
        self.snap.to_dict.return_value = self.sale
        w.save = lambda snap, job, pending: self.sale.update(testInvoice=job, invoiceTestPending=pending)

    def reply(self, kind, code="00000"):
        (self.results / (kind + ".ProcessResult")).write_text(
            f"<Mock><MessageType>{kind}</MessageType><Id>{kind}</Id><Code>{code}</Code>"
            "<Parameter0>1</Parameter0></Mock>", encoding="utf8")

    def test_wait_for_cancel_then_issue_once_on_current_taipei_date(self):
        w = self.worker
        w.process(self.snap)
        self.assertEqual(self.sale["testInvoice"]["action"], "cancel")
        self.assertEqual(w.sql.execute("SELECT kind FROM outbox").fetchall(), [("F0501",)])
        self.reply("F0501")
        w.process(self.snap)
        self.assertEqual(self.sale["testInvoice"]["action"], "reissue")
        self.reply("F0401")
        w.process(self.snap)
        cancel, issued = [ET.fromstring(row[0]) for row in w.sql.execute("SELECT payload FROM outbox ORDER BY rowid")]
        self.assertEqual(cancel.findtext(".//{*}InvoiceDate"), "20261208")
        self.assertEqual(cancel.findtext(".//{*}CancelDate"), "20261211")
        self.assertEqual(issued.findtext(".//{*}InvoiceDate"), "20261211")
        self.assertEqual(issued.findtext(".//{*}InvoiceNumber"), "ZZ00000201")
        self.assertEqual(issued.findtext(".//{*}TotalAmount"), "125")
        job = self.sale["testInvoice"]
        self.assertEqual(job["state"], "accepted")
        self.assertEqual(job["history"][0]["change"]["originalTotal"], 105)
        self.assertFalse(self.sale["invoiceTestPending"])

    def test_rejected_cancel_never_queues_reissue(self):
        self.reply("F0501", "99999")
        self.worker.process(self.snap)
        self.assertEqual(self.sale["testInvoice"]["state"], "failed")
        self.assertFalse(self.sale["invoiceTestPending"])
        self.assertEqual(self.worker.sql.execute("SELECT kind FROM outbox").fetchall(), [("F0501",)])

    def test_other_period_or_future_goes_to_review_before_dispatch(self):
        for date in ("20261031", "20251208", "20261212"):
            for action in ("cancel", "reissue"):
                with self.subTest(date=date, action=action):
                    self.sale["testInvoice"].update(date=date, action=action, state="pending")
                    self.worker.process(self.snap)
                    self.assertEqual(self.sale["testInvoice"]["state"], "review")
                    self.assertFalse(self.sale["invoiceTestPending"])
        self.worker.assert_environment.assert_not_called()
        self.assertEqual(self.worker.sql.execute("SELECT COUNT(*) FROM outbox").fetchone()[0], 0)
