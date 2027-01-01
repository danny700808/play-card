"""Shopee invoice edits on the loopback simulator, with a fake receipt and spooler."""
from copy import deepcopy
import os
import unittest
from xml.etree import ElementTree as ET

import test_shipping_review as sr
import shipping_invoice as si
import shipping_core as core


def two_items(n):
    raw = sr.special(n, off=51)
    first = raw["line_items"][0]
    first.update(price=400, final_line_price=800)
    raw["line_items"].append(dict(first, id=2, sku="QB", product_name="測試譜架",
                                  quantity=1, fulfillable_quantity=1, price=200, final_line_price=200))
    return raw


def edit(q, total, **changes):
    items = [{k: line[k] for k in ("id", "name", "qty", "unitPrice")} for line in q["items"]]
    items[0].update(changes)
    return dict(basis=q["basis"], items=items, total=total, confirmed=True, reason="已與買家確認變更")


@unittest.skipUnless(os.environ.get("FIRESTORE_EMULATOR_HOST") == "127.0.0.1:18836", "loopback demo only")
class ShippingEdits(unittest.TestCase):
    setUp = sr.Matching.setUp
    tick = sr.Matching.tick
    ack = sr.Matching.ack
    event = sr.Matching.event
    pick = sr.Matching.pick
    select = sr.Matching.select

    def quote(self, b, actor="demo", uid=None):
        identity = {k: b[k] for k in ("key", "orderNo", "channel")}
        return self.w.invoice_desk.handle("quote", identity, actor, uid)

    def no_dispatch(self):
        self.assertFalse(self.w.sql.execute("SELECT 1 FROM outbox").fetchone())
        self.assertFalse(list(self.src.glob("*.xml")))
        self.assertFalse(self.sent)

    def issue(self, raw, quote, adjustment, buyer=si.CONSUMER):
        self.no_dispatch()
        doc = self.event(raw)
        self.tick()
        sale = doc.get().to_dict()
        total = adjustment["total"]
        self.assertEqual(sale["total"], total)
        self.assertEqual(sum(i["qty"] * i["unitPrice"] for i in sale["items"]), total)
        audit = sale["shippingAdjustment"]
        self.assertEqual(audit["original"], quote)
        self.assertEqual(audit["agreed"], adjustment)
        self.assertEqual(audit["difference"], total - quote["amount"])
        self.tick()
        self.assertFalse(self.sent)
        files = list(self.src.glob("*.xml"))
        self.assertEqual(len(files), 1)
        invoice = ET.parse(files[0])
        self.assertEqual(invoice.findtext("./{*}Amount/{*}TotalAmount"), str(total))
        self.assertEqual(invoice.findtext("./{*}Main/{*}Buyer/{*}Identifier"), buyer)
        lines = invoice.findall("./{*}Details/{*}ProductItem")
        self.assertEqual([line.findtext("{*}Description") for line in lines],
                         [line["name"] for line in sale["items"]])
        tax = int(invoice.findtext("./{*}Amount/{*}TaxAmount"))
        self.assertEqual(sum(int(line.findtext("{*}Amount")) for line in lines) + tax, total)
        self.ack("EDIT" + str(raw["id"]))
        self.assertEqual(doc.get().get("posInvoice")["state"], "accepted")
        self.tick()
        self.assertEqual(len(self.sent), 1)
        self.assertFalse(list(self.src.glob("*.xml")))
        return sale

    def test_shortage_keeps_full_discount_and_freight_once(self):
        raw = two_items(1500)
        original = deepcopy(raw)
        b = self.pick(raw)
        q = self.quote(b)
        self.assertEqual(set(q), {"basis", "amount", "discount", "freight", "items"})
        self.assertRegex(q["basis"], r"^[0-9a-f]{64}$")
        self.assertEqual((q["amount"], q["discount"], q["freight"]), (999, 51, 50))
        self.assertEqual(q["items"], [
            dict(id="1", sku="QA", name="測試琴弦", qty=2, unitPrice=400),
            dict(id="2", sku="QB", name="測試譜架", qty=1, unitPrice=200)])
        self.assertRaises(si.Review, self.w.invoice_desk.choice, core.normalize_es(raw))
        a = edit(q, 799)
        a["items"][1]["qty"] = 0
        saved = self.select(dict(b, adjustment=a))
        self.assertEqual((saved["saved"], saved["amount"], saved["invoiceTotal"]), (True, 999, 799))
        self.assertFalse(saved.get("review"))
        sale = self.issue(raw, q, a)
        self.assertEqual([(i["name"], i["qty"], i["unitPrice"]) for i in sale["items"]],
                         [("測試琴弦", 1, 374), ("測試琴弦", 1, 375), ("運費", 1, 50)])
        self.assertEqual(raw, original)
        self.assertRaises(si.Review, self.quote, b)
        self.assertRaises(si.Review, self.select, dict(b, adjustment=a))
        self.event(raw)
        self.tick()
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.w.sql.execute("SELECT count(*) FROM outbox").fetchone()[0], 1)

    def test_company_price_and_description_change(self):
        raw = sr.special(1501)
        b = self.pick(raw, company=True)
        q = self.quote(b)
        a = edit(q, 950, name="電吉他弦", unitPrice=450)
        result = self.select(dict(b, adjustment=a))
        self.assertEqual((result["amount"], result["invoiceTotal"]), (1050, 950))
        sale = self.issue(raw, q, a, b["buyer"])
        self.assertEqual(sale["posInvoice"]["buyerName"], b["title"])
        self.assertEqual(sale["items"][0], dict(lineId="1", name="電吉他弦", qty=2, unitPrice=450, lineTotal=900))

    def test_prepaid_saves_once_and_is_bound_to_the_exact_agreement(self):
        raw = sr.special(1502, paid=True, off=25)
        b = self.pick(raw)
        q = self.quote(b)
        a = edit(q, 525, qty=1)
        cmd = dict(b, adjustment=a)
        self.assertRaises(si.Review, self.select, dict(cmd, adjustment=dict(a, confirmed=False)))
        self.assertRaises(si.Review, self.select, cmd, "other")
        self.assertRaises(si.Review, self.w.invoice_desk.choice, core.normalize_es(raw))
        first = self.select(cmd)
        self.assertEqual((first["saved"], first["amount"], first["invoiceTotal"]), (True, 1025, 525))
        self.assertFalse(first.get("review"))
        self.assertFalse(self.w.invoice_desk.offers)
        altered = dict(cmd, adjustment=dict(a, reason="改成其他原因"))
        self.assertRaises(si.Review, self.select, altered)
        self.assertEqual(self.w.invoice_desk.choice(core.normalize_es(raw))["adjustment"], a)
        self.issue(raw, q, a)

    def test_reject_spoofed_identity_and_invalid_agreement(self):
        raw = two_items(1503)
        b = self.pick(raw)
        q = self.quote(b)
        a = edit(q, 599, qty=1)
        cmd = dict(b, adjustment=a)
        self.assertNotEqual(q["basis"], self.quote(b, uid="other")["basis"])
        self.assertRaises(si.Review, self.select, cmd, "other")
        self.assertRaises(si.Review, self.w.invoice_desk.handle, "select", cmd, "demo", "other")
        first, second = a["items"]
        for forged in (
                dict(a, basis="0"*64), dict(a, confirmed=1), dict(a, reason=" "),
                dict(a, reason="多"*81), dict(a, total=600), dict(a, total=599.0),
                dict(a, freight=0), dict(a, discount=0), edit(q, 999),
                dict(a, items=[first]), dict(a, items=[first, first]), dict(a, items=[second, first]),
                dict(a, items=[dict(first, qty=0), dict(second, qty=0)], total=1),
                dict(a, items=[first, dict(second, qty=0, unitPrice=100)], total=399),
                dict(a, items=[dict(first, qty=3), second], total=1399),
                *[dict(a, items=[dict(first, **patch), second]) for patch in (
                    dict(qty=True), dict(qty=-1), dict(qty=1.0), dict(unitPrice=400.0), dict(unitPrice=0),
                    dict(name=""), dict(name="字"*101), dict(name="甲\n乙"), dict(id="99"), dict(sku="QA"))]):
            with self.subTest(forged=forged):
                self.assertRaises(si.Review, self.select, dict(b, adjustment=forged))
        web = self.pick(sr.special(1504, site="sf"))
        self.assertRaises(si.Review, self.quote, web)
        self.assertRaises(si.Review, self.select, dict(web, adjustment=a))
        self.assertRaises(si.Review, self.w.invoice_desk.choice, core.normalize_es(raw))
        self.no_dispatch()

    def test_source_change_before_selection_or_after_label_stops_issue(self):
        raw = sr.special(1505, off=25)
        b = self.pick(raw)
        cmd = dict(b, adjustment=edit(self.quote(b), 525, qty=1))
        raw["line_items"][0]["sku"] = "QB"
        self.assertRaises(si.Review, self.select, cmd)
        raw["line_items"][0]["sku"] = "QA"
        self.assertTrue(self.select(cmd)["saved"])
        doc = self.event(raw)
        raw.update(sr.special(1505, off=24))
        self.tick()
        self.assertFalse(doc.get().exists)
        self.no_dispatch()

    def test_recheck_source_and_audit_before_number_reservation(self):
        raw = sr.special(1506)
        b = self.pick(raw)
        self.select(dict(b, adjustment=edit(self.quote(b), 550, qty=1)))
        doc = self.event(raw)
        self.tick()
        sale = doc.get().to_dict()
        self.w.shipping_sync.before_issue(sale)
        forged = deepcopy(sale)
        forged["shippingAdjustment"]["agreed"]["reason"] = "擅改協議"
        self.assertRaises(si.Review, self.w.shipping_sync.before_issue, forged)
        raw["line_items"][0]["id"] = 777
        self.assertRaises(si.Review, self.w.shipping_sync.before_issue, sale)
        self.tick()
        self.no_dispatch()
