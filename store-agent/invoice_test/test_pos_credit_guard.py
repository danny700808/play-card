"""Exercise isolated POS original and allowance data. Never reserve or transmit."""
from copy import deepcopy
from datetime import datetime
import unittest

from pos_credit_guard import validate
import worker


SELLER = dict(Identifier="12345675", Name="模擬樂器行", Address="模擬地址",
              PersonInCharge="測試員", TelephoneNumber="0200000001")


def original(company=False, qty=1, amounts=(5000,), total=None):
    number, date = "ZZ00000001", "20270101"
    h = dict(action="issue", number=number, date=date, code="00000", receipt="fixture")
    job = dict(action="issue", state="accepted", revision=1, environment="production",
               number=number, date=date, history=[h], buyer="12345675" if company else worker.CONSUMER,
               buyerName="模擬公司" if company else "", carrier="", donation="")
    items = [dict(name="練習琴"+str(i), sku="A"+str(i), productId="p"+str(i), qty=qty, lineTotal=n)
             for i, n in enumerate(amounts)]
    sale = dict(invoicePending=True, posInvoice=job, items=items, total=total or sum(amounts),
                returnedAmount=0, returnRevision=0)
    return sale, worker.xml_for(sale, job, number, datetime(2027,1,1), SELLER)


def line(sale, amount, index=0, returned=0, affected=None):
    item = sale["items"][index]
    return dict(name=item["name"], productId=item["productId"], sku=item["sku"], lineId=str(index+1),
                qty=affected or returned or item["qty"], returnedQty=returned, lineAmount=amount)


def request(sale, *lines, kind="price"):
    inv = sale["posInvoice"]
    total = sum(i["lineAmount"] for i in lines)
    change = dict(kind=kind, ref="R-"+str(inv["revision"]), revision=inv["revision"],
                  number=inv["number"], date=inv["date"], reason="協議調整", evidence="測試同意紀錄",
                  operator="模擬經辦", at="2027-01-02T01:02:03Z", refund=total, lines=list(lines), printSlip=False)
    sale["returnedAmount"] += total
    sale["returnRevision"] += 1
    inv.update(action="allowance", state="pending", items=deepcopy(list(lines)), revision=inv["revision"]+1,
               change=change, refund=total, returnId=change["ref"])
    return inv


def accept(job):
    job["history"].append(dict(action="allowance", number="A"+str(job["revision"]).zfill(15),
                              code="00000", receipt="simulated", change=deepcopy(job["change"])))


class PosCreditGuard(unittest.TestCase):
    def test_discount_then_whole_return(self):
        for company in (False, True):
            sale, xml = original(company)
            job = request(sale, line(sale,1000))
            job["change"]["printSlip"] = True
            before = deepcopy(sale)
            self.assertIsNone(validate(sale,job,xml))
            self.assertEqual(sale,before)
            accept(job)
            stale = deepcopy(sale)
            wrong = request(stale, line(stale,5000,returned=1),kind="return")
            with self.assertRaises(ValueError):
                validate(stale,wrong,xml)
            job = request(sale, line(sale,4000,returned=1),kind="return")
            validate(sale,job,xml)

    def test_mixed_after_cart_discount_and_followup_rounding(self):
        for company in (False, True):
            sale, xml = original(company,qty=2,amounts=(4000,1000),total=4750)
            job = request(sale, line(sale,501), line(sale,475,index=1,returned=1),kind="mixed")
            validate(sale,job,xml)
            accept(job)
            job = request(sale,line(sale,1650,returned=1),kind="return")
            validate(sale,job,xml)
            accept(job)
            job = request(sale,line(sale,1649,returned=1),kind="return")
            validate(sale,job,xml)

    def test_reissued_pos_uses_same_correction_revision(self):
        sale, xml = original()
        inv = sale["posInvoice"]
        first = dict(inv["history"][0],number="ZZ00000002")
        inv.update(revision=2,history=[first,dict(first,action="cancel"),dict(inv["history"][0],action="reissue")])
        validate(sale,request(sale,line(sale,123)),xml)
        inv["history"][1]["number"] = inv["number"]
        with self.assertRaises(ValueError):
            validate(sale,inv,xml)

    def test_reject_malformed_and_inconsistent_transaction(self):
        for change in [dict(reason=""),dict(operator=" "),dict(evidence=None),dict(printSlip=1),
                       dict(printSlip="true"),dict(number="ZZ99999999"),dict(date="20261103"),
                       dict(revision=True),dict(ref="wrong"),dict(kind="mixed"),dict(refund=998)]:
            sale,xml=original()
            job=request(sale,line(sale,1000))
            job["change"].update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                validate(sale,job,xml)
        for data in [dict(invoicePending=False),dict(source="manual"),dict(returnedAmount=800),
                     dict(status="voided"),dict(total=5001),dict(returnRevision=2)]:
            sale,xml=original()
            job=request(sale,line(sale,1000))
            sale.update(data)
            with self.subTest(data=data), self.assertRaises(ValueError):
                validate(sale,job,xml)
        sale,xml=original()
        job=request(sale,line(sale,1000))
        for bad in [b"",xml.replace(b"5000",b"4000"),xml.replace(b"ZZ00000001",b"ZZ00000002")]:
            with self.assertRaises(ValueError):
                validate(sale,job,bad)
        job["items"][0]["qty"]=True
        with self.assertRaises(ValueError):
            validate(sale,job,xml)

    def test_reject_inventory_or_line_manipulation(self):
        for edit in [dict(lineId="2"),dict(qty=2),dict(restockQty=1),dict(disposition="restock"),
                     dict(productId="p1"),dict(name="不同品項"),dict(sku="OTHER"),
                     dict(returnedQty=True),dict(returnedQty=1),dict(lineAmount=-1)]:
            sale,xml=original()
            job=request(sale,dict(line(sale,50),**edit))
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                validate(sale,job,xml)
        sale,xml=original()
        job=request(sale,line(sale,100),line(sale,50))
        with self.assertRaises(ValueError):
            validate(sale,job,xml)

    def test_legacy_history_no_guessing_and_duplicate_references(self):
        sale,xml=original(qty=2,amounts=(5000,),total=4000)
        job=request(sale,line(sale,2000,returned=1),kind="return")
        accept(job)
        old=job["history"][-1]["change"]
        old.pop("revision")
        old.pop("printSlip")
        old["lines"]=[dict(productId="p0",qty=1,lineAmount=2500)]
        job=request(sale,line(sale,2000,returned=1),kind="return")
        validate(sale,job,xml)
        old["lines"]=[dict(name="練習琴0",qty=1,lineAmount=2500)]
        validate(sale,job,xml)
        for patch in [dict(ref=job["returnId"]),dict(lines=[]),dict(lines=[dict(productId="unknown",qty=1,lineAmount=2500)])]:
            stale=deepcopy(sale)
            stale["posInvoice"]["history"][-1]["change"].update(patch)
            with self.assertRaises(ValueError):
                validate(stale,stale["posInvoice"],xml)
        old.pop("lines")
        with self.assertRaises(ValueError):
            validate(sale,job,xml)

    def test_reject_ambiguous_legacy_and_overdraw_per_item(self):
        sale,xml=original(qty=2,amounts=(3000,2000))
        job=request(sale,line(sale,500))
        accept(job)
        stale=deepcopy(sale)
        over=request(stale,line(stale,2501))
        with self.assertRaises(ValueError):
            validate(stale,over,xml)
        sale["items"][1]["name"]=sale["items"][0]["name"]
        xml=worker.xml_for(sale,dict(job,action="issue"),job["number"],datetime(2027,1,1),SELLER)
        old=job["history"][-1]["change"]["lines"][0]
        for key in ("productId","sku","lineId"):
            old.pop(key)
        job=request(sale,line(sale,50,index=1))
        with self.assertRaises(ValueError):
            validate(sale,job,xml)
