"""Packing relay only. Temp databases, synthetic orders and a mocked exact-order read."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from datetime import datetime,timedelta

import shipping_core as core
from shipping_remote import execute, packing_snapshot


class ShopeeSubmission(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base=Path(tmp.name)
        config=base/"config.json"
        config.write_text(json.dumps({"easystore":{"store_url":"https://shop.invalid","access_token":"test"}}))
        self.w=core.Workbench(config,base/"data")
        self.raw=dict(id=401,name="270101AB000401",source_name="shopee",created_at=core.now(),
                      financial_status="unpaid",fulfillment_status="unfulfilled",cod_type=1,
                      total_paid_amount=0,total_price=1300,total_amount=1300,total_discount=100,
                      currency_code="TWD",shipping_fees=[dict(name="店到店")],line_items=[
                          dict(id=n,product_name="樣品"+str(n),sku="SKU"+str(n),quantity=1,
                               price=p,final_line_price=p,fulfillable_quantity=1)
                          for n,p in enumerate((1000,230,170),1)])
        row=core.normalize_es(self.raw)
        self.key=row["key"]
        self.w.rows[self.key]=row
        self.assertEqual(packing_snapshot(self.w)["orders"][0]["key"],self.key)
        self.w.rows.clear()
        self.shipment=dict(id=123,order_id=401,tracking_number="TEST401",status="pending",created_at=core.now())
        self.raw.update(fulfillment_status="fulfilled",fulfillments=[self.shipment])
        read=patch.object(core,"order_read",return_value={"order":self.raw})
        self.read=read.start()
        self.addCleanup(read.stop)

    def report(self):
        return execute(self.w,"print-event",{"key":self.key})

    def count(self):
        with self.w.connect() as db:
            return db.execute("select count(*) from events").fetchone()[0]

    def test_removed_after_fulfillment_and_duplicate_report(self):
        self.assertEqual(self.report(),({"ok":True},None))
        self.assertEqual(self.read.call_args.args[1],"GET")
        self.assertTrue(self.read.call_args.args[2].endswith("/401.json"))
        self.assertEqual(self.report(),({"ok":True},None))
        self.assertEqual(self.count(),1)
        with self.w.connect() as db:
            h=db.execute("select * from handling").fetchone()
            self.assertEqual((h['action'],h['binding'],h['print_count']),
                             ("print_requested",self.w.handling_binding(core.normalize_es(self.raw)),1))
        self.assertFalse(self.w.rows)
        self.assertFalse(packing_snapshot(self.w)["orders"])

    def test_pending_still_recorded_once(self):
        pending=dict(self.raw,fulfillment_status="unfulfilled",fulfillments=[])
        self.w.rows[self.key]=core.normalize_es(pending)
        self.report()
        self.report()
        self.read.assert_not_called()
        self.assertEqual(self.count(),1)
        self.assertTrue(packing_snapshot(self.w)["orders"][0]["handled"])

    def test_unsafe_or_unrelated_shipments_declined(self):
        for changes in (dict(is_cancelled=True),dict(source_name="sf"),dict(id=402),dict(name="270101AB000402"),
                        dict(fulfillments=[self.shipment,self.shipment]),dict(fulfillments=[]),
                        dict(line_items=self.raw["line_items"][:2]),dict(fulfillment_status="partial"),
                        dict(shipping_address=dict(city="不同地址")),dict(refunds=[{}])):
            self.read.return_value={"order":dict(self.raw,**changes)}
            self.assertRaises(core.ShippingError,self.report)
        for changes in (dict(order_id=403),dict(cancelled_at=core.now()),dict(status="failed"),
                        dict(created_at=(datetime.now(core.TZ)-timedelta(hours=1)).isoformat())):
            self.read.return_value={"order":dict(self.raw,fulfillments=[dict(self.shipment,**changes)])}
            self.assertRaises(core.ShippingError,self.report)
        self.assertEqual(self.count(),0)

    def test_expired_absent_and_other_operations_still_blocked(self):
        for cmd in ("handling","document-link","preview","process"):
            self.assertRaises(core.ShippingError,execute,self.w,cmd,{"key":self.key})
        self.assertRaises(core.ShippingError,execute,self.w,"print-event",{"key":"EasyStore:987"})
        with patch("shipping_remote.time.monotonic",return_value=10**12):
            self.assertRaises(core.ShippingError,self.report)
        self.read.assert_not_called()
        self.assertEqual(self.count(),0)
