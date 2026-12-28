"""Exercise structured Shopee address labels, never a printer or live account."""
import importlib.util
import json
from pathlib import Path
import shutil
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from PIL import Image
from pypdf import PdfReader
import zxingcpp
from packing_footer import MM
from render_worker import Renderer
from seller_address import PROFILE, prepare_seller


class SellerAddressTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = root = Path(temp.name)
        shutil.copy2(Path(__file__).with_name('bridge.py'), root/'bridge.py')
        (root/'config.json').write_text(json.dumps({'printer': 'TEST ONLY'}))
        spec = importlib.util.spec_from_file_location('test_seller_bridge', root/'bridge.py')
        self.bridge = importlib.util.module_from_spec(spec)
        with patch('subprocess.run', return_value=SimpleNamespace(returncode=0, stdout='')):
            spec.loader.exec_module(self.bridge)
        self.handler = object.__new__(self.bridge.Handler)
        self.handler.reply = lambda code, value: (code, value)
        self.renderer = Renderer(root)

        def render(command, stdin=None, **kw):
            self.assertEqual(Path(command[1]).name, 'prepare.py')
            options = json.loads(stdin)
            self.assertNotIn('password', options)
            try:
                result = self.renderer.dispatch('prepare', {'job': command[2], 'options': options})
            except ValueError as e:
                return SimpleNamespace(returncode=1, stdout=json.dumps({'error': str(e)}))
            return SimpleNamespace(returncode=0, stdout=json.dumps(result))

        self.bridge.run = render
        order = '261201ABCD1234'
        items = [dict(name='測試商品', sku='ITEM123', quantity=1)]
        self.address = dict(recipient='測試人', phone='0912345678', address='台中市豐原區測試路120號8樓')
        self.sheet = dict(version='packing-sheet-v1', orderNo=order, items=items,
                          recipient='測試人', channel='蝦皮', tracking='')
        self.payload = dict(channel='蝦皮', orderKey='EasyStore:123', orderNo=order,
                            tracking='', printProfile=PROFILE, shippingMethod='seller-home',
                            sellerAddress=self.address,
                            packingFooter=dict(version='packing-footer-v1', orderNo=order, items=items))

    def prepare(self, **updates):
        code, result = self.handler.prepare(dict(self.payload, **updates))
        self.assertEqual(code, 200, result.get('error'))
        return result

    def test_health_and_label_only_or_with_separate_packing_sheet(self):
        self.handler.path = '/health'
        self.handler.valid_host = lambda: True
        self.assertIn(PROFILE, self.handler.do_GET()[1]['printProfiles'])
        for packed in (False, True):
            result = self.prepare(**({'packingSheet': self.sheet} if packed else {}))
            self.assertEqual(result['layoutVersion'], PROFILE)
            self.assertEqual(result['printProfile'], PROFILE)
            self.assertEqual(result['barcodeCount'], 0)
            self.assertEqual(result['paperMm'], [100, 150])
            self.assertTrue(result['preview'].startswith('data:image/png;base64,'))
            folder = self.bridge.JOBS/result['jobId']
            self.assertFalse((folder/'source.pdf').exists())
            self.assertFalse((folder/'original-labels.pdf').exists())
            self.assertFalse((self.root/'originals').exists())
            self.assertFalse(self.renderer.cache)
            pages = PdfReader(folder/'labels.pdf').pages
            self.assertEqual(len(pages), 2 if packed else 1)
            if packed:
                self.assertEqual((result['packingPages'], result['shippingPages']), (1, 1))
                self.assertIn('ITEM123', pages[0].extract_text())
            label = pages[-1]
            self.assertEqual(label.rotation, 0)
            self.assertAlmostEqual(float(label.mediabox.width)/MM, 100, places=2)
            self.assertAlmostEqual(float(label.mediabox.height)/MM, 150, places=2)
            self.assertEqual(''.join(label.extract_text().split()),
                             '賣家宅配姓名測試人電話0912345678地址台中市豐原區測試路120號8樓')
            with Image.open(folder/f'label-{len(pages)}-print.png') as image:
                self.assertFalse(zxingcpp.read_barcodes(image))
                self.assertAlmostEqual(image.info['dpi'][0], 203, places=1)

    def test_omitted_or_empty_phone_omits_entire_row(self):
        address = dict(self.address)
        del address['phone']
        job = self.prepare(sellerAddress=address)
        self.assertEqual(self.prepare(sellerAddress=dict(address, phone=''))['jobId'], job['jobId'])
        self.assertNotEqual(job['jobId'], self.prepare()['jobId'])
        page = PdfReader(self.bridge.JOBS/job['jobId']/'labels.pdf').pages[-1]
        self.assertEqual(''.join(page.extract_text().split()), '賣家宅配姓名測試人地址台中市豐原區測試路120號8樓')

    def test_reject_upload_masking_mixed_order_or_carrier(self):
        invalid = [dict(pdfBase64='JVBERi0='), dict(printProfile=''), dict(shippingMethod='postal'),
                   dict(channel='官網'), dict(tracking='12345'), dict(orderKey='MOMO:1'),
                   dict(orderNo='WRONG'), dict(packingFooter=dict(self.payload['packingFooter'], orderNo='OTHER')),
                   dict(packingSheet=dict(self.sheet, items=[dict(name='其他商品', quantity=1)])),
                   dict(packingSheet=dict(self.sheet, recipient='錯誤')),
                   dict(packingSheet=dict(self.sheet, tracking='123')),
                   dict(sellerAddress={})]
        for change in [dict(recipient='王ＯＯ'), dict(recipient='陳○明'), dict(phone='0912***678'),
                       dict(address=''), dict(address='台中市豐原區測試路XX號'), dict(address='測試地址'),
                       dict(address='台中市豐原區測試路\n其他'), dict(sender='寄件人')]:
            invalid.append(dict(sellerAddress=dict(self.address, **change)))
        for updates in invalid:
            with self.subTest(updates=updates):
                self.assertEqual(self.handler.prepare(dict(self.payload, **updates))[0], 400)
        self.assertFalse(list(self.bridge.JOBS.iterdir()))

    def test_overflow_and_preexisting_source_fail_closed(self):
        too_long = dict(self.address, recipient='名'*95, address='街'*225)
        code, response = self.handler.prepare(dict(self.payload, sellerAddress=too_long))
        self.assertEqual(code, 422)
        self.assertIn('過長', response['error'])
        self.assertFalse(list(self.bridge.JOBS.glob('*/labels.pdf')))
        (self.root/'source.pdf').write_bytes(b'%PDF-test')
        with self.assertRaises(ValueError):
            prepare_seller(self.root, self.payload)

    def test_cache_and_submitted_order_need_explicit_reprint(self):
        first = self.prepare()
        self.assertEqual(first['jobId'], self.prepare()['jobId'])
        self.assertNotEqual(first['jobId'], self.prepare(orderKey='EasyStore:124')['jobId'])
        folder = self.bridge.JOBS/first['jobId']
        self.bridge.save_state(folder, dict(self.bridge.read_state(folder), status='submitted'))
        changed = dict(self.address, address='台中市豐原區測試路200號')
        next_job = self.prepare(sellerAddress=changed)
        self.assertNotEqual(first['jobId'], next_job['jobId'])
        self.assertEqual(next_job['status'], 'preview')
        self.assertTrue(next_job['alreadySubmitted'])
        self.assertIn('200號', ''.join(PdfReader(self.bridge.JOBS/next_job['jobId']/'labels.pdf')
                                      .pages[-1].extract_text().split()))
        self.assertEqual(self.prepare(sellerAddress=changed, reprint=True)['status'], 'prepared')
