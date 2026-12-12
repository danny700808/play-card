import base64
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from reportlab.graphics.barcode.code128 import Code128
from reportlab.pdfgen.canvas import Canvas
from cached_document import lookup_reprint, archive_records
from preview import preview_and_save

ORDER = '261212TEST0001'
TRACK = '1234567890'


def original(tracking):
    out = io.BytesIO()
    c = Canvas(out, pagesize=(284, 426))
    c.drawString(20, 365, ORDER + ' ' + tracking)
    Code128(tracking, barHeight=52, barWidth=1.5).drawOn(c, 16, 260)
    c.showPage()
    c.save()
    return out.getvalue()


class PeerLookupTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.host = Path(temp.name) / 'main'
        self.peer = Path(temp.name) / 'station' / 'originals'
        self.host.mkdir()
        (self.host / 'config.json').write_text(json.dumps({'peerOriginalsHost':'YOUZI-2'}))
        self.raw = original(TRACK)
        preview_and_save(self.raw, ORDER, TRACK, self.peer)
        def read_archive(path):
            self.assertEqual(path, Path('//YOUZI-2/YouziShopeeOriginals$'))
            return archive_records(self.peer)
        shim = patch('cached_document.archive_records', side_effect=read_archive)
        self.read = shim.start()
        self.addCleanup(shim.stop)

    def test_host_without_local_original_verifies_remote_pdf_and_never_creates_job(self):
        for tracking in (TRACK, ''):
            result = lookup_reprint(self.host, ORDER, tracking)
            self.assertEqual(result['source'], 'saved_original')
            self.assertEqual(result['tracking'], TRACK)
            self.assertEqual(base64.b64decode(result['pdfBase64']), self.raw)
        self.assertFalse((self.host / 'jobs').exists())

    def test_wrong_tracking_or_damaged_pdf_cannot_print(self):
        with self.assertRaisesRegex(ValueError, 'not_ready'):
            lookup_reprint(self.host, ORDER, '9999999999')
        next(self.peer.glob('*/source.pdf')).write_bytes(b'%PDF-corrupt')
        with self.assertRaisesRegex(ValueError, 'not_ready'):
            lookup_reprint(self.host, ORDER, TRACK)

    def test_different_parcels_require_exact_tracking(self):
        preview_and_save(original('2223334445'), ORDER, '2223334445', self.peer)
        with self.assertRaisesRegex(ValueError,'multiple_parcels'):
            lookup_reprint(self.host, ORDER, '')
        self.assertEqual(lookup_reprint(self.host, ORDER, TRACK)['tracking'], TRACK)

    def test_disconnected_peer_fails_without_printing(self):
        self.read.side_effect = FileNotFoundError()
        with self.assertRaisesRegex(ValueError,'peer_unavailable'):
            lookup_reprint(self.host, ORDER, TRACK)
