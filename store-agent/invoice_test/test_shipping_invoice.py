"""No live accounts. Loopback tests use fake receipt files and a list in place of the spooler."""
from contextlib import contextmanager
from datetime import datetime
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

from google.cloud import firestore
from production import ProductionWorker
import shipping_invoice as si
import invoice_printer as ip
sys.path.append(str(Path(__file__).resolve().parent.parent))
import shipping_core as core
import shipping_es_fulfill as es


def order(n,site="shopee"):
    return dict(id=n,name="#"+str(n) if site=="sf" else "261200XY"+f"{n:06d}",
                source_name=site,created_at=datetime.now(si.TZ).isoformat(),taxes_included=True,
                financial_status="unpaid",fulfillment_status="unfulfilled",transactions=[],cod_type=1,
                currency_code="TWD",total_price=1050,total_amount=1050,total_amount_include_transaction=1050,
                total_discount=0,total_shipping_fee=50,shipping_fees=[dict(name="郵局")],
                line_items=[dict(id=1,product_name="測試琴弦",quantity=2,sku="QA",fulfillable_quantity=2,
                                 final_line_price=1000,price=500)])


class GuardTests(unittest.TestCase):
    def test_momo_coupang_and_unknown_platforms(self):
        raw=order(1)
        for channel in ["MOMO","Coupang","酷澎","LINE","來源待確認"]:
            with self.assertRaises(si.Review):
                si.reconcile(raw,dict(core.normalize_es(raw),channel=channel))
        self.assertIsNone(si.configured(None,{}))

    def test_risky_orders(self):
        for change in (dict(tax_filing={"vat":"12345675"}),dict(note="載具 /ABC0001"),dict(remark="需捐贈"),
                       dict(invoice_number="AB12345678"),dict(total_discount=50),dict(total_price=1100),
                       dict(is_cancelled=True),dict(refunds=[{}]),dict(fulfillment_status="partial"),
                       dict(financial_status="unpaid",cod_type=0),dict(taxes_included=False),
                       dict(total_credit_used=10),dict(financial_status="paid",total_paid_amount=1050)):
            raw=dict(order(1),**change)
            row=core.normalize_es(raw)
            with self.subTest(change=change), self.assertRaises(si.Review):
                si.new_request(raw,row,si.reconcile(raw,row),si.CHANNELS)

    def test_subsidies_and_disabled_channel(self):
        raw=order(3)
        row=core.normalize_es(raw)
        with self.assertRaises(si.Review):
            si.new_request(raw,row,si.reconcile(raw,row),[])
        raw.update(total_discount=50,total_price=1000,total_amount=1000,total_amount_include_transaction=1000)
        row=core.normalize_es(raw)
        match=si.reconcile(raw,row)
        self.assertEqual(match[1],1000)
        with self.assertRaises(si.Review):
            si.new_request(raw,row,match,si.CHANNELS)

    def test_printer_guard(self):
        local=dict(pPrinterName=ip.QUEUE,pPortName=ip.SHARE,pDriverName="XP-58C",Status=0)
        remote=dict(local,pPrinterName=ip.REMOTE,pPortName="USB005")
        ip.verify_route(local,remote)
        for bad in [dict(Status=1),dict(pPortName='USB003'),dict(pPrinterName="XP420B")]:
            with self.assertRaises(ValueError):
                ip.verify_route(local,dict(remote,**bad))


@unittest.skipUnless(os.environ.get("FIRESTORE_EMULATOR_HOST")=="127.0.0.1:18836","loopback demo only")
class Pairing(unittest.TestCase):
    def setUp(self):
        root=tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        folder=Path(root.name)
        (folder/"config.json").write_text("{}")
        self.b=core.Workbench(folder/"config.json",folder)
        self.w=w=ProductionWorker.__new__(ProductionWorker)
        w.db=firestore.Client(project="demo-other-invoices")
        self.addCleanup(w.db.close)
        w.root=w.data=folder
        w.seller=dict(Identifier="12345675",Name="模擬樂器行",Address="模擬地址",
                      PersonInCharge="測試員",TelephoneNumber="0200000001")
        w.proof_config=dict(qrKeyHex="0"*32,businessFormat="25",thermalProfile="Q90EC")
        w.station="simulated-host"
        w.status=w.db.collection("opsSettings").document("shippingTest")
        w.manual_enabled=True
        now=datetime.now(si.TZ)
        w.period=f"{now.year:04}{(now.month+1)//2:02}"
        w.first,w.last,w.prefix=101,199,"ZZ"
        w.ranges=(("ZZ",101,199),)
        w.sequence=w.db.collection("posInvoiceSequences").document("demo-shipping")
        w.sql=sqlite3.connect(":memory:")
        self.addCleanup(w.sql.close)
        w.sql.execute("CREATE TABLE outbox(id TEXT PRIMARY KEY,kind TEXT,number TEXT,date TEXT,payload BLOB,dispatched INTEGER DEFAULT 0)")
        w.assert_environment=lambda:self.assertEqual(w.root,folder)
        self.src=folder/"UpCast/B2SSTORAGE/F0401/SRC"
        self.src.mkdir(parents=True)
        self.sent=[]
        self.orders={}
        @contextmanager
        def fake():
            yield lambda data: self.sent.append(data) or len(self.sent)
        w.shipping_sync=si.ShippingSync(w,si.Events(self.b.db_path),core,self.orders.__getitem__,si.CHANNELS,fake)
        self.tick()

    def tick(self):
        with self.w.sql:
            if self.w.sql.execute("SELECT 1 FROM sqlite_master WHERE name='shipping_invoice'").fetchone():
                self.w.sql.execute("UPDATE shipping_invoice SET due=0")
        self.w.run()

    def event(self,raw):
        row=core.normalize_es(raw)
        key=row["key"]
        self.orders[key]=raw
        self.b.rows[key]=row
        if row["channel"]=="官網":
            body={"key":key,"orderNo":row["orderNo"],"receipt":"x"+str(raw["id"]),
                  "lines":[dict(id="1",sku="QA",total=2,before=2,quantity=2)]}
            with self.b.connect() as db:
                db.execute("CREATE TABLE IF NOT EXISTS es_print_plan(receipt TEXT PRIMARY KEY,payload TEXT)")
                db.execute("INSERT INTO es_print_plan VALUES(?,?)",(body["receipt"],json.dumps(body)))
            self.assertTrue(es.record_packing_submission(self.b,body))
            raw["fulfillment_status"]="fulfilled"
        else:
            self.b.record_print_submission(key,"包貨窗口")
        return self.w.status.collection("manualInvoices").document(si.doc_id(row["orderNo"]))

    def ack(self,token,code="00000"):
        paths=list(self.src.glob("*.xml"))
        self.assertEqual(1,len(paths))
        name=f"{paths[0].name}_12345675_batch_v41-F0401-local_{token}_1"
        for part in ["Pack","SendFile"]:
            target=self.w.root/part/"B2SSTORAGE/BAK"/name
            target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(paths[0].read_bytes())
        reply=self.w.root/"Unpack/BAK/ProcessResult"/(token+".ProcessResult")
        reply.parent.mkdir(parents=True,exist_ok=True)
        reply.write_text(f"<R><Code>{code}</Code><MessageType>F0401</MessageType><Id>{token}</Id><Parameter0>1</Parameter0></R>")
        paths[0].unlink()
        self.tick()

    def test_new_and_repeated_label(self):
        for i,site in enumerate(["shopee","sf"],1):
            raw=order(100+i,site)
            doc=self.event(raw)
            self.tick()
            self.assertEqual(doc.get().get("total"),1050)
            self.tick()
            self.assertEqual(len(self.sent),i-1)
            self.ack("DEMO"+str(i))
            self.assertEqual(doc.get().get("posInvoice")["state"],"accepted")
            self.assertEqual(len(self.sent),i)
            self.assertIn(b"\x1dv0",self.sent[-1])
            key="EasyStore:"+str(raw["id"])
            with self.b.connect() as db:
                db.execute("INSERT INTO events(order_key,action,created) VALUES(?,?,?)",
                           (key,"handling-print_requested",core.now()))
            self.tick()
            self.assertEqual(len(self.sent),i)
            self.assertFalse(list(self.src.glob("*.xml")))

    def test_prepaid_original_company_carrier_and_donation(self):
        for i,mode in enumerate(["company","carrier","donation","opened"]):
            raw=order(120+i)
            row=core.normalize_es(raw)
            pre=si.new_request(raw,row,si.reconcile(raw,row),si.CHANNELS)
            # The canonical reference was entered in Other Invoices at payment time.
            pre.pop("shippingOrigin")
            pre["operator"]="收款櫃台"
            if mode=="company":
                pre["posInvoice"].update(buyer="12345675",buyerName="模擬公司")
            if mode=="carrier":
                pre["posInvoice"].update(carrier="/TEST001")
                pre["method"]=1
            if mode=="donation":
                pre["posInvoice"].update(donation="1234")
                pre["method"]=3
            doc=self.w.status.collection("manualInvoices").document(pre["orderKey"])
            doc.create(pre)
            self.tick()
            self.ack("PRE"+str(i))
            if mode=="opened":
                number=doc.get().get("posInvoice")["number"]
                doc.collection("invoiceProofs").document(number+"-opened").set({"count":1})
            raw.update(financial_status="paid",total_paid_amount=1050,cod_type=0)
            self.event(raw)
            self.tick()
            self.assertEqual(1,len(self.sent))
            self.assertFalse(list(self.src.glob("*.xml")))

    def test_failed_receipt_and_uncertain_spool(self):
        self.event(order(150))
        self.tick()
        self.tick()
        self.ack("BAD","10001")
        self.assertFalse(self.sent)
        @contextmanager
        def failed():
            def fail(data):
                self.sent.append(data)
                raise OSError()
            yield fail
        self.w.shipping_sync.printer=failed
        self.event(order(151))
        self.tick()
        self.tick()
        self.ack("UNCERTAIN")
        self.tick()
        self.assertEqual(len(self.sent),1)
        self.assertEqual(self.w.sql.execute("SELECT count(*) FROM shipping_invoice WHERE state='review'").fetchone()[0],2)

    def test_no_backfill_excluded_and_cancelled(self):
        with self.w.sql:
            self.w.sql.execute("DELETE FROM shipping_cursor")
        old=self.event(order(170))
        self.tick()
        self.assertFalse(old.get().exists)
        for key in ["Coupang:1","MOMO:123:1"]:
            self.b.event(key,"handling-print_requested")
        self.tick()
        self.assertEqual(self.w.sql.execute("SELECT count(*) FROM shipping_invoice").fetchone()[0],0)
        raw=order(171)
        doc=self.event(raw)
        raw["is_cancelled"]=True
        self.tick()
        self.assertFalse(doc.get().exists)
        self.assertFalse(self.sent)

    def test_cancelled_after_request_before_number(self):
        raw=order(172)
        doc=self.event(raw)
        self.tick()
        self.assertTrue(doc.get().get("invoicePending"))
        raw["is_cancelled"]=True
        self.tick()
        self.assertEqual(doc.get().get("posInvoice")["state"],"failed")
        self.assertFalse(list(self.src.glob("*.xml")))
        self.assertFalse(self.sent)

    def test_prepaid_missing_original_and_ambiguous(self):
        for i,changes in enumerate([dict(financial_status="paid",total_paid_amount=1050,cod_type=0),
                                   dict(tax_filing={"vat":"12345675"}),dict(note="統編待補")]):
            doc=self.event(dict(order(180+i),**changes))
            self.tick()
            self.assertFalse(doc.get().exists)
        self.assertFalse(self.sent)
