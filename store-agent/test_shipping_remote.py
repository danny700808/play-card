import unittest
import tempfile
from pathlib import Path
from unittest.mock import Mock
from datetime import datetime, timedelta, timezone
from shipping_core import ShippingError, now, Workbench, TZ
from shipping_remote import execute, packing_snapshot


class RemoteBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.w = Mock()
        self.row = {"key":"Coupang:123","date":now(),"items":[], "payment":"secret-price",
                    "documentKinds":["label"],"config":{"token":"never-public"}}
        self.w.snapshot.return_value = {"orders":[self.row],"errors":{},"updated":now(),"days":3}

    def test_no_administration_or_old_order(self):
        for command in ("shell","config","provide-document"):
            with self.assertRaises(ShippingError):
                execute(self.w,command,{"key":"Coupang:123"})
        with self.assertRaises(ShippingError):
            execute(self.w,"handling",{"key":"Coupang:999","action":"printed"})
        self.w.mark_handled.assert_not_called()

    def test_snapshot_strips_unrelated_fields_and_old_orders(self):
        self.w.snapshot.return_value["orders"].append({"key":"old","date":"2020-01-01","items":[],"handled":True,"handlingAction":"printed","handledAt":"2020-01-01T00:00:00+08:00"})
        result=packing_snapshot(self.w)
        self.assertEqual(len(result["orders"]),1)
        self.assertNotIn("config",result["orders"][0])
        self.assertNotIn("payment",result["orders"][0])

    def test_snapshot_preserves_official_momo_shipping_method(self):
        self.row.update(platform="MOMO", status="出貨通知(已付款)", shippingMethod="family", carrier="全家店到店")
        row = packing_snapshot(self.w)["orders"][0]
        self.assertEqual(row["shippingMethod"], "family")

    def test_snapshot_carries_only_explicit_normalized_deadline_fields(self):
        self.row.update(shippingDeadlineText='2026/11/20', shippingDeadlineAt='2026-11-20T00:00:00+08:00',
                        shippingDeadlinePrecision='date', shippingDeadlineSource='EasyStore 蝦皮通路後台',
                        shippingDeadlineVerifiedAt=now(), shippingDeadlineNote='', rawDeadline={'private':'hidden'})
        row = packing_snapshot(self.w)['orders'][0]
        self.assertEqual(row['shippingDeadlinePrecision'], 'date')
        self.assertNotIn('rawDeadline', row)

    def test_snapshot_carries_only_normalized_payment_fields(self):
        self.row.update(paidAmount="1234.50", paidCurrency="TWD",
                        paidAmountStatus="confirmed", paidAmountNote="付款明細",
                        paidAmountSource="Coupang.ordersheets.payment_breakdown",
                        paidAmountScope="parcel", paidScopeKey="Coupang:123",
                        invoiceBuyerAmount="1250",
                        total_price=9999, settlementAmount=8000, raw={"token":"private"})
        row=packing_snapshot(self.w)["orders"][0]
        self.assertEqual(row["paidAmount"], "1234.50")
        self.assertEqual(row["paidCurrency"], "TWD")
        self.assertEqual(row["paidAmountStatus"], "confirmed")
        self.assertEqual(row["invoiceBuyerAmount"], "1250")
        self.assertEqual(row["paidScopeKey"], "Coupang:123")
        self.assertNotIn("total_price", row)
        self.assertNotIn("settlementAmount", row)
        self.assertNotIn("raw", row)

    def test_old_pending_survives_calendar_boundary(self):
        first_day = (datetime.now(TZ)-timedelta(days=2)).replace(hour=0, minute=30, second=0)
        self.row["date"] = first_day.astimezone(timezone.utc).isoformat()
        self.assertEqual(len(packing_snapshot(self.w)["orders"]), 1)
        self.row["date"] = (first_day-timedelta(hours=1)).astimezone(timezone.utc).isoformat()
        self.assertEqual(len(packing_snapshot(self.w)["orders"]), 1)

    def test_reprint_reuses_document_without_creating_shipment(self):
        self.w.document.return_value=(b"%PDF-test","application/pdf")
        result,files=execute(self.w,"document-link",{"key":"Coupang:123"})
        self.assertEqual(files["label"]["mime"],"application/pdf")
        self.w.process.assert_not_called()
        self.w.mark_handled.assert_not_called()

    def test_confirmation_and_refresh_are_scoped(self):
        execute(self.w,"handling",{"key":"Coupang:123","action":"printed"})
        self.w.mark_handled.assert_called_once_with("Coupang:123","printed","包貨窗口")
        execute(self.w,"refresh",{"days":30})
        self.w.refresh.assert_called_once_with(3)

    def test_momo_without_date_and_grouped_sequences_remains_available(self):
        key = "MOMO:66101900908127:001,002,003,004,005,006,007,008,009,010"
        self.w.snapshot.return_value["orders"].append(
            {"key": key, "platform": "MOMO", "status": "出貨通知(已付款)", "date": "", "items": []})
        self.assertIn(key, [r["key"] for r in packing_snapshot(self.w)["orders"]])
        execute(self.w, "preview", {"key": key})
        self.w.preview.assert_called_once_with(key, {})


class ProvidedPdfTests(unittest.TestCase):
    def test_pdf_is_bound_to_exact_order_contents(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);(root/"config.json").write_text("{}")
            w=Workbench(root/"config.json",root/"data")
            row={"key":"EasyStore:123","platform":"EasyStore","stage":"pending","items":[],
                 "recipient":"test","address":"test","tracking":"","carrier":""}
            w.rows[row["key"]]=row
            binding=w.document_binding(row)
            with self.assertRaises(ShippingError):
                w.provide_document(row["key"],b"<html>bad</html>",binding)
            with self.assertRaises(ShippingError):
                w.provide_document(row["key"],b"%PDF-test","wrong-binding")
            w.provide_document(row["key"],b"%PDF-test",binding)
            self.assertEqual(w.document(row["key"]),(b"%PDF-test","application/pdf"))
            row["address"]="changed"
            with self.assertRaises(ShippingError):
                w.document(row["key"])


if __name__=="__main__":
    unittest.main()



