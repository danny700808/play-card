import base64
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
from uuid import uuid4

from shipping_core import Workbench, ShippingError, normalize_es
from shipping_es_fulfill import fulfill, pending_receipts, prepare_parcel
from shipping_postal import build
from shipping_remote import execute, packing_snapshot


class PostalReprintTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.cfg = self.root / "config.json"
        self.cfg.write_text(json.dumps({"easystore":{"store_url":"https://fixture.invalid","access_token":"test"}}))
        self.w = Workbench(self.cfg, self.root)
        self.order = normalize_es({
            "id":123, "name":"#TEST-123", "source_name":"sf", "fulfillment_status":"unfulfilled",
            "shipping_address":{"first_name":"測試收件人","phone":"0900000000","address1":"郵寄測試地址"},
            "shipping_fees":[{"name":"運費","shipping_id":10,"zone_id":20}],
            "line_items":[{"id":10,"sku":"TEST","product_name":"測試商品","variant_name":"黑色",
                           "quantity":2,"fulfillable_quantity":2}]})
        self.key = self.order["key"]
        self.w.rows[self.key] = copy.deepcopy(self.order)
        self.w.fresh_es = Mock(side_effect=lambda _:copy.deepcopy(self.order))
        self.body = {"key":self.key, "receipt":str(uuid4()), "orderNo":self.order["orderNo"], "tracking":"",
                     "lines":[{"id":"10","sku":"TEST","total":2,"before":2,"quantity":2}]}
        post = patch("shipping_es_fulfill.requests.post",return_value=Mock(status_code=403))
        self.post = post.start()
        self.addCleanup(post.stop)

    def rejected(self):
        self.pdf = prepare_parcel(self.w,self.body)
        with self.assertRaisesRegex(ShippingError,"403"):
            fulfill(self.w,self.body)
        self.post.assert_called_once()

    def test_exact_shared_original_even_after_restart_without_fulfillment_or_new_label(self):
        self.rejected()
        restarted = Workbench(self.cfg,self.root)
        restarted.fresh_es = Mock(return_value=self.order)
        self.assertFalse(packing_snapshot(restarted)["orders"][0]["documentReady"])
        with self.assertRaises(ShippingError):
            restarted.document(self.key)
        restarted.errors.clear()
        state = packing_snapshot(restarted)
        row = state["orders"][0]
        self.assertEqual(row["websiteReprintReceipt"], self.body["receipt"])
        self.assertTrue(row["documentReady"] and row["canDownload"] and row["handled"])
        self.assertFalse(row["canCreate"])
        self.assertEqual((row["stage"], row["handlingAction"], row["printCount"]), ("pending", "print_requested", 1))
        self.assertEqual(state["pendingReceipts"], [self.body])
        with patch("shipping_postal.build",side_effect=AssertionError("no regeneration")):
            _,files = execute(restarted,"document-link",{"key":self.key})
            restarted.fresh_es.assert_called_once_with(self.key)
            self.assertEqual(base64.b64decode(files["label"]["base64"]),self.pdf)
            for kind in ("label","print"):
                self.assertEqual(restarted.document(self.key,kind),(self.pdf,"application/pdf"))
        self.assertEqual(packing_snapshot(restarted),state)
        self.post.assert_called_once()
        with restarted.connect() as db:
            self.assertEqual(db.execute("SELECT phase FROM es_print_sync").fetchone()[0],"ready")
            self.assertIsNone(db.execute("SELECT completed FROM es_packed_label").fetchone()[0])

    def test_on_demand_check_refuses_changed_recipient_items_logistics_or_platform_status(self):
        self.rejected()
        original = self.order
        for changes in ({"recipient":"更名"}, {"address":"新址"}, {"phone":"09999"},
                        {"stage":"cancelled"}, {"stage":"shipped"}, {"stage":"partial"}, {"tracking":"NEW"},
                        {"shippingMethod":"seven"}, {"selectedDelivery":{}}, {"orderNo":"#OTHER"},
                        *({"items":[dict(original["items"][0], **x)]} for x in (
                            {"remaining":1}, {"quantity":3}, {"variant":"紅色"}, {"sku":"OTHER"}))):
            self.order = dict(original,**changes)
            with self.subTest(changes=changes), self.assertRaises(ShippingError):
                execute(self.w,"document-link",{"key":self.key})
        self.w.fresh_es.side_effect = RuntimeError("offline")
        with self.assertRaises(ShippingError):
            self.w.document(self.key)
        self.post.assert_called_once()

    def test_no_new_manifest_or_process_after_submission(self):
        self.rejected()
        with self.assertRaises(ShippingError):
            prepare_parcel(self.w,dict(self.body,receipt=str(uuid4())))
        with self.assertRaises(ShippingError):
            execute(self.w,"document-link",dict(self.body,receipt=str(uuid4())))
        with self.assertRaises(ShippingError):
            self.w.preview(self.key)
        with self.assertRaises(ShippingError):
            self.w.mark_handled(self.key,"reopen")
        with self.assertRaises(ShippingError):
            execute(self.w,"handling",{"key":self.key,"action":"reopen"})
        self.assertTrue(execute(self.w,"handling",{"key":self.key,"action":"printed"})[0]["ok"])
        self.assertTrue(packing_snapshot(self.w)["orders"][0]["websiteReprintReceipt"])
        self.post.assert_called_once()
        with self.w.connect() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM es_print_plan").fetchone()[0],1)

    def test_no_preflight_only_or_partial_submission(self):
        self.body["lines"][0]["quantity"] = 1
        prepare_parcel(self.w,self.body)
        self.assertFalse(packing_snapshot(self.w)["orders"][0]["documentReady"])
        self.rejected()
        self.assertFalse(packing_snapshot(self.w)["orders"][0]["documentReady"])
        with self.assertRaises(ShippingError):
            self.w.document(self.key)

    def test_wrong_pdf_or_ambiguous_receipt_is_not_exposed(self):
        self.rejected()
        swapped = build(dict(self.order,phone="0900000001"))
        with self.w.connect() as db:
            db.execute("UPDATE es_packed_label SET pdf=?", (swapped,))
        self.assertFalse(packing_snapshot(self.w)["orders"][0]["documentReady"])
        with self.assertRaises(ShippingError):
            self.w.document(self.key)
        with self.w.connect() as db:
            db.execute("UPDATE es_packed_label SET pdf=?", (self.pdf,))
            db.execute("INSERT INTO es_print_sync VALUES (?,?,?,?)",
                       (str(uuid4()),self.key,json.dumps(self.body),"sent"))
        self.assertFalse(packing_snapshot(self.w)["orders"][0]["documentReady"])
        with self.assertRaises(ShippingError):
            self.w.document(self.key)
        self.post.assert_called_once()

    def test_uncertain_fulfillment_may_retrieve_pdf_but_never_resubmit(self):
        self.rejected()
        with self.w.connect() as db:
            db.execute("UPDATE es_print_sync SET phase='sent'")
        self.assertEqual(self.w.document(self.key)[0],self.pdf)
        self.assertEqual(pending_receipts(self.w), [self.body])
        self.post.assert_called_once()

    def test_expired_original_retained_locally_only_for_unresolved_record(self):
        self.rejected()
        with self.w.connect() as db:
            db.execute("UPDATE es_packed_label SET created=created-90000")
        with self.assertRaises(ShippingError):
            self.w.document(self.key)
        self.order.update(key="EasyStore:555",orderNo="#TEST-555")
        def next_preflight():
            prepare_parcel(self.w,dict(self.body, key=self.order["key"],orderNo=self.order["orderNo"],receipt=str(uuid4())))
        next_preflight()
        with self.w.connect() as db:
            self.assertEqual(db.execute("SELECT pdf FROM es_packed_label WHERE order_key=?",(self.key,)).fetchone()[0],self.pdf)
            db.execute("UPDATE es_packed_label SET created=created-604800 WHERE order_key=?", (self.key,))
        next_preflight()
        with self.w.connect() as db:
            self.assertIsNone(db.execute("SELECT pdf FROM es_packed_label WHERE order_key=?",(self.key,)).fetchone())
        self.assertEqual(pending_receipts(self.w), [self.body])


if __name__ == "__main__":
    unittest.main()
