"""Buyer and seller regression tests. No network, printing or live data."""
import unittest
from datetime import datetime
from unittest.mock import Mock, patch
from xml.etree import ElementTree as ET

import worker
from production import ProductionWorker


class InvoiceParties(unittest.TestCase):
    seller = dict(Identifier="12345675", Name="模擬樂器行", Address="模擬地址",
                  PersonInCharge="測試員", TelephoneNumber="0200000001")
    sale = dict(total=105, items=[dict(name="琴弦", qty=1, lineTotal=105)])
    date = datetime(2026, 12, 24, 9, 0)

    def invoice(self, buyer=worker.CONSUMER, **extra):
        job = dict(action="issue", buyer=buyer, **extra)
        return ET.fromstring(worker.xml_for(self.sale, job, "ZZ00000001", self.date, self.seller))

    def test_collision_and_zero_avoided_on_boundary_draws(self):
        for r, draw, expected in [(0, 0, "0001"), (0, 9998, "9999"), (1, 0, "0002"),
                                  (5000, 4999, "5001"), (9999, 9997, "9998")]:
            with patch.object(worker.secrets, "randbelow", side_effect=[r, draw]):
                xml = self.invoice(buyerName="舊姓名", environment="production")
                self.assertEqual(xml.findtext(".//{*}RandomNumber"), f"{r:04}")
                self.assertEqual(xml.findtext(".//{*}Buyer/{*}Name"), expected)
                self.assertEqual(xml.findtext(".//{*}Buyer/{*}Identifier"), "0000000000")

    def test_replacement_checked_before_cancellation(self):
        job = dict(action="cancel", buyer=worker.CONSUMER, date="20261223", number="ZZ00000001",
                   reason="更正抬頭", newBuyer="12345675", newBuyerName="甲商行")
        for bad in [dict(newBuyerName=" "), dict(newBuyer="00000000"), dict(donation="919"),
                    dict(carrier="bad"), dict(carrier=123), dict(newBuyer=None)]:
            with self.assertRaises(ValueError):
                worker.xml_for(self.sale, dict(job, **bad), "", self.date, self.seller)
        cancel = ET.fromstring(worker.xml_for(self.sale, job, "", self.date, self.seller))
        self.assertEqual(cancel.findtext(".//{*}BuyerId"), worker.CONSUMER)
        self.assertEqual(cancel.findtext(".//{*}SellerId"), self.seller["Identifier"])

    def test_reissue_uses_new_buyer_only(self):
        for original, new in [("12345675", worker.CONSUMER), (worker.CONSUMER, "12345675")]:
            job = dict(action="reissue", buyer=original, buyerName="舊抬頭",
                       newBuyer=new, newBuyerName="新抬頭")
            x = ET.fromstring(worker.xml_for(self.sale, job, "ZZ00000002", self.date, self.seller))
            self.assertEqual(x.findtext(".//{*}Buyer/{*}Identifier"), new)
            name = x.findtext(".//{*}Buyer/{*}Name")
            self.assertRegex(name, r"^[0-9]{4}$" if new == worker.CONSUMER else "^新抬頭$")

    def test_delivery_fields_match_the_customers_choice(self):
        for code, kind in [("/TEST001", "3J0002"), ("AB12345678901234", "CQ0001")]:
            x = self.invoice(carrier=code)
            self.assertEqual(x.findtext(".//{*}CarrierType"), kind)
            self.assertEqual(x.findtext(".//{*}CarrierId1"), code)
            self.assertEqual(x.findtext(".//{*}CarrierId2"), code)
            self.assertEqual(x.findtext(".//{*}PrintMark"), "N")
            self.assertEqual(x.findtext(".//{*}DonateMark"), "0")
            self.assertIsNone(x.find(".//{*}NPOBAN"))
        x = self.invoice(donation="0123")
        self.assertEqual(x.findtext(".//{*}DonateMark"), "1")
        self.assertEqual(x.findtext(".//{*}NPOBAN"), "0123")
        self.assertEqual(x.findtext(".//{*}PrintMark"), "N")
        self.assertIsNone(x.find(".//{*}CarrierType"))
        x = self.invoice()
        self.assertEqual(x.findtext(".//{*}PrintMark"), "Y")
        self.assertEqual(x.findtext(".//{*}DonateMark"), "0")
        self.assertIsNone(x.find(".//{*}CarrierType"))

    def test_business_with_carrier_fallback_and_tax(self):
        for raw, exp in [(None, "12345675"), (" ", "12345675"), (" 甲商行 ", "甲商行")]:
            x = self.invoice("12345675", carrier="/TEST001", buyerName=raw)
            self.assertEqual(x.findtext(".//{*}Buyer/{*}Name"), exp)
            self.assertEqual(x.findtext(".//{*}TaxAmount"), "5")
            self.assertEqual(x.findtext(".//{*}PrintMark"), "N")

    def test_reject_invalid_buyer_and_missing_paper_title(self):
        for ban in ["00000000", "１２３４５６７５", "1234", None, 12345675]:
            with self.assertRaises(ValueError):
                self.invoice(ban, buyerName="有名商行")
        for name in ["", " ", "測試買受人", "A"*61, "87654321", "12345675", "無\x00效"]:
            with self.assertRaises(ValueError):
                self.invoice("12345675", buyerName=name)

    def test_seller_fields_and_no_fax_placeholder(self):
        x = self.invoice()
        for k, v in self.seller.items():
            self.assertEqual(x.findtext(".//{*}Seller/{*}"+k), v)
        self.assertIsNone(x.find(".//{*}FacsimileNumber"))
        self.assertNotIn("FacsimileNumber", worker.seller_profile(dict(self.seller, FacsimileNumber=" ")))
        self.assertEqual(worker.seller_profile(dict(self.seller, FacsimileNumber="02-00000002"))["FacsimileNumber"], "02-00000002")

    def test_missing_and_mock_profiles_blocked(self):
        for k in self.seller:
            with self.assertRaises(ValueError):
                worker.seller_profile(dict(self.seller, **{k:" "}))
        for key,bad in [("Address","字"*101), ("PersonInCharge","字"*31), ("Name","字"*61),
                        ("TelephoneNumber","未填"), ("TelephoneNumber",12345678), ("FacsimileNumber","無")]:
            with self.assertRaises(ValueError):
                worker.seller_profile(dict(self.seller, **{key:bad}))
        with self.assertRaises(ValueError):
            worker.seller_profile(dict(self.seller, TelephoneNumber="0200000000"), live=True)

    @patch("production.firestore.transactional", lambda fn: fn)
    def test_cross_counter_allowance_uses_shared_reservation(self):
        service = ProductionWorker.__new__(ProductionWorker)
        service.seller, service.station, service.db = self.seller, "B", Mock()
        original = self.invoice()
        job = dict(action="allowance", environment="production", buyer=worker.CONSUMER,
                   buyerName="錯誤的暫存名稱", date="20261224", number="ZZ00000001", refund=105,
                   items=[dict(qty=1, name="琴弦", lineAmount=105)])
        sale = dict(self.sale, invoicePending=True, posInvoice=job)
        snap = Mock(id="sale-1")
        snap.reference.get.return_value.to_dict.return_value = sale
        index = Mock()
        index.get.return_value.to_dict.return_value = dict(saleId=snap.id, reservation="orig")
        old, new = Mock(), Mock()
        old.get.return_value.to_dict.return_value = dict(payload=ET.tostring(original), station="A")
        new.get.return_value.exists = False
        refs = {("posInvoiceNumbers", "12345675202606ZZ00000001"): index,
                ("posInvoiceReservations", "orig"): old, ("posInvoiceReservations", "next"): new}
        service.db.collection.side_effect = lambda name: Mock(document=lambda key: refs[name, key])
        _, _, raw = service.reserve(snap, sale, job, "next", self.date)
        self.assertEqual(ET.fromstring(raw).findtext(".//{*}Buyer/{*}Name"),
                         original.findtext(".//{*}Buyer/{*}Name"))
        index.get.return_value.to_dict.return_value = dict(saleId="sale-2", reservation="orig")
        with self.assertRaises(ValueError):
            service.reserve(snap, sale, job, "next", self.date)
        service.db.transaction.return_value.create.assert_called_once()

    def test_allowance_matches_original_not_sale_text(self):
        xml = self.invoice()
        job = dict(action="allowance", buyer=worker.CONSUMER, buyerName="不可信",
                   date="20261224", number="ZZ00000001", refund=105,
                   items=[dict(qty=1, name="琴弦", lineAmount=105)])
        raw = ET.tostring(xml)
        saved = worker.original_buyer(raw, job, self.seller["Identifier"])
        with patch.object(worker.secrets, "randbelow", side_effect=AssertionError("redraw")):
            refund = ET.fromstring(worker.xml_for(self.sale, job, "AZZ", self.date, self.seller, allowance_buyer=saved))
        self.assertEqual(refund.findtext(".//{*}Buyer/{*}Name"), xml.findtext(".//{*}Buyer/{*}Name"))
        for key,v in [("date","20261223"), ("number","ZZ00000002"), ("buyer","12345675")]:
            with self.assertRaises(ValueError):
                worker.original_buyer(raw, dict(job, **{key:v}), self.seller["Identifier"])
        with self.assertRaises(ValueError):
            worker.original_buyer(raw, job, "87654321")
        with self.assertRaises(ValueError):
            worker.xml_for(self.sale, job, "AZZ", self.date, self.seller)
