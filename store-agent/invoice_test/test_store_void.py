"""Isolated cancellation and split inventory tests, never use a real queue."""
import sqlite3
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import Mock,patch
from xml.etree import ElementTree as ET
import worker
import store_void as v


@patch.dict(worker.TYPES, {"voidOnly":"F0501"})
class StoreVoidTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        w=self.w=v.VoidService.__new__(v.VoidService)
        w.root=Path(tmp.name)
        w.sql=sqlite3.connect(":memory:")
        self.addCleanup(w.sql.close)
        w.sql.execute("CREATE TABLE outbox(id TEXT PRIMARY KEY,kind TEXT,number TEXT,date TEXT,payload BLOB,dispatched INTEGER DEFAULT 0)")
        w.db=Mock()
        w.seller=dict(Identifier="12345675",Name="北方樂器行",Address="臺北市大同區",PersonInCharge="林先生",TelephoneNumber="0222222222")
        w.assert_environment=Mock()
        w.sent_batch=lambda *args:Path("mock_token_1")
        self.reply=w.root/"Unpack/BAK/ProcessResult/token.ProcessResult"
        self.reply.parent.mkdir(parents=True)
        self.folder=w.root/"UpCast/B2SSTORAGE/F0501/SRC"
        self.folder.mkdir(parents=True)
        date=datetime.now(v.TZ).strftime("%Y%m%d")
        job=dict(action="voidOnly",revision=2,voidProtocol=1,reason="未成交誤開",voidBy="test",voidConfirmed=True,
                 paperCollected=True,buyer="0000000000",number="ZZ00000007",date=date,environment="production",
                 state="pending",cancelSale=False,stockChoices=[dict(id="p",qty=4,restock=0)],
                 history=[dict(number="ZZ00000007",date=date,action="issue",receipt="issued",code="00000")])
        self.sale=dict(posVoidPending=True,invoicePending=False,posInvoice=job,saleType="sale",status="completed",
                       saleNo="S1",paymentStatus="paid",items=[dict(productId="p",qty=4)],total=120)
        self.snap=Mock(id="s")
        self.snap.to_dict.return_value=self.sale
        w.reserve=lambda snap,sale,j,ident,now:(j["number"],date,worker.xml_for(sale,j,j["number"],now,w.seller))

    def test_void_is_terminal(self):
        self.w.process(self.snap)
        self.snap.reference.update.assert_not_called()
        files=list(self.folder.glob("*.xml"))
        self.assertEqual(len(files),1)
        self.assertEqual(ET.parse(files[0]).findtext(".//{*}CancelInvoiceNumber"),"ZZ00000007")
        self.reply.write_text("<R><MessageType>F0501</MessageType><Id>token</Id><Code>00000</Code><Parameter0>1</Parameter0></R>")
        worker.Worker.process(self.w,self.snap)
        result=self.snap.reference.update.call_args.args[0]
        self.assertEqual(result["posInvoice"]["state"],"voided")
        self.assertFalse(result["posVoidPending"])
        self.assertNotIn("status",result)
        self.assertEqual(self.w.sql.execute("SELECT kind FROM outbox").fetchall(),[("F0501",)])

    def test_void_failure_does_not_change_stock(self):
        self.sale["posInvoice"]["cancelSale"]=True
        self.w.apply_stock=Mock()
        self.reply.write_text("<R><MessageType>F0501</MessageType><Id>token</Id><Code>00001</Code><Parameter0>1</Parameter0></R>")
        self.w.process(self.snap)
        self.w.apply_stock.assert_not_called()
        self.assertEqual(self.snap.reference.update.call_args.args[0]["posInvoice"]["state"],"failed")

    def test_split_and_retry(self):
        job=self.sale["posInvoice"]
        job["cancelSale"]=True
        job["stockChoices"][0]["restock"]=3
        db=self.w.db
        data={"opsInternalProducts":{"currentStock":7,"averageCost":15},"posInvoiceReservations":{"saleKey":v.sale_key(self.sale)}}
        def collection(name):
            c=Mock()
            c.document.return_value.get.return_value.to_dict.return_value=data.get(name,{})
            return c
        db.collection.side_effect=collection
        tx=Mock()
        db.transaction.return_value=tx
        self.snap.reference.get.return_value.to_dict.return_value=self.sale
        with patch.object(v.firestore,"transactional",lambda fn:fn):
            self.w.apply_stock(self.snap,dict(job,state="voided"))
            self.assertEqual(tx.set.call_args_list[0].args[1]["currentStock"],10)
            self.assertEqual(tx.set.call_args_list[0].args[1]["inventoryValue"],150)
            self.assertEqual(tx.set.call_args_list[2].args[1]["notRestockedQty"],1)
            self.assertEqual(tx.update.call_args.args[1]["status"],"voided")
            self.sale.update(tx.update.call_args.args[1])
            self.w.apply_stock(self.snap,dict(job,state="voided"))
            self.assertEqual(tx.set.call_count,3)

    def test_no_stock_for_skipped_line(self):
        job=self.sale["posInvoice"]
        job["cancelSale"]=True
        db=self.w.db
        db.collection.return_value.document.return_value.get.return_value.to_dict.return_value={"currentStock":7}
        writes=v.stock_plan(db,Mock(),self.snap,self.sale)
        self.assertEqual(len(writes),1)
        self.assertEqual(writes[0][1]["qtyChange"],0)
        self.assertEqual(writes[0][1]["notRestockedQty"],4)

    def test_unsafe_requests_blocked(self):
        for bad in [dict(paperCollected=False),dict(action="cancel"),dict(action="reissue"),
                    dict(stockChoices=[]),dict(stockChoices=[dict(id="p",qty=4,restock=5)],cancelSale=True)]:
            with self.assertRaises(ValueError):
                v.validate(dict(self.sale,posInvoice=dict(self.sale["posInvoice"],**bad)))
        with self.assertRaises(ValueError):
            v.validate(dict(self.sale,returnedAmount=20))
