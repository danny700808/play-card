"""Explicit simulations only. Never issue, print or read real orders."""
import os
import unittest
import test_shipping_invoice as sim
import shipping_invoice as si
import shipping_core as core


def special(i,site='shopee',paid=False,off=0):
    raw=sim.order(i,site)
    if off:
        raw.update(total_discount=off,total_price=1050-off,total_amount=1050-off,
                   total_amount_include_transaction=1050-off,discount_codes=[dict(amount=off)],
                   discount_applications=[dict(target_type="order",value=off)])
    if paid:
        raw.update(financial_status="paid",total_paid_amount=1050-off,cod_type=0)
    return raw


@unittest.skipUnless(os.environ.get("FIRESTORE_EMULATOR_HOST")=="127.0.0.1:18836","loopback demo only")
class Matching(unittest.TestCase):
    setUp = sim.Pairing.setUp
    tick = sim.Pairing.tick
    ack = sim.Pairing.ack
    event = sim.Pairing.event

    def pick(self,o,company=False):
        self.w.shipping_strict=True
        r=core.normalize_es(o)
        self.orders[r["key"]]=o
        b={k:r[k] for k in ("key","orderNo","channel")}
        b.update(dict(kind="company",buyer="12345675",title="模擬商店") if company else dict(kind="personal"))
        return b

    def select(self,b,actor="demo"):
        return self.w.invoice_desk.handle("select",b,actor)

    def test_only_storefront_uses_bound_token_for_discount_or_prepayment(self):
        for i,(site,paid,off,company) in enumerate((("shopee",False,216,False),("sf",True,0,True),
                ("shopee",True,51,True),("sf",False,0,False),
                ("sf",False,50,False),("shopee",False,75,True),
                ("shopee",True,0,False)),1):
            raw=special(900+i,site,paid,off)
            b=self.pick(raw,company)
            choice=self.select(b)
            if site=="sf" and (paid or off):
                self.assertEqual((choice["review"],choice["amount"],choice["discount"]),(True,1050-off,off))
                self.assertRaises(si.Review,self.w.invoice_desk.choice,core.normalize_es(raw))
                choice=self.select(dict(b,version=choice["version"]))
            self.assertTrue(choice["saved"])
            self.assertFalse(choice.get("review"))
            if site=="shopee":
                expected=not core.normalize_es(raw).get("tracking") and not raw.get("fulfillments")
                self.assertIs(choice["awaitingTracking"],expected)
            else:
                self.assertNotIn("awaitingTracking",choice)
            if site=="shopee" and (paid or off):
                saved=self.w.invoice_desk.choice(core.normalize_es(raw))
                self.assertEqual(saved["basis"],saved["approvedBasis"])
                self.assertEqual(choice["amount"],1050-off)
                self.assertFalse(self.w.invoice_desk.offers)
            self.tick()
            self.assertFalse(list(self.src.glob("*.xml")))
            self.assertEqual(len(self.sent),i-1)
            doc=self.event(raw)
            self.tick()
            d=doc.get().to_dict()
            self.assertEqual(d["total"],1050-off)
            self.assertEqual(sum(k["qty"]*k["unitPrice"] for k in d["items"]),1050-off)
            self.assertEqual(d["posInvoice"]["buyer"],"12345675" if company else si.CONSUMER)
            self.tick()
            self.assertEqual(len(self.sent),i-1)
            self.ack("NET"+str(i))
            self.assertEqual(len(self.sent),i)
            self.assertEqual(self.sent[-1].count(sim.CUT),1)
            if company:
                snap=doc.get()
                self.assertEqual(self.sent[-1],si.original_bytes(self.w,snap,snap.get("posInvoice"),1050-off))
            self.assertRaises(si.Review,self.select,b)
            self.tick()
            self.assertEqual(len(self.sent),i)
            self.assertFalse(list(self.src.glob("*.xml")))

    def test_confirmation_tied_to_selection_manager_and_amount(self):
        raw=special(911,"sf",paid=True,off=100)
        b=self.pick(raw)
        for mismatch in ("manager","buyer","amount"):
            prompt=self.select(b)
            confirm=dict(b,version=prompt["version"])
            if mismatch=="amount":
                raw.update(special(911,"sf",paid=True,off=99))
            if mismatch=="buyer":
                confirm.update(kind="company",buyer="12345675",title="模擬商店")
            self.assertRaises(si.Review,self.select,confirm,"other" if mismatch=="manager" else "demo")
            self.assertRaises(si.Review,self.select,dict(b,version=prompt["version"]))
        doc=self.event(raw)
        self.tick()
        self.assertFalse(doc.get().exists)
        self.assertFalse(self.sent)

    def test_prepaid_shopee_rejects_stale_prompt_mismatch_and_late_change(self):
        raw=special(915,paid=True,off=100)
        b=self.pick(raw)
        self.assertRaises(si.Review,self.select,dict(b,version="review-stale"))
        raw.update(total_paid_amount=949)
        self.assertRaises(si.Review,self.select,b)
        self.assertRaises(si.Review,self.w.invoice_desk.choice,core.normalize_es(raw))
        raw.update(total_paid_amount=950)
        self.assertTrue(self.select(b)["saved"])
        raw.update(special(915,paid=True,off=99))
        doc=self.event(raw)
        self.tick()
        self.assertFalse(doc.get().exists)
        self.assertFalse(self.sent)
        self.assertFalse(list(self.src.glob("*.xml")))

    def test_no_opt_in_no_invoice_and_changed_amount_blocked(self):
        raw=special(914)
        b=self.pick(raw)
        self.assertTrue(self.select(b)["saved"])
        raw.update(special(914,off=25))
        doc=self.event(raw)
        self.tick()
        self.assertFalse(doc.get().exists)
        self.assertFalse(self.sent)
        self.assertFalse(list(self.src.glob("*.xml")))

    def test_carrier_cancellation_and_invalid_subsidy_blocked(self):
        for n,extra in enumerate((dict(carrier_id="/TEST001"),dict(is_cancelled=True),
                dict(platform_subsidy=90),dict(refunds=[{}]),dict(total_credit_used=100),
                dict(total_amount_include_transaction=998),dict(invoice_number="ZZ00000007"))):
            raw=dict(special(930+n,off=20),**extra)
            self.assertRaises(si.Review,self.select,self.pick(raw))
        self.assertFalse(self.sent)

    def test_cod_voucher_and_print_status(self):
        raw=special(912,off=216)
        raw["line_items"][0].update(quantity=1,fulfillable_quantity=1,price=3600,final_line_price=3600)
        raw.update(total_price=3384,total_amount=3384,total_amount_include_transaction=3384,total_shipping_fee=0,
                   discount_codes=[dict(type="amount",code="Shopee",amount="216.0")],
                   discount_applications=[dict(target_type="order",code="Shopee",value_type="amount",value="216.0")])
        b=self.pick(raw)
        desk=self.w.invoice_desk
        def detail():
            return desk.handle("detail",b,"demo")
        first=self.select(b)
        self.assertTrue(first["saved"])
        self.assertFalse(first.get("review"))
        self.assertEqual(first["amount"],3384)
        doc=self.event(raw)
        self.tick()
        self.tick()
        self.assertEqual(detail()["state"],"pending")
        self.assertIn("成功回執",detail()["message"])
        self.assertEqual(doc.get().get("total"),3384)
        self.assertFalse(self.sent)
        self.ack("VOUCHER912")
        self.assertTrue(detail()["printed"])
        self.assertIn("已送至副機",detail()["message"])
        self.tick()
        self.assertEqual(len(self.sent),1)

    def test_cod_inconsistent_voucher_and_late_change_blocked(self):
        raw=special(913,off=99)
        b=self.pick(raw)
        for apps in ([],[dict(target_type="order",value=90)],[dict(target_type="shipping",value=99)]):
            raw["discount_applications"]=apps
            self.assertRaises(si.Review,self.select,b)
        raw.update(special(913,off=99))
        self.assertTrue(self.select(b)["saved"])
        raw.update(special(913,off=98))
        doc=self.event(raw)
        self.tick()
        self.assertFalse(doc.get().exists)
        self.assertFalse(self.sent)

    def test_price_splits_are_exact(self):
        raw=special(960,off=51)
        rows=si.reconcile(raw,core.normalize_es(raw))[2]
        for n in (1,5,99,218,500):
            lines=si.net_lines(rows,n,1050-n)
            self.assertEqual(sum(l["qty"]*l["unitPrice"] for l in lines),1050-n)
            self.assertEqual(sum(l["qty"] for l in lines),3)
    def test_overview_exact_order_shared_allowance_no_second_return(self):
        raw=special(984,'sf',True,50)
        b=self.pick(raw)
        self.select(dict(b,version=self.select(b)["version"]))
        doc=self.event(raw)
        self.tick()
        self.tick()
        self.ack("ORIG984")
        desk=self.w.invoice_desk
        rows=desk.handle("search",dict(query="YZES984"),"demo")["rows"]
        self.assertEqual([r["key"] for r in rows],[b["key"]])
        self.assertFalse(desk.handle("search",dict(query="YZES98"),"demo")["rows"])
        target={k:b[k] for k in ("key","channel","orderNo")}
        info=desk.handle("detail",target,"demo")
        self.assertTrue(info["canReturn"])
        self.assertEqual(info["total"],1000)
        for k in ["SRC","BAK"]:
            (self.src.parent.parent/"G0401"/k).mkdir(exist_ok=True,parents=True)
        def credit(d,qty,refund,ref):
            return dict(target,number=d["number"],revision=d["revision"],quantities=qty,
                       refund=refund,consent=True,reason="退貨",ref=ref,evidence="已確認")
        cmd=credit(info,[1,0],475,"SIM-A")
        desk.handle("return",cmd,"demo")
        self.assertRaises(ValueError,desk.handle,"return",cmd,"demo")
        self.tick()
        self.ack("RET984",kind="G0401")
        updated=desk.handle("detail",target,"demo")
        self.assertEqual(sum(i["value"] for i in updated["items"]),525)
        self.assertRaises(ValueError,desk.handle,"return",cmd,"demo")
        self.assertRaises(ValueError,desk.handle,"return",credit(updated,[1,0],475,"SIM-A"),"demo")
        desk.handle("return",credit(updated,[1,1],525,"SIM-B"),"demo")
        self.tick()
        self.ack("RESTALL984",kind="G0401")
        final=desk.handle("detail",target,"demo")
        self.assertFalse(final["canReturn"])
        self.assertEqual(final["number"],info["number"])
        self.assertEqual(len(self.sent),1)
