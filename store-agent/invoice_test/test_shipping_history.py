import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from contextlib import closing
from shipping_history import search


class HistoryTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.db = Path(folder.name) / "shipping.sqlite3"
        self.inv = self.db.with_name("production-outbox.sqlite3")
        self.key = "EasyStore:1"
        self.ref = "261100TEST0001"
        with closing(sqlite3.connect(self.db)) as db, db:
            db.executescript("""
                CREATE TABLE handling(order_key TEXT,action TEXT,binding TEXT,updated TEXT);
                CREATE TABLE es_print_sync(order_key TEXT,receipt TEXT,payload TEXT);
                CREATE TABLE shopee_original_refs(order_key TEXT,order_no TEXT,binding TEXT);
            """)
            db.executemany("INSERT INTO handling VALUES (?,?,?,?)",
                [(f"EasyStore:{n}", "printed" if n != 4 else "reopen", "bound",
                  "2025-01-02T16:00:00+08:00") for n in range(1, 6)])
            db.execute("INSERT INTO shopee_original_refs VALUES ('EasyStore:1',?,'bound')", (self.ref,))
            db.execute("INSERT INTO es_print_sync VALUES ('EasyStore:2','a',?)", (
                json.dumps(dict(key="EasyStore:2",receipt="a",orderNo="#7654",note="hidden")),))
        with closing(sqlite3.connect(self.inv)) as db, db:
            db.executescript("""
                CREATE TABLE shipping_invoice(order_key TEXT,ref TEXT,state TEXT,created TEXT);
                CREATE TABLE outbox(id TEXT,kind TEXT,number TEXT,payload BLOB);
                INSERT INTO outbox VALUES ('manual-ref-%237654-1-issue','F0401','AA00000001',x'00');
                INSERT INTO outbox VALUES ('manual-ref-%237654-2-cancel','F0501','AA00000001',x'00');
                INSERT INTO outbox VALUES ('manual-ref-%237654-3-reissue','F0401','AA00000003',x'00');
                INSERT INTO outbox VALUES ('manual-ref-UNKNOWN-1-issue','F0401','AA00000099',x'00');
                INSERT INTO shipping_invoice VALUES ('EasyStore:6','#5678','submitted','2025-03-01');
                INSERT INTO shipping_invoice VALUES ('MOMO:7','#5679','submitted','2025-03-01');
            """)

    def test_orders_and_older_reissue_search(self):
        self.assertEqual(search(self.db,self.ref.lower())[0]["key"],self.key)
        before = self.inv.read_bytes(), self.db.read_bytes()
        for q in ("#7654", "７６５４", "aa-00000001", "AA00000003"):
            result = search(self.db,q,invoice_db=self.inv)
            self.assertEqual(len(result),1)
            self.assertEqual(result[0]["invoiceNumber"],"AA00000003")
            self.assertEqual(result[0]["orderNo"],"#7654")
            self.assertEqual(result[0]["channel"],"官網")
            self.assertNotIn("hidden",str(result))
        self.assertEqual(search(self.db,"AA00000099",invoice_db=self.inv),[])
        self.assertEqual(search(self.db,"567",invoice_db=self.inv)[0]["orderNo"],"#5678")
        self.assertEqual(before,(self.inv.read_bytes(),self.db.read_bytes()))

    def test_historical_observation_checks(self):
        cache = {f"EasyStore:{n}": dict(orderNo=f"260100CODE000{n}",source="EasyStore 蝦皮通路後台",
                                         binding="bound" if n!=5 else "mismatch") for n in (3,4,5,6)}
        self.db.with_name("delivery-observations.json").write_text(json.dumps(cache),encoding="utf8")
        result = search(self.db,"CODE")
        self.assertEqual([r["key"] for r in result],["EasyStore:3"])

    def test_only_scoped_host_records_and_no_conflicting_refs(self):
        row = dict(platform="EasyStore",key="EasyStore:80",handled=True,orderNo="#765",
                   channel="官網",recipient="hidden",handledAt="2024-05-20")
        rows = [row,dict(row,channel="LINE"),dict(row,platform="Coupang"),dict(row,handled=False),
                dict(row,key="MOMO:4",orderNo="#7659")]
        result = search(self.db,"765",rows=rows,limit=1)
        self.assertEqual(result[0]["key"],"EasyStore:80")
        self.assertNotIn("hidden",str(result))
        self.assertEqual(search(self.db,self.ref,rows=[dict(row,key=self.key)]),[])

    def test_query_and_missing_database(self):
        for q in ["", "xx", "%", "----", "' OR 1=1"]:
            with self.assertRaises(ValueError):
                search(self.db,q)
        missing = self.db.with_name("missing.sqlite3")
        with self.assertRaises(sqlite3.OperationalError):
            search(missing,self.ref)
        self.assertFalse(missing.exists())

    def test_missing_order_number_readonly_reconciliation(self):
        from shipping_history import identify
        from types import SimpleNamespace
        missing = []
        self.assertFalse(search(self.db,"#1881",unresolved=missing))
        key,binding = ("EasyStore:3","bound")
        self.assertIn((key,binding),missing)
        self.assertNotIn(("EasyStore:4","bound"),missing)
        item = dict(key=key, platform="EasyStore", channel="官網", orderNo="#1881",
                    tracking="later", stage="shipped", id=3, address="bound")
        core=SimpleNamespace(normalize_es=lambda x:x, Workbench=SimpleNamespace(
            handling_binding=lambda x:x["address"]+x["tracking"]))
        result=identify(core,lambda k:item,key,binding)
        self.assertEqual(result,("官網","#1881"))
        found=search(self.db,"#1881",verified_refs={(key,binding):result})
        self.assertEqual(found[0]["key"],key)
        self.assertNotIn("address",found[0])
        self.assertFalse(search(self.db,"#1881",verified_refs={(key,"changed"):result}))
        for change in [dict(stage="pending"),dict(id=99),dict(address="other"),dict(channel="LINE")]:
            self.assertIsNone(identify(core,lambda k:dict(item,**change),key,binding))
