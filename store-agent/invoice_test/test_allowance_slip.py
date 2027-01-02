"""All printer and ledger tests are isolated from the station and from Firestore."""
from contextlib import contextmanager
from datetime import datetime
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import patch
from xml.etree import ElementTree as ET
import os
import sqlite3
import tempfile
import unittest

from test_pos_credit_guard import SELLER, original, request, line
from test_store_autoprint import Memory
from worker import xml_for, original_buyer, CONSUMER
import allowance_slip as slip
import allowance_delivery as delivery
import manual


class TestSlip(unittest.TestCase):
    def setUp(self):
        self.db = Memory()
        self.db.set = lambda ref,data: setattr(ref,"data",data)
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.w=NS(root=Path(tmp.name), db=self.db, station="test",seller=SELLER,
                  proof_config={"thermalProfile":"Q90EC"},sql=sqlite3.connect(":memory:"))
        self.addCleanup(self.w.sql.close)
        self.w.sql.execute("CREATE TABLE outbox(id,kind,number,date,payload,dispatched)")
        self.ref=self.db.collection("opsStoreSales").document("example")
        self.sale, self.original=original()
        self.job=request(self.sale,line(self.sale,1000))
        self.job["change"]["printSlip"]=True
        self.setup_xml()
        @contextmanager
        def printer():
            yield lambda raw:self.submissions.append(raw) or 11
        self.enterContext(patch.object(delivery.invoice_printer,"printer",printer))
        self.enterContext(patch.object(delivery.firestore,"transactional",lambda fn:fn))
        self.submissions=[]

    def setup_xml(self):
        job=self.job
        self.ref.data=self.sale
        key=self.ref.id+"-2-allowance"
        ident=sha256(key.encode()).hexdigest()[:24]
        self.number="A"+ident[:15].upper()
        buyer=original_buyer(self.original,job,SELLER["Identifier"])
        self.payload=xml_for(self.sale,job,self.number,datetime(2027,1,2),SELLER,allowance_buyer=buyer)
        self.w.sql.execute("DELETE FROM outbox")
        self.w.sql.executemany("INSERT INTO outbox VALUES(?,?,?,?,?,1)",[
            (self.ref.id+"-1-issue","F0401",job["number"],job["date"],self.original),
            (key,"G0401",self.number,"20270102",self.payload)])
        src=self.w.root/"UpCast/B2SSTORAGE/G0401/SRC"/("POS_"+ident+".xml")
        src.parent.mkdir(parents=True,exist_ok=True)
        src.write_bytes(self.payload)
        self.reservation=self.db.collection("posInvoiceReservations").document(ident)
        self.reservation.data=dict(station="test",number=self.number,date="20270102",payload=self.payload)
        self.ledger=self.ref.collection("invoiceProofs").document(self.number+"-allowance")

    def auto(self):
        return delivery.send(self.w,self.ref.get(),self.number,"fixture",early=True)

    def accept(self):
        self.job["history"].append(dict(action="allowance",number=self.number,
            date="20270102",change=self.job["change"],code="00000",receipt="dummy"))
        self.job["state"]="accepted"
        self.sale["invoicePending"]=False

    def test_balances(self):
        self.assertEqual(delivery.read_credit(self.w,self.ref.get(),self.number,True),(self.payload,4000))
        data=slip.parse(self.payload)
        self.assertEqual((data["net"],data["tax"],data["gross"]),(952,48,1000))
        self.assertEqual(data["lines"][0][1],1)

    def test_conflicting_source(self):
        self.reservation.data["station"]="wrong"
        with self.assertRaises(ValueError):self.auto()
        self.assertFalse(self.submissions)

    def test_consent_and_dispatch(self):
        self.job["change"]["printSlip"]=False
        with self.assertRaises(ValueError):self.auto()
        self.job["change"]["printSlip"]=True
        self.w.sql.execute("UPDATE outbox SET dispatched=0 WHERE kind='G0401'")
        with self.assertRaises(ValueError):self.auto()
        self.assertFalse(self.submissions)

    def test_no_new_document_on_repeated_request(self):
        with patch.object(slip,"printer_data",return_value=b"isolated"):
            self.auto()
            self.assertTrue(self.auto()["confirmCopy"])
            self.accept()
            b=dict(scope="pos",id=self.ref.id,number=self.job["number"],allowanceNumber=self.number,copy=False)
            self.assertTrue(delivery.handle(self.w,b,"demo","user")["confirmCopy"])
            b["copy"]=True
            with self.assertRaises(ValueError):delivery.handle(self.w,b,"demo","user")
            self.assertEqual(len(self.submissions),1)
            self.ledger.data["reservedAt"]-=30
            delivery.handle(self.w,b,"demo","user")
            self.assertEqual(len(self.submissions),2)
            self.assertEqual(self.w.sql.execute("SELECT COUNT(*) FROM outbox").fetchone()[0],2)

    def test_reject_changed_sale_and_packing_account(self):
        b=dict(scope="pos",id=self.ref.id,number=self.job["number"],allowanceNumber=self.number,copy=False)
        self.accept()
        with self.assertRaises(ValueError):delivery.handle(self.w,b,"demo","packing-demo")
        self.sale["total"]=5100
        with self.assertRaises(ValueError):delivery.handle(self.w,b,"demo","user")
        self.assertFalse(self.submissions)

    def test_manual_and_online_dispatch(self):
        for origin in (None,"EasyStore:123"):
            self.ref=self.db.collection("manualInvoices").document("manual-ref-%23"+("1" if origin else "2"))
            self.sale.update(source="manual",orderKey=self.ref.id,operator="demo",requestId="fixture",sourceRef="#1",method=0)
            if origin:self.sale.update(shippingOrigin=origin)
            self.setup_xml()
            self.reservation.data.update(command=manual.command(self.sale))
            self.assertEqual(delivery.read_credit(self.w,self.ref.get(),self.number,True)[1],4000)

    def test_inconsistent_tax(self):
        with self.assertRaises(ValueError):slip.parse(self.payload.replace(b"<Tax>48",b"<Tax>49"))

    @unittest.skipUnless(os.path.isfile("C:/Windows/Fonts/msjh.ttc"),"Windows thermal fonts")
    def test_render_transaction_fields_and_one_slip(self):
        import pymupdf
        for company in (True,False):
            self.ref=self.db.collection("opsStoreSales").document("company" if company else "customer")
            self.sale,self.original=original(company)
            self.job=request(self.sale,line(self.sale,1000))
            self.job["change"]["printSlip"]=True
            self.setup_xml()
            with pymupdf.open(stream=slip.render(self.payload,{},balance=4000),filetype="pdf") as doc:
                self.assertEqual(len(doc),1)
                self.assertAlmostEqual(doc[0].rect.width*25.4/72,57,places=2)
                text=doc[0].get_text()
                for s in ("ZZ00000001","簽收人","4,000","1,000","952","48",self.number):
                    self.assertIn(s,text)
                if company:self.assertIn("模擬公司",text)
                else:self.assertNotIn("買方名稱："+slip.parse(self.payload)["buyer_name"],text)
            self.auto()
            self.assertEqual(self.submissions[-1].count(bytes.fromhex("1d531b721d54")),1)
        self.assertEqual(len(self.submissions),2)
