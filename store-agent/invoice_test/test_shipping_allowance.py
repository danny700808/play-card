"""In-memory allowance checks. No accounts, orders, network, database or printer."""
from copy import deepcopy
from datetime import datetime
import unittest
from xml.etree import ElementTree as ET

import manual
import worker
from shipping_invoice_desk import remaining, returned, Review, TZ


class DeskAllowanceTest(unittest.TestCase):
    def setUp(self):
        self.sale = dict(source="manual", orderKey="manual-ref-%2345", sourceRef="#45", method=0,
                         operator="模擬櫃台", requestId="eec7bb60-63a6-4301-8d8a-9679ad5f2b02",
                         shippingOrigin="EasyStore:45", invoicePending=False, total=5000,
                         items=[dict(lineId="1",name="練習琴",qty=1,unitPrice=5000,lineTotal=5000)])
        h = dict(action="issue",number="ZZ00000001",date="20270101",code="00000",receipt="DEMO")
        self.sale["posInvoice"] = dict(state="accepted",action="issue",environment="production",
                buyer=worker.CONSUMER,buyerName="",donation="",carrier="",revision=1,history=[h],
                number=h["number"],date=h["date"])

    def submit(self, **kw):
        b = dict(quantities=[0],discounts=[1000],refund=1000,consent=True,
                 reason="退差價",ref="R-1",evidence="模擬同意")
        b.update(kw)
        sale = self.sale
        before = deepcopy(sale)
        guarded = {"accepted":manual.seal(sale,sale["posInvoice"])}
        update = returned(sale,b,"模擬經辦")
        self.assertEqual(sale,before)
        self.assertEqual(set(update),{"invoicePending","posInvoice"})
        manual.validate(sale["orderKey"],dict(sale,**update),guarded)
        job = update["posInvoice"]
        self.assertEqual(job["number"],"ZZ00000001")
        h = dict(action="allowance",number="A"+str(job["revision"]).zfill(15),change=job["change"],
                 date="20270102",code="00000",receipt="DEMO")
        self.sale["posInvoice"] = dict(job,state="accepted",history=[*job["history"],h])
        return job

    def test_discount_and_remaining_full_return(self):
        job = self.submit(printSlip=True)
        self.assertEqual(job["change"]["kind"],"price")
        self.assertIs(job["change"]["printSlip"],True)
        self.assertEqual(job["items"][0]["returnedQty"],0)
        self.assertEqual(remaining(self.sale),[dict(name="練習琴",qty=1,value=4000)])
        seller = dict(Identifier="12345675",Name="模擬樂器行",Address="模擬地址",
                      PersonInCharge="測試員",TelephoneNumber="0200000001")
        xml = worker.xml_for(self.sale,job,"A000000000000001",datetime.now(TZ),seller,allowance_buyer="1234")
        root = ET.fromstring(xml)
        self.assertEqual(root.findtext(".//{*}OriginalInvoiceNumber"),"ZZ00000001")
        self.assertEqual(sum(int(root.findtext("./{*}Amount/{*}"+k)) for k in ("TotalAmount","TaxAmount")),1000)
        with self.assertRaises(ValueError):
            self.submit()  # same reference
        with self.assertRaises(Review):
            self.submit(ref="R-2",discounts=[4001],refund=4001)
        with self.assertRaises(Review):
            self.submit(ref="R-2",quantities=[1],discounts=[0],refund=5000)
        final = self.submit(ref="R-2",quantities=[1],discounts=[0],refund=4000)
        self.assertNotIn("printSlip",final["change"])
        self.assertEqual(remaining(self.sale),[dict(name="練習琴",qty=0,value=0)])

    def test_mixed_and_later_return_rounding(self):
        self.sale["items"] = [
            dict(lineId="1",name="琴弦",qty=2,unitPrice=2000,lineTotal=4000),
            dict(lineId="2",name="琴袋",qty=1,unitPrice=1000,lineTotal=1000)]
        job=self.submit(quantities=[0,1],discounts=[501,0],refund=1501)
        self.assertEqual(job["change"]["kind"],"mixed")
        self.assertEqual([i["returnedQty"] for i in job["items"]],[0,1])
        self.assertEqual(remaining(self.sale)[0],dict(name="琴弦",qty=2,value=3499))
        self.submit(ref="R-2",quantities=[1,0],discounts=[0,0],refund=1750)
        self.assertEqual(remaining(self.sale)[0],dict(name="琴弦",qty=1,value=1749))
        self.submit(ref="R-3",quantities=[1,0],discounts=[0,0],refund=1749)
        self.assertEqual(sum(i["value"] for i in remaining(self.sale)),0)

    def test_legacy_quantity_only(self):
        job = returned(self.sale,dict(quantities=[1],refund=5000,consent=True,
                   reason="退貨",ref="R-Q",evidence="已同意"),"模擬")["posInvoice"]
        self.assertEqual(job["change"]["kind"],"return")
        self.assertEqual(job["items"][0]["returnedQty"],1)

    def test_bad_requests_blocked(self):
        for bad in [dict(consent=1),dict(printSlip=1),dict(refund=1000.0),dict(refund=1),
                    dict(discounts=[True]),dict(discounts=[]),dict(discounts=[1000,0]),
                    dict(discounts=[0]),dict(discounts=[1.5]),dict(discounts=[-1]),
                    dict(discounts=[5001],refund=5001),dict(quantities=None),
                    dict(quantities=[True]),dict(quantities=[1]),dict(quantities=[-1])]:
            with self.subTest(bad=bad),self.assertRaises(Review):
                self.submit(**bad)
