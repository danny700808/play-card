"""Offline tests. Never use the actual upload folder, numbering table or cloud project."""
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import sqlite3
import unittest
from unittest.mock import Mock, patch

from track_guard import load_ranges, check_issue, check_range, ensure_unused, TrackError
from worker import Worker, xml_for
from production import ProductionWorker
from test_reissue import LocalTime

HEADER="環境,營業人統編,發票期別,發票類別,發票字軌名稱,發票起號,發票訖號,已配本數,狀態\n"
ROWS="驗證,12345675,202606,一般稅額計算,ZZ,00000100,00000149,1,已配號\n"
NOW=datetime(2026,12,11,10,0)
class GuardTests(unittest.TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        w=self.w=Worker.__new__(Worker)
        w.data=w.root=Path(tmp.name)
        self.csv=w.data/'invoice-ranges.csv'
        self.csv.write_text(HEADER+ROWS,encoding='utf-8-sig')
        w.prefix,w.period,w.first,w.last="ZZ","202606",101,149
        w.ranges=load_ranges(self.csv,'12345675','202606','驗證')
        w.seller={"Identifier":"12345675","Name":"測試商店", "Address": "測試地址", "PersonInCharge": "測試員", "TelephoneNumber": "0200000000"}
        w.status=Mock()
        w.sql=sqlite3.connect(':memory:')
        self.addCleanup(w.sql.close)
        w.sql.execute("CREATE TABLE outbox(id TEXT PRIMARY KEY, kind TEXT, number TEXT, date TEXT, payload BLOB, dispatched INTEGER DEFAULT 0)")
        w.sql.execute("CREATE TABLE blank_numbers(number TEXT PRIMARY KEY)")
        self.sale={"total":105,"items":[{"name":"測試","qty":1,"lineTotal":105}],
                   "testInvoice":{"action":"issue","revision":1,"state":"pending"}}
        self.payload=xml_for(self.sale,self.sale['testInvoice'],"ZZ00000101",NOW,w.seller)
    def check(self,data=None):
        check_issue(self.w,"id","ZZ00000101","20261211",data or self.payload,NOW)
    @patch("production.datetime",LocalTime)
    def test_heartbeat_scopes_transient_alarms_and_preserves_transaction_alerts(self):
        w=ProductionWorker.__new__(ProductionWorker)
        w.__dict__.update(self.w.__dict__)
        w.platform_enabled=False
        w.audit_due=float("inf")
        w.sequence=Mock()
        w.sequence.get.return_value.to_dict.return_value={"next":150}
        def poll(station):
            w.station=station
            w.heartbeat()
            args=w.status.set.call_args
            self.assertTrue(args.kwargs["merge"])
            item=args.args[0]
            self.assertNotIn("trackAlert",item)
            self.assertNotIn(station,json.dumps(item))
            self.assertEqual(len(item["heartbeatAlerts"]),1)
            return next(iter(item["heartbeatAlerts"].items()))
        first=poll("counter-one")
        self.assertEqual(first[1]["code"],"exhausted")
        self.assertEqual(first,poll("counter-one"))
        self.assertEqual(len((w.data/"invoice-alerts.jsonl").read_text(encoding="utf8").splitlines()),1)
        second=poll("counter-two")
        self.assertNotEqual(first[0],second[0])
        w.sequence.get.return_value.to_dict.return_value={"next":125}
        self.assertEqual(poll("counter-one"),(first[0],None))
    def test_padded_numbers_and_same_job_retry(self):
        self.check()
        self.w.sql.execute("INSERT INTO outbox VALUES('id','F0401','ZZ00000101','20261211',?,0)",(self.payload,))
        self.check()
    def test_reject_wrong_environment_ban_period(self):
        for args in [('12345675','202606','正式'),('99999999','202606','驗證'),('12345675','202605','驗證')]:
            with self.assertRaises(TrackError):load_ranges(self.csv,*args)
    def test_reject_invalid_and_overlapping_ranges(self):
        for rows in [ROWS+ROWS,ROWS.replace("00000100","100"),ROWS.replace("149","150"),ROWS.replace("已配號","停用")]:
            self.csv.write_text(HEADER+rows,encoding='utf8')
            with self.assertRaises(TrackError):load_ranges(self.csv,'12345675','202606','驗證')
    def test_gap_and_noncurrent_period(self):
        self.w.ranges+=(("ZZ",300,349),)
        self.w.last=349
        with self.assertRaisesRegex(TrackError,'同一筆'):check_range(self.w,NOW)
        with self.assertRaisesRegex(TrackError,'非當期'):check_range(self.w,datetime(2027,1,1))
    def test_other_station_duplicate(self):
        ensure_unused(False)
        with self.assertRaisesRegex(TrackError,'其他櫃台'):ensure_unused(True)
    def test_local_duplicate(self):
        self.w.sql.execute("INSERT INTO outbox(id,kind,number) VALUES('other','F0401','ZZ00000101')")
        with self.assertRaisesRegex(TrackError,'本機已使用'):self.check()
    def test_reported_blank(self):
        self.w.sql.execute("INSERT INTO blank_numbers VALUES('ZZ00000101')")
        with self.assertRaisesRegex(TrackError,'空白字軌'):self.check()
    def test_xml_changed(self):
        for src,dst in [(b'ZZ00000101',b'ZZ00000102'),(b'12345675',b'12345676'),(b'20261211',b'20261101'),(b'>07<',b'>08<')]:
            with self.assertRaises(TrackError):self.check(self.payload.replace(src,dst))
    @patch('worker.datetime',LocalTime)
    def test_queue_quarantines_and_alerts_without_upload(self):
        w=self.w
        w.last=300
        snap=Mock(id='sample')
        snap.to_dict.return_value=self.sale
        col=Mock()
        col.where.return_value.stream.return_value=[snap]
        w.save=Mock()
        w.process_queue(col)
        self.assertEqual(w.save.call_args.args[1]['state'],'review')
        alert=w.status.set.call_args.args[0]['trackAlert']
        self.assertEqual(alert['code'],'scope')
        self.assertEqual(alert,json.loads((w.data/'invoice-alerts.jsonl').read_text(encoding='utf8')))
        self.assertEqual(w.sql.execute("SELECT COUNT(*) FROM outbox").fetchone()[0],0)
        self.assertFalse((w.root/'UpCast').exists())
