"""No workstation, cloud client, network, or real clock required."""
import sqlite3
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

with patch.dict(sys.modules, {
        "google.cloud": SimpleNamespace(firestore=object()),
        "google.cloud.firestore_v1.base_query": SimpleNamespace(FieldFilter=object)}):
    import production


class ShippingWake(unittest.TestCase):
    def setUp(self):
        self.now = 0
        self.hook = None
        def sleep(delay):
            self.assertGreater(delay,0)
            self.now += delay
            if self.hook:
                hook,self.hook = self.hook,None
                hook()
        clock = SimpleNamespace(monotonic=lambda:self.now,time=lambda:1000+self.now,sleep=sleep)
        timer = patch.object(production,"time",clock)
        timer.start()
        self.addCleanup(timer.stop)
        uri = "file:"+uuid4().hex+"?mode=memory&cache=shared"
        self.source = sqlite3.connect(uri,uri=True,isolation_level=None)
        self.addCleanup(self.source.close)
        self.source.execute("CREATE TABLE events(id INTEGER PRIMARY KEY,order_key TEXT,action TEXT)")
        self.sql = sqlite3.connect(":memory:",isolation_level=None)
        self.addCleanup(self.sql.close)
        self.sql.executescript("""
            CREATE TABLE shipping_cursor(id INTEGER PRIMARY KEY,last_id INTEGER);
            INSERT INTO shipping_cursor VALUES(1,3);
            CREATE TABLE shipping_invoice(event_id INTEGER PRIMARY KEY,state TEXT,due REAL);
        """)
        self.ticks = []
        self.sync = SimpleNamespace(events=SimpleNamespace(uri=uri,start_id=5),tick=Mock())
        self.station = SimpleNamespace(sql=self.sql, shipping_immediate=True,shipping_sync=self.sync,
                                       assert_environment=Mock(),run=Mock(),heartbeat=Mock())

    def event(self,n,action="handling-print_requested",key="EasyStore:1"):
        self.source.execute("INSERT INTO events VALUES(?,?,?)",(n,key,action))

    def test_arrival_and_burst_keep_the_regular_deadline(self):
        self.event(5)
        self.hook = lambda:self.event(6)
        def tick():
            self.assertEqual(self.station.assert_environment.call_count,len(self.ticks)+1)
            self.ticks.append(self.now)
            n = 5+len(self.ticks)
            self.sql.execute("UPDATE shipping_cursor SET last_id=?",(n,))
            if n==6:
                self.event(7,"invoice-dispatch")
            return "submitted"
        self.sync.tick.side_effect = tick
        production.wait_for_shipping(self.station)
        self.assertEqual(self.ticks,[0.12,0.24])
        self.assertAlmostEqual(self.now,3)
        self.station.run.assert_not_called()
        self.station.heartbeat.assert_not_called()

    def test_duplicate_ack_does_not_delay_the_next_parcel(self):
        self.event(6)
        def tick():
            self.ticks.append(self.now)
            n = 5+len(self.ticks)
            self.sql.execute("UPDATE shipping_cursor SET last_id=?",(n,))
            if n==6:
                self.hook = lambda:self.event(7,"invoice-dispatch","EasyStore:2")
                return None
            return "submitted"
        self.sync.tick.side_effect = tick
        production.wait_for_shipping(self.station)
        self.assertEqual(self.ticks,[0.12,0.24])

    def test_old_cursor_other_channels_and_finished_rows_stay_idle(self):
        self.event(4)
        self.event(5,"invoice-dispatch")
        self.event(6,key="MOMO:1")
        self.event(7,"handling-printed")
        self.sql.executemany("INSERT INTO shipping_invoice VALUES(?,?,?)",
            [(5,"waiting",0),(6,"submitted",0),(7,"review",0),(8,"waiting",1005)])
        production.wait_for_shipping(self.station)
        self.event(8)
        self.sql.execute("UPDATE shipping_cursor SET last_id=8")
        production.wait_for_shipping(self.station,1)
        self.sync.tick.assert_not_called()
        self.assertAlmostEqual(self.now,4)

    def test_imported_backlog_and_due_retry(self):
        self.sql.executemany("INSERT INTO shipping_invoice VALUES(?,?,?)",
                             [(6,"new",0),(7,"waiting",1000.5)])
        self.sql.execute("UPDATE shipping_cursor SET last_id=7")
        def tick():
            self.ticks.append(self.now)
            self.sql.execute("UPDATE shipping_invoice SET state='submitted' WHERE event_id=?",
                             (5+len(self.ticks),))
            return "submitted"
        self.sync.tick.side_effect = tick
        production.wait_for_shipping(self.station)
        self.assertEqual(len(self.ticks),2)
        self.assertLessEqual(self.ticks[0],0.12)
        self.assertTrue(0.5<=self.ticks[1]<=0.62)
        self.assertAlmostEqual(self.now,3)

    def test_environment_failure_never_dispatches(self):
        self.event(6)
        self.station.assert_environment.side_effect = RuntimeError("paused")
        self.assertRaises(RuntimeError,production.wait_for_shipping,self.station)
        self.sync.tick.assert_not_called()

    def test_disabled_missing_schema_and_no_progress_do_not_spin(self):
        self.event(6)
        self.station.shipping_immediate = False
        production.wait_for_shipping(self.station)
        self.station.shipping_immediate = True
        self.sync.tick.return_value = None
        production.wait_for_shipping(self.station)
        self.sql.execute("DROP TABLE shipping_cursor")
        production.wait_for_shipping(self.station)
        self.sync.tick.assert_called_once_with()
        self.assertAlmostEqual(self.now,9)


if __name__ == "__main__":
    unittest.main()
