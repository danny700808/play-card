import tempfile
import unittest
import requests
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from shipping_core import Workbench, ShippingError
from shipping_es_fulfill import fulfill, prepare_parcel
from shipping_es_receipts import archive, pending_receipts, reconcile_receipts
from shipping_remote import packing_snapshot, execute


class ReceiptArchiveTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.cfg = Path(tmp.name, "config.json")
        self.cfg.write_text('{"easystore":{"store_url":"https://fixture.invalid","access_token":"test"}}')
        self.w = Workbench(self.cfg, tmp.name)
        self.key = "EasyStore:12345"
        self.order = dict(key=self.key, platform="EasyStore", channel="官網", orderNo="#123",
                          stage="pending", items=[dict(id="2", sku="S", quantity=1, remaining=1)])
        self.w.rows[self.key] = self.order
        self.p = dict(key=self.key, orderNo="#123", tracking="", receipt=str(uuid4()),
                      lines=[dict(id="2", sku="S", total=1, before=1, quantity=1)])
        post = patch("shipping_es_fulfill.requests.post")
        self.post = post.start()
        self.addCleanup(post.stop)
        self.post.return_value.status_code = 403
        with patch.object(self.w, "fresh_es", return_value=self.order):
            prepare_parcel(self.w, self.p)
            with self.assertRaisesRegex(ShippingError, "403"):
                fulfill(self.w, self.p)
        self.post.reset_mock()

    def test_dismissed_replay_rejected_across_restart_before_network_or_print(self):
        with self.w.connect() as db:
            self.assertEqual(archive(db, self.p["receipt"], self.key, "operator"), 1)
            self.assertEqual(archive(db, self.p["receipt"], self.key, "operator"), 0)
        w = Workbench(self.cfg, self.cfg.parent)
        snap = packing_snapshot(w)
        self.assertEqual(snap["pendingReceipts"], [])
        self.assertEqual(snap["dismissedReceipts"], [self.p["receipt"]])
        with patch.object(w, "fresh_es", side_effect=AssertionError("no API calls")):
            with self.assertRaisesRegex(ShippingError, "已封存"):
                execute(w, "es-print-sync", self.p)
            with self.assertRaises(ShippingError):
                execute(w, "es-print-sync", dict(self.p, receipt=str(uuid4())))
            with self.assertRaises(ShippingError):
                prepare_parcel(w, dict(self.p, receipt=str(uuid4())))
        with w.connect() as db:
            self.assertEqual(db.execute("SELECT phase FROM es_print_sync").fetchone()[0], "ready")
            self.assertEqual(db.execute("SELECT print_count FROM handling").fetchone()[0], 1)
        self.post.assert_not_called()

    def test_still_open_offline_or_mismatch_never_inferred_complete(self):
        for stage in ("pending", "partial", "review"):
            self.assertFalse(reconcile_receipts(self.w, [dict(self.order, stage=stage)]))
        self.assertFalse(reconcile_receipts(self.w, [dict(self.order, stage="shipped", orderNo="#other")]))
        with patch.object(self.w, "fresh_es", side_effect=TimeoutError()):
            self.assertFalse(reconcile_receipts(self.w, []))
        self.assertEqual(pending_receipts(self.w), [self.p])
        self.post.assert_not_called()

    def test_closed_outside_cursor_and_cancellation(self):
        with patch.object(self.w, "fresh_es", return_value=dict(self.order, stage="shipped")):
            self.assertEqual(reconcile_receipts(self.w, []), {self.key})
        self.assertEqual(pending_receipts(self.w), [])
        self.post.assert_not_called()

    def test_network_outage_pauses_old_receipts_and_resumes_without_skipping(self):
        extra = [dict(self.p, receipt=str(uuid4()), key="EasyStore:22345", orderNo="#223"),
                 dict(self.p, receipt=str(uuid4()), key="EasyStore:32345", orderNo="#323")]
        import json
        with self.w.connect() as db:
            for body in extra:
                db.execute("INSERT INTO es_print_sync VALUES (?,?,?,?)",
                           (body["receipt"], body["key"], json.dumps(body), "sent"))
        with patch.object(self.w, "fresh_es", side_effect=requests.ReadTimeout()) as get:
            self.assertFalse(reconcile_receipts(self.w, []))
            get.assert_called_once_with(self.key)
        self.assertEqual(pending_receipts(self.w), [self.p, *extra])
        with patch.object(self.w, "fresh_es", side_effect=[
                dict(self.order, key=extra[0]["key"], orderNo="#223", stage="shipped"),
                dict(self.order, key=extra[1]["key"], orderNo="#323", stage="pending"),
                self.order]) as get:
            self.assertEqual(reconcile_receipts(self.w, []), {extra[0]["key"]})
            self.assertEqual([c.args[0] for c in get.call_args_list],
                             [extra[0]["key"],extra[1]["key"],self.key])
        self.assertEqual(pending_receipts(self.w), [self.p, extra[1]])
        self.post.assert_not_called()

    def test_cancelled_on_explicit_retry_does_not_come_back(self):
        with patch.object(self.w, "fresh_es", return_value=dict(self.order, stage="cancelled")):
            with self.assertRaisesRegex(ShippingError, "已取消"):
                fulfill(self.w, self.p)
        self.assertEqual(pending_receipts(self.w), [])
        self.assertNotIn(self.key, self.w.rows)
        self.post.assert_not_called()

    def test_terminal_during_refresh_removes_even_frozen_print(self):
        raw = {"id":12345, "name":"#123", "source_name":"sf", "is_cancelled":True,
               "fulfillment_status":"restocked", "cancelled_at":"2026-01-01", "line_items":[]}
        with patch("shipping_core.source.es_request", return_value={"orders":[raw]}), \
                patch.object(self.w,"read_momo",return_value=[]), patch.object(self.w,"read_cp",return_value=[]), \
                patch.object(self.w,"refresh_images"):
            self.w.refresh()
        self.assertNotIn("EasyStore", self.w.errors)
        self.assertNotIn(self.key, self.w.rows)
        self.assertFalse(pending_receipts(self.w))
        self.post.assert_not_called()
