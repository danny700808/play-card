"""Isolated shipping B2C-to-B2B correction and return tests. No real files or printers."""
from copy import deepcopy
from datetime import datetime, timedelta
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from xml.etree import ElementTree as ET

from google.cloud import firestore
import manual
from production import ProductionWorker
from shipping_correction import correction_request, TZ
from test_manual import make_sale, credit

CHANGE = dict(buyer="04595257",title="模擬企業社",reason="改列買方統編",operator="模擬經辦",
              consent=True,unreported=True,paper_recovered=True,evidence="測試訂單同意紀錄")
NOW = datetime(2026,12,25,13,tzinfo=TZ)


def issued():
    sale = dict(make_sale(),sourceRef="#9912",orderKey="manual-ref-%239912",invoicePending=False)
    job = sale["posInvoice"]
    job.update(state="accepted",buyerName="",number="ZZ00001234",date="20261221")
    job["history"].append(dict(action="issue",number=job["number"],date=job["date"],code="00000",receipt="demo"))
    return sale


class CorrectionGuards(unittest.TestCase):
    def test_operator_checks(self):
        for changes in [dict(paper_recovered=False),dict(paper_recovered=False,never_delivered=True),
                        dict(never_delivered=True,queue_clear=True),dict(consent=False),dict(unreported=False),
                        dict(evidence=" "),dict(operator=""),dict(buyer="0000000000"),dict(buyer="00000000"),
                        dict(title=""),dict(reason="a"*21)]:
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                correction_request(issued(),now=NOW,**dict(CHANGE,**changes))
        correction_request(issued(),now=NOW,**dict(CHANGE,paper_recovered=False,never_delivered=True,queue_clear=True))

    def test_stale_or_ineligible(self):
        for changes in [dict(revision=2),dict(action="allowance"),dict(carrier="/TEST001"),dict(donation="1234"),
                        dict(buyer="12345675"),dict(reported=True),dict(state="pending"),dict(history=[])]:
            sale=issued()
            sale["posInvoice"].update(changes)
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                correction_request(sale,now=NOW,**CHANGE)
        for changes in [dict(sourceRef="NOT-SHOPEE"),dict(total=800),dict(shippingOrigin="MOMO:123"),
                        dict(invoicePending=True),dict(returnedAmount=50)]:
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                correction_request(dict(issued(),**changes),now=NOW,**CHANGE)
        for now in (NOW+timedelta(days=10),NOW-timedelta(days=6)):
            with self.assertRaises(ValueError):
                correction_request(issued(),now=now,**CHANGE)

    def test_anchor_and_cancel_receipt_integrity(self):
        sale=issued()
        anchor={"accepted":manual.seal(sale,sale["posInvoice"])}
        sale.update(correction_request(sale,now=NOW,**CHANGE))
        manual.validate(sale["orderKey"],sale,anchor)
        for field,value in [("newBuyerName","不同公司"),("reason","另一種原因"),("revision",3)]:
            changed=deepcopy(sale)
            changed["posInvoice"][field]=value
            with self.assertRaises(ValueError):
                manual.validate(sale["orderKey"],changed,anchor)
        changed=deepcopy(sale)
        changed["items"][0]["name"]="不同產品"
        with self.assertRaises(ValueError):
            manual.validate(sale["orderKey"],changed,anchor)
        j=sale["posInvoice"]
        j.update(action="reissue",revision=3)
        j["history"].append(dict(action="cancel",number=j["number"],date="20261225",code="00000",
                                 receipt="simulated",change=deepcopy(j["change"])))
        with self.assertRaises(ValueError):
            manual.validate(sale["orderKey"],sale,anchor)
        cancelled={"cancelled":manual.command(sale)}
        manual.validate(sale["orderKey"],sale,cancelled)
        j["newBuyerName"]=j["change"]["newBuyerName"]=j["history"][1]["change"]["newBuyerName"]="偽造更正"
        with self.assertRaises(ValueError):
            manual.validate(sale["orderKey"],sale,cancelled)


@unittest.skipUnless(os.environ.get("FIRESTORE_EMULATOR_HOST") in ("127.0.0.1:18836","127.0.0.1:18849"),
                     "requires isolated loopback emulator")
class CorrectionPairing(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.w = w = ProductionWorker.__new__(ProductionWorker)
        w.db=firestore.Client(project="demo-other-invoices")
        self.addCleanup(w.db.close)
        w.root=w.data=Path(tmp.name)
        w.station="simulation"
        w.seller=dict(Identifier="12345675", Name="測試商店", Address="測試地址",
                      PersonInCharge="測試員", TelephoneNumber="0200000001")
        w.proof_config=dict(thermalProfile="Q90EC",qrKeyHex="0"*32,businessFormat="25")
        w.status=w.db.collection("opsSettings").document("correctionsTest")
        w.manual_enabled=True
        now=datetime.now(TZ)
        w.period=f"{now.year:04}{(now.month+1)//2:02}"
        w.first,w.last,w.prefix=401,460,"ZZ"
        w.ranges=(("ZZ",401,460),)
        w.sequence=w.db.collection("posInvoiceSequences").document("demo-corrections")
        w.sql=sqlite3.connect(":memory:")
        self.addCleanup(w.sql.close)
        w.sql.execute("CREATE TABLE outbox(id TEXT PRIMARY KEY,kind TEXT,number TEXT,date TEXT,payload BLOB,dispatched INTEGER DEFAULT 0)")
        w.assert_environment=lambda:self.assertEqual(w.root,Path(tmp.name))
        for kind in ["F0401","F0501","G0401"]:
            (w.root/"UpCast/B2SSTORAGE"/kind/"SRC").mkdir(parents=True)
        ref="261211QATEST01" if self._testMethodName=="test_correction_then_return" else "261211QATEST02"
        self.doc=w.status.collection("manualInvoices").document("manual-ref-"+ref)
        self.doc.create(dict(make_sale(),sourceRef=ref,orderKey=self.doc.id))
        self.original=self.ack("F0401")
        self.doc.update(correction_request(self.doc.get().to_dict(),**CHANGE))
        with self.assertRaisesRegex(ValueError,"尚未啟用"):
            w.process(self.doc.get())
        w.buyer_corrections_enabled=True

    def ack(self,kind,code="00000"):
        self.w.process(self.doc.get())
        self.w.process(self.doc.get())
        paths=list((self.w.root/"UpCast/B2SSTORAGE").glob("*/SRC/*.xml"))
        self.assertEqual(len(paths),1)
        path=paths[0]
        self.assertEqual(path.parent.parent.name,kind)
        token="FAKE"+str(self.doc.get().get("posInvoice.revision"))
        name=f"{path.name}_12345675_batch_v41-{kind}-local_{token}_1"
        payload=path.read_bytes()
        for root in ("Pack","SendFile"):
            f=self.w.root/root/"B2SSTORAGE/BAK"/name
            f.parent.mkdir(parents=True,exist_ok=True)
            f.write_bytes(payload)
        receipt=self.w.root/"Unpack/BAK/ProcessResult"/(token+".ProcessResult")
        receipt.parent.mkdir(parents=True,exist_ok=True)
        receipt.write_text(f"<R><Code>{code}</Code><MessageType>{kind}</MessageType><Id>{token}</Id><Parameter0>1</Parameter0></R>")
        path.unlink()
        self.w.process(self.doc.get())
        return ET.fromstring(payload)

    def test_correction_then_return(self):
        first=self.original.findtext(".//{*}InvoiceNumber")
        old_cursor=self.w.sequence.get().get("next")
        cancel=self.ack("F0501")
        self.assertEqual(cancel.findtext(".//{*}CancelInvoiceNumber"),first)
        self.assertEqual(cancel.findtext(".//{*}BuyerId"),"0000000000")
        self.assertEqual(self.w.sequence.get().get("next"),old_cursor)
        pending=self.doc.get().get("posInvoice")
        self.assertEqual((pending["action"],pending["revision"],pending["state"]),("reissue",3,"pending"))
        self.assertNotIn("printFormats",pending)
        invoice=self.ack("F0401")
        new=self.doc.get().get("posInvoice")
        self.assertEqual(new["state"],"accepted")
        self.assertNotEqual(new["number"],first)
        self.assertEqual(invoice.findtext(".//{*}Buyer/{*}Identifier"),CHANGE["buyer"])
        self.assertEqual(invoice.findtext(".//{*}Buyer/{*}Name"),CHANGE["title"])
        self.assertEqual(invoice.findtext(".//{*}TotalAmount"),"950")
        self.assertEqual([e["action"] for e in new["history"]],["issue","cancel","reissue"])
        self.doc.update({"posInvoice":credit(new),"invoicePending":True})
        allowance=self.ack("G0401")
        self.assertEqual(allowance.findtext(".//{*}OriginalInvoiceNumber"),new["number"])
        self.assertEqual(allowance.findtext(".//{*}Buyer/{*}Identifier"),CHANGE["buyer"])
        self.assertEqual(self.doc.get().get("posInvoice.state"),"accepted")

    def test_failed_cancel_no_replacement(self):
        old_cursor=self.w.sequence.get().get("next")
        self.ack("F0501","12345")
        self.assertFalse(self.doc.get().get("invoicePending"))
        self.assertEqual(self.doc.get().get("posInvoice.state"),"failed")
        self.assertEqual(self.w.sequence.get().get("next"),old_cursor)
        self.assertEqual(self.w.sql.execute("SELECT kind FROM outbox ORDER BY rowid").fetchall(),[("F0401",),("F0501",)])
