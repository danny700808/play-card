import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from shipping_core import Workbench, normalize_cp, ShippingError
from shipping_images import match_product_image


class HandlingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = Path(self.tmp.name)/"config.json"
        self.config.write_text("{}")
        self.w = Workbench(self.config, Path(self.tmp.name)/"data")
        self.row = normalize_cp({"shipmentBoxId": 1, "orderId": 2, "status": "DEPARTURE",
            "invoiceNumber": "TRACK1", "orderItems": [{"vendorItemId": 3,
            "externalVendorSkuCode": "1020109", "shippingCount": 1}]})
        self.w.rows[self.row["key"]] = self.row

    def tearDown(self):
        self.tmp.cleanup()

    def row_state(self):
        return self.w.snapshot()["orders"][0]

    def test_tracking_alone_is_not_printed(self):
        actual = self.row_state()
        self.assertTrue(actual["handled"])
        self.assertEqual(actual["handlingAction"], "arranged")
        self.assertEqual(actual["printCount"], 0)
        self.assertFalse(actual["documentReady"])

    def test_confirmation_survives_restart_and_refresh(self):
        self.w.mark_handled(self.row["key"], "printed", "店內確認")
        reopened = Workbench(self.config, Path(self.tmp.name)/"data")
        reopened.rows[self.row["key"]] = self.row
        actual = reopened.snapshot()["orders"][0]
        self.assertTrue(actual["handled"])
        self.assertEqual(actual["handlingAction"], "printed")
        self.assertEqual(actual["stage"], "label")

    def test_changed_tracking_returns_to_unprocessed(self):
        self.w.mark_handled(self.row["key"], "printed")
        self.row["tracking"] = "TRACK2"
        self.assertFalse(self.row_state()["handled"])
        self.assertTrue(self.row_state()["handlingChanged"])

    def test_reprint_preserves_shipped_confirmation(self):
        self.w.mark_handled(self.row["key"], "shipped", "店內確認")
        original_time = self.row_state()["handledAt"]
        self.w.mark_handled(self.row["key"], "print_requested")
        actual = self.row_state()
        self.assertEqual(actual["handlingAction"], "shipped")
        self.assertEqual(actual["printCount"], 1)
        self.assertEqual(actual["handlingSource"], "店內確認")
        self.assertEqual(actual["handledAt"], original_time)

    def test_print_request_is_not_physical_print_confirmation(self):
        self.w.mark_handled(self.row["key"], "print_requested")
        self.assertEqual(self.row_state()["handlingAction"], "print_requested")
        self.w.mark_handled(self.row["key"], "printed")
        self.assertEqual(self.row_state()["handlingAction"], "printed")

    def test_platform_printed_and_manual_reopen(self):
        self.row["platformPrinted"] = True
        self.assertEqual(self.w.snapshot()["orders"], [])
        self.w.mark_handled(self.row["key"], "reopen")
        self.assertFalse(self.row_state()["handled"])

    def test_platform_final_status_overrides_existing_local_actions(self):
        for stage in ("shipped", "cancelled"):
            for action in ("reopen", "printed", "print_requested"):
                with self.subTest(stage=stage, action=action):
                    self.row["stage"] = "label"
                    self.w.mark_handled(self.row["key"], "reopen")
                    self.w.mark_handled(self.row["key"], action)
                    self.row["stage"] = stage
                    self.assertEqual(self.w.snapshot()["orders"], [])
                    with self.w.connect() as db:
                        saved = db.execute("SELECT action FROM handling WHERE order_key=?",
                                           (self.row["key"],)).fetchone()
                    self.assertEqual(saved["action"], action)

    def test_platform_final_status_cannot_be_reopened(self):
        for stage in ("shipped", "cancelled"):
            self.row["stage"] = stage
            with self.assertRaises(ShippingError):
                self.w.mark_handled(self.row["key"], "reopen")

    def test_failed_acquisition_never_marks_processed(self):
        self.row.update(status="INSTRUCT", stage="pending", tracking="")
        with patch.object(self.w, "_process", side_effect=RuntimeError("network")):
            with self.assertRaises(RuntimeError):
                self.w.process(self.row["key"], {}, "fingerprint")
        self.assertFalse(self.row_state()["handled"])

    def test_display_image_does_not_change_document_binding(self):
        before = self.w.document_binding(self.row)
        self.w.images["1020109"] = {"image": "https://example.com/main.jpg", "imageSource": "商品主圖"}
        self.assertTrue(self.row_state()["items"][0]["image"])
        self.assertEqual(self.w.document_binding(self.row), before)


class ImageTests(unittest.TestCase):
    def product(self):
        return {"products": [{"id": 7, "variants": [{"sku": "1020109", "image_id": 2}],
            "images": [{"id": 1, "position": 1, "url": "https://example.com/main.jpg"},
                       {"id": 2, "position": 2, "url": "https://example.com/variant.jpg"}]}]}

    def test_exact_variant_image_first(self):
        self.assertEqual(match_product_image(self.product(), "1020109")["image"], "https://example.com/variant.jpg")

    def test_missing_variant_uses_labeled_main_image(self):
        payload = self.product()
        payload["products"][0]["variants"][0]["image_id"] = 0
        result = match_product_image(payload, "1020109")
        self.assertEqual(result["imageSource"], "商品主圖")
        self.assertEqual(result["image"], "https://example.com/main.jpg")

    def test_no_fuzzy_or_duplicate_sku_guessing(self):
        self.assertEqual(match_product_image(self.product(), "1020109-1"), {})
        payload = self.product()
        payload["products"] *= 2
        self.assertEqual(match_product_image(payload, "1020109"), {})



class ShippingPhotoTests(unittest.TestCase):
    placeholder = "https://s3.dualstack.ap-southeast-1.amazonaws.com/eesb.public/images/products/no_image.png"
    variant = "https://example.com/yellow.jpg"
    main = "https://example.com/main.jpg"

    def test_placeholder_variant_and_gallery_do_not_block_valid_photos(self):
        row = {"sku": "2040930-4", "image_url": self.placeholder + "?v=1", "image_id": 2}
        product = {"variants": [row], "images": [
            {"id": 1, "position": 1, "url": self.placeholder},
            {"id": 2, "position": 2, "url": self.variant}]}
        payload = {"products": [product]}
        found = match_product_image(payload, row["sku"])
        self.assertEqual((found["image"], found["imageSource"]), (self.variant, "規格圖"))
        row["image_id"] = 0
        product["images"][1]["url"] = self.main
        found = match_product_image(payload, row["sku"])
        self.assertEqual((found["image"], found["imageSource"]), (self.main, "商品主圖"))
        product["images"][1]["url"] = self.placeholder
        self.assertEqual(match_product_image(payload, row["sku"])["image"], "")

    def test_recover_order_and_same_day_cache_without_changing_print_bindings(self):
        from shipping_core import normalize_es, now
        from shipping_remote import packing_snapshot
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "config.json"
            config.write_text(json.dumps({"easystore": {"access_token":"test", "store_url":"https://shop.test"}}))
            work = Workbench(config, Path(folder) / "data")
            raw = normalize_es({"id":7, "name":"test", "source_name":"shopee-taiwan",
                "fulfillment_status":"unfulfilled", "line_items":[
                    {"id":1, "sku":"2040930-4", "quantity":1, "image_url":self.placeholder},
                    {"id":2, "sku":"2380224", "quantity":1, "image_url":self.placeholder},
                    {"id":3, "sku":"2040930-1", "quantity":1, "image_url":"https://example.com/black.jpg"}]})
            work.rows[raw["key"]] = raw
            work.save_queue()
            original = work.document_binding(raw), work.fingerprint(raw, {})
            with work.connect() as db:
                db.execute("INSERT INTO product_images VALUES (?,?,?)",
                           ("2040930-4", json.dumps({"image":self.placeholder}), now()))
            work = Workbench(config, Path(folder) / "data")
            self.assertEqual(work.snapshot()["orders"][0]["items"][0]["image"], "")
            def products(method, url, token, **opts):
                sku = opts["params"]["skus"]
                return {"products":[{"variants":[{"sku":sku, "image_url":self.variant if sku=="2040930-4" else ""}],
                                     "images":[{"url":self.main}]}]}
            with patch("shipping_core.source.es_request", side_effect=products) as read:
                work.refresh_images()
                worker = work.image_worker
                if worker:
                    worker.join(2)
                self.assertEqual(sorted(call.kwargs["params"]["skus"] for call in read.call_args_list),
                                 ["2040930-4", "2380224"])
            items = packing_snapshot(work)["orders"][0]["items"]
            self.assertEqual([i["image"] for i in items], [self.variant, self.main, "https://example.com/black.jpg"])
            self.assertEqual([i["imageSource"] for i in items], ["規格圖", "商品主圖", "訂單規格圖片"])
            saved = work.rows[raw["key"]]
            self.assertEqual((work.document_binding(saved), work.fingerprint(saved, {})), original)
            self.assertEqual(saved, raw)


if __name__ == "__main__":
    unittest.main()
