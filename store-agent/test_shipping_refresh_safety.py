"""Offline synthetic orders only. Never call a seller, carrier, printer or invoicing service."""
import json
import tempfile
import threading
import time
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from shipping_core import Workbench, normalize_es, TZ, IncompleteOrders, check_order_page, now


class RefreshSafety(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        cfg = self.root/'cfg.json'
        cfg.write_text(json.dumps(dict(easystore=dict(store_url='https://shop.test',access_token='test'),
                                      coupang=dict(vendor_id='test'))))
        self.w = Workbench(cfg, self.root/'data')
        self.raw = dict(id=1,name='TEST-ORDER',source_name='shopee-taiwan',
                        fulfillment_status='unfulfilled',created_at=now(),
                        line_items=[dict(id=1,sku='A',quantity=1,product_name='demo')])
        self.row = normalize_es(self.raw)
        self.w.rows = {self.row['key']:self.row}
        self.t = datetime.now(TZ)

    def test_empty_is_distinct_from_missing_and_claimed_success_with_error(self):
        for platform in ('EasyStore','Coupang','MOMO'):
            for bad in (None, {}, {'data':None}, {'success':False,'data':[]}, {'error':'x','orders':[]}):
                with self.assertRaises(IncompleteOrders):
                    check_order_page(platform, bad, [])
            check_order_page(platform, {'data':{'items':[]}}, [])
        check_order_page('MOMO',dict(success=True,totalOrders=0,listOrder=None),[])

    def test_es_short_first_page_still_reads_next_page(self):
        with patch('shipping_core.order_read',side_effect=[
                dict(orders=[self.raw],page_count=2),dict(orders=[dict(self.raw,id=2)],page_count=2)]) as read, \
             patch.object(self.w,'enrich_es_delivery',side_effect=lambda rows,*a:rows):
            result=self.w.read_es(self.t,self.t)
        self.assertEqual({r['key'] for r in result},{'EasyStore:1','EasyStore:2'})
        self.assertEqual(read.call_args.kwargs['params']['page'],2)

    def test_bad_page_keeps_last_data_and_cursor_and_does_not_stall_others(self):
        self.w.refresh_cursors['EasyStore']=prior=now()
        with patch('shipping_core.order_read',return_value={}),patch.object(self.w,'read_momo',return_value=[]), \
             patch.object(self.w,'read_cp',return_value=[]),patch.object(self.w,'refresh_images'):
            snap=self.w.refresh()
        self.assertEqual(self.w.refresh_cursors['EasyStore'],prior)
        self.assertIn('不完整',snap['errors']['EasyStore'])
        self.assertIn('Coupang',self.w.refresh_cursors)
        self.assertTrue(snap['orders'][0]['stale'])
        self.assertFalse(snap['orders'][0]['canCreate'])
        diagnostics=(self.w.data_dir/'refresh-timing.json').read_text()
        self.assertNotIn(self.raw['name'],diagnostics)
        self.assertEqual(json.loads(diagnostics)[0]['failed'],['EasyStore'])

    def test_exception_during_final_validation_does_not_delete_old_row(self):
        validate=self.w.queue_rows
        def reject(rows,*args,**kwargs):
            if any(r.get('bad') for r in rows):
                raise ValueError('invalid')
            return validate(rows,*args,**kwargs)
        with patch.object(self.w,'queue_rows',side_effect=reject), \
             patch.object(self.w,'read_es',return_value=[dict(self.row,bad=True)]), \
             patch.object(self.w,'read_momo',return_value=[]),patch.object(self.w,'read_cp',return_value=[]), \
             patch.object(self.w,'refresh_images'):
            snap=self.w.refresh()
        self.assertTrue(snap['orders'][0]['stale'])
        self.assertNotIn('EasyStore',self.w.refresh_cursors)

    def test_momo_incomplete_page_and_cp_missing_array_stop_before_accepting(self):
        with patch.object(self.w,'momo_request',return_value={'totalOrders':1,'listOrder':[]}):
            with self.assertRaises(IncompleteOrders):
                self.w.read_momo(self.t,self.t)
        with patch('shipping_core.source.coupang_request',return_value={'code':200}):
            with self.assertRaises(IncompleteOrders):
                self.w.read_cp(self.t,self.t)

    def test_slow_picture_does_not_block_orders_or_start_duplicate_download(self):
        entered, release = threading.Event(), threading.Event()
        def fetch(*args,**kwargs):
            entered.set()
            release.wait(4)
            return {'products':[{'variants':[{'sku':'A','image_url':'https://shop.test/a.png'}]}]}
        self.w.IMAGE_WAIT_SECONDS=0.05
        with self.w.connect() as db:
            db.execute("INSERT INTO product_images VALUES (?,?,?)",('A','not JSON',now()))
        with patch('shipping_core.source.es_request',side_effect=fetch) as api:
            start=time.monotonic()
            self.w.refresh_images()
            worker=self.w.image_worker
            try:
                self.assertTrue(entered.wait(1))
                self.w.refresh_images()
                self.assertLess(time.monotonic()-start,1.5)
                self.assertEqual(self.w.snapshot()['orders'][0]['items'][0]['sku'],'A')
                self.assertEqual(api.call_count,1)
                self.assertEqual(api.call_args.args[0],'GET')
                self.assertIs(api.call_args.kwargs['allow_redirects'],False)
            finally:
                release.set()
                if worker:
                    worker.join(2)
            self.w.refresh_images()
            self.assertEqual(api.call_count,1)
        self.assertEqual(self.w.snapshot()['orders'][0]['items'][0]['image'],'https://shop.test/a.png')

    def test_no_shopee_orders_never_wait_for_a_busy_momo_tab(self):
        with patch.object(self.w.delivery_bridge,'read_lock') as lock:
            self.assertEqual(self.w.delivery_bridge.read([])[0],{})
            lock.acquire.assert_not_called()
