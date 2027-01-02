"""Standalone regressions plus optional loopback-only Firestore exercise with dummy Turnkey folders."""
import os
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone, timedelta
from pathlib import Path
from xml.etree import ElementTree as ET
from unittest.mock import patch
from google.cloud import firestore
import manual
from production import ProductionWorker

ID = "manual-ref-QA-102"
def make_sale():
    return dict(source="manual",orderKey=ID,sourceRef="QA-102",method=0,operator="test",
                requestId="eec7bb60-63a6-4301-8d8a-9679ad5f2b02",invoicePending=True,
                total=950,items=[dict(lineId="1",name="琴弦",qty=2,unitPrice=250,lineTotal=500),
                                 dict(lineId="2",name="調音",qty=1,unitPrice=450,lineTotal=450)],
                posInvoice=dict(state="pending",action="issue",environment="production",
                                buyer="0000000000",buyerName="消費者",donation="",carrier="",revision=1,history=[]))


def credit(inv, kind="return", qty=1, refund=250, ref="R1"):
    items=[dict(lineId="1",name="琴弦",lineAmount=refund,qty=qty,returnedQty=qty if kind=="return" else 0)]
    change=dict(kind=kind,lines=items,number=inv["number"],date=inv["date"],revision=inv["revision"],
                refund=refund,ref=ref,operator="test",reason="單元測試",at="2026-12-26",evidence="示範")
    return dict(inv,state="pending",action="allowance",revision=inv["revision"]+1,
                items=items,change=change,refund=refund,returnId=ref)


class ManualTest(unittest.TestCase):
    def test_mixed_credit_requires_separate_lines_and_valid_modes(self):
        s=make_sale()
        inv=s["posInvoice"]
        inv.update(number="ZZ00000001",date="20261226",state="accepted")
        inv["history"].append(dict(action="issue",number=inv["number"],date=inv["date"],code="00000",receipt="SIMULATED"))
        anchor={"accepted":manual.seal(s,inv)}
        j=s["posInvoice"]=credit(inv)
        c=j["change"]
        c.update(kind="mixed",printSlip=True)
        with self.assertRaises(ValueError): manual.validate(ID,s,anchor)
        c["lines"].append(dict(lineId="2",name="調音",qty=1,returnedQty=0,lineAmount=100))
        c["refund"]=j["refund"]=350
        manual.validate(ID,s,anchor)
        for kind in ("price","return"):
            c["kind"]=kind
            with self.assertRaises(ValueError): manual.validate(ID,s,anchor)
        c.update(kind="mixed",printSlip="false")
        with self.assertRaises(ValueError): manual.validate(ID,s,anchor)
        c.update(printSlip=False)
        c["lines"][1]["returnedQty"]=1
        with self.assertRaises(ValueError): manual.validate(ID,s,anchor)

    def test_replay_and_changed_original(self):
        s=make_sale()
        manual.validate(ID,s,None)
        with self.assertRaises(ValueError): manual.validate(ID,s,{"accepted":"old"})
        inv=s["posInvoice"]
        inv.update(number="ZZ00000001",date="20261226",state="accepted")
        inv["history"].append(dict(action="issue",number=inv["number"],date=inv["date"],code="00000",receipt="SIMULATED"))
        anchor={"accepted":manual.seal(s,inv)}
        for kind,qty,refund in [("return",3,750),("return",1,251),("price",1,100),("price",2,501)]:
            s["posInvoice"]=credit(inv,kind,qty,refund)
            with self.assertRaises(ValueError): manual.validate(ID,s,anchor)
        s["posInvoice"]=credit(inv,"price",2,100)
        manual.validate(ID,s,anchor)
        with self.assertRaises(ValueError): manual.validate(ID,s,None)
        s["items"][0]["name"]="不同商品"
        with self.assertRaises(ValueError): manual.validate(ID,s,anchor)

    def test_reject_wrong_origin_and_invalid_amount(self):
        for changes in [dict(total=951),dict(source="pos"),dict(method=1),dict(orderKey="abc"),dict(invoicePending=False)]:
            with self.assertRaises(ValueError): manual.validate(ID,dict(make_sale(),**changes),None)
        s=make_sale()
        s["posInvoice"]["environment"]="test"
        with self.assertRaises(ValueError): manual.validate(ID,s,None)


@unittest.skipUnless(os.environ.get("FIRESTORE_EMULATOR_HOST")=="127.0.0.1:18836","requires dedicated empty loopback emulator")
class LocalIntegration(unittest.TestCase):
    def test_loopback_issue_credit_receipts(self):
        with tempfile.TemporaryDirectory() as temp:
            # No real settings, paths, credentials or printers. Only the local emulator and an empty folder.
            w=ProductionWorker.__new__(ProductionWorker)
            w.db=firestore.Client(project="demo-other-invoices")
            w.root=w.data=Path(temp)
            w.seller=dict(Identifier="12345675", Name="模擬樂器行", Address="模擬地址",
                          PersonInCharge="測試員", TelephoneNumber="0200000001")
            w.proof_config={"qrKeyHex":"0"*32,"businessFormat":"25"}
            w.station="local-only"
            w.status=w.db.collection("opsSettings").document("posInvoiceTransport")
            w.manual_enabled=True
            now=datetime.now(timezone(timedelta(hours=8)))
            w.period=f"{now.year:04}{(now.month+1)//2:02}"
            w.first,w.last,w.prefix=1,50,"ZZ"
            w.ranges=(("ZZ",1,50),)
            w.sequence=w.db.collection("posInvoiceSequences").document("demo")
            w.sql=sqlite3.connect(":memory:")
            w.sql.execute("CREATE TABLE outbox (id TEXT PRIMARY KEY, kind TEXT, number TEXT, date TEXT, payload BLOB, dispatched INTEGER DEFAULT 0)")
            doc=w.status.collection("manualInvoices").document(ID)
            doc.create(make_sale())
            with patch.object(w,"assert_environment",lambda:self.assertEqual(w.root,Path(temp))):
                def run_once(kind):
                    folder=w.root/"UpCast/B2SSTORAGE"/kind/"SRC"
                    folder.mkdir(parents=True,exist_ok=True)
                    w.run()
                    paths=list(folder.glob("*.xml"))
                    self.assertEqual(len(paths),1,doc.get().get("posInvoice").get("error"))
                    path=paths[0]
                    payload=path.read_bytes()
                    w.run()
                    self.assertEqual(len(list(folder.glob("*.xml"))),1)
                    job=doc.get().get("posInvoice")
                    self.assertEqual(job["state"],"pending")
                    token="FAKE"+str(job["revision"])
                    name=f"{path.name}_12345675_batch_v41-{kind}-local_{token}_1"
                    for root in ("Pack","SendFile"):
                        f=w.root/root/"B2SSTORAGE/BAK"/name
                        f.parent.mkdir(parents=True,exist_ok=True)
                        f.write_bytes(payload)
                    receipt=w.root/"Unpack/BAK/ProcessResult"/(token+".ProcessResult")
                    receipt.parent.mkdir(parents=True,exist_ok=True)
                    receipt.write_text(f"<R><Code>00000</Code><MessageType>{kind}</MessageType><Id>{token}</Id><Parameter0>1</Parameter0></R>")
                    path.unlink()
                    w.run()
                    self.assertEqual(doc.get().get("posInvoice")["state"],"accepted")
                    return ET.fromstring(payload)
                invoice=run_once("F0401")
                self.assertEqual(invoice.findtext(".//{*}TotalAmount"),"950")
                inv=doc.get().get("posInvoice")
                self.assertIn("thermal",inv["printFormats"],inv.get("printError"))
                self.assertEqual(len(list(doc.collection("invoiceProofs").stream())),2)
                doc.update({"posInvoice":credit(inv),"invoicePending":True})
                note=run_once("G0401")
                self.assertEqual(note.findtext(".//{*}OriginalInvoiceNumber"),"ZZ00000001")
                self.assertEqual(note.findtext(".//{*}Buyer/{*}Name"),invoice.findtext(".//{*}Buyer/{*}Name"))
                self.assertEqual(sum(int(note.findtext(".//{*}Amount/{*}"+f)) for f in ["TaxAmount","TotalAmount"]),250)
                orig=doc.get().get("posInvoice")
                doc.update({"posInvoice":credit(orig,"price",1,100,"R2"),"invoicePending":True})
                run_once("G0401")
                self.assertEqual(w.sequence.get().get("next"),2)
                self.assertEqual(len(doc.get().get("posInvoice.history")),3)
                self.assertFalse(list(w.db.collection("opsStoreSales").stream()))
                self.assertFalse(list(w.db.collection("opsQuickIncomes").stream()))
                self.assertFalse(list(w.db.collection("opsInventoryTransactions").stream()))
            w.sql.close()
