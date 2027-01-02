"""Offline tests for first-paper delivery. No station settings, credentials or device access."""
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime
import hashlib
from pathlib import Path
import sqlite3
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch
from xml.etree import ElementTree as ET

import manual
import shipping_invoice
import worker
import store_autoprint as auto
from test_manual import make_sale


class Ref:
    def __init__(self, db, path):
        self.db, self.path, self.id = db, path, path.rsplit("/", 1)[-1]
        self.parent = NS(id=path.split("/")[-2])
        self.data = None
        self.version = 0

    def get(self, **kwargs):
        # A read yields an immutable snapshot, even if the original changes before claim.
        data = deepcopy(self.data)
        return NS(reference=self, id=self.id, exists=data is not None, update_time=self.version,
                  to_dict=lambda:deepcopy(data), get=lambda key:data[key])

    def update(self, fields, **kwargs):
        self.data.update(fields)
        self.version += 1

    def collection(self, name):
        return self.db.collection(self.path+"/"+name)


class Memory:
    def __init__(self):
        self.docs = {}

    def collection(self, name):
        def document(key):
            path = name+"/"+key
            return self.docs.setdefault(path, Ref(self, path))
        return NS(document=document)

    def get_all(self, refs, **kwargs):
        # Firestore batch-get has no guaranteed result ordering.
        return iter([r.get() for r in reversed(list(refs))])

    def transaction(self):
        return self

    def create(self, ref, fields):
        assert ref.data is None
        ref.data = dict(fields)
        ref.version += 1


class FirstPaper(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.now = datetime.now(shipping_invoice.TZ)
        self.day = self.now.strftime("%Y%m%d")
        self.number = "ZZ00000001"
        self.sql = sqlite3.connect(":memory:")
        self.addCleanup(self.sql.close)
        self.sql.execute("CREATE TABLE outbox(id TEXT PRIMARY KEY,kind TEXT,number TEXT,date TEXT,payload BLOB,dispatched INTEGER)")
        self.db = Memory()
        self.state = auto.open_progress(":memory:")
        self.addCleanup(self.state.close)
        self.w = NS(db=self.db, sql=self.sql, root=Path(tmp.name), early_after=0,
            station="fixture", period=f"{self.now.year:04}{(self.now.month+1)//2:02}",
            first=1, last=50, prefix="ZZ", ranges=(("ZZ",1,50),), manual_enabled=True,
            seller=dict(Identifier="12345675",Name="模擬樂器行",Address="模擬地址",
                        PersonInCharge="測試員",TelephoneNumber="0200000001"),
            proof_config=dict(thermalProfile="Q90EC"))
        self.w.sent_batch = lambda *args:worker.Worker.sent_batch(self.w,*args)
        self.w.anchor = lambda snap:self.db.collection("posInvoiceReservations").document("confirmed-"+snap.id)
        self.jobs = []
        self.before_claim = None
        self.offline = self.uncertain = False

        @contextmanager
        def printer():
            if self.offline:
                raise OSError("fixture offline")
            if self.before_claim:
                fn, self.before_claim = self.before_claim, None
                fn()
            def submit(data):
                self.jobs.append(data)
                if self.uncertain:
                    raise OSError("fixture acknowledgement lost")
                return 27
            yield submit

        self.render = Mock(return_value=b"original")
        for obj, attr, value in [
                (auto.firestore,"transactional",lambda fn:fn), (auto.invoice_printer,"printer",printer),
                (auto.shipping_invoice,"render_original",self.render),
                (auto.shipping_invoice,"original_bytes",Mock(return_value=b"accepted")),
                (auto,"FIRST_DAY",self.day)]:
            p = patch.object(obj,attr,value)
            p.start()
            self.addCleanup(p.stop)

    def issue(self, *, other=False, company=False, carrier="", donation="", shipping=False):
        sale = self.sale = make_sale()
        inv = sale["posInvoice"]
        if company:
            inv.update(buyer="24625602",buyerName="模擬公司")
        if carrier or donation:
            inv.update(carrier=carrier,donation=donation)
            sale["method"] = 1 if carrier else 3
        status = self.db.collection("opsSettings").document("posInvoiceTransport")
        if other:
            if shipping:
                sale.update(shippingOrigin="EasyStore:125",sourceRef="#125",orderKey="manual-ref-%23125",
                            operator="出貨工作台／官網")
            self.doc = status.collection("manualInvoices").document(sale["orderKey"])
        else:
            self.doc = self.db.collection("opsStoreSales").document(sale["requestId"])
            for key in ("requestId","orderKey","sourceRef","operator","source","method"):
                sale.pop(key)
            for i,item in enumerate(sale["items"]):
                item.pop("lineId")
                item.update(productId="p"+str(i),sku="SKU"+str(i))
            sale.update(saleNo="SALE-"+self.now.strftime("%Y%m%d%H%M%S")+"-ABCDE",
                        soldAt=self.now.isoformat(),saleType="sale",status="completed",
                        paymentStatus="paid",installment=False,fulfillmentStatus="delivered",
                        subtotal=950,manualDiscount=80,pointDiscount=20,discount=100,
                        orderTotal=850,total=850,receivedAmount=850)
        self.doc.data = sale
        self.ledger = self.doc.collection("invoiceProofs").document(self.number+"-opened")
        self.key = self.doc.id+"-1-issue"
        self.ident = hashlib.sha256(self.key.encode()).hexdigest()[:24]
        self.anchor = self.w.anchor(self.doc.get())
        self.reservation = self.db.collection("posInvoiceReservations").document(self.ident)
        self.allocation = self.db.collection("posInvoiceNumbers").document(
            self.w.seller["Identifier"]+self.w.period+self.number)
        self.allocation.data = dict(saleId=self.doc.id,reservation=self.ident)
        self.xml = worker.xml_for(sale,inv,self.number,self.now,self.w.seller)
        self.reservation.data = dict(station=self.w.station,number=self.number,date=self.day,payload=self.xml)
        if other:
            self.reservation.data.update(command=manual.command(sale),shippingOrigin=sale.get("shippingOrigin"))
        self.sql.execute("INSERT INTO outbox VALUES(?,'F0401',?,?,?,1)",(self.key,self.number,self.day,self.xml))
        self.sql.commit()
        self.src = self.w.root/"UpCast/B2SSTORAGE/F0401/SRC"/("POS_"+self.ident+".xml")
        self.src.parent.mkdir(parents=True)
        self.src.write_bytes(self.xml)
        return sale

    def batch(self, code="00000"):
        name = self.src.name+"_12345675_batch_v41-F0401-local_SIM_1"
        for base in ("Pack","SendFile"):
            path = self.w.root/base/"B2SSTORAGE/BAK"/name
            path.parent.mkdir(parents=True,exist_ok=True)
            path.write_bytes(self.xml)
        receipt = self.w.root/"Unpack/BAK/ProcessResult/SIM.ProcessResult"
        receipt.parent.mkdir(parents=True,exist_ok=True)
        receipt.write_text(f"<R><Code>{code}</Code><MessageType>F0401</MessageType><Id>SIM</Id><Parameter0>1</Parameter0></R>")
        self.src.unlink(missing_ok=True)
        return receipt

    def accept(self):
        receipt = self.batch()
        history = [dict(action="issue",number=self.number,date=self.day,code="00000",receipt=receipt.name)]
        inv = dict(self.sale["posInvoice"],state="accepted",number=self.number,date=self.day,history=history)
        if inv["buyer"] == worker.CONSUMER:
            inv["buyerName"] = ""
        self.doc.update(dict(invoicePending=False,posInvoice=inv))
        if self.sale.get("source") == "manual":
            self.anchor.data = dict(accepted=manual.seal(self.sale,inv),shippingOrigin=None)

    def cycle(self):
        auto.cycle(self.w,self.state,{})

    def no_output(self):
        self.cycle()
        self.assertFalse(self.jobs)
        self.assertIsNone(self.ledger.data)

    def test_pos_before_receipt_and_after_restart(self):
        self.issue()
        before = deepcopy(self.sale)
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])
        self.assertEqual(self.sale,before)
        self.assertEqual(self.ledger.data["spoolId"],27)
        self.assertEqual(self.ledger.data["delivery"],"submitted")
        self.accept()
        self.cycle()
        self.state.execute("DELETE FROM results")
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])

    def test_business_discount_and_installment(self):
        self.issue(company=True).update(installment=True,status="awaiting_payment",paymentStatus="partial",receivedAmount=300)
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])
        station, job, gross, xml = self.render.call_args.args
        self.assertIs(station,self.w)
        self.assertEqual((job["number"],job["date"],gross,xml),(self.number,self.day,850,self.xml))
        self.assertEqual(worker.original_buyer(xml,job,station.seller["Identifier"]),"模擬公司")
        self.assertIsNone(self.render.call_args.kwargs.get("channel"))

    def test_real_worker_xml_matches_tax_split_rounding_and_item_order(self):
        # Generate actual F0401 XML entirely in memory. No seller secrets or printer.
        sale = self.issue()
        for company in (True,False):
            for discount in (0,1,73,408):
                with self.subTest(company=company,discount=discount):
                    job = dict(sale["posInvoice"],buyer="24625602" if company else worker.CONSUMER,
                               buyerName="模擬公司" if company else "消費者")
                    sale.update(posInvoice=job,discount=discount,pointDiscount=0,manualDiscount=discount,
                                total=950-discount,orderTotal=950-discount)
                    payload = worker.xml_for(sale,job,self.number,self.now,self.w.seller)
                    auto.validate_cart(sale,job,payload)
                    for field in ("Amount","Quantity","UnitPrice","Description","SequenceNumber","TaxType"):
                        xml = ET.fromstring(payload)
                        xml.find("./{*}Details/{*}ProductItem/{*}"+field).text = "999"
                        with self.assertRaises(ValueError):
                            auto.validate_cart(sale,job,ET.tostring(xml,encoding="utf-8"))

    def test_manual_original_before_receipt(self):
        self.issue(other=True,company=True)
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])
        self.assertIsNone(self.anchor.data)
        self.assertEqual(self.sale["posInvoice"]["history"],[])
        self.assertTrue(self.sale["invoicePending"])

    def test_accepted_during_claim_retries_without_lost_paper(self):
        self.issue()
        self.before_claim = self.accept
        self.cycle()
        self.cycle()
        self.assertIsNone(self.before_claim)
        self.assertEqual(len(self.jobs),1)
        self.assertEqual(self.ledger.data["delivery"],"submitted")

    def test_existing_backlog_uses_original_receipt_gate(self):
        self.issue(other=True)
        auto.activate(self.w,self.state)
        self.assertEqual(self.w.early_after,1)
        self.no_output()
        self.accept()
        self.cycle()
        self.assertEqual(len(self.jobs),1)

    def test_persistent_activation_does_not_skip_new_rows_on_restart(self):
        auto.activate(self.w,self.state)
        self.assertEqual(self.w.early_after,0)
        self.issue()
        del self.w.early_after
        auto.activate(self.w,self.state)
        self.assertEqual(self.w.early_after,0)
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])
        auto.activate(self.w,self.state)
        self.cycle()
        self.assertEqual(len(self.jobs),1)

    def test_local_archive_before_receipt(self):
        self.issue()
        archive = self.src.parent.parent/"BAK"/self.day/self.src.name
        archive.parent.mkdir(parents=True)
        self.src.rename(archive)
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])

    def test_no_dispatch_evidence_then_archive_available(self):
        self.issue()
        self.src.unlink()
        self.no_output()
        self.src.write_bytes(self.xml)
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])

    def test_manual_command_changed(self):
        self.issue(other=True)["operator"] = "不同經辦人"
        self.no_output()

    def test_manual_preexisting_anchor(self):
        self.issue(other=True)
        self.anchor.data = dict(accepted="other")
        self.no_output()

    def test_shipping_has_its_own_service(self):
        self.issue(other=True, shipping=True)
        self.no_output()

    def test_carrier(self):
        self.issue(carrier="/ABC1234")
        self.no_output()

    def test_donation(self):
        self.issue(other=True, donation="123")
        self.no_output()

    def test_other_station(self):
        self.issue()
        self.reservation.data["station"] = "different"
        self.no_output()

    def test_allocation_belongs_to_different_sale(self):
        self.issue()
        self.allocation.data["saleId"] = "other"
        self.no_output()

    def test_returned(self):
        self.issue()["returnedAmount"] = 100
        self.no_output()

    def test_reissue_excluded(self):
        self.issue()["posInvoice"].update(action="reissue",revision=3)
        self.no_output()

    def test_pos_item_changed_without_changing_total(self):
        self.issue()["items"][0]["name"] = "其他品項"
        self.no_output()

    def test_payload_mismatch(self):
        self.issue()
        self.src.write_bytes(b"other")
        self.no_output()

    def test_not_yet_dispatched(self):
        self.issue()
        self.sql.execute("UPDATE outbox SET dispatched=0")
        self.no_output()

    def test_turnkey_local_error(self):
        self.issue()
        error = self.src.parent.parent/"ERR"/self.src.name
        error.parent.mkdir()
        error.write_bytes(self.xml)
        self.no_output()

    def test_negative_receipt_already_on_disk(self):
        self.issue()
        self.batch("10001")
        self.no_output()

    def test_negative_receipt_overrides_a_leftover_src_file(self):
        self.issue()
        self.batch("10001")
        self.src.write_bytes(self.xml)
        self.no_output()

    def test_receipt_cannot_authorize_an_altered_cart(self):
        self.issue()["items"][0]["name"] = "改成另一件售價相同的商品"
        self.no_output()
        self.accept()
        self.no_output()

    def test_unrelated_order_update_during_claim(self):
        self.issue()
        self.before_claim = lambda:self.doc.update(dict(returnedAmount=100))
        self.no_output()
        self.assertIsNone(self.before_claim)
        self.no_output()

    def test_database_offline_before_claim_does_not_consume_original(self):
        self.issue(other=True)
        with patch.object(self.doc, "get", side_effect=OSError("offline")):
            self.no_output()
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])

    def test_prior_original_delivery(self):
        self.issue()
        self.ledger.data = dict(count=1,delivery="reserved")
        self.cycle()
        self.assertFalse(self.jobs)

    def test_printer_offline_then_recovered(self):
        self.issue()
        self.offline = True
        self.no_output()
        self.offline = False
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])

    def test_ambiguous_delivery_never_resubmits(self):
        self.issue(other=True)
        self.uncertain = True
        self.cycle()
        self.assertEqual(self.ledger.data["delivery"],"uncertain")
        self.uncertain = False
        self.state.execute("DELETE FROM results")
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])

    def test_ledger_update_interrupted_after_spool(self):
        self.issue()
        with patch.object(self.ledger,"update",side_effect=OSError("offline after spool")):
            self.cycle()
        self.assertEqual(self.ledger.data["delivery"],"reserved")
        self.state.execute("DELETE FROM results")
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])

    def test_late_rejection_never_resubmits(self):
        self.issue()
        self.cycle()
        self.doc.update(dict(invoicePending=False,posInvoice=dict(self.sale["posInvoice"],state="failed")))
        self.state.execute("DELETE FROM results")
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])

    def correction_batch(self, key, kind, token, code):
        """A local signed-batch fixture using the real outbox file and matching result."""
        ident = hashlib.sha256(key.encode()).hexdigest()[:24]
        path = self.w.root/"UpCast/B2SSTORAGE"/kind/"SRC"/("POS_"+ident+".xml")
        name = f"{path.name}_12345675_batch_v41-{kind}-local_{token}_1"
        for base in ("Pack","SendFile"):
            batch = self.w.root/base/"B2SSTORAGE/BAK"/name
            batch.write_bytes(path.read_bytes())
        path.unlink()
        receipt = self.w.root/"Unpack/BAK/ProcessResult"/(token+".ProcessResult")
        receipt.write_text(f"<R><MessageType>{kind}</MessageType><Id>{token}</Id><Code>{code}</Code><Parameter0>1</Parameter0></R>")
        return receipt

    def corrected_pos(self, *, cancel_code="00000", company=False):
        """Exercise Worker.process itself. POS retains revision 2 for both cancel and reissue."""
        class NextDay(datetime):
            @classmethod
            def now(cls,tz=None):
                return cls(2027,1,2,11,10,tzinfo=shipping_invoice.TZ).astimezone(tz)

        self.now = datetime(2027,1,1,16,20,tzinfo=shipping_invoice.TZ)
        self.day, self.w.period = "20270101","202701"
        for obj,field,value in [(worker,"datetime",NextDay),(auto,"datetime",NextDay),(auto,"FIRST_DAY",self.day)]:
            change = patch.object(obj,field,value)
            change.start()
            self.addCleanup(change.stop)
        self.issue(company=company)
        self.accept()
        self.new_number = "ZZ00000002"
        self.cancel_key = self.doc.id+"-2-cancel"
        self.new_key = self.doc.id+"-2-reissue"
        self.new_ledger = self.doc.collection("invoiceProofs").document(self.new_number+"-opened")
        inv = self.sale["posInvoice"]
        cancel = dict(inv,action="cancel",revision=2,state="pending",reason="更正銷售明細",
                      newBuyer=inv["buyer"],newBuyerName=inv["buyerName"] or "消費者")
        self.sale["items"][1].update(unitPrice=550,lineTotal=550)
        self.doc.update(dict(posInvoice=cancel,invoicePending=True,subtotal=1050,total=950,
                             orderTotal=950,receivedAmount=950))
        (self.w.root/"UpCast/B2SSTORAGE/F0501/SRC").mkdir(parents=True)

        def reserve(snap, sale, job, ident, now):
            number = self.number if job["action"]=="cancel" else self.new_number
            day = now.strftime("%Y%m%d")
            payload = worker.xml_for(sale,job,number,now,self.w.seller)
            self.db.collection("posInvoiceReservations").document(ident).data = dict(
                number=number,date=day,payload=payload,station=self.w.station)
            if job["action"]=="reissue":
                self.db.collection("posInvoiceNumbers").document(
                    self.w.seller["Identifier"]+self.w.period+number).data = dict(saleId=snap.id,reservation=ident)
            return number,day,payload

        self.w.invoice_field = "posInvoice"
        self.w.reserve = reserve
        self.w.assert_environment = Mock()
        self.w.save = lambda snap,job,pending:self.doc.update(dict(posInvoice=job,invoicePending=pending))
        self.w.finish = lambda *args:worker.Worker.finish(self.w,*args)
        self.w.attach_proofs = Mock()
        worker.Worker.process(self.w,self.doc.get())
        self.assertEqual(self.sale["posInvoice"]["action"],"cancel")
        if cancel_code is None:
            return
        self.cancel_result = self.correction_batch(self.cancel_key,"F0501","CANCEL",cancel_code)
        worker.Worker.process(self.w,self.doc.get())
        if cancel_code != "00000":
            self.assertEqual(self.sale["posInvoice"]["state"],"failed")
            return
        job = self.sale["posInvoice"]
        self.assertEqual((job["action"],job["revision"],job["number"],job["date"]),
                         ("reissue",2,self.number,"20270101"))
        worker.Worker.process(self.w,self.doc.get())
        self.assertEqual(self.sql.execute("SELECT id,kind,number,dispatched FROM outbox ORDER BY rowid").fetchall(),
                         [(self.key,"F0401",self.number,1),(self.cancel_key,"F0501",self.number,1),
                          (self.new_key,"F0401",self.new_number,1)])

    def test_pos_reissue_prints_new_number_once_before_receipt(self):
        self.corrected_pos()
        before = deepcopy(self.sale)
        self.cycle()
        self.assertEqual(self.jobs,[b"original"])
        self.assertIsNone(self.ledger.data)
        self.assertEqual(self.new_ledger.data["delivery"],"submitted")
        self.assertEqual(self.sale,before)
        _,job,gross,xml = self.render.call_args.args
        self.assertEqual((job["number"],job["date"],gross),(self.new_number,"20270102",950))
        self.assertEqual(ET.fromstring(xml).findtext("./{*}Main/{*}InvoiceNumber"),self.new_number)
        self.correction_batch(self.new_key,"F0401","REISSUE","00000")
        worker.Worker.process(self.w,self.doc.get())
        self.assertEqual(self.sale["posInvoice"]["state"],"accepted")
        self.state.execute("DELETE FROM results")
        self.cycle()
        self.assertEqual(len(self.jobs),1)
        self.assertIsNone(self.ledger.data)

    def test_pos_business_reissue_accepted_before_poll(self):
        self.corrected_pos(company=True)
        self.correction_batch(self.new_key,"F0401","REISSUE","00000")
        worker.Worker.process(self.w,self.doc.get())
        self.cycle()
        self.assertEqual(len(self.jobs),1)
        self.assertIsNone(self.ledger.data)
        self.assertEqual(self.new_ledger.data["delivery"],"submitted")
        self.assertEqual(self.jobs,[b"original"])
        self.assertEqual(self.render.call_args.args[1]["number"],self.new_number)

    def test_pos_reissue_waits_for_cancel_success(self):
        self.corrected_pos(cancel_code=None)
        self.no_output()
        self.assertIsNone(self.new_ledger.data)

    def test_pos_reissue_rejected_cancel_never_prints_either_number(self):
        self.corrected_pos(cancel_code="99999")
        self.no_output()
        self.assertIsNone(self.new_ledger.data)

    def test_pos_reissue_missing_cancel_outbox(self):
        self.corrected_pos()
        self.sql.execute("DELETE FROM outbox WHERE id=?",(self.cancel_key,))
        self.no_output()
        self.assertIsNone(self.new_ledger.data)

    def test_pos_reissue_undispatched_cancel(self):
        self.corrected_pos()
        self.sql.execute("UPDATE outbox SET dispatched=0 WHERE id=?",(self.cancel_key,))
        self.no_output()
        self.assertIsNone(self.new_ledger.data)

    def test_pos_reissue_missing_cancel_result(self):
        self.corrected_pos()
        self.cancel_result.unlink()
        self.no_output()
        self.assertIsNone(self.new_ledger.data)

    def test_pos_reissue_mismatched_cancel_history(self):
        self.corrected_pos()
        self.sale["posInvoice"]["history"][1]["number"] = "ZZ00000009"
        self.no_output()
        self.assertIsNone(self.new_ledger.data)
