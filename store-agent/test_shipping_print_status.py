import sys,tempfile,json,unittest,copy
from pathlib import Path
from unittest.mock import patch
p=Path(__file__).parent;sys.path.insert(0,str(p))
import shipping_es_fulfill as es
from shipping_core import Workbench
class Regression(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name);(self.root/'config.json').write_text('{}');self.w=Workbench(self.root/'config.json',self.root/'data')
  self.row=dict(key='EasyStore:1',orderNo='#TEST',platform='EasyStore',channel='官網',stage='pending',items=[dict(id='2',sku='SKU',quantity=2,remaining=2)])
  self.w.rows[self.row['key']]=self.row
  self.body=dict(key='EasyStore:1',orderNo='#TEST',receipt='12345678-1234-1234-1234-123456789abc',tracking='',lines=[dict(id='2',sku='SKU',total=2,before=2,quantity=2)])
  self.plan()
 def plan(self):
  with self.w.connect() as db:
   db.execute('CREATE TABLE IF NOT EXISTS es_print_plan(receipt TEXT PRIMARY KEY,payload TEXT)');db.execute('INSERT OR REPLACE INTO es_print_plan VALUES(?,?)',(self.body['receipt'],json.dumps(self.body)))
 def tearDown(self):self.tmp.cleanup()
 def test_failed_platform_read_still_handled_after_restart(self):
  with patch.object(self.w,'fresh_es',side_effect=RuntimeError('offline')):
   with self.assertRaises(RuntimeError):es.fulfill(self.w,self.body)
  restarted=Workbench(self.root/'config.json',self.root/'data')
  self.assertEqual(restarted.queue_rows(list(restarted.rows.values()),pending_only=True),[])
  self.assertEqual(len(es.pending_receipts(restarted)),1)
 def test_retry_does_not_increment_count_or_time(self):
  es.record_packing_submission(self.w,self.body)
  with self.w.connect() as db:a=dict(db.execute('SELECT * FROM handling').fetchone())
  es.record_packing_submission(self.w,self.body)
  with self.w.connect() as db:b=dict(db.execute('SELECT * FROM handling').fetchone())
  self.assertEqual(a,b)
 def test_partial_keeps_unprinted_remainder_pending(self):
  self.body['lines'][0]['quantity']=1;self.plan();self.assertFalse(es.record_packing_submission(self.w,self.body));self.assertEqual(len(self.w.queue_rows([self.row],pending_only=True)),1)
 def test_changed_items_do_not_mark_handled(self):
  self.row['items'][0]['quantity']=3;self.assertFalse(es.record_packing_submission(self.w,self.body))
 def test_unmatched_receipt_does_not_mark_handled(self):
  self.body['receipt']='different';self.assertFalse(es.record_packing_submission(self.w,self.body))
if __name__ == '__main__': unittest.main()
