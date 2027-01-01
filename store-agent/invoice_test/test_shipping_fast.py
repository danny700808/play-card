"""First paper is independent of the fiscal receipt, never of the reserved XML."""
from contextlib import contextmanager
import os
import unittest
from unittest.mock import patch

import shipping_invoice as si
import test_shipping_review as sr
from test_shipping_invoice import CUT
from test_shipping_edit import edit, two_items


@unittest.skipUnless(os.environ.get("FIRESTORE_EMULATOR_HOST")=="127.0.0.1:18836","loopback only")
class FastPaper(unittest.TestCase):
    tick = sr.Matching.tick
    ack = sr.Matching.ack
    event = sr.Matching.event
    pick = sr.Matching.pick
    select = sr.Matching.select

    def setUp(self):
        sr.Matching.setUp(self)
        self.w.shipping_immediate=True

    def start(self, i, company=False):
        raw=sr.special(i,off=100)
        b=self.pick(raw,company)
        self.assertTrue(self.select(b)["saved"])
        self.assertFalse(self.sent)
        return self.event(raw),b

    def detail(self,b):
        return self.w.invoice_desk.handle("detail",b,"demo")

    def test_same_pass_without_ack_and_ack_never_reprints(self):
        for i in range(2):
            if i:
                self.sent.clear()
            doc,b=self.start(1620+i,company=bool(i))
            self.w.run()
            self.assertEqual(len(self.sent),1)
            self.assertEqual(self.sent[0].count(CUT),1)
            # 90 mm at 203 dpi rounds to 30 stripes. A company invoice
            # continues below that with the line items before its only cut.
            face_bytes = 7 + 30*(8+48*24) + 29*3 + len(CUT)
            if i:
                self.assertGreater(len(self.sent[0]),face_bytes)
            else:
                self.assertEqual(len(self.sent[0]),face_bytes)
            status=self.detail(b)
            self.assertTrue(status["printed"])
            self.assertNotIn("packingAdjustment",status)
            self.assertIn("背景",status["message"])
            job=doc.get().get("posInvoice")
            self.assertEqual((job["state"],job["history"]),("pending",[]))
            self.assertTrue(doc.get().get("invoicePending"))
            self.assertFalse(self.w.anchor(doc.get()).get().exists)
            self.assertRaises(si.Review,self.w.invoice_desk.handle,"reprint",
                              dict(b,confirm=True,number=status["number"],revision=1),"demo")
            self.tick()
            self.ack("FASTA"+str(i))
            self.assertEqual(self.detail(b)["state"],"accepted")
            self.assertNotIn("packingAdjustment",self.detail(b))
            self.assertEqual(self.detail(b)["number"],status["number"])
            self.assertEqual(doc.get().get("posInvoice")["history"][0]["code"],"00000")
            self.assertEqual(len(self.sent),1)

    def test_adjusted_paper_only_once_and_late_rejection_visible(self):
        raw=sr.special(1622,off=100)
        raw.update(total_price=1300,total_amount=1300,total_amount_include_transaction=1300,total_shipping_fee=0)
        raw["line_items"]=[dict(raw["line_items"][0],id=n,sku="Q"+str(n),product_name="樣品"+str(n),
                                price=p,final_line_price=p,quantity=1,fulfillable_quantity=1)
                           for n,p in enumerate([1000,230,170],1)]
        b=self.pick(raw)
        q=self.w.invoice_desk.handle("quote",b,"demo")
        a=edit(q,1070)
        a["items"][1]["qty"]=0
        self.assertTrue(self.select(dict(b,adjustment=a))["saved"])
        doc=self.event(raw)
        self.tick()
        self.assertEqual(len(self.sent),1)
        self.assertEqual(self.detail(b)["total"],1070)
        self.assertEqual(len(doc.get().get("items")),2)
        self.assertIn("packingAdjustment",self.detail(b))
        self.ack("LATE","99999")
        self.assertIn("回傳異常",self.detail(b)["message"])
        self.assertNotIn("packingAdjustment",self.detail(b))
        self.assertTrue(self.detail(b)["printed"])
        self.assertEqual(doc.get().get("posInvoice")["state"],"failed")
        self.assertFalse(self.w.anchor(doc.get()).get().exists)
        self.tick()
        self.assertEqual(len(self.sent),1)

    def test_packing_agreement_redacted_and_bound_to_original(self):
        raw=two_items(1627)
        b=self.pick(raw)
        q=self.w.invoice_desk.handle("quote",b,"demo")
        a=edit(q,699,name="電吉他弦",unitPrice=350)
        a["items"][1]["qty"]=0
        self.assertTrue(self.select(dict(b,adjustment=a))["saved"])
        doc=self.event(raw)
        self.tick()
        expected=dict(original=dict(amount=999,discount=51,freight=50,items=q["items"]),
                      agreed=dict(items=a["items"],total=699))
        status=self.detail(b)
        self.assertEqual(status["state"],"pending")
        self.assertEqual(status["packingAdjustment"],expected)
        # Even a change to a field that is never returned must invalidate the command.
        doc.update({"shippingAdjustment.agreed.reason":"未核准變更"})
        self.assertNotIn("packingAdjustment",self.detail(b))
        doc.update({"shippingAdjustment.agreed.reason":a["reason"]})
        with self.w.sql:
            key=doc.id+"-1-issue"
            payload=self.w.sql.execute("SELECT payload FROM outbox WHERE id=?",(key,)).fetchone()[0]
            self.w.sql.execute("UPDATE outbox SET payload=? WHERE id=?",(b"changed",key))
            self.assertNotIn("packingAdjustment",self.detail(b))
            self.w.sql.execute("UPDATE outbox SET payload=? WHERE id=?",(payload,key))
        self.assertEqual(self.detail(b)["packingAdjustment"],expected)
        self.ack("PACKING")
        accepted=self.detail(b)
        self.assertEqual(accepted["state"],"accepted")
        self.assertEqual(accepted["packingAdjustment"],expected)
        self.assertEqual(len(self.sent),1)
        doc.update({"shippingAdjustment.agreed.reason":"未核准變更"})
        self.assertRaises(si.Review,self.detail,b)
        doc.update({"shippingAdjustment.agreed.reason":a["reason"]})

    def test_no_paper_on_reservation_only(self):
        doc,b=self.start(1623)
        with patch.object(self.w,"process_one",return_value=None):
            self.tick()
        self.assertFalse(self.sent)
        self.assertNotIn("printed",self.detail(b))
        self.assertFalse(list(self.src.glob("*.xml")))
        self.tick()
        self.assertEqual(len(self.sent),1)
        self.ack("WAIT")
        self.assertEqual(len(self.sent),1)

    def test_tampered_file_blocked(self):
        doc,b=self.start(1624)
        process=self.w.process_one
        def change(snap):
            process(snap)
            next(self.src.glob("*.xml")).write_bytes(b"different")
        with patch.object(self.w,"process_one",change):
            self.tick()
        self.assertFalse(self.sent)
        self.assertIn("不符",self.detail(b)["message"])
        self.assertFalse(list(doc.collection("invoiceProofs").stream()))
        self.w.finish(doc.get(),doc.get().get("posInvoice"),"review","simulation")

    def test_stale_reservation_blocked(self):
        doc,b=self.start(1625)
        process=self.w.process_one
        def mismatch(snap):
            process(snap)
            with self.w.sql:
                self.w.sql.execute("UPDATE outbox SET payload=?",(b"mismatch",))
        with patch.object(self.w,"process_one",mismatch):
            self.tick()
        self.assertFalse(self.sent)
        self.assertIn("不一致",self.detail(b)["message"])
        self.w.finish(doc.get(),doc.get().get("posInvoice"),"review","simulation")

    def test_spool_uncertain_no_replay(self):
        @contextmanager
        def uncertain():
            def submit(data):
                self.sent.append(data)
                raise OSError("device")
            yield submit
        self.w.shipping_sync.printer=uncertain
        doc,b=self.start(1626)
        self.tick()
        self.assertEqual(len(self.sent),1)
        self.assertIn("待確認",self.detail(b)["message"])
        self.ack("UNCERTAIN")
        self.tick()
        self.assertEqual(len(self.sent),1)
        self.assertIn("待確認",self.detail(b)["message"])
