import base64
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock
from pypdf import PdfReader
from shipping_core import Workbench, ShippingError, normalize_momo
from shipping_remote import packing_snapshot
from test_shipping_postal import prepare


class MomoSelectionTest(unittest.TestCase):
    def make_order(self, vendor):
        items = [dict(orderSeq=f'{n:03}',goodsName=f'Product{n}',quantity=1,
                      entpGoodsNo=f'SKU{n}',itemStatus='出貨通知(已付款)',
                      deliveryType='宅配-廠商出貨' if vendor else '第三方物流',
                      receiverName='測試收件人',receiverAddress='420 台中市測試路10號',
                      deliveryCompany='郵局' if vendor else '測試物流') for n in range(1,8)]
        items[-1]['goodsType']='運費'
        self.order=dict(orderNo='12345',listItem=items)
        self.raw=normalize_momo(self.order)[0]
        self.key=self.raw['key']
        self.work.rows[self.key]=self.raw
        self.work.momo_request=Mock(return_value={'listOrder':[self.order]})

    def setUp(self):
        directory=tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root=Path(directory.name)
        self.config=self.root/'cfg.json'
        self.config.write_text('{}')
        self.work=Workbench(self.config,self.root/'data')

    def split(self):
        w=self.work
        self.assertTrue(packing_snapshot(w)['orders'][0]['canSelectMomoItems'])
        for bad in ([],['008'],['007'],['001','001']):
            with self.assertRaises(ShippingError):w.select_momo_items(self.key,bad)
        self.assertEqual(w.select_momo_items(self.key,[f'{i:03}' for i in range(1,7)])['key'],self.key)
        group=w.select_momo_items(self.key,['001','002','003'])
        self.assertEqual(group['key'],'MOMO:12345:001,002,003,007')
        self.assertEqual(group['remainingKey'],'MOMO:12345:004,005,006')
        with self.assertRaises(ShippingError):w.preview(self.key)
        return group['key'],group['remainingKey']

    def test_vendor_documents_persist_and_match_the_selected_goods(self):
        self.make_order(True)
        first,second=self.split()
        for n,key in enumerate((first,second)):
            preview=self.work.preview(key)
            self.assertEqual(preview['action'],'address')
            self.work.process(key,{},preview['fingerprint'])
            raw=self.work.document(key,'print')[0]
            pdf=PdfReader(io.BytesIO(raw))
            content=''.join(page.extract_text() for page in pdf.pages)
            self.assertIn('台中市測試路10號',content)
            for i in range(1,7):
                self.assertEqual(f'Product{i}' in content, (i<=3)==(n==0))
            job=self.root/f'job{n}'; job.mkdir();(job/'source.pdf').write_bytes(raw)
            result=prepare(job,'MOMO','',print_profile='momo-address-v1', shipping_method='vendor',
                order_key=key,order_no='12345',packing_footer={'version':'packing-footer-v1',
                    'orderNo':'12345','items':preview['items']})
            self.assertEqual(result['printProfile'],'momo-address-v1')
            self.assertEqual(result['paperMm'],[100,150])
            self.assertEqual(result['barcodeCount'],0)
            self.work.mark_handled(key,'printed')
            if n==0:
                snap={r['key']:r for r in packing_snapshot(self.work)['orders']}
                self.assertTrue(snap[first]['handled'])
                self.assertFalse(snap[second]['handled'])
        self.assertTrue(all(c.args[0]=='OrderQuery' for c in self.work.momo_request.call_args_list))
        restart=Workbench(self.config,self.root/'data')
        restart.momo_request=self.work.momo_request
        self.assertEqual({r['key'] for r in restart.momo_order_rows('12345')},{first,second})
        self.order['listItem'][0]['receiverAddress']='台中市＊＊＊'
        self.assertFalse(normalize_momo(self.order)[0]['canCreate'])

    def test_two_distinct_platform_label_requests(self):
        self.make_order(False)
        first,second=self.split()
        calls=[]
        def platform(endpoint,body):
            if endpoint=='OrderQuery':
                return {'listOrder':[self.order]}
            self.assertEqual(endpoint,'OrderShippingStatusConfirmThirdPartyDelivery')
            seqs=[i['orderSeq'] for i in body['listItem'][0]['orderList']]
            calls.append(seqs)
            number=str(100000+len(calls))
            for item in self.order['listItem']:
                if item['orderSeq'] in seqs:
                    item.update(deliveryNo=number,shipStatus='供應商已列印宅配單')
            return {'confirmDeliveryDetailResList':[{'success':True,'slipNo':number,
                'printLabel':base64.b64encode(b'%PDF-fixture').decode()}]}
        self.work.momo_request=platform
        for key in (first,second):
            preview=self.work.preview(key)
            self.work.process(key,{},preview['fingerprint'])
        self.assertEqual(calls,[['001','002','003','007'],['004','005','006']])
        self.assertNotEqual(self.work.job(first)['tracking'],self.work.job(second)['tracking'])
