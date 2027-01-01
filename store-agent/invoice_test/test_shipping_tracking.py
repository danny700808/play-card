"""Run only inside the offline shipping simulator."""
import os
import unittest
from datetime import datetime,timedelta
import test_shipping_invoice as sim
import test_shipping_review as sr
import shipping_invoice as si
import shipping_core as core

@unittest.skipUnless(os.environ.get("FIRESTORE_EMULATOR_HOST")=="127.0.0.1:18836","loopback demo only")
class MatchingLabel(unittest.TestCase):
    setUp=sim.Pairing.setUp
    tick=sim.Pairing.tick
    ack=sim.Pairing.ack
    event=sim.Pairing.event
    pick=sr.Matching.pick
    select=sr.Matching.select

    def choose(self,i,existing=False):
        raw=sr.special(i)
        if existing:
            self.fill(raw)
            raw['fulfillment_status']='unfulfilled'
        self.assertTrue(self.select(self.pick(raw))["saved"])
        return raw

    def fill(self,raw):
        raw.update(fulfillment_status="fulfilled",fulfillments=[dict(id=1234,order_id=raw['id'],
            tracking_number="TW1234",tracking_company="test",status='pending',
            created_at=datetime.now(si.TZ).isoformat(timespec='seconds'))])

    def test_tracking_update_at_three_steps(self):
        for step in range(4):
            raw=self.choose(950+step)
            if step==0:self.fill(raw)
            doc=self.event(raw)
            if step==1:self.fill(raw)
            self.tick()
            self.assertTrue(doc.get().exists)
            if step==2:self.fill(raw)
            self.tick()
            self.assertEqual(len(self.sent),step)
            if step==3:self.fill(raw)
            self.ack("TRACK"+str(step))
            self.assertEqual(len(self.sent),step+1)
            self.event(raw)
            self.tick()
            self.assertEqual(len(self.sent),step+1)
            self.assertFalse(list(self.src.glob("*.xml")))

    def test_reject_other_changes(self):
        for i,change in enumerate(('address','carrier','sku','qty','mismatch','old','cancelled','more','partial','no_number','refund','amount')):
            with self.subTest(change=change):
                raw=self.choose(960+i)
                doc=self.event(raw)
                self.fill(raw)
                f=raw["fulfillments"][0]
                if change=='address':raw['shipping_address']={'address1':'地址已變更'}
                if change=='carrier':raw['shipping_fees'][0]['name']='宅配'
                if change=='sku':raw['line_items'][0]['sku']='QB'
                if change=='qty':raw['line_items'][0]['quantity']=4
                if change=='mismatch':f['order_id']=11223
                if change=='old':f['created_at']=(datetime.now(si.TZ)-timedelta(hours=2)).isoformat()
                if change=='cancelled':f['status']='cancelled'
                if change=='more':raw['fulfillments'].append(dict(f,id=1235))
                if change=='partial':raw['fulfillment_status']='partial'
                if change=='no_number':f['tracking_number']=''
                if change=='refund':raw['refunds']=[{}]
                if change=='amount':raw.update(total_price=900,total_amount=900)
                self.tick()
                self.assertFalse(doc.get().exists)
                self.assertFalse(self.sent)
                self.assertFalse(list(self.src.glob("*.xml")))

    def test_locked_before_number(self):
        raw=self.choose(980)
        doc=self.event(raw)
        self.fill(raw)
        self.tick()
        self.assertTrue(doc.get().exists)
        raw['fulfillments'][0]['tracking_number']='OTHER'
        self.tick()
        self.assertFalse(list(self.src.glob("*.xml")))
        self.assertFalse(self.sent)
        self.assertFalse(self.w.sql.execute('select 1 from outbox').fetchone())

    def test_locked_after_number(self):
        raw=self.choose(981)
        doc=self.event(raw)
        self.fill(raw)
        self.tick()
        self.tick()
        raw['fulfillments'][0]['tracking_number']='OTHER'
        self.ack('LATECHANGE')
        self.assertFalse(self.sent)

    def test_existing_number(self):
        raw=self.choose(982,True)
        doc=self.event(raw)
        self.tick()
        self.assertTrue(doc.get().exists)
        self.tick()
        self.ack('UNCHANGED')
        self.assertEqual(len(self.sent),1)
        raw=self.choose(983,True)
        doc=self.event(raw)
        self.fill(raw)
        raw['fulfillments'][0]['tracking_number']='OTHER'
        self.tick()
        self.assertFalse(doc.get().exists)
        self.assertEqual(len(self.sent),1)

    def test_intermediate_updates_dont_reserve_or_double_issue(self):
        for i in range(4):
            raw=self.choose(985+i)
            doc=self.event(raw)
            if i>=2:
                self.tick()
                self.assertTrue(doc.get().exists)
            if i%2:
                self.fill(raw)
                raw['fulfillment_status']='unfulfilled'
            else:
                raw['fulfillment_status']='fulfilled'
            self.tick()
            self.assertFalse(list(self.src.glob('*.xml')))
            self.assertEqual(self.w.sql.execute("select count(*) from outbox").fetchone()[0],i)
            self.assertEqual(self.w.sql.execute("select state from shipping_invoice where order_key=?",
                (core.normalize_es(raw)["key"],)).fetchone()[0],"waiting")
            if i%2:raw["fulfillment_status"]="fulfilled"
            else:self.fill(raw)
            self.tick()
            self.tick()
            self.ack('SPLIT'+str(i))
            self.assertEqual(len(self.sent),i+1)

    def test_discounted_order_paper(self):
        raw=sr.special(990,off=216)
        raw['line_items'][0].update(product_name="模擬鍵盤",quantity=1,fulfillable_quantity=1,
            final_line_price=3600,price=3600)
        raw.update(total_price=3384,total_amount=3384,total_amount_include_transaction=3384,total_shipping_fee=0)
        b=self.pick(raw)
        selected=self.select(b)
        self.assertEqual((selected['amount'],selected['saved']),(3384,True))
        self.assertFalse(selected.get("review"))
        doc=self.event(raw)
        self.fill(raw)
        self.tick()
        self.assertEqual(doc.get().get("total"),3384)
        self.tick()
        self.ack('DKEYS')
        self.assertEqual(len(self.sent),1)

    def test_unfinished_sync_expires(self):
        raw=self.choose(991)
        doc=self.event(raw)
        raw['fulfillment_status']='fulfilled'
        self.tick()
        old=(datetime.now(si.TZ)-timedelta(seconds=55)).isoformat()
        with self.w.sql:self.w.sql.execute("update shipping_invoice set created=?",(old,))
        self.tick()
        self.assertEqual(self.w.sql.execute("select state from shipping_invoice").fetchone()[0],"review")
        self.assertFalse(doc.get().exists)
