"""Offline manual/shipping void scenarios. No network, printer, credentials or real data."""
from copy import deepcopy
from datetime import datetime
from pathlib import Path
import sqlite3
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from xml.etree import ElementTree as ET

import manual
import shipping_correction
import store_void as v
import worker
from test_manual import make_sale


class Memory:
    """Minimal in-memory Firestore stand-in. Track every write by collection."""
    def __init__(self):
        self.data = {}
        self.writes = []

    def collection(self, name):
        return SimpleNamespace(document=lambda key:self.doc(name, key))

    def doc(self, name, key):
        ref = SimpleNamespace(id=key, path=(name,key))
        def get(transaction=None):
            data = deepcopy(self.data.get(ref.path))
            return SimpleNamespace(id=key, reference=ref, exists=data is not None,
                                   to_dict=lambda:deepcopy(data), update_time=1)
        ref.get = get
        ref.update = lambda data,option=None:self.update(ref,data)
        return ref

    def transaction(self):
        return self

    def write_option(self, **kwargs):
        return kwargs

    def set(self, ref, data):
        self.writes.append(ref.path)
        self.data[ref.path] = deepcopy(data)

    def create(self, ref, data):
        assert ref.path not in self.data
        self.set(ref,data)

    def update(self, ref, data):
        self.writes.append(ref.path)
        self.data[ref.path].update(data)


@patch.dict(worker.TYPES, {"voidOnly":"F0501"})
class ManualVoidTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        db = self.db = Memory()
        self.sql = sqlite3.connect(":memory:")
        self.addCleanup(self.sql.close)
        self.sql.execute("CREATE TABLE outbox(id TEXT PRIMARY KEY,kind TEXT,number TEXT,date TEXT,payload BLOB,dispatched INTEGER DEFAULT 0)")
        owner = SimpleNamespace(db=db, root=Path(tmp.name), sql=self.sql, status=Mock(), station="SIM",
            seller=dict(Identifier="12345675", Name="模擬樂器行", Address="模擬地址",
                        PersonInCharge="測試員", TelephoneNumber="0200000001"), assert_environment=Mock())
        self.w = v.ManualVoidService(owner)
        self.w.attach_proofs = Mock(side_effect=AssertionError("void must not print"))
        self.src = owner.root/"UpCast/B2SSTORAGE/F0501/SRC"
        self.src.mkdir(parents=True)
        self.now = datetime.now(v.TZ)
        self.day = self.now.strftime("%Y%m%d")
        decorator = patch.object(v.firestore, "transactional", lambda fn:fn)
        decorator.start()
        self.addCleanup(decorator.stop)

    def archive(self, key, kind, payload, token, code="00000"):
        name = f"POS_{v.request_id(key)}.xml_12345675_batch_v41-{kind}-local_{token}_1"
        for base in ("SendFile","Pack"):
            path = self.w.root/base/"B2SSTORAGE/BAK"/name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(payload)
        reply = self.w.root/"Unpack/BAK/ProcessResult"/(token+".ProcessResult")
        reply.parent.mkdir(parents=True, exist_ok=True)
        reply.write_text(f"<R><MessageType>{kind}</MessageType><Id>{token}</Id><Code>{code}</Code><Parameter0>1</Parameter0></R>")
        return reply.name

    def prepare(self, channel=None, corrected=False, adjusted=False, carrier=""):
        sale = self.sale = make_sale()
        if channel:
            ref = "270101QATEST01" if channel=="蝦皮" else "#125"
            sale.update(sourceRef=ref,orderKey="manual-ref-"+ref.replace("#","%23"),
                        operator="出貨工作台／"+channel, shippingOrigin="EasyStore:125")
        if adjusted:
            sale["shippingAdjustment"] = dict(original=dict(amount=990,basis="demo"),
                agreed=dict(confirmed=True,total=950,basis="demo"),actor="test",difference=-40)
        docid = sale["orderKey"]
        self.doc = self.db.doc("manualInvoices",docid)
        self.anchor = self.w.requests.document("confirmed-"+docid)
        job = sale["posInvoice"]
        if carrier:
            sale["method"] = 1
            job["carrier"] = carrier
        history = job["history"]
        for rev,action in enumerate(("issue","cancel","reissue") if corrected else ("issue",),1):
            if action == "cancel":
                sale.update(shipping_correction.correction_request(sale, buyer="12345675", title="模擬公司",
                    reason="統編誤植",evidence="模擬紀錄",operator="測試員",paper_recovered=True,
                    consent=True,unreported=True,now=self.now))
                job = sale["posInvoice"]
            if action == "reissue":
                job.update(action="reissue", revision=3)
            key = f"{docid}-{rev}-{action}"
            kind = worker.TYPES[action]
            number = "ZZ00000001" if rev<3 else "ZZ00000002"
            payload = worker.xml_for(sale,job,number,self.now,self.w.seller)
            self.sql.execute("INSERT INTO outbox VALUES(?,?,?,?,?,1)",(key,kind,number,self.day,payload))
            ident = v.request_id(key)
            receipt = self.archive(key,kind,payload,"receipt"+str(rev))
            entry = dict(action=action, number=number, date=self.day, code="00000", receipt=receipt)
            self.db.set(self.w.requests.document(ident),dict(station="SIM", number=number, date=self.day,
                         payload=payload,shippingOrigin=sale.get("shippingOrigin")))
            if kind=="F0401":
                self.db.set(self.db.collection("posInvoiceNumbers").document(self.w.index(entry)),
                            dict(saleId=docid,reservation=ident))
                job.update(number=number,date=self.day,state="accepted",buyerName="")
                if rev==3:
                    job.update(buyer=job.pop("newBuyer"),buyerName=job.pop("newBuyerName"))
                    job.pop("change")
                    job.pop("reason")
                sale["invoicePending"] = False
            else:
                entry["change"] = job["change"]
            history.append(entry)
        self.sql.commit()
        self.db.set(self.anchor,dict(accepted=manual.seal(sale,job), shippingOrigin=sale.get("shippingOrigin")))
        job.update(action="voidOnly",state="pending",revision=len(history)+1,voidProtocol=1,voidConfirmed=True,
                   voidBy="測試員",reason="誤開發票",stockChoices=[],cancelSale=False,paperCollected=not carrier)
        sale.update(invoicePending=False,posVoidPending=True)
        self.db.data[self.doc.path]=sale
        self.db.writes.clear()
        self.key = f"{docid}-{job['revision']}-voidOnly"
        self.w.queue.where.return_value.stream.side_effect = lambda **kw:[self.doc.get()] if sale["posVoidPending"] else []
        return job

    def finish(self,code="00000"):
        paths = list(self.src.glob("*.xml"))
        self.assertEqual(len(paths),1)
        payload = paths[0].read_bytes()
        self.archive(self.key,"F0501",payload,"void",code)
        paths[0].unlink()
        self.w.tick()
        return self.sale["posInvoice"]

    def test_manual_repeat_and_success(self):
        job = self.prepare()
        self.w.tick()
        self.assertNotIn("accepted",self.anchor.get().to_dict())
        self.w.tick()
        self.assertEqual(self.sql.execute("SELECT kind FROM outbox ORDER BY rowid").fetchall(),[("F0401",),("F0501",)])
        result = self.finish()
        self.assertEqual(result["state"],"voided")
        self.assertFalse(self.sale["invoicePending"] or self.sale["posVoidPending"])
        self.assertEqual(result["printFormats"],[])
        self.assertEqual([e["action"] for e in result["history"]],["issue","voidOnly"])
        self.assertEqual(self.anchor.get().to_dict(), dict(voided=manual.seal(self.sale,result),shippingOrigin=None))
        self.assertEqual({c for c,_ in self.db.writes},{"manualInvoices","posInvoiceReservations"})
        self.sale.update(posInvoice=job,posVoidPending=True)
        self.w.tick()
        self.assertEqual(self.sale["posInvoice"]["state"],"review")
        self.assertFalse(list(self.src.glob("*.xml")))

    def test_void_reissued_only(self):
        job = self.prepare("官網",corrected=True)
        self.w.tick()
        xml = ET.parse(next(self.src.glob("*.xml")))
        self.assertEqual(xml.findtext("{*}CancelInvoiceNumber"), "ZZ00000002")
        self.assertEqual(xml.findtext("{*}BuyerId"),job["buyer"])
        self.assertEqual([e["action"] for e in self.finish()["history"]],["issue","cancel","reissue","voidOnly"])
        self.assertEqual(self.sql.execute("SELECT COUNT(*) FROM outbox WHERE kind='F0401'").fetchone()[0],2)

    def test_adjustment_and_resume(self):
        job = self.prepare("蝦皮",adjusted=True)
        ident = v.request_id(self.key)
        record = self.w.claim(self.doc.get(),self.sale,job,ident,None)
        self.w.tick()
        self.assertEqual(next(self.src.glob("*.xml")).read_bytes(),record[2])
        self.assertEqual(self.finish()["state"],"voided")
        self.assertEqual(self.sale["shippingAdjustment"]["agreed"]["total"],950)

    def test_refusal_is_terminal(self):
        self.prepare(carrier="/ABC1234")
        self.w.tick()
        self.assertEqual(self.finish("10001")["state"],"failed")
        self.assertNotIn("accepted",self.anchor.get().to_dict())
        self.w.tick()
        self.assertFalse(list(self.src.glob("*.xml")))

    def test_reject_unsafe_commands(self):
        job = self.prepare()
        for delta in [dict(cancelSale=True),dict(stockChoices=[{}]),dict(newBuyer="12345675"),dict(donation="123"),
                      dict(history=job["history"]+[dict(job["history"][0],action="allowance")],revision=3),
                      dict(paperCollected=False),dict(reported=True),dict(refund=10),dict(allowanceNumber="A"),
                      dict(change={}),dict(action="cancel"),dict(voidBy=" "),dict(revision=5)]:
            with self.subTest(delta=delta), self.assertRaises(ValueError):
                v.validate_manual(self.doc.id, dict(self.sale,posInvoice=dict(job,**delta)))
        self.assertFalse(self.db.writes)

    def test_reject_forged_origin(self):
        self.prepare("官網")
        self.sale.pop("shippingOrigin")
        self.w.tick()
        self.assertEqual(self.sale["posInvoice"]["state"],"review")
        self.assertFalse(list(self.src.glob("*.xml")))

    def test_reject_changed_adjustment(self):
        self.prepare("蝦皮",adjusted=True)
        self.sale["shippingAdjustment"]["actor"]="其他"
        self.w.tick()
        self.assertEqual(self.sale["posInvoice"]["state"],"review")
        self.assertFalse(list(self.src.glob("*.xml")))

    def test_missing_previous_cancel_receipt(self):
        self.prepare("官網",corrected=True)
        (self.w.root/"Unpack/BAK/ProcessResult/receipt2.ProcessResult").unlink()
        self.w.tick()
        self.assertEqual(self.sale["posInvoice"]["state"],"review")
        self.assertFalse(list(self.src.glob("*.xml")))

    def test_guard_against_pending_allowance(self):
        self.prepare()
        self.db.set(self.w.requests.document(v.request_id(self.doc.id+"-2-allowance")),{"station":"SIM"})
        self.w.tick()
        self.assertEqual(self.sale["posInvoice"]["state"],"review")
        self.assertFalse(list(self.src.glob("*.xml")))

    def test_wrong_kind_at_local_key(self):
        job = self.prepare()
        self.sql.execute("INSERT INTO outbox VALUES(?,?,?,?,?,0)",(self.key,"G0401",job["number"],self.day,b"not a void"))
        self.sql.commit()
        self.w.tick()
        self.assertEqual(self.sale["posInvoice"]["state"],"review")
        self.assertIn("accepted",self.anchor.get().to_dict())
        self.assertFalse(list(self.src.glob("*.xml")))

    def test_recover_local_before_dispatch(self):
        job = self.prepare()
        record = self.w.claim(self.doc.get(), self.sale, job, v.request_id(self.key), None)
        self.sql.execute("INSERT INTO outbox VALUES(?,?,?,?,?,0)",(self.key,"F0501",*record))
        self.sql.commit()
        self.w.tick()
        self.assertEqual(next(self.src.glob("*.xml")).read_bytes(),record[2])
        self.assertEqual(self.finish()["state"],"voided")

    def test_recover_receipt_next_period_only(self):
        self.prepare()
        self.w.tick()
        with patch.object(v,"check_period",side_effect=AssertionError("already dispatched")):
            self.assertEqual(self.finish()["state"],"voided")

    def test_previous_period_rejected_before_reservation(self):
        job = self.prepare()
        job["date"] = job["history"][0]["date"] = "20000101"
        self.w.tick()
        self.assertEqual(self.sale["posInvoice"]["state"],"review")
        self.assertIn("accepted",self.anchor.get().to_dict())
        self.assertFalse(list(self.src.glob("*.xml")))
