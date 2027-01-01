import os
import unittest
from unittest.mock import patch
import shipping_core as core
import shipping_invoice as si
import shipping_remote as relay
import test_shipping_review as sr
import test_shipping_tracking as tracker
from test_shipping_edit import edit

@unittest.skipUnless(os.environ.get("FIRESTORE_EMULATOR_HOST")=="127.0.0.1:18836","loopback only")
class Removed(unittest.TestCase):
    setUp=sr.Matching.setUp
    pick=sr.Matching.pick
    select=sr.Matching.select
    tick=sr.Matching.tick
    ack=sr.Matching.ack

    def test_removed_after_print_and_before_local_ack(self):
        self.w.shipping_immediate=True
        raw=sr.special(1759,off=100)
        raw.update(total_price=1300,total_amount=1300,total_amount_include_transaction=1300,total_shipping_fee=0)
        raw["line_items"]=[dict(raw["line_items"][0],id=n,sku="Q"+str(n),product_name="樣品"+str(n),
                               price=p,final_line_price=p,quantity=1,fulfillable_quantity=1)
                          for n,p in enumerate([1000,230,170],1)]
        b=self.pick(raw)
        q=self.w.invoice_desk.handle("quote",b,"demo")
        a=edit(q,1070)
        a["items"][1]["qty"]=0
        self.assertTrue(self.select(dict(b,adjustment=a))["saved"])
        self.b.config["easystore"]=dict(store_url="https://shop.invalid",access_token="unused")
        self.b.rows[b["key"]]=core.normalize_es(raw)
        self.assertEqual(len(relay.packing_snapshot(self.b)["orders"]),1)
        tracker.MatchingLabel.fill(self,raw)
        self.b.rows.clear()
        self.assertFalse(relay.packing_snapshot(self.b)["orders"])
        with patch.object(core,"order_read",return_value={"order":raw}):
            for _ in range(2):
                self.assertEqual(relay.execute(self.b,"print-event",dict(key=b["key"])),({"ok":True},None))
        self.tick()
        self.assertEqual(len(self.sent),1)
        d=self.w.invoice_desk.handle("detail",b,"demo")
        self.assertEqual(d["total"],1070)
        self.assertEqual(d["state"],"pending")
        self.assertTrue(d["printed"])
        self.assertEqual(d["packingAdjustment"]["agreed"]["items"][1]["qty"],0)
        self.ack("EARLYSHIP")
        self.assertEqual(len(self.sent),1)
        d=self.w.invoice_desk.handle("detail",b,"demo")
        self.assertEqual(d["state"],"accepted")
        self.assertEqual([i["name"] for i in d["items"]],["樣品1","樣品3"])

    def checkout(self,n,company=False):
        self.w.shipping_immediate=True
        raw=sr.special(n,off=100)
        raw.update(total_price=1300,total_amount=1300,total_amount_include_transaction=1300,total_shipping_fee=0)
        raw["line_items"]=[dict(raw["line_items"][0],id=i,sku="Q"+str(i),product_name="樣品"+str(i),
                               price=p,final_line_price=p,quantity=1,fulfillable_quantity=1)
                          for i,p in enumerate([1000,230,170],1)]
        b=self.pick(raw,company)
        q=self.w.invoice_desk.handle("quote",b,"demo")
        a=edit(q,1070)
        a["items"][1]["qty"]=0
        token=self.select(dict(b,adjustment=a))["version"]
        self.b.config["easystore"]=dict(store_url="https://shop.invalid",access_token="unused")
        self.b.rows[b["key"]]=core.normalize_es(raw)
        relay.packing_snapshot(self.b)
        return raw,dict(key=b["key"],orderNo=b["orderNo"],version=token,tracking="TW1234")

    def test_invoice_precedes_label_report_and_preserves_price(self):
        raw,body=self.checkout(1760)
        tracker.MatchingLabel.fill(self,raw)
        self.b.rows.clear()
        for _ in range(2):
            self.assertEqual(relay.execute(self.b,"shopee-invoice",body),({"ok":True},None))
        self.assertEqual(self.w.shipping_sync.tick(),"submitted")
        with self.b.connect() as db:
            self.assertEqual(db.execute("select count(*) from handling").fetchone()[0],0)
        self.assertEqual(len(self.sent),1)
        with patch.object(core,"order_read",return_value={"order":raw}):
            for _ in range(2):
                relay.execute(self.b,"print-event",dict(key=body["key"]))
                self.tick()
        d=self.w.invoice_desk.handle("detail",dict(key=body["key"],orderNo=body["orderNo"],channel="蝦皮"),"demo")
        self.assertEqual(d["total"],1070)
        self.assertTrue(d["printed"])
        self.assertEqual(d["packingAdjustment"]["original"]["discount"],100)
        self.ack("TWINFIRST")
        self.assertEqual(len(self.sent),1)
        self.assertEqual(self.w.sql.execute("select count(*) from outbox").fetchone()[0],1)

    def test_label_first_then_parallel_request(self):
        raw,body=self.checkout(1761,True)
        tracker.MatchingLabel.fill(self,raw)
        relay.execute(self.b,"print-event",dict(key=body["key"]))
        relay.execute(self.b,"shopee-invoice",body)
        self.tick()
        self.assertEqual(len(self.sent),1)
        self.ack("TWINSECOND")
        self.assertEqual(len(self.sent),1)

    def test_requires_matched_shipment_then_resumes(self):
        raw,body=self.checkout(1762)
        relay.execute(self.b,"shopee-invoice",body)
        self.assertEqual(self.w.shipping_sync.tick(),"waiting")
        self.assertFalse(self.sent)
        self.assertFalse(list(self.src.glob("*.xml")))
        tracker.MatchingLabel.fill(self,raw)
        self.tick()
        self.assertEqual(len(self.sent),1)
        self.ack("TWINWAIT")
        self.assertEqual(len(self.sent),1)

    def test_mismatched_or_cancelled_no_issue(self):
        for n,change in enumerate(("version","tracking","refund","cancel","qty","duplicate"),1763):
            raw,body=self.checkout(n)
            tracker.MatchingLabel.fill(self,raw)
            if change=="version":
                body["version"]="89ff3645-b3ff-4c51-b967-98f12aec380b"
            elif change=="tracking":
                body["tracking"]="TW9999"
            elif change=="refund":
                raw["refunds"]=[{}]
            elif change=="cancel":
                raw["is_cancelled"]=True
            elif change=="qty":
                raw["line_items"][0]["quantity"]=3
            elif change=="duplicate":
                raw["fulfillments"]*=2
            relay.execute(self.b,"shopee-invoice",body)
            self.tick()
            self.assertFalse(self.sent,change)
            self.assertEqual(self.w.sql.execute("select count(*) from outbox").fetchone()[0],0)
