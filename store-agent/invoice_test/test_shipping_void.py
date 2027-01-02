"""No network, printers, credentials, or persisted records. Exercise the manager queue with in-memory snapshots."""
import unittest
from copy import deepcopy
from datetime import datetime
from unittest.mock import Mock

import manual
from shipping_invoice import TZ, Review, doc_id
from shipping_invoice_desk import InvoiceDesk
from store_void import validate_manual


class ShippingVoid(unittest.TestCase):
    def setUp(self):
        self.desk = InvoiceDesk.__new__(InvoiceDesk)
        self.w = self.desk.w = Mock()
        self.w.status.get.return_value.to_dict.return_value = dict(manualVoidProtocol=1,manualVoidUntil=4102444800000)
        self.w.sql.execute.return_value.fetchone.return_value = ("submitted","")
        self.desk.docs = Mock()
        self.doc = self.desk.docs.document.return_value
        self.log = self.doc.collection.return_value.document.return_value.get.return_value
        self.log.exists = True
        self.log.to_dict.return_value = {"delivery":"submitted"}
        self.desk.search = Mock(side_effect=lambda query,**opts:[self.ref])
        self.doc.get.side_effect = self.snapshot
        self.w.anchor.return_value.get.return_value.to_dict.side_effect = lambda: self.guard
        self.w.db.write_option.side_effect = lambda last_update_time:last_update_time
        self.doc.update.side_effect = self.record
        self.seed(False)

    def seed(self,replacement):
        ref = "#33" if replacement else "271200XY000041"
        self.ref = dict(key="EasyStore:312",channel="官網" if replacement else "蝦皮",orderNo=ref)
        date = datetime.now(TZ).strftime("%Y%m%d")
        first = dict(action="issue",code="00000",receipt="A.ProcessResult",date=date,number="ZZ00000001")
        history = [first]
        if replacement:
            change = dict(sourceRef=ref,kind="buyer",revision=1,number=first["number"],date=date,originalTotal=360,
                          newBuyer="12345675",newBuyerName="公司甲",reason="統編更正",operator="經辦人",evidence="測試",
                          at=datetime.now(TZ).isoformat(),paperRecovered=True,neverDelivered=False,queueClear=False,
                          consent=True,unreported=True)
            history += [dict(first,action="cancel",receipt="B.ProcessResult",change=change),
                        dict(first,action="reissue",receipt="C.ProcessResult",number="ZZ00000002")]
        number = history[-1]["number"]
        self.job = dict(history=history,number=number,date=date,revision=len(history),action=history[-1]["action"],
                        environment="production",state="accepted",buyer="12345675" if replacement else "0000000000",
                        buyerName="公司甲" if replacement else "",carrier="",donation="")
        self.sale = dict(source="manual",sourceRef=ref,orderKey=doc_id(ref),shippingOrigin=self.ref["key"],
                         requestId="eec7bb60-63a6-4301-8d8a-9679ad5f2b02",operator="出貨",method=0,
                         items=[dict(lineId="1",name="商品",qty=2,unitPrice=180,lineTotal=360)],
                         total=360,posInvoice=self.job,invoicePending=False)
        self.guard = dict(shippingOrigin=self.ref["key"],accepted=manual.seal(self.sale,self.job))
        self.command = dict(self.ref,number=number,revision=len(history),total=360,reason="誤開發票",confirm=True,
                            paperCollected=True)

    def snapshot(self):
        snap = Mock(exists=True,id=doc_id(self.ref["orderNo"]),update_time="version1")
        snap.to_dict.return_value = deepcopy(self.sale)
        return snap

    def record(self,update,option):
        self.assertEqual(option,"version1")
        self.assertEqual(set(update),{"posVoidPending","invoicePending","posInvoice"})
        self.sale.update(update)

    def detail(self):
        return self.desk.handle("detail",self.ref,"經辦人","manager")

    def submit(self,**patch):
        return self.desk.handle("voidOnly",dict(self.command,**patch),"經辦人","manager")

    def test_issue_and_replacement_void_only_never_correct_refund_or_print(self):
        for replacement in (False,True):
            self.seed(replacement)
            self.doc.update.reset_mock()
            self.assertTrue(self.detail()["canVoid"])
            self.submit()
            self.assertTrue(self.sale["posVoidPending"])
            self.assertFalse(self.sale["invoicePending"])
            j = self.sale["posInvoice"]
            self.assertEqual(validate_manual(self.sale["orderKey"],self.sale),j)
            self.assertEqual(j,dict(self.job,action="voidOnly",state="pending",revision=self.job["revision"]+1,
                voidProtocol=1,voidConfirmed=True,cancelSale=False,stockChoices=[],voidBy="經辦人",
                reason="誤開發票",paperCollected=True))
            self.assertEqual(self.detail()["state"],"pending")
            for status in ("failed","review"):
                j["state"]=status
                self.assertEqual(self.detail()["state"],status)
            j["state"]="voided"
            j["history"].append(dict(j["history"][-1],action="voidOnly",receipt="D.ProcessResult"))
            self.sale["posVoidPending"]=False
            self.assertEqual(self.detail()["state"],"review")
            self.guard=dict(shippingOrigin=self.ref["key"],voided=manual.seal(self.sale,j))
            self.assertEqual(self.detail()["state"],"voided")
            for act in ("voidOnly","correct","reprint","retry","return"):
                with self.assertRaises(Review):
                    self.desk.handle(act,self.command,"經辦人","manager")
            self.doc.update.assert_called_once()

    def test_reject_stale_or_unconfirmed_commands_and_unavailable_host(self):
        for patch in (dict(number="ZZ00000008"),dict(revision=3),dict(reason="未知"),dict(confirm=False),
                      dict(paperCollected=False),dict(total=361),dict(key="EasyStore:777")):
            with self.assertRaises(Review):
                self.submit(**patch)
        with self.assertRaises(Review):
            self.desk.handle("voidOnly",self.command,"包貨","packing-123")
        self.w.status.get.return_value.to_dict.return_value["manualVoidUntil"]=0
        self.assertTrue(self.detail()["voidOffline"])
        with self.assertRaises(Review):
            self.submit()
        self.doc.update.assert_not_called()

    def test_no_new_void_after_allowance_correction_in_progress_or_unresolved_print(self):
        for patch in (dict(change={}),dict(newBuyer="12345675"),dict(allowanceNumber="X"),dict(reported=True)):
            self.seed(False)
            self.job.update(patch)
            self.assertFalse(self.detail()["canVoid"])
            with self.assertRaises(Review):
                self.submit()
        self.seed(False)
        self.log.to_dict.return_value["delivery"]="uncertain"
        self.assertFalse(self.detail()["canVoid"])
        with self.assertRaises(Review):
            self.submit()
        self.log.to_dict.return_value["delivery"]="submitted"
        self.job.update(action="allowance",revision=2)
        self.job["history"].append(dict(self.job["history"][0],action="allowance",change={"lines":[]}))
        self.guard["accepted"]=manual.seal(self.sale,self.job)
        self.assertFalse(self.detail()["canVoid"])
        with self.assertRaises(Review):
            self.submit(revision=2)
        self.doc.update.assert_not_called()
